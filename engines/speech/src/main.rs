//! ChessRiddle Studio's speech helper. Studio starts it, speaks the frames of `protocol` with it
//! over stdin and stdout, and ends it by closing stdin or by killing it. It opens only the model
//! files Studio names, uses no network and no audio device, and writes nothing but frames to
//! stdout: everything else (its own and its libraries' messages) goes to stderr.

mod frames_out;
// Studio's frame definitions: one source for both sides of the pipe. The helper never reads
// responses, so that half is unused here.
#[allow(dead_code)]
#[path = "../../../src-tauri/src/speech/protocol.rs"]
mod protocol;
mod speech;

use protocol::{read_request, write_response, ErrorCode, FrameError, Request, Response};
use std::collections::VecDeque;
use std::io::{self, Write};
use std::sync::{mpsc, Arc, Mutex};

/// Cancels that arrived for a request not yet started; bounded, the oldest is forgotten.
const REMEMBERED_CANCELS: usize = 64;

/// What the reader hands the worker: a request, or the reason the input cannot be read on.
enum Input {
    Request(Request, Vec<f32>),
    BadHeader { id: Option<u64>, message: String },
    Fatal(String),
}

/// The cancels the reader saw: the running synthesis checks them while it generates.
#[derive(Default)]
struct Cancels(Mutex<CancelState>);

#[derive(Default)]
struct CancelState {
    /// The synthesis being generated, if any.
    running: Option<u64>,
    /// Whether a cancel for `running` arrived.
    running_cancelled: bool,
    /// Cancels for requests not started yet; bounded, the oldest is forgotten.
    early: VecDeque<u64>,
}

impl Cancels {
    fn state(&self) -> std::sync::MutexGuard<'_, CancelState> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Records a cancel: it stops the running synthesis only if that has this id, otherwise it is
    /// kept for a request that has not started.
    fn cancel(&self, id: u64) {
        let mut state = self.state();
        if state.running == Some(id) {
            state.running_cancelled = true;
            return;
        }
        if state.early.len() == REMEMBERED_CANCELS {
            state.early.pop_front();
        }
        state.early.push_back(id);
    }

    /// Starts `id`, or returns false when it was cancelled before it started.
    fn start(&self, id: u64) -> bool {
        let mut state = self.state();
        if let Some(position) = state.early.iter().position(|&c| c == id) {
            state.early.remove(position);
            return false;
        }
        state.running = Some(id);
        state.running_cancelled = false;
        true
    }

    fn running_was_cancelled(&self) -> bool {
        self.state().running_cancelled
    }

    fn finish(&self) {
        let mut state = self.state();
        state.running = None;
        state.running_cancelled = false;
    }
}

fn main() {
    let mut out = match frames_out::take() {
        Ok(out) => out,
        Err(error) => {
            eprintln!("chessriddle-speech: stdout could not be set aside: {error}");
            std::process::exit(1);
        }
    };
    let cancels = Arc::new(Cancels::default());
    let (sender, receiver) = mpsc::channel();
    let reader_cancels = cancels.clone();
    std::thread::spawn(move || {
        let stdin = io::stdin();
        let mut input = stdin.lock();
        loop {
            let message = match read_request(&mut input) {
                Ok(None) => break,
                Ok(Some((Request::Cancel { id }, _))) => {
                    reader_cancels.cancel(id);
                    continue;
                }
                Ok(Some((request, samples))) => Input::Request(request, samples),
                Err(FrameError::BadJson { id, message }) => Input::BadHeader { id, message },
                Err(error) => Input::Fatal(error.to_string()),
            };
            let fatal = matches!(message, Input::Fatal(_));
            if sender.send(message).is_err() || fatal {
                break;
            }
        }
    });
    let mut engine = speech::Engine::default();
    while let Ok(input) = receiver.recv() {
        let written = match input {
            Input::Request(request, samples) => {
                handle(&mut engine, &cancels, request, samples, &mut out)
            }
            Input::BadHeader { id, message } => {
                write_error(&mut out, id, ErrorCode::BadRequest, message)
            }
            Input::Fatal(message) => {
                let _ = write_error(&mut out, None, ErrorCode::BadFrame, message);
                std::process::exit(2);
            }
        };
        if let Err(error) = written {
            if error.kind() == io::ErrorKind::BrokenPipe {
                // Studio stopped reading: nothing left to do.
                break;
            }
            eprintln!("chessriddle-speech: a frame could not be written: {error}");
            std::process::exit(1);
        }
    }
}

fn write_error(
    out: &mut impl Write,
    id: Option<u64>,
    code: ErrorCode,
    message: String,
) -> io::Result<()> {
    write_response(out, &Response::Error { id, code, message }, &[])
}

fn handle(
    engine: &mut speech::Engine,
    cancels: &Arc<Cancels>,
    request: Request,
    samples: Vec<f32>,
    out: &mut impl Write,
) -> io::Result<()> {
    let id = request.id();
    let result = match request {
        Request::Hello { id } => Ok((
            Response::Hello {
                id,
                protocol: protocol::PROTOCOL_VERSION,
                version: env!("CARGO_PKG_VERSION").to_owned(),
            },
            Vec::new(),
        )),
        Request::LoadVoice {
            id,
            model,
            tokens,
            data_dir,
            lexicon,
            rule_fsts,
        } => engine
            .load_voice(
                &model,
                &tokens,
                data_dir.as_deref(),
                lexicon.as_deref(),
                &rule_fsts,
            )
            .map(|()| (Response::Ready { id }, Vec::new())),
        Request::LoadRecognizer {
            id,
            encoder,
            decoder,
            tokens,
        } => engine
            .load_recognizer(&encoder, &decoder, &tokens)
            .map(|()| (Response::Ready { id }, Vec::new())),
        Request::Synthesize { id, text, speed } => {
            if !cancels.start(id) {
                return write_response(out, &Response::Cancelled { id }, &[]);
            }
            let watched = cancels.clone();
            let result = engine.synthesize(&text, speed, move || watched.running_was_cancelled());
            let cancelled = cancels.running_was_cancelled();
            cancels.finish();
            match result {
                _ if cancelled => return write_response(out, &Response::Cancelled { id }, &[]),
                Ok((sample_rate, samples)) => Ok((
                    Response::Audio {
                        id,
                        sample_rate,
                        payload_bytes: samples.len() * 4,
                    },
                    samples,
                )),
                Err(error) => Err(error),
            }
        }
        Request::Recognize {
            id, sample_rate, ..
        } => engine
            .recognize(sample_rate, &samples)
            .map(|text| (Response::Text { id, text }, Vec::new())),
        // The reader handles cancels and never passes one on.
        Request::Cancel { .. } => return Ok(()),
    };
    match result {
        Ok((response, samples)) => write_response(out, &response, &samples),
        Err((code, message)) => write_error(out, Some(id), code, message),
    }
}
