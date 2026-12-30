//! The Coach's voice: an on-device voice reads answers aloud, and a question can be asked by voice.
//! A separate helper program (`engines/speech`) does the speech work; this module installs the
//! helper, the voices and the speech recognizer from the signed speech catalog, supervises the
//! helper, tells an answer's language, plays the audio and records the microphone.

mod audio;
pub mod capture;
pub(crate) mod helper;
mod language;
pub mod playback;
mod session;
// The frames between Studio and the helper. The helper compiles this same file, so both sides of
// the pipe share one source; Studio never reads requests outside its tests.
#[allow(dead_code)]
pub(crate) mod protocol;
pub(crate) mod store;
mod tempo;

use crate::error::Error;
use crate::infra::path_authority::Place;
use crate::infra::path_authority::{
    ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, AuthorizedDir,
};
use serde::Deserialize;
use specta::Type;
use store::SpeechArtefact;

/// The helper's file name inside its installed tree.
#[cfg(windows)]
pub(crate) const HELPER_EXECUTABLE: &str = "chessriddle-speech.exe";
#[cfg(not(windows))]
pub(crate) const HELPER_EXECUTABLE: &str = "chessriddle-speech";

/// What a speech catalog entry installs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SpeechArtefactKind {
    Helper,
    Recognizer,
    Voice,
}

/// The signed fields of one speech catalog entry, as the renderer read them from the verified
/// catalog; the native side checks the entry signature again before anything is downloaded.
#[derive(Clone, Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeechInstallRequest {
    pub id: String,
    pub kind: SpeechArtefactKind,
    pub download_link: String,
    pub sha256: String,
    pub signature: String,
}

fn speech_directory<R: tauri::Runtime>(app: &tauri::AppHandle<R>) -> Result<AuthorizedDir, Error> {
    ensure_app_owned_default_dir(&AppDataDir::for_app(app)?, AppOwnedDefaultRoot::Speech)
}

/// The installed speech artefacts, read from the speech directory.
#[tauri::command]
#[specta::specta]
pub async fn speech_installed(app: tauri::AppHandle) -> Result<Vec<SpeechArtefact>, Error> {
    crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || store::installed(&speech_directory(&app)?))
        .await
}

/// Downloads and installs one speech catalog entry, reporting progress under `progress_id`.
#[tauri::command]
#[specta::specta]
pub async fn speech_install(
    request: SpeechInstallRequest,
    progress_id: String,
    job_id: String,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), Error> {
    let artefact = SpeechArtefact::validated(&request.id, &request.sha256)?;
    let authority = state.pgn_path_authority.clone();
    let root_app = app.clone();
    let root = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || {
            let directory = speech_directory(&root_app)?;
            authority.with_paths_unasked(|authority| authority.speech_root(&directory))?
        })
        .await?;
    let executable =
        (request.kind == SpeechArtefactKind::Helper).then(|| HELPER_EXECUTABLE.to_owned());
    crate::fs::install_speech_archive(
        progress_id,
        request.download_link,
        root,
        artefact.directory_name(),
        executable,
        &app,
        window.label(),
        state.inner(),
        job_id,
        crate::fs::ArtifactIntegrity {
            sha256: request.sha256,
            signature: request.signature,
        },
    )
    .await
}

/// Removes an installed speech artefact; false when it was not installed.
#[tauri::command]
#[specta::specta]
pub async fn speech_remove(
    artefact: SpeechArtefact,
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppState>,
) -> Result<bool, Error> {
    let artefact = SpeechArtefact::validated(&artefact.id, &artefact.sha256)?;
    // Nothing may read the tree while it goes: the reading stops and the helper is reaped.
    state.speech.retire().await;
    crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || store::remove(&speech_directory(&app)?, &artefact))
        .await
}

/// The Coach's voice for the whole app: the helper supervisor, the audio device and the running
/// reading job. The threads start on first use.
#[derive(Default)]
pub struct SpeechService {
    supervisor: std::sync::OnceLock<helper::HelperSupervisor>,
    audio: std::sync::OnceLock<audio::AudioDevice>,
    pub(crate) playback: playback::PlaybackRegistry,
    pub(crate) voice: capture::VoiceInputRegistry,
}

impl SpeechService {
    pub(crate) fn supervisor(&self) -> &helper::HelperSupervisor {
        self.supervisor.get_or_init(helper::HelperSupervisor::start)
    }

    fn audio(&self) -> &audio::AudioDevice {
        self.audio.get_or_init(audio::AudioDevice::start)
    }

    /// Ends the reading and the voice input a window's page started: the page is gone.
    pub fn end_window_sessions(&self, window: &str) {
        self.playback.stop_window(window);
        self.voice.cancel_window(window);
    }

    /// Ends the reading and the voice input that run: what they use is about to go.
    fn end_sessions(&self) {
        self.playback.stop_all();
        self.voice.cancel_all();
    }

    /// Stops reading, voice input and the helper before a speech tree is removed or replaced.
    pub(crate) async fn retire(&self) {
        self.end_sessions();
        if let Some(supervisor) = self.supervisor.get() {
            supervisor.retire().await;
        }
    }

    /// Stops everything for good: the app is exiting.
    pub async fn shutdown(&self) {
        self.end_sessions();
        if let Some(supervisor) = self.supervisor.get() {
            supervisor.shutdown().await;
        }
    }
}

/// The installed helper as a launch: its program resolved through the speech root's execute
/// grant, the speech directory it starts in, and the version its catalog entry names.
fn helper_launch(
    state: &crate::AppState,
    directory: &AuthorizedDir,
    helper: &SpeechArtefact,
    version: String,
) -> Result<helper::HelperLaunch, Error> {
    let root = state
        .pgn_path_authority
        .with_paths_unasked(|authority| authority.speech_root(directory))??;
    let resolved =
        state
            .pgn_path_authority
            .with_paths(&[Place::Stored(&root)], |authority| {
                authority.resolve(
                    &root,
                    crate::infra::path_authority::PathOperation::SpeechExecute,
                    &[
                        std::ffi::OsString::from(helper.directory_name()),
                        std::ffi::OsString::from(HELPER_EXECUTABLE),
                    ],
                )
            })??;
    let executable = resolved
        .target()
        .ok_or_else(|| Error::InvalidInput("the speech helper is not installed".into()))?
        .to_path_buf();
    Ok(helper::HelperLaunch {
        executable,
        directory: directory.path().to_path_buf(),
        version,
    })
}

/// The lexicon a voice without espeak-ng pronunciation ships (Chinese).
const LEXICON_FILE: &str = "lexicon.txt";
/// The text rules (phone numbers, dates, numbers) that come with such a lexicon.
const LEXICON_RULES: [&str; 3] = ["phone.fst", "date.fst", "number.fst"];

/// A voice's files inside its installed tree, relative to the speech directory; espeak-ng's data
/// comes with the helper.
fn voice_files(
    directory: &AuthorizedDir,
    helper: &SpeechArtefact,
    voice: &SpeechArtefact,
) -> helper::VoiceFiles {
    let tree = std::path::PathBuf::from(voice.directory_name());
    // A voice that reads a lexicon ships one; the rest are phonemized by espeak-ng.
    let has_lexicon = directory
        .open_regular_relative(&tree.join(LEXICON_FILE))
        .is_ok();
    let pronunciation = if has_lexicon {
        helper::Pronunciation::Lexicon {
            lexicon: tree.join(LEXICON_FILE),
            rules: LEXICON_RULES.iter().map(|rule| tree.join(rule)).collect(),
        }
    } else {
        helper::Pronunciation::Espeak(
            std::path::PathBuf::from(helper.directory_name()).join("espeak-ng-data"),
        )
    };
    helper::VoiceFiles {
        model: tree.join("model.onnx"),
        tokens: tree.join("tokens.txt"),
        pronunciation,
    }
}

/// A reading job as the renderer starts it.
#[derive(Clone, Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeechPlayJob {
    pub job_id: String,
    pub helper: SpeechArtefact,
    /// The helper version the verified catalog names; the helper must report exactly this.
    pub helper_version: String,
    pub voice: SpeechArtefact,
    pub chunks: Vec<playback::SpeechChunk>,
    /// 1.0 is the voice's own rate, 0.5 to 3.0.
    pub speed: f32,
    /// 0.0 to 1.0.
    pub volume: f32,
}

struct HelperSynthesizer {
    supervisor: helper::HelperSupervisor,
    launch: helper::HelperLaunch,
    voice: helper::VoiceFiles,
}

impl playback::Synthesizer for HelperSynthesizer {
    fn synthesize(
        &self,
        text: String,
        speed: f32,
        cancelled: std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) -> std::pin::Pin<
        Box<
            dyn std::future::Future<Output = Result<helper::Speech, helper::HelperFailure>>
                + Send
                + '_,
        >,
    > {
        Box::pin(at_speed(speed, move |voice_speed| {
            self.supervisor.synthesize(
                self.launch.clone(),
                self.voice.clone(),
                text,
                voice_speed,
                cancelled,
            )
        }))
    }
}

/// What `synthesize` says, at `speed`. The voice only slows down by itself: what is faster is said
/// at the voice's own rate and shortened here (`tempo`).
async fn at_speed<F>(
    speed: f32,
    synthesize: impl FnOnce(f32) -> F,
) -> Result<helper::Speech, helper::HelperFailure>
where
    F: std::future::Future<Output = Result<helper::Speech, helper::HelperFailure>>,
{
    let speech = synthesize(speed.min(1.0)).await?;
    if speed <= 1.0 {
        return Ok(speech);
    }
    let helper::Speech {
        sample_rate,
        samples,
    } = speech;
    let samples = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || Ok::<_, Error>(tempo::shorten(samples, sample_rate, speed)))
        .await
        .map_err(|error| match error {
            Error::Cancellation => helper::HelperFailure::ShutDown,
            error => helper::HelperFailure::Failed {
                code: protocol::ErrorCode::SynthesisFailed,
                message: format!("shortening failed: {}", error.diagnostic()),
            },
        })?;
    Ok(helper::Speech {
        sample_rate,
        samples,
    })
}

/// Starts reading `job` aloud, ending any reading that runs; progress and the end arrive as
/// `SpeechPlayback` events for the job's id.
#[tauri::command]
#[specta::specta]
pub async fn speech_play(
    job: SpeechPlayJob,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), Error> {
    use tauri_specta::Event as _;
    playback::validate_job(&job.chunks, job.speed, job.volume)?;
    let helper = SpeechArtefact::validated(&job.helper.id, &job.helper.sha256)?;
    let voice = SpeechArtefact::validated(&job.voice.id, &job.voice.sha256)?;
    let service = state.speech.clone();
    // The helper does one thing at a time: a recognition the reading would wait behind goes.
    service.voice.preempt_recognition();
    let owner = window.label().to_owned();
    let controls = service.playback.begin(&job.job_id, &owner);
    let state = state.inner().clone();
    let directory_app = app.clone();
    let version = job.helper_version.clone();
    let setup = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || {
            let directory = speech_directory(&directory_app)?;
            let launch = helper_launch(&state, &directory, &helper, version)?;
            Ok::<_, Error>((launch, voice_files(&directory, &helper, &voice)))
        })
        .await;
    let job_id = job.job_id.clone();
    tauri::async_runtime::spawn(async move {
        let emit = |kind: playback::SpeechPlaybackKind| {
            let event = playback::SpeechPlayback {
                job_id: job_id.clone(),
                kind,
            };
            if let Err(error) = event.emit_to(&app, owner.as_str()) {
                log::warn!("speech playback event for {job_id} failed: {error}");
            }
        };
        let (reason, error) = match setup {
            Err(error) => (playback::PlaybackEndReason::Failed, Some(error)),
            Ok((launch, voice)) => match service.audio().open().await {
                Err(error) => (playback::PlaybackEndReason::Failed, Some(error)),
                Ok(mut output) => {
                    let synthesizer = std::sync::Arc::new(HelperSynthesizer {
                        supervisor: service.supervisor().clone(),
                        launch,
                        voice,
                    });
                    playback::run_job(
                        job.chunks,
                        job.speed,
                        job.volume,
                        &mut output,
                        synthesizer,
                        controls,
                        &emit,
                    )
                    .await
                }
            },
        };
        if let Some(error) = &error {
            log::warn!("reading {job_id} failed: {}", error.diagnostic());
        }
        service.playback.finish(&job_id);
        emit(playback::SpeechPlaybackKind::Ended {
            reason,
            error: error.map(|error| error.renderer_payload()),
        });
    });
    Ok(())
}

/// Pauses, resumes, stops, skips or changes the speed of the reading `job_id`; false when it is
/// not the one running.
#[tauri::command]
#[specta::specta]
pub fn speech_playback_control(
    job_id: String,
    control: playback::PlaybackControl,
    state: tauri::State<'_, crate::AppState>,
) -> Result<bool, Error> {
    playback::validate_control(control)?;
    Ok(state.speech.playback.control(&job_id, control))
}

/// The recognizer's files inside its installed tree, relative to the speech directory; `None` when
/// it is not installed.
fn recognizer_files(
    directory: &AuthorizedDir,
    recognizer: &SpeechArtefact,
) -> Option<helper::RecognizerFiles> {
    let tree = std::path::PathBuf::from(recognizer.directory_name());
    let present = ["encoder.onnx", "decoder.onnx", "tokens.txt"]
        .iter()
        .all(|file| directory.open_regular_relative(&tree.join(file)).is_ok());
    present.then(|| helper::RecognizerFiles {
        encoder: tree.join("encoder.onnx"),
        decoder: tree.join("decoder.onnx"),
        tokens: tree.join("tokens.txt"),
    })
}

/// A voice input session as the renderer starts it.
#[derive(Clone, Debug, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceInputStart {
    pub session_id: String,
    pub helper: SpeechArtefact,
    /// The helper version the verified catalog names; the helper must report exactly this.
    pub helper_version: String,
    pub recognizer: SpeechArtefact,
}

struct HelperRecognizer {
    supervisor: helper::HelperSupervisor,
    launch: helper::HelperLaunch,
    files: helper::RecognizerFiles,
}

impl capture::Recognizer for HelperRecognizer {
    fn recognize(
        &self,
        samples: Vec<f32>,
        cancelled: std::sync::Arc<std::sync::atomic::AtomicBool>,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<String, helper::HelperFailure>> + Send + '_>,
    > {
        Box::pin(self.supervisor.recognize(
            self.launch.clone(),
            self.files.clone(),
            capture::RECOGNITION_RATE,
            samples,
            cancelled,
        ))
    }
}

/// Records the microphone for `request.session_id`, ending any session that runs and the reading;
/// the level, the recognition and the end arrive as `VoiceInput` events for that id.
#[tauri::command]
#[specta::specta]
pub async fn voice_input_start(
    request: VoiceInputStart,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::AppState>,
) -> Result<(), Error> {
    use tauri_specta::Event as _;
    let helper = SpeechArtefact::validated(&request.helper.id, &request.helper.sha256)?;
    let recognizer = SpeechArtefact::validated(&request.recognizer.id, &request.recognizer.sha256)?;
    let service = state.speech.clone();
    service.playback.stop_all();
    let session_id = request.session_id;
    let owner = window.label().to_owned();
    let controls = service.voice.begin(&session_id, &owner);
    let state = state.inner().clone();
    let directory_app = app.clone();
    let version = request.helper_version;
    let setup = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || {
            let directory = speech_directory(&directory_app)?;
            let files = recognizer_files(&directory, &recognizer);
            let launch = helper_launch(&state, &directory, &helper, version)?;
            Ok::<_, Error>((launch, files))
        })
        .await;
    let setup = match setup {
        Ok(setup) => setup,
        Err(error) => {
            // Nothing recorded yet: the command's own error says why.
            service.voice.finish(&session_id);
            return Err(error);
        }
    };
    let emit = std::sync::Arc::new({
        let session_id = session_id.clone();
        move |kind: capture::VoiceInputKind| {
            let event = capture::VoiceInput {
                session_id: session_id.clone(),
                kind,
            };
            if let Err(error) = event.emit_to(&app, owner.as_str()) {
                log::warn!("voice input event for {session_id} failed: {error}");
            }
        }
    });
    tauri::async_runtime::spawn(async move {
        let failed = |error| capture::VoiceInputOutcome::Failed { error };
        let outcome = match setup {
            (_, None) => failed(capture::VoiceInputError::RecognizerMissing),
            (launch, Some(files)) => {
                // The system's audio stream stays on the thread that opened it.
                let (done, recorded) = tokio::sync::oneshot::channel();
                let recording_controls = controls.clone();
                let level_emit = emit.clone();
                let started = std::thread::Builder::new()
                    .name("voice-input".into())
                    .spawn(move || {
                        let recorded = capture::record(
                            &capture::SystemMicrophone,
                            &recording_controls,
                            &|level| level_emit(capture::VoiceInputKind::Level { level }),
                            capture::TICK,
                            capture::NO_SAMPLES_LIMIT,
                        );
                        let _ = done.send(recorded);
                    });
                let recorded = match started {
                    Ok(_) => recorded.await.unwrap_or(capture::Recorded::Ended(failed(
                        capture::VoiceInputError::NoMicrophone,
                    ))),
                    Err(error) => {
                        log::warn!("the voice input thread did not start: {error}");
                        capture::Recorded::Ended(failed(capture::VoiceInputError::NoMicrophone))
                    }
                };
                let recognizer = HelperRecognizer {
                    supervisor: service.supervisor().clone(),
                    launch,
                    files,
                };
                capture::recognize(&session_id, recorded, &recognizer, &controls, &|kind| {
                    emit(kind)
                })
                .await
            }
        };
        service.voice.finish(&session_id);
        emit(capture::VoiceInputKind::Ended { outcome });
    });
    Ok(())
}

/// Ends the recording of `session_id` and recognizes it; false when it is not the one running.
#[tauri::command]
#[specta::specta]
pub fn voice_input_stop(session_id: String, state: tauri::State<'_, crate::AppState>) -> bool {
    state.speech.voice.stop(&session_id)
}

/// Drops the recording or recognition of `session_id`; false when it is not the one running.
#[tauri::command]
#[specta::specta]
pub fn voice_input_cancel(session_id: String, state: tauri::State<'_, crate::AppState>) -> bool {
    state.speech.voice.cancel(&session_id)
}

/// The language of `text` as a two-letter code, when it can be told reliably.
#[tauri::command]
#[specta::specta]
pub fn speech_detect_language(text: String) -> Option<String> {
    language::detect(&text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_voice_is_asked_for_its_own_rate_at_most_and_the_rest_is_shortened() {
        for (speed, asked, samples) in [(0.5, 0.5, 9_000), (1.0, 1.0, 9_000), (3.0, 1.0, 3_000)] {
            let speech = at_speed(speed, |voice_speed| async move {
                assert_eq!(voice_speed, asked);
                Ok(helper::Speech {
                    sample_rate: 22_050,
                    samples: vec![0.1; 9_000],
                })
            })
            .await
            .unwrap();
            assert_eq!(speech.samples.len(), samples, "{speed}");
            assert_eq!(speech.sample_rate, 22_050);
        }
        let failed = at_speed(3.0, |_| async { Err(helper::HelperFailure::TimedOut) }).await;
        assert!(matches!(failed, Err(helper::HelperFailure::TimedOut)));
    }

    const DIGEST: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn speech_dir(root: &std::path::Path) -> AuthorizedDir {
        ensure_app_owned_default_dir(&AppDataDir::for_test(root), AppOwnedDefaultRoot::Speech)
            .unwrap()
    }

    fn state(root: &std::path::Path) -> crate::AppState {
        let state = crate::AppState::default();
        state
            .pgn_path_authority
            .install(
                crate::infra::path_authority::PathAuthority::open(
                    root.join("path-authority.json"),
                    vec![],
                )
                .unwrap(),
            )
            .unwrap();
        state
    }

    #[test]
    fn the_helper_launches_only_from_its_installed_tree() {
        let root = tempfile::tempdir().unwrap();
        let directory = speech_dir(&root.path().join("app"));
        let state = state(root.path());
        let helper = SpeechArtefact::validated("helper-linux-x64", DIGEST).unwrap();

        // Nothing installed: no launch.
        assert!(helper_launch(&state, &directory, &helper, "1.0.0".into()).is_err());

        let tree = directory.path().join(helper.directory_name());
        std::fs::create_dir(&tree).unwrap();
        std::fs::write(tree.join(HELPER_EXECUTABLE), b"helper").unwrap();
        let launch = helper_launch(&state, &directory, &helper, "1.0.0".into()).unwrap();
        assert_eq!(
            std::fs::canonicalize(&launch.executable).unwrap(),
            std::fs::canonicalize(tree.join(HELPER_EXECUTABLE)).unwrap()
        );
        assert_eq!(launch.directory, directory.path());
        assert_eq!(launch.version, "1.0.0");

        // Another version of the helper is another tree.
        let other = SpeechArtefact::validated("helper-linux-x64", &"f".repeat(64)).unwrap();
        assert!(helper_launch(&state, &directory, &other, "1.0.0".into()).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_helper_that_is_a_link_out_of_the_speech_directory_is_refused() {
        let root = tempfile::tempdir().unwrap();
        let directory = speech_dir(&root.path().join("app"));
        let state = state(root.path());
        let helper = SpeechArtefact::validated("helper-linux-x64", DIGEST).unwrap();
        let outside = root.path().join("elsewhere");
        std::fs::write(&outside, b"not the helper").unwrap();
        let tree = directory.path().join(helper.directory_name());
        std::fs::create_dir(&tree).unwrap();
        std::os::unix::fs::symlink(&outside, tree.join(HELPER_EXECUTABLE)).unwrap();

        assert!(helper_launch(&state, &directory, &helper, "1.0.0".into()).is_err());
    }

    /// Every path in the frames that load models, by the field that carries it.
    fn frame_paths(request: &protocol::Request) -> Vec<String> {
        let frame = serde_json::to_value(request).unwrap();
        frame
            .as_object()
            .unwrap()
            .iter()
            .filter(|(field, _)| !matches!(field.as_str(), "type" | "id"))
            .flat_map(|(_, value)| match value {
                serde_json::Value::Array(paths) => paths.clone(),
                serde_json::Value::Null => Vec::new(),
                path => vec![path.clone()],
            })
            .map(|path| path.as_str().unwrap().to_owned())
            .collect()
    }

    #[test]
    fn models_are_named_relative_to_the_directory_the_helper_starts_in() {
        let root = tempfile::tempdir().unwrap();
        let directory = speech_dir(&root.path().join("Jürgen"));
        let helper = SpeechArtefact::validated("helper-linux-x64", DIGEST).unwrap();
        let voice = SpeechArtefact::validated("voice-de", DIGEST).unwrap();
        let lexicon_voice = SpeechArtefact::validated("voice-zh", DIGEST).unwrap();
        let recognizer = SpeechArtefact::validated("recognizer-small", DIGEST).unwrap();
        let install = |artefact: &SpeechArtefact, files: &[&str]| {
            let tree = directory.path().join(artefact.directory_name());
            std::fs::create_dir(&tree).unwrap();
            for file in files {
                std::fs::write(tree.join(file), b"x").unwrap();
            }
        };
        install(&helper, &[HELPER_EXECUTABLE, "espeak-ng-data"]);
        install(&voice, &["model.onnx", "tokens.txt"]);
        install(
            &lexicon_voice,
            &[
                "model.onnx",
                "tokens.txt",
                LEXICON_FILE,
                "phone.fst",
                "date.fst",
                "number.fst",
            ],
        );
        install(&recognizer, &["encoder.onnx", "decoder.onnx", "tokens.txt"]);

        let frames = [
            helper::load_voice(1, &voice_files(&directory, &helper, &voice)).unwrap(),
            helper::load_voice(2, &voice_files(&directory, &helper, &lexicon_voice)).unwrap(),
            helper::load_recognizer(3, &recognizer_files(&directory, &recognizer).unwrap())
                .unwrap(),
        ];
        for (frame, count) in frames.iter().zip([3, 6, 3]) {
            let paths = frame_paths(frame);
            assert_eq!(paths.len(), count, "{paths:?}");
            for path in paths {
                assert!(path.is_ascii(), "{path}");
                assert!(std::path::Path::new(&path).is_relative(), "{path}");
                assert!(directory.path().join(&path).exists(), "{path}");
            }
        }
    }
}
