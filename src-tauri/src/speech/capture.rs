//! Voice input: records the microphone, writes down what it heard and reports through `VoiceInput`.
//!
//! One session at a time, named by the renderer. Starting one replaces the running session
//! (`replaced`); stop ends the recording and recognizes it, cancel drops it, and both apply only
//! to the session they name. A recording stops by itself after [`MAX_RECORDING`]. The audio lives
//! in memory only, as 16 kHz mono, and is dropped once it is recognized. Whisper hears at most
//! 30 seconds at a time, so a longer recording is recognized in windows cut at quiet moments.

use crate::speech::helper::HelperFailure;
use crate::speech::session::CurrentSession;
use serde::Serialize;
use specta::Type;
use std::ops::Range;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

/// The sample rate recognition gets.
pub(crate) const RECOGNITION_RATE: u32 = 16_000;
/// The longest recording; it stops and is recognized by itself then.
pub(crate) const MAX_RECORDING: Duration = Duration::from_secs(120);
/// A level is reported for every block of a tenth of a second.
const BLOCK_SAMPLES: usize = RECOGNITION_RATE as usize / 10;
/// A block whose root mean square stays below this is silence (about −40 dBFS).
const HEARD_RMS: f32 = 0.01;
/// Loudness that fills the composer's ring: a root mean square of a tenth.
const LEVEL_GAIN: f32 = 10.0;
/// A window for Whisper ends at the quietest block between these lengths, in blocks (20–28 s).
const WINDOW_MIN_BLOCKS: usize = 200;
const WINDOW_MAX_BLOCKS: usize = 280;
/// How often the recording looks for new samples and at its controls.
pub(crate) const TICK: Duration = Duration::from_millis(20);
/// A microphone that delivers no samples for this long is gone: the recording ends.
pub(crate) const NO_SAMPLES_LIMIT: Duration = Duration::from_secs(3);

/// What a voice input session reports; the renderer drops events of other session ids.
#[derive(Clone, Debug, Serialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct VoiceInput {
    pub session_id: String,
    pub kind: VoiceInputKind,
}

#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum VoiceInputKind {
    /// How loud the last tenth of a second was, 0.0 to 1.0, while recording.
    Level { level: f32 },
    /// The recording ended and is being written down.
    Recognizing,
    /// The session ended; every session ends exactly once.
    Ended { outcome: VoiceInputOutcome },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum VoiceInputOutcome {
    /// What was said; never empty.
    Text {
        text: String,
    },
    Cancelled,
    Replaced,
    Failed {
        error: VoiceInputError,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum VoiceInputError {
    /// Only silence was recorded, or nothing could be made of it.
    NothingHeard,
    NoMicrophone,
    /// The system does not let Studio use the microphone.
    PermissionDenied,
    RecognizerMissing,
    HelperFailed,
}

/// The audio at the recognition rate, with the loudness of each block.
pub(crate) struct Recorder {
    channels: usize,
    /// Input frames per output sample.
    step: f64,
    /// Where the next output sample lies between `last` and the next input frame.
    position: f64,
    last: Option<f32>,
    /// Samples of an input frame that is not complete yet.
    partial: Vec<f32>,
    samples: Vec<f32>,
    /// Root mean square of every complete block.
    blocks: Vec<f32>,
    limit: usize,
}

impl Recorder {
    pub(crate) fn new(rate: u32, channels: u16) -> Self {
        Self {
            channels: usize::from(channels.max(1)),
            step: f64::from(rate.max(1)) / f64::from(RECOGNITION_RATE),
            position: 0.0,
            last: None,
            partial: Vec::new(),
            samples: Vec::new(),
            blocks: Vec::new(),
            limit: RECOGNITION_RATE as usize * MAX_RECORDING.as_secs() as usize,
        }
    }

    /// Takes interleaved input samples; returns the level of every block they completed.
    pub(crate) fn push(&mut self, interleaved: &[f32]) -> Vec<f32> {
        let before = self.blocks.len();
        for &sample in interleaved {
            self.partial.push(sample);
            if self.partial.len() < self.channels {
                continue;
            }
            let frame = self.partial.iter().sum::<f32>() / self.channels as f32;
            self.partial.clear();
            let Some(last) = self.last.replace(frame) else {
                continue;
            };
            // Linear interpolation between the last frame and this one.
            while self.position < 1.0 && !self.is_full() {
                let t = self.position as f32;
                self.samples.push(last + (frame - last) * t);
                self.position += self.step;
                self.close_block();
            }
            self.position -= 1.0;
        }
        self.blocks[before..]
            .iter()
            .map(|&rms| level(rms))
            .collect()
    }

    fn close_block(&mut self) {
        if self.samples.len().is_multiple_of(BLOCK_SAMPLES) {
            let block = &self.samples[self.samples.len() - BLOCK_SAMPLES..];
            let power = block.iter().map(|s| s * s).sum::<f32>() / BLOCK_SAMPLES as f32;
            self.blocks.push(power.sqrt());
        }
    }

    /// The recording reached its bound.
    pub(crate) fn is_full(&self) -> bool {
        self.samples.len() >= self.limit
    }

    /// Something was recorded and all of it is exactly zero, which no open microphone delivers.
    fn is_digital_silence(&self) -> bool {
        !self.samples.is_empty() && self.samples.iter().all(|&sample| sample == 0.0)
    }

    /// Some block was louder than silence.
    pub(crate) fn heard(&self) -> bool {
        self.heard_in(&(0..self.samples.len()))
    }

    /// Some block of these samples was louder than silence.
    fn heard_in(&self, window: &Range<usize>) -> bool {
        self.blocks[window.start / BLOCK_SAMPLES..window.end / BLOCK_SAMPLES]
            .iter()
            .any(|&rms| rms >= HEARD_RMS)
    }

    /// The windows Whisper hears one at a time: each ends at the quietest block between 20 and
    /// 28 seconds after its start, and the last one takes the rest.
    pub(crate) fn windows(&self) -> Vec<Range<usize>> {
        let mut windows = Vec::new();
        let mut start = 0;
        while self.blocks.len() - start > WINDOW_MAX_BLOCKS {
            let candidates = start + WINDOW_MIN_BLOCKS..start + WINDOW_MAX_BLOCKS;
            let cut = candidates
                .clone()
                .min_by(|&a, &b| self.blocks[a].total_cmp(&self.blocks[b]))
                .unwrap_or(candidates.end);
            windows.push(start * BLOCK_SAMPLES..cut * BLOCK_SAMPLES);
            start = cut;
        }
        windows.push(start * BLOCK_SAMPLES..self.samples.len());
        windows
    }

    pub(crate) fn samples(&self) -> &[f32] {
        &self.samples
    }
}

/// Why nothing was heard. macOS opens the microphone for an app it refuses and delivers zeros.
fn silence_error(digital_silence: bool, macos: bool) -> VoiceInputError {
    if digital_silence && macos {
        VoiceInputError::PermissionDenied
    } else {
        VoiceInputError::NothingHeard
    }
}

/// A block's loudness as the composer shows it: silence near 0, speech towards 1.
fn level(rms: f32) -> f32 {
    (rms * LEVEL_GAIN).sqrt().clamp(0.0, 1.0)
}

/// The controls of the running session, shared with the commands that address it.
#[derive(Default)]
pub(crate) struct SessionControls {
    stopped: AtomicBool,
    cancelled: AtomicBool,
    replaced: AtomicBool,
    recognizing: AtomicBool,
    /// Ends a recognition that runs: raised by cancel, replacement and preemption.
    recognition_cancelled: Arc<AtomicBool>,
}

impl SessionControls {
    fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
    }

    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        self.recognition_cancelled.store(true, Ordering::SeqCst);
    }

    fn replace(&self) {
        self.replaced.store(true, Ordering::SeqCst);
        self.recognition_cancelled.store(true, Ordering::SeqCst);
    }

    /// How the session ended early, if it did.
    fn ended(&self) -> Option<VoiceInputOutcome> {
        if self.replaced.load(Ordering::SeqCst) {
            Some(VoiceInputOutcome::Replaced)
        } else if self.cancelled.load(Ordering::SeqCst) {
            Some(VoiceInputOutcome::Cancelled)
        } else {
            None
        }
    }
}

/// The running voice input session of the app.
#[derive(Default)]
pub(crate) struct VoiceInputRegistry(CurrentSession<SessionControls>);

impl VoiceInputRegistry {
    /// Makes `session_id` the running session; the one it replaces ends as `replaced`.
    pub(crate) fn begin(&self, session_id: &str, window: &str) -> Arc<SessionControls> {
        self.0.begin(session_id, window, SessionControls::replace)
    }

    /// Ends the recording of `session_id` and recognizes it; false for another session.
    pub(crate) fn stop(&self, session_id: &str) -> bool {
        self.0.with(session_id, SessionControls::stop)
    }

    /// Drops the recording or recognition of `session_id`; false for another session.
    pub(crate) fn cancel(&self, session_id: &str) -> bool {
        self.0.with(session_id, SessionControls::cancel)
    }

    /// Cancels whatever runs (a speech tree being removed, the app leaving).
    pub(crate) fn cancel_all(&self) {
        self.0.with_any(SessionControls::cancel);
    }

    /// Cancels the session a window started: its page is gone.
    pub(crate) fn cancel_window(&self, window: &str) {
        self.0.with_window(window, SessionControls::cancel);
    }

    /// A reading waits behind a recognition: the recognition is cancelled, because the helper
    /// cannot interrupt it otherwise. A recording goes on.
    pub(crate) fn preempt_recognition(&self) {
        self.0.with_any(|controls| {
            if controls.recognizing.load(Ordering::SeqCst) {
                controls.cancel();
            }
        });
    }

    /// Forgets `session_id` once it ended, unless another session already replaced it.
    pub(crate) fn finish(&self, session_id: &str) {
        self.0.finish(session_id);
    }
}

/// The system's default microphone, or a fake in tests.
pub(crate) trait Microphone {
    fn open(&self) -> Result<Box<dyn Recording>, VoiceInputError>;
}

/// An open microphone stream.
pub(crate) trait Recording {
    fn rate(&self) -> u32;
    fn channels(&self) -> u16;
    /// Appends the interleaved samples that arrived since the last call; never waits.
    fn read(&mut self, into: &mut Vec<f32>);
}

/// What writes down a window of audio for a session.
pub(crate) trait Recognizer: Send + Sync {
    fn recognize(
        &self,
        samples: Vec<f32>,
        cancelled: Arc<AtomicBool>,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<String, HelperFailure>> + Send + '_>,
    >;
}

/// How a recording ended.
pub(crate) enum Recorded {
    Audio(Recorder),
    Ended(VoiceInputOutcome),
}

/// Records until the session is stopped, cancelled or replaced, the bound is reached, or the
/// microphone delivers nothing for `no_samples_limit`. That last case keeps the audio when speech
/// was heard and counts as a missing microphone otherwise. Runs on a thread of its own: the
/// system's audio stream stays on the thread that opened it.
pub(crate) fn record(
    microphone: &dyn Microphone,
    controls: &SessionControls,
    on_level: &dyn Fn(f32),
    tick: Duration,
    no_samples_limit: Duration,
) -> Recorded {
    let failed = |error| Recorded::Ended(VoiceInputOutcome::Failed { error });
    // A session cancelled before it recorded opens nothing: opening can ask for permission.
    if let Some(outcome) = controls.ended() {
        return Recorded::Ended(outcome);
    }
    let mut recording = match microphone.open() {
        Ok(recording) => recording,
        Err(error) => return failed(error),
    };
    if recording.rate() == 0 || recording.channels() == 0 {
        return failed(VoiceInputError::NoMicrophone);
    }
    let mut recorder = Recorder::new(recording.rate(), recording.channels());
    let mut buffer = Vec::new();
    let mut last_samples = Instant::now();
    loop {
        if let Some(outcome) = controls.ended() {
            return Recorded::Ended(outcome);
        }
        // A stop keeps what arrived up to it.
        let stopping = controls.stopped.load(Ordering::SeqCst);
        buffer.clear();
        recording.read(&mut buffer);
        if buffer.is_empty() {
            if last_samples.elapsed() >= no_samples_limit {
                if recorder.heard() {
                    log::warn!("the microphone stopped delivering; what it heard is kept");
                    return Recorded::Audio(recorder);
                }
                return failed(VoiceInputError::NoMicrophone);
            }
        } else {
            last_samples = Instant::now();
            for level in recorder.push(&buffer) {
                on_level(level);
            }
        }
        if stopping || recorder.is_full() {
            return Recorded::Audio(recorder);
        }
        std::thread::sleep(tick);
    }
}

/// Writes down a finished recording, window by window; `emit` gets `recognizing` before.
pub(crate) async fn recognize(
    session_id: &str,
    recorded: Recorded,
    recognizer: &dyn Recognizer,
    controls: &SessionControls,
    emit: &(dyn Fn(VoiceInputKind) + Sync),
) -> VoiceInputOutcome {
    let recorder = match recorded {
        Recorded::Audio(recorder) => recorder,
        Recorded::Ended(outcome) => return outcome,
    };
    if !recorder.heard() {
        return VoiceInputOutcome::Failed {
            error: silence_error(recorder.is_digital_silence(), cfg!(target_os = "macos")),
        };
    }
    controls.recognizing.store(true, Ordering::SeqCst);
    emit(VoiceInputKind::Recognizing);
    let mut texts = Vec::new();
    for window in recorder.windows() {
        // Whisper writes placeholders such as "[no audio]" for silence.
        if !recorder.heard_in(&window) {
            continue;
        }
        if let Some(outcome) = controls.ended() {
            return outcome;
        }
        let samples = recorder.samples()[window].to_vec();
        match recognizer
            .recognize(samples, controls.recognition_cancelled.clone())
            .await
        {
            Ok(text) => texts.push(text),
            Err(failure) => {
                if let Some(outcome) = controls.ended() {
                    return outcome;
                }
                log::warn!("voice input {session_id} could not be recognized: {failure:?}");
                return VoiceInputOutcome::Failed {
                    error: VoiceInputError::HelperFailed,
                };
            }
        }
    }
    if let Some(outcome) = controls.ended() {
        return outcome;
    }
    let text = texts
        .iter()
        .flat_map(|text| text.split_whitespace())
        .collect::<Vec<_>>()
        .join(" ");
    if text.is_empty() {
        VoiceInputOutcome::Failed {
            error: VoiceInputError::NothingHeard,
        }
    } else {
        VoiceInputOutcome::Text { text }
    }
}

/// Why the microphone did not open. The systems name a refused permission in their own words, and
/// some refuse already when the device is looked up.
fn opening_failed(error: &(impl std::fmt::Debug + ?Sized)) -> VoiceInputError {
    let detail = format!("{error:?}");
    log::warn!("the microphone could not be opened: {detail}");
    let lower = detail.to_lowercase();
    if ["denied", "permission"]
        .iter()
        .any(|word| lower.contains(word))
    {
        VoiceInputError::PermissionDenied
    } else {
        VoiceInputError::NoMicrophone
    }
}

/// The system's default input device through rodio.
pub(crate) struct SystemMicrophone;

impl Microphone for SystemMicrophone {
    fn open(&self) -> Result<Box<dyn Recording>, VoiceInputError> {
        let opened = rodio::microphone::MicrophoneBuilder::new()
            .default_device()
            .map_err(|error| opening_failed(&error))?
            .default_config()
            .map_err(|error| opening_failed(&error))?
            .open_stream()
            .map_err(|error| opening_failed(&error))?;
        Ok(Box::new(SystemRecording(opened)))
    }
}

struct SystemRecording(rodio::microphone::Microphone);

impl Recording for SystemRecording {
    fn rate(&self) -> u32 {
        rodio::Source::sample_rate(&self.0).get()
    }

    fn channels(&self) -> u16 {
        rodio::Source::channels(&self.0).get()
    }

    fn read(&mut self, into: &mut Vec<f32>) {
        // Only what is already buffered: taking more would wait for the device.
        let available = self.0.size_hint().0;
        into.extend(self.0.by_ref().take(available));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;
    use std::sync::Mutex;

    fn tone(frames: usize, channels: usize, amplitude: f32) -> Vec<f32> {
        (0..frames)
            .flat_map(|i| {
                let value = amplitude * (i as f32 * 0.05).sin();
                std::iter::repeat_n(value, channels)
            })
            .collect()
    }

    #[test]
    fn stereo_at_48_khz_becomes_mono_at_16_khz_with_a_level_per_tenth_of_a_second() {
        let mut recorder = Recorder::new(48_000, 2);
        let levels = recorder.push(&tone(48_000, 2, 0.5));
        let len = recorder.samples().len();
        assert_eq!(len, 16_000, "one second");
        assert_eq!(levels.len(), 10, "a level for every tenth of a second");
        assert!(levels.iter().all(|&level| level > 0.5), "{levels:?}");
        assert!(recorder.heard());
    }

    #[test]
    fn silence_is_not_heard() {
        let mut recorder = Recorder::new(16_000, 1);
        let levels = recorder.push(&vec![0.0; 32_000]);
        assert!(levels.iter().all(|&level| level == 0.0));
        assert!(!recorder.heard());
    }

    const SECOND: usize = RECOGNITION_RATE as usize;

    /// 70 seconds of speech, quiet at 24.5 s and at 49 s.
    fn seventy_seconds_with_two_pauses() -> Recorder {
        let mut recorder = Recorder::new(16_000, 1);
        let mut audio = tone(70 * SECOND, 1, 0.3);
        audio[24 * SECOND + SECOND / 2..25 * SECOND].fill(0.0);
        audio[49 * SECOND..49 * SECOND + SECOND / 2].fill(0.0);
        recorder.push(&audio);
        recorder
    }

    #[test]
    fn a_recording_past_28_seconds_is_cut_at_its_quietest_moment() {
        let recorder = seventy_seconds_with_two_pauses();
        let second = SECOND;
        let windows = recorder.windows();
        assert_eq!(windows.len(), 3, "{windows:?}");
        assert_eq!(windows[0].start, 0);
        assert!((24 * second..25 * second).contains(&windows[0].end));
        assert!((49 * second..50 * second).contains(&windows[1].end));
        assert_eq!(windows[2].end, recorder.samples().len());
        for pair in windows.windows(2) {
            assert_eq!(
                pair[0].end, pair[1].start,
                "the windows cover the recording"
            );
        }
        assert!(windows.iter().all(|w| w.len() <= 28 * second));
    }

    #[test]
    fn a_short_recording_is_one_window() {
        let mut recorder = Recorder::new(16_000, 1);
        recorder.push(&tone(5 * 16_000, 1, 0.3));
        assert_eq!(recorder.windows(), vec![0..recorder.samples().len()]);
    }

    /// A microphone that delivers its scripted reads, then nothing.
    struct FakeMicrophone {
        open: Result<(), VoiceInputError>,
        reads: Mutex<Vec<Vec<f32>>>,
        rate: u32,
    }

    impl FakeMicrophone {
        fn delivering(reads: Vec<Vec<f32>>) -> Self {
            Self {
                open: Ok(()),
                reads: Mutex::new(reads),
                rate: 16_000,
            }
        }
    }

    struct FakeRecording(Vec<Vec<f32>>, u32);

    impl Microphone for FakeMicrophone {
        fn open(&self) -> Result<Box<dyn Recording>, VoiceInputError> {
            self.open?;
            let mut reads = std::mem::take(&mut *self.reads.lock().unwrap());
            reads.reverse();
            Ok(Box::new(FakeRecording(reads, self.rate)))
        }
    }

    impl Recording for FakeRecording {
        fn rate(&self) -> u32 {
            self.1
        }
        fn channels(&self) -> u16 {
            1
        }
        fn read(&mut self, into: &mut Vec<f32>) {
            if let Some(read) = self.0.pop() {
                into.extend(read);
            }
        }
    }

    const FAST: Duration = Duration::from_millis(1);

    fn record_with(
        microphone: &FakeMicrophone,
        controls: &SessionControls,
        limit: Duration,
    ) -> (Recorded, usize) {
        let levels = AtomicUsize::new(0);
        let recorded = record(
            microphone,
            controls,
            &|_| {
                levels.fetch_add(1, Ordering::SeqCst);
            },
            FAST,
            limit,
        );
        (recorded, levels.load(Ordering::SeqCst))
    }

    fn outcome(recorded: Recorded) -> Option<VoiceInputOutcome> {
        match recorded {
            Recorded::Audio(_) => None,
            Recorded::Ended(outcome) => Some(outcome),
        }
    }

    #[test]
    fn a_stop_keeps_the_audio_and_reports_levels_while_recording() {
        let microphone = FakeMicrophone::delivering(vec![tone(8_000, 1, 0.3); 3]);
        let controls = SessionControls::default();
        controls.stop();
        let (recorded, levels) = record_with(&microphone, &controls, Duration::from_secs(5));
        let Recorded::Audio(recorder) = recorded else {
            panic!("a stopped recording keeps its audio");
        };
        assert!(!recorder.samples().is_empty());
        assert!(levels > 0);
    }

    #[test]
    fn cancel_and_replacement_drop_the_audio() {
        let microphone = FakeMicrophone::delivering(vec![tone(8_000, 1, 0.3); 3]);
        let controls = SessionControls::default();
        controls.cancel();
        let (recorded, _) = record_with(&microphone, &controls, Duration::from_secs(5));
        assert_eq!(outcome(recorded), Some(VoiceInputOutcome::Cancelled));

        let microphone = FakeMicrophone::delivering(vec![tone(8_000, 1, 0.3); 3]);
        let controls = SessionControls::default();
        controls.replace();
        let (recorded, _) = record_with(&microphone, &controls, Duration::from_secs(5));
        assert_eq!(outcome(recorded), Some(VoiceInputOutcome::Replaced));
    }

    #[test]
    fn a_cancel_while_recording_ends_it_without_the_audio() {
        let microphone = FakeMicrophone::delivering(vec![tone(8_000, 1, 0.3); 3]);
        let controls = SessionControls::default();
        let recorded = record(
            &microphone,
            &controls,
            &|_| controls.cancel(),
            FAST,
            Duration::from_secs(5),
        );
        assert_eq!(outcome(recorded), Some(VoiceInputOutcome::Cancelled));
    }

    #[test]
    fn a_microphone_that_fails_or_stays_mute_is_reported() {
        let refused = FakeMicrophone {
            open: Err(VoiceInputError::PermissionDenied),
            ..FakeMicrophone::delivering(vec![])
        };
        let (recorded, _) = record_with(
            &refused,
            &SessionControls::default(),
            Duration::from_secs(5),
        );
        assert_eq!(
            outcome(recorded),
            Some(VoiceInputOutcome::Failed {
                error: VoiceInputError::PermissionDenied
            })
        );

        let mute = FakeMicrophone::delivering(vec![]);
        let (recorded, _) = record_with(&mute, &SessionControls::default(), FAST * 5);
        assert_eq!(
            outcome(recorded),
            Some(VoiceInputOutcome::Failed {
                error: VoiceInputError::NoMicrophone
            })
        );
    }

    #[test]
    fn a_microphone_that_goes_away_keeps_a_recording_with_speech() {
        let speech = FakeMicrophone::delivering(vec![tone(8_000, 1, 0.3); 3]);
        let (recorded, _) = record_with(&speech, &SessionControls::default(), FAST * 5);
        let Recorded::Audio(recorder) = recorded else {
            panic!("speech recorded before the microphone went away is kept");
        };
        assert!(recorder.samples().len() > 23_000, "all three reads");

        let silence = FakeMicrophone::delivering(vec![vec![0.0; 8_000]; 3]);
        let (recorded, _) = record_with(&silence, &SessionControls::default(), FAST * 5);
        assert_eq!(
            outcome(recorded),
            Some(VoiceInputOutcome::Failed {
                error: VoiceInputError::NoMicrophone
            })
        );
    }

    #[test]
    fn the_recording_stops_by_itself_at_its_bound() {
        // A full two minutes arrives at once; nobody presses stop.
        let microphone = FakeMicrophone::delivering(vec![tone(16_000 * 121, 1, 0.3)]);
        let (recorded, _) = record_with(
            &microphone,
            &SessionControls::default(),
            Duration::from_secs(5),
        );
        let Recorded::Audio(recorder) = recorded else {
            panic!("the bound keeps the audio");
        };
        assert_eq!(recorder.samples().len(), 16_000 * 120);
    }

    /// A recognizer that answers each window in turn, or fails; it counts its calls.
    struct FakeRecognizer {
        answers: Mutex<Vec<Result<String, HelperFailure>>>,
        calls: AtomicUsize,
        on_call: Box<dyn Fn() + Send + Sync>,
    }

    impl FakeRecognizer {
        fn answering(answers: Vec<Result<String, HelperFailure>>) -> Self {
            Self {
                answers: Mutex::new(answers),
                calls: AtomicUsize::new(0),
                on_call: Box::new(|| {}),
            }
        }
    }

    impl Recognizer for FakeRecognizer {
        fn recognize(
            &self,
            _samples: Vec<f32>,
            cancelled: Arc<AtomicBool>,
        ) -> std::pin::Pin<
            Box<dyn std::future::Future<Output = Result<String, HelperFailure>> + Send + '_>,
        > {
            self.calls.fetch_add(1, Ordering::SeqCst);
            (self.on_call)();
            let answer = if cancelled.load(Ordering::SeqCst) {
                Err(HelperFailure::Cancelled)
            } else {
                self.answers.lock().unwrap().remove(0)
            };
            Box::pin(async move { answer })
        }
    }

    fn heard(seconds: usize) -> Recorded {
        let mut recorder = Recorder::new(16_000, 1);
        recorder.push(&tone(seconds * 16_000, 1, 0.3));
        Recorded::Audio(recorder)
    }

    fn run(
        recorded: Recorded,
        recognizer: &FakeRecognizer,
        controls: &SessionControls,
    ) -> (VoiceInputOutcome, Vec<VoiceInputKind>) {
        let events = Mutex::new(Vec::new());
        let outcome = tauri::async_runtime::block_on(recognize(
            "session",
            recorded,
            recognizer,
            controls,
            &|kind| events.lock().unwrap().push(kind),
        ));
        (outcome, events.into_inner().unwrap())
    }

    #[test]
    fn what_was_said_comes_back_after_recognizing() {
        let recognizer = FakeRecognizer::answering(vec![Ok(" Was spielt man nach e4? ".into())]);
        let (outcome, events) = run(heard(3), &recognizer, &SessionControls::default());
        assert_eq!(events, vec![VoiceInputKind::Recognizing]);
        assert_eq!(
            outcome,
            VoiceInputOutcome::Text {
                text: "Was spielt man nach e4?".into()
            }
        );
    }

    #[test]
    fn a_long_recording_is_recognized_window_by_window_and_joined() {
        let recognizer = FakeRecognizer::answering(vec![
            Ok("first part".into()),
            Ok("second part".into()),
            Ok("".into()),
        ]);
        let (outcome, _) = run(
            Recorded::Audio(seventy_seconds_with_two_pauses()),
            &recognizer,
            &SessionControls::default(),
        );
        assert_eq!(recognizer.calls.load(Ordering::SeqCst), 3);
        assert_eq!(
            outcome,
            VoiceInputOutcome::Text {
                text: "first part second part".into()
            }
        );
    }

    #[test]
    fn a_silent_window_is_not_sent_to_the_recognizer() {
        // The pause is cut at its start, so the last window holds only silence.
        let mut recorder = Recorder::new(16_000, 1);
        let mut audio = tone(29 * SECOND, 1, 0.3);
        audio[22 * SECOND..].fill(0.0);
        recorder.push(&audio);
        assert_eq!(recorder.windows().len(), 2);

        let recognizer =
            FakeRecognizer::answering(vec![Ok("the question".into()), Ok("[no audio]".into())]);
        let (outcome, _) = run(
            Recorded::Audio(recorder),
            &recognizer,
            &SessionControls::default(),
        );
        assert_eq!(recognizer.calls.load(Ordering::SeqCst), 1);
        assert_eq!(
            outcome,
            VoiceInputOutcome::Text {
                text: "the question".into()
            }
        );
    }

    #[test]
    fn silence_or_an_empty_text_is_nothing_heard() {
        let recognizer = FakeRecognizer::answering(vec![]);
        let mut silent = Recorder::new(16_000, 1);
        silent.push(&tone(32_000, 1, 0.001));
        let (outcome, events) = run(
            Recorded::Audio(silent),
            &recognizer,
            &SessionControls::default(),
        );
        let nothing = VoiceInputOutcome::Failed {
            error: VoiceInputError::NothingHeard,
        };
        assert_eq!(outcome, nothing);
        assert!(events.is_empty(), "silence is never sent to the recognizer");
        assert_eq!(recognizer.calls.load(Ordering::SeqCst), 0);

        let recognizer = FakeRecognizer::answering(vec![Ok("  ".into())]);
        let (outcome, _) = run(heard(2), &recognizer, &SessionControls::default());
        assert_eq!(outcome, nothing);
    }

    #[test]
    fn a_refused_microphone_is_told_apart_from_a_missing_one() {
        assert_eq!(
            opening_failed("BuildStream(Error { kind: PermissionDenied })"),
            VoiceInputError::PermissionDenied
        );
        assert_eq!(
            opening_failed("Access is denied. (0x80070005)"),
            VoiceInputError::PermissionDenied
        );
        assert_eq!(opening_failed("NoDevice"), VoiceInputError::NoMicrophone);
    }

    #[test]
    fn a_session_cancelled_before_it_records_opens_no_microphone() {
        // This microphone fails when it is opened; the cancel has to win.
        let microphone = FakeMicrophone {
            open: Err(VoiceInputError::NoMicrophone),
            ..FakeMicrophone::delivering(vec![])
        };
        let controls = SessionControls::default();
        controls.cancel();
        let (recorded, _) = record_with(&microphone, &controls, Duration::from_secs(5));
        assert_eq!(outcome(recorded), Some(VoiceInputOutcome::Cancelled));
    }

    #[test]
    fn a_window_that_goes_ends_only_the_session_it_started() {
        let registry = VoiceInputRegistry::default();
        let controls = registry.begin("a", "main");
        registry.cancel_window("second");
        assert_eq!(controls.ended(), None);
        registry.cancel_window("main");
        assert_eq!(controls.ended(), Some(VoiceInputOutcome::Cancelled));

        let controls = registry.begin("b", "main");
        registry.cancel_all();
        assert_eq!(controls.ended(), Some(VoiceInputOutcome::Cancelled));
    }

    #[test]
    fn only_macos_zeros_mean_a_refused_microphone() {
        let mut zeros = Recorder::new(16_000, 1);
        zeros.push(&vec![0.0; 3_200]);
        assert!(zeros.is_digital_silence());
        assert!(
            !Recorder::new(16_000, 1).is_digital_silence(),
            "nothing recorded yet"
        );
        let mut faint = Recorder::new(16_000, 1);
        faint.push(&tone(3_200, 1, 0.001));
        assert!(!faint.is_digital_silence());
        assert_eq!(silence_error(true, true), VoiceInputError::PermissionDenied);
        assert_eq!(silence_error(false, true), VoiceInputError::NothingHeard);
        assert_eq!(silence_error(true, false), VoiceInputError::NothingHeard);
    }

    #[test]
    fn a_cancel_or_replacement_during_recognition_ends_the_session_that_way() {
        let controls = Arc::new(SessionControls::default());
        let mut recognizer = FakeRecognizer::answering(vec![Ok("never".into())]);
        let during = controls.clone();
        recognizer.on_call = Box::new(move || during.cancel());
        let (outcome, _) = run(heard(2), &recognizer, &controls);
        assert_eq!(outcome, VoiceInputOutcome::Cancelled);

        let controls = Arc::new(SessionControls::default());
        let mut recognizer = FakeRecognizer::answering(vec![Ok("never".into())]);
        let during = controls.clone();
        recognizer.on_call = Box::new(move || during.replace());
        let (outcome, _) = run(heard(2), &recognizer, &controls);
        assert_eq!(outcome, VoiceInputOutcome::Replaced);
    }

    #[test]
    fn a_failed_helper_is_reported() {
        let recognizer =
            FakeRecognizer::answering(vec![Err(HelperFailure::Unavailable("exited".into()))]);
        let (outcome, _) = run(heard(2), &recognizer, &SessionControls::default());
        assert_eq!(
            outcome,
            VoiceInputOutcome::Failed {
                error: VoiceInputError::HelperFailed
            }
        );
    }

    #[test]
    fn commands_reach_only_the_running_session() {
        let registry = VoiceInputRegistry::default();
        let first = registry.begin("a", "main");
        assert!(!registry.stop("b"), "a stale id is ignored");
        assert!(!registry.cancel("b"));
        let second = registry.begin("b", "main");
        assert_eq!(first.ended(), Some(VoiceInputOutcome::Replaced));
        assert!(first.recognition_cancelled.load(Ordering::SeqCst));
        assert!(registry.stop("b"));
        assert!(second.stopped.load(Ordering::SeqCst));
        // The replaced session finishing does not forget the new one.
        registry.finish("a");
        assert!(registry.cancel("b"));
        assert_eq!(second.ended(), Some(VoiceInputOutcome::Cancelled));
        registry.finish("b");
        assert!(!registry.stop("b"));
    }

    #[test]
    fn a_reading_preempts_only_a_recognition() {
        let registry = VoiceInputRegistry::default();
        let controls = registry.begin("a", "main");
        registry.preempt_recognition();
        assert_eq!(controls.ended(), None, "a recording goes on");
        controls.recognizing.store(true, Ordering::SeqCst);
        registry.preempt_recognition();
        assert_eq!(controls.ended(), Some(VoiceInputOutcome::Cancelled));
        assert!(controls.recognition_cancelled.load(Ordering::SeqCst));
    }
}
