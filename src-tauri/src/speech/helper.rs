//! Supervises the speech helper: one child process at most, owned by one thread.
//!
//! Every request goes through that thread, so only one child can exist and only one request is in
//! flight. A child is started on first need from the installed helper tree, must answer `hello`
//! with the expected protocol and version within [`HELLO_DEADLINE`], and is killed and reaped when
//! it fails the handshake, misses a request deadline, exits, idles for [`IDLE_LIMIT`], is retired
//! (its tree or a model is about to be removed or replaced), is preempted (a recognition nobody
//! waits for any more), or the app exits. Each child has its own pipes and reader thread, so a frame
//! cut off by a kill never meets the next child's `hello`. Request ids come from one counter and
//! are never reused.

use crate::error::Error;
use crate::speech::protocol::{
    read_response, write_request, ErrorCode, Request, Response, MAX_PAYLOAD_BYTES, PROTOCOL_VERSION,
};
use std::collections::VecDeque;
use std::io::{BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

pub(crate) const HELLO_DEADLINE: Duration = Duration::from_secs(10);
pub(crate) const SYNTHESIS_DEADLINE: Duration = Duration::from_secs(30);
pub(crate) const RECOGNITION_DEADLINE: Duration = Duration::from_secs(60);
pub(crate) const LOAD_DEADLINE: Duration = Duration::from_secs(60);
pub(crate) const IDLE_LIMIT: Duration = Duration::from_secs(5 * 60);
/// How often a waiting request looks at its cancel flag.
const POLL: Duration = Duration::from_millis(25);
/// The newest helper messages kept for a failure's diagnostic.
const STDERR_TAIL_BYTES: usize = 4096;

/// How long the supervisor waits; shorter in tests.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Deadlines {
    pub(crate) hello: Duration,
    pub(crate) load: Duration,
    pub(crate) synthesis: Duration,
    pub(crate) recognition: Duration,
    pub(crate) idle: Duration,
}

impl Default for Deadlines {
    fn default() -> Self {
        Self {
            hello: HELLO_DEADLINE,
            load: LOAD_DEADLINE,
            synthesis: SYNTHESIS_DEADLINE,
            recognition: RECOGNITION_DEADLINE,
            idle: IDLE_LIMIT,
        }
    }
}

/// Where the installed helper is, which directory it starts in and which version it must report.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct HelperLaunch {
    pub(crate) executable: PathBuf,
    /// The speech directory: the helper's working directory, which every model path is relative to.
    pub(crate) directory: PathBuf,
    pub(crate) version: String,
}

/// A voice's files: espeak-ng's data, or a lexicon with its text rules. Like the recognizer's
/// files they are relative to [`HelperLaunch::directory`], never absolute: the helper's C++
/// libraries append names with `/`, which Windows does not accept behind the `\\?\` of a canonical
/// path, and an absolute path can hold a user name that is not ASCII.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct VoiceFiles {
    pub(crate) model: PathBuf,
    pub(crate) tokens: PathBuf,
    pub(crate) pronunciation: Pronunciation,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Pronunciation {
    Espeak(PathBuf),
    Lexicon {
        lexicon: PathBuf,
        rules: Vec<PathBuf>,
    },
}

/// The recognizer's files, relative to [`HelperLaunch::directory`] as a voice's are.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RecognizerFiles {
    pub(crate) encoder: PathBuf,
    pub(crate) decoder: PathBuf,
    pub(crate) tokens: PathBuf,
}

/// Synthesized speech: mono samples at `sample_rate`.
#[derive(Debug)]
pub(crate) struct Speech {
    pub(crate) sample_rate: u32,
    pub(crate) samples: Vec<f32>,
}

/// Why a request ended without its result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum HelperFailure {
    /// The owner no longer wants the result.
    Cancelled,
    /// The helper did not start, answered `hello` wrongly or late, or exited.
    Unavailable(String),
    /// The helper missed the request's deadline and was stopped.
    TimedOut,
    /// The helper refused or failed the request.
    Failed { code: ErrorCode, message: String },
    /// The app is shutting down.
    ShutDown,
}

impl From<HelperFailure> for Error {
    /// The renderer gets a fixed sentence per failure: the helper's own words and its stderr can
    /// hold native paths and library internals, so they go to the log only.
    fn from(failure: HelperFailure) -> Self {
        match failure {
            HelperFailure::Cancelled | HelperFailure::ShutDown => Error::Cancellation,
            HelperFailure::Unavailable(detail) => {
                log::warn!("speech helper unavailable: {detail}");
                Error::Conflict("the speech program is not available".into())
            }
            HelperFailure::TimedOut => {
                Error::Conflict("the speech program did not answer in time".into())
            }
            HelperFailure::Failed { code, message } => {
                log::warn!("speech helper refused ({code:?}): {message}");
                Error::Conflict(
                    match code {
                        ErrorCode::LoadFailed | ErrorCode::NotLoaded => {
                            "the voice or the speech recognition could not be loaded"
                        }
                        ErrorCode::SynthesisFailed => "the voice could not speak this text",
                        ErrorCode::RecognitionFailed => "the speech could not be recognized",
                        ErrorCode::BadFrame | ErrorCode::BadRequest => {
                            "the speech program did not understand Studio"
                        }
                    }
                    .into(),
                )
            }
        }
    }
}

enum Work {
    Synthesize {
        voice: VoiceFiles,
        text: String,
        speed: f32,
    },
    Recognize {
        recognizer: RecognizerFiles,
        sample_rate: u32,
        samples: Vec<f32>,
    },
}

enum Outcome {
    Speech(Speech),
    Text(String),
}

enum Command {
    Run {
        launch: HelperLaunch,
        // Boxed: a voice's paths make the work far larger than the other commands.
        work: Box<Work>,
        cancelled: Arc<AtomicBool>,
        reply: tokio::sync::oneshot::Sender<Result<Outcome, HelperFailure>>,
    },
    /// Stops the child so its files can be removed or replaced; spawning stays allowed.
    Retire(tokio::sync::oneshot::Sender<()>),
    /// Stops the child and refuses every later request: the app is exiting.
    Seal(tokio::sync::oneshot::Sender<()>),
}

/// The handle the rest of the app holds; cloning it shares the one supervisor thread.
#[derive(Clone)]
pub(crate) struct HelperSupervisor {
    commands: mpsc::Sender<Command>,
    /// Set by `retire` and `shutdown` before their command: whatever the actor is waiting for
    /// (a greeting, a load, a synthesis) stops at once, so they never wait behind it.
    interrupt: Arc<AtomicBool>,
}

impl HelperSupervisor {
    pub(crate) fn start() -> Self {
        let (commands, receiver) = mpsc::channel();
        let interrupt = Arc::new(AtomicBool::new(false));
        let actor = Actor::new(
            Box::new(spawn_process),
            Deadlines::default(),
            interrupt.clone(),
        );
        std::thread::Builder::new()
            .name("speech-helper".into())
            .spawn(move || actor.run(receiver))
            // A thread that cannot start at app start is an unusable system, not a user input.
            .expect("the speech helper supervisor thread starts");
        Self {
            commands,
            interrupt,
        }
    }

    #[cfg(test)]
    pub(crate) fn start_with(spawner: Spawner, deadlines: Deadlines) -> Self {
        let (commands, receiver) = mpsc::channel();
        let interrupt = Arc::new(AtomicBool::new(false));
        let actor = Actor::new(spawner, deadlines, interrupt.clone());
        std::thread::spawn(move || actor.run(receiver));
        Self {
            commands,
            interrupt,
        }
    }

    async fn run(
        &self,
        launch: HelperLaunch,
        work: Work,
        cancelled: Arc<AtomicBool>,
    ) -> Result<Outcome, HelperFailure> {
        let (reply, answer) = tokio::sync::oneshot::channel();
        self.commands
            .send(Command::Run {
                launch,
                work: Box::new(work),
                cancelled,
                reply,
            })
            .map_err(|_| HelperFailure::ShutDown)?;
        answer.await.map_err(|_| HelperFailure::ShutDown)?
    }

    /// Speaks `text`; setting `cancelled` ends the wait (and the helper's synthesis) early.
    pub(crate) async fn synthesize(
        &self,
        launch: HelperLaunch,
        voice: VoiceFiles,
        text: String,
        speed: f32,
        cancelled: Arc<AtomicBool>,
    ) -> Result<Speech, HelperFailure> {
        match self
            .run(launch, Work::Synthesize { voice, text, speed }, cancelled)
            .await?
        {
            Outcome::Speech(speech) => Ok(speech),
            Outcome::Text(_) => Err(HelperFailure::Unavailable("unexpected text".into())),
        }
    }

    /// Writes down what the samples say; setting `cancelled` stops the helper, because a
    /// recognition cannot be interrupted otherwise.
    pub(crate) async fn recognize(
        &self,
        launch: HelperLaunch,
        recognizer: RecognizerFiles,
        sample_rate: u32,
        samples: Vec<f32>,
        cancelled: Arc<AtomicBool>,
    ) -> Result<String, HelperFailure> {
        match self
            .run(
                launch,
                Work::Recognize {
                    recognizer,
                    sample_rate,
                    samples,
                },
                cancelled,
            )
            .await?
        {
            Outcome::Text(text) => Ok(text),
            Outcome::Speech(_) => Err(HelperFailure::Unavailable("unexpected audio".into())),
        }
    }

    /// Stops the child before its files are removed or replaced.
    pub(crate) async fn retire(&self) {
        let (reply, done) = tokio::sync::oneshot::channel();
        self.interrupt.store(true, Ordering::SeqCst);
        if self.commands.send(Command::Retire(reply)).is_ok() {
            let _ = done.await;
        }
    }

    /// Stops the child for good; every later request fails with [`HelperFailure::ShutDown`].
    pub(crate) async fn shutdown(&self) {
        let (reply, done) = tokio::sync::oneshot::channel();
        self.interrupt.store(true, Ordering::SeqCst);
        if self.commands.send(Command::Seal(reply)).is_ok() {
            let _ = done.await;
        }
    }
}

/// The two ends of a started helper: requests in, frames out.
pub(crate) struct Process {
    pub(crate) input: Box<dyn std::io::Write + Send>,
    pub(crate) output: Box<dyn Read + Send>,
    pub(crate) child: Option<Child>,
    pub(crate) stderr_tail: Arc<Mutex<VecDeque<u8>>>,
}

pub(crate) type Spawner = Box<dyn FnMut(&HelperLaunch) -> std::io::Result<Process> + Send>;

fn spawn_process(launch: &HelperLaunch) -> std::io::Result<Process> {
    let mut command = std::process::Command::new(&launch.executable);
    command
        .current_dir(&launch.directory)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
    }
    let mut child = command.spawn()?;
    match attach(&mut child) {
        Ok(Attached {
            input,
            output,
            stderr_tail,
        }) => Ok(Process {
            input: Box::new(input),
            output: Box::new(BufReader::new(output)),
            child: Some(child),
            stderr_tail,
        }),
        Err(error) => {
            // A child the supervisor cannot talk to is stopped and reaped here, never left behind.
            let _ = child.kill();
            let _ = child.wait();
            Err(error)
        }
    }
}

/// A started child's pipes, with a thread draining its stderr into `stderr_tail`.
struct Attached {
    input: ChildStdin,
    output: std::process::ChildStdout,
    stderr_tail: Arc<Mutex<VecDeque<u8>>>,
}

fn attach(child: &mut Child) -> std::io::Result<Attached> {
    let input: ChildStdin = child
        .stdin
        .take()
        .ok_or_else(|| std::io::Error::other("no stdin"))?;
    let output = child
        .stdout
        .take()
        .ok_or_else(|| std::io::Error::other("no stdout"))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| std::io::Error::other("no stderr"))?;
    // stderr is drained so a chatty library never blocks the helper on a full pipe; only the
    // newest bytes are kept.
    let stderr_tail = Arc::new(Mutex::new(VecDeque::new()));
    let tail = stderr_tail.clone();
    std::thread::Builder::new()
        .name("speech-helper-stderr".into())
        .spawn(move || {
            let mut stderr = stderr;
            let mut buffer = [0u8; 1024];
            while let Ok(read) = stderr.read(&mut buffer) {
                if read == 0 {
                    break;
                }
                let mut tail = tail.lock().unwrap_or_else(|e| e.into_inner());
                tail.extend(&buffer[..read]);
                while tail.len() > STDERR_TAIL_BYTES {
                    tail.pop_front();
                }
            }
        })?;
    Ok(Attached {
        input,
        output,
        stderr_tail,
    })
}

/// One running child: its input, the frames its own reader thread parsed, and what it has loaded.
struct Running {
    launch: HelperLaunch,
    input: Box<dyn std::io::Write + Send>,
    frames: mpsc::Receiver<Result<(Response, Vec<f32>), String>>,
    child: Option<Child>,
    stderr_tail: Arc<Mutex<VecDeque<u8>>>,
    voice: Option<VoiceFiles>,
    recognizer: Option<RecognizerFiles>,
}

impl Running {
    fn stderr(&self) -> String {
        let tail = self.stderr_tail.lock().unwrap_or_else(|e| e.into_inner());
        String::from_utf8_lossy(&tail.iter().copied().collect::<Vec<_>>()).into_owned()
    }
}

impl Drop for Running {
    /// Kills and reaps the child; best effort, never panics (it may run while unwinding).
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

struct Actor {
    spawner: Spawner,
    deadlines: Deadlines,
    running: Option<Running>,
    next_id: AtomicU64,
    last_used: Instant,
    sealed: bool,
    interrupt: Arc<AtomicBool>,
}

/// What waiting for one answer can end in.
enum Wait {
    Answer(Response, Vec<f32>),
    Cancelled,
    TimedOut,
    Gone(String),
}

impl Actor {
    fn new(spawner: Spawner, deadlines: Deadlines, interrupt: Arc<AtomicBool>) -> Self {
        Self {
            spawner,
            deadlines,
            running: None,
            next_id: AtomicU64::new(1),
            last_used: Instant::now(),
            sealed: false,
            interrupt,
        }
    }

    fn run(mut self, commands: mpsc::Receiver<Command>) {
        loop {
            let check = self.deadlines.idle.min(Duration::from_secs(10));
            let command = match commands.recv_timeout(check) {
                Ok(command) => command,
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if self.running.is_some() && self.last_used.elapsed() >= self.deadlines.idle {
                        self.running = None;
                    }
                    continue;
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            };
            match command {
                Command::Run {
                    launch,
                    work,
                    cancelled,
                    reply,
                } => {
                    let result = if self.sealed {
                        Err(HelperFailure::ShutDown)
                    } else {
                        self.execute(launch, *work, &cancelled)
                    };
                    self.last_used = Instant::now();
                    let _ = reply.send(result);
                }
                Command::Retire(reply) => {
                    self.running = None;
                    self.interrupt.store(false, Ordering::SeqCst);
                    let _ = reply.send(());
                }
                Command::Seal(reply) => {
                    self.sealed = true;
                    self.running = None;
                    let _ = reply.send(());
                }
            }
        }
        self.running = None;
    }

    fn fresh_id(&self) -> u64 {
        self.next_id.fetch_add(1, Ordering::Relaxed)
    }

    /// The running child for `launch`, started and greeted if there is none (or another one).
    /// A cancel or an interrupt during the greeting stops the new child.
    fn ensure_running(
        &mut self,
        launch: &HelperLaunch,
        cancelled: &AtomicBool,
    ) -> Result<&mut Running, HelperFailure> {
        if self
            .running
            .as_ref()
            .is_some_and(|running| running.launch != *launch)
        {
            self.running = None;
        }
        if let Some(running) = self.running.take() {
            return Ok(self.running.insert(running));
        }
        let process = (self.spawner)(launch)
            .map_err(|error| HelperFailure::Unavailable(format!("it did not start: {error}")))?;
        let (sender, frames) = mpsc::channel();
        let mut output = process.output;
        // Owned before anything else can fail: dropping it kills and reaps the child.
        let mut running = Running {
            launch: launch.clone(),
            input: process.input,
            frames,
            child: process.child,
            stderr_tail: process.stderr_tail,
            voice: None,
            recognizer: None,
        };
        std::thread::Builder::new()
            .name("speech-helper-frames".into())
            .spawn(move || loop {
                let frame = read_response(&mut output, MAX_PAYLOAD_BYTES);
                let end = frame.is_err();
                if sender
                    .send(frame.map_err(|error| error.to_string()))
                    .is_err()
                    || end
                {
                    break;
                }
            })
            .map_err(|error| HelperFailure::Unavailable(error.to_string()))?;
        let id = self.fresh_id();
        let interrupt = self.interrupt.clone();
        let stop = || cancelled.load(Ordering::SeqCst) || interrupt.load(Ordering::SeqCst);
        let greeting = send(&mut running, &Request::Hello { id }, &[])
            .map(|()| wait(&running, id, self.deadlines.hello, &stop));
        match greeting {
            Ok(Wait::Answer(
                Response::Hello {
                    protocol, version, ..
                },
                _,
            )) if protocol == PROTOCOL_VERSION && version == launch.version => {}
            // In every other case `running` drops here: the child is killed and reaped.
            Ok(Wait::Answer(
                Response::Hello {
                    protocol, version, ..
                },
                _,
            )) => {
                return Err(HelperFailure::Unavailable(format!(
                    "it speaks protocol {protocol} as version {version}, expected protocol {PROTOCOL_VERSION} as version {}",
                    launch.version
                )));
            }
            Ok(Wait::Cancelled) => return Err(HelperFailure::Cancelled),
            Ok(Wait::TimedOut) => {
                return Err(HelperFailure::Unavailable(
                    "it did not greet in time".into(),
                ))
            }
            Ok(other) => {
                return Err(HelperFailure::Unavailable(format!(
                    "it greeted wrongly: {} {}",
                    describe(&other),
                    running.stderr()
                )))
            }
            Err(failure) => return Err(failure),
        }
        Ok(self.running.insert(running))
    }

    fn execute(
        &mut self,
        launch: HelperLaunch,
        work: Work,
        cancelled: &AtomicBool,
    ) -> Result<Outcome, HelperFailure> {
        if cancelled.load(Ordering::SeqCst) {
            return Err(HelperFailure::Cancelled);
        }
        let result = self.execute_inner(&launch, work, cancelled);
        // A child that failed, timed out, was preempted or is gone is not reused.
        if matches!(
            result,
            Err(HelperFailure::Unavailable(_)) | Err(HelperFailure::TimedOut)
        ) {
            self.running = None;
        }
        result
    }

    fn execute_inner(
        &mut self,
        launch: &HelperLaunch,
        work: Work,
        cancelled: &AtomicBool,
    ) -> Result<Outcome, HelperFailure> {
        let deadlines = self.deadlines;
        let interrupt = self.interrupt.clone();
        let interrupted = || interrupt.load(Ordering::SeqCst);
        let stop = || cancelled.load(Ordering::SeqCst) || interrupted();
        match work {
            Work::Synthesize { voice, text, speed } => {
                let load_id = self.fresh_id();
                let id = self.fresh_id();
                let running = self.ensure_running(launch, cancelled)?;
                if running.voice.as_ref() != Some(&voice) {
                    running.voice = None;
                    send(running, &load_voice(load_id, &voice)?, &[])?;
                    if let Err(failure) = expect_ready(running, load_id, &stop, deadlines.load) {
                        // A load cut short leaves the child mid-load: it is not reused.
                        if failure == HelperFailure::Cancelled {
                            self.running = None;
                        }
                        return Err(failure);
                    }
                    running.voice = Some(voice);
                }
                send(running, &Request::Synthesize { id, text, speed }, &[])?;
                let mut cancel_sent = false;
                let started = Instant::now();
                loop {
                    let remaining = deadlines.synthesis.saturating_sub(started.elapsed());
                    // Once the cancel is sent, the request's flag has done its work: the wait reads
                    // frames until the helper's answer, an interrupt or the deadline.
                    let outcome = if cancel_sent {
                        wait(running, id, remaining, &interrupted)
                    } else {
                        wait(running, id, remaining, &stop)
                    };
                    match outcome {
                        Wait::Answer(Response::Audio { sample_rate, .. }, samples) => {
                            return if cancel_sent {
                                Err(HelperFailure::Cancelled)
                            } else {
                                Ok(Outcome::Speech(Speech {
                                    sample_rate,
                                    samples,
                                }))
                            };
                        }
                        Wait::Answer(Response::Cancelled { .. }, _) => {
                            return Err(HelperFailure::Cancelled)
                        }
                        Wait::Answer(Response::Error { code, message, .. }, _) => {
                            return Err(HelperFailure::Failed { code, message })
                        }
                        Wait::Answer(other, _) => {
                            return Err(HelperFailure::Unavailable(format!(
                                "it answered a synthesis with {other:?}"
                            )))
                        }
                        Wait::Cancelled if interrupted() => {
                            // Retire or shutdown: the child goes now, not after the synthesis.
                            self.running = None;
                            return Err(HelperFailure::Cancelled);
                        }
                        Wait::Cancelled => {
                            // The helper stops the synthesis at its next progress callback and
                            // answers `cancelled`; the answer is still awaited so the pipe stays
                            // in step.
                            cancel_sent = true;
                            send(running, &Request::Cancel { id }, &[])?;
                        }
                        Wait::TimedOut => return Err(HelperFailure::TimedOut),
                        Wait::Gone(message) => return Err(HelperFailure::Unavailable(message)),
                    }
                }
            }
            Work::Recognize {
                recognizer,
                sample_rate,
                samples,
            } => {
                let load_id = self.fresh_id();
                let id = self.fresh_id();
                let running = self.ensure_running(launch, cancelled)?;
                if running.recognizer.as_ref() != Some(&recognizer) {
                    running.recognizer = None;
                    send(running, &load_recognizer(load_id, &recognizer)?, &[])?;
                    if let Err(failure) = expect_ready(running, load_id, &stop, deadlines.load) {
                        if failure == HelperFailure::Cancelled {
                            self.running = None;
                        }
                        return Err(failure);
                    }
                    running.recognizer = Some(recognizer);
                }
                let request = Request::Recognize {
                    id,
                    sample_rate,
                    payload_bytes: samples.len() * 4,
                };
                send(running, &request, &samples)?;
                match wait(running, id, deadlines.recognition, &stop) {
                    Wait::Answer(Response::Text { text, .. }, _) => Ok(Outcome::Text(text)),
                    Wait::Answer(Response::Error { code, message, .. }, _) => {
                        Err(HelperFailure::Failed { code, message })
                    }
                    Wait::Answer(other, _) => Err(HelperFailure::Unavailable(format!(
                        "it answered a recognition with {other:?}"
                    ))),
                    Wait::Cancelled => {
                        // A recognition cannot be interrupted: the child is preempted.
                        self.running = None;
                        Err(HelperFailure::Cancelled)
                    }
                    Wait::TimedOut => Err(HelperFailure::TimedOut),
                    Wait::Gone(message) => Err(HelperFailure::Unavailable(message)),
                }
            }
        }
    }
}

fn describe(wait: &Wait) -> String {
    match wait {
        Wait::Answer(response, _) => format!("{response:?}"),
        Wait::Cancelled => "cancelled".into(),
        Wait::TimedOut => "timed out".into(),
        Wait::Gone(message) => message.clone(),
    }
}

/// A path as the helper's frames carry it: text. A path that is not valid text cannot be sent.
fn path_text(path: &std::path::Path) -> Result<String, HelperFailure> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| HelperFailure::Unavailable(format!("{} is not valid text", path.display())))
}

pub(super) fn load_voice(id: u64, voice: &VoiceFiles) -> Result<Request, HelperFailure> {
    let (data_dir, lexicon, rule_fsts) = match &voice.pronunciation {
        Pronunciation::Espeak(data) => (Some(path_text(data)?), None, Vec::new()),
        Pronunciation::Lexicon { lexicon, rules } => (
            None,
            Some(path_text(lexicon)?),
            rules
                .iter()
                .map(|rule| path_text(rule))
                .collect::<Result<_, _>>()?,
        ),
    };
    Ok(Request::LoadVoice {
        id,
        model: path_text(&voice.model)?,
        tokens: path_text(&voice.tokens)?,
        data_dir,
        lexicon,
        rule_fsts,
    })
}

pub(super) fn load_recognizer(
    id: u64,
    recognizer: &RecognizerFiles,
) -> Result<Request, HelperFailure> {
    Ok(Request::LoadRecognizer {
        id,
        encoder: path_text(&recognizer.encoder)?,
        decoder: path_text(&recognizer.decoder)?,
        tokens: path_text(&recognizer.tokens)?,
    })
}

fn send(running: &mut Running, request: &Request, samples: &[f32]) -> Result<(), HelperFailure> {
    write_request(&mut running.input, request, samples)
        .map_err(|error| HelperFailure::Unavailable(format!("writing failed: {error}")))
}

/// Waits for a load's `ready`. Stopping (a cancel or an interrupt) ends the wait at once; the
/// caller then drops the child, which is in the middle of the load.
fn expect_ready(
    running: &mut Running,
    id: u64,
    stop: &dyn Fn() -> bool,
    deadline: Duration,
) -> Result<(), HelperFailure> {
    match wait(running, id, deadline, stop) {
        Wait::Answer(Response::Ready { .. }, _) => Ok(()),
        Wait::Answer(Response::Error { code, message, .. }, _) => {
            Err(HelperFailure::Failed { code, message })
        }
        Wait::Cancelled => Err(HelperFailure::Cancelled),
        Wait::TimedOut => Err(HelperFailure::TimedOut),
        other => Err(HelperFailure::Unavailable(format!(
            "it answered a load with {}",
            describe(&other)
        ))),
    }
}

/// Waits for the answer to request `id` until `stop` says so or the deadline passes; answers to
/// other ids (late answers to requests whose owner gave up) are dropped.
fn wait(running: &Running, id: u64, deadline: Duration, stop: &dyn Fn() -> bool) -> Wait {
    let started = Instant::now();
    loop {
        if stop() {
            return Wait::Cancelled;
        }
        let remaining = deadline.saturating_sub(started.elapsed());
        if remaining.is_zero() {
            return Wait::TimedOut;
        }
        match running.frames.recv_timeout(remaining.min(POLL)) {
            Ok(Ok((response, samples))) => {
                if response_id(&response) == Some(id) {
                    return Wait::Answer(response, samples);
                }
                if let Response::Error {
                    id: None, message, ..
                } = response
                {
                    return Wait::Gone(format!("it refused the stream: {message}"));
                }
            }
            Ok(Err(message)) => return Wait::Gone(format!("{message} {}", running.stderr())),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Wait::Gone(format!("it exited: {}", running.stderr()))
            }
        }
    }
}

fn response_id(response: &Response) -> Option<u64> {
    match response {
        Response::Hello { id, .. }
        | Response::Ready { id }
        | Response::Audio { id, .. }
        | Response::Text { id, .. }
        | Response::Cancelled { id } => Some(*id),
        Response::Error { id, .. } => *id,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech::protocol::{read_request, write_response, Request};
    use std::sync::atomic::AtomicUsize;
    use tokio::sync::Notify;

    /// How the fake helper behaves.
    #[derive(Clone, Copy, PartialEq)]
    enum Fake {
        Good,
        WrongVersion,
        Silent,
        /// Leaves its first synthesis unanswered until it is cancelled; answers later ones.
        WaitsForCancel,
        /// Answers a synthesis with half a frame and exits.
        DiesMidFrame,
        /// Sends an answer for another request before the right one.
        StaleFirst,
        /// Never answers a load.
        SlowLoad,
        /// Never answers a recognition.
        SlowRecognition,
    }

    fn launch() -> HelperLaunch {
        HelperLaunch {
            executable: PathBuf::from("/fake/chessriddle-speech"),
            directory: PathBuf::from("/fake"),
            version: "1.0.0".into(),
        }
    }

    fn voice() -> VoiceFiles {
        VoiceFiles {
            model: "fake/model.onnx".into(),
            tokens: "fake/tokens.txt".into(),
            pronunciation: Pronunciation::Espeak("fake/espeak-ng-data".into()),
        }
    }

    /// Long enough that a child which answers is never late, even on a loaded machine that leaves
    /// its thread unscheduled for seconds.
    const GENEROUS: Duration = Duration::from_secs(60);
    /// For the one limit a test expects to run out.
    const SHORT: Duration = Duration::from_millis(100);
    /// "At once" for a cancel or an interrupt: far below the load it must not wait out, and far
    /// above what a loaded machine adds.
    const PROMPT: Duration = Duration::from_secs(20);

    /// A test that expects a timeout shortens only that phase, and lets no answering child run
    /// through it.
    fn deadlines() -> Deadlines {
        Deadlines {
            hello: GENEROUS,
            load: GENEROUS,
            synthesis: GENEROUS,
            recognition: GENEROUS,
            idle: GENEROUS,
        }
    }

    /// What the fake children report to the test.
    #[derive(Default)]
    struct Children {
        spawned: AtomicUsize,
        /// A child received a load, synthesis or recognition it leaves unanswered.
        held: Notify,
        /// The supervisor closed a child's input.
        stopped: Notify,
    }

    impl Children {
        fn spawned(&self) -> usize {
            self.spawned.load(Ordering::SeqCst)
        }
    }

    async fn signalled(signal: &Notify) {
        tokio::time::timeout(GENEROUS, signal.notified())
            .await
            .expect("the fake child never signalled");
    }

    /// A cancel flag that is set once a child holds a request.
    fn cancel_once_held(children: &Arc<Children>) -> Arc<AtomicBool> {
        let cancelled = flag();
        let (children, setter) = (children.clone(), cancelled.clone());
        tokio::spawn(async move {
            signalled(&children.held).await;
            setter.store(true, Ordering::SeqCst);
        });
        cancelled
    }

    /// A spawner whose children are threads speaking the protocol; `behaviour(n)` decides how the
    /// n-th child (from 0) behaves.
    fn spawner(behaviour: fn(usize) -> Fake, children: Arc<Children>) -> Spawner {
        Box::new(move |_launch| {
            let children = children.clone();
            let n = children.spawned.fetch_add(1, Ordering::SeqCst);
            let fake = behaviour(n);
            let (requests_out, requests_in) = std::io::pipe()?;
            let (responses_out, responses_in) = std::io::pipe()?;
            std::thread::spawn(move || {
                let mut input = requests_out;
                let mut output = responses_in;
                let mut cancel_for: Option<u64> = None;
                let mut waited = false;
                while let Ok(Some((request, _samples))) = read_request(&mut input) {
                    let response = match request {
                        Request::Hello { id } => match fake {
                            Fake::Silent => continue,
                            Fake::WrongVersion => Response::Hello {
                                id,
                                protocol: PROTOCOL_VERSION,
                                version: "0.9.0".into(),
                            },
                            _ => Response::Hello {
                                id,
                                protocol: PROTOCOL_VERSION,
                                version: "1.0.0".into(),
                            },
                        },
                        Request::LoadVoice { .. } | Request::LoadRecognizer { .. }
                            if fake == Fake::SlowLoad =>
                        {
                            children.held.notify_one();
                            continue;
                        }
                        Request::LoadVoice { id, .. } | Request::LoadRecognizer { id, .. } => {
                            Response::Ready { id }
                        }
                        Request::Synthesize { id, .. } => match fake {
                            Fake::WaitsForCancel if !waited => {
                                waited = true;
                                cancel_for = Some(id);
                                children.held.notify_one();
                                continue;
                            }
                            Fake::StaleFirst => {
                                let _ = write_response(
                                    &mut output,
                                    &Response::Audio {
                                        id: id + 1000,
                                        sample_rate: 16000,
                                        payload_bytes: 4,
                                    },
                                    &[9.0],
                                );
                                let _ = write_response(
                                    &mut output,
                                    &Response::Audio {
                                        id,
                                        sample_rate: 16000,
                                        payload_bytes: 8,
                                    },
                                    &[0.25, -0.25],
                                );
                                continue;
                            }
                            Fake::DiesMidFrame => {
                                use std::io::Write;
                                let _ = output.write_all(&[200, 0, 0, 0, b'{']);
                                return;
                            }
                            _ => {
                                let _ = write_response(
                                    &mut output,
                                    &Response::Audio {
                                        id,
                                        sample_rate: 16000,
                                        payload_bytes: 8,
                                    },
                                    &[0.25, -0.25],
                                );
                                continue;
                            }
                        },
                        Request::Recognize { .. } if fake == Fake::SlowRecognition => {
                            children.held.notify_one();
                            continue;
                        }
                        Request::Recognize { id, .. } => Response::Text {
                            id,
                            text: "Springer f3".into(),
                        },
                        Request::Cancel { id } => {
                            if cancel_for == Some(id) {
                                cancel_for = None;
                                Response::Cancelled { id }
                            } else {
                                continue;
                            }
                        }
                    };
                    if write_response(&mut output, &response, &[]).is_err() {
                        return;
                    }
                }
                children.stopped.notify_one();
            });
            Ok(Process {
                input: Box::new(requests_in),
                output: Box::new(responses_out),
                child: None,
                stderr_tail: Arc::default(),
            })
        })
    }

    fn supervisor_with(
        behaviour: fn(usize) -> Fake,
        deadlines: Deadlines,
    ) -> (HelperSupervisor, Arc<Children>) {
        let children = Arc::<Children>::default();
        (
            HelperSupervisor::start_with(spawner(behaviour, children.clone()), deadlines),
            children,
        )
    }

    fn supervisor(behaviour: fn(usize) -> Fake) -> (HelperSupervisor, Arc<Children>) {
        supervisor_with(behaviour, deadlines())
    }

    fn recognizer() -> RecognizerFiles {
        RecognizerFiles {
            encoder: "fake/encoder.onnx".into(),
            decoder: "fake/decoder.onnx".into(),
            tokens: "fake/tokens.txt".into(),
        }
    }

    #[cfg(unix)]
    #[test]
    fn the_helper_starts_in_the_speech_directory() {
        let directory = tempfile::tempdir().unwrap();
        let directory = std::fs::canonicalize(directory.path()).unwrap();
        let mut process = spawn_process(&HelperLaunch {
            executable: "/bin/pwd".into(),
            directory: directory.clone(),
            version: String::new(),
        })
        .unwrap();
        let mut printed = String::new();
        process.output.read_to_string(&mut printed).unwrap();
        process.child.unwrap().wait().unwrap();
        assert_eq!(printed.trim_end(), directory.to_str().unwrap());
    }

    #[tokio::test]
    async fn an_answer_to_another_request_is_dropped_and_the_request_gets_its_own() {
        let (supervisor, _) = supervisor(|_| Fake::StaleFirst);
        let speech = supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, flag())
            .await
            .unwrap();
        assert_eq!(speech.samples, [0.25, -0.25]);
    }

    #[tokio::test]
    async fn a_cancel_during_a_voice_load_stops_that_child_at_once() {
        let (supervisor, children) =
            supervisor(|n| if n == 0 { Fake::SlowLoad } else { Fake::Good });
        let cancelled = flag();
        let loading = {
            let (supervisor, cancelled) = (supervisor.clone(), cancelled.clone());
            tokio::spawn(async move {
                supervisor
                    .synthesize(launch(), voice(), "a".into(), 1.0, cancelled)
                    .await
            })
        };
        signalled(&children.held).await;
        let started = Instant::now();
        cancelled.store(true, Ordering::SeqCst);
        assert_eq!(
            loading.await.unwrap().unwrap_err(),
            HelperFailure::Cancelled
        );
        assert!(started.elapsed() < PROMPT);
        // The child left mid-load is not reused.
        assert!(supervisor
            .synthesize(launch(), voice(), "b".into(), 1.0, flag())
            .await
            .is_ok());
        assert_eq!(children.spawned(), 2);
    }

    #[tokio::test]
    async fn retire_and_shutdown_do_not_wait_behind_a_load() {
        for sealing in [false, true] {
            let (supervisor, children) =
                supervisor(|n| if n == 0 { Fake::SlowLoad } else { Fake::Good });
            let loading = {
                let supervisor = supervisor.clone();
                tokio::spawn(async move {
                    supervisor
                        .synthesize(launch(), voice(), "a".into(), 1.0, flag())
                        .await
                })
            };
            signalled(&children.held).await;
            let started = Instant::now();
            if sealing {
                supervisor.shutdown().await;
            } else {
                supervisor.retire().await;
            }
            assert!(started.elapsed() < PROMPT, "sealing: {sealing}");
            assert_eq!(
                loading.await.unwrap().unwrap_err(),
                HelperFailure::Cancelled,
                "sealing: {sealing}"
            );
            let next = supervisor
                .synthesize(launch(), voice(), "b".into(), 1.0, flag())
                .await;
            if sealing {
                assert_eq!(next.unwrap_err(), HelperFailure::ShutDown);
            } else {
                // A retire leaves the supervisor usable: the next request starts a fresh child.
                assert!(next.is_ok());
                assert_eq!(children.spawned(), 2);
            }
        }
    }

    #[tokio::test]
    async fn an_idle_child_is_stopped_and_the_next_request_starts_another() {
        let (supervisor, children) = supervisor_with(
            |_| Fake::Good,
            Deadlines {
                idle: SHORT,
                ..deadlines()
            },
        );
        assert!(supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, flag())
            .await
            .is_ok());
        signalled(&children.stopped).await;
        assert_eq!(children.spawned(), 1);
        assert!(supervisor
            .synthesize(launch(), voice(), "b".into(), 1.0, flag())
            .await
            .is_ok());
        assert_eq!(children.spawned(), 2);
    }

    fn flag() -> Arc<AtomicBool> {
        Arc::new(AtomicBool::new(false))
    }

    #[tokio::test]
    async fn requests_share_one_child_and_get_their_own_answers() {
        let (supervisor, children) = supervisor(|_| Fake::Good);
        let (a, b) = tokio::join!(
            supervisor.synthesize(launch(), voice(), "a".into(), 1.0, flag()),
            supervisor.recognize(launch(), recognizer(), 16000, vec![0.0; 16], flag()),
        );
        assert_eq!(a.unwrap().samples, [0.25, -0.25]);
        assert_eq!(b.unwrap(), "Springer f3");
        assert_eq!(children.spawned(), 1);
    }

    #[tokio::test]
    async fn a_wrong_version_stops_the_child_and_the_next_request_starts_afresh() {
        let (supervisor, children) = supervisor(|n| {
            if n == 0 {
                Fake::WrongVersion
            } else {
                Fake::Good
            }
        });
        let wrong = supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, flag())
            .await;
        assert!(
            matches!(wrong, Err(HelperFailure::Unavailable(message)) if message.contains("0.9.0"))
        );
        assert!(supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, flag())
            .await
            .is_ok());
        assert_eq!(children.spawned(), 2);
    }

    #[tokio::test]
    async fn a_missing_greeting_stops_the_child_and_the_next_request_starts_another() {
        // Both children stay silent: one that answers would have to beat the short deadline.
        let (supervisor, children) = supervisor_with(
            |_| Fake::Silent,
            Deadlines {
                hello: SHORT,
                ..deadlines()
            },
        );
        for spawned in [1, 2] {
            let silent = supervisor
                .synthesize(launch(), voice(), "a".into(), 1.0, flag())
                .await;
            assert_eq!(
                silent.unwrap_err(),
                HelperFailure::Unavailable("it did not greet in time".into())
            );
            signalled(&children.stopped).await;
            assert_eq!(children.spawned(), spawned);
        }
    }

    #[tokio::test]
    async fn a_missed_deadline_times_out_and_the_child_is_replaced() {
        let (supervisor, children) = supervisor_with(
            |n| {
                if n == 0 {
                    Fake::WaitsForCancel
                } else {
                    Fake::Good
                }
            },
            Deadlines {
                synthesis: SHORT,
                ..deadlines()
            },
        );
        let late = supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, flag())
            .await;
        assert_eq!(late.unwrap_err(), HelperFailure::TimedOut);
        // A recognition, because the next child's answer must not race the short deadline.
        assert!(supervisor
            .recognize(launch(), recognizer(), 16_000, vec![0.1], flag())
            .await
            .is_ok());
        assert_eq!(children.spawned(), 2);
    }

    #[tokio::test]
    async fn a_cancelled_synthesis_ends_and_the_next_request_gets_its_own_audio() {
        let (supervisor, children) = supervisor(|n| {
            if n == 0 {
                Fake::WaitsForCancel
            } else {
                Fake::Good
            }
        });
        let cancelled = cancel_once_held(&children);
        let first = supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, cancelled)
            .await;
        assert_eq!(first.unwrap_err(), HelperFailure::Cancelled);
        // The same child stays (a cancelled synthesis is not a failure) and answers the next
        // request under its own id.
        let next = supervisor
            .synthesize(launch(), voice(), "b".into(), 1.0, flag())
            .await;
        assert_eq!(next.unwrap().samples, [0.25, -0.25]);
        assert_eq!(children.spawned(), 1);
    }

    #[tokio::test]
    async fn a_cancelled_recognition_ends_its_child_and_the_next_one_runs_in_a_new_child() {
        let (supervisor, children) = supervisor(|n| {
            if n == 0 {
                Fake::SlowRecognition
            } else {
                Fake::Good
            }
        });
        let cancelled = cancel_once_held(&children);
        let replaced = supervisor
            .recognize(launch(), recognizer(), 16_000, vec![0.1], cancelled)
            .await;
        assert_eq!(replaced.unwrap_err(), HelperFailure::Cancelled);
        let next = supervisor
            .recognize(launch(), recognizer(), 16_000, vec![0.1], flag())
            .await;
        assert_eq!(next.unwrap(), "Springer f3");
        assert_eq!(children.spawned(), 2);
    }

    #[tokio::test]
    async fn a_child_cut_off_mid_frame_is_replaced_by_one_whose_greeting_reads_cleanly() {
        let (supervisor, children) = supervisor(|n| {
            if n == 0 {
                Fake::DiesMidFrame
            } else {
                Fake::Good
            }
        });
        let cut = supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, flag())
            .await;
        assert!(matches!(cut, Err(HelperFailure::Unavailable(_))));
        assert!(supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, flag())
            .await
            .is_ok());
        assert_eq!(children.spawned(), 2);
    }

    #[tokio::test]
    async fn a_retired_child_is_started_again_and_a_sealed_supervisor_refuses() {
        let (supervisor, children) = supervisor(|_| Fake::Good);
        assert!(supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, flag())
            .await
            .is_ok());
        supervisor.retire().await;
        assert!(supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, flag())
            .await
            .is_ok());
        assert_eq!(children.spawned(), 2);
        supervisor.shutdown().await;
        let refused = supervisor
            .synthesize(launch(), voice(), "a".into(), 1.0, flag())
            .await;
        assert_eq!(refused.unwrap_err(), HelperFailure::ShutDown);
    }
}
