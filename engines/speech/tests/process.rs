//! Runs the built helper as Studio does, over its stdin and stdout.
//!
//! The tests without models run everywhere. The smoke test needs real models and runs when
//! `SPEECH_SMOKE_VOICE` (a Piper voice directory: `model.onnx`, `tokens.txt`, `espeak-ng-data`),
//! `SPEECH_SMOKE_RECOGNIZER` (a Whisper directory: `encoder.onnx`, `decoder.onnx`, `tokens.txt`)
//! and `SPEECH_SMOKE_WAV` (16-bit mono speech whose text contains `SPEECH_SMOKE_EXPECT`) are set;
//! `tests/data/question-de.wav` says "Welcher Zug ist nach Springer f3 am besten?".

// Studio's frame definitions, so the tests read frames exactly as Studio does; the request side
// is unused here.
#[allow(dead_code)]
#[path = "../../../src-tauri/src/speech/protocol.rs"]
mod protocol;

use protocol::{read_response, ErrorCode, Response, MAX_PAYLOAD_BYTES};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::{Duration, Instant};

/// The helper under test: `SPEECH_HELPER` names a packed (for example signed) build, else the one
/// Cargo built, which Cargo names for integration tests or which lies beside the test's own
/// directory (`target/<profile>/deps/..`).
fn helper_path() -> PathBuf {
    if let Some(path) = std::env::var_os("SPEECH_HELPER") {
        return path.into();
    }
    if let Some(path) = option_env!("CARGO_BIN_EXE_chessriddle-speech") {
        return path.into();
    }
    let test = std::env::current_exe().expect("the test's own path");
    let profile = test
        .parent()
        .and_then(|deps| deps.parent())
        .expect("target/<profile>");
    profile.join(format!(
        "chessriddle-speech{}",
        std::env::consts::EXE_SUFFIX
    ))
}

struct Helper {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: ChildStdout,
}

impl Helper {
    fn start() -> Self {
        Self::start_in(Path::new("."))
    }

    /// Starts the helper as Studio does, in the directory its model paths are relative to.
    fn start_in(directory: &Path) -> Self {
        let mut child = Command::new(helper_path())
            .current_dir(directory)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("the helper starts");
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().expect("stdout");
        Helper {
            child,
            stdin,
            stdout,
        }
    }

    fn send_raw(&mut self, bytes: &[u8]) {
        let stdin = self.stdin.as_mut().expect("stdin open");
        stdin.write_all(bytes).unwrap();
        stdin.flush().unwrap();
    }

    fn send(&mut self, header: serde_json::Value, samples: &[f32]) {
        let header = serde_json::to_vec(&header).unwrap();
        let stdin = self.stdin.as_mut().expect("stdin open");
        protocol::write_frame(stdin, &header, samples).unwrap();
    }

    fn receive(&mut self) -> (Response, Vec<f32>) {
        read_response(&mut self.stdout, MAX_PAYLOAD_BYTES).expect("a response frame")
    }

    fn close_and_wait(mut self) -> i32 {
        drop(self.stdin.take());
        self.child.wait().unwrap().code().unwrap_or(-1)
    }
}

#[test]
fn hello_names_the_protocol_and_the_version() {
    let mut helper = Helper::start();
    helper.send(serde_json::json!({"type": "hello", "id": 1}), &[]);
    match helper.receive().0 {
        Response::Hello {
            id,
            protocol,
            version,
        } => {
            assert_eq!(id, 1);
            assert_eq!(protocol, protocol::PROTOCOL_VERSION);
            assert_eq!(version, env!("CARGO_PKG_VERSION"));
        }
        other => panic!("expected hello, got {other:?}"),
    }
    assert_eq!(helper.close_and_wait(), 0);
}

#[test]
fn a_bad_header_is_answered_and_the_helper_keeps_going() {
    let mut helper = Helper::start();
    helper.send(serde_json::json!({"type": "dance", "id": 9}), &[]);
    match helper.receive().0 {
        Response::Error { id, code, .. } => {
            assert_eq!(id, Some(9));
            assert_eq!(code, ErrorCode::BadRequest);
        }
        other => panic!("expected an error, got {other:?}"),
    }
    helper.send(serde_json::json!({"type": "hello", "id": 10}), &[]);
    assert!(matches!(helper.receive().0, Response::Hello { id: 10, .. }));
    assert_eq!(helper.close_and_wait(), 0);
}

#[test]
fn an_oversize_frame_is_answered_and_ends_the_helper() {
    let mut helper = Helper::start();
    helper.send_raw(&u32::MAX.to_le_bytes());
    match helper.receive().0 {
        Response::Error { id, code, .. } => {
            assert_eq!(id, None);
            assert_eq!(code, ErrorCode::BadFrame);
        }
        other => panic!("expected an error, got {other:?}"),
    }
    assert_eq!(helper.close_and_wait(), 2);
}

#[test]
fn input_ending_inside_a_frame_ends_the_helper_without_a_panic() {
    let mut helper = Helper::start();
    helper.send_raw(&[40, 0, 0, 0, b'{']);
    drop(helper.stdin.take());
    match helper.receive().0 {
        Response::Error { code, .. } => assert_eq!(code, ErrorCode::BadFrame),
        other => panic!("expected an error, got {other:?}"),
    }
    assert_eq!(helper.child.wait().unwrap().code(), Some(2));
}

#[test]
fn input_ending_inside_a_payload_ends_the_helper_without_a_panic() {
    let mut helper = Helper::start();
    let header = br#"{"type":"recognize","id":2,"sample_rate":16000,"payload_bytes":64}"#;
    let mut bytes = (header.len() as u32).to_le_bytes().to_vec();
    bytes.extend_from_slice(header);
    bytes.extend_from_slice(&[0; 10]);
    helper.send_raw(&bytes);
    drop(helper.stdin.take());
    match helper.receive().0 {
        Response::Error { code, .. } => assert_eq!(code, ErrorCode::BadFrame),
        other => panic!("expected an error, got {other:?}"),
    }
    assert_eq!(helper.child.wait().unwrap().code(), Some(2));
}

#[test]
fn work_before_a_model_is_loaded_is_refused() {
    let mut helper = Helper::start();
    helper.send(
        serde_json::json!({"type": "synthesize", "id": 3, "text": "Hallo", "speed": 1.0}),
        &[],
    );
    assert!(matches!(
        helper.receive().0,
        Response::Error {
            id: Some(3),
            code: ErrorCode::NotLoaded,
            ..
        }
    ));
    helper.send(
        serde_json::json!({"type": "load_voice", "id": 4, "model": "/nowhere/model.onnx", "tokens": "/nowhere/tokens.txt", "data_dir": "/nowhere"}),
        &[],
    );
    assert!(matches!(
        helper.receive().0,
        Response::Error {
            id: Some(4),
            code: ErrorCode::LoadFailed,
            ..
        }
    ));
    helper.send(
        serde_json::json!({"type": "recognize", "id": 5, "sample_rate": 16000, "payload_bytes": 8}),
        &[0.0, 0.0],
    );
    assert!(matches!(
        helper.receive().0,
        Response::Error {
            id: Some(5),
            code: ErrorCode::NotLoaded,
            ..
        }
    ));
    helper.send(
        serde_json::json!({"type": "load_recognizer", "id": 6, "encoder": "/nowhere/e.onnx", "decoder": "/nowhere/d.onnx", "tokens": "/nowhere/t.txt"}),
        &[],
    );
    assert!(matches!(
        helper.receive().0,
        Response::Error {
            id: Some(6),
            code: ErrorCode::LoadFailed,
            ..
        }
    ));
    assert_eq!(helper.close_and_wait(), 0);
}

#[test]
fn a_voice_reads_espeak_data_or_a_lexicon_never_both() {
    let mut helper = Helper::start();
    for (id, extra) in [
        (31, serde_json::json!({})),
        (
            32,
            serde_json::json!({"data_dir": "/nowhere", "lexicon": "/nowhere/lexicon.txt"}),
        ),
        (
            33,
            serde_json::json!({"data_dir": "/nowhere", "rule_fsts": ["/nowhere/phone.fst"]}),
        ),
    ] {
        let mut request = serde_json::json!({"type": "load_voice", "id": id, "model": "/nowhere/model.onnx", "tokens": "/nowhere/tokens.txt"});
        request
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        helper.send(request, &[]);
        match helper.receive().0 {
            Response::Error {
                id: Some(got),
                code: ErrorCode::BadRequest,
                ..
            } => assert_eq!(got, id),
            other => panic!("expected a refusal for {id}, got {other:?}"),
        }
    }
    // A lexicon alone is a valid shape: refused only because its files do not exist.
    helper.send(
        serde_json::json!({"type": "load_voice", "id": 34, "model": "/nowhere/model.onnx", "tokens": "/nowhere/tokens.txt", "lexicon": "/nowhere/lexicon.txt", "rule_fsts": ["/nowhere/phone.fst"]}),
        &[],
    );
    assert!(matches!(
        helper.receive().0,
        Response::Error {
            id: Some(34),
            code: ErrorCode::LoadFailed,
            ..
        }
    ));
    // sherpa-onnx joins the rules on commas, so a rule path with a comma is refused.
    let dir = std::env::temp_dir().join(format!("speech-rules-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = |name: &str| {
        let path = dir.join(name);
        std::fs::write(&path, b"x").unwrap();
        path.to_string_lossy().into_owned()
    };
    helper.send(
        serde_json::json!({"type": "load_voice", "id": 35, "model": file("model.onnx"), "tokens": file("tokens.txt"), "lexicon": file("lexicon.txt"), "rule_fsts": [file("a,b.fst")]}),
        &[],
    );
    match helper.receive().0 {
        Response::Error {
            id: Some(35),
            code: ErrorCode::LoadFailed,
            message,
        } => {
            assert_eq!(message, "a rule path contains a comma");
        }
        other => panic!("expected the comma refusal, got {other:?}"),
    }
    std::fs::remove_dir_all(&dir).unwrap();
    assert_eq!(helper.close_and_wait(), 0);
}

#[test]
fn a_cancel_for_a_request_not_yet_started_cancels_it() {
    let mut helper = Helper::start();
    helper.send(serde_json::json!({"type": "cancel", "id": 21}), &[]);
    helper.send(
        serde_json::json!({"type": "synthesize", "id": 21, "text": "Hallo", "speed": 1.0}),
        &[],
    );
    assert!(matches!(helper.receive().0, Response::Cancelled { id: 21 }));
    assert_eq!(helper.close_and_wait(), 0);
}

fn read_wav(path: &str) -> (u32, Vec<f32>) {
    let bytes = std::fs::read(path).expect("the smoke recording");
    assert_eq!(&bytes[..4], b"RIFF");
    let mut offset = 12;
    let mut rate = 0;
    while offset + 8 <= bytes.len() {
        let id = &bytes[offset..offset + 4];
        let size = u32::from_le_bytes(bytes[offset + 4..offset + 8].try_into().unwrap()) as usize;
        let body = &bytes[offset + 8..offset + 8 + size];
        if id == b"fmt " {
            assert_eq!(u16::from_le_bytes([body[0], body[1]]), 1, "PCM");
            assert_eq!(u16::from_le_bytes([body[2], body[3]]), 1, "mono");
            rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
            assert_eq!(u16::from_le_bytes([body[14], body[15]]), 16, "16-bit");
        } else if id == b"data" {
            let samples = body
                .as_chunks::<2>()
                .0
                .iter()
                .map(|b| i16::from_le_bytes(*b) as f32 / 32768.0)
                .collect();
            return (rate, samples);
        }
        offset += 8 + size + (size & 1);
    }
    panic!("no data chunk")
}

/// Copies of the smoke models below a folder of their own, removed when the test ends.
struct Models {
    root: PathBuf,
    /// The folder the models lie in, canonicalized as Studio's speech folder is.
    directory: PathBuf,
}

impl Models {
    /// Copies each `(name, source)` to `<own temporary folder>/<folder>/<name>`.
    fn place(folder: &str, models: &[(&str, &str)]) -> Self {
        let root = std::env::temp_dir().join(format!("speech-{}-{folder}", std::process::id()));
        let directory = root.join(folder);
        for (name, source) in models {
            copy_tree(Path::new(source), &directory.join(name));
        }
        let directory = std::fs::canonicalize(&directory).unwrap();
        Self { root, directory }
    }
}

impl Drop for Models {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn copy_tree(from: &Path, to: &Path) {
    std::fs::create_dir_all(to).unwrap();
    for entry in std::fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        let target = to.join(entry.file_name());
        if entry.path().is_dir() {
            copy_tree(&entry.path(), &target);
        } else {
            std::fs::copy(entry.path(), target).unwrap();
        }
    }
}

/// `<tree>/<file>`, joined with the system's separator as Studio joins it.
fn file_in(tree: &Path, file: &str) -> String {
    tree.join(file).to_str().unwrap().to_owned()
}

fn load_espeak_voice(id: u64, tree: &Path) -> serde_json::Value {
    serde_json::json!({"type": "load_voice", "id": id, "model": file_in(tree, "model.onnx"), "tokens": file_in(tree, "tokens.txt"), "data_dir": file_in(tree, "espeak-ng-data")})
}

fn load_lexicon_voice(id: u64, tree: &Path) -> serde_json::Value {
    let rules = ["phone.fst", "date.fst", "number.fst"].map(|rule| file_in(tree, rule));
    serde_json::json!({"type": "load_voice", "id": id, "model": file_in(tree, "model.onnx"), "tokens": file_in(tree, "tokens.txt"), "lexicon": file_in(tree, "lexicon.txt"), "rule_fsts": rules})
}

fn load_recognizer(id: u64, tree: &Path) -> serde_json::Value {
    serde_json::json!({"type": "load_recognizer", "id": id, "encoder": file_in(tree, "encoder.onnx"), "decoder": file_in(tree, "decoder.onnx"), "tokens": file_in(tree, "tokens.txt")})
}

/// Why Studio sends relative paths: behind the `\\?\` of a canonical path Windows takes no `/`, and
/// sherpa-onnx appends the names of espeak-ng's files with one. What the other loads and a folder
/// that is not ASCII do with absolute paths is written to the log, not asserted.
#[cfg(windows)]
#[test]
fn an_absolute_canonical_path_to_espeak_data_is_refused_on_windows() {
    let (Ok(voice), Ok(recognizer), Ok(lexicon_voice)) = (
        std::env::var("SPEECH_SMOKE_VOICE"),
        std::env::var("SPEECH_SMOKE_RECOGNIZER"),
        std::env::var("SPEECH_SMOKE_LEXICON_VOICE"),
    ) else {
        assert!(
            std::env::var_os("SPEECH_SMOKE_REQUIRED").is_none(),
            "SPEECH_SMOKE_REQUIRED is set, but SPEECH_SMOKE_* are not"
        );
        return;
    };
    for folder in ["absolute", "absolute-Jürgen"] {
        let models = Models::place(
            folder,
            &[
                ("voice", &voice),
                ("recognizer", &recognizer),
                ("lexicon-voice", &lexicon_voice),
            ],
        );
        let loads = [
            load_espeak_voice(1, &models.directory.join("voice")),
            load_lexicon_voice(1, &models.directory.join("lexicon-voice")),
            load_recognizer(1, &models.directory.join("recognizer")),
        ];
        let loaded = loads.map(|load| {
            // A library that gives up may end the helper, so each load gets its own.
            let mut helper = Helper::start();
            helper.send(load.clone(), &[]);
            let answer = read_response(&mut helper.stdout, MAX_PAYLOAD_BYTES);
            // Not `eprintln!`: the harness hides that when the test passes.
            let _ = writeln!(std::io::stderr(), "{load} -> {answer:?}");
            drop(helper.stdin.take());
            let _ = helper.child.wait();
            matches!(answer, Ok((Response::Ready { .. }, _)))
        });
        assert!(!loaded[0], "espeak-ng's data loaded from {folder}");
    }
}

#[test]
fn smoke_speaks_listens_and_cancels() {
    let (Ok(voice), Ok(recognizer), Ok(wav), Ok(expect)) = (
        std::env::var("SPEECH_SMOKE_VOICE"),
        std::env::var("SPEECH_SMOKE_RECOGNIZER"),
        std::env::var("SPEECH_SMOKE_WAV"),
        std::env::var("SPEECH_SMOKE_EXPECT"),
    ) else {
        // CI sets SPEECH_SMOKE_REQUIRED, so missing models fail there instead of passing.
        assert!(
            std::env::var_os("SPEECH_SMOKE_REQUIRED").is_none(),
            "SPEECH_SMOKE_REQUIRED is set, but SPEECH_SMOKE_* are not"
        );
        eprintln!("smoke skipped: SPEECH_SMOKE_* not set");
        return;
    };
    let lexicon_voice = std::env::var("SPEECH_SMOKE_LEXICON_VOICE").ok();
    let mut sources = vec![("voice", voice.as_str()), ("recognizer", &recognizer)];
    sources.extend(lexicon_voice.as_deref().map(|tree| ("lexicon-voice", tree)));
    // Below a folder that is not ASCII, as a user name can be; the paths sent stay ASCII.
    let models = Models::place("Jürgen", &sources);
    let mut helper = Helper::start_in(&models.directory);
    helper.send(load_espeak_voice(1, Path::new("voice")), &[]);
    assert!(matches!(helper.receive().0, Response::Ready { id: 1 }));
    helper.send(
        serde_json::json!({"type": "synthesize", "id": 2, "text": "Nach dreißig, Turm c2, hast du f3 gespielt.", "speed": 1.0}),
        &[],
    );
    match helper.receive() {
        (
            Response::Audio {
                id: 2, sample_rate, ..
            },
            samples,
        ) => {
            assert!(sample_rate > 0);
            assert!(
                samples.len() > sample_rate as usize,
                "at least a second of speech"
            );
            assert!(samples.iter().any(|s| s.abs() > 0.05), "audible");
        }
        other => panic!("expected audio, got {:?}", other.0),
    }

    // English is spoken by the same voice's phonemizer just as well.
    helper.send(
        serde_json::json!({"type": "synthesize", "id": 8, "text": "White mates in three.", "speed": 1.0}),
        &[],
    );
    match helper.receive() {
        (
            Response::Audio {
                id: 8, sample_rate, ..
            },
            samples,
        ) => {
            assert!(
                samples.len() > sample_rate as usize / 2,
                "at least half a second"
            );
        }
        other => panic!("expected audio, got {:?}", other.0),
    }

    // Bounds are checked once a voice is loaded.
    for (id, text, speed) in [
        (9, "x".repeat(protocol::MAX_TEXT_BYTES + 1), 1.0),
        (10, "Hallo".to_owned(), 3.0),
        (11, "Hal\0lo".to_owned(), 1.0),
    ] {
        helper.send(
            serde_json::json!({"type": "synthesize", "id": id, "text": text, "speed": speed}),
            &[],
        );
        match helper.receive().0 {
            Response::Error {
                id: Some(got),
                code: ErrorCode::BadRequest,
                ..
            } => assert_eq!(got, id),
            other => panic!("expected a refusal for {id}, got {other:?}"),
        }
    }

    // A long synthesis cancelled at once answers within a second.
    let long = "Weiß setzt in drei Zügen matt. ".repeat(40);
    helper.send(
        serde_json::json!({"type": "synthesize", "id": 3, "text": long, "speed": 1.0}),
        &[],
    );
    std::thread::sleep(Duration::from_millis(200));
    let asked = Instant::now();
    helper.send(serde_json::json!({"type": "cancel", "id": 3}), &[]);
    assert!(matches!(helper.receive().0, Response::Cancelled { id: 3 }));
    assert!(
        asked.elapsed() < Duration::from_secs(1),
        "cancel took {:?}",
        asked.elapsed()
    );

    // A cancel for another request leaves the running synthesis to finish with audio.
    helper.send(serde_json::json!({"type": "synthesize", "id": 6, "text": "Weiß setzt in drei Zügen matt. Der Turm steht auf c2.", "speed": 1.0}), &[]);
    std::thread::sleep(Duration::from_millis(50));
    helper.send(serde_json::json!({"type": "cancel", "id": 3}), &[]);
    helper.send(serde_json::json!({"type": "cancel", "id": 7}), &[]);
    match helper.receive() {
        (Response::Audio { id: 6, .. }, samples) => assert!(!samples.is_empty()),
        other => panic!("expected audio for 6, got {:?}", other.0),
    }

    helper.send(load_recognizer(4, Path::new("recognizer")), &[]);
    assert!(matches!(helper.receive().0, Response::Ready { id: 4 }));
    let (rate, samples) = read_wav(&wav);
    helper.send(
        serde_json::json!({"type": "recognize", "id": 5, "sample_rate": rate, "payload_bytes": samples.len() * 4}),
        &samples,
    );
    match helper.receive().0 {
        Response::Text { id: 5, text } => {
            assert!(
                text.to_lowercase().contains(&expect.to_lowercase()),
                "heard {text:?}"
            );
        }
        other => panic!("expected text, got {other:?}"),
    }
    // A voice with a lexicon (Chinese) speaks too, when the smoke models include one.
    if lexicon_voice.is_some() {
        helper.send(load_lexicon_voice(40, Path::new("lexicon-voice")), &[]);
        assert!(matches!(helper.receive().0, Response::Ready { id: 40 }));
        helper.send(
            serde_json::json!({"type": "synthesize", "id": 41, "text": "白方三步将死。", "speed": 1.0}),
            &[],
        );
        match helper.receive() {
            (
                Response::Audio {
                    id: 41,
                    sample_rate,
                    ..
                },
                samples,
            ) => {
                assert!(sample_rate > 0);
                assert!(
                    samples.len() > sample_rate as usize,
                    "at least a second of speech"
                );
                assert!(samples.iter().any(|s| s.abs() > 0.05), "audible");
            }
            other => panic!("expected audio, got {:?}", other.0),
        }
    } else {
        assert!(
            std::env::var_os("SPEECH_SMOKE_REQUIRED").is_none(),
            "SPEECH_SMOKE_REQUIRED is set, but SPEECH_SMOKE_LEXICON_VOICE is not"
        );
    }
    assert_eq!(helper.close_and_wait(), 0);
}
