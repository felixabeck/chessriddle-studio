use crate::infra::path_authority::Place;
#[cfg(test)]
use std::ffi::OsStr;
use std::{
    collections::HashSet,
    future::Future,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, AtomicU64, Ordering},
    time::Duration,
};

use log::info;
use reqwest::header::HeaderMap;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use specta::Type;

use futures_util::StreamExt;
use tokio_util::sync::CancellationToken;

use crate::error::{Error, ErrorPayload};
use crate::progress::{
    begin_progress, publish_download_failure, update_progress_with_state, ProgressGeneration,
    ProgressLease, ProgressState,
};
use crate::AppState;

mod archive;
use archive::*;
mod install;
pub(crate) use install::*;

pub(crate) const MAX_ACTIVE_DOWNLOADS: usize = 32;
/// The least time a download gets, and all a response without a size gets.
const DOWNLOAD_DEADLINE: Duration = Duration::from_secs(60 * 60);
/// The slowest average transfer a sized download may have: 32 KiB/s, about 0.26 Mbit/s. It gets the
/// time its size needs at this rate on top of [`DOWNLOAD_DEADLINE`], so that a slow transfer still
/// leaves time to unpack. A connection without any data ends long before, at the transport's read
/// timeout.
const MIN_DOWNLOAD_BYTES_PER_SECOND: u64 = 32 * 1024;
const DOWNLOAD_REQUEST_TIMEOUT: Duration = Duration::from_secs(60);
const PROGRESS_REPORT_STEP_PERCENT: f64 = 0.1;
const MAX_DOWNLOAD_REDIRECTS: usize = 10;
/// Standard minisign public-key file of the fork release key: an `untrusted comment:` line, then
/// the `RW…` key line. Only the key line is handed to the verifier.
const RELEASE_MINISIGN_PUBLIC_KEY_FILE: &str = include_str!("../keys/release.minisign.pub");

/// The overall deadline of one download, owned by the operation that awaits it. It starts at a
/// fixed limit and grows once the payload's size is known: a transfer that keeps at least
/// [`MIN_DOWNLOAD_BYTES_PER_SECOND`] is not cut off, while a trickling server still is.
struct DownloadDeadline {
    started: tokio::time::Instant,
    base: Duration,
    transfer_millis: AtomicU64,
}

impl DownloadDeadline {
    fn for_download() -> Self {
        Self::after(DOWNLOAD_DEADLINE)
    }

    fn after(base: Duration) -> Self {
        Self {
            started: tokio::time::Instant::now(),
            base,
            transfer_millis: AtomicU64::new(0),
        }
    }

    fn extend_for_transfer(&self, bytes: u64) {
        let millis = bytes
            .saturating_mul(1000)
            .div_ceil(MIN_DOWNLOAD_BYTES_PER_SECOND);
        self.transfer_millis.store(millis, Ordering::Relaxed);
    }

    /// Resolves once the limit in force has passed, including one extended while waiting.
    async fn expired(&self) {
        loop {
            let limit =
                self.base + Duration::from_millis(self.transfer_millis.load(Ordering::Relaxed));
            if self.started.elapsed() >= limit {
                return;
            }
            tokio::time::sleep_until(self.started + limit).await;
        }
    }
}

/// Signals a producer, a plain transfer or one that also stages an install, at its deadline but
/// keeps awaiting its real exit. A caller that holds a native lease therefore continues to account
/// for a blocking extractor and its private cleanup.
/// This helper is used only before publication; committed durability tails have no deadline race.
async fn await_staging_deadline<T>(
    deadline: &DownloadDeadline,
    cancellation: &CancellationToken,
    timeout_message: &'static str,
    producer: impl Future<Output = Result<T, Error>>,
) -> Result<T, Error> {
    await_staging_deadline_with_admission(
        deadline,
        cancellation,
        timeout_message,
        producer,
        std::future::pending(),
    )
    .await
}

async fn await_staging_deadline_with_admission<T>(
    deadline: &DownloadDeadline,
    cancellation: &CancellationToken,
    timeout_message: &'static str,
    producer: impl Future<Output = Result<T, Error>>,
    admission: impl Future<Output = ()>,
) -> Result<T, Error> {
    tokio::pin!(producer);
    // Own the pinned admission future so its publication sender can be explicitly released
    // before awaiting a producer that may be blocked on that sender.
    let mut admission = Box::pin(admission);
    let timed_out = {
        tokio::select! {
            biased;
            result = &mut producer => return result,
            _ = &mut admission => false,
            _ = deadline.expired() => true,
        }
    };
    drop(admission);
    if !timed_out {
        // No deadline competes with the admitted publication/durability tail.
        return producer.await;
    }
    cancellation.cancel();
    let _ = producer.await;
    Err(Error::NetworkTimeout(timeout_message.into()))
}

fn download_target_durability(
    outcome: crate::infra::fs::AtomicFileOutcome,
) -> Option<crate::infra::path_authority::CommitDurability> {
    let stage = crate::infra::fs::map_atomic_file_outcome(
        outcome,
        crate::error::DurabilityStage::DownloadTargetReplacement,
        |error| log::warn!("download target replacement parent sync failed: {error}"),
    )?;
    Some(crate::infra::path_authority::CommitDurability::DurabilityUncertain(stage))
}

/// A release-key signed artifact digest. The signature binds URL and hash.
#[derive(Clone, Debug, Deserialize, Type)]
pub struct ArtifactIntegrity {
    pub sha256: String,
    pub signature: String,
}

type ArtifactIntegrityValidator =
    Box<dyn Fn(OpClass, &str, &ArtifactIntegrity) -> Result<(), Error> + Send + Sync + 'static>;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OpClass {
    Lichess,
    Engine,
    Db,
    PuzzleDb,
    /// An endgame table-set file into the app-owned `endgame-tables` root.
    EndgameTables,
    /// A speech helper, recognizer or voice archive into the app-owned `speech` root.
    Speech,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PayloadFormat {
    PlainFile,
    Archive,
}

impl OpClass {
    /// Speech files and endgame tables go into application data. Every other download goes into
    /// a folder the user chose or can see.
    fn new_entry_access(self) -> crate::infra::fs::NewEntryAccess<'static> {
        use crate::infra::fs::NewEntryAccess;
        match self {
            Self::Speech | Self::EndgameTables => NewEntryAccess::Private,
            Self::Lichess | Self::Engine | Self::Db | Self::PuzzleDb => {
                NewEntryAccess::FolderDefault
            }
        }
    }

    fn from_operations(
        operations: &[crate::infra::path_authority::PathOperation],
    ) -> Result<Self, Error> {
        use crate::infra::path_authority::PathOperation;

        let speech = operations
            .iter()
            .any(|operation| matches!(operation, PathOperation::SpeechInstall));
        // An archive download marks the engine class unless the speech marker claims it.
        let engine = operations.iter().any(|operation| {
            matches!(
                operation,
                PathOperation::EngineInstall
                    | PathOperation::EngineExecute
                    | PathOperation::EngineConfigure
            ) || (!speech && *operation == PathOperation::DownloadArchive)
        });
        let database = operations.iter().any(|operation| {
            matches!(
                operation,
                PathOperation::DatabaseRead
                    | PathOperation::DatabaseMutate
                    | PathOperation::DatabaseCreate
                    | PathOperation::DatabaseExport
            )
        });
        let puzzle = operations.iter().any(|operation| {
            matches!(
                operation,
                PathOperation::PuzzleRead | PathOperation::PuzzleDelete
            )
        });
        let tables = operations
            .iter()
            .any(|operation| matches!(operation, PathOperation::EndgameTableInstall));
        let marker_classes = usize::from(engine)
            + usize::from(database)
            + usize::from(puzzle)
            + usize::from(tables)
            + usize::from(speech);
        if marker_classes > 1 {
            return Err(Error::InvalidInput(
                "download destination mixes operation classes".into(),
            ));
        }
        let only_engine = operations.iter().all(|operation| {
            matches!(
                operation,
                PathOperation::DownloadFile
                    | PathOperation::DownloadArchive
                    | PathOperation::EngineInstall
                    | PathOperation::EngineExecute
                    | PathOperation::EngineConfigure
            )
        });
        let only_database = operations.iter().all(|operation| {
            matches!(
                operation,
                PathOperation::DownloadFile
                    | PathOperation::DatabaseRead
                    | PathOperation::DatabaseMutate
                    | PathOperation::DatabaseCreate
                    | PathOperation::DatabaseExport
            )
        });
        let only_puzzle = operations.iter().all(|operation| {
            matches!(
                operation,
                PathOperation::DownloadFile
                    | PathOperation::PuzzleRead
                    | PathOperation::PuzzleDelete
            )
        });
        let only_tables = operations.iter().all(|operation| {
            matches!(
                operation,
                PathOperation::DownloadFile | PathOperation::EndgameTableInstall
            )
        });
        let only_speech = operations.iter().all(|operation| {
            matches!(
                operation,
                PathOperation::DownloadArchive
                    | PathOperation::SpeechInstall
                    | PathOperation::SpeechExecute
            )
        });
        if speech && only_speech && operations.contains(&PathOperation::DownloadArchive) {
            Ok(Self::Speech)
        } else if tables && only_tables && operations.contains(&PathOperation::DownloadFile) {
            Ok(Self::EndgameTables)
        } else if engine && only_engine {
            Ok(Self::Engine)
        } else if database && only_database {
            Ok(Self::Db)
        } else if puzzle && only_puzzle {
            Ok(Self::PuzzleDb)
        } else if operations == [PathOperation::DownloadFile] {
            Ok(Self::Lichess)
        } else {
            Err(Error::InvalidInput(
                "download destination has no recognized operation class".into(),
            ))
        }
    }

    fn max_size(&self) -> u64 {
        match self {
            Self::Lichess => 100 * 1024 * 1024,
            Self::Engine => 500 * 1024 * 1024,
            Self::Db => 10 * 1024 * 1024 * 1024,
            Self::PuzzleDb => 5 * 1024 * 1024 * 1024,
            Self::EndgameTables => crate::endgame::table_set::MAX_SET_BYTES,
            // The largest archive, the recognizer, is about 330 MB.
            Self::Speech => 768 * 1024 * 1024,
        }
    }

    fn payload_format(&self) -> PayloadFormat {
        match self {
            Self::Engine | Self::Speech => PayloadFormat::Archive,
            // A Lichess export, the database/puzzle data sets and a table set are single files.
            Self::Lichess | Self::Db | Self::PuzzleDb | Self::EndgameTables => {
                PayloadFormat::PlainFile
            }
        }
    }

    fn limits(&self) -> ArchiveLimits {
        ArchiveLimits {
            compressed: self.max_size(),
            expanded: match self {
                Self::Lichess => 100 * 1024 * 1024,
                Self::Engine => 2 * 1024 * 1024 * 1024,
                Self::Db => 10 * 1024 * 1024 * 1024,
                Self::PuzzleDb => 5 * 1024 * 1024 * 1024,
                Self::EndgameTables => crate::endgame::table_set::MAX_SET_BYTES,
                Self::Speech => 1536 * 1024 * 1024,
            },
            per_entry: match self {
                Self::Engine => 512 * 1024 * 1024,
                Self::Speech => 768 * 1024 * 1024,
                _ => self.max_size(),
            },
            entries: 100_000,
            ratio: 250,
        }
    }
}

#[derive(Clone, Copy, Debug)]
struct ArchiveLimits {
    compressed: u64,
    expanded: u64,
    per_entry: u64,
    entries: usize,
    ratio: u64,
}

fn redact_url(url: &reqwest::Url) -> String {
    let mut redacted = url.clone();
    let _ = redacted.set_username("");
    let _ = redacted.set_password(None);
    redacted.set_query(None);
    redacted.set_fragment(None);
    redacted.to_string()
}

fn validate_download_url(url: &reqwest::Url) -> Result<(), Error> {
    if url.scheme() != "https" {
        return Err(Error::InvalidInput("Only HTTPS allowed".into()));
    }
    if !url.username().is_empty() || url.password().is_some() || url.fragment().is_some() {
        return Err(Error::InvalidInput("Unsafe URL component".into()));
    }
    match url.host() {
        Some(url::Host::Domain(_)) => {}
        Some(url::Host::Ipv4(ip)) => {
            if !crate::infra::net::is_public_ip(std::net::IpAddr::V4(ip)) {
                return Err(Error::InvalidInput("Non-public download address".into()));
            }
        }
        Some(url::Host::Ipv6(ip)) => {
            if !crate::infra::net::is_public_ip(std::net::IpAddr::V6(ip)) {
                return Err(Error::InvalidInput("Non-public download address".into()));
            }
        }
        None => return Err(Error::InvalidInput("URL must have a host".into())),
    }
    Ok(())
}

fn validate_artifact_integrity(
    op: OpClass,
    url: &str,
    integrity: Option<&ArtifactIntegrity>,
) -> Result<(), Error> {
    validate_artifact_integrity_with(op, url, integrity, verify_release_signature)
}

/// `verify` is the production key in every non-test caller; tests inject a fixture key.
fn validate_artifact_integrity_with(
    op: OpClass,
    url: &str,
    integrity: Option<&ArtifactIntegrity>,
    verify: impl Fn(&[u8], &str) -> Result<(), Error>,
) -> Result<(), Error> {
    let required = matches!(
        op,
        OpClass::Engine
            | OpClass::Db
            | OpClass::PuzzleDb
            | OpClass::EndgameTables
            | OpClass::Speech
    );
    let Some(integrity) = integrity else {
        return if required {
            Err(Error::InvalidInput(
                "signed artifact integrity metadata required".into(),
            ))
        } else {
            Ok(())
        };
    };
    if integrity.sha256.len() != 64
        || !integrity
            .sha256
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit())
    {
        return Err(Error::InvalidInput("invalid artifact SHA-256".into()));
    }
    let payload = format!("{url}\n{}", integrity.sha256.to_ascii_lowercase());
    verify(payload.as_bytes(), &integrity.signature)
}

/// Returns the `RW…` key line of the committed release public-key file.
fn release_public_key_line(file: &str) -> Result<&str, Error> {
    file.lines()
        .map(str::trim)
        .find(|line| line.starts_with("RW"))
        .ok_or_else(|| Error::InvalidInput("artifact verification key is invalid".into()))
}

/// Verifies a minisign signature over `payload` with the fork release key.
fn verify_release_signature(payload: &[u8], signature_text: &str) -> Result<(), Error> {
    let key_line = release_public_key_line(RELEASE_MINISIGN_PUBLIC_KEY_FILE)?;
    verify_minisign_signature(key_line, payload, signature_text)
}

/// Shared minisign check for per-entry artifact payloads and signed catalog documents.
pub(crate) fn verify_minisign_signature(
    key_line: &str,
    payload: &[u8],
    signature_text: &str,
) -> Result<(), Error> {
    let key = minisign_verify::PublicKey::from_base64(key_line)
        .map_err(|_| Error::InvalidInput("artifact verification key is invalid".into()))?;
    let signature = minisign_verify::Signature::decode(signature_text)
        .map_err(|_| Error::InvalidInput("invalid artifact manifest signature".into()))?;
    key.verify(payload, &signature, true)
        .map_err(|_| Error::InvalidInput("artifact manifest signature verification failed".into()))
}

/// Verifies a detached minisign signature over the exact UTF-8 bytes of a bundled catalog
/// document. It authenticates the bytes only; callers parse the document afterwards.
#[tauri::command]
#[specta::specta]
pub async fn verify_signed_bytes(payload: String, signature: String) -> Result<(), Error> {
    verify_release_signature(payload.as_bytes(), &signature)
}

fn is_bearer_origin(url: &reqwest::Url) -> bool {
    url.scheme() == "https"
        && url.port_or_known_default() == Some(443)
        && matches!(
            url.host_str(),
            Some("lichess.org") | Some("database.lichess.org")
        )
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
async fn download_file_core<F>(
    op: OpClass,
    url: &str,
    path: &Path,
    staging: Option<PathBuf>,
    transport: &dyn crate::infra::net::DownloadTransport,
    token: Option<&str>,
    total_size: Option<u32>,
    progress_updater: F,
) -> Result<(), Error>
where
    F: FnMut(f32) -> Result<(), Error>,
{
    download_file_core_control(
        op,
        url,
        path,
        staging,
        transport,
        token,
        total_size,
        CancellationToken::new(),
        progress_updater,
    )
    .await
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
async fn download_file_core_control<F>(
    op: OpClass,
    url: &str,
    path: &Path,
    staging: Option<PathBuf>,
    transport: &dyn crate::infra::net::DownloadTransport,
    token: Option<&str>,
    total_size: Option<u32>,
    cancellation: CancellationToken,
    progress_updater: F,
) -> Result<(), Error>
where
    F: FnMut(f32) -> Result<(), Error>,
{
    download_file_core_control_with_integrity(
        op,
        url,
        path,
        staging,
        transport,
        token,
        total_size,
        cancellation,
        None,
        progress_updater,
    )
    .await
}

/// Splits the staging a zip or tar download installs under into the extractor's parent and
/// leaf, refusing when `path` is not the directory that staging names.
#[cfg(test)]
fn archive_install_names<'a>(
    path: &Path,
    staging: &'a Option<PathBuf>,
) -> Result<(&'a Path, &'a OsStr), Error> {
    let mismatch = || Error::InvalidInput("archive target does not match its staging".into());
    match staging {
        None => Err(Error::InvalidInput(
            "archive extract needs process-owned staging".into(),
        )),
        Some(root) => {
            if path != root.as_path() {
                return Err(mismatch());
            }
            match (root.parent(), root.file_name()) {
                (Some(parent), Some(leaf)) => Ok((parent, leaf)),
                _ => Err(mismatch()),
            }
        }
    }
}

fn validate_download_request(
    op: OpClass,
    url: &str,
    token: Option<&str>,
    cancellation: &CancellationToken,
) -> Result<reqwest::Url, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let parsed_url =
        reqwest::Url::parse(url).map_err(|_| Error::InvalidInput("Invalid URL".into()))?;
    validate_download_url(&parsed_url)?;

    if token.is_some() {
        match op {
            OpClass::Lichess => {
                if !is_bearer_origin(&parsed_url) {
                    return Err(Error::InvalidInput("Unauthorized origin".into()));
                }
            }
            _ => return Err(Error::InvalidInput("Token only allowed for Lichess".into())),
        }
    }
    Ok(parsed_url)
}

/// Applies the shared download request policy before returning an accepted response body.
pub(crate) async fn request_download_response(
    mut req_url: reqwest::Url,
    mut headers: HeaderMap,
    transport: &dyn crate::infra::net::DownloadTransport,
    token: Option<&str>,
    cancellation: &CancellationToken,
) -> Result<crate::infra::net::DownloadResponse, Error> {
    validate_download_url(&req_url)?;
    headers.remove(reqwest::header::AUTHORIZATION);
    let mut redirects = 0;

    loop {
        let mut headers = headers.clone();
        if let Some(token) = token {
            if is_bearer_origin(&req_url) {
                if let Ok(auth_value) = format!("Bearer {token}").parse() {
                    headers.insert("Authorization", auth_value);
                }
            }
        }

        let authorization_sent = headers.contains_key(reqwest::header::AUTHORIZATION);
        let res = tokio::select! {
            _ = cancellation.cancelled() => return Err(Error::Cancellation),
            response = tokio::time::timeout(DOWNLOAD_REQUEST_TIMEOUT, transport.request(req_url.as_str(), headers)) => response
                .map_err(|_| Error::NetworkTimeout("download request timed out".into()))??,
        };

        if res.status >= 300 && res.status < 400 {
            if redirects >= MAX_DOWNLOAD_REDIRECTS {
                return Err(Error::InvalidInput("Too many redirects".into()));
            }
            redirects += 1;
            let loc = res
                .headers
                .get(reqwest::header::LOCATION)
                .ok_or_else(|| Error::InvalidInput("Redirect missing location".into()))?
                .to_str()
                .map_err(|_| Error::InvalidInput("Invalid location header".into()))?;
            let next_url = req_url
                .join(loc)
                .map_err(|_| Error::InvalidInput("Invalid redirect URL".into()))?;

            validate_download_url(&next_url)?;

            req_url = next_url;
            continue;
        }

        if !(200..300).contains(&res.status) {
            return Err(Error::RemoteHttpRejection(
                crate::error::RemoteHttpRejection {
                    status: res.status,
                    authorization_sent,
                },
            ));
        }

        return Ok(res);
    }
}

/// Writes the validated network body into the caller's open payload file and flushes it.
#[allow(clippy::too_many_arguments)]
async fn download_payload_network<F>(
    op: OpClass,
    parsed_url: reqwest::Url,
    file: &mut std::fs::File,
    transport: &dyn crate::infra::net::DownloadTransport,
    token: Option<&str>,
    total_size: Option<u32>,
    cancellation: CancellationToken,
    deadline: &DownloadDeadline,
    expected_sha256: Option<&str>,
    mut progress_updater: F,
    mut game_count: Option<crate::progress::GameCountSink<'_>>,
) -> Result<u32, Error>
where
    F: FnMut(f32) -> Result<(), Error>,
{
    info!("Downloading file from {}", redact_url(&parsed_url));
    let mut res = request_download_response(
        parsed_url,
        HeaderMap::new(),
        transport,
        token,
        &cancellation,
    )
    .await?;

    let declared_size = res.content_length;
    let limits = op.limits();
    if let Some(ds) = declared_size {
        if ds > limits.compressed {
            return Err(Error::ResourceLimit("File too large".into()));
        }
    }

    if let Some(ts) = total_size {
        if let Some(ds) = declared_size {
            if ts as u64 != ds {
                return Err(Error::InvalidInput(
                    "Declared size and Content-Length mismatch".into(),
                ));
            }
        }
    }

    let expected_size = total_size.map(|s| s as u64).or(declared_size);
    if let Some(expected) = expected_size {
        deadline.extend_for_transfer(expected.min(limits.compressed));
    }

    let mut downloaded: u64 = 0;
    let mut digest = expected_sha256.map(|_| Sha256::new());
    let mut last_reported_progress = 0.0_f64;
    let mut counter = game_count.as_ref().map(|gc| {
        (
            crate::pgn::StreamingPgnGameCounter::new(),
            crate::progress::CountProgressThrottle::new(gc.initial_count),
            gc.initial_count.unwrap_or(0),
            0u32,
        )
    });

    loop {
        let item = tokio::select! {
            _ = cancellation.cancelled() => return Err(Error::Cancellation),
            item = res.stream.next() => item,
        };
        let Some(item) = item else { break };
        let chunk = item?;
        if let Some(digest) = digest.as_mut() {
            digest.update(&chunk);
        }
        downloaded += chunk.len() as u64;
        if downloaded > limits.compressed {
            return Err(Error::ResourceLimit("File too large".into()));
        }
        if let Some(expected) = expected_size {
            if downloaded > expected {
                return Err(Error::InvalidInput(
                    "Actual downloaded size exceeds expected size".into(),
                ));
            }
        }
        file.write_all(&chunk)?;
        if let (Some((pgn_counter, throttle, base, prev_local)), Some(gc)) =
            (counter.as_mut(), game_count.as_mut())
        {
            let local = pgn_counter.push_bytes(&chunk);
            if local > *prev_local {
                *prev_local = local;
                let cumulative = base.saturating_add(local);
                if throttle.record_if_due(cumulative, std::time::Instant::now()) {
                    (gc.on_count)(cumulative)?;
                }
            }
        }
        // ProgressStore emits an IPC event on every changed f32; floor to 0.1% so a large body cannot flood.
        if let Some(expected) = expected_size.filter(|size| *size > 0) {
            let progress = ((downloaded as f64 / expected as f64) * 100.0).min(100.0);
            let scale = 1.0 / PROGRESS_REPORT_STEP_PERCENT;
            let floored = (progress * scale).floor() / scale;
            if floored > last_reported_progress {
                progress_updater(floored as f32)?;
                last_reported_progress = floored;
            }
        }
    }

    if let Some(expected) = expected_size {
        if downloaded != expected {
            return Err(Error::InvalidInput(
                "Actual downloaded size mismatch".into(),
            ));
        }
    }
    if let Some(expected_sha256) = expected_sha256 {
        let actual = format!(
            "{:x}",
            digest
                .expect("hash exists when hash is required")
                .finalize()
        );
        if !actual.eq_ignore_ascii_case(expected_sha256) {
            return Err(Error::InvalidInput("artifact SHA-256 mismatch".into()));
        }
    }
    file.flush()?;

    let counted_games =
        if let (Some((mut pgn_counter, mut throttle, base, _)), Some(gc)) = (counter, game_count) {
            let final_local = pgn_counter.finish();
            let final_cumulative = base.saturating_add(final_local);
            if throttle.record_final(final_cumulative) {
                (gc.on_count)(final_cumulative)?;
            }
            final_local
        } else {
            0
        };

    info!("Downloaded file to temporary location");

    Ok(counted_games)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DownloadPayloadKind {
    Plain,
    Zip,
    Tar,
    Gzip,
}

fn sniff_download_payload(file: &mut std::fs::File) -> Result<DownloadPayloadKind, Error> {
    file.rewind()?;
    let mut magic = [0u8; TAR_BLOCK_SIZE];
    let n = file.read(&mut magic)?;
    file.rewind()?;
    if n >= 4
        && matches!(
            &magic[..4],
            b"PK\x03\x04" | b"PK\x05\x06" | b"PK\x06\x06" | b"PK\x06\x07"
        )
    {
        Ok(DownloadPayloadKind::Zip)
    } else if n >= 2 && magic[0] == 0x1F && magic[1] == 0x8B {
        Ok(DownloadPayloadKind::Gzip)
    } else if is_ustar_header(&magic[..n]) {
        Ok(DownloadPayloadKind::Tar)
    } else {
        Ok(DownloadPayloadKind::Plain)
    }
}

fn accept_plain_download_payload(file: &mut std::fs::File) -> Result<(), Error> {
    if sniff_download_payload(file)? != DownloadPayloadKind::Plain {
        return Err(Error::InvalidInput(
            "Archive payload is not allowed for this operation".into(),
        ));
    }
    Ok(())
}

/// A table-set download is accepted only as a valid table-set file ("Table sets" of the endgame
/// trainer plan): the size cap has already bounded it to `MAX_SET_BYTES`.
fn accept_table_set_payload(file: &mut std::fs::File) -> Result<(), Error> {
    file.rewind()?;
    let mut bytes = Vec::new();
    (&mut *file)
        .take(crate::endgame::table_set::MAX_SET_BYTES + 1)
        .read_to_end(&mut bytes)?;
    file.rewind()?;
    crate::endgame::table_set::parse(&bytes)
        .map(|_| ())
        .map_err(|error| Error::InvalidInput(format!("not an endgame table set: {error}")))
}

/// Zstandard frame magic number (RFC 8878, section 3.1.1).
const ZSTD_FRAME_MAGIC: [u8; 4] = [0x28, 0xB5, 0x2F, 0xFD];
/// The first 16 bytes of every SQLite 3 database file.
const SQLITE_FILE_HEADER: &[u8; 16] = b"SQLite format 3\0";

/// How a catalog game or puzzle database arrived: as the database file itself, or as one zstd
/// stream of it (a hosted release asset must stay under its host's per-file limit).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DatabasePayload {
    Plain,
    Zstd,
}

/// Classifies a downloaded catalog database before anything is installed. Archives stay refused.
/// A zstd stream must decode to a SQLite header; the rest is decompressed only while installing,
/// so the private temporary directory never holds a second, decompressed copy.
fn accept_database_download_payload(file: &mut std::fs::File) -> Result<DatabasePayload, Error> {
    file.rewind()?;
    let mut magic = Vec::with_capacity(ZSTD_FRAME_MAGIC.len());
    (&mut *file)
        .take(ZSTD_FRAME_MAGIC.len() as u64)
        .read_to_end(&mut magic)?;
    file.rewind()?;
    if magic != ZSTD_FRAME_MAGIC {
        accept_plain_download_payload(file)?;
        return Ok(DatabasePayload::Plain);
    }
    let mut header = Vec::with_capacity(SQLITE_FILE_HEADER.len());
    let decoded = zstd::stream::read::Decoder::new(&mut *file).and_then(|decoder| {
        decoder
            .take(SQLITE_FILE_HEADER.len() as u64)
            .read_to_end(&mut header)
    });
    file.rewind()?;
    match decoded {
        Ok(_) if header == SQLITE_FILE_HEADER => Ok(DatabasePayload::Zstd),
        _ => Err(Error::InvalidInput(
            "Compressed database payload is not a database".into(),
        )),
    }
}

/// Decompresses a zstd catalog database into `target`, bounded by the operation's expansion and
/// ratio limits. A truncated or corrupt stream fails the write, so the caller publishes nothing.
fn decompress_database_payload(
    staged: &mut std::fs::File,
    target: &mut impl Write,
    limits: ArchiveLimits,
    cancellation: &CancellationToken,
) -> Result<u64, Error> {
    staged.rewind()?;
    let compressed = staged.metadata()?.len();
    let mut decoder = zstd::stream::read::Decoder::new(&mut *staged)?;
    bounded_stream_copy(
        &mut decoder,
        target,
        compressed,
        limits,
        cancellation,
        StreamLimitMessages {
            ratio: "High compressed database ratio detected",
            expansion: "Compressed database expansion limit exceeded",
        },
    )
}

/// The refusal texts of one single-stream payload kind.
struct StreamLimitMessages {
    ratio: &'static str,
    expansion: &'static str,
}

/// Copies one decompressed stream into `output`, bounded by the operation's expansion limit and
/// by `limits.ratio` times the compressed size: the decompression-bomb guard every single-stream
/// payload (tar-in-gzip, a zstd catalog database) shares.
fn bounded_stream_copy(
    decoder: &mut impl Read,
    output: &mut impl Write,
    compressed: u64,
    limits: ArchiveLimits,
    cancellation: &CancellationToken,
    messages: StreamLimitMessages,
) -> Result<u64, Error> {
    let ratio_limit = compressed.saturating_mul(limits.ratio);
    let stream_limit = limits.expanded.min(ratio_limit);
    let mut total = 0;
    bounded_copy(
        decoder,
        output,
        u64::MAX,
        &mut total,
        stream_limit,
        cancellation,
    )
    .map_err(|error| match error {
        Error::ResourceLimit(_) if ratio_limit < limits.expanded => {
            Error::ResourceLimit(messages.ratio.into())
        }
        Error::ResourceLimit(_) => Error::ResourceLimit(messages.expansion.into()),
        other => other,
    })
}

/// Keeps games whose Lichess id is in the coverage probe's listed set, and games whose
/// provider id cannot be read (logged once with the count). Drops games whose id is
/// readable and outside the listed set, so a last-move `until` cannot import a
/// later-created game that the next createdAt `since` chunk will export again.
fn keep_listed_lichess_export_games(
    mut file: std::fs::File,
    listed_ids: &HashSet<String>,
    cancellation: &CancellationToken,
) -> Result<(std::fs::File, u32), Error> {
    file.rewind()?;
    let ranges = crate::pgn::scan_game_ranges(file.try_clone()?, cancellation)?;
    let account = crate::db::linked_collections::AccountIdentity::for_lichess_provider_game_id();
    let mut kept = tempfile::tempfile().map_err(|error| Error::Io(Box::new(error)))?;
    let mut unreadables = 0usize;
    let mut kept_games = 0u32;
    for range in ranges {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let bytes = crate::pgn::read_range_bytes(&mut file, range, cancellation)?;
        match crate::db::linked_collections::readable_provider_game_id(&bytes, &account)? {
            Some(id) if !listed_ids.contains(&id) => {}
            Some(_) => {
                kept.write_all(&bytes)?;
                kept_games = kept_games.saturating_add(1);
            }
            None => {
                unreadables += 1;
                kept.write_all(&bytes)?;
                kept_games = kept_games.saturating_add(1);
            }
        }
    }
    if unreadables > 0 {
        log::warn!(
            "{unreadables} Lichess export game(s) had no readable provider id and were kept"
        );
    }
    kept.flush()?;
    kept.rewind()?;
    Ok((kept, kept_games))
}

/// Installs only zip, tar or tar-in-gzip into process-owned `staging`, which must match `path`.
/// Its existing parent is pinned once for every archive install; missing parents are refused.
#[allow(clippy::too_many_arguments)]
#[cfg(test)]
async fn download_file_core_control_with_integrity<F>(
    op: OpClass,
    url: &str,
    path: &Path,
    staging: Option<PathBuf>,
    transport: &dyn crate::infra::net::DownloadTransport,
    token: Option<&str>,
    total_size: Option<u32>,
    cancellation: CancellationToken,
    expected_sha256: Option<&str>,
    progress_updater: F,
) -> Result<(), Error>
where
    F: FnMut(f32) -> Result<(), Error>,
{
    validate_download_request(op, url, token, &cancellation)?;
    let target = path.to_path_buf();
    let setup_path = target.clone();
    let pin = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || crate::infra::fs::open_parent_no_follow(&setup_path))
        .await?;
    let creation_parent = pin.try_clone()?;
    prepare_archive_download(
        ArchiveDownloadRequest {
            op,
            url,
            transport,
            token,
            total_size,
            deadline: &DownloadDeadline::for_download(),
            expected_sha256,
        },
        path,
        move |prefix| {
            crate::infra::fs::OwnedStagingDir::create_in(
                &creation_parent,
                prefix,
                crate::infra::fs::NewEntryAccess::Private,
            )
        },
        cancellation,
        progress_updater,
        move |source, _pin, cancellation| {
            let (parent, leaf) = archive_install_names(&target, &staging)?;
            let current = crate::infra::fs::open_parent_no_follow(&target)?;
            validate_prepared_tree(&source, &current, parent, cancellation)?;
            install_extracted_tree(source, &pin, parent, leaf, cancellation)
        },
    )
    .await
}

struct ArchiveDownloadRequest<'a> {
    op: OpClass,
    url: &'a str,
    transport: &'a dyn crate::infra::net::DownloadTransport,
    token: Option<&'a str>,
    total_size: Option<u32>,
    deadline: &'a DownloadDeadline,
    expected_sha256: Option<&'a str>,
}

/// Preparation and its consumer share one blocking worker. An owned tree never crosses an
/// async return or cleanup boundary, including when the producer is cancelled or times out.
async fn prepare_archive_download<F, C, S>(
    request: ArchiveDownloadRequest<'_>,
    path: &Path,
    create_staging: S,
    cancellation: CancellationToken,
    progress_updater: F,
    consume: C,
) -> Result<(), Error>
where
    F: FnMut(f32) -> Result<(), Error>,
    S: FnOnce(&str) -> Result<crate::infra::fs::OwnedStagingDir, Error> + Send + 'static,
    C: FnOnce(
            crate::infra::fs::OwnedStagingDir,
            &std::fs::File,
            &CancellationToken,
        ) -> Result<(), Error>
        + Send
        + 'static,
{
    let ArchiveDownloadRequest {
        op,
        url,
        transport,
        token,
        total_size,
        deadline,
        expected_sha256,
    } = request;
    let parsed_url = validate_download_request(op, url, token, &cancellation)?;
    let limits = op.limits();
    let path = path.to_path_buf();
    #[cfg(test)]
    let setup_path = path.clone();
    let mut file = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |_| {
            #[cfg(test)]
            run_path_hook(&ARCHIVE_PAYLOAD_HOOKS, &setup_path);
            #[cfg(test)]
            run_archive_payload_create_fault(&setup_path)?;
            let file = tempfile::tempfile()?;
            #[cfg(test)]
            run_archive_payload_created_hook(&setup_path, &file);
            Ok(file)
        })
        .await?;
    let result = download_payload_network(
        op,
        parsed_url,
        &mut file,
        transport,
        token,
        total_size,
        cancellation.clone(),
        deadline,
        expected_sha256,
        progress_updater,
        None,
    )
    .await;
    #[cfg(test)]
    run_path_hook(&ARCHIVE_PAYLOAD_NETWORK_DONE_HOOKS, &path);
    // Accepted workflows own the file across the network await. Once it exists, admission
    // must drain even after cancellation so every network result closes it on this worker.
    crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || {
            #[cfg(test)]
            let terminal_path = path.clone();
            let outcome = (move || {
                result?;
                if cancellation.is_cancelled() {
                    return Err(Error::Cancellation);
                }
                #[cfg(test)]
                run_path_hook(&CORE_AFTER_PIN_HOOKS, &path);
                let kind = sniff_download_payload(&mut file)?;
                let is_zip = kind == DownloadPayloadKind::Zip;
                let is_tar = kind == DownloadPayloadKind::Tar;
                let is_gz = kind == DownloadPayloadKind::Gzip;

                if is_zip || is_tar || is_gz {
                    if op.payload_format() != PayloadFormat::Archive {
                        return Err(Error::InvalidInput(
                            "Archive payload is not allowed for this operation".into(),
                        ));
                    }
                    let dest_parent = path.parent().unwrap_or_else(|| Path::new("."));
                    let staging = create_staging(if is_zip { ".zip" } else { ".tar" })?;
                    let pin = staging.binding().0.try_clone()?;
                    let source = if is_zip {
                        prepare_zip_cancellable(file, staging, limits, &cancellation)?
                    } else if is_tar {
                        prepare_tar_cancellable(file, staging, limits, &cancellation)?
                    } else {
                        if !gzip_is_tar(&mut file)? {
                            return Err(archive_payload_required());
                        }
                        prepare_gz_cancellable(file, dest_parent, staging, limits, &cancellation)?
                    };
                    validate_prepared_tree(&source, &pin, dest_parent, &cancellation)?;
                    consume(source, &pin, &cancellation)
                } else {
                    Err(archive_payload_required())
                }
            })();
            #[cfg(test)]
            run_path_hook(&ARCHIVE_PAYLOAD_CLEANUP_HOOKS, &terminal_path);
            outcome
        })
        .await
}

#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn download_file(
    id: String,
    url: String,
    destination: crate::infra::path_authority::PathRef,
    filename: String,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
    total_size: Option<u32>,
    job_id: String,
    integrity: ArtifactIntegrity,
) -> Result<(), ErrorPayload> {
    download_file_runtime(
        id,
        url,
        destination,
        filename,
        &app,
        window.label(),
        state.inner(),
        total_size,
        job_id,
        integrity,
        production_integrity_validator(),
    )
    .await
}

/// The release key checks every signed artifact outside tests.
fn production_integrity_validator() -> ArtifactIntegrityValidator {
    Box::new(|op, url, integrity| validate_artifact_integrity(op, url, Some(integrity)))
}

fn download_destination_migration_kind(
    state: &AppState,
    destination: &crate::infra::path_authority::PathRef,
) -> Option<crate::infra::path_authority::FolderSwitchKind> {
    state
        .pgn_path_authority
        .with_mut(|authority| authority.download_operations(destination))
        .ok()
        .and_then(|res| res.ok())
        .and_then(|ops| OpClass::from_operations(&ops).ok())
        .and_then(|class| match class {
            OpClass::Db => Some(crate::infra::path_authority::FolderSwitchKind::Database),
            OpClass::PuzzleDb => Some(crate::infra::path_authority::FolderSwitchKind::Puzzle),
            OpClass::Engine => Some(crate::infra::path_authority::FolderSwitchKind::Engine),
            // The table and speech roots are app-owned, never switchable folders.
            OpClass::Lichess | OpClass::EndgameTables | OpClass::Speech => None,
        })
}

#[allow(clippy::too_many_arguments)]
async fn download_file_runtime<R: tauri::Runtime>(
    id: String,
    url: String,
    destination: crate::infra::path_authority::PathRef,
    filename: String,
    app: &tauri::AppHandle<R>,
    owner: &str,
    state: &AppState,
    total_size: Option<u32>,
    job_id: String,
    // The renderer names the URL and the leaf, so the signature is what authorises the bytes
    // whatever class the destination grant carries; only native callers may download unsigned.
    integrity: ArtifactIntegrity,
    validate_integrity: ArtifactIntegrityValidator,
) -> Result<(), ErrorPayload> {
    if let Some(kind) = download_destination_migration_kind(state, &destination) {
        crate::wait_for_reserved_migration(
            state,
            kind,
            Some(&job_id),
            owner,
            crate::infra::operations::ReservationKind::Download,
        )
        .await
        .map_err(|error| error.renderer_payload())?;
    }
    let lease = state
        .operations
        .claim_download(
            &job_id,
            owner,
            "download publication",
            &id,
            &id,
            false,
            MAX_ACTIVE_DOWNLOADS,
        )
        .map_err(|error| error.renderer_payload())?;
    // The native continuation owns publication after its command receiver disappears.
    // This per-call cell carries only the admitted generation back to a surviving receiver.
    let generation = std::sync::Arc::new(std::sync::OnceLock::new());
    download_to_destination_with_failure(
        &id,
        &url,
        destination,
        filename,
        app,
        state,
        None,
        total_size,
        job_id,
        lease,
        false,
        Some(&integrity),
        Some(generation.clone()),
        None,
        validate_integrity,
    )
    .await
    .map(|_| ())
    .map_err(|error| {
        let mut payload = error.renderer_payload();
        payload.progress_generation = generation.get().copied();
        payload
    })
}

fn log_and_sanitize_download_error(error: Error) -> Error {
    match error {
        Error::Io(source) => {
            // The payload loses the native text, so log it first or the cause is lost entirely.
            log::warn!("download I/O failure ({:?}): {source}", source.kind());
            sanitized_download_io_error(&source)
        }
        error => error,
    }
}

fn sanitized_download_io_error(source: &std::io::Error) -> Error {
    Error::Io(Box::new(crate::error::sanitized_io_error(
        source,
        "I/O failure".into(),
    )))
}

type DownloadPublication = (
    Option<crate::infra::path_authority::ArtifactPublication>,
    Option<Vec<crate::lichess::CoverageHold>>,
    u32,
);

/// Lichess game export options for `download_to_destination_inner`. Presence opts the download
/// into streaming PGN game counting and carries the run's initial count alongside the
/// post-download coverage step (probe after a Complete export, or keep only the games a
/// Resumable chunk's bounded probe listed).
pub(crate) enum LichessExportCheck {
    ProbeAfterExport {
        url: reqwest::Url,
        initial_count: Option<u32>,
    },
    KeepListed {
        listed_ids: HashSet<String>,
        initial_count: Option<u32>,
    },
}

impl LichessExportCheck {
    fn initial_count(&self) -> Option<u32> {
        match self {
            Self::ProbeAfterExport { initial_count, .. }
            | Self::KeepListed { initial_count, .. } => *initial_count,
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn download_to_destination<R: tauri::Runtime>(
    id: &str,
    url: &str,
    destination: crate::infra::path_authority::PathRef,
    filename: String,
    app: &tauri::AppHandle<R>,
    state: &AppState,
    bearer_token: Option<&str>,
    total_size: Option<u32>,
    job_id: String,
    lease: crate::infra::operations::OperationLease,
    register_pgn_artifact: bool,
    integrity: Option<&ArtifactIntegrity>,
    lichess_export: Option<LichessExportCheck>,
) -> Result<DownloadPublication, Error> {
    download_to_destination_with_failure(
        id,
        url,
        destination,
        filename,
        app,
        state,
        bearer_token,
        total_size,
        job_id,
        lease,
        register_pgn_artifact,
        integrity,
        None,
        lichess_export,
        production_integrity_validator(),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn download_to_destination_with_failure<R: tauri::Runtime>(
    id: &str,
    url: &str,
    destination: crate::infra::path_authority::PathRef,
    filename: String,
    app: &tauri::AppHandle<R>,
    state: &AppState,
    bearer_token: Option<&str>,
    total_size: Option<u32>,
    job_id: String,
    lease: crate::infra::operations::OperationLease,
    register_pgn_artifact: bool,
    integrity: Option<&ArtifactIntegrity>,
    file_generation: Option<std::sync::Arc<std::sync::OnceLock<ProgressGeneration>>>,
    lichess_export: Option<LichessExportCheck>,
    validate_integrity: ArtifactIntegrityValidator,
) -> Result<DownloadPublication, Error> {
    let cancellation = lease.token();
    let commit_gate = lease.commit_gate();
    let id = id.to_owned();
    let url = url.to_owned();
    let app = app.clone();
    let state = state.clone();
    let bearer_token = bearer_token.map(str::to_owned);
    let integrity = integrity.cloned();
    crate::infra::operations::run_native_operation(lease, "download publication", async move {
        download_to_destination_inner(
            &id,
            &url,
            destination,
            filename,
            &app,
            &state,
            bearer_token.as_deref(),
            total_size,
            job_id,
            register_pgn_artifact,
            integrity.as_ref(),
            cancellation.clone(),
            commit_gate,
            file_generation.as_deref(),
            lichess_export,
            validate_integrity,
        )
        .await
        .map_err(log_and_sanitize_download_error)
    })
    .await
}

fn cleanup_download_reservation_best_effort(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    reservation: &crate::infra::path_authority::PendingArtifactReservation,
) {
    if let Err(unavailable) = authority.with_mut(|authority| {
        authority.abandon_download_artifact(reservation);
    }) {
        let stage = match unavailable {
            crate::infra::path_authority::AuthorityUnavailable::Poisoned => "lock",
            crate::infra::path_authority::AuthorityUnavailable::Uninitialized => "initialization",
        };
        let category = Error::from(unavailable).category();
        log::warn!("download reservation cleanup failed at {stage}: {category}");
    }
}

fn report_download_terminal_progress<R: tauri::Runtime>(
    state: &AppState,
    app: &tauri::AppHandle<R>,
    progress_lease: &ProgressLease,
    job_id: &str,
    progress: f32,
    terminal_state: ProgressState,
) {
    if let Err(secondary) = update_progress_with_state(
        &state.progress_state,
        app,
        progress_lease,
        progress,
        terminal_state,
    ) {
        let category = secondary.category();
        let generation = progress_lease.generation;
        log::warn!("download {job_id} progress report generation {generation} failed: {category}");
    }
}

fn report_download_error<R: tauri::Runtime>(
    state: &AppState,
    app: &tauri::AppHandle<R>,
    progress_lease: &ProgressLease,
    job_id: &str,
    primary_error: &Error,
) {
    let terminal = if matches!(primary_error, Error::Cancellation) {
        ProgressState::Cancelled
    } else {
        ProgressState::Failed
    };
    report_download_terminal_progress(state, app, progress_lease, job_id, 0.0, terminal);
}

fn report_file_or_provider_download_error<R: tauri::Runtime>(
    state: &AppState,
    app: &tauri::AppHandle<R>,
    progress_lease: &ProgressLease,
    job_id: &str,
    primary_error: &Error,
    file_download: bool,
) {
    if !file_download || matches!(primary_error, Error::Cancellation) {
        report_download_error(state, app, progress_lease, job_id, primary_error);
        return;
    }
    let payload = match primary_error {
        Error::Io(source) => sanitized_download_io_error(source).renderer_payload(),
        error => error.renderer_payload(),
    };
    if let Err(secondary) =
        publish_download_failure(&state.progress_state, app, progress_lease, payload)
    {
        log::warn!(
            "download {job_id} progress report generation {} failed: {}",
            progress_lease.generation,
            secondary.category()
        );
    }
}

fn report_download_success<R: tauri::Runtime>(
    state: &AppState,
    app: &tauri::AppHandle<R>,
    progress_lease: &ProgressLease,
    job_id: &str,
) {
    report_download_terminal_progress(
        state,
        app,
        progress_lease,
        job_id,
        100.0,
        ProgressState::Succeeded,
    );
}

#[cfg(test)]
std::thread_local! {
    static RUNNING_DOWNLOAD_PROGRESS_OVERRIDE: std::cell::RefCell<Option<Result<(), Error>>> =
        const { std::cell::RefCell::new(None) };
}

fn report_running_download_progress<R: tauri::Runtime>(
    state: &AppState,
    app: &tauri::AppHandle<R>,
    lease: &ProgressLease,
    progress: f32,
    diagnosed: &AtomicBool,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let result = update_progress_with_state(
        &state.progress_state,
        app,
        lease,
        progress,
        ProgressState::Running,
    );
    #[cfg(test)]
    let result = RUNNING_DOWNLOAD_PROGRESS_OVERRIDE
        .with(|slot| slot.borrow_mut().take())
        .unwrap_or(result);
    crate::progress::handle_running_progress_result(
        result,
        "download",
        lease,
        diagnosed,
        Some(cancellation),
    )
}

/// Database leaf names stay unique across the Databases tree (opponent links, account lookups and
/// Coach sources name a database by its leaf), so a catalog download whose name a database in a
/// folder already has is refused like one whose name is taken at the top.
fn refuse_database_leaf_in_folders(
    op: OpClass,
    authority: &mut crate::infra::path_authority::PathAuthority,
    destination: &crate::infra::path_authority::PathRef,
    filename: &std::ffi::OsStr,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    if !matches!(op, OpClass::Db) {
        return Ok(());
    }
    if authority.database_leaf_in_download_folders(destination, filename, cancellation)? {
        return Err(Error::Conflict(
            crate::error::WORKSPACE_FILE_NAME_TAKEN.into(),
        ));
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn download_to_destination_inner<R: tauri::Runtime>(
    id: &str,
    url: &str,
    destination: crate::infra::path_authority::PathRef,
    filename: String,
    app: &tauri::AppHandle<R>,
    state: &AppState,
    bearer_token: Option<&str>,
    total_size: Option<u32>,
    job_id: String,
    register_pgn_artifact: bool,
    integrity: Option<&ArtifactIntegrity>,
    cancellation: CancellationToken,
    commit_gate: crate::infra::operations::OperationCommitGate,
    file_generation: Option<&std::sync::OnceLock<ProgressGeneration>>,
    lichess_export: Option<LichessExportCheck>,
    validate_integrity: ArtifactIntegrityValidator,
) -> Result<DownloadPublication, Error> {
    // Validate and reserve all fallible producer prerequisites before starting
    // visible progress. No failed setup may leave a running progress entry.
    let filename = std::ffi::OsString::from(filename);
    let (op, resolved) = {
        state
            .pgn_path_authority
            .with_paths(&[Place::Stored(&destination)], |authority| {
                let operations = authority.download_operations(&destination)?;
                let op = OpClass::from_operations(&operations)?;
                if op.payload_format() != PayloadFormat::PlainFile {
                    return Err(Error::InvalidInput(
                        "Payload download requires a plain-file operation".into(),
                    ));
                }
                match integrity {
                    Some(integrity) => validate_integrity(op, url, integrity)?,
                    None => validate_artifact_integrity(op, url, None)?,
                }
                let resolved = authority.resolve(
                    &destination,
                    crate::infra::path_authority::PathOperation::DownloadFile,
                    std::slice::from_ref(&filename),
                )?;
                if op == OpClass::EndgameTables
                    && filename
                        .to_str()
                        .and_then(crate::endgame::service::downloaded_set_id)
                        .is_none()
                {
                    return Err(Error::InvalidInput(
                        "an endgame table set is named by its set id".into(),
                    ));
                }
                if matches!(op, OpClass::Db | OpClass::PuzzleDb | OpClass::EndgameTables)
                    && !resolved.names_missing_leaf()
                {
                    return Err(Error::Conflict(
                        crate::error::WORKSPACE_FILE_NAME_TAKEN.into(),
                    ));
                }
                refuse_database_leaf_in_folders(
                    op,
                    authority,
                    &destination,
                    &filename,
                    &cancellation,
                )?;
                Ok::<_, Error>((op, resolved))
            })??
    };
    let mut staged_file = tempfile::tempfile().map_err(|error| Error::Io(Box::new(error)))?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let initial_count = lichess_export
        .as_ref()
        .and_then(LichessExportCheck::initial_count);
    let count_games = lichess_export.is_some();
    let progress_lease = crate::progress::begin_progress_with_count(
        &state.progress_state,
        app,
        id.to_owned(),
        initial_count,
    )?;
    if let Some(generation) = file_generation {
        let _ = generation.set(progress_lease.generation);
    }
    let report_error = |error: &Error| {
        report_file_or_provider_download_error(
            state,
            app,
            &progress_lease,
            &job_id,
            error,
            file_generation.is_some(),
        );
    };
    let progress_error_diagnosed = AtomicBool::new(false);
    let deadline = DownloadDeadline::for_download();
    let result = await_staging_deadline(
        &deadline,
        &cancellation,
        "download deadline exceeded",
        async {
            let parsed_url = validate_download_request(op, url, bearer_token, &cancellation)?;
            let mut report_count = |count| {
                crate::progress::report_running_progress(
                    &state.progress_state,
                    app,
                    &progress_lease,
                    crate::progress::RunningProgressUpdate {
                        progress: 0.0,
                        count: Some(count),
                    },
                    "download",
                    &progress_error_diagnosed,
                    &cancellation,
                )
            };
            let game_count = count_games.then_some(crate::progress::GameCountSink {
                initial_count,
                on_count: &mut report_count,
            });
            let streamed_games = download_payload_network(
                op,
                parsed_url,
                &mut staged_file,
                state.http_transport.as_ref(),
                bearer_token,
                total_size,
                cancellation.clone(),
                &deadline,
                integrity.map(|metadata| metadata.sha256.as_str()),
                |progress| {
                    report_running_download_progress(
                        state,
                        app,
                        &progress_lease,
                        progress,
                        &progress_error_diagnosed,
                        &cancellation,
                    )
                },
                game_count,
            )
            .await?;
            let (coverage_url, keep_listed_ids) = match lichess_export {
                Some(LichessExportCheck::ProbeAfterExport { url, .. }) => (Some(url), None),
                Some(LichessExportCheck::KeepListed { listed_ids, .. }) => (None, Some(listed_ids)),
                None => (None, None),
            };
            let coverage_holds = if let Some(url) = coverage_url {
                Some(
                    crate::lichess::read_coverage(
                        url,
                        bearer_token,
                        state.http_transport.as_ref(),
                        &cancellation,
                        None,
                    )
                    .await?
                    .holds,
                )
            } else {
                None
            };
            crate::infra::blocking::BLOCKING_GATEWAY
                .spawn_cancellable(cancellation.clone(), move |worker_cancellation| {
                    if worker_cancellation.is_cancelled() {
                        return Err(Error::Cancellation);
                    }
                    let payload = if matches!(op, OpClass::Db | OpClass::PuzzleDb) {
                        accept_database_download_payload(&mut staged_file)?
                    } else if op == OpClass::EndgameTables {
                        accept_table_set_payload(&mut staged_file)?;
                        DatabasePayload::Plain
                    } else {
                        accept_plain_download_payload(&mut staged_file)?;
                        DatabasePayload::Plain
                    };
                    let games_written = if let Some(listed_ids) = keep_listed_ids.as_ref() {
                        let (kept, kept_games) = keep_listed_lichess_export_games(
                            staged_file,
                            listed_ids,
                            worker_cancellation,
                        )?;
                        staged_file = kept;
                        kept_games
                    } else {
                        streamed_games
                    };
                    Ok((staged_file, coverage_holds, games_written, payload))
                })
                .await
        },
    )
    .await;
    let (mut staged_file, coverage_holds, games_written, payload) = match result {
        Ok(file) => file,
        Err(error) => {
            report_error(&error);
            return Err(error);
        }
    };

    let reservation = if register_pgn_artifact {
        let payload = match crate::infra::path_authority::hash_staged_payload_cancellable(
            staged_file,
            cancellation.clone(),
        )
        .await
        {
            Ok((file, payload)) => {
                staged_file = file;
                payload
            }
            Err(error) => {
                report_error(&error);
                return Err(error);
            }
        };
        let reservation_result = (|| {
            state
                .pgn_path_authority
                .with_paths(&[Place::Stored(&destination)], |authority| {
                    authority.reserve_download_artifact(
                        &destination,
                        filename.clone(),
                        payload,
                        filename.to_string_lossy().into_owned(),
                        vec![crate::infra::path_authority::PathOperation::ReadPgn],
                    )
                })?
        })();
        match reservation_result {
            Ok(reservation) => Some(reservation),
            Err(error) => {
                report_error(&error);
                return Err(error);
            }
        }
    } else {
        None
    };
    // A database of that name may have appeared in a folder while the bytes were downloaded.
    let leaf_check = (|| {
        state
            .pgn_path_authority
            .with_paths(&[Place::Stored(&destination)], |authority| {
                refuse_database_leaf_in_folders(
                    op,
                    authority,
                    &destination,
                    &filename,
                    &cancellation,
                )
            })?
    })();
    if let Err(error) = leaf_check {
        report_error(&error);
        return Err(error);
    }
    let install_reservation = reservation.clone();
    let commit_gate = commit_gate.clone();
    let install_result = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |worker_cancellation| {
            match install_reservation.as_ref() {
                Some(reservation) => resolved
                    .atomic_install_reserved_download_cancellable(
                        reservation,
                        &mut staged_file,
                        worker_cancellation,
                        Some(&commit_gate),
                    )
                    .map(|installed| {
                        (
                            installed.outcome,
                            Some((installed.identity, installed.ctime_nanos)),
                        )
                    }),
                None => {
                    staged_file.rewind()?;
                    let write = |target: &mut crate::infra::inode_ownership::OwnedFile| {
                        match payload {
                            DatabasePayload::Plain => {
                                copy_cancellable(&mut staged_file, target, worker_cancellation)?;
                            }
                            DatabasePayload::Zstd => {
                                decompress_database_payload(
                                    &mut staged_file,
                                    target,
                                    op.limits(),
                                    worker_cancellation,
                                )?;
                            }
                        }
                        Ok(())
                    };
                    let outcome =
                        if matches!(op, OpClass::Db | OpClass::PuzzleDb | OpClass::EndgameTables) {
                            resolved.atomic_create_download_cancellable_with_commit_gate(
                                worker_cancellation,
                                &commit_gate,
                                op.new_entry_access(),
                                write,
                            )
                        } else {
                            resolved.atomic_replace_download_cancellable_with_commit_gate(
                                worker_cancellation,
                                &commit_gate,
                                op.new_entry_access(),
                                write,
                            )
                        };
                    outcome.map(|outcome| (outcome, None))
                }
            }
        })
        .await;
    let (target_durability, installed_identity) = match install_result {
        Ok(outcome) => outcome,
        Err(error) => {
            if let Some(reservation) = reservation.as_ref() {
                cleanup_download_reservation_best_effort(&state.pgn_path_authority, reservation);
            }
            report_error(&error);
            return Err(error);
        }
    };
    let artifact = if let Some(reservation) = reservation.as_ref() {
        let target_durability = download_target_durability(target_durability);
        let Some((installed_identity, installed_ctime_nanos)) = installed_identity else {
            let error = Error::Conflict("artifact install has no inode marker".into());
            report_error(&error);
            return Err(error);
        };
        match crate::infra::path_authority::activate_download_artifact_runtime(
            &state.pgn_path_authority,
            reservation,
            installed_identity,
            installed_ctime_nanos,
        )
        .await
        {
            Ok(mut artifact) => {
                if let Some(durability) = target_durability {
                    artifact.durability = durability;
                }
                Some(artifact)
            }
            Err(error) => {
                report_error(&error);
                return Err(error);
            }
        }
    } else if let Some(crate::infra::path_authority::CommitDurability::DurabilityUncertain(stage)) =
        download_target_durability(target_durability)
    {
        let error = Error::CommittedDurabilityUncertain(stage);
        report_error(&error);
        return Err(error);
    } else {
        None
    };
    report_download_success(state, app, &progress_lease, &job_id);
    Ok((artifact, coverage_holds, games_written))
}

/// Installs a fully validated native-provider PGN staging file as one atomic artifact.
/// Callers may parse/concatenate many pages privately, but no partial file becomes visible.
pub(crate) async fn install_staged_pgn_artifact(
    destination: crate::infra::path_authority::PathRef,
    filename: String,
    staged: tempfile::NamedTempFile,
    state: &AppState,
    cancellation: &CancellationToken,
    commit_gate: Option<&crate::infra::operations::OperationCommitGate>,
) -> Result<crate::infra::path_authority::ArtifactPublication, Error> {
    let staged = staged.into_file();
    let filename = std::ffi::OsString::from(filename);
    let (mut staged, payload) =
        crate::infra::path_authority::hash_staged_payload_cancellable(staged, cancellation.clone())
            .await?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let resolved =
        state
            .pgn_path_authority
            .with_paths(&[Place::Stored(&destination)], |authority| {
                authority.resolve(
                    &destination,
                    crate::infra::path_authority::PathOperation::DownloadFile,
                    std::slice::from_ref(&filename),
                )
            })??;
    let reservation =
        state
            .pgn_path_authority
            .with_paths(&[Place::Stored(&destination)], |authority| {
                authority.reserve_download_artifact(
                    &destination,
                    filename.clone(),
                    payload,
                    filename.to_string_lossy().into_owned(),
                    vec![crate::infra::path_authority::PathOperation::ReadPgn],
                )
            })??;
    let installation_reservation = reservation.clone();
    let commit_gate = commit_gate.cloned();
    let install = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |worker_cancellation| {
            resolved.atomic_install_reserved_download_cancellable(
                &installation_reservation,
                &mut staged,
                worker_cancellation,
                commit_gate.as_ref(),
            )
        })
        .await;
    let target_durability = match install {
        Ok(installed) => installed,
        Err(error) => {
            cleanup_download_reservation_best_effort(&state.pgn_path_authority, &reservation);
            return Err(error);
        }
    };
    let durability = download_target_durability(target_durability.outcome);
    let mut artifact = crate::infra::path_authority::activate_download_artifact_runtime(
        &state.pgn_path_authority,
        &reservation,
        target_durability.identity,
        target_durability.ctime_nanos,
    )
    .await?;
    if let Some(durability) = durability {
        artifact.durability = durability;
    }
    Ok(artifact)
}

/// The account export. Lichess writes a `{ [%clk h:mm:ss] }` comment after every move only when
/// `clocks=true` is asked for; board clocks and the Coach's time facts read those comments, as
/// they read Chess.com's. The opponent export stays without them: it is one unchunked request
/// under the 100 MiB download cap, and clocks triple an exported game's size.
fn lichess_games_url(
    player: &str,
    since_ms: Option<i64>,
    until_ms: Option<i64>,
) -> Result<(reqwest::Url, String), Error> {
    let (mut url, player) = lichess_export_url(
        player,
        since_ms,
        until_ms,
        crate::lichess::ACCOUNT_EXPORT_PERFS,
    )?;
    url.query_pairs_mut().append_pair("clocks", "true");
    Ok((url, player))
}

/// The rated-games export of `player` restricted to `perfs`, oldest game first.
fn lichess_export_url(
    player: &str,
    since_ms: Option<i64>,
    until_ms: Option<i64>,
    perfs: &[&str],
) -> Result<(reqwest::Url, String), Error> {
    let player = crate::lichess::lichess_user_segment(player)?.to_owned();
    if since_ms.is_some_and(|since_ms| since_ms < 0)
        || until_ms.is_some_and(|until_ms| until_ms < 0)
    {
        return Err(Error::InvalidInput(
            "invalid Lichess export timestamp".into(),
        ));
    }
    let mut url = reqwest::Url::parse("https://lichess.org/api/games/user/")
        .map_err(|_| Error::OAuthFailure("invalid Lichess endpoint".into()))?;
    url.path_segments_mut()
        .map_err(|_| Error::OAuthFailure("invalid Lichess endpoint".into()))?
        // The base ends in a slash; without this the username would follow an empty segment.
        .pop_if_empty()
        .push(&player);
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("perfType", &perfs.join(","));
        query.append_pair("rated", "true");
        query.append_pair("sort", "dateAsc");
        if let Some(since_ms) = since_ms {
            query.append_pair("since", &since_ms.to_string());
        }
        if let Some(until_ms) = until_ms {
            query.append_pair("until", &until_ms.to_string());
        }
    }
    Ok((url, player))
}

/// Streams the rated games of `player` in `perfs` since `since_ms` into an anonymous temporary
/// file and returns it alongside the number of games counted. With a token the request is
/// authenticated, without one it is anonymous; no other request is made and nothing is published
/// to a destination.
pub(crate) async fn export_lichess_games_to_file(
    state: &AppState,
    player: &str,
    since_ms: Option<i64>,
    perfs: &[&str],
    token: Option<&str>,
    cancellation: &CancellationToken,
    count: crate::progress::GameCountSink<'_>,
) -> Result<(std::fs::File, u32), Error> {
    if perfs.is_empty()
        || !perfs
            .iter()
            .all(|perf| crate::lichess::ACCOUNT_EXPORT_PERFS.contains(perf))
    {
        return Err(Error::InvalidInput(
            "invalid Lichess export time controls".into(),
        ));
    }
    let (url, _) = lichess_export_url(player, since_ms, None, perfs)?;
    let mut file = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), |_| Ok(tempfile::tempfile()?))
        .await?;
    let deadline = DownloadDeadline::for_download();
    // The deadline ends this account's export only; the caller's operation goes on.
    let transfer = cancellation.child_token();
    let games_written = await_staging_deadline(
        &deadline,
        &transfer,
        "Lichess export deadline exceeded",
        download_payload_network(
            OpClass::Lichess,
            url,
            &mut file,
            state.http_transport.as_ref(),
            token,
            None,
            transfer.clone(),
            &deadline,
            None,
            |_| Ok(()),
            Some(count),
        ),
    )
    .await?;
    crate::infra::blocking::BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |_| {
            accept_plain_download_payload(&mut file)?;
            Ok((file, games_written))
        })
        .await
}

fn lichess_coverage_url(
    export_url: &reqwest::Url,
    since_ms: Option<i64>,
    max: Option<usize>,
) -> reqwest::Url {
    let mut coverage_url = export_url.clone();
    coverage_url.set_query(None);
    {
        let mut query = coverage_url.query_pairs_mut();
        if let Some(since) = since_ms {
            query.append_pair("since", &since.to_string());
        }
        if let Some(max) = max {
            query.append_pair("sort", "dateAsc");
            query.append_pair("max", &max.to_string());
        }
        query.append_pair("ongoing", "true");
        for key in ["moves", "tags", "clocks", "evals", "opening"] {
            query.append_pair(key, "false");
        }
    }
    coverage_url
}

/// Authenticated Lichess export. The opaque handle is resolved in the native credential store;
/// neither its bearer token nor a native destination path crosses IPC.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)]
pub async fn download_lichess_games(
    handle: crate::credentials::LichessAccountHandle,
    destination: crate::infra::path_authority::PathRef,
    filename: String,
    player: String,
    since_ms: Option<i64>,
    job_id: String,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<crate::infra::path_authority::ArtifactPublication, Error> {
    download_publication_result(
        download_lichess_games_runtime(
            Some(handle),
            destination,
            filename,
            player,
            since_ms,
            job_id,
            window.label(),
            &app,
            state.inner(),
            crate::chesscom::ExportScope::Complete,
            None,
        )
        .await,
    )
    .map_err(log_and_sanitize_download_error)
}

pub(crate) fn download_publication_result(
    result: Result<crate::infra::operations::RuntimeDownload, Error>,
) -> Result<crate::infra::path_authority::ArtifactPublication, Error> {
    result.and_then(|downloaded| match downloaded.receipt_error {
        Some(error) => Err(error),
        None => Ok(downloaded.publication),
    })
}

/// A game export writes one PGN file, so its destination may allow `DownloadFile` and nothing
/// else. Database and puzzle roots allow that operation too, beside their own, and must never
/// receive an export under a name of the caller's choosing.
pub(crate) fn require_game_export_destination(
    state: &AppState,
    destination: &crate::infra::path_authority::PathRef,
) -> Result<(), Error> {
    let operations = state
        .pgn_path_authority
        .with_mut(|authority| authority.download_operations(destination))??;
    if OpClass::from_operations(&operations)? != OpClass::Lichess {
        return Err(Error::InvalidInput(
            "game export requires a download-only destination".into(),
        ));
    }
    Ok(())
}

/// Lichess game export runtime. When an opaque credential handle is supplied, it is resolved in
/// the native credential store (and a missing token fails rather than falling back); without a
/// handle, the export and coverage probe run anonymously.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn download_lichess_games_runtime<R: tauri::Runtime>(
    handle: Option<crate::credentials::LichessAccountHandle>,
    destination: crate::infra::path_authority::PathRef,
    filename: String,
    player: String,
    since_ms: Option<i64>,
    job_id: String,
    owner: &str,
    app: &tauri::AppHandle<R>,
    state: &AppState,
    scope: crate::chesscom::ExportScope,
    initial_count: Option<u32>,
) -> Result<crate::infra::operations::RuntimeDownload, Error> {
    let admission_key = format!(
        "lichess_{}",
        crate::lichess::lichess_user_segment(&player)?.to_ascii_lowercase()
    );
    let lease = state.operations.claim_download(
        &job_id,
        owner,
        "download_lichess_games",
        &job_id,
        &admission_key,
        true,
        MAX_ACTIVE_DOWNLOADS,
    )?;
    require_game_export_destination(state, &destination)?;
    let token = state
        .credentials
        .optional_lichess_token_async(handle)
        .await?;
    let cancellation = lease.token();
    let (url, lichess_export, probed_holds, coverage_floor_ms) = match scope {
        crate::chesscom::ExportScope::Complete => {
            let (url, _) = lichess_games_url(&player, since_ms, None)?;
            let coverage_url = lichess_coverage_url(&url, since_ms, None);
            (
                url,
                Some(LichessExportCheck::ProbeAfterExport {
                    url: coverage_url,
                    initial_count,
                }),
                None,
                None,
            )
        }
        crate::chesscom::ExportScope::Resumable => {
            let (base, _) = lichess_games_url(&player, since_ms, None)?;
            let probe_url =
                lichess_coverage_url(&base, since_ms, Some(crate::lichess::LICHESS_CHUNK_GAMES));
            let probe = tokio::time::timeout(
                DOWNLOAD_DEADLINE,
                crate::lichess::read_coverage(
                    probe_url,
                    token.as_deref(),
                    state.http_transport.as_ref(),
                    &cancellation,
                    Some(crate::lichess::LICHESS_CHUNK_GAMES),
                ),
            )
            .await
            .map_err(|_| Error::NetworkTimeout("Lichess coverage deadline exceeded".into()))??;
            let until_ms = crate::lichess::coverage_until_ms(
                probe.max_exportable_last_move_at_ms,
                probe.last_created_at_ms,
                since_ms,
            )?;
            let (url, _) = lichess_games_url(&player, since_ms, Some(until_ms))?;
            let coverage_floor_ms = (probe.counted >= crate::lichess::LICHESS_CHUNK_GAMES)
                .then_some(probe.last_created_at_ms)
                .flatten();
            (
                url,
                // A bounded probe always records listed ids; an absent set must not become an
                // empty allowlist that drops every exported game.
                Some(LichessExportCheck::KeepListed {
                    listed_ids: probe.listed_ids.ok_or_else(|| {
                        Error::InvalidInput(
                            "bounded Lichess coverage probe returned no listed-id set".into(),
                        )
                    })?,
                    initial_count,
                }),
                Some(probe.holds),
                coverage_floor_ms,
            )
        }
    };
    let (publication, coverage_holds, games_written) = download_to_destination(
        &job_id,
        url.as_str(),
        destination,
        filename,
        app,
        state,
        token.as_deref(),
        None,
        job_id.clone(),
        lease,
        true,
        None,
        lichess_export,
    )
    .await?;
    let publication = publication
        .ok_or_else(|| Error::Conflict("Lichess download did not register an artifact".into()))?;
    let mut downloaded = crate::infra::operations::RuntimeDownload {
        publication,
        receipt_error: None,
        coverage_holds: probed_holds.or(coverage_holds),
        coverage_floor_ms,
        games_written,
    };
    downloaded.receipt_error = crate::db::linked_collections::record_download_receipt(
        &state.pgn_path_authority,
        downloaded.publication.handle.clone(),
        "lichess",
        &player,
        since_ms,
        downloaded.coverage_holds.clone(),
        coverage_floor_ms,
        cancellation,
    )
    .await;
    Ok(downloaded)
}

#[tauri::command]
#[specta::specta]
pub fn prepare_download(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<String, Error> {
    state.operations.prepare_download(window.label())
}

#[tauri::command]
#[specta::specta]
pub fn release_download(
    id: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    state.operations.release_download(&id, window.label())
}

#[tauri::command]
#[specta::specta]
pub async fn cancel_download(
    id: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<bool, Error> {
    state.operations.cancel_download(&id, window.label())
}

#[tauri::command]
#[specta::specta]
pub fn cancel_download_for_progress(
    progress_id: String,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<bool, Error> {
    state
        .operations
        .cancel_download_for_progress(&progress_id, window.label())
}

/// Whether the engine program the user chose is still there. A different file at its path, a link
/// or a folder counts as absent, because the engine cannot start from it.
#[tauri::command]
#[specta::specta]
pub async fn file_exists(
    file: crate::infra::path_authority::PathRef,
    state: tauri::State<'_, AppState>,
) -> Result<bool, Error> {
    state
        .folder_switch
        .wait_for_migration(crate::infra::path_authority::FolderSwitchKind::Engine, None)
        .await?;
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_accepted_blocking(&state.operations, "file_exists", move || {
        file_exists_blocking(&authority, file)
    })
    .await
}

fn file_exists_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    file: crate::infra::path_authority::PathRef,
) -> Result<bool, Error> {
    authority.with_paths(&[Place::Stored(&file)], |authority| {
        file_exists_with_authority(authority, &file)
    })?
}

/// `None` when the chosen program file is missing or something else took its place.
fn resolve_engine_binary_for_inspection(
    authority: &mut crate::infra::path_authority::PathAuthority,
    file: &crate::infra::path_authority::PathRef,
) -> Result<Option<crate::infra::path_authority::ResolvedPath>, Error> {
    match authority.resolve(
        file,
        crate::infra::path_authority::PathOperation::EngineBinaryInspect,
        &[],
    ) {
        Ok(resolved) => Ok(Some(resolved)),
        Err(error) if error.is_missing_or_replaced_file() => Ok(None),
        Err(Error::InvalidInput(_) | Error::UnknownPathCapability) => Err(Error::InvalidInput(
            "engine binary inspection could not be authorized".into(),
        )),
        Err(error) => {
            log::warn!("engine binary inspection failed: {}", error.diagnostic());
            Err(Error::Conflict(
                "engine binary inspection could not be completed".into(),
            ))
        }
    }
}

fn file_exists_with_authority(
    authority: &mut crate::infra::path_authority::PathAuthority,
    file: &crate::infra::path_authority::PathRef,
) -> Result<bool, Error> {
    Ok(resolve_engine_binary_for_inspection(authority, file)?.is_some())
}

#[cfg(test)]
pub(crate) mod tests;
