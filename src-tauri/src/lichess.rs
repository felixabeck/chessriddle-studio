//! Native Lichess API boundary.
//!
//! The renderer may hold an opaque account handle and public response data, but never a bearer
//! token.  This module maps that handle to the OS-backed credential store and constrains every
//! authenticated request to a fixed Lichess endpoint.

use crate::{
    credentials::LichessAccountHandle,
    error::{Error, RemoteHttpRejection},
    AppState,
};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::HashSet;
use std::time::Duration;

const ACCOUNT_URL: &str = "https://lichess.org/api/account";
const EXPLORER_URL: &str = "https://explorer.lichess.org";
const MAX_JSON_BYTES: usize = 5 * 1024 * 1024;
/// Return current player results before the JSON client's `JSON_REQUEST_TIMEOUT`, even if Lichess
/// is still streaming indexing updates.
const PLAYER_EXPLORER_DEADLINE: Duration = Duration::from_secs(20);
const _: () = assert!(
    PLAYER_EXPLORER_DEADLINE.as_millis() < crate::infra::net::JSON_REQUEST_TIMEOUT.as_millis()
);
const MAX_EXPLORER_QUERY_BYTES: usize = 8 * 1024;
const MAX_EXPLORER_QUERY_PAIRS: usize = 64;
const MIN_LICHESS_USERNAME_BYTES: usize = 2;
const MAX_LICHESS_USERNAME_BYTES: usize = 30;
pub(crate) const ACCOUNT_EXPORT_PERFS: &[&str] = &[
    "ultraBullet",
    "bullet",
    "blitz",
    "rapid",
    "classical",
    "correspondence",
];
pub(crate) const MAX_COVERAGE_HOLDS: usize = 1_000_000;
const MAX_COVERAGE_LINE_BYTES: usize = 64 * 1024;
/// The account export carries clock comments, which triple a game's size: 100 public rapid games
/// measured 2,985 bytes per game with `clocks=true` and 968 without (2026-11-29). 10_000 games is
/// about 28 MiB at that size; a chunk exceeds the 100 MiB staged-body cap only above about
/// 10 KiB per game on average.
pub(crate) const LICHESS_CHUNK_GAMES: usize = 10_000;

struct NdjsonLines {
    line: Vec<u8>,
    max: usize,
    too_large: &'static str,
}

impl NdjsonLines {
    fn new(max: usize, too_large: &'static str) -> Self {
        Self {
            line: Vec::new(),
            max,
            too_large,
        }
    }

    fn push(
        &mut self,
        chunk: &[u8],
        mut on_line: impl FnMut(&[u8]) -> Result<(), Error>,
    ) -> Result<(), Error> {
        self.push_while(chunk, |line| {
            on_line(line)?;
            Ok(true)
        })
        .map(|_| ())
    }

    fn push_while(
        &mut self,
        chunk: &[u8],
        mut on_line: impl FnMut(&[u8]) -> Result<bool, Error>,
    ) -> Result<bool, Error> {
        for part in chunk.split_inclusive(|byte| *byte == b'\n') {
            if self.line.len().saturating_add(part.len()) > self.max {
                return Err(Error::ResourceLimit(self.too_large.into()));
            }
            self.line.extend_from_slice(part);
            if part.last() == Some(&b'\n') {
                let continue_reading = on_line(&self.line)?;
                self.line.clear();
                if !continue_reading {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }

    fn finish(self, mut on_line: impl FnMut(&[u8]) -> Result<(), Error>) -> Result<(), Error> {
        on_line(&self.line)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoverageHold {
    pub(crate) id: String,
    pub(crate) created_at_ms: i64,
    pub(crate) ongoing: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CoverageGame {
    id: String,
    rated: bool,
    perf: String,
    status: String,
    created_at: i64,
    /// Lichess last-move time when present. Fallback to createdAt lives in
    /// `coverage_last_move_at_ms`.
    last_move_at: Option<i64>,
}

fn invalid_coverage() -> Error {
    Error::InvalidInput("Lichess returned invalid coverage data".into())
}

fn coverage_game(line: &[u8]) -> Result<Option<CoverageGame>, Error> {
    if line.iter().all(u8::is_ascii_whitespace) {
        return Ok(None);
    }
    let game: CoverageGame = serde_json::from_slice(line).map_err(|_| invalid_coverage())?;
    if game.id.len() != 8
        || !game.id.bytes().all(|byte| byte.is_ascii_alphanumeric())
        || game.created_at <= 0
        || game
            .last_move_at
            .is_some_and(|last_move_at| last_move_at <= 0)
    {
        return Err(invalid_coverage());
    }
    Ok(Some(game))
}

/// Per-game last-move time for the export `until` window: lastMoveAt when present, otherwise
/// createdAt. Clamped to createdAt so a lastMoveAt earlier than createdAt cannot shrink `until`
/// below the game's createdAt.
fn coverage_last_move_at_ms(game: &CoverageGame) -> i64 {
    game.last_move_at
        .unwrap_or(game.created_at)
        .max(game.created_at)
}

fn coverage_export_eligible(game: &CoverageGame) -> bool {
    game.rated
        && ACCOUNT_EXPORT_PERFS.contains(&game.perf.as_str())
        && !matches!(game.status.as_str(), "aborted" | "noStart")
}

fn coverage_ongoing(status: &str) -> bool {
    matches!(status, "created" | "started")
}

fn push_coverage_hold(game: CoverageGame, holds: &mut Vec<CoverageHold>) -> Result<(), Error> {
    if coverage_export_eligible(&game) {
        if holds.len() >= MAX_COVERAGE_HOLDS {
            return Err(Error::ResourceLimit(
                "Lichess coverage has too many holds".into(),
            ));
        }
        holds.push(CoverageHold {
            id: game.id,
            created_at_ms: game.created_at,
            ongoing: coverage_ongoing(&game.status),
        });
    }
    Ok(())
}

#[cfg(test)]
fn coverage_line(line: &[u8], holds: &mut Vec<CoverageHold>) -> Result<(), Error> {
    if let Some(game) = coverage_game(line)? {
        push_coverage_hold(game, holds)?;
    }
    Ok(())
}

#[cfg(test)]
pub(crate) fn coverage_object(id: &str, rated: bool, created_at: i64) -> String {
    coverage_object_at(id, rated, created_at, created_at)
}

#[cfg(test)]
pub(crate) fn coverage_object_at(
    id: &str,
    rated: bool,
    created_at: i64,
    last_move_at: i64,
) -> String {
    coverage_object_fields(id, rated, "blitz", "mate", created_at, last_move_at)
}

#[cfg(test)]
fn coverage_object_fields(
    id: &str,
    rated: bool,
    perf: &str,
    status: &str,
    created_at: i64,
    last_move_at: i64,
) -> String {
    format!(
        r#"{{"id":"{id}","rated":{rated},"perf":"{perf}","status":"{status}","createdAt":{created_at},"lastMoveAt":{last_move_at}}}"#
    )
}

#[cfg(test)]
fn coverage_id(index: usize) -> String {
    format!("{index:08}")
}

#[cfg(test)]
pub(crate) fn coverage_objects(count: usize, last_rated: bool) -> (Vec<u8>, i64) {
    let mut body = Vec::new();
    let mut last = 0;
    for index in 0..count {
        last = 1_000 + index as i64;
        let rated = last_rated || index + 1 < count;
        body.extend_from_slice(coverage_object(&coverage_id(index), rated, last).as_bytes());
        body.push(b'\n');
    }
    (body, last)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CoverageProbe {
    pub holds: Vec<CoverageHold>,
    /// createdAt of the last listed coverage object (dateAsc). Exclusive `since` floor
    /// for the next chunk; Lichess `since` filters on createdAt.
    pub last_created_at_ms: Option<i64>,
    /// Maximum last-move time over listed games the rated export can contain that are
    /// finished (hold-eligible and not created/started). Ongoing games are excluded so a
    /// still-running correspondence game cannot open `until` to now and blow the 100 MiB
    /// staged chunk bound; they stay covered by holds.
    pub max_exportable_last_move_at_ms: Option<i64>,
    pub counted: usize,
    /// IDs of every listed object when the probe is bounded (`max` set). Used to drop
    /// games a last-move `until` would otherwise pull in from after the createdAt floor.
    pub listed_ids: Option<HashSet<String>>,
}

/// Exclusive export `until`: one past the latest finished exportable last-move time, or one
/// past the last listed createdAt when the probe listed no such game, else `since` (or 0).
pub(crate) fn coverage_until_ms(
    max_exportable_last_move_at_ms: Option<i64>,
    last_created_at_ms: Option<i64>,
    since_ms: Option<i64>,
) -> Result<i64, Error> {
    match max_exportable_last_move_at_ms.or(last_created_at_ms) {
        Some(bound) => bound.checked_add(1).ok_or_else(invalid_coverage),
        None => Ok(since_ms.unwrap_or(0)),
    }
}

pub(crate) async fn read_coverage(
    url: Url,
    token: Option<&str>,
    transport: &dyn crate::infra::net::DownloadTransport,
    cancellation: &tokio_util::sync::CancellationToken,
    max_games: Option<usize>,
) -> Result<CoverageProbe, Error> {
    use futures_util::StreamExt;
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        reqwest::header::ACCEPT,
        reqwest::header::HeaderValue::from_static("application/x-ndjson"),
    );
    let mut response =
        crate::fs::request_download_response(url, headers, transport, token, cancellation).await?;
    let mut probe = CoverageProbe {
        holds: Vec::new(),
        last_created_at_ms: None,
        max_exportable_last_move_at_ms: None,
        counted: 0,
        listed_ids: max_games.map(|_| HashSet::new()),
    };
    let mut lines = NdjsonLines::new(
        MAX_COVERAGE_LINE_BYTES,
        "Lichess coverage line is too large",
    );
    let mut received = 0u64;
    let on_line = |line: &[u8], probe: &mut CoverageProbe| -> Result<bool, Error> {
        let Some(game) = coverage_game(line)? else {
            return Ok(true);
        };
        if coverage_export_eligible(&game) && !coverage_ongoing(&game.status) {
            let last_move_at = coverage_last_move_at_ms(&game);
            probe.max_exportable_last_move_at_ms =
                Some(match probe.max_exportable_last_move_at_ms {
                    Some(prior) => prior.max(last_move_at),
                    None => last_move_at,
                });
        }
        probe.last_created_at_ms = Some(game.created_at);
        probe.counted = probe.counted.saturating_add(1);
        if let Some(ids) = probe.listed_ids.as_mut() {
            ids.insert(game.id.clone());
        }
        push_coverage_hold(game, &mut probe.holds)?;
        Ok(max_games.is_none_or(|max| probe.counted < max))
    };
    loop {
        let item = tokio::select! {
            _ = cancellation.cancelled() => return Err(Error::Cancellation),
            item = response.stream.next() => item,
        };
        let Some(chunk) = item else { break };
        let chunk = chunk?;
        received = received.saturating_add(chunk.len() as u64);
        if !lines.push_while(&chunk, |line| on_line(line, &mut probe))? {
            return Ok(probe);
        }
    }
    if response
        .content_length
        .is_some_and(|length| length != received)
    {
        return Err(Error::InvalidInput(
            "Actual downloaded size mismatch".into(),
        ));
    }
    lines.finish(|line| on_line(line, &mut probe).map(|_| ()))?;
    Ok(probe)
}

#[derive(Clone, Debug, Deserialize, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PublicLichessRequest {
    Account { username: String },
    CloudEval { fen: String, multi_pv: u8 },
    Game { game_id: String },
    Tablebase { fen: String },
    Fide { query: String },
    FideRatings { player_id: String },
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LichessExplorerEndpoint {
    Lichess,
    Masters,
    Player,
}

impl LichessExplorerEndpoint {
    fn path(self) -> &'static str {
        match self {
            Self::Lichess => "/lichess",
            Self::Masters => "/masters",
            Self::Player => "/player",
        }
    }

    /// Lichess streams `/player` as NDJSON snapshots while it indexes; the others are one object.
    fn body_mode(self) -> AuthenticatedBodyMode {
        match self {
            Self::Player => AuthenticatedBodyMode::PlayerExplorer,
            Self::Lichess | Self::Masters => AuthenticatedBodyMode::SingleObject,
        }
    }
}

fn exact_url(base: &str, path: &str, query: Option<&str>) -> Result<Url, Error> {
    let intended =
        Url::parse(base).map_err(|_| Error::InvalidInput("invalid Lichess endpoint".into()))?;
    let mut url = intended.clone();
    url.set_path(path);
    url.set_query(query.filter(|query| !query.is_empty()));
    if url.scheme() != "https"
        || url.username() != ""
        || url.password().is_some()
        || url.fragment().is_some()
        || url.host_str() != intended.host_str()
        || url.port_or_known_default() != intended.port_or_known_default()
    {
        return Err(Error::InvalidInput("invalid Lichess endpoint".into()));
    }
    Ok(url)
}

pub(crate) fn lichess_user_segment(username: &str) -> Result<&str, Error> {
    let username = username.trim();
    if !(MIN_LICHESS_USERNAME_BYTES..=MAX_LICHESS_USERNAME_BYTES).contains(&username.len())
        || !username
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(Error::InvalidInput("invalid Lichess username".into()));
    }
    Ok(username)
}

/// A Lichess answer's JSON object, and whether Lichess had finished it. Only the player explorer
/// can be unfinished: it answers with the games collected so far.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
pub struct LichessAnswer {
    body: String,
    complete: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum AuthenticatedBodyMode {
    SingleObject,
    PlayerExplorer,
}

fn json_object(body: &[u8]) -> Result<String, Error> {
    let value: serde_json::Value = serde_json::from_slice(body)
        .map_err(|_| Error::InvalidInput("Lichess returned invalid JSON".into()))?;
    if !value.is_object() {
        return Err(Error::InvalidInput(
            "Lichess returned an invalid response".into(),
        ));
    }
    String::from_utf8(body.to_vec())
        .map_err(|_| Error::InvalidInput("Lichess returned invalid UTF-8".into()))
}

fn player_snapshot_line(line: &[u8], latest: &mut Option<String>) -> Result<(), Error> {
    if !line.iter().all(u8::is_ascii_whitespace) {
        *latest = Some(json_object(line.strip_suffix(b"\n").unwrap_or(line))?);
    }
    Ok(())
}

/// The latest snapshot: complete when the stream ended, unfinished when the deadline came first.
async fn player_explorer_snapshot(
    mut stream: impl futures_util::Stream<Item = Result<bytes::Bytes, Error>> + Unpin,
    deadline: tokio::time::Instant,
) -> Result<LichessAnswer, Error> {
    use futures_util::StreamExt;

    let mut lines = NdjsonLines::new(MAX_JSON_BYTES, "Lichess response is too large");
    let mut latest = None;
    let complete = loop {
        let item = tokio::select! {
            biased;
            _ = tokio::time::sleep_until(deadline), if latest.is_some() => break false,
            item = stream.next() => item,
        };
        let Some(chunk) = item else { break true };
        lines.push(&chunk?, |line| player_snapshot_line(line, &mut latest))?;
    };
    if complete {
        lines.finish(|line| player_snapshot_line(line, &mut latest))?;
    }
    let body =
        latest.ok_or_else(|| Error::InvalidInput("Lichess returned an invalid response".into()))?;
    Ok(LichessAnswer { body, complete })
}

/// Keeps the status of a refused request, so the renderer can tell an unknown account, a rate
/// limit, an expired sign-in and a server failure apart.
fn accepted_status(response: &reqwest::Response, authorization_sent: bool) -> Result<(), Error> {
    if response.status().is_success() {
        return Ok(());
    }
    Err(Error::RemoteHttpRejection(RemoteHttpRejection {
        status: response.status().as_u16(),
        authorization_sent,
    }))
}

async fn authenticated_json(
    handle: &LichessAccountHandle,
    state: &AppState,
    client: &reqwest::Client,
    url: Url,
    mode: AuthenticatedBodyMode,
) -> Result<LichessAnswer, Error> {
    let token = state
        .credentials
        .lichess_token_async(handle.clone())
        .await?;
    let deadline = tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE;
    let response = client.get(url).bearer_auth(token).send().await?;
    authenticated_body(response, mode, deadline).await
}

async fn authenticated_body(
    response: reqwest::Response,
    mode: AuthenticatedBodyMode,
    deadline: tokio::time::Instant,
) -> Result<LichessAnswer, Error> {
    accepted_status(&response, true)?;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_JSON_BYTES as u64)
    {
        return Err(Error::ResourceLimit("Lichess response is too large".into()));
    }
    if matches!(mode, AuthenticatedBodyMode::PlayerExplorer) {
        use futures_util::StreamExt;

        let stream = response
            .bytes_stream()
            .map(|chunk| chunk.map_err(Error::from));
        return player_explorer_snapshot(stream, deadline).await;
    }
    let body = response.bytes().await?;
    if body.len() > MAX_JSON_BYTES {
        return Err(Error::ResourceLimit("Lichess response is too large".into()));
    }
    Ok(LichessAnswer {
        body: json_object(&body)?,
        complete: true,
    })
}

/// How a public request reads HTTP 404.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum PublicNotFound {
    /// 404 is a failure like any other non-2xx status.
    Rejected,
    /// 404 is Lichess's normal "nothing stored for this input" answer and becomes JSON `null`.
    /// The cloud-eval endpoint answers every position outside its cloud this way.
    Absent,
}

fn public_not_found(request: &PublicLichessRequest) -> PublicNotFound {
    match request {
        PublicLichessRequest::CloudEval { .. } => PublicNotFound::Absent,
        PublicLichessRequest::Account { .. }
        | PublicLichessRequest::Game { .. }
        | PublicLichessRequest::Tablebase { .. }
        | PublicLichessRequest::Fide { .. }
        | PublicLichessRequest::FideRatings { .. } => PublicNotFound::Rejected,
    }
}

async fn public_json(
    client: &reqwest::Client,
    url: Url,
    require_json: bool,
    not_found: PublicNotFound,
) -> Result<String, Error> {
    let response = client.get(url).send().await?;
    public_body(response, require_json, not_found).await
}

async fn public_body(
    response: reqwest::Response,
    require_json: bool,
    not_found: PublicNotFound,
) -> Result<String, Error> {
    if not_found == PublicNotFound::Absent && response.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok("null".into());
    }
    accepted_status(&response, false)?;
    if response
        .content_length()
        .is_some_and(|length| length > MAX_JSON_BYTES as u64)
    {
        return Err(Error::ResourceLimit("Lichess response is too large".into()));
    }
    let body = response.bytes().await?;
    if body.len() > MAX_JSON_BYTES {
        return Err(Error::ResourceLimit("Lichess response is too large".into()));
    }
    if require_json {
        serde_json::from_slice::<serde_json::Value>(&body)
            .map_err(|_| Error::InvalidInput("Lichess returned invalid JSON".into()))?;
    }
    String::from_utf8(body.to_vec())
        .map_err(|_| Error::InvalidInput("Lichess returned invalid UTF-8".into()))
}

fn encode_query_pair(key: &str, value: &str) -> String {
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    serializer.append_pair(key, value);
    serializer.finish()
}

#[tauri::command]
#[specta::specta]
pub async fn get_public_lichess_json(
    request: PublicLichessRequest,
    state: tauri::State<'_, AppState>,
) -> Result<String, Error> {
    let not_found = public_not_found(&request);
    let (url, require_json) = public_lichess_url(request)?;
    public_json(&state.json_http_client, url, require_json, not_found).await
}

/// Longest FIDE player ID accepted for the rating history (IDs have at most 10 digits today).
const MAX_FIDE_ID_DIGITS: usize = 12;

fn public_lichess_url(request: PublicLichessRequest) -> Result<(Url, bool), Error> {
    let is_game = matches!(request, PublicLichessRequest::Game { .. });
    let url = match request {
        PublicLichessRequest::Account { username } => {
            let username = lichess_user_segment(&username)?;
            exact_url(
                "https://lichess.org",
                &format!("/api/user/{username}"),
                None,
            )?
        }
        PublicLichessRequest::CloudEval { fen, multi_pv } => {
            if fen.is_empty() || fen.len() > 512 || multi_pv == 0 || multi_pv > 10 {
                return Err(Error::InvalidInput("invalid Lichess cloud request".into()));
            }
            exact_url(
                "https://lichess.org",
                "/api/cloud-eval",
                Some(format!(
                    "{}&multiPv={multi_pv}",
                    encode_query_pair("fen", &fen)
                ))
                .as_deref(),
            )?
        }
        PublicLichessRequest::Game { game_id } => {
            let id = game_id.chars().take(8).collect::<String>();
            if id.len() != 8 || !id.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
                return Err(Error::InvalidInput("invalid Lichess game ID".into()));
            }
            exact_url("https://lichess.org", &format!("/game/export/{id}"), None)?
        }
        PublicLichessRequest::Tablebase { fen } => {
            if fen.is_empty() || fen.len() > 512 {
                return Err(Error::InvalidInput("invalid tablebase FEN".into()));
            }
            exact_url(
                "https://tablebase.lichess.org",
                "/standard",
                Some(encode_query_pair("fen", &fen)).as_deref(),
            )?
        }
        PublicLichessRequest::Fide { query } => {
            if query.is_empty() || query.len() > 100 {
                return Err(Error::InvalidInput("invalid FIDE query".into()));
            }
            if query.bytes().all(|byte| byte.is_ascii_digit()) {
                exact_url(
                    "https://lichess.org",
                    &format!("/api/fide/player/{query}"),
                    None,
                )?
            } else {
                exact_url(
                    "https://lichess.org",
                    "/api/fide/player",
                    Some(encode_query_pair("q", &query)).as_deref(),
                )?
            }
        }
        PublicLichessRequest::FideRatings { player_id } => {
            if player_id.is_empty()
                || player_id.len() > MAX_FIDE_ID_DIGITS
                || !player_id.bytes().all(|byte| byte.is_ascii_digit())
            {
                return Err(Error::InvalidInput("invalid FIDE player ID".into()));
            }
            exact_url(
                "https://lichess.org",
                &format!("/api/fide/player/{player_id}/ratings"),
                None,
            )?
        }
    };
    Ok((url, !is_game))
}

fn normalized_explorer_query(query: &str) -> Result<String, Error> {
    if query.len() > MAX_EXPLORER_QUERY_BYTES {
        return Err(Error::ResourceLimit(
            "Lichess explorer query is too large".into(),
        ));
    }
    let pairs: Vec<_> = url::form_urlencoded::parse(query.as_bytes()).collect();
    if pairs.len() > MAX_EXPLORER_QUERY_PAIRS {
        return Err(Error::ResourceLimit(
            "Lichess explorer query has too many parameters".into(),
        ));
    }
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in pairs {
        serializer.append_pair(&key, &value);
    }
    Ok(serializer.finish())
}

#[tauri::command]
#[specta::specta]
pub async fn get_authenticated_lichess_account(
    handle: LichessAccountHandle,
    state: tauri::State<'_, AppState>,
) -> Result<String, Error> {
    let url = exact_url(ACCOUNT_URL, "/api/account", None)?;
    let body = authenticated_json(
        &handle,
        &state,
        &state.json_http_client,
        url,
        AuthenticatedBodyMode::SingleObject,
    )
    .await?
    .body;
    let value: serde_json::Value = serde_json::from_str(&body)
        .map_err(|_| Error::InvalidInput("Lichess returned invalid JSON".into()))?;
    if value
        .get("id")
        .and_then(serde_json::Value::as_str)
        .filter(|id| !id.is_empty())
        .is_none()
        || value
            .get("username")
            .and_then(serde_json::Value::as_str)
            .filter(|username| !username.is_empty())
            .is_none()
    {
        return Err(Error::InvalidInput(
            "Lichess returned an invalid account".into(),
        ));
    }
    let actual_username = value
        .get("username")
        .and_then(serde_json::Value::as_str)
        .ok_or_else(|| Error::InvalidInput("Lichess returned an invalid account".into()))?;
    let expected_username = state
        .credentials
        .list()?
        .into_iter()
        .find(|account| account.handle == handle)
        .map(|account| account.username)
        .ok_or_else(|| Error::InvalidInput("Lichess account is unavailable".into()))?;
    if !expected_username.eq_ignore_ascii_case(actual_username) {
        return Err(Error::OAuthFailure(
            "Lichess account identity changed".into(),
        ));
    }
    Ok(body)
}

#[tauri::command]
#[specta::specta]
pub async fn get_authenticated_lichess_explorer(
    handle: LichessAccountHandle,
    endpoint: LichessExplorerEndpoint,
    query: String,
    state: tauri::State<'_, AppState>,
) -> Result<LichessAnswer, Error> {
    // The query's size and number of parameters are bounded and it is encoded again; the renderer
    // supplies no host, path or fragment.
    let encoded = normalized_explorer_query(&query)?;
    let url = exact_url(EXPLORER_URL, endpoint.path(), Some(&encoded))?;
    authenticated_json(
        &handle,
        &state,
        &state.json_http_client,
        url,
        endpoint.body_mode(),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::{stream, StreamExt};

    fn finished(body: &str) -> LichessAnswer {
        LichessAnswer {
            body: body.into(),
            complete: true,
        }
    }

    fn unfinished(body: &str) -> LichessAnswer {
        LichessAnswer {
            body: body.into(),
            complete: false,
        }
    }

    #[tokio::test]
    async fn a_request_for_an_account_without_a_token_asks_for_a_new_sign_in() {
        let state = AppState::try_new(std::sync::Arc::new(
            crate::credentials::CredentialManager::new(std::sync::Arc::new(
                crate::credentials::MemoryCredentialStore::default(),
            )),
        ))
        .unwrap();
        let answer = authenticated_json(
            &LichessAccountHandle::new(),
            &state,
            &state.json_http_client,
            Url::parse("http://127.0.0.1:1/").unwrap(),
            AuthenticatedBodyMode::SingleObject,
        )
        .await;
        assert!(matches!(answer, Err(Error::OAuthFailure(_))), "{answer:?}");
    }

    #[test]
    fn only_the_player_explorer_reads_ndjson_snapshots() {
        assert_eq!(
            LichessExplorerEndpoint::Player.body_mode(),
            AuthenticatedBodyMode::PlayerExplorer
        );
        for endpoint in [
            LichessExplorerEndpoint::Lichess,
            LichessExplorerEndpoint::Masters,
        ] {
            assert_eq!(endpoint.body_mode(), AuthenticatedBodyMode::SingleObject);
        }
    }

    #[tokio::test]
    async fn authenticated_player_body_returns_latest_snapshot(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let response = reqwest::Response::from(
            tauri::http::Response::builder()
                .status(200)
                .body("{\"white\":1}\n\n{\"white\":2}\n")?,
        );
        let snapshot = authenticated_body(
            response,
            AuthenticatedBodyMode::PlayerExplorer,
            tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE,
        )
        .await?;
        assert_eq!(snapshot, finished(r#"{"white":2}"#));
        Ok(())
    }

    #[tokio::test]
    async fn a_single_object_body_is_complete() -> Result<(), Box<dyn std::error::Error>> {
        let response = reqwest::Response::from(
            tauri::http::Response::builder()
                .status(200)
                .body("{\"white\":1}")?,
        );
        let answer = authenticated_body(
            response,
            AuthenticatedBodyMode::SingleObject,
            tokio::time::Instant::now(),
        )
        .await?;
        assert_eq!(answer, finished(r#"{"white":1}"#));
        Ok(())
    }

    #[tokio::test]
    async fn authenticated_single_object_body_rejects_ndjson(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let response = reqwest::Response::from(
            tauri::http::Response::builder()
                .status(200)
                .body("{\"white\":1}\n\n{\"white\":2}\n")?,
        );
        let result = authenticated_body(
            response,
            AuthenticatedBodyMode::SingleObject,
            tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE,
        )
        .await;
        assert!(matches!(
            result,
            Err(Error::InvalidInput(message)) if message == "Lichess returned invalid JSON"
        ));
        Ok(())
    }

    #[test]
    fn only_the_cloud_eval_request_reads_not_found_as_absent() {
        assert_eq!(
            public_not_found(&PublicLichessRequest::CloudEval {
                fen: "8/8/8/8/8/8/8/K6k w - - 0 1".into(),
                multi_pv: 1,
            }),
            PublicNotFound::Absent
        );
        for request in [
            PublicLichessRequest::Account {
                username: "user".into(),
            },
            PublicLichessRequest::Game {
                game_id: "abcdefgh".into(),
            },
            PublicLichessRequest::Tablebase {
                fen: "8/8/8/8/8/8/8/K6k w - - 0 1".into(),
            },
            PublicLichessRequest::Fide {
                query: "Carlsen".into(),
            },
            PublicLichessRequest::FideRatings {
                player_id: "1503014".into(),
            },
        ] {
            assert_eq!(public_not_found(&request), PublicNotFound::Rejected);
        }
    }

    #[tokio::test]
    async fn public_body_reads_not_found_as_absent_only_when_asked(
    ) -> Result<(), Box<dyn std::error::Error>> {
        let not_found = || -> Result<reqwest::Response, Box<dyn std::error::Error>> {
            Ok(reqwest::Response::from(
                tauri::http::Response::builder()
                    .status(404)
                    .body(r#"{"error":"No cloud evaluation available for that position"}"#)?,
            ))
        };
        assert_eq!(
            public_body(not_found()?, true, PublicNotFound::Absent).await?,
            "null"
        );
        assert!(matches!(
            public_body(not_found()?, true, PublicNotFound::Rejected).await,
            Err(Error::RemoteHttpRejection(RemoteHttpRejection {
                status: 404,
                authorization_sent: false,
            }))
        ));
        for status in [429, 500, 503] {
            let response = reqwest::Response::from(
                tauri::http::Response::builder().status(status).body("{}")?,
            );
            assert!(matches!(
                public_body(response, true, PublicNotFound::Absent).await,
                Err(Error::RemoteHttpRejection(RemoteHttpRejection {
                    status: rejected,
                    authorization_sent: false,
                })) if rejected == status
            ));
        }
        let found = reqwest::Response::from(
            tauri::http::Response::builder()
                .status(200)
                .body(r#"{"pvs":[]}"#)?,
        );
        assert_eq!(
            public_body(found, true, PublicNotFound::Absent).await?,
            r#"{"pvs":[]}"#
        );
        Ok(())
    }

    #[tokio::test]
    async fn authenticated_body_rejects_unsuccessful_status_in_both_modes(
    ) -> Result<(), Box<dyn std::error::Error>> {
        for mode in [
            AuthenticatedBodyMode::PlayerExplorer,
            AuthenticatedBodyMode::SingleObject,
        ] {
            for status in [401, 429] {
                let response = reqwest::Response::from(
                    tauri::http::Response::builder()
                        .status(status)
                        .body("{\"white\":1}\n\n{\"white\":2}\n")?,
                );
                let result = authenticated_body(
                    response,
                    mode,
                    tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE,
                )
                .await;
                assert!(matches!(
                    result,
                    Err(Error::RemoteHttpRejection(RemoteHttpRejection {
                        status: rejected,
                        authorization_sent: true,
                    })) if rejected == status
                ));
            }
        }
        Ok(())
    }

    #[tokio::test]
    async fn an_unreachable_service_is_a_network_failure_without_the_address(
    ) -> Result<(), Box<dyn std::error::Error>> {
        // A bound port that is closed again refuses the connection.
        let port = std::net::TcpListener::bind("127.0.0.1:0")?
            .local_addr()?
            .port();
        let client = reqwest::Client::builder().no_proxy().build()?;
        let url = Url::parse(&format!("http://127.0.0.1:{port}/api/user/secret_name"))?;
        let error = public_json(&client, url, true, PublicNotFound::Rejected)
            .await
            .unwrap_err();
        assert_eq!(error.category(), crate::error::ErrorCategory::Network);
        assert_eq!(error.renderer_payload().message, "network failure");
        assert!(!error.diagnostic().contains("secret_name"), "{error:?}");
        Ok(())
    }

    #[tokio::test]
    async fn player_keeps_latest_snapshot_across_chunks_and_blank_keep_alive() -> Result<(), Error>
    {
        let chunks: &[&[u8]] = &[
            b"{\"white\":",
            b"1}\n \t\r\n{ \"white\": 2, ",
            b"\"moves\": [] }\n",
        ];
        let stream = stream::iter(
            chunks
                .iter()
                .map(|chunk| Ok(bytes::Bytes::copy_from_slice(chunk))),
        );
        let snapshot = player_explorer_snapshot(
            stream,
            tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE,
        )
        .await?;
        assert_eq!(snapshot, finished(r#"{ "white": 2, "moves": [] }"#));
        Ok(())
    }

    #[tokio::test]
    async fn player_returns_unterminated_final_snapshot() -> Result<(), Error> {
        let stream = stream::iter([
            Ok(bytes::Bytes::from_static(b"{\"white\":1}\n")),
            Ok(bytes::Bytes::from_static(b"{\"white\":")),
            Ok(bytes::Bytes::from_static(b"2}")),
        ]);
        let snapshot = player_explorer_snapshot(
            stream,
            tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE,
        )
        .await?;
        assert_eq!(snapshot, finished(r#"{"white":2}"#));
        Ok(())
    }

    #[tokio::test]
    async fn player_rejects_non_objects_invalid_json_and_invalid_utf8() {
        for (line, message) in [
            (b"[]\n".as_slice(), "Lichess returned an invalid response"),
            (b"null", "Lichess returned an invalid response"),
            (b"{\n", "Lichess returned invalid JSON"),
            (b"{\"name\":\"\xff\"}\n", "Lichess returned invalid JSON"),
        ] {
            let stream = stream::iter([
                Ok(bytes::Bytes::from_static(b"{}\n")),
                Ok(bytes::Bytes::from_static(line)),
            ]);
            let result = player_explorer_snapshot(
                stream,
                tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE,
            )
            .await;
            assert!(matches!(result, Err(Error::InvalidInput(actual)) if actual == message));
        }
    }

    #[tokio::test]
    async fn player_rejects_streams_without_snapshots() {
        for body in [b"\n \t\r\n  ".as_slice(), b""] {
            let result = player_explorer_snapshot(
                stream::iter([Ok(bytes::Bytes::from_static(body))]),
                tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE,
            )
            .await;
            assert!(matches!(
                result,
                Err(Error::InvalidInput(message)) if message == "Lichess returned an invalid response"
            ));
        }
    }

    #[tokio::test]
    async fn player_rejects_lines_over_the_bound_across_chunks() {
        let stream = stream::iter([
            Ok(bytes::Bytes::from(vec![b' '; MAX_JSON_BYTES])),
            Ok(bytes::Bytes::from_static(b"\n")),
        ]);
        let result = player_explorer_snapshot(
            stream,
            tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE,
        )
        .await;
        assert!(matches!(
            result,
            Err(Error::ResourceLimit(message)) if message == "Lichess response is too large"
        ));
    }

    #[tokio::test]
    async fn player_propagates_stream_failure_after_a_snapshot() {
        let stream = stream::iter([
            Ok(bytes::Bytes::from_static(b"{}\n")),
            Err(Error::NetworkTimeout("test".into())),
        ]);
        let result = player_explorer_snapshot(
            stream,
            tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE,
        )
        .await;
        assert!(matches!(
            result,
            Err(Error::NetworkTimeout(message)) if message == "test"
        ));
    }

    #[tokio::test(start_paused = true)]
    async fn player_returns_current_snapshot_at_deadline() -> Result<(), Error> {
        let stream = stream::iter([Ok(bytes::Bytes::from_static(b"{\"white\":1}\n"))])
            .chain(stream::pending());
        let deadline = tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE;
        let snapshot = player_explorer_snapshot(stream, deadline).await?;
        assert_eq!(snapshot, unfinished(r#"{"white":1}"#));
        assert_eq!(tokio::time::Instant::now(), deadline);
        Ok(())
    }

    #[tokio::test(start_paused = true)]
    async fn player_stream_that_ends_before_the_deadline_is_complete() -> Result<(), Error> {
        let deadline = tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE;
        let stream = Box::pin(
            stream::iter([Ok(bytes::Bytes::from_static(b"{\"white\":1}\n"))]).chain(stream::once(
                async move {
                    tokio::time::sleep_until(deadline - Duration::from_secs(1)).await;
                    Ok(bytes::Bytes::from_static(b"{\"white\":2}\n"))
                },
            )),
        );
        let snapshot = player_explorer_snapshot(stream, deadline).await?;
        assert_eq!(snapshot, finished(r#"{"white":2}"#));
        Ok(())
    }

    #[tokio::test(start_paused = true)]
    async fn player_discards_incomplete_snapshot_at_deadline() -> Result<(), Error> {
        let stream = stream::iter([Ok(bytes::Bytes::from_static(b"{\"white\":1}\n{\"white\":"))])
            .chain(stream::pending());
        let deadline = tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE;
        let snapshot = player_explorer_snapshot(stream, deadline).await?;
        assert_eq!(snapshot, unfinished(r#"{"white":1}"#));
        assert_eq!(tokio::time::Instant::now(), deadline);
        Ok(())
    }

    #[tokio::test(start_paused = true)]
    async fn player_keeps_waiting_after_deadline_without_a_snapshot() {
        let deadline = tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE;
        let result = tokio::time::timeout_at(
            deadline + Duration::from_millis(1),
            player_explorer_snapshot(stream::pending(), deadline),
        )
        .await;
        assert!(result.is_err());
    }

    #[tokio::test(start_paused = true)]
    async fn player_accepts_first_snapshot_after_deadline() -> Result<(), Error> {
        let deadline = tokio::time::Instant::now() + PLAYER_EXPLORER_DEADLINE;
        let stream = Box::pin(
            stream::once(async move {
                tokio::time::sleep_until(deadline + Duration::from_secs(1)).await;
                Ok(bytes::Bytes::from_static(b"{\"white\":1}\n"))
            })
            .chain(stream::pending()),
        );
        let snapshot = player_explorer_snapshot(stream, deadline).await?;
        assert_eq!(snapshot, unfinished(r#"{"white":1}"#));
        assert!(tokio::time::Instant::now() > deadline);
        Ok(())
    }

    #[tokio::test]
    async fn coverage_preserves_partial_lines_across_chunks_and_parses_unterminated_final_line(
    ) -> Result<(), Box<dyn std::error::Error>> {
        struct ChunkedCoverageTransport;

        #[async_trait::async_trait]
        impl crate::infra::net::DownloadTransport for ChunkedCoverageTransport {
            async fn request(
                &self,
                _: &str,
                headers: reqwest::header::HeaderMap,
            ) -> Result<crate::infra::net::DownloadResponse, Error> {
                assert_eq!(headers[reqwest::header::ACCEPT], "application/x-ndjson");
                assert_eq!(
                    headers[reqwest::header::AUTHORIZATION],
                    "Bearer fixture-token"
                );
                let chunks: &[&[u8]] = &[
                    br#"{"id":"Corr"#,
                    br#"esp1","rated":true,"perf":"correspondence","status":"star"#,
                    b"ted\",\"createdAt\":100}\n{\"id\":\"Blit",
                    br#"z001","rated":true,"perf":"blitz","status":"mate","createdAt":"#,
                    b"200}",
                ];
                Ok(crate::infra::net::DownloadResponse {
                    status: 200,
                    headers: reqwest::header::HeaderMap::new(),
                    content_length: Some(chunks.iter().map(|chunk| chunk.len() as u64).sum()),
                    stream: Box::pin(futures_util::stream::iter(
                        chunks
                            .iter()
                            .map(|chunk| Ok(bytes::Bytes::copy_from_slice(chunk)))
                            .collect::<Vec<_>>(),
                    )),
                })
            }
        }

        let holds = read_coverage(
            Url::parse("https://lichess.org/api/games/user/player")?,
            Some("fixture-token"),
            &ChunkedCoverageTransport,
            &tokio_util::sync::CancellationToken::new(),
            None,
        )
        .await?
        .holds;
        assert_eq!(
            holds,
            vec![
                CoverageHold {
                    id: "Corresp1".into(),
                    created_at_ms: 100,
                    ongoing: true,
                },
                CoverageHold {
                    id: "Blitz001".into(),
                    created_at_ms: 200,
                    ongoing: false,
                },
            ]
        );
        Ok(())
    }

    #[test]
    fn coverage_eligibility_uses_the_export_perf_set_and_status() {
        for perf in ACCOUNT_EXPORT_PERFS
            .iter()
            .copied()
            .chain(["chess960", "atomic"])
        {
            for rated in [false, true] {
                for status in [
                    "created",
                    "started",
                    "mate",
                    "outoftime",
                    "resign",
                    "aborted",
                    "noStart",
                ] {
                    let line = serde_json::json!({"id":"AbCd1234", "rated":rated, "perf":perf, "status":status, "createdAt":100, "lastMoveAt":1});
                    let mut holds = Vec::new();
                    coverage_line(line.to_string().as_bytes(), &mut holds).unwrap();
                    let eligible = rated
                        && ACCOUNT_EXPORT_PERFS.contains(&perf)
                        && !matches!(status, "aborted" | "noStart");
                    assert_eq!(holds.len(), usize::from(eligible), "{line}");
                    if eligible {
                        assert_eq!(holds[0].created_at_ms, 100);
                        assert_eq!(holds[0].ongoing, matches!(status, "created" | "started"));
                    }
                }
            }
        }
    }

    #[test]
    fn coverage_rejects_bad_lines_missing_fields_and_invalid_identity() {
        let valid = serde_json::json!({"id":"AbCd1234", "rated":true, "perf":"blitz", "status":"mate", "createdAt":100});
        for field in ["id", "rated", "perf", "status", "createdAt"] {
            let mut line = valid.clone();
            line.as_object_mut().unwrap().remove(field);
            assert!(matches!(
                coverage_line(line.to_string().as_bytes(), &mut vec![]),
                Err(Error::InvalidInput(_))
            ));
        }
        for line in [b"not-json".as_slice(), b"{", b"null", b"\xff"] {
            let error = coverage_line(line, &mut vec![]).unwrap_err();
            assert!(
                matches!(error, Error::InvalidInput(ref message) if message == "Lichess returned invalid coverage data")
            );
        }
        for (field, value) in [
            ("id", serde_json::json!("bad")),
            ("createdAt", serde_json::json!(-1)),
            ("lastMoveAt", serde_json::json!(0)),
            ("lastMoveAt", serde_json::json!(-1)),
        ] {
            let mut line = valid.clone();
            line[field] = value;
            assert!(coverage_line(line.to_string().as_bytes(), &mut vec![]).is_err());
        }
    }

    struct ProbeTransport {
        chunks: Vec<Vec<u8>>,
        content_length: Option<u64>,
        fail_after_body: bool,
        requests: std::sync::Mutex<Vec<(String, reqwest::header::HeaderMap)>>,
    }

    impl ProbeTransport {
        fn new(body: Vec<u8>) -> Self {
            let content_length = Some(body.len() as u64);
            Self::chunks(vec![body], content_length)
        }

        fn chunks(chunks: Vec<Vec<u8>>, content_length: Option<u64>) -> Self {
            Self {
                chunks,
                content_length,
                fail_after_body: false,
                requests: std::sync::Mutex::new(Vec::new()),
            }
        }
    }

    #[async_trait::async_trait]
    impl crate::infra::net::DownloadTransport for ProbeTransport {
        async fn request(
            &self,
            url: &str,
            headers: reqwest::header::HeaderMap,
        ) -> Result<crate::infra::net::DownloadResponse, Error> {
            self.requests
                .lock()
                .unwrap()
                .push((url.to_string(), headers));
            let mut chunks: Vec<Result<bytes::Bytes, Error>> = self
                .chunks
                .iter()
                .cloned()
                .map(|chunk| Ok(bytes::Bytes::from(chunk)))
                .collect();
            if self.fail_after_body {
                chunks.push(Err(Error::InvalidInput("stream cut".into())));
            }
            Ok(crate::infra::net::DownloadResponse {
                status: 200,
                headers: reqwest::header::HeaderMap::new(),
                content_length: self.content_length,
                stream: Box::pin(futures_util::stream::iter(chunks)),
            })
        }
    }

    async fn probe_body(body: Vec<u8>, max_games: usize) -> Result<CoverageProbe, Error> {
        read_coverage(
            Url::parse("https://lichess.org/api/games/user/player").unwrap(),
            Some("fixture-token"),
            &ProbeTransport::new(body),
            &tokio_util::sync::CancellationToken::new(),
            Some(max_games),
        )
        .await
    }

    #[tokio::test]
    async fn probe_counts_terminated_objects_and_stops_at_the_chunk_bound() -> Result<(), Error> {
        let (body, last) = coverage_objects(LICHESS_CHUNK_GAMES, false);
        let probe = probe_body(body, LICHESS_CHUNK_GAMES).await?;
        assert_eq!(probe.counted, LICHESS_CHUNK_GAMES);
        assert_eq!(probe.last_created_at_ms, Some(last));
        assert_eq!(probe.max_exportable_last_move_at_ms, Some(last - 1));
        assert_eq!(
            probe.listed_ids.as_ref().map(HashSet::len),
            Some(LICHESS_CHUNK_GAMES)
        );
        assert_eq!(probe.holds.len(), LICHESS_CHUNK_GAMES - 1);
        assert_eq!(
            coverage_until_ms(
                probe.max_exportable_last_move_at_ms,
                probe.last_created_at_ms,
                Some(50)
            )?,
            last
        );
        Ok(())
    }

    #[tokio::test]
    async fn probe_ignores_objects_past_the_chunk_bound_in_the_same_buffer() -> Result<(), Error> {
        let (mut body, bound_last) = coverage_objects(LICHESS_CHUNK_GAMES, false);
        let extra = coverage_object("zzzzzzzz", true, bound_last + 50_000);
        body.extend_from_slice(extra.as_bytes());
        body.push(b'\n');
        let probe = probe_body(body, LICHESS_CHUNK_GAMES).await?;
        assert_eq!(probe.counted, LICHESS_CHUNK_GAMES);
        assert_eq!(probe.last_created_at_ms, Some(bound_last));
        assert_eq!(probe.max_exportable_last_move_at_ms, Some(bound_last - 1));
        assert_eq!(probe.holds.len(), LICHESS_CHUNK_GAMES - 1);
        Ok(())
    }

    #[tokio::test]
    async fn probe_final_window_counts_fewer_than_the_bound_and_empty_leftover_is_not_an_object(
    ) -> Result<(), Error> {
        let (body, last) = coverage_objects(3, true);
        let probe = probe_body(body, LICHESS_CHUNK_GAMES).await?;
        assert_eq!(probe.counted, 3);
        assert_eq!(probe.last_created_at_ms, Some(last));
        assert_eq!(probe.max_exportable_last_move_at_ms, Some(last));
        assert_eq!(probe.holds.len(), 3);
        assert_eq!(
            coverage_until_ms(
                probe.max_exportable_last_move_at_ms,
                probe.last_created_at_ms,
                Some(50)
            )?,
            last + 1
        );

        let empty = probe_body(Vec::new(), LICHESS_CHUNK_GAMES).await?;
        assert_eq!(empty.counted, 0);
        assert_eq!(empty.last_created_at_ms, None);
        assert_eq!(empty.max_exportable_last_move_at_ms, None);
        assert_eq!(empty.listed_ids.as_ref().map(HashSet::len), Some(0));
        assert_eq!(
            coverage_until_ms(
                empty.max_exportable_last_move_at_ms,
                empty.last_created_at_ms,
                Some(50)
            )?,
            50
        );
        Ok(())
    }

    #[tokio::test]
    async fn probe_rejects_a_stream_error_after_a_short_window() {
        let (body, _) = coverage_objects(3, true);
        let transport = ProbeTransport {
            fail_after_body: true,
            ..ProbeTransport::new(body)
        };
        let error = read_coverage(
            Url::parse("https://lichess.org/api/games/user/player").unwrap(),
            Some("fixture-token"),
            &transport,
            &tokio_util::sync::CancellationToken::new(),
            Some(LICHESS_CHUNK_GAMES),
        )
        .await
        .unwrap_err();
        assert!(matches!(error, Error::InvalidInput(message) if message == "stream cut"));
    }

    #[tokio::test]
    async fn probe_rejects_a_short_window_whose_content_length_exceeds_the_body() {
        let (body, _) = coverage_objects(3, true);
        let transport = ProbeTransport {
            content_length: Some(body.len() as u64 + 40),
            ..ProbeTransport::new(body)
        };
        let error = read_coverage(
            Url::parse("https://lichess.org/api/games/user/player").unwrap(),
            Some("fixture-token"),
            &transport,
            &tokio_util::sync::CancellationToken::new(),
            Some(LICHESS_CHUNK_GAMES),
        )
        .await
        .unwrap_err();
        assert!(
            matches!(error, Error::InvalidInput(message) if message == "Actual downloaded size mismatch")
        );
    }

    #[tokio::test]
    async fn probe_bounded_success_keeps_u_from_object_n_when_the_chunk_tails_into_n_plus_one(
    ) -> Result<(), Error> {
        let (prefix, last) = coverage_objects(LICHESS_CHUNK_GAMES, false);
        let mut chunk = prefix;
        chunk.extend_from_slice(
            br#"{"id":"tailtail","rated":true,"perf":"blitz","status":"mate","createdAt":"#,
        );
        let full_len = chunk.len() as u64 + 20;
        let probe = read_coverage(
            Url::parse("https://lichess.org/api/games/user/player").unwrap(),
            Some("fixture-token"),
            &ProbeTransport::chunks(vec![chunk], Some(full_len)),
            &tokio_util::sync::CancellationToken::new(),
            Some(LICHESS_CHUNK_GAMES),
        )
        .await?;
        assert_eq!(probe.counted, LICHESS_CHUNK_GAMES);
        assert_eq!(probe.last_created_at_ms, Some(last));
        assert_eq!(probe.max_exportable_last_move_at_ms, Some(last - 1));
        Ok(())
    }

    #[tokio::test]
    async fn probe_until_covers_a_last_game_that_ends_after_it_starts() -> Result<(), Error> {
        let created_at = 1_792_296_915_875;
        let last_move_at = 1_792_297_630_544;
        let body = format!(
            "{}\n",
            coverage_object_at("OKdhe74m", true, created_at, last_move_at)
        );
        let probe = probe_body(body.into_bytes(), LICHESS_CHUNK_GAMES).await?;
        assert_eq!(probe.last_created_at_ms, Some(created_at));
        assert_eq!(probe.max_exportable_last_move_at_ms, Some(last_move_at));
        assert_eq!(
            coverage_until_ms(
                probe.max_exportable_last_move_at_ms,
                probe.last_created_at_ms,
                Some(50)
            )?,
            last_move_at + 1
        );
        Ok(())
    }

    #[tokio::test]
    async fn probe_until_uses_the_latest_last_move_not_the_last_listed_created_at(
    ) -> Result<(), Error> {
        let body = [
            coverage_object_at("earlyend", true, 1_000, 9_000),
            coverage_object_at("lastlist", true, 2_000, 2_500),
        ]
        .join("\n");
        let probe = probe_body(format!("{body}\n").into_bytes(), LICHESS_CHUNK_GAMES).await?;
        assert_eq!(probe.last_created_at_ms, Some(2_000));
        assert_eq!(probe.max_exportable_last_move_at_ms, Some(9_000));
        assert_eq!(
            coverage_until_ms(
                probe.max_exportable_last_move_at_ms,
                probe.last_created_at_ms,
                Some(50)
            )?,
            9_001
        );
        Ok(())
    }

    #[tokio::test]
    async fn probe_missing_last_move_falls_back_to_created_at() -> Result<(), Error> {
        let line =
            br#"{"id":"AbCd1234","rated":true,"perf":"blitz","status":"mate","createdAt":100}"#;
        let probe = probe_body([line.as_slice(), b"\n"].concat(), LICHESS_CHUNK_GAMES).await?;
        assert_eq!(probe.last_created_at_ms, Some(100));
        assert_eq!(probe.max_exportable_last_move_at_ms, Some(100));
        assert_eq!(
            coverage_until_ms(
                probe.max_exportable_last_move_at_ms,
                probe.last_created_at_ms,
                None
            )?,
            101
        );
        Ok(())
    }

    #[tokio::test]
    async fn probe_until_ignores_ongoing_correspondence_last_move() -> Result<(), Error> {
        let body = [
            coverage_object_fields(
                "corres01",
                true,
                "correspondence",
                "started",
                1_000,
                9_999_999_999,
            ),
            coverage_object_at("finish01", true, 2_000, 3_000),
            coverage_object_at("finish02", true, 2_500, 4_000),
        ]
        .join("\n");
        let probe = probe_body(format!("{body}\n").into_bytes(), LICHESS_CHUNK_GAMES).await?;
        assert_eq!(probe.last_created_at_ms, Some(2_500));
        assert_eq!(probe.max_exportable_last_move_at_ms, Some(4_000));
        assert_eq!(probe.listed_ids.as_ref().map(HashSet::len), Some(3));
        assert_eq!(probe.holds.len(), 3);
        assert!(probe.holds[0].ongoing);
        assert_eq!(
            coverage_until_ms(
                probe.max_exportable_last_move_at_ms,
                probe.last_created_at_ms,
                Some(50)
            )?,
            4_001
        );
        Ok(())
    }

    #[tokio::test]
    async fn probe_until_clamps_last_move_before_created_at() -> Result<(), Error> {
        let body = format!("{}\n", coverage_object_at("clamp001", true, 5_000, 1_000));
        let probe = probe_body(body.into_bytes(), LICHESS_CHUNK_GAMES).await?;
        assert_eq!(probe.last_created_at_ms, Some(5_000));
        assert_eq!(probe.max_exportable_last_move_at_ms, Some(5_000));
        assert_eq!(
            coverage_until_ms(
                probe.max_exportable_last_move_at_ms,
                probe.last_created_at_ms,
                Some(50)
            )?,
            5_001
        );
        Ok(())
    }

    #[tokio::test]
    async fn probe_until_falls_back_to_last_created_at_when_only_ongoing() -> Result<(), Error> {
        let body = format!(
            "{}\n",
            coverage_object_fields(
                "ongoing1",
                true,
                "correspondence",
                "started",
                2_000,
                9_999_999_999,
            )
        );
        let probe = probe_body(body.into_bytes(), LICHESS_CHUNK_GAMES).await?;
        assert_eq!(probe.last_created_at_ms, Some(2_000));
        assert_eq!(probe.max_exportable_last_move_at_ms, None);
        assert_eq!(
            coverage_until_ms(
                probe.max_exportable_last_move_at_ms,
                probe.last_created_at_ms,
                Some(50)
            )?,
            2_001
        );
        Ok(())
    }

    #[test]
    fn coverage_until_rejects_last_move_at_at_i64_max() {
        let error = coverage_until_ms(Some(i64::MAX), None, Some(1)).unwrap_err();
        assert!(
            matches!(error, Error::InvalidInput(message) if message == "Lichess returned invalid coverage data")
        );
    }

    #[test]
    fn coverage_holds_stop_at_the_named_bound() {
        let hold = CoverageHold {
            id: "AbCd1234".into(),
            created_at_ms: 100,
            ongoing: true,
        };
        let mut holds = vec![hold; MAX_COVERAGE_HOLDS - 1];
        let line =
            br#"{"id":"AbCd1234","rated":true,"perf":"blitz","status":"started","createdAt":100}"#;
        coverage_line(line, &mut holds).unwrap();
        assert_eq!(holds.len(), MAX_COVERAGE_HOLDS);
        assert!(matches!(
            coverage_line(line, &mut holds),
            Err(Error::ResourceLimit(_))
        ));
        assert_eq!(holds.len(), MAX_COVERAGE_HOLDS);
    }

    #[test]
    fn json_and_oauth_requests_reuse_the_app_state_client() {
        let state = AppState::default();
        let services = crate::oauth::ProdOAuthServices::new(state.json_http_client.clone());
        assert!(services.shares_http_client(&state.json_http_client));
    }

    #[test]
    fn endpoints_are_fixed_to_https_lichess_origins() {
        let account = exact_url(ACCOUNT_URL, "/api/account", None).unwrap();
        assert_eq!(account.as_str(), ACCOUNT_URL);
        for endpoint in [
            LichessExplorerEndpoint::Lichess,
            LichessExplorerEndpoint::Masters,
            LichessExplorerEndpoint::Player,
        ] {
            let url = exact_url(
                EXPLORER_URL,
                endpoint.path(),
                Some("fen=a%20b&player=x%26y"),
            )
            .unwrap();
            assert_eq!(url.scheme(), "https");
            assert_eq!(url.host_str(), Some("explorer.lichess.org"));
            assert_eq!(url.path(), endpoint.path());
            assert_eq!(url.query(), Some("fen=a%20b&player=x%26y"));
        }
    }

    #[test]
    fn public_account_url_preserves_one_validated_username_segment() {
        let (url, require_json) = public_lichess_url(PublicLichessRequest::Account {
            username: "  Valid_user-2  ".into(),
        })
        .unwrap();
        assert_eq!(url.as_str(), "https://lichess.org/api/user/Valid_user-2");
        assert!(require_json);
    }

    #[test]
    fn public_account_url_rejects_traversal_and_invalid_usernames() {
        for username in [
            "../account",
            "/account",
            "a/b",
            "%2e%2e",
            ".",
            "..",
            "%",
            "",
            "a",
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "üser",
        ] {
            assert!(
                public_lichess_url(PublicLichessRequest::Account {
                    username: username.into(),
                })
                .is_err(),
                "{username}"
            );
        }
    }

    #[test]
    fn public_lichess_url_covers_fixed_endpoints_and_rejects_invalid_payloads() {
        let (cloud, _) = public_lichess_url(PublicLichessRequest::CloudEval {
            fen: "8/8/8/8/8/8/8/K6k w - - 0 1".into(),
            multi_pv: 1,
        })
        .unwrap();
        assert_eq!(cloud.host_str(), Some("lichess.org"));
        assert_eq!(cloud.path(), "/api/cloud-eval");

        let (game, require_json) = public_lichess_url(PublicLichessRequest::Game {
            game_id: "abcdefgh".into(),
        })
        .unwrap();
        assert_eq!(game.path(), "/game/export/abcdefgh");
        assert!(!require_json);

        let (tablebase, _) = public_lichess_url(PublicLichessRequest::Tablebase {
            fen: "8/8/8/8/8/8/8/K6k w - - 0 1".into(),
        })
        .unwrap();
        assert_eq!(tablebase.host_str(), Some("tablebase.lichess.org"));

        let (fide_id, _) = public_lichess_url(PublicLichessRequest::Fide {
            query: "150301310".into(),
        })
        .unwrap();
        assert_eq!(fide_id.path(), "/api/fide/player/150301310");
        let (fide_name, _) = public_lichess_url(PublicLichessRequest::Fide {
            query: "Carlsen".into(),
        })
        .unwrap();
        assert_eq!(fide_name.path(), "/api/fide/player");

        assert!(public_lichess_url(PublicLichessRequest::CloudEval {
            fen: String::new(),
            multi_pv: 1,
        })
        .is_err());
        assert!(public_lichess_url(PublicLichessRequest::Game {
            game_id: "short".into(),
        })
        .is_err());
        assert!(
            public_lichess_url(PublicLichessRequest::Tablebase { fen: String::new() }).is_err()
        );
        assert!(public_lichess_url(PublicLichessRequest::Fide {
            query: String::new(),
        })
        .is_err());
    }

    #[test]
    fn fide_ratings_url_takes_only_a_digit_id() {
        let (url, require_json) = public_lichess_url(PublicLichessRequest::FideRatings {
            player_id: "1503014".into(),
        })
        .unwrap();
        assert_eq!(url.host_str(), Some("lichess.org"));
        assert_eq!(url.path(), "/api/fide/player/1503014/ratings");
        assert_eq!(url.query(), None);
        assert!(require_json);
        for bad in ["", "1234567890123", "15030a4", "1503014/../x", " 1503014"] {
            assert!(
                matches!(
                    public_lichess_url(PublicLichessRequest::FideRatings {
                        player_id: bad.into(),
                    }),
                    Err(Error::InvalidInput(_))
                ),
                "{bad:?} must be refused"
            );
        }
    }

    #[test]
    fn exact_url_rejects_non_https_and_userinfo() {
        assert!(exact_url("http://lichess.org", "/api/account", None).is_err());
        assert!(exact_url("https://user:pass@lichess.org", "/api/account", None).is_err());
        assert!(exact_url("https://lichess.org/#frag", "/api/account", None).is_err());
    }

    #[test]
    fn exact_url_pins_tablebase_host() {
        let url = exact_url(
            "https://tablebase.lichess.org",
            "/standard",
            Some("fen=8%2F8%2F8%2F8%2F8%2F8%2F8%2FK6k"),
        )
        .unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("tablebase.lichess.org"));
        assert_eq!(url.port_or_known_default(), Some(443));
        assert_eq!(url.path(), "/standard");
    }

    #[test]
    fn explorer_query_has_byte_and_pair_limits_before_url_construction() {
        assert!(normalized_explorer_query(&"x".repeat(MAX_EXPLORER_QUERY_BYTES + 1)).is_err());
        let too_many_pairs = (0..=MAX_EXPLORER_QUERY_PAIRS)
            .map(|index| format!("k{index}=v"))
            .collect::<Vec<_>>()
            .join("&");
        assert!(normalized_explorer_query(&too_many_pairs).is_err());
    }
}
