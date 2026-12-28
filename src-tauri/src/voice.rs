//! Voice output: ChessRiddle's recorded announcements of moves and pieces.
//!
//! The website publishes one voice per language as content-addressed MP3 files with a manifest that
//! maps an announcement to its file. Studio downloads the files an announcement needs, proves each
//! against the SHA-256 in its name and keeps it in an app-owned directory, from where the loopback
//! sound server plays it. The requests carry no account data.

use crate::{
    error::{Error, RemoteHttpRejection},
    infra::{
        blocking::BLOCKING_GATEWAY,
        net::{read_bounded_body, BoundedBodyError},
        path_authority::AuthorizedDir,
    },
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use specta::Type;
use std::{
    collections::HashMap,
    ffi::OsStr,
    io::Write,
    path::Path,
    sync::{Arc, Mutex, OnceLock, PoisonError},
    time::Duration,
};
use tokio::sync::OnceCell;

const VOICE_ROOT: &str = "https://chessriddle.com/voice/v1";
/// The published languages Studio also has, each with the voice the website plays by default.
const VOICES: [(&str, &str); 11] = [
    ("de", "male"),
    ("en", "male"),
    ("es", "male"),
    ("fr", "male"),
    ("id", "male"),
    ("it", "male"),
    ("nl", "male"),
    ("pl", "male"),
    ("pt", "male"),
    ("ru", "male"),
    ("tr", "female"),
];
/// A manifest has about 3,000 entries in 300 KB, a clip about 20 KB.
const MAX_MANIFEST_BYTES: usize = 4 * 1024 * 1024;
const MAX_CLIP_BYTES: usize = 1024 * 1024;
/// The longest announcement, a promotion with capture and mate, has about 60 characters.
const MAX_ANNOUNCEMENT_BYTES: usize = 256;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
/// The website's pauses between the parts of an announcement that has no recording of its own.
const SEPARATORS: [(&str, u32); 2] = [(", ", 160), (" ", 35)];

#[derive(Debug, Deserialize)]
struct Manifest {
    /// Whole announcements, such as "knight takes f3, check".
    announcements: HashMap<String, String>,
    /// Single words and squares, for an announcement without a recording.
    parts: HashMap<String, String>,
}

/// One recording of an announcement: its name on the sound server, and the pause after it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VoiceClip {
    pub file: String,
    pub gap_after_ms: u32,
}

pub(crate) struct VoiceStore {
    root: String,
    directory: OnceLock<Arc<AuthorizedDir>>,
    /// One manifest per language for the life of the process; a failed download is tried again.
    manifests: HashMap<&'static str, OnceCell<Manifest>>,
    /// The recordings prepared in this process, or being prepared: the download ahead and the spoken
    /// announcement ask for the same one at once and share it. Bounded by the published manifests;
    /// a failed download is tried again.
    clips: Mutex<HashMap<String, Arc<OnceCell<()>>>>,
}

impl Default for VoiceStore {
    fn default() -> Self {
        Self::with_root(VOICE_ROOT.into())
    }
}

/// `<sha256>.mp3`: the only names accepted from a manifest, so none can leave the directory.
fn digest_of(file: &str) -> Option<&str> {
    file.strip_suffix(".mp3").filter(|digest| {
        digest.len() == 64
            && digest
                .bytes()
                .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    })
}

impl Manifest {
    /// The recordings of `text`: the whole announcement, or its longest known parts in order.
    fn clips(&self, text: &str) -> Option<Vec<VoiceClip>> {
        if let Some(file) = self.announcements.get(text) {
            return Some(vec![VoiceClip {
                file: file.clone(),
                gap_after_ms: 0,
            }]);
        }
        let mut clips = Vec::new();
        let mut rest = text;
        while !rest.is_empty() {
            let (part, file) = self
                .parts
                .iter()
                .filter(|(part, _)| !part.is_empty())
                .filter(|(part, _)| {
                    rest.strip_prefix(part.as_str()).is_some_and(|after| {
                        after.is_empty()
                            || SEPARATORS
                                .iter()
                                .any(|(separator, _)| after.starts_with(separator))
                    })
                })
                .max_by_key(|(part, _)| part.len())?;
            rest = &rest[part.len()..];
            let mut gap_after_ms = 0;
            if let Some((separator, gap)) = SEPARATORS
                .iter()
                .find(|(separator, _)| rest.starts_with(separator))
            {
                rest = &rest[separator.len()..];
                gap_after_ms = *gap;
            }
            clips.push(VoiceClip {
                file: file.clone(),
                gap_after_ms,
            });
        }
        (!clips.is_empty()).then_some(clips)
    }
}

async fn download(client: &reqwest::Client, url: &str, max_bytes: usize) -> Result<Vec<u8>, Error> {
    let response = client.get(url).timeout(REQUEST_TIMEOUT).send().await?;
    if !response.status().is_success() {
        return Err(Error::RemoteHttpRejection(RemoteHttpRejection {
            status: response.status().as_u16(),
            authorization_sent: false,
        }));
    }
    read_bounded_body(response, max_bytes)
        .await
        .map_err(|error| match error {
            BoundedBodyError::Transport(error) => error.into(),
            BoundedBodyError::TooLarge => {
                Error::ResourceLimit("voice recording exceeds its size limit".into())
            }
        })
}

impl VoiceStore {
    fn with_root(root: String) -> Self {
        Self {
            root,
            directory: OnceLock::new(),
            manifests: VOICES
                .iter()
                .map(|(locale, _)| (*locale, OnceCell::new()))
                .collect(),
            clips: Mutex::default(),
        }
    }

    /// Names where the recordings are kept. Called once, at startup.
    pub(crate) fn attach_directory(&self, directory: Arc<AuthorizedDir>) {
        if self.directory.set(directory).is_err() {
            log::warn!("the voice directory was attached twice; the first one stays");
        }
    }

    async fn manifest(
        &self,
        client: &reqwest::Client,
        base: &str,
        locale: &str,
    ) -> Result<&Manifest, Error> {
        self.manifests
            .get(locale)
            .ok_or_else(|| Error::InvalidInput("unknown voice language".into()))?
            .get_or_try_init(|| async {
                let body =
                    download(client, &format!("{base}/manifest.json"), MAX_MANIFEST_BYTES).await?;
                let manifest: Manifest = serde_json::from_slice(&body)
                    .map_err(|_| Error::InvalidInput("invalid voice manifest".into()))?;
                let mut files = manifest
                    .announcements
                    .values()
                    .chain(manifest.parts.values());
                if files.any(|file| digest_of(file).is_none()) {
                    return Err(Error::InvalidInput("invalid voice manifest".into()));
                }
                Ok(manifest)
            })
            .await
    }

    async fn clip(
        &self,
        client: &reqwest::Client,
        base: &str,
        directory: &Arc<AuthorizedDir>,
        file: &str,
    ) -> Result<(), Error> {
        let prepared = Arc::clone(
            self.clips
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .entry(file.to_owned())
                .or_default(),
        );
        prepared
            .get_or_try_init(|| fetch_clip(client, base, directory, file))
            .await
            .copied()
    }

    /// Makes the recordings of one announcement playable and names them in order.
    pub(crate) async fn prepare(
        &self,
        client: &reqwest::Client,
        locale: &str,
        text: &str,
    ) -> Result<Vec<VoiceClip>, Error> {
        let voice = VOICES
            .iter()
            .find_map(|(name, voice)| (*name == locale).then_some(*voice))
            .ok_or_else(|| Error::InvalidInput("unknown voice language".into()))?;
        if text.len() > MAX_ANNOUNCEMENT_BYTES {
            return Err(Error::InvalidInput("voice announcement is too long".into()));
        }
        let directory = self
            .directory
            .get()
            .ok_or_else(|| Error::Conflict("the voice directory is unavailable".into()))?;
        let base = format!("{}/{locale}/{voice}", self.root);
        let clips = self
            .manifest(client, &base, locale)
            .await?
            .clips(text)
            .ok_or_else(|| Error::InvalidInput("no voice recording for this text".into()))?;
        // Every part settles before the first failure is reported: a part dropped in the middle of
        // its write would let the next request write the same file beside it.
        futures_util::future::join_all(
            clips
                .iter()
                .map(|clip| self.clip(client, &base, directory, &clip.file)),
        )
        .await
        .into_iter()
        .collect::<Result<(), _>>()?;
        Ok(clips)
    }
}

fn is_kept(directory: &AuthorizedDir, file: &str) -> Result<bool, Error> {
    match directory.open_regular_relative(Path::new(file)) {
        Ok(_) => Ok(true),
        Err(error) if error.is_missing_entry() => Ok(false),
        Err(error) => Err(error),
    }
}

/// Downloads a recording unless it is kept already. Only [`VoiceStore::clip`] calls it, once at a
/// time per recording: two writers of one file refuse each other.
async fn fetch_clip(
    client: &reqwest::Client,
    base: &str,
    directory: &Arc<AuthorizedDir>,
    file: &str,
) -> Result<(), Error> {
    let kept = {
        let (directory, file) = (Arc::clone(directory), file.to_owned());
        BLOCKING_GATEWAY
            .spawn(move || is_kept(&directory, &file))
            .await?
    };
    if kept {
        return Ok(());
    }
    let bytes = download(client, &format!("{base}/{file}"), MAX_CLIP_BYTES).await?;
    if digest_of(file) != Some(format!("{:x}", Sha256::digest(&bytes)).as_str()) {
        return Err(Error::InvalidInput("voice recording is damaged".into()));
    }
    let (directory, file) = (Arc::clone(directory), file.to_owned());
    BLOCKING_GATEWAY
        .spawn(move || {
            // The recording can always be downloaded again, so its durability does not matter.
            directory
                .atomic_replace_leaf_identified(OsStr::new(&file), |target| {
                    target.write_all(&bytes).map_err(Error::from)
                })
                .map(|_| ())
        })
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn prepare_voice_clips(
    state: tauri::State<'_, crate::StudioState>,
    locale: String,
    text: String,
) -> Result<Vec<VoiceClip>, Error> {
    state
        .voice
        .prepare(&state.json_http_client, &locale, &text)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
    };
    use axum::{extract::Path as UrlPath, http::StatusCode, routing::get, Router};
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn file_for(bytes: &[u8]) -> String {
        format!("{:x}.mp3", Sha256::digest(bytes))
    }

    /// The website: a German manifest and the recordings named in it, counting every request.
    async fn website(
        manifest: serde_json::Value,
        recordings: HashMap<String, Vec<u8>>,
    ) -> (String, Arc<AtomicUsize>) {
        let requests = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&requests);
        let app = Router::new().route(
            "/de/male/:file",
            get(move |UrlPath(file): UrlPath<String>| {
                counter.fetch_add(1, Ordering::SeqCst);
                let body = if file == "manifest.json" {
                    Some(manifest.to_string().into_bytes())
                } else {
                    recordings.get(&file).cloned()
                };
                async move {
                    // A recording takes its time; a missing one is refused at once.
                    if body.is_some() {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                    body.ok_or(StatusCode::NOT_FOUND)
                }
            }),
        );
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let root = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(
            axum::Server::from_tcp(listener)
                .unwrap()
                .serve(app.into_make_service()),
        );
        (root, requests)
    }

    fn store(root: String) -> (tempfile::TempDir, VoiceStore) {
        let home = tempfile::tempdir().unwrap();
        let store = store_in(&home, root);
        (home, store)
    }

    fn store_in(home: &tempfile::TempDir, root: String) -> VoiceStore {
        let store = VoiceStore::with_root(root);
        store.attach_directory(Arc::new(
            ensure_app_owned_default_dir(
                &AppDataDir::for_test(home.path()),
                AppOwnedDefaultRoot::VoiceClips,
            )
            .unwrap(),
        ));
        store
    }

    fn client() -> reqwest::Client {
        reqwest::Client::builder().no_proxy().build().unwrap()
    }

    #[test]
    fn an_announcement_is_one_recording_or_its_longest_parts_with_pauses() {
        let map = |entries: &[(&str, &str)]| {
            entries
                .iter()
                .map(|(key, file)| ((*key).to_owned(), (*file).to_owned()))
                .collect()
        };
        let manifest = Manifest {
            announcements: map(&[("Springer f3", "whole")]),
            parts: map(&[
                ("Springer", "knight"),
                ("Schach", "check"),
                ("Schachmatt", "mate"),
                ("b", "b"),
                ("bd2", "wrong"),
                ("d2", "d2"),
            ]),
        };
        let spoken = |text: &str| {
            manifest.clips(text).map(|clips| {
                clips
                    .into_iter()
                    .map(|clip| (clip.file, clip.gap_after_ms))
                    .collect::<Vec<_>>()
            })
        };
        assert_eq!(spoken("Springer f3"), Some(vec![("whole".into(), 0)]));
        assert_eq!(
            spoken("Springer b d2, Schachmatt"),
            Some(vec![
                ("knight".into(), 35),
                ("b".into(), 35),
                ("d2".into(), 160),
                ("mate".into(), 0),
            ])
        );
        assert_eq!(spoken("Springer z9"), None);
        assert_eq!(spoken(""), None);
    }

    #[tokio::test]
    async fn a_recording_is_downloaded_once_and_kept() {
        let bytes = b"recording".to_vec();
        let file = file_for(&bytes);
        let (root, requests) = website(
            serde_json::json!({"announcements": {"Dame h7": file}, "parts": {}}),
            HashMap::from([(file.clone(), bytes.clone())]),
        )
        .await;
        let (home, store) = store(root.clone());
        let expected = vec![VoiceClip {
            file: file.clone(),
            gap_after_ms: 0,
        }];
        for _ in 0..2 {
            let clips = store.prepare(&client(), "de", "Dame h7").await.unwrap();
            assert_eq!(clips, expected);
        }
        assert_eq!(requests.load(Ordering::SeqCst), 2, "manifest and recording");
        assert_eq!(
            std::fs::read(home.path().join("voice-clips").join(&file)).unwrap(),
            bytes
        );
        // The next start of the app asks for the manifest only.
        let restarted = store_in(&home, root);
        let clips = restarted.prepare(&client(), "de", "Dame h7").await;
        assert_eq!(clips.unwrap(), expected);
        assert_eq!(requests.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn requests_for_one_recording_at_once_share_its_download() {
        let bytes = b"recording".to_vec();
        let file = file_for(&bytes);
        // The whole announcement and one whose two parts are the same recording.
        let (root, requests) = website(
            serde_json::json!({"announcements": {"Dame h7": file}, "parts": {"Dame": file, "h7": file}}),
            HashMap::from([(file.clone(), bytes)]),
        )
        .await;
        let (_home, store) = store(root);
        let client = client();
        let texts = ["Dame h7", "Dame", "h7 Dame", "Dame h7", "h7"];
        let prepared =
            futures_util::future::join_all(texts.map(|text| store.prepare(&client, "de", text)))
                .await;
        for (text, clips) in texts.iter().zip(prepared) {
            assert!(clips.is_ok(), "{text}: {clips:?}");
        }
        assert_eq!(requests.load(Ordering::SeqCst), 2, "manifest and recording");
    }

    #[tokio::test]
    async fn a_failing_part_is_reported_once_the_others_are_kept() {
        let bytes = b"queen".to_vec();
        let (queen, missing) = (file_for(&bytes), file_for(b"missing"));
        let (root, _) = website(
            serde_json::json!({"announcements": {}, "parts": {"Dame": queen, "h7": missing}}),
            HashMap::from([(queen.clone(), bytes)]),
        )
        .await;
        let (home, store) = store(root);
        assert!(store.prepare(&client(), "de", "Dame h7").await.is_err());
        assert!(home.path().join("voice-clips").join(&queen).exists());
    }

    #[tokio::test]
    async fn a_failed_download_is_tried_again() {
        let bytes = b"recording".to_vec();
        let file = file_for(&bytes);
        let (root, requests) = website(
            serde_json::json!({"announcements": {"Dame h7": file}, "parts": {}}),
            HashMap::new(),
        )
        .await;
        let (_home, store) = store(root);
        for _ in 0..2 {
            assert!(store.prepare(&client(), "de", "Dame h7").await.is_err());
        }
        assert_eq!(
            requests.load(Ordering::SeqCst),
            3,
            "manifest, and the recording twice"
        );
    }

    #[tokio::test]
    async fn a_damaged_recording_is_refused_and_not_kept() {
        let file = file_for(b"recording");
        let (root, _) = website(
            serde_json::json!({"announcements": {"Dame h7": file}, "parts": {}}),
            HashMap::from([(file.clone(), b"something else".to_vec())]),
        )
        .await;
        let (home, store) = store(root);
        assert!(store.prepare(&client(), "de", "Dame h7").await.is_err());
        assert!(!home.path().join("voice-clips").join(&file).exists());
    }

    #[tokio::test]
    async fn a_manifest_naming_anything_but_a_recording_is_refused() {
        let uppercase = format!("{}.mp3", "A".repeat(64));
        for file in ["../../config.mp3", "a.mp3", "", &uppercase] {
            for section in ["announcements", "parts"] {
                let mut manifest = serde_json::json!({"announcements": {}, "parts": {}});
                manifest[section]["Dame h7"] = file.into();
                let (root, _) = website(manifest, HashMap::new()).await;
                let (_home, store) = store(root);
                let error = store.prepare(&client(), "de", "Dame h7").await.unwrap_err();
                assert_eq!(
                    error.to_string(),
                    "Invalid input: invalid voice manifest",
                    "{section} {file}"
                );
            }
        }
    }

    #[tokio::test]
    async fn an_unreadable_manifest_is_refused_without_repeating_it() {
        let (root, _) = website(
            serde_json::json!({"announcements": "secret"}),
            HashMap::new(),
        )
        .await;
        let (_home, store) = store(root);
        let error = store.prepare(&client(), "de", "Dame h7").await.unwrap_err();
        assert_eq!(error.to_string(), "Invalid input: invalid voice manifest");
    }

    #[tokio::test]
    async fn a_missing_recording_keeps_the_website_s_answer() {
        let file = file_for(b"recording");
        let (root, _) = website(
            serde_json::json!({"announcements": {"Dame h7": file}, "parts": {}}),
            HashMap::new(),
        )
        .await;
        let (_home, store) = store(root);
        let error = store.prepare(&client(), "de", "Dame h7").await.unwrap_err();
        assert!(matches!(
            error,
            Error::RemoteHttpRejection(RemoteHttpRejection {
                status: 404,
                authorization_sent: false
            })
        ));
    }

    #[tokio::test]
    async fn unknown_languages_and_texts_ask_the_website_for_nothing() {
        let (root, requests) = website(serde_json::json!({}), HashMap::new()).await;
        let (_home, store) = store(root);
        let long = "a".repeat(MAX_ANNOUNCEMENT_BYTES + 1);
        for (locale, text) in [("../de", "Dame h7"), ("ko", "Dame h7"), ("de", &long)] {
            assert!(store.prepare(&client(), locale, text).await.is_err());
        }
        assert_eq!(requests.load(Ordering::SeqCst), 0);
    }
}
