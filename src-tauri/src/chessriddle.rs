//! Native ChessRiddle connection. The bounded owner queue is the only token consumer.

use crate::{
    chessriddle_training::{
        self as training,
        history::{self, AccountPeriod, AttemptReview, StoredAnswer},
        runs::{self, RunFeedback, RunPlan, RunPosition, RunStart, RunSubmission, TrainingRun},
        CoordinatesSaved, CoordinatesSubmission, TrainingClassification, TrainingClassifyRequest,
        TrainingHintRequest, TrainingNextRequest, TrainingOpening, TrainingPuzzle,
        TrainingSettings, TrainingSettingsChange, TrainingSource, TrainingSubmission,
        TrainingVerdict,
    },
    credentials::{ChessRiddleAccountHandle, ChessRiddleAccountMetadata, ChessRiddleCredentials},
    infra::{
        blocking::BLOCKING_GATEWAY,
        path_authority::AppDataDir,
        sign_in_attempts::{AttemptError, SignInAttempts, SignInKind, WaitingSignIn},
        sign_in_link::{sign_in_opener, BrowserOpener},
        token_session::{
            Bearer, BearerError, IssuedTokens, RefreshError, TokenAuthority, TokenSession,
        },
    },
    library_sync::wire::{
        self as library_wire, LibraryContentOutcome, LibraryDeleteOutcome, LibraryFileKind,
        LibraryListOutcome, LibraryPrecondition, LibraryPutOutcome, LibraryRequestError,
        LIBRARY_LIST_MAX_RESPONSE_BYTES,
    },
    oauth_pkce::{self, AttemptRegistry, CodeGrant, OAuthProvider},
};
use oauth2::TokenResponse;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{
    sync::{mpsc, oneshot},
    task::{JoinError, JoinSet},
};
use tokio_util::sync::CancellationToken;

pub(crate) const API_ORIGIN: &str = "https://chessriddle.com";
pub(crate) const FEEDBACK_URL: &str = "https://chessriddle.com/api/v1/feedback";
// Kill switch for the connection in release builds (d-20261109-12). Setting it false in a patch
// release hides the connection again; `.dev` builds always have it.
pub(crate) const RELEASE_AVAILABLE: bool = true;
const DEV_API_ORIGIN: Option<&str> = option_env!("CHESSRIDDLE_API_ORIGIN");
const DEV_WEB_ORIGIN: Option<&str> = option_env!("CHESSRIDDLE_WEB_ORIGIN");
const MAX_RESPONSE_BYTES: usize = 64 * 1024;
/// Read cap of the opening catalogue: about 2,300 names with their other spellings.
const OPENINGS_READ_CAP_BYTES: usize = 4 * 1024 * 1024;
/// Read cap of a Library content download: twice the website's upload limit, so a body just above
/// the limit is still read and reported per file instead of as a server error.
const CONTENT_READ_CAP_BYTES: usize = 2 * library_wire::LIBRARY_MAX_BYTES as usize;
const MAX_ACCESS_TOKEN_BYTES: usize = 4096;
const MAX_EXPIRES_IN_SECONDS: u64 = 3600;
const OWNER_QUEUE_CAPACITY: usize = 8;
/// How long a read of stored attempts may hold the account.
const HISTORY_REQUEST_TIMEOUT: Duration = Duration::from_secs(if cfg!(test) { 2 } else { 10 });
const AUTHENTICATION_TIMEOUT: Duration = Duration::from_secs(180);

#[derive(Clone)]
struct Endpoints {
    origin: String,
    web_origin: String,
    dev_web_override: bool,
    available: bool,
}

fn resolve_origin(
    development: bool,
    override_origin: Option<&str>,
) -> Result<String, AccountError> {
    match (development, override_origin) {
        (true, Some(value)) => {
            let url = url::Url::parse(value).map_err(|_| AccountError::Unavailable)?;
            if url.scheme() != "http"
                || url.host_str() != Some("127.0.0.1")
                || url.port().is_none()
                || !url.username().is_empty()
                || url.password().is_some()
                || url.path() != "/"
                || url.query().is_some()
                || url.fragment().is_some()
                || !value.starts_with("http://127.0.0.1:")
                || url.port() == Some(0)
            {
                return Err(AccountError::Unavailable);
            }
            Ok(url.origin().ascii_serialization())
        }
        _ => Ok(API_ORIGIN.into()),
    }
}

impl Endpoints {
    fn new(
        identifier: &str,
        api_override: Option<&str>,
        web_override: Option<&str>,
    ) -> Result<Self, AccountError> {
        let development = identifier.ends_with(".dev");
        Ok(Self {
            origin: resolve_origin(development, api_override)?,
            web_origin: resolve_origin(development, web_override)?,
            dev_web_override: development && web_override.is_some(),
            available: RELEASE_AVAILABLE || development,
        })
    }

    fn api(&self, path: &str) -> String {
        format!("{}/api/v1{path}", self.origin)
    }

    fn allowed_link(&self, value: &str) -> bool {
        url::Url::parse(value).is_ok_and(|url| {
            if !url.username().is_empty() || url.password().is_some() {
                return false;
            }
            let authority = value
                .split_once("://")
                .and_then(|(_, remainder)| remainder.split(['/', '?', '#']).next());
            let production = url.scheme() == "https"
                && matches!(url.host_str(), Some("chessriddle.com" | "www.chessriddle.com"))
                && url.port().is_none()
                // URL parsing removes an explicit default port, so also inspect its authority.
                && authority.is_some_and(|authority| !authority.contains(':'));
            production
                || (self.dev_web_override
                    && url.origin().ascii_serialization() == self.web_origin
                    && authority.is_some_and(|authority| {
                        Some(authority) == self.web_origin.strip_prefix("http://")
                    }))
        })
    }

    fn open_link(
        &self,
        value: &str,
        opener: &dyn Fn(&str) -> Result<(), String>,
    ) -> Result<(), AccountError> {
        if !self.allowed_link(value) {
            return Err(AccountError::InvalidLink);
        }
        opener(value).map_err(|_| AccountError::Browser)
    }
}

fn platform() -> Result<&'static str, AccountError> {
    crate::feedback::client_platform_label(std::env::consts::OS).ok_or(AccountError::Unavailable)
}

const DESKTOP_TRAINING_PROTOCOL: &str = "5";

fn http_client() -> Result<reqwest::Client, AccountError> {
    attributed_client(false)
}

fn attributed_client(submit: bool) -> Result<reqwest::Client, AccountError> {
    let mut headers = reqwest::header::HeaderMap::new();
    headers.insert(
        "x-client-surface",
        reqwest::header::HeaderValue::from_static("desktop"),
    );
    headers.insert(
        "x-client-platform",
        reqwest::header::HeaderValue::from_static(platform()?),
    );
    // Declares the puzzle types this build solves: tactics, positional puzzles, from protocol 3
    // pre-moves, pieceless and opening blunder, from protocol 4 evaluation, and from protocol 5
    // conversion and resistance. Without it the server keeps a desktop client on tactics, as
    // released builds before it expect.
    headers.insert(
        "x-desktop-training-protocol",
        reqwest::header::HeaderValue::from_static(DESKTOP_TRAINING_PROTOCOL),
    );
    let builder = reqwest::Client::builder().default_headers(headers);
    if submit {
        crate::infra::net::native_upload_http_client(builder)
    } else {
        crate::infra::net::native_json_http_client(builder)
    }
    .map_err(|_| AccountError::Network)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum AccountError {
    NoMatch,
    NotConnected,
    DailyLimit,
    UpdateRequired,
    InvalidRequest,
    SubmissionInProgress,
    EngineTimeout,
    /// The website still analyses the submitted line; the same submission gets its verdict later.
    EvaluationPending,
    /// The website could not check the puzzle and has withdrawn it; the attempt does not count.
    EvaluationUnverifiable,
    EngineBusy,
    EngineUnavailable,
    Unavailable,
    Busy,
    Storage,
    Network,
    RateLimited,
    Server,
    InvalidGrant,
    Authentication,
    InvalidLink,
    Browser,
    AlreadyConnected,
    /// The account's plan does not include this.
    GoldRequired,
    /// The account has no such run, training plan or attempt (any more).
    NotFound,
    /// The sign-in was ended by the user, by a newer one, or with its window.
    Cancelled,
}

impl From<AttemptError<AccountError>> for AccountError {
    fn from(error: AttemptError<AccountError>) -> Self {
        match error {
            AttemptError::InvalidId => Self::InvalidRequest,
            AttemptError::Cancelled => Self::Cancelled,
            AttemptError::Failed(error) => error,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Plan {
    Free,
    Gold,
}

#[derive(Clone, Debug, PartialEq, Serialize, Type)]
pub(crate) struct AccountProfile {
    /// Names the stored sign-in: the same player gets a new one after the session has ended.
    pub handle: ChessRiddleAccountHandle,
    /// The website's id of the account, which stays the same over sign-ins; `None` when the
    /// website sent none.
    pub user_id: Option<String>,
    pub username: Option<String>,
    pub plan: Plan,
    pub tactic_rating: Option<f64>,
    pub positional_rating: Option<f64>,
    /// The one rating of pre-moves, pieceless and opening blunder puzzles.
    pub visualization_rating: Option<f64>,
    pub evaluation_rating: Option<f64>,
    /// The best score of a 30-second coordinates round that asked to find squares.
    pub best_find_square_score: Option<u32>,
    /// The same for rounds that asked to name squares.
    pub best_name_square_score: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum AccountStatus {
    Disconnected,
    ReconnectNeeded,
    StatusUnreadable {
        error: AccountError,
    },
    Connected {
        account: AccountProfile,
        durability_uncertain: bool,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub(crate) enum DisconnectOutcome {
    NotFound,
    Removed {
        revocation_pending: bool,
        durability_uncertain: bool,
    },
}

// These structures must never implement Debug or Serialize. Only refresh reaches the keyring.
#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: String,
    expires_in: u64,
    token_type: String,
}

impl Tokens {
    fn issued(self) -> IssuedTokens {
        IssuedTokens {
            access: self.access_token,
            refresh: self.refresh_token,
            expires_in: Duration::from_secs(self.expires_in),
        }
    }

    fn valid(&self) -> bool {
        !self.access_token.is_empty()
            && self.access_token.len() <= MAX_ACCESS_TOKEN_BYTES
            && !self.refresh_token.is_empty()
            && self.refresh_token.encode_utf16().count()
                <= crate::credentials::MAX_KEYRING_SECRET_UTF16_UNITS
            && self.token_type.eq_ignore_ascii_case("bearer")
            && (1..=MAX_EXPIRES_IN_SECONDS).contains(&self.expires_in)
    }
}

struct Session {
    /// `None` until the first keyring write of a new sign-in has succeeded.
    account: Option<ChessRiddleAccountMetadata>,
    tokens: TokenSession,
    durability_uncertain: bool,
}

/// What the shared token session needs from this account: the token endpoint and the keyring
/// entry.
struct Keeper<'a> {
    credentials: &'a Arc<ChessRiddleCredentials>,
    http: &'a reqwest::Client,
    endpoints: &'a Endpoints,
    account: &'a mut Option<ChessRiddleAccountMetadata>,
    durability_uncertain: &'a mut bool,
    on_stored: &'a OnceLock<OnStored>,
}

#[async_trait::async_trait]
impl TokenAuthority for Keeper<'_> {
    type Error = AccountError;

    async fn refresh(&mut self, refresh: &str) -> Result<IssuedTokens, RefreshError<AccountError>> {
        match request_refresh(self.http, self.endpoints, refresh).await {
            Ok(tokens) => Ok(tokens.issued()),
            Err(AccountError::InvalidGrant) => Err(RefreshError::Terminal),
            Err(error) => Err(RefreshError::Other(error)),
        }
    }

    async fn persist(&mut self, refresh: &str) -> Result<(), AccountError> {
        match self.account.as_ref() {
            Some(account) => self
                .credentials
                .replace(account.handle.clone(), refresh.to_owned())
                .await
                .map_err(storage_failure("replacing the stored session"))?,
            None => {
                let (account, uncertain) = self
                    .credentials
                    .store("ChessRiddle".into(), refresh.to_owned())
                    .await
                    .map_err(storage_failure("storing the session"))?;
                *self.account = Some(account);
                *self.durability_uncertain = uncertain;
                if let Some(stored) = self.on_stored.get() {
                    stored();
                }
            }
        }
        Ok(())
    }

    async fn forget(&mut self) -> Result<(), AccountError> {
        if let Some(account) = self.account.as_ref() {
            self.credentials
                .remove(account.handle.clone())
                .await
                .map_err(storage_failure("removing the stored session"))?;
        }
        Ok(())
    }
}

async fn request_refresh(
    http: &reqwest::Client,
    endpoints: &Endpoints,
    refresh: &str,
) -> Result<Tokens, AccountError> {
    let response = http
        .post(endpoints.api("/desktop-auth/token"))
        .form(&[("grant_type", "refresh_token"), ("refresh_token", refresh)])
        .send()
        .await
        .map_err(|_| AccountError::Network)?;
    let (status, body) = response_bytes(response).await?;
    token_response(status, &body)
}

#[derive(Deserialize)]
struct UserResponse {
    #[serde(default)]
    id: Option<serde_json::Value>,
    username: Option<String>,
    permissions: Permissions,
    tactic_rating: Option<serde_json::Value>,
    #[serde(default)]
    positional_rating: Option<serde_json::Value>,
    #[serde(default)]
    visualization_rating: Option<serde_json::Value>,
    #[serde(default)]
    evaluation_rating: Option<serde_json::Value>,
    #[serde(default)]
    best_find_square_score: Option<serde_json::Value>,
    #[serde(default)]
    best_name_square_score: Option<serde_json::Value>,
}

/// The account's id; a missing or unusable one leaves the rest of the profile valid.
fn user_id(value: Option<&serde_json::Value>) -> Option<String> {
    value
        .and_then(serde_json::Value::as_str)
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
}

fn finite_rating(value: Option<&serde_json::Value>) -> Option<f64> {
    value
        .and_then(serde_json::Value::as_f64)
        .filter(|value| value.is_finite())
}

/// A best score of the account; the server's 0 means that no round counted yet.
fn best_score(value: Option<&serde_json::Value>) -> Option<u32> {
    value
        .and_then(serde_json::Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .filter(|value| *value > 0)
}

#[derive(Deserialize)]
struct Permissions {
    tier: Plan,
}

/// A response whose body must have fitted its limit.
fn whole_response(
    (status, headers, body): RawResponse,
) -> Result<(u16, reqwest::header::HeaderMap, Vec<u8>), AccountError> {
    body.map(|body| (status, headers, body))
        .ok_or(AccountError::Server)
}

async fn send_bounded(
    request: reqwest::RequestBuilder,
    max_bytes: usize,
) -> Result<RawResponse, AccountError> {
    let response = request.send().await.map_err(|_| AccountError::Network)?;
    bounded_response_parts(response, max_bytes).await
}

/// A body over `max_bytes` is `None`, for callers that report an oversized body per item; the
/// others pass it through [`whole_response`].
async fn bounded_response_parts(
    response: reqwest::Response,
    max_bytes: usize,
) -> Result<RawResponse, AccountError> {
    let status = response.status().as_u16();
    let headers = response.headers().clone();
    match crate::infra::net::read_bounded_body(response, max_bytes).await {
        Ok(body) => Ok((status, headers, Some(body))),
        Err(crate::infra::net::BoundedBodyError::Transport(_)) => Err(AccountError::Network),
        Err(crate::infra::net::BoundedBodyError::TooLarge) => Ok((status, headers, None)),
    }
}

async fn response_bytes(response: reqwest::Response) -> Result<(u16, Vec<u8>), AccountError> {
    whole_response(bounded_response_parts(response, MAX_RESPONSE_BYTES).await?)
        .map(|(status, _, body)| (status, body))
}

fn token_response(status: u16, body: &[u8]) -> Result<Tokens, AccountError> {
    if status == 400 {
        #[derive(Deserialize)]
        struct Failure {
            error: String,
        }
        if serde_json::from_slice::<Failure>(body)
            .is_ok_and(|failure| failure.error == "invalid_grant")
        {
            return Err(AccountError::InvalidGrant);
        }
    }
    match status {
        200 => serde_json::from_slice::<Tokens>(body)
            .ok()
            .filter(Tokens::valid)
            .ok_or(AccountError::Server),
        429 => Err(AccountError::RateLimited),
        _ => Err(AccountError::Server),
    }
}

/// The website's pages Studio opens in the browser.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(tag = "page", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum WebsitePage {
    Home,
    Upgrade,
    TrainingPlans,
    TrainingPlan {
        // Spelled out because the exported type does not follow `rename_all_fields`.
        #[serde(rename = "planId")]
        plan_id: String,
    },
}

impl WebsitePage {
    fn path(&self) -> Result<String, AccountError> {
        Ok(match self {
            Self::Home => "/".into(),
            Self::Upgrade => "/subscription".into(),
            Self::TrainingPlans => "/training".into(),
            Self::TrainingPlan { plan_id } => {
                format!("/training/plans/{}", runs::wire_uuid(plan_id)?)
            }
        })
    }
}

/// What Studio asks of the website's training sessions.
enum RunRequest {
    Active,
    Plans,
    Start { start: RunStart, key: String },
    Read(i32),
    Submit(RunSubmission),
    Abort(i32),
    Feedback(i32, RunFeedback),
}

/// A read of the account's stored attempts, for the Coach.
enum HistoryRequest {
    /// The judged attempts between two moments, in milliseconds since the epoch.
    Period {
        from: i64,
        to: i64,
    },
    Review(StoredAnswer),
}

enum Action {
    History(HistoryRequest),
    Next(TrainingNextRequest),
    Settings(Option<TrainingSettingsChange>),
    Motifs,
    Openings,
    OpenPage(WebsitePage, BrowserOpener),
    MistakeCount,
    Submit(TrainingSubmission),
    Hint(TrainingHintRequest),
    SolvingAid(i32),
    Classify(TrainingClassifyRequest),
    SubmitCoordinates(CoordinatesSubmission),
    Run(RunRequest),
    Status,
    IsConnected,
    Connect(BrowserOpener, CancellationToken),
    Disconnect,
    LibraryList,
    LibraryPut {
        epoch: u64,
        studio_file_id: String,
        name: String,
        kind: LibraryFileKind,
        source: library_wire::LibrarySource,
        bytes: Vec<u8>,
        precondition: LibraryPrecondition,
    },
    LibraryDelete {
        epoch: u64,
        studio_file_id: String,
    },
    LibraryContent {
        epoch: u64,
        studio_file_id: String,
    },
}
enum Reply {
    Period(AccountPeriod),
    Review(Box<AttemptReview>),
    Settings(TrainingSettings),
    Motifs(Vec<String>),
    Openings(Vec<TrainingOpening>),
    Puzzle(Option<TrainingPuzzle>),
    MistakeCount(u32),
    Verdict(TrainingVerdict),
    HintSquare(Option<String>),
    SolvingAidRecorded,
    Classification(TrainingClassification),
    CoordinatesSaved(CoordinatesSaved),
    ActiveRun(Option<TrainingRun>),
    Plans(Vec<RunPlan>),
    Run(TrainingRun),
    RunPosition(RunPosition),
    Opened,
    Status(AccountStatus),
    Connected(bool),
    Disconnect(DisconnectOutcome),
    LibraryList(LibraryListOutcome),
    LibraryPut(LibraryPutOutcome),
    LibraryDelete(LibraryDeleteOutcome),
    LibraryContent(LibraryContentOutcome),
}
type ReplySender = oneshot::Sender<Result<Reply, AccountError>>;
struct Request {
    action: Action,
    reply: ReplySender,
}

type RawResponse = (u16, reqwest::header::HeaderMap, library_wire::BoundedBody);

/// The upload or download of one Library file. It can take many seconds, so it runs beside the
/// queue and the other requests of the account do not wait for it.
struct Transfer {
    http: reqwest::Client,
    max_bytes: usize,
    /// Builds the request without its bearer; asked again for the one retry after a 401.
    build: Box<dyn Fn(&reqwest::Client) -> reqwest::RequestBuilder + Send + Sync>,
    read: Box<dyn FnOnce(Result<RawResponse, AccountError>) -> Reply + Send + Sync>,
}

/// The transfer whose exchange is in [`Worker::transfer_exchange`].
struct RunningTransfer {
    transfer: Transfer,
    reply: ReplySender,
    /// The access token it was sent with.
    generation: u64,
    retried: bool,
}

/// What became of an action: its answer, or a transfer that still has to run.
enum Step {
    Answer(Box<Reply>),
    Transfer(Transfer),
}

/// Called when a new sign-in was stored, whichever request stored it.
type OnStored = Box<dyn Fn() + Send + Sync>;

#[derive(Clone)]
pub(crate) struct AccountOwner {
    sender: mpsc::Sender<Request>,
    available: bool,
    on_stored: Arc<OnceLock<OnStored>>,
}

struct Worker {
    credentials: Arc<ChessRiddleCredentials>,
    endpoints: Endpoints,
    http: reqwest::Client,
    submit_http: Result<reqwest::Client, AccountError>,
    /// Shared with the [`AccountOwner`]s.
    on_stored: Arc<OnceLock<OnStored>>,
    attempts: Arc<AttemptRegistry>,
    session: Option<Session>,
    loaded: bool,
    reconnect_needed: bool,
    /// Monotonic epoch bumped on every connect, disconnect, and ended session so Library writes
    /// can never reach another account than the one their list observed (P16a). It changes only
    /// in [`Worker::change_epoch`], which ends a running transfer, so none outlives its epoch.
    connection_epoch: u64,
    /// At most one: a second one is refused as busy.
    transfer: Option<RunningTransfer>,
    /// The exchange of `transfer`, empty without one. Dropping the worker aborts it.
    transfer_exchange: JoinSet<Result<RawResponse, AccountError>>,
}

impl AccountOwner {
    fn start(
        credentials: Arc<ChessRiddleCredentials>,
        endpoints: Endpoints,
        http: reqwest::Client,
    ) -> Self {
        Self::spawn(credentials, endpoints, http, attributed_client(true))
    }

    fn spawn(
        credentials: Arc<ChessRiddleCredentials>,
        endpoints: Endpoints,
        http: reqwest::Client,
        submit_http: Result<reqwest::Client, AccountError>,
    ) -> Self {
        let (sender, receiver) = mpsc::channel::<Request>(OWNER_QUEUE_CAPACITY);
        let available = endpoints.available;
        // The worker owns every accepted request through its terminal state even if IPC is dropped.
        // Dropping the final sender drains the bounded queue, then drops all native tokens.
        let worker = Worker::new(credentials, endpoints, http, submit_http);
        let on_stored = worker.on_stored.clone();
        tauri::async_runtime::spawn(worker.serve(receiver));
        Self {
            sender,
            available,
            on_stored,
        }
    }

    /// Has `stored` called whenever a new sign-in was stored. There is one listener, Library sync.
    pub(crate) fn on_sign_in_stored(&self, stored: impl Fn() + Send + Sync + 'static) {
        if self.on_stored.set(Box::new(stored)).is_err() {
            log::error!("chessriddle: a second listener for stored sign-ins was refused");
        }
    }

    pub(crate) fn is_available(&self) -> bool {
        self.available
    }

    pub(crate) async fn is_connected(&self) -> Result<bool, AccountError> {
        match self.request(Action::IsConnected).await? {
            Reply::Connected(value) => Ok(value),
            _ => Err(AccountError::Server),
        }
    }

    /// The account's judged attempts from `from` up to but without `to`, in milliseconds since the
    /// epoch.
    pub(crate) async fn attempts_of_period(
        &self,
        from: i64,
        to: i64,
    ) -> Result<AccountPeriod, AccountError> {
        let request = HistoryRequest::Period { from, to };
        match self.request(Action::History(request)).await? {
            Reply::Period(period) => Ok(period),
            _ => Err(AccountError::Server),
        }
    }

    /// One of the account's attempts or Arena answers in full.
    pub(crate) async fn answer_review(
        &self,
        answer: StoredAnswer,
    ) -> Result<AttemptReview, AccountError> {
        let request = HistoryRequest::Review(answer);
        match self.request(Action::History(request)).await? {
            Reply::Review(review) => Ok(*review),
            _ => Err(AccountError::Server),
        }
    }

    pub(crate) async fn library_list(&self) -> LibraryListOutcome {
        match self.request(Action::LibraryList).await {
            Ok(Reply::LibraryList(outcome)) => outcome,
            Ok(_) => Err(LibraryRequestError::Account(AccountError::Server)),
            Err(error) => Err(LibraryRequestError::Account(error)),
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) async fn library_put(
        &self,
        epoch: u64,
        studio_file_id: String,
        name: String,
        kind: LibraryFileKind,
        source: library_wire::LibrarySource,
        bytes: Vec<u8>,
        precondition: LibraryPrecondition,
    ) -> LibraryPutOutcome {
        match self
            .request(Action::LibraryPut {
                epoch,
                studio_file_id,
                name,
                kind,
                source,
                bytes,
                precondition,
            })
            .await
        {
            Ok(Reply::LibraryPut(outcome)) => outcome,
            Ok(_) => Err(LibraryRequestError::Account(AccountError::Server)),
            Err(error) => Err(LibraryRequestError::Account(error)),
        }
    }

    pub(crate) async fn library_delete(
        &self,
        epoch: u64,
        studio_file_id: String,
    ) -> LibraryDeleteOutcome {
        match self
            .request(Action::LibraryDelete {
                epoch,
                studio_file_id,
            })
            .await
        {
            Ok(Reply::LibraryDelete(outcome)) => outcome,
            Ok(_) => Err(LibraryRequestError::Account(AccountError::Server)),
            Err(error) => Err(LibraryRequestError::Account(error)),
        }
    }

    pub(crate) async fn library_content(
        &self,
        epoch: u64,
        studio_file_id: String,
    ) -> LibraryContentOutcome {
        match self
            .request(Action::LibraryContent {
                epoch,
                studio_file_id,
            })
            .await
        {
            Ok(Reply::LibraryContent(outcome)) => outcome,
            Ok(_) => Err(LibraryRequestError::Account(AccountError::Server)),
            Err(error) => Err(LibraryRequestError::Account(error)),
        }
    }

    #[cfg(test)]
    pub(crate) fn start_for_test(
        credentials: Arc<ChessRiddleCredentials>,
        origin: &str,
        http: reqwest::Client,
    ) -> Self {
        let endpoints = Endpoints::new("org.chessriddle.studio.dev", Some(origin), Some(origin))
            .expect("valid test origin");
        Self::spawn(credentials, endpoints, http.clone(), Ok(http))
    }

    /// Connects with a browser that approves at once. Also returns whether it was opened.
    #[cfg(test)]
    pub(crate) async fn connect_for_test(&self) -> (Result<AccountStatus, AccountError>, bool) {
        let opened = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let seen = opened.clone();
        let browser = answering_browser();
        let opener: BrowserOpener = Arc::new(move |url| {
            seen.store(true, std::sync::atomic::Ordering::SeqCst);
            browser(url)
        });
        let answer = match self
            .request(Action::Connect(opener, CancellationToken::new()))
            .await
        {
            Ok(Reply::Status(status)) => Ok(status),
            Ok(_) => Err(AccountError::Server),
            Err(error) => Err(error),
        };
        (answer, opened.load(std::sync::atomic::Ordering::SeqCst))
    }

    #[cfg(test)]
    pub(crate) async fn status_for_test(&self) -> Result<AccountStatus, AccountError> {
        match self.request(Action::Status).await? {
            Reply::Status(status) => Ok(status),
            _ => Err(AccountError::Server),
        }
    }

    #[cfg(test)]
    pub(crate) async fn disconnect_for_test(&self) -> Result<DisconnectOutcome, AccountError> {
        match self.request(Action::Disconnect).await? {
            Reply::Disconnect(outcome) => Ok(outcome),
            _ => Err(AccountError::Server),
        }
    }

    async fn request(&self, action: Action) -> Result<Reply, AccountError> {
        let (reply, receiver) = oneshot::channel();
        self.sender
            .try_send(Request { action, reply })
            .map_err(|_| AccountError::Busy)?;
        receiver.await.map_err(|_| AccountError::Unavailable)?
    }
}

/// A browser whose user approves the sign-in at once.
#[cfg(test)]
fn answering_browser() -> BrowserOpener {
    Arc::new(|url| {
        let url = url::Url::parse(url).map_err(|error| error.to_string())?;
        let query: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
        let answer = reqwest::Client::new()
            .get(&query["redirect_uri"])
            .query(&[("state", query["state"].as_str()), ("code", "code")]);
        tokio::spawn(answer.send());
        Ok(())
    })
}

impl Worker {
    fn new(
        credentials: Arc<ChessRiddleCredentials>,
        endpoints: Endpoints,
        http: reqwest::Client,
        submit_http: Result<reqwest::Client, AccountError>,
    ) -> Self {
        Self {
            credentials,
            endpoints,
            http,
            submit_http,
            on_stored: Arc::default(),
            attempts: Arc::new(AttemptRegistry::default()),
            session: None,
            loaded: false,
            reconnect_needed: false,
            connection_epoch: 1,
            transfer: None,
            transfer_exchange: JoinSet::new(),
        }
    }

    /// Serves the queue one request after the other, and the running transfer beside it, until
    /// every sender is gone and both are done.
    async fn serve(mut self, mut receiver: mpsc::Receiver<Request>) {
        loop {
            tokio::select! {
                Some(response) = self.transfer_exchange.join_next() => {
                    self.transfer_answered(response).await;
                }
                Some(Request { action, reply }) = receiver.recv() => {
                    let answer = match self.execute(action).await {
                        Ok(Step::Transfer(transfer)) => {
                            self.start_transfer(transfer, reply).await;
                            continue;
                        }
                        Ok(Step::Answer(answer)) => Ok(*answer),
                        Err(error) => Err(error),
                    };
                    let _ = reply.send(answer);
                }
                else => break,
            }
        }
    }

    async fn start_transfer(&mut self, transfer: Transfer, reply: ReplySender) {
        if self.transfer.is_some() {
            let _ = reply.send(Err(AccountError::Busy));
            return;
        }
        self.send_transfer(transfer, reply, false).await;
    }

    async fn send_transfer(&mut self, transfer: Transfer, reply: ReplySender, retried: bool) {
        let bearer = match self.bearer().await {
            Ok(bearer) => bearer,
            Err(error) => {
                let _ = reply.send(Ok((transfer.read)(Err(error))));
                return;
            }
        };
        let request = (transfer.build)(&transfer.http).bearer_auth(&bearer.token);
        self.transfer_exchange
            .spawn(send_bounded(request, transfer.max_bytes));
        self.transfer = Some(RunningTransfer {
            transfer,
            reply,
            generation: bearer.generation,
            retried,
        });
    }

    async fn transfer_answered(
        &mut self,
        response: Result<Result<RawResponse, AccountError>, JoinError>,
    ) {
        let Some(running) = self.transfer.take() else {
            return;
        };
        let response = response.unwrap_or_else(|error| {
            log::error!("chessriddle: a Library transfer ended abnormally: {error}");
            Err(AccountError::Server)
        });
        if !running.retried && matches!(response, Ok((401, _, _))) {
            self.reject(running.generation);
            self.send_transfer(running.transfer, running.reply, true)
                .await;
            return;
        }
        let _ = running.reply.send(Ok((running.transfer.read)(response)));
    }

    /// The account changed. A running transfer belongs to the one before: it is stopped, its end
    /// awaited, and its caller answered with `error`.
    async fn change_epoch(&mut self, error: AccountError) {
        self.connection_epoch = self.connection_epoch.wrapping_add(1);
        self.transfer_exchange.shutdown().await;
        if let Some(running) = self.transfer.take() {
            let _ = running.reply.send(Ok((running.transfer.read)(Err(error))));
        }
    }

    /// The server refused the access token of `generation`. A website revoke is terminal only
    /// when the refresh this causes confirms `invalid_grant`.
    fn reject(&mut self, generation: u64) {
        if let Some(session) = self.session.as_mut() {
            session.tokens.rejected(generation);
        }
    }

    async fn load(&mut self) -> Result<(), AccountError> {
        if self.loaded {
            return Ok(());
        }
        // A sign-in the last run did not finish is listed only once the keyring confirmed it.
        self.credentials
            .finish_interrupted()
            .await
            .map_err(storage_failure("finishing an interrupted account change"))?;
        if let Some(account) = self
            .credentials
            .list()
            .await
            .map_err(storage_failure("listing the stored account"))?
            .into_iter()
            .next()
        {
            let refresh = self
                .credentials
                .token(account.handle.clone())
                .await
                .map_err(storage_failure("reading the stored session"))?;
            if let Some(refresh) = refresh {
                self.session = Some(Session {
                    account: Some(account),
                    tokens: TokenSession::restored(refresh),
                    durability_uncertain: false,
                });
            } else {
                self.reconnect_needed = true;
            }
        }
        self.loaded = true;
        Ok(())
    }

    /// The session's token keeper, borrowed from the worker's own parts.
    fn keeper<'a>(
        credentials: &'a Arc<ChessRiddleCredentials>,
        http: &'a reqwest::Client,
        endpoints: &'a Endpoints,
        on_stored: &'a OnceLock<OnStored>,
        session: &'a mut Session,
    ) -> (&'a mut TokenSession, Keeper<'a>) {
        let Session {
            account,
            tokens,
            durability_uncertain,
        } = session;
        (
            tokens,
            Keeper {
                credentials,
                http,
                endpoints,
                account,
                durability_uncertain,
                on_stored,
            },
        )
    }

    /// Stores the refresh token of a sign-in or rotation whose keyring write is still owed.
    async fn persist(&mut self) -> Result<(), AccountError> {
        let Some(session) = self.session.as_mut() else {
            return Ok(());
        };
        let (tokens, mut keeper) = Self::keeper(
            &self.credentials,
            &self.http,
            &self.endpoints,
            &self.on_stored,
            session,
        );
        tokens.persist(&mut keeper).await
    }

    /// A usable access token of the connected account. A refresh the server answers with
    /// `invalid_grant` removes the account here and asks for a new connection.
    async fn bearer(&mut self) -> Result<Bearer, AccountError> {
        let Some(session) = self.session.as_mut() else {
            return Err(if self.reconnect_needed {
                AccountError::InvalidGrant
            } else {
                AccountError::NotConnected
            });
        };
        let (tokens, mut keeper) = Self::keeper(
            &self.credentials,
            &self.http,
            &self.endpoints,
            &self.on_stored,
            session,
        );
        match tokens.bearer(&mut keeper).await {
            Ok(bearer) => Ok(bearer),
            Err(BearerError::Ended) => {
                self.session = None;
                self.reconnect_needed = true;
                self.change_epoch(AccountError::InvalidGrant).await;
                Err(AccountError::InvalidGrant)
            }
            Err(BearerError::Failed(error)) => Err(error),
        }
    }

    async fn status(&mut self) -> Result<AccountStatus, AccountError> {
        match self.read_status().await {
            Err(
                error @ (AccountError::Network | AccountError::RateLimited | AccountError::Server),
            ) if self.session.is_some() => Ok(AccountStatus::StatusUnreadable { error }),
            result => result,
        }
    }

    /// One authenticated request with one retry after a 401.
    async fn authenticated_raw(
        &mut self,
        http: reqwest::Client,
        max_bytes: usize,
        build: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder,
    ) -> Result<(u16, reqwest::header::HeaderMap, Vec<u8>), AccountError> {
        let mut bearer = self.bearer().await?;
        for retry in [false, true] {
            let request = build(&http).bearer_auth(&bearer.token);
            let response = send_bounded(request, max_bytes).await?;
            if response.0 == 401 && !retry {
                self.reject(bearer.generation);
                bearer = self.bearer().await?;
                continue;
            }
            return whole_response(response);
        }
        Err(AccountError::Server)
    }

    async fn authenticated(
        &mut self,
        http: reqwest::Client,
        build: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder,
    ) -> Result<(u16, Vec<u8>), AccountError> {
        self.authenticated_raw(http, MAX_RESPONSE_BYTES, build)
            .await
            .map(|(status, _, body)| (status, body))
    }

    async fn library_list(&mut self) -> LibraryListOutcome {
        let url = self.endpoints.api("/library/studio-files");
        match self
            .authenticated_raw(self.http.clone(), LIBRARY_LIST_MAX_RESPONSE_BYTES, |http| {
                http.get(&url)
            })
            .await
        {
            Ok((status, headers, body)) => {
                library_wire::parse_list_response(self.connection_epoch, status, &headers, &body)
            }
            Err(error) => Err(LibraryRequestError::Account(error)),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn library_put(
        &self,
        epoch: u64,
        studio_file_id: String,
        name: String,
        kind: LibraryFileKind,
        source: library_wire::LibrarySource,
        bytes: Vec<u8>,
        precondition: LibraryPrecondition,
    ) -> Result<Transfer, LibraryRequestError> {
        if self.connection_epoch != epoch {
            return Err(LibraryRequestError::AccountChanged);
        }
        if !library_wire::is_valid_studio_file_id(&studio_file_id) {
            return Err(LibraryRequestError::Account(AccountError::InvalidRequest));
        }
        let http = match self.submit_http.clone() {
            Ok(http) => http,
            Err(error) => return Err(LibraryRequestError::Account(error)),
        };
        let url = self
            .endpoints
            .api(&format!("/library/studio-files/{studio_file_id}"));
        let (header_name, header_value) = precondition.header();
        let upload_name = format!("{name}.pgn");
        Ok(Transfer {
            http,
            max_bytes: MAX_RESPONSE_BYTES,
            build: Box::new(move |http| {
                let part =
                    reqwest::multipart::Part::bytes(bytes.clone()).file_name(upload_name.clone());
                let part = match part.mime_str("application/x-chess-pgn") {
                    Ok(part) => part,
                    Err(_) => reqwest::multipart::Part::bytes(bytes.clone())
                        .file_name(upload_name.clone()),
                };
                let mut form = reqwest::multipart::Form::new()
                    .part("file", part)
                    .text("name", name.clone())
                    .text("kind", kind.as_str().to_owned());
                if let Some(source) = source.as_str() {
                    form = form.text("source", source.to_owned());
                }
                http.put(&url)
                    .header(header_name, header_value.as_str())
                    .multipart(form)
            }),
            read: Box::new(|response| {
                Reply::LibraryPut(match response.and_then(whole_response) {
                    Ok((status, headers, body)) => {
                        library_wire::parse_put_response(status, &headers, &body)
                    }
                    Err(error) => Err(LibraryRequestError::Account(error)),
                })
            }),
        })
    }

    async fn library_delete(&mut self, epoch: u64, studio_file_id: String) -> LibraryDeleteOutcome {
        if self.connection_epoch != epoch {
            return Err(LibraryRequestError::AccountChanged);
        }
        if !library_wire::is_valid_studio_file_id(&studio_file_id) {
            return Err(LibraryRequestError::Account(AccountError::InvalidRequest));
        }
        let url = self
            .endpoints
            .api(&format!("/library/studio-files/{studio_file_id}"));
        match self
            .authenticated_raw(self.http.clone(), MAX_RESPONSE_BYTES, |http| {
                http.delete(&url)
            })
            .await
        {
            Ok((status, headers, body)) => {
                library_wire::parse_delete_response(status, &headers, &body)
            }
            Err(error) => Err(LibraryRequestError::Account(error)),
        }
    }

    fn library_content(
        &self,
        epoch: u64,
        studio_file_id: String,
    ) -> Result<Transfer, LibraryRequestError> {
        if self.connection_epoch != epoch {
            return Err(LibraryRequestError::AccountChanged);
        }
        if !library_wire::is_valid_studio_file_id(&studio_file_id) {
            return Err(LibraryRequestError::Account(AccountError::InvalidRequest));
        }
        let url = self
            .endpoints
            .api(&format!("/library/studio-files/{studio_file_id}/content"));
        // The cap leaves room above the website's 5 MiB upload limit, so a slightly larger
        // re-encoded body is still read and then reported as too large for this one file.
        Ok(Transfer {
            http: self.http.clone(),
            max_bytes: CONTENT_READ_CAP_BYTES,
            build: Box::new(move |http| http.get(&url)),
            read: Box::new(|response| {
                Reply::LibraryContent(match response {
                    Ok((status, headers, body)) => {
                        library_wire::parse_content_response(status, &headers, body)
                    }
                    Err(error) => Err(LibraryRequestError::Account(error)),
                })
            }),
        })
    }

    async fn read_status(&mut self) -> Result<AccountStatus, AccountError> {
        let url = self.endpoints.api("/users/me");
        let (status, body) = match self
            .authenticated(self.http.clone(), |http| http.get(&url))
            .await
        {
            Err(AccountError::InvalidGrant) => return Ok(AccountStatus::ReconnectNeeded),
            Err(AccountError::NotConnected) => return Ok(AccountStatus::Disconnected),
            result => result?,
        };
        if status == 429 {
            return Err(AccountError::RateLimited);
        }
        if status != 200 {
            return Err(AccountError::Server);
        }
        let profile: UserResponse =
            serde_json::from_slice(&body).map_err(|_| AccountError::Server)?;
        let session = self.session.as_ref().ok_or(AccountError::Storage)?;
        let account = session.account.as_ref().ok_or(AccountError::Storage)?;
        let tactic_rating = finite_rating(profile.tactic_rating.as_ref());
        let positional_rating = finite_rating(profile.positional_rating.as_ref());
        let visualization_rating = finite_rating(profile.visualization_rating.as_ref());
        let evaluation_rating = finite_rating(profile.evaluation_rating.as_ref());
        Ok(AccountStatus::Connected {
            account: AccountProfile {
                handle: account.handle.clone(),
                user_id: user_id(profile.id.as_ref()),
                username: profile.username,
                plan: profile.permissions.tier,
                tactic_rating,
                positional_rating,
                visualization_rating,
                evaluation_rating,
                best_find_square_score: best_score(profile.best_find_square_score.as_ref()),
                best_name_square_score: best_score(profile.best_name_square_score.as_ref()),
            },
            durability_uncertain: session.durability_uncertain,
        })
    }

    async fn next(&mut self, request: TrainingNextRequest) -> Result<Reply, AccountError> {
        request.validate()?;
        let (route, query) = request.query();
        let url = self.endpoints.api(route);
        let (status, body) = self
            .authenticated(self.http.clone(), |http| {
                http.get(&url)
                    .header("X-Puzzle-Payload-Protocol-Max", "2")
                    .query(&query)
            })
            .await?;
        if request.source == TrainingSource::Tactics && status == 404 {
            return Err(AccountError::NoMatch);
        }
        if status != 200 {
            return Err(training::server_error(status, &body));
        }
        let puzzle = training::puzzle(&body, request.source, request.mode)?;
        Ok(Reply::Puzzle(puzzle))
    }

    async fn mistake_count(&mut self) -> Result<Reply, AccountError> {
        let url = self.endpoints.api("/puzzles/mistakes/count");
        let (status, body) = self
            .authenticated(self.http.clone(), |http| {
                http.get(&url).header("X-Puzzle-Payload-Protocol-Max", "2")
            })
            .await?;
        if status != 200 {
            return Err(training::server_error(status, &body));
        }
        training::mistake_count(&body).map(Reply::MistakeCount)
    }

    async fn settings(
        &mut self,
        change: Option<TrainingSettingsChange>,
    ) -> Result<Reply, AccountError> {
        let body = change
            .as_ref()
            .map(TrainingSettingsChange::body)
            .transpose()?;
        let url = self.endpoints.api("/users/me/settings");
        let (status, response) = self
            .authenticated(self.http.clone(), |http| {
                if let Some(body) = &body {
                    http.patch(&url).json(body)
                } else {
                    http.get(&url)
                }
            })
            .await?;
        if status != 200 {
            return Err(training::server_error(status, &response));
        }
        training::settings(&response).map(Reply::Settings)
    }

    async fn motifs(&self) -> Result<Reply, AccountError> {
        let response = self
            .http
            .get(self.endpoints.api("/puzzles/motifs"))
            .send()
            .await
            .map_err(|_| AccountError::Network)?;
        let (status, body) = response_bytes(response).await?;
        if status != 200 {
            return Err(training::server_error(status, &body));
        }
        training::motifs(&body).map(Reply::Motifs)
    }

    async fn openings(&mut self) -> Result<Reply, AccountError> {
        let url = self
            .endpoints
            .api("/puzzles/opening-blunder/openings/catalog");
        let (status, _, body) = self
            .authenticated_raw(self.http.clone(), OPENINGS_READ_CAP_BYTES, |http| {
                http.get(&url)
            })
            .await?;
        if status != 200 {
            return Err(training::server_error(status, &body));
        }
        training::openings(&body).map(Reply::Openings)
    }

    async fn submit(&mut self, request: TrainingSubmission) -> Result<Reply, AccountError> {
        let body = training::submit_body(&request)?;
        let url = self.endpoints.api(&request.route());
        // The server sends the explanation in this language.
        let language = training::website_language(&request.language);
        let (status, response) = self
            .authenticated(self.submit_http.clone()?, |http| {
                http.post(&url)
                    .header("X-Puzzle-Payload-Protocol-Max", "2")
                    .header("Idempotency-Key", &request.idempotency_key)
                    .header("Accept-Language", language)
                    .json(&body)
            })
            .await?;
        if status != 201 {
            return Err(training::server_error(status, &response));
        }
        request.verdict(&response).map(Reply::Verdict)
    }

    /// The server may search with its engine off the stored line, so this takes the submit client.
    async fn hint(&mut self, request: TrainingHintRequest) -> Result<Reply, AccountError> {
        let body = training::hint_body(&request)?;
        let url = self
            .endpoints
            .api(&format!("/puzzles/{}/hint", request.puzzle_id));
        let (status, response) = self
            .authenticated(self.submit_http.clone()?, |http| {
                http.post(&url)
                    .header("X-Puzzle-Payload-Protocol-Max", "2")
                    .json(&body)
            })
            .await?;
        if status != 200 {
            return Err(training::server_error(status, &response));
        }
        training::hint_square(&response).map(Reply::HintSquare)
    }

    /// Tells the server that help was shown on this puzzle, so it no longer rates it, also after a
    /// first submission had fixed it as rated. Recording it again changes nothing.
    async fn solving_aid(&mut self, puzzle_id: i32) -> Result<Reply, AccountError> {
        if puzzle_id <= 0 {
            return Err(AccountError::InvalidRequest);
        }
        let url = self
            .endpoints
            .api(&format!("/puzzles/{puzzle_id}/solving-aid"));
        let (status, response) = self
            .authenticated(self.http.clone(), |http| {
                http.post(&url).header("X-Puzzle-Payload-Protocol-Max", "2")
            })
            .await?;
        if status != 204 {
            return Err(training::server_error(status, &response));
        }
        Ok(Reply::SolvingAidRecorded)
    }

    /// Commits a type guess for a mixed puzzle. The server keeps the first guess for the puzzle.
    async fn classify(&mut self, request: TrainingClassifyRequest) -> Result<Reply, AccountError> {
        let body = training::classify_body(&request)?;
        let url = self
            .endpoints
            .api(&format!("/puzzles/{}/classify", request.puzzle_id));
        let (status, response) = self
            .authenticated(self.http.clone(), |http| {
                http.post(&url)
                    .header("X-Puzzle-Payload-Protocol-Max", "2")
                    .json(&body)
            })
            .await?;
        if status != 200 {
            return Err(training::server_error(status, &response));
        }
        training::classification(&response, &request).map(Reply::Classification)
    }

    /// Reads stored attempts. The request has its own, short limit, so that a stalled read leaves
    /// the account to the next submission; a refresh of the token before it is never cut off.
    async fn history(&mut self, request: HistoryRequest) -> Result<Reply, AccountError> {
        let (path, query, max_bytes) = match &request {
            HistoryRequest::Period { from, to } => (
                history::PERIOD_ROUTE.to_owned(),
                history::period_query(*from, *to)
                    .ok_or(AccountError::InvalidRequest)?
                    .to_vec(),
                history::MAX_PERIOD_RESPONSE_BYTES,
            ),
            HistoryRequest::Review(answer) => (
                history::review_route(*answer),
                Vec::new(),
                history::MAX_REVIEW_RESPONSE_BYTES,
            ),
        };
        let url = self.endpoints.api(&path);
        let (status, _, body) = self
            .authenticated_raw(self.http.clone(), max_bytes, |http| {
                http.get(&url)
                    .query(&query)
                    .header("X-Puzzle-Payload-Protocol-Max", "2")
                    .timeout(HISTORY_REQUEST_TIMEOUT)
            })
            .await?;
        match (status, request) {
            (200, HistoryRequest::Period { .. }) => history::period(&body).map(Reply::Period),
            (200, HistoryRequest::Review(answer)) => {
                history::review(answer, &body).map(|review| Reply::Review(Box::new(review)))
            }
            // Only the server's own answer says so; a server without the route also has a 404.
            (404, HistoryRequest::Review(_))
                if training::ErrorEnvelope::parse(&body).code() == Some("NOT_FOUND") =>
            {
                Err(AccountError::NotFound)
            }
            _ => Err(training::server_error(status, &body)),
        }
    }

    /// Saves a finished coordinates round. The server stores a repeated round once, by its id.
    async fn submit_coordinates(
        &mut self,
        request: CoordinatesSubmission,
    ) -> Result<Reply, AccountError> {
        let body = training::coordinates_body(&request)?;
        let url = self.endpoints.api(training::COORDINATES_SUBMIT_ROUTE);
        let (status, response) = self
            .authenticated(self.http.clone(), |http| http.post(&url).json(&body))
            .await?;
        training::coordinates_saved(status, &response).map(Reply::CoordinatesSaved)
    }

    /// One request about the account's runs. Every answer may hold a whole run or plan list.
    async fn run_answer(
        &mut self,
        build: impl Fn(&reqwest::Client) -> reqwest::RequestBuilder,
    ) -> Result<(u16, Vec<u8>), AccountError> {
        let (status, _, body) = self
            .authenticated_raw(self.http.clone(), runs::MAX_RUN_RESPONSE_BYTES, build)
            .await?;
        match status {
            200 | 201 | 204 => Ok((status, body)),
            404 => Err(AccountError::NotFound),
            _ => Err(training::server_error(status, &body)),
        }
    }

    async fn run(&mut self, request: RunRequest) -> Result<Reply, AccountError> {
        let key = |value: &str| runs::wire_uuid(value).map(|key| key.to_string());
        match request {
            RunRequest::Active => {
                let url = self.endpoints.api(runs::ACTIVE_RUN_ROUTE);
                let (status, body) = self.run_answer(|http| http.get(&url)).await?;
                if status == 204 {
                    return Ok(Reply::ActiveRun(None));
                }
                runs::run(&body).map(|run| Reply::ActiveRun(Some(run)))
            }
            RunRequest::Plans => {
                let url = self.endpoints.api(runs::RUN_PLANS_ROUTE);
                let (_, body) = self.run_answer(|http| http.get(&url)).await?;
                runs::plans(&body).map(Reply::Plans)
            }
            RunRequest::Start { start, key: id } => {
                let (body, id) = (runs::start_body(&start)?, key(&id)?);
                let url = self.endpoints.api(runs::RUNS_ROUTE);
                let (_, answer) = self
                    .run_answer(|http| http.post(&url).header("Idempotency-Key", &id).json(&body))
                    .await?;
                runs::run(&answer).map(Reply::Run)
            }
            RunRequest::Read(id) => {
                let url = self.endpoints.api(&runs::run_route(id, "")?);
                let (_, body) = self.run_answer(|http| http.get(&url)).await?;
                runs::run(&body).map(Reply::Run)
            }
            RunRequest::Submit(request) => {
                let (body, id) = (
                    runs::submission_body(&request)?,
                    key(&request.idempotency_key)?,
                );
                let route = runs::run_route(request.run_id, "/submit")?;
                let url = self.endpoints.api(&route);
                let (_, answer) = self
                    .run_answer(|http| http.post(&url).header("Idempotency-Key", &id).json(&body))
                    .await?;
                runs::run_position(&answer).map(Reply::RunPosition)
            }
            RunRequest::Abort(id) => {
                let url = self.endpoints.api(&runs::run_route(id, "/abort")?);
                let (_, body) = self.run_answer(|http| http.post(&url)).await?;
                runs::run(&body).map(Reply::Run)
            }
            RunRequest::Feedback(id, feedback) => {
                let body = runs::feedback_body(&feedback)?;
                let url = self.endpoints.api(&runs::run_route(id, "/feedback")?);
                let (_, answer) = self.run_answer(|http| http.post(&url).json(&body)).await?;
                runs::run(&answer).map(Reply::Run)
            }
        }
    }

    /// Signs in through the browser. `cancellation` ends the wait for the browser only: once the
    /// website's code has arrived, the exchange is finished, because dropping it could leave a
    /// session on the website that nobody holds.
    async fn connect(
        &mut self,
        opener: BrowserOpener,
        cancellation: &CancellationToken,
    ) -> Result<AccountStatus, AccountError> {
        if let Some(session) = self.session.as_ref() {
            if session.account.is_some() {
                return Err(AccountError::AlreadyConnected);
            }
            // The keyring refused the last sign-in, which is still held here: store it now
            // instead of sending the user through the browser again.
            self.persist().await?;
            return self.status().await;
        }
        let authorization_url = format!("{}/auth/connect", self.endpoints.web_origin);
        let endpoints = self.endpoints.clone();
        let token_url = self.endpoints.api("/desktop-auth/token");
        let provider = OAuthProvider {
            authorization_url: &authorization_url,
            token_url: &token_url,
            client_id: "chessriddle-studio",
            scopes: &[],
            extra_params: &[],
        };
        let attempts = self.attempts.clone();
        let http = self.http.clone();
        let mut granted = None;
        let granted_ref = &mut granted;
        // The browser's closed cause lives outside the helper's sanitized lifecycle error.
        let cause = std::sync::Mutex::new(AccountError::Authentication);
        let browser_cause = &cause;
        oauth_pkce::authenticate(
            provider,
            attempts.clone(),
            AUTHENTICATION_TIMEOUT,
            cancellation,
            move || oauth_pkce::start_listener_and_server(attempts),
            move |url| {
                endpoints.open_link(url, opener.as_ref()).map_err(|error| {
                    if let Ok(mut cause) = browser_cause.lock() {
                        *cause = error;
                    }
                    "ChessRiddle browser refused".into()
                })
            },
            |client, grant: CodeGrant, verifier| async move {
                *granted_ref = Some((client, grant.code, verifier));
                Ok(())
            },
        )
        .await
        .map_err(|_| cause.into_inner().unwrap_or(AccountError::Authentication))?;
        let (client, code, verifier) = granted.ok_or(AccountError::Authentication)?;
        // No token or provider diagnostic is recorded here.
        let token = oauth_pkce::exchange_code(&http, &client, code, verifier)
            .await
            .map_err(|failure| match failure.cause {
                oauth_pkce::ExchangeCause::Network => AccountError::Network,
                oauth_pkce::ExchangeCause::RateLimited => AccountError::RateLimited,
                oauth_pkce::ExchangeCause::Server => AccountError::Server,
                oauth_pkce::ExchangeCause::Authentication => AccountError::Authentication,
            })?;
        let refresh = token.refresh_token().ok_or(AccountError::Server)?;
        let tokens = Tokens {
            access_token: token.access_token().secret().clone(),
            refresh_token: refresh.secret().clone(),
            expires_in: token.expires_in().map_or(0, |duration| duration.as_secs()),
            token_type: "Bearer".into(),
        };
        if !tokens.valid() {
            return Err(AccountError::Server);
        }
        self.session = Some(Session {
            account: None,
            tokens: TokenSession::signed_in(tokens.issued()),
            durability_uncertain: false,
        });
        self.reconnect_needed = false;
        self.change_epoch(AccountError::NotConnected).await;
        self.persist().await?;
        self.status().await
    }

    async fn disconnect(&mut self) -> Result<DisconnectOutcome, AccountError> {
        let Some(session) = self.session.as_ref() else {
            return Ok(DisconnectOutcome::NotFound);
        };
        let durability_uncertain = match &session.account {
            Some(account) => self
                .credentials
                .remove(account.handle.clone())
                .await
                .map_err(storage_failure("removing the stored session"))?
                .is_some_and(|result| result.durability_uncertain),
            None => {
                // Complete an interrupted initial keyring write before journalling its deletion.
                self.persist().await?;
                let account = self
                    .session
                    .as_ref()
                    .and_then(|session| session.account.as_ref())
                    .ok_or(AccountError::Storage)?;
                self.credentials
                    .remove(account.handle.clone())
                    .await
                    .map_err(storage_failure("removing the stored session"))?
                    .is_some_and(|result| result.durability_uncertain)
            }
        };
        let session = self.session.take().ok_or(AccountError::Storage)?;
        self.reconnect_needed = false;
        self.change_epoch(AccountError::NotConnected).await;
        let revoked = self.revoke_session(session).await;
        Ok(DisconnectOutcome::Removed {
            revocation_pending: !revoked,
            durability_uncertain,
        })
    }

    /// Ends the session on the server, `true` when it is known to have ended. The local deletion is
    /// already complete: tokens are used only for this, and a rotated refresh token is never
    /// stored or used again.
    async fn revoke_session(&self, session: Session) -> bool {
        let left = session.tokens.into_revocable();
        if let Some(access) = left.access {
            match self.send_revoke(access).await {
                // Expired or ended early on the server: the refresh token tells which.
                Some(401) => {}
                status => return status == Some(204),
            }
        }
        match request_refresh(&self.http, &self.endpoints, &left.refresh).await {
            Ok(tokens) => self.send_revoke(tokens.access_token).await == Some(204),
            Err(AccountError::InvalidGrant) => true,
            Err(_) => false,
        }
    }

    /// The status the server answered with, `None` when it did not answer.
    async fn send_revoke(&self, access: String) -> Option<u16> {
        self.http
            .post(self.endpoints.api("/desktop-auth/revoke"))
            .bearer_auth(access)
            .send()
            .await
            .ok()
            .map(|response| response.status().as_u16())
    }

    async fn execute(&mut self, action: Action) -> Result<Step, AccountError> {
        if !self.endpoints.available {
            return Err(AccountError::Unavailable);
        }
        self.load().await?;
        let reply = match action {
            Action::History(request) => self.history(request).await,
            Action::Next(request) => self.next(request).await,
            Action::Settings(settings) => self.settings(settings).await,
            Action::Motifs => self.motifs().await,
            Action::Openings => self.openings().await,
            Action::OpenPage(page, opener) => {
                let link = format!("{}{}", self.endpoints.web_origin, page.path()?);
                self.endpoints.open_link(&link, opener.as_ref())?;
                Ok(Reply::Opened)
            }
            Action::Run(request) => self.run(request).await,
            Action::MistakeCount => self.mistake_count().await,
            Action::Submit(request) => self.submit(request).await,
            Action::Hint(request) => self.hint(request).await,
            Action::SolvingAid(puzzle_id) => self.solving_aid(puzzle_id).await,
            Action::Classify(request) => self.classify(request).await,
            Action::SubmitCoordinates(request) => self.submit_coordinates(request).await,
            Action::Status => self.status().await.map(Reply::Status),
            // As the Accounts page shows it: a sign-in the keyring refused is not connected yet.
            Action::IsConnected => Ok(Reply::Connected(
                self.session
                    .as_ref()
                    .is_some_and(|session| session.account.is_some()),
            )),
            Action::Connect(opener, cancellation) => {
                self.connect(opener, &cancellation).await.map(Reply::Status)
            }
            Action::Disconnect => self.disconnect().await.map(Reply::Disconnect),
            Action::LibraryList => Ok(Reply::LibraryList(self.library_list().await)),
            Action::LibraryPut {
                epoch,
                studio_file_id,
                name,
                kind,
                source,
                bytes,
                precondition,
            } => {
                return Ok(
                    match self.library_put(
                        epoch,
                        studio_file_id,
                        name,
                        kind,
                        source,
                        bytes,
                        precondition,
                    ) {
                        Ok(transfer) => Step::Transfer(transfer),
                        Err(error) => Step::Answer(Box::new(Reply::LibraryPut(Err(error)))),
                    },
                )
            }
            Action::LibraryDelete {
                epoch,
                studio_file_id,
            } => Ok(Reply::LibraryDelete(
                self.library_delete(epoch, studio_file_id).await,
            )),
            Action::LibraryContent {
                epoch,
                studio_file_id,
            } => {
                return Ok(match self.library_content(epoch, studio_file_id) {
                    Ok(transfer) => Step::Transfer(transfer),
                    Err(error) => Step::Answer(Box::new(Reply::LibraryContent(Err(error)))),
                })
            }
        };
        reply.map(|reply| Step::Answer(Box::new(reply)))
    }
}

/// Maps a credential-store failure to `AccountError::Storage` and logs its cause.
fn storage_failure(action: &'static str) -> impl FnOnce(crate::error::Error) -> AccountError {
    move |error| {
        // `Debug`, not `Display`: the display text of a credential failure leaves its cause out.
        log::warn!("chessriddle: {action} failed: {error:?}");
        AccountError::Storage
    }
}

pub(crate) fn initialize(app: &tauri::AppHandle) -> Result<AccountOwner, AccountError> {
    let endpoints = Endpoints::new(&app.config().identifier, DEV_API_ORIGIN, DEV_WEB_ORIGIN)?;
    let credentials = Arc::new(ChessRiddleCredentials::new(&app.config().identifier));
    let worker_credentials = credentials.clone();
    let handle = app.clone();
    tauri::async_runtime::block_on(BLOCKING_GATEWAY.spawn_cancellable(
        CancellationToken::new(),
        move |_| {
            let data = AppDataDir::for_app(&handle)?;
            worker_credentials.initialize(&data)
        },
    ))
    .map_err(storage_failure("opening the account registry"))?;
    credentials.finish_interrupted_in_background();
    Ok(AccountOwner::start(credentials, endpoints, http_client()?))
}

fn owner(state: &crate::StudioState) -> Result<&AccountOwner, AccountError> {
    state.chessriddle.get().ok_or(AccountError::Unavailable)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_training_available(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<bool, AccountError> {
    Ok(owner(&state).is_ok_and(|owner| owner.available))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_training_next(
    state: tauri::State<'_, crate::StudioState>,
    request: TrainingNextRequest,
) -> Result<Option<TrainingPuzzle>, AccountError> {
    match owner(&state)?.request(Action::Next(request)).await? {
        Reply::Puzzle(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_mistake_count(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<u32, AccountError> {
    match owner(&state)?.request(Action::MistakeCount).await? {
        Reply::MistakeCount(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_training_submit(
    state: tauri::State<'_, crate::StudioState>,
    request: TrainingSubmission,
) -> Result<TrainingVerdict, AccountError> {
    match owner(&state)?.request(Action::Submit(request)).await? {
        Reply::Verdict(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_training_hint(
    state: tauri::State<'_, crate::StudioState>,
    request: TrainingHintRequest,
) -> Result<Option<String>, AccountError> {
    match owner(&state)?.request(Action::Hint(request)).await? {
        Reply::HintSquare(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_training_solving_aid(
    state: tauri::State<'_, crate::StudioState>,
    puzzle_id: i32,
) -> Result<(), AccountError> {
    match owner(&state)?
        .request(Action::SolvingAid(puzzle_id))
        .await?
    {
        Reply::SolvingAidRecorded => Ok(()),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_training_classify(
    state: tauri::State<'_, crate::StudioState>,
    request: TrainingClassifyRequest,
) -> Result<TrainingClassification, AccountError> {
    match owner(&state)?.request(Action::Classify(request)).await? {
        Reply::Classification(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_coordinates_submit(
    state: tauri::State<'_, crate::StudioState>,
    request: CoordinatesSubmission,
) -> Result<CoordinatesSaved, AccountError> {
    match owner(&state)?
        .request(Action::SubmitCoordinates(request))
        .await?
    {
        Reply::CoordinatesSaved(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

fn browser_opener(app: tauri::AppHandle) -> BrowserOpener {
    Arc::new(move |url: &str| {
        crate::infra::system_open::open_url(&app, url)
            .map_err(|_| "ChessRiddle browser failed".into())
    })
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_training_settings(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<TrainingSettings, AccountError> {
    match owner(&state)?.request(Action::Settings(None)).await? {
        Reply::Settings(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_save_training_settings(
    state: tauri::State<'_, crate::StudioState>,
    change: TrainingSettingsChange,
) -> Result<TrainingSettings, AccountError> {
    match owner(&state)?
        .request(Action::Settings(Some(change)))
        .await?
    {
        Reply::Settings(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_training_motifs(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Vec<String>, AccountError> {
    match owner(&state)?.request(Action::Motifs).await? {
        Reply::Motifs(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_training_openings(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Vec<TrainingOpening>, AccountError> {
    match owner(&state)?.request(Action::Openings).await? {
        Reply::Openings(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_open_page(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::StudioState>,
    page: WebsitePage,
) -> Result<(), AccountError> {
    match owner(&state)?
        .request(Action::OpenPage(page, browser_opener(app)))
        .await?
    {
        Reply::Opened => Ok(()),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_active_run(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Option<TrainingRun>, AccountError> {
    match owner(&state)?
        .request(Action::Run(RunRequest::Active))
        .await?
    {
        Reply::ActiveRun(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_training_plans(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Vec<RunPlan>, AccountError> {
    match owner(&state)?
        .request(Action::Run(RunRequest::Plans))
        .await?
    {
        Reply::Plans(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_start_run(
    state: tauri::State<'_, crate::StudioState>,
    start: RunStart,
    idempotency_key: String,
) -> Result<TrainingRun, AccountError> {
    match owner(&state)?
        .request(Action::Run(RunRequest::Start {
            start,
            key: idempotency_key,
        }))
        .await?
    {
        Reply::Run(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_read_run(
    state: tauri::State<'_, crate::StudioState>,
    run_id: i32,
) -> Result<TrainingRun, AccountError> {
    match owner(&state)?
        .request(Action::Run(RunRequest::Read(run_id)))
        .await?
    {
        Reply::Run(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_submit_run(
    state: tauri::State<'_, crate::StudioState>,
    request: RunSubmission,
) -> Result<RunPosition, AccountError> {
    match owner(&state)?
        .request(Action::Run(RunRequest::Submit(request)))
        .await?
    {
        Reply::RunPosition(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_abort_run(
    state: tauri::State<'_, crate::StudioState>,
    run_id: i32,
) -> Result<TrainingRun, AccountError> {
    match owner(&state)?
        .request(Action::Run(RunRequest::Abort(run_id)))
        .await?
    {
        Reply::Run(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_run_feedback(
    state: tauri::State<'_, crate::StudioState>,
    run_id: i32,
    feedback: RunFeedback,
) -> Result<TrainingRun, AccountError> {
    match owner(&state)?
        .request(Action::Run(RunRequest::Feedback(run_id, feedback)))
        .await?
    {
        Reply::Run(value) => Ok(value),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn chessriddle_account(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<AccountStatus, AccountError> {
    match owner(&state)?.request(Action::Status).await? {
        Reply::Status(status) => Ok(status),
        _ => Err(AccountError::Server),
    }
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn connect_chessriddle(
    attempt: String,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::StudioState>,
) -> Result<AccountStatus, AccountError> {
    let opener = sign_in_opener(app, window.label().to_owned(), attempt.clone());
    connect_account(
        owner(&state)?,
        &state.sign_ins,
        &attempt,
        window.label(),
        opener,
    )
    .await
}

/// Connects the account as the one ChessRiddle sign-in attempt. The account's queue waits with it;
/// its cancel and [`waiting_chessriddle_sign_in`] go past the queue.
async fn connect_account(
    owner: &AccountOwner,
    sign_ins: &Arc<SignInAttempts>,
    attempt: &str,
    window: &str,
    opener: BrowserOpener,
) -> Result<AccountStatus, AccountError> {
    let (links, id) = (sign_ins.clone(), attempt.to_owned());
    let opener: BrowserOpener = Arc::new(move |url| {
        links.set_link(&id, url);
        opener(url)
    });
    let status = sign_ins
        .run(
            SignInKind::ChessRiddle,
            attempt,
            window,
            |cancellation| async move {
                match owner.request(Action::Connect(opener, cancellation)).await? {
                    Reply::Status(status) => Ok(status),
                    _ => Err(AccountError::Server),
                }
            },
        )
        .await?;
    Ok(status)
}

/// The sign-in that runs now, for a card that was opened meanwhile. A status read would wait in
/// the queue until the sign-in is over.
#[tauri::command]
#[specta::specta]
pub(crate) fn waiting_chessriddle_sign_in(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<Option<WaitingSignIn>, AccountError> {
    Ok(state.sign_ins.waiting(SignInKind::ChessRiddle))
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn disconnect_chessriddle(
    state: tauri::State<'_, crate::StudioState>,
) -> Result<DisconnectOutcome, AccountError> {
    match owner(&state)?.request(Action::Disconnect).await? {
        Reply::Disconnect(outcome) => {
            if matches!(outcome, DisconnectOutcome::Removed { .. }) {
                if let Some(sync) = state.library_sync.get() {
                    sync.notify_account_disconnected();
                }
            }
            Ok(outcome)
        }
        _ => Err(AccountError::Server),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chessriddle_training::{TrainingMode, TrainingPuzzleType, TrainingSettingField};
    use crate::credentials::{CredentialStore, MemoryCredentialStore};
    use crate::error::Error;
    use crate::infra::test_server::{self, TestServer};

    #[test]
    fn credential_store_failures_log_their_cause() {
        let source = include_str!("chessriddle.rs");
        let silent = [".map_err(|_| ", "AccountError::Storage)"].concat();
        assert!(!source.contains(&silent));
        let helper = source
            .split_once("fn storage_failure(")
            .expect("storage failure helper")
            .1
            .split_once("\n}\n")
            .expect("helper body")
            .0;
        assert!(helper.contains("{error:?}"), "{helper}");
        let oauth = include_str!("oauth.rs");
        assert!(oauth.contains("OAuth native credential persistence failed: {source:?}"));
    }
    use axum::{
        extract::{Form, OriginalUri, State},
        http::{HeaderMap, StatusCode},
        response::{IntoResponse, Response},
        routing::{get, post},
        Json, Router,
    };
    use std::time::Instant;
    use std::{
        collections::HashMap,
        sync::{
            atomic::{AtomicBool, AtomicU16, AtomicUsize, Ordering},
            Mutex,
        },
    };

    #[derive(Default)]
    struct TestStore {
        inner: MemoryCredentialStore,
        writes: AtomicUsize,
        fail_next: AtomicBool,
        gate: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
        entered: tokio::sync::Notify,
    }

    impl CredentialStore for TestStore {
        fn set(&self, key: &str, secret: &str) -> Result<(), Error> {
            self.writes.fetch_add(1, Ordering::SeqCst);
            let gate = self.gate.lock().unwrap().take();
            if let Some(gate) = gate {
                self.entered.notify_one();
                gate.recv_timeout(Duration::from_secs(10)).unwrap();
            }
            if self.fail_next.swap(false, Ordering::SeqCst) {
                return Err(Error::CredentialRecoveryRequired);
            }
            self.inner.set(key, secret)
        }
        fn get(&self, key: &str) -> Result<Option<String>, Error> {
            self.inner.get(key)
        }
        fn delete(&self, key: &str) -> Result<(), Error> {
            self.inner.delete(key)
        }
    }

    async fn credentials(
        store: Arc<TestStore>,
        uncertain: bool,
    ) -> (tempfile::TempDir, Arc<ChessRiddleCredentials>) {
        let temp = tempfile::tempdir().unwrap();
        let credentials = Arc::new(if uncertain {
            ChessRiddleCredentials::with_uncertain_store(store)
        } else {
            ChessRiddleCredentials::with_store(store)
        });
        let manager = credentials.clone();
        let path = temp.path().to_owned();
        BLOCKING_GATEWAY
            .spawn_cancellable(CancellationToken::new(), move |_| {
                manager.initialize(&AppDataDir::for_test(&path))
            })
            .await
            .unwrap();
        (temp, credentials)
    }

    struct ServerState {
        /// Cancels this attempt while its code is being exchanged.
        cancel_at_token: Mutex<Option<(Arc<SignInAttempts>, String)>>,
        token_status: AtomicU16,
        profile_status: AtomicU16,
        profile_rating: Mutex<Option<f64>>,
        profile_unauthorized_once: AtomicBool,
        revoke_status: AtomicU16,
        /// The access token a revoke is refused with 401 for.
        revoke_refuses: Mutex<Option<String>>,
        refresh_after_removal: AtomicBool,
        token_network_failure: AtomicBool,
        revoke_network_failure: AtomicBool,
        malformed_token: AtomicBool,
        refreshes: AtomicUsize,
        profiles: AtomicUsize,
        revokes: AtomicUsize,
        forms: Mutex<Vec<HashMap<String, String>>>,
        training_queries: Mutex<Vec<String>>,
        training_not_found: AtomicBool,
        settings_patches: Mutex<Vec<serde_json::Value>>,
        training_submissions: AtomicUsize,
        delayed_submit: AtomicBool,
        too_short_submit: AtomicBool,
        hint_status: AtomicU16,
        solving_aid_status: AtomicU16,
        solving_aid_calls: AtomicUsize,
        hint_bodies: Mutex<Vec<serde_json::Value>>,
        classify_bodies: Mutex<Vec<serde_json::Value>>,
        coordinates_status: AtomicU16,
        coordinates_bodies: Mutex<Vec<serde_json::Value>>,
        openings_status: AtomicU16,
        run_status: AtomicU16,
        run_requests: Mutex<Vec<String>>,
        /// The access token of every Library transfer that arrived.
        transfer_tokens: Mutex<Vec<String>>,
        transfer_unauthorized: AtomicUsize,
        /// Library transfers are answered while this is set to true.
        transfers_open: tokio::sync::watch::Sender<bool>,
        /// Library transfers that were answered or whose client went away.
        transfers_ended: AtomicUsize,
        credentials: Arc<ChessRiddleCredentials>,
    }

    fn attribution(headers: &HeaderMap) {
        assert_eq!(headers.get("X-Client-Surface").unwrap(), "desktop");
        assert_eq!(
            headers.get("X-Client-Platform").unwrap(),
            platform().unwrap()
        );
    }

    fn training_headers(headers: &HeaderMap) {
        attribution(headers);
        assert_eq!(headers.get("X-Puzzle-Payload-Protocol-Max").unwrap(), "2");
        // Without it the server keeps this build on tactics.
        assert_eq!(headers.get("X-Desktop-Training-Protocol").unwrap(), "5");
        assert!(headers
            .get("Authorization")
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("Bearer access-"));
    }

    /// A next-puzzle action in tactic mode, as every request before positional puzzles was.
    fn next_action(
        source: TrainingSource,
        exclusions: Vec<i32>,
        difficulty: Option<i32>,
        motif: Option<String>,
    ) -> Action {
        Action::Next(TrainingNextRequest {
            source,
            mode: TrainingMode::Tactic,
            exclude_ids: exclusions,
            difficulty,
            motif,
            positional_percentage: None,
            pieces: None,
            opening_moves: None,
            opening: None,
            max_solution: None,
        })
    }

    fn training_submission() -> TrainingSubmission {
        TrainingSubmission {
            puzzle_id: 1,
            source: TrainingSource::Tactics,
            decision_fen: training::puzzle(
                include_str!("chessriddle_training_samples/puzzle_response.json").as_bytes(),
                TrainingSource::Tactics,
                TrainingMode::Tactic,
            )
            .unwrap()
            .unwrap()
            .decision_fen,
            tree: training::TrainingTreeNode {
                r#move: "e7e5".into(),
                children: vec![training::TrainingTreeNode {
                    r#move: "g1f3".into(),
                    children: vec![],
                }],
            },
            elapsed_ms: 30000,
            solution_shown: false,
            rated: true,
            idempotency_key: uuid::Uuid::new_v4().to_string(),
            motif: None,
            kind: TrainingPuzzleType::Tactic,
            classified_as: None,
            opening: None,
            evaluation_guess: None,
            language: "de-DE".into(),
        }
    }

    async fn training_next(
        State(state): State<Arc<ServerState>>,
        OriginalUri(uri): OriginalUri,
        headers: HeaderMap,
    ) -> impl IntoResponse {
        training_headers(&headers);
        state.training_queries.lock().unwrap().push(uri.to_string());
        if state
            .profile_unauthorized_once
            .swap(false, Ordering::SeqCst)
        {
            return (StatusCode::UNAUTHORIZED, "{}");
        }
        if state.training_not_found.load(Ordering::SeqCst) {
            return (StatusCode::NOT_FOUND, r#"{"code":"NOT_FOUND"}"#);
        }
        if uri.path().ends_with("/opening-blunder/next") {
            return (StatusCode::OK, OPENING_RESPONSE);
        }
        let query = uri.query().unwrap_or_default();
        if query.contains("mode=positional") {
            return (StatusCode::OK, POSITIONAL_RESPONSE);
        }
        if query.contains("mode=mixed") {
            return (StatusCode::OK, MIXED_RESPONSE);
        }
        (
            StatusCode::OK,
            include_str!("chessriddle_training_samples/puzzle_response.json"),
        )
    }

    const OPENING_RESPONSE: &str = r#"{"id":1,"puzzle_type":"OPENING_BLUNDER","opening_blunder_puzzle":{"rating":1510,"fen_position":"rnbqkbnr/pppp2pp/5p2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3","principal_variation":"f3e5 f6e5 d1h5","game_moves":"e4 e5 Nf3 f6","full_game_moves":null,"puzzle_ply":4}}"#;
    const POSITIONAL_RESPONSE: &str = r#"{"id":1,"puzzle_type":"POSITIONAL","positional_puzzle":{"positional_rating":1610,"fen_position":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","principal_variation":"e2e4 c7c5","evaluation":0.2}}"#;
    const MIXED_RESPONSE: &str = r#"{"id":1,"puzzle_type":"MIXED","mixed_puzzle":{"fen_position":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","entrance_move":"e2e4"}}"#;

    async fn training_classify(
        State(state): State<Arc<ServerState>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> impl IntoResponse {
        training_headers(&headers);
        state.classify_bodies.lock().unwrap().push(body);
        // The first guess on the server was TACTIC; the puzzle is positional.
        (
            StatusCode::OK,
            format!(
                r#"{{"classified_as":"TACTIC","resolved_type":"POSITIONAL","classification_correct":false,"puzzle":{POSITIONAL_RESPONSE}}}"#
            ),
        )
    }

    async fn training_count(headers: HeaderMap) -> &'static str {
        training_headers(&headers);
        include_str!("chessriddle_training_samples/mistake_count.json")
    }

    fn settings_response() -> serde_json::Value {
        serde_json::json!({"puzzle_difficulty_offset":250,"selected_motif":"fork","show_timer":true,"show_move_counter":true,"timer_mode":"down","timer_duration":180,"is_rated_default":false,"show_moves_on_board":true})
    }

    async fn training_settings(headers: HeaderMap) -> Json<serde_json::Value> {
        attribution(&headers);
        assert!(headers.contains_key("authorization"));
        Json(settings_response())
    }

    async fn save_training_settings(
        State(state): State<Arc<ServerState>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> Json<serde_json::Value> {
        attribution(&headers);
        assert!(headers.contains_key("authorization"));
        state.settings_patches.lock().unwrap().push(body.clone());
        let mut saved = settings_response();
        for (field, value) in body.as_object().unwrap() {
            assert!(saved.get(field).is_some(), "unknown settings field {field}");
            saved[field] = value.clone();
        }
        Json(saved)
    }

    async fn training_motifs(headers: HeaderMap) -> Json<serde_json::Value> {
        attribution(&headers);
        assert!(!headers.contains_key("authorization"));
        Json(serde_json::json!({"motifs":[{"id":1,"name":"fork","hidden":"secret"}]}))
    }

    /// Larger than the read cap of the other answers, as the real catalogue is.
    async fn training_openings(
        State(state): State<Arc<ServerState>>,
        headers: HeaderMap,
    ) -> impl IntoResponse {
        attribution(&headers);
        assert!(headers.contains_key("authorization"));
        let status = StatusCode::from_u16(state.openings_status.load(Ordering::SeqCst)).unwrap();
        let body = serde_json::json!({"version": 1, "padding": "x".repeat(MAX_RESPONSE_BYTES),
            "families": [{"familyKey": "ruy-lopez", "label": "Ruy Lopez", "count": 7,
                "popular": true, "searchAliases": ["Ruy Lopez"], "nodes": []}]});
        (status, Json(body))
    }

    async fn training_submit(
        State(state): State<Arc<ServerState>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> impl IntoResponse {
        training_headers(&headers);
        // The explanation comes in the website's language for the interface's `de-DE`.
        assert_eq!(headers.get("Accept-Language").unwrap(), "de");
        state.training_submissions.fetch_add(1, Ordering::SeqCst);
        assert!(
            uuid::Uuid::parse_str(headers.get("Idempotency-Key").unwrap().to_str().unwrap())
                .is_ok()
        );
        if state.too_short_submit.load(Ordering::SeqCst) {
            // The server keeps the flag on its final answer to a revealed line.
            return (
                StatusCode::CREATED,
                include_str!("chessriddle_training_samples/verdict_too_short.json"),
            );
        }
        assert_eq!(
            body,
            serde_json::from_str::<serde_json::Value>(include_str!(
                "chessriddle_training_samples/submit_request_line.json"
            ))
            .unwrap()
        );
        if state.delayed_submit.load(Ordering::SeqCst) {
            tokio::time::sleep(Duration::from_secs(31)).await;
        }
        (
            StatusCode::CREATED,
            include_str!("chessriddle_training_samples/verdict_correct.json"),
        )
    }

    // The mock hint route's answers, chosen through `ServerState::hint_status`: a square or none,
    // both with status 200, or the HTTP status of a refusal.
    const HINT_SQUARE: u16 = 0;
    const HINT_NONE: u16 = 1;

    /// Answers only the exact body the website's evaluation route takes.
    async fn evaluation_submit(
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> (StatusCode, Json<serde_json::Value>) {
        training_headers(&headers);
        uuid::Uuid::parse_str(headers.get("Idempotency-Key").unwrap().to_str().unwrap()).unwrap();
        assert_eq!(
            body,
            serde_json::json!({
                "eval_guess": 1.2, "time_taken_ms": 1, "is_rated": false, "is_revealed": false
            })
        );
        (
            StatusCode::CREATED,
            Json(serde_json::json!({
                "is_correct": true, "actual_eval": 1.77, "uncapped_eval": 1.77, "top_moves": [],
                "rating_change": 0, "puzzle_rating": 1500, "error": 0.57, "engine_depth": 26,
                "rated": false,
                "coach_explanation": {
                    "puzzle_id": 1, "puzzle_type": "EVALUATION", "revision": "r",
                    "locale": headers.get("Accept-Language").unwrap().to_str().unwrap(),
                    "text": "Weiß steht besser."
                }
            })),
        )
    }

    async fn training_hint(
        State(state): State<Arc<ServerState>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> impl IntoResponse {
        training_headers(&headers);
        state.hint_bodies.lock().unwrap().push(body);
        match state.hint_status.load(Ordering::SeqCst) {
            HINT_SQUARE => (StatusCode::OK, r#"{"from_square":"g1"}"#),
            HINT_NONE => (StatusCode::OK, r#"{"from_square":null}"#),
            403 => (
                StatusCode::FORBIDDEN,
                r#"{"error":{"code":"FORBIDDEN","details":{"reason":"desktop_route_forbidden"}}}"#,
            ),
            _ => (
                StatusCode::TOO_MANY_REQUESTS,
                r#"{"error":{"code":"RATE_LIMITED"}}"#,
            ),
        }
    }

    /// The mock solving-aid route: 204 without a body, or the refusal `solving_aid_status` names.
    async fn solving_aid(State(state): State<Arc<ServerState>>, headers: HeaderMap) -> Response {
        training_headers(&headers);
        state.solving_aid_calls.fetch_add(1, Ordering::SeqCst);
        let status = StatusCode::from_u16(state.solving_aid_status.load(Ordering::SeqCst)).unwrap();
        match status {
            StatusCode::NO_CONTENT => status.into_response(),
            StatusCode::FORBIDDEN => (
                status,
                r#"{"error":{"code":"FORBIDDEN","details":{"reason":"desktop_route_forbidden"}}}"#,
            )
                .into_response(),
            _ => (status, r#"{"error":{"code":"OTHER"}}"#).into_response(),
        }
    }

    async fn token(
        State(state): State<Arc<ServerState>>,
        headers: HeaderMap,
        Form(form): Form<HashMap<String, String>>,
    ) -> Response {
        attribution(&headers);
        if state.refresh_after_removal.load(Ordering::SeqCst) {
            assert!(
                state.credentials.list().await.unwrap().is_empty(),
                "disconnect refresh must follow local removal"
            );
        }
        state.forms.lock().unwrap().push(form);
        if let Some((sign_ins, attempt)) = state.cancel_at_token.lock().unwrap().take() {
            sign_ins.cancel(&attempt);
            assert!(sign_ins.waiting(SignInKind::ChessRiddle).is_some());
        }
        let generation = state.refreshes.fetch_add(1, Ordering::SeqCst) + 1;
        if state.token_network_failure.load(Ordering::SeqCst) {
            return broken_response();
        }
        let status = state.token_status.load(Ordering::SeqCst);
        let body = if state.malformed_token.load(Ordering::SeqCst) {
            serde_json::json!({"access_token": "invalid-response"})
        } else if status == 200 {
            serde_json::json!({"access_token": format!("access-{generation}"), "refresh_token": format!("refresh-{generation}"), "expires_in": 3600, "token_type": "Bearer"})
        } else {
            serde_json::json!({"error": "invalid_grant", "error_description": "must-never-leak"})
        };
        (StatusCode::from_u16(status).unwrap(), Json(body)).into_response()
    }

    const USER_ID: &str = "22222222-2222-4222-8222-222222222222";

    async fn profile(
        State(state): State<Arc<ServerState>>,
        headers: HeaderMap,
    ) -> (StatusCode, Json<serde_json::Value>) {
        attribution(&headers);
        assert!(headers
            .get("Authorization")
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("Bearer access-"));
        state.profiles.fetch_add(1, Ordering::SeqCst);
        let mut body = serde_json::json!({
            "id": USER_ID, "username": "Player", "permissions": {"tier": "gold"}
        });
        if let Some(rating) = *state.profile_rating.lock().unwrap() {
            body["tactic_rating"] = serde_json::json!(rating);
            body["positional_rating"] = serde_json::json!(rating - 100.0);
            body["visualization_rating"] = serde_json::json!(rating - 200.0);
            body["evaluation_rating"] = serde_json::json!(rating - 300.0);
            body["best_find_square_score"] = serde_json::json!(23);
            body["best_name_square_score"] = serde_json::json!(0);
        }
        (
            if state
                .profile_unauthorized_once
                .swap(false, Ordering::SeqCst)
            {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::from_u16(state.profile_status.load(Ordering::SeqCst)).unwrap()
            },
            Json(body),
        )
    }

    fn broken_response() -> Response {
        axum::body::StreamBody::new(futures_util::stream::once(async {
            Err::<bytes::Bytes, std::io::Error>(std::io::Error::other("fixture transport failure"))
        }))
        .into_response()
    }

    async fn revoke(State(state): State<Arc<ServerState>>, headers: HeaderMap) -> Response {
        attribution(&headers);
        assert!(
            state.credentials.list().await.unwrap().is_empty(),
            "revoke must follow local removal"
        );
        state.revokes.fetch_add(1, Ordering::SeqCst);
        let bearer = headers.get("Authorization").unwrap().to_str().unwrap();
        let access = bearer.strip_prefix("Bearer ").unwrap();
        assert!(access.starts_with("access-"));
        if state.revoke_refuses.lock().unwrap().as_deref() == Some(access) {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        if state.revoke_network_failure.load(Ordering::SeqCst) {
            return broken_response();
        }
        StatusCode::from_u16(state.revoke_status.load(Ordering::SeqCst))
            .unwrap()
            .into_response()
    }

    async fn coordinates_submit(
        State(state): State<Arc<ServerState>>,
        headers: HeaderMap,
        Json(body): Json<serde_json::Value>,
    ) -> axum::response::Response {
        attribution(&headers);
        assert!(headers.contains_key("Authorization"));
        state.coordinates_bodies.lock().unwrap().push(body);
        let status = state.coordinates_status.load(Ordering::SeqCst);
        let answer = match status {
            200 | 201 => serde_json::json!({
                "id": 1, "mode": "findSquare", "score": 23,
                "created_at": "2026-12-17T10:00:00Z", "is_new_record": status == 201,
            }),
            _ => serde_json::json!({
                "error": {"code": "FORBIDDEN", "details": {"reason": "desktop_route_forbidden"}},
            }),
        };
        (StatusCode::from_u16(status).unwrap(), Json(answer)).into_response()
    }

    /// Every route of the website's training sessions; it keeps what was asked, key included.
    async fn training_runs(
        State(state): State<Arc<ServerState>>,
        method: axum::http::Method,
        uri: axum::http::Uri,
        headers: HeaderMap,
        body: String,
    ) -> axum::response::Response {
        attribution(&headers);
        assert!(headers.contains_key("Authorization"));
        let key = headers
            .get("Idempotency-Key")
            .map_or("-", |key| key.to_str().unwrap());
        let asked = format!("{method} {uri} {key}");
        state.run_requests.lock().unwrap().push(asked);
        let path = uri.path();
        let status = state.run_status.load(Ordering::SeqCst);
        let answer = match status {
            204 => return StatusCode::NO_CONTENT.into_response(),
            403 => serde_json::json!({"error": {"code": "FORBIDDEN",
                "details": {"reason": "tier_required", "required_tier": "gold"}}}),
            404 => serde_json::json!({"error": {"code": "NOT_FOUND"}}),
            409 => serde_json::json!({"error": {"code": "CONFLICT",
                "details": {"reason": "training_result_sequence_mismatch"}}}),
            _ if path.ends_with("/plans") => serde_json::json!({"plans": []}),
            _ if path.ends_with("/submit") => {
                assert!(serde_json::from_str::<serde_json::Value>(&body)
                    .unwrap()
                    .is_object());
                serde_json::json!({"current_section_index": 1, "current_puzzle_index": 0,
                    "session_completed": false, "results_count": 2})
            }
            _ => {
                let mut run = runs::tests::run_wire();
                // Longer than the bound of the other answers.
                run["comment"] = serde_json::json!("x".repeat(2 * MAX_RESPONSE_BYTES));
                run
            }
        };
        (StatusCode::from_u16(status).unwrap(), Json(answer)).into_response()
    }

    const STUDIO_FILE_ID: &str = "11111111-1111-4111-8111-111111111111";

    /// Counts its transfer as ended when the handler returns, or is dropped with its connection.
    struct EndedTransfer(Arc<ServerState>);

    impl Drop for EndedTransfer {
        fn drop(&mut self) {
            self.0.transfers_ended.fetch_add(1, Ordering::SeqCst);
        }
    }

    async fn library_transfer(
        State(state): State<Arc<ServerState>>,
        headers: HeaderMap,
        _body: bytes::Bytes,
    ) -> Response {
        let _ended = EndedTransfer(state.clone());
        let token = headers["Authorization"].to_str().unwrap().to_owned();
        state.transfer_tokens.lock().unwrap().push(token);
        let mut open = state.transfers_open.subscribe();
        open.wait_for(|open| *open).await.unwrap();
        let refused =
            state
                .transfer_unauthorized
                .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |left| {
                    left.checked_sub(1)
                });
        if refused.is_ok() {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        Json(serde_json::json!({
            "studio_file_id": STUDIO_FILE_ID, "name": "Alpha", "kind": "games",
            "content_sha256": "0".repeat(64), "version": 1, "size_bytes": 7, "game_count": 1,
            "updated_at": "2026-12-26T00:00:00Z",
        }))
        .into_response()
    }

    struct Fixture {
        endpoints: Endpoints,
        state: Arc<ServerState>,
        /// Stops serving when the fixture is dropped.
        _server: TestServer,
    }

    impl Fixture {
        fn new(credentials: Arc<ChessRiddleCredentials>) -> Self {
            let state = Arc::new(ServerState {
                cancel_at_token: Mutex::new(None),
                token_status: AtomicU16::new(200),
                profile_status: AtomicU16::new(200),
                profile_rating: Mutex::new(Some(1550.0)),
                profile_unauthorized_once: AtomicBool::new(false),
                revoke_status: AtomicU16::new(204),
                revoke_refuses: Mutex::default(),
                refresh_after_removal: AtomicBool::new(false),
                token_network_failure: AtomicBool::new(false),
                revoke_network_failure: AtomicBool::new(false),
                malformed_token: AtomicBool::new(false),
                refreshes: AtomicUsize::new(0),
                profiles: AtomicUsize::new(0),
                revokes: AtomicUsize::new(0),
                forms: Mutex::new(Vec::new()),
                training_queries: Mutex::new(Vec::new()),
                training_not_found: AtomicBool::new(false),
                settings_patches: Mutex::new(Vec::new()),
                training_submissions: AtomicUsize::new(0),
                delayed_submit: AtomicBool::new(false),
                too_short_submit: AtomicBool::new(false),
                hint_status: AtomicU16::new(HINT_SQUARE),
                solving_aid_status: AtomicU16::new(204),
                solving_aid_calls: AtomicUsize::new(0),
                hint_bodies: Mutex::new(Vec::new()),
                classify_bodies: Mutex::new(Vec::new()),
                coordinates_status: AtomicU16::new(201),
                coordinates_bodies: Mutex::new(Vec::new()),
                openings_status: AtomicU16::new(200),
                run_status: AtomicU16::new(200),
                run_requests: Mutex::new(Vec::new()),
                transfer_tokens: Mutex::new(Vec::new()),
                transfer_unauthorized: AtomicUsize::new(0),
                transfers_open: tokio::sync::watch::channel(false).0,
                transfers_ended: AtomicUsize::new(0),
                credentials,
            });
            let router = Router::new()
                .route("/api/v1/desktop-auth/token", post(token))
                .route("/api/v1/users/me", get(profile))
                .route(
                    "/api/v1/users/me/settings",
                    get(training_settings).patch(save_training_settings),
                )
                .route("/api/v1/puzzles/motifs", get(training_motifs))
                .route("/api/v1/desktop-auth/revoke", post(revoke))
                .route("/api/v1/puzzles/next", get(training_next))
                .route("/api/v1/puzzles/opening-blunder/next", get(training_next))
                .route(
                    "/api/v1/puzzles/opening-blunder/openings/catalog",
                    get(training_openings),
                )
                .route("/api/v1/puzzles/mistakes/next", get(training_next))
                .route("/api/v1/puzzles/mistakes/count", get(training_count))
                .route("/api/v1/puzzles/1/submit", post(training_submit))
                .route(
                    "/api/v1/puzzles/evaluation/1/submit",
                    post(evaluation_submit),
                )
                .route("/api/v1/puzzles/1/hint", post(training_hint))
                .route("/api/v1/puzzles/1/solving-aid", post(solving_aid))
                .route("/api/v1/puzzles/1/classify", post(training_classify))
                .route("/api/v1/coordinates/submit", post(coordinates_submit))
                .route("/api/v1/training/*rest", axum::routing::any(training_runs))
                .route(
                    "/api/v1/library/studio-files/:id",
                    axum::routing::put(library_transfer),
                )
                .route(
                    "/api/v1/library/studio-files/:id/content",
                    get(library_transfer),
                )
                .with_state(state.clone());
            let server = test_server::serve(router);
            let origin = server.url("");
            Self {
                endpoints: Endpoints::new(
                    "com.chessriddle.studio.dev",
                    Some(&origin),
                    Some(&origin),
                )
                .unwrap(),
                state,
                _server: server,
            }
        }

        fn owner(&self) -> AccountOwner {
            AccountOwner::start(
                self.state.credentials.clone(),
                self.endpoints.clone(),
                http_client().unwrap(),
            )
        }
    }

    fn connected(reply: Reply) -> AccountProfile {
        match reply {
            Reply::Status(AccountStatus::Connected { account, .. }) => account,
            _ => panic!("expected connected"),
        }
    }

    #[test]
    fn profile_ratings_are_optional_and_invalid_ratings_leave_the_profile_valid() {
        for (rating, expected) in [
            (None, None),
            (Some(serde_json::json!(1550)), Some(1550.0)),
            (Some(serde_json::Value::Null), None),
            (Some(serde_json::json!("NaN")), None),
            (Some(serde_json::json!("Infinity")), None),
        ] {
            for field in [
                "tactic_rating",
                "positional_rating",
                "visualization_rating",
                "evaluation_rating",
            ] {
                let mut wire = serde_json::json!({"username":"Player","permissions":{"tier":"gold"},"secret":"hidden"});
                if let Some(rating) = rating.clone() {
                    wire[field] = rating;
                }
                let profile: UserResponse = serde_json::from_value(wire).unwrap();
                let read = match field {
                    "tactic_rating" => &profile.tactic_rating,
                    "positional_rating" => &profile.positional_rating,
                    "visualization_rating" => &profile.visualization_rating,
                    _ => &profile.evaluation_rating,
                };
                assert_eq!(finite_rating(read.as_ref()), expected, "{field}");
                assert_eq!(profile.username.as_deref(), Some("Player"));
            }
        }
    }

    #[test]
    fn a_missing_or_unusable_id_leaves_the_profile_valid() {
        for (id, expected) in [
            (None, None),
            (Some(serde_json::json!(USER_ID)), Some(USER_ID)),
            (Some(serde_json::Value::Null), None),
            (Some(serde_json::json!("")), None),
            (Some(serde_json::json!(7)), None),
        ] {
            let mut wire =
                serde_json::json!({"username": "Player", "permissions": {"tier": "gold"}});
            if let Some(id) = id {
                wire["id"] = id;
            }
            let profile: UserResponse = serde_json::from_value(wire).unwrap();
            assert_eq!(user_id(profile.id.as_ref()).as_deref(), expected);
        }
    }

    #[tokio::test]
    async fn the_same_account_keeps_its_id_under_the_new_handle_of_a_new_sign_in() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        let before = connected(owner.request(Action::Status).await.unwrap());
        assert_eq!(before.user_id.as_deref(), Some(USER_ID));

        // The website ended the session: the refresh is answered with `invalid_grant`.
        fixture.state.profile_status.store(401, Ordering::SeqCst);
        fixture.state.token_status.store(400, Ordering::SeqCst);
        assert_eq!(
            owner.status_for_test().await,
            Ok(AccountStatus::ReconnectNeeded)
        );
        fixture.state.profile_status.store(200, Ordering::SeqCst);
        fixture.state.token_status.store(200, Ordering::SeqCst);

        let (status, _) = owner.connect_for_test().await;
        let after = connected(Reply::Status(status.unwrap()));
        assert_ne!(after.handle, before.handle);
        assert_eq!(after.user_id, before.user_id);
    }

    #[tokio::test]
    async fn profile_rating_reaches_the_account_dto_through_the_owner() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        let account = connected(owner.request(Action::Status).await.unwrap());
        assert_eq!(account.tactic_rating, Some(1550.0));
        assert_eq!(account.positional_rating, Some(1450.0));
        assert_eq!(account.visualization_rating, Some(1350.0));
        assert_eq!(account.evaluation_rating, Some(1250.0));
        assert_eq!(account.best_find_square_score, Some(23));
        // The server's 0 says that no round counted yet.
        assert_eq!(account.best_name_square_score, None);
        *fixture.state.profile_rating.lock().unwrap() = None;
        let account = connected(owner.request(Action::Status).await.unwrap());
        assert_eq!(account.tactic_rating, None);
        assert_eq!(account.positional_rating, None);
        assert_eq!(account.visualization_rating, None);
        assert_eq!(account.evaluation_rating, None);
        assert_eq!(account.best_find_square_score, None);
        assert_eq!(fixture.state.profiles.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn invalid_training_values_are_rejected_by_the_owner_before_http() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        let valid = TrainingSettings {
            difficulty: 250,
            motif: Some("fork".into()),
            show_timer: true,
            show_move_counter: true,
            timer_mode: "down".into(),
            timer_duration: 180,
            rated_default: false,
            show_moves: true,
            show_entrance_move: true,
            positional_percentage: 50,
            pre_moves: 3,
            pieces: 6,
            opening_moves: 8,
            show_opening_moves: false,
            voice_output: false,
            voice_speed: 100,
            last_quickstart: None,
        };
        let mut invalid_settings = Vec::new();
        for positional_percentage in [0, 5, 55, 95, 100] {
            invalid_settings.push(TrainingSettings {
                positional_percentage,
                ..valid.clone()
            });
        }
        for difficulty in [-501, -1, 1, 501] {
            invalid_settings.push(TrainingSettings {
                difficulty,
                ..valid.clone()
            });
            assert!(matches!(
                owner
                    .request(next_action(
                        TrainingSource::Tactics,
                        vec![],
                        Some(difficulty),
                        None
                    ))
                    .await,
                Err(AccountError::InvalidRequest)
            ));
        }
        for motif in ["", "a_b", "ä", &"a".repeat(51)] {
            invalid_settings.push(TrainingSettings {
                motif: Some(motif.into()),
                ..valid.clone()
            });
            assert!(matches!(
                owner
                    .request(next_action(
                        TrainingSource::Tactics,
                        vec![],
                        None,
                        Some(motif.into())
                    ))
                    .await,
                Err(AccountError::InvalidRequest)
            ));
            let mut request = training_submission();
            request.motif = Some(motif.into());
            assert!(matches!(
                owner.request(Action::Submit(request)).await,
                Err(AccountError::InvalidRequest)
            ));
        }
        for timer_mode in ["", "sideways"] {
            invalid_settings.push(TrainingSettings {
                timer_mode: timer_mode.into(),
                ..valid.clone()
            });
        }
        for timer_duration in [0, 3601] {
            invalid_settings.push(TrainingSettings {
                timer_duration,
                ..valid.clone()
            });
        }
        let changes = invalid_settings
            .into_iter()
            .map(|settings| TrainingSettingsChange {
                settings,
                fields: vec![TrainingSettingField::ShowMoves],
            })
            .chain([TrainingSettingsChange {
                settings: valid.clone(),
                fields: vec![],
            }]);
        for change in changes {
            assert!(matches!(
                owner.request(Action::Settings(Some(change))).await,
                Err(AccountError::InvalidRequest)
            ));
            assert!(fixture.state.settings_patches.lock().unwrap().is_empty());
        }
        for (difficulty, motif) in [(Some(0), None), (None, Some("fork".into()))] {
            assert!(matches!(
                owner
                    .request(next_action(
                        TrainingSource::Mistakes,
                        vec![],
                        difficulty,
                        motif
                    ))
                    .await,
                Err(AccountError::InvalidRequest)
            ));
        }
        let mut request = training_submission();
        request.source = TrainingSource::Mistakes;
        request.motif = Some("fork".into());
        assert!(matches!(
            owner.request(Action::Submit(request)).await,
            Err(AccountError::InvalidRequest)
        ));
        assert!(fixture.state.training_queries.lock().unwrap().is_empty());
        assert_eq!(fixture.state.training_submissions.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn training_settings_motifs_and_filters_use_the_native_boundary() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        assert!(
            matches!(owner.request(Action::Motifs).await.unwrap(), Reply::Motifs(names) if names == ["fork"])
        );
        assert!(
            matches!(owner.request(Action::Openings).await.unwrap(), Reply::Openings(openings) if openings.len() == 1 && openings[0].key == "ruy-lopez")
        );
        fixture.state.openings_status.store(429, Ordering::SeqCst);
        assert!(matches!(
            owner.request(Action::Openings).await,
            Err(AccountError::RateLimited)
        ));
        let settings = match owner.request(Action::Settings(None)).await.unwrap() {
            Reply::Settings(value) => value,
            _ => panic!("expected settings"),
        };
        assert_eq!(settings.difficulty, 250);
        assert!(!settings.rated_default);
        assert!(settings.show_moves);
        // A save sends only the fields it names, so a value changed on the website survives.
        let saved = match owner
            .request(Action::Settings(Some(TrainingSettingsChange {
                settings: TrainingSettings {
                    show_moves: false,
                    show_entrance_move: true,
                    timer_duration: 60,
                    ..settings.clone()
                },
                fields: vec![TrainingSettingField::ShowMoves],
            })))
            .await
            .unwrap()
        {
            Reply::Settings(value) => value,
            _ => panic!("expected settings"),
        };
        assert_eq!(
            fixture
                .state
                .settings_patches
                .lock()
                .unwrap()
                .last()
                .unwrap(),
            &serde_json::json!({"show_moves_on_board": false})
        );
        assert!(!saved.show_moves);
        assert_eq!(saved.timer_duration, 180);
        owner
            .request(next_action(
                TrainingSource::Tactics,
                vec![],
                Some(-250),
                Some("fork".into()),
            ))
            .await
            .unwrap();
        assert_eq!(
            fixture
                .state
                .training_queries
                .lock()
                .unwrap()
                .last()
                .unwrap(),
            "/api/v1/puzzles/next?mode=tactic&difficulty=-250&motif=fork"
        );
        for (mode, percentage, opening_moves, query, kind) in [
            (
                TrainingMode::OpeningBlunder,
                None,
                Some(8),
                "/api/v1/puzzles/opening-blunder/next?difficulty=250&max_ply=16",
                Some(training::TrainingPuzzleType::OpeningBlunder),
            ),
            (
                TrainingMode::Positional,
                None,
                None,
                "/api/v1/puzzles/next?mode=positional&difficulty=250",
                Some(training::TrainingPuzzleType::Positional),
            ),
            (
                TrainingMode::Mixed,
                Some(30),
                None,
                "/api/v1/puzzles/next?mode=mixed&difficulty=250&positional_percentage=30&masked=true",
                None,
            ),
        ] {
            let reply = owner
                .request(Action::Next(TrainingNextRequest {
                    source: TrainingSource::Tactics,
                    mode,
                    exclude_ids: vec![],
                    difficulty: Some(250),
                    motif: None,
                    positional_percentage: percentage,
                    pieces: None,
                    opening_moves,
                    opening: None,
                    max_solution: None,
                }))
                .await
                .unwrap();
            let Reply::Puzzle(Some(puzzle)) = reply else {
                panic!("expected a puzzle");
            };
            assert_eq!(puzzle.kind, kind);
            assert_eq!(
                fixture
                    .state
                    .training_queries
                    .lock()
                    .unwrap()
                    .last()
                    .unwrap(),
                query
            );
        }
        let classified = owner
            .request(Action::Classify(training::TrainingClassifyRequest {
                puzzle_id: 1,
                decision_fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
                guess: training::TrainingPuzzleType::Positional,
            }))
            .await
            .unwrap();
        let Reply::Classification(classified) = classified else {
            panic!("expected a classification");
        };
        assert_eq!(
            fixture.state.classify_bodies.lock().unwrap().as_slice(),
            [serde_json::json!({"classified_as": "POSITIONAL"})]
        );
        // The server's first guess wins over the one just sent.
        assert_eq!(
            classified.classified_as,
            training::TrainingPuzzleType::Tactic
        );
        assert!(!classified.correct);
        assert_eq!(
            classified.puzzle.kind,
            Some(training::TrainingPuzzleType::Positional)
        );
        let sent = fixture.state.training_queries.lock().unwrap().len();
        for (mode, motif, percentage) in [
            (TrainingMode::Positional, Some("fork".into()), None),
            (TrainingMode::Mixed, None, None),
            (TrainingMode::Tactic, None, Some(50)),
        ] {
            assert!(matches!(
                owner
                    .request(Action::Next(TrainingNextRequest {
                        source: TrainingSource::Tactics,
                        mode,
                        exclude_ids: vec![],
                        difficulty: Some(0),
                        motif,
                        positional_percentage: percentage,
                        pieces: None,
                        opening_moves: None,
                        opening: None,
                        max_solution: None,
                    }))
                    .await,
                Err(AccountError::InvalidRequest)
            ));
        }
        assert_eq!(fixture.state.training_queries.lock().unwrap().len(), sent);
        for (source, difficulty, motif) in [
            (TrainingSource::Tactics, Some(1), None),
            (TrainingSource::Tactics, None, Some("bad/value".into())),
            (TrainingSource::Mistakes, Some(0), None),
            (TrainingSource::Mistakes, None, Some("fork".into())),
        ] {
            assert!(matches!(
                owner
                    .request(next_action(source, vec![], difficulty, motif))
                    .await,
                Err(AccountError::InvalidRequest)
            ));
        }
        assert_eq!(fixture.state.training_queries.lock().unwrap().len(), sent);
        let expected = format!("{}/", fixture.endpoints.web_origin);
        owner
            .request(Action::OpenPage(
                WebsitePage::Home,
                Arc::new(move |url| {
                    assert_eq!(url, expected);
                    Ok(())
                }),
            ))
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn tactics_next_not_found_yields_no_match() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        fixture
            .state
            .training_not_found
            .store(true, Ordering::SeqCst);
        let owner = fixture.owner();
        assert!(matches!(
            owner
                .request(next_action(
                    TrainingSource::Tactics,
                    vec![],
                    Some(-250),
                    Some("fork".into()),
                ))
                .await,
            Err(AccountError::NoMatch)
        ));
    }

    #[tokio::test]
    async fn mistakes_next_not_found_keeps_server_error() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        fixture
            .state
            .training_not_found
            .store(true, Ordering::SeqCst);
        let owner = fixture.owner();
        assert!(matches!(
            owner
                .request(next_action(TrainingSource::Mistakes, vec![], None, None))
                .await,
            Err(AccountError::Server)
        ));
    }

    #[tokio::test]
    async fn training_query_repeats_exclusions_and_shares_authentication_retry() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        fixture
            .state
            .profile_unauthorized_once
            .store(true, Ordering::SeqCst);
        assert!(matches!(
            owner
                .request(next_action(
                    TrainingSource::Mistakes,
                    vec![9, 10],
                    None,
                    None
                ))
                .await
                .unwrap(),
            Reply::Puzzle(Some(_))
        ));
        let query = fixture
            .state
            .training_queries
            .lock()
            .unwrap()
            .last()
            .unwrap()
            .clone();
        let url = url::Url::parse(&format!("http://127.0.0.1{query}")).unwrap();
        assert_eq!(
            url.query_pairs().collect::<Vec<_>>(),
            [
                ("exclude_ids".into(), "9".into()),
                ("exclude_ids".into(), "10".into())
            ]
        );
        assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 2);
        assert!(matches!(
            owner.request(Action::MistakeCount).await.unwrap(),
            Reply::MistakeCount(1)
        ));
        assert!(matches!(
            owner
                .request(next_action(TrainingSource::Tactics, vec![], None, None))
                .await
                .unwrap(),
            Reply::Puzzle(Some(_))
        ));
        assert_eq!(
            fixture
                .state
                .training_queries
                .lock()
                .unwrap()
                .last()
                .unwrap(),
            "/api/v1/puzzles/next?mode=tactic&difficulty=0"
        );
        assert!(matches!(
            owner
                .request(next_action(
                    TrainingSource::Mistakes,
                    vec![1; 51],
                    None,
                    None
                ))
                .await,
            Err(AccountError::InvalidRequest)
        ));
    }

    #[tokio::test]
    async fn training_hint_sends_the_native_position_and_maps_each_answer() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        let decision_fen = training_submission().decision_fen;
        let request = || TrainingHintRequest {
            puzzle_id: 1,
            decision_fen: decision_fen.clone(),
            moves: vec!["e7e5".into(), "g1f3".into()],
        };
        assert!(matches!(
            owner.request(Action::Hint(request())).await,
            Ok(Reply::HintSquare(Some(square))) if square == "g1"
        ));
        let expected = training::hint_body(&request()).unwrap();
        assert_eq!(
            fixture.state.hint_bodies.lock().unwrap().as_slice(),
            [serde_json::to_value(expected).unwrap()]
        );
        for (status, expected) in [
            (HINT_NONE, Ok(None)),
            (403, Err(AccountError::UpdateRequired)),
            (429, Err(AccountError::RateLimited)),
        ] {
            fixture.state.hint_status.store(status, Ordering::SeqCst);
            let reply = owner
                .request(Action::Hint(request()))
                .await
                .map(|reply| match reply {
                    Reply::HintSquare(square) => square,
                    _ => panic!("hint answered with another reply"),
                });
            assert_eq!(reply, expected, "{status}");
        }
        // An illegal line is refused before anything is sent.
        let sent = fixture.state.hint_bodies.lock().unwrap().len();
        assert!(matches!(
            owner
                .request(Action::Hint(TrainingHintRequest {
                    moves: vec!["e7e4".into()],
                    ..request()
                }))
                .await,
            Err(AccountError::InvalidRequest)
        ));
        assert_eq!(fixture.state.hint_bodies.lock().unwrap().len(), sent);
    }

    #[tokio::test]
    async fn a_shown_solving_aid_is_reported_and_each_answer_mapped() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        for (status, expected) in [
            (204, Ok(())),
            // Only the documented answer counts as recorded.
            (200, Err(AccountError::Server)),
            (403, Err(AccountError::UpdateRequired)),
            (429, Err(AccountError::RateLimited)),
            (500, Err(AccountError::Server)),
        ] {
            fixture
                .state
                .solving_aid_status
                .store(status, Ordering::SeqCst);
            let reply = owner
                .request(Action::SolvingAid(1))
                .await
                .map(|reply| match reply {
                    Reply::SolvingAidRecorded => (),
                    _ => panic!("solving aid answered with another reply"),
                });
            assert_eq!(reply, expected, "{status}");
        }
        assert_eq!(fixture.state.solving_aid_calls.load(Ordering::SeqCst), 5);
        // An impossible puzzle is refused before anything is sent.
        assert!(matches!(
            owner.request(Action::SolvingAid(0)).await,
            Err(AccountError::InvalidRequest)
        ));
        assert_eq!(fixture.state.solving_aid_calls.load(Ordering::SeqCst), 5);
    }

    #[tokio::test]
    async fn a_coordinates_round_is_saved_on_the_account() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        let request = || CoordinatesSubmission {
            mode: training::CoordinatesMode::FindSquare,
            score: 23,
            attempt_id: "550e8400-e29b-41d4-a716-446655440000".into(),
            finished_at: 1_765_620_000_000.0,
        };
        for (status, expected) in [
            (201, Ok(true)),
            (200, Ok(false)),
            (403, Err(AccountError::UpdateRequired)),
        ] {
            fixture
                .state
                .coordinates_status
                .store(status, Ordering::SeqCst);
            let reply = owner
                .request(Action::SubmitCoordinates(request()))
                .await
                .map(|reply| match reply {
                    Reply::CoordinatesSaved(saved) => saved.new_record,
                    _ => panic!("a round answered with another reply"),
                });
            assert_eq!(reply, expected, "{status}");
        }
        let expected = serde_json::to_value(training::coordinates_body(&request()).unwrap());
        assert_eq!(
            fixture.state.coordinates_bodies.lock().unwrap().as_slice(),
            vec![expected.unwrap(); 3]
        );
    }

    #[tokio::test]
    async fn each_run_request_reaches_its_route_and_a_retry_keeps_its_key() {
        const KEY: &str = "650e8400-e29b-41d4-a716-446655440000";
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        let submission = || RunSubmission {
            run_id: 41,
            section_index: 0,
            exercise_index: 1,
            expected_results: 1,
            item: runs::RunItem::Coordinates { score: 3 },
            seconds: 30.0,
            section_complete: false,
            jump: None,
            idempotency_key: KEY.into(),
        };
        let start = || RunRequest::Start {
            start: RunStart::Plan {
                plan_id: KEY.into(),
                minutes: 30,
            },
            key: KEY.into(),
        };
        let feedback = || {
            let right = runs::RunFeel::Right;
            RunFeedback {
                difficulty: right,
                variety: right,
                warmup_length: right,
                main_length: right,
                cooldown_length: right,
                comment: String::new(),
            }
        };
        let ask = |request| owner.request(Action::Run(request));
        assert!(matches!(
            ask(RunRequest::Active).await,
            Ok(Reply::ActiveRun(Some(run))) if run.id == 41
        ));
        assert!(matches!(ask(RunRequest::Plans).await, Ok(Reply::Plans(_))));
        assert!(matches!(ask(start()).await, Ok(Reply::Run(_))));
        assert!(matches!(ask(RunRequest::Read(41)).await, Ok(Reply::Run(_))));
        for _ in 0..2 {
            assert!(matches!(
                ask(RunRequest::Submit(submission())).await,
                Ok(Reply::RunPosition(position)) if position.results == 2
            ));
        }
        assert!(matches!(
            ask(RunRequest::Abort(41)).await,
            Ok(Reply::Run(_))
        ));
        assert!(matches!(
            ask(RunRequest::Feedback(41, feedback())).await,
            Ok(Reply::Run(_))
        ));
        let root = "/api/v1/training";
        assert_eq!(
            *fixture.state.run_requests.lock().unwrap(),
            [
                format!("GET {root}/sessions/active -"),
                format!("GET {root}/plans?per_page=100 -"),
                format!("POST {root}/sessions {KEY}"),
                format!("GET {root}/sessions/41 -"),
                format!("POST {root}/sessions/41/submit {KEY}"),
                format!("POST {root}/sessions/41/submit {KEY}"),
                format!("POST {root}/sessions/41/abort -"),
                format!("POST {root}/sessions/41/feedback -"),
            ]
        );
        let answer = |status| {
            fixture.state.run_status.store(status, Ordering::SeqCst);
        };
        answer(204);
        assert!(matches!(
            ask(RunRequest::Active).await,
            Ok(Reply::ActiveRun(None))
        ));
        for (status, expected) in [
            (403, AccountError::GoldRequired),
            (404, AccountError::NotFound),
            (409, AccountError::Server),
        ] {
            answer(status);
            let refused = ask(RunRequest::Submit(submission())).await;
            assert_eq!(refused.err(), Some(expected), "{status}");
        }
    }

    #[test]
    fn only_the_fixed_website_pages_have_a_link() {
        let plan = |plan_id: &str| WebsitePage::TrainingPlan {
            plan_id: plan_id.into(),
        };
        let id = "550e8400-e29b-41d4-a716-446655440000";
        for (page, path) in [
            (WebsitePage::Home, "/".to_owned()),
            (WebsitePage::Upgrade, "/subscription".to_owned()),
            (WebsitePage::TrainingPlans, "/training".to_owned()),
            (plan(id), format!("/training/plans/{id}")),
        ] {
            assert_eq!(page.path(), Ok(path));
        }
        assert_eq!(plan("../x").path(), Err(AccountError::InvalidRequest));
    }

    #[tokio::test]
    async fn training_submit_uses_supplied_decision_without_a_previous_fetch() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        let reply = owner
            .request(Action::Submit(training_submission()))
            .await
            .unwrap();
        assert!(matches!(
            reply,
            Reply::Verdict(TrainingVerdict {
                is_correct: true,
                ..
            })
        ));
        assert!(fixture.state.training_queries.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_estimate_goes_to_the_evaluation_route() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let reply = fixture
            .owner()
            .request(Action::Submit(TrainingSubmission {
                tree: training::TrainingTreeNode {
                    r#move: String::new(),
                    children: vec![],
                },
                elapsed_ms: 1,
                rated: false,
                solution_shown: false,
                motif: None,
                kind: TrainingPuzzleType::Evaluation,
                evaluation_guess: Some(1.2),
                ..training_submission()
            }))
            .await
            .unwrap();
        let Reply::Verdict(verdict) = reply else {
            panic!("expected a verdict");
        };
        let evaluation = verdict.evaluation.unwrap();
        assert_eq!((evaluation.lower, evaluation.upper), (1.1, 2.5));
        let explanation = verdict.explanation.unwrap();
        assert_eq!(
            (explanation.language.as_str(), explanation.text.as_str()),
            ("de", "Weiß steht besser.")
        );
        assert_eq!(fixture.state.training_submissions.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn training_submit_makes_a_revealed_too_short_verdict_final() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        fixture.state.too_short_submit.store(true, Ordering::SeqCst);
        let owner = fixture.owner();
        for (solution_shown, too_short) in [(false, true), (true, false)] {
            let reply = owner
                .request(Action::Submit(TrainingSubmission {
                    solution_shown,
                    ..training_submission()
                }))
                .await
                .unwrap();
            let Reply::Verdict(verdict) = reply else {
                panic!("expected a verdict");
            };
            assert_eq!(verdict.too_short, too_short);
        }
    }

    #[tokio::test]
    async fn training_submit_accepts_verdict_after_thirty_seconds() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        owner
            .request(next_action(TrainingSource::Tactics, vec![], None, None))
            .await
            .unwrap();
        fixture.state.delayed_submit.store(true, Ordering::SeqCst);
        let started = Instant::now();
        let reply = owner
            .request(Action::Submit(training_submission()))
            .await
            .unwrap();
        assert!(started.elapsed() > Duration::from_secs(30));
        assert!(matches!(
            reply,
            Reply::Verdict(TrainingVerdict {
                is_correct: true,
                ..
            })
        ));
    }

    #[tokio::test]
    async fn training_availability_bypasses_full_and_closed_queues_and_missing_owner() {
        use tauri::Manager;

        let app = tauri::test::mock_app();
        crate::studio_state::manage_state(&app, crate::StudioState::default());
        assert_eq!(chessriddle_training_available(app.state()).await, Ok(false));

        for available in [false, true] {
            let (sender, receiver) = mpsc::channel(OWNER_QUEUE_CAPACITY);
            let owner = AccountOwner {
                sender,
                available,
                on_stored: Arc::default(),
            };
            for _ in 0..OWNER_QUEUE_CAPACITY {
                let (reply, _) = oneshot::channel();
                assert!(owner
                    .sender
                    .try_send(Request {
                        action: Action::Status,
                        reply
                    })
                    .is_ok());
            }
            assert!(matches!(
                owner.request(Action::Status).await,
                Err(AccountError::Busy)
            ));
            let state = crate::StudioState::default();
            assert!(state.chessriddle.set(owner).is_ok());
            let app = tauri::test::mock_app();
            crate::studio_state::manage_state(&app, state);
            assert_eq!(
                chessriddle_training_available(app.state()).await,
                Ok(available)
            );
            drop(receiver);
            assert_eq!(
                chessriddle_training_available(app.state()).await,
                Ok(available)
            );
        }
    }

    #[tokio::test]
    async fn training_availability_and_all_actions_are_release_gated() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        let fixture = Fixture::new(credentials.clone());
        let mut endpoints = fixture.endpoints.clone();
        endpoints.available = false;
        let owner = AccountOwner::start(credentials, endpoints, http_client().unwrap());
        assert!(!owner.available);
        for action in [
            next_action(TrainingSource::Tactics, vec![], None, None),
            Action::MistakeCount,
            Action::Submit(TrainingSubmission {
                tree: training::TrainingTreeNode {
                    r#move: String::new(),
                    children: vec![],
                },
                elapsed_ms: 0,
                solution_shown: true,
                ..training_submission()
            }),
            Action::OpenPage(
                WebsitePage::Upgrade,
                Arc::new(|_| panic!("release opener must not run")),
            ),
            Action::Settings(None),
            Action::Settings(Some(TrainingSettingsChange {
                settings: TrainingSettings {
                    difficulty: 0,
                    motif: None,
                    show_timer: false,
                    show_move_counter: false,
                    timer_mode: "up".into(),
                    timer_duration: 300,
                    rated_default: true,
                    show_moves: false,
                    show_entrance_move: true,
                    positional_percentage: 50,
                    pre_moves: 3,
                    pieces: 6,
                    opening_moves: 8,
                    show_opening_moves: false,
                    voice_output: false,
                    voice_speed: 100,
                    last_quickstart: None,
                },
                fields: vec![TrainingSettingField::ShowMoves],
            })),
            Action::Motifs,
            Action::Openings,
        ] {
            assert!(matches!(
                owner.request(action).await,
                Err(AccountError::Unavailable)
            ));
        }
        assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn training_availability_needs_no_token_and_upgrade_is_fixed() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        assert!(owner.available);
        assert!(matches!(
            owner
                .request(next_action(TrainingSource::Tactics, vec![], None, None))
                .await,
            Err(AccountError::NotConnected)
        ));
        let expected = format!("{}/subscription", fixture.endpoints.web_origin);
        owner
            .request(Action::OpenPage(
                WebsitePage::Upgrade,
                Arc::new(move |url| {
                    assert_eq!(url, expected);
                    Ok(())
                }),
            ))
            .await
            .unwrap();
        assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn release_availability_and_loopback_override_are_identifier_bound() {
        let release = Endpoints::new(
            "com.chessriddle.studio",
            Some("http://127.0.0.1:8000"),
            Some("http://127.0.0.1:9000"),
        )
        .unwrap();
        assert!(release.available);
        assert_eq!(release.origin, API_ORIGIN);
        assert_eq!(release.web_origin, API_ORIGIN);
        assert!(!release.dev_web_override);
        assert!(
            Endpoints::new("com.chessriddle.studio.dev", None, None)
                .unwrap()
                .available
        );
        for bad in [
            "http://localhost:8000",
            "http://127.0.0.2:8000",
            "http://127.0.0.1",
            "http://127.1:8000",
            "http://2130706433:8000",
            "http://127.0.0.1:0",
            "https://127.0.0.1:8000",
            "http://127.0.0.1:8000/path",
            "http://user@127.0.0.1:8000",
            "http://127.0.0.1:8000/?secret=1",
            "http://127.0.0.1:8000/#fragment",
        ] {
            assert!(
                Endpoints::new("com.chessriddle.studio.dev", Some(bad), None).is_err(),
                "{bad}"
            );
            assert!(
                Endpoints::new("com.chessriddle.studio.dev", None, Some(bad)).is_err(),
                "{bad}"
            );
        }
        assert_eq!(FEEDBACK_URL, "https://chessriddle.com/api/v1/feedback");
    }

    #[test]
    fn cr6_opens_https_on_both_exact_hosts_and_never_calls_opener_for_other_links() {
        let endpoints = Endpoints::new("app", None, None).unwrap();
        let calls = AtomicUsize::new(0);
        let opener = |_: &str| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        };
        for good in [
            "https://chessriddle.com/auth/connect?state=public",
            "https://www.chessriddle.com/account",
        ] {
            endpoints.open_link(good, &opener).unwrap();
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        for bad in [
            "http://chessriddle.com",
            "https://evilchessriddle.com",
            "https://chessriddle.com.evil.test",
            "https://chessriddle.com@evil.test",
            "https://chessriddle.com./",
            "https://127.0.0.1:8000",
            "javascript:alert(1)",
            "file:///tmp/a",
            "https://user@chessriddle.com/",
            "https://chessriddle.com:8443/",
            "https://www.chessriddle.com:8443/",
            "https://chessriddle.com:443/",
            "https://www.chessriddle.com:443/",
        ] {
            assert_eq!(
                endpoints.open_link(bad, &opener),
                Err(AccountError::InvalidLink)
            );
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn web_override_only_allows_its_exact_origin_under_the_dev_identifier() {
        let calls = AtomicUsize::new(0);
        let opener = |_: &str| {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(())
        };
        let web = "http://127.0.0.1:9000";
        for endpoints in [
            Endpoints::new("app", None, Some(web)).unwrap(),
            Endpoints::new("app.dev", Some("http://127.0.0.1:9000"), None).unwrap(),
            Endpoints::new("app.dev", None, None).unwrap(),
        ] {
            assert_eq!(endpoints.web_origin, API_ORIGIN);
            assert_eq!(
                endpoints.open_link("http://127.0.0.1:9000/auth/connect", &opener),
                Err(AccountError::InvalidLink)
            );
        }
        assert_eq!(calls.load(Ordering::SeqCst), 0);
        let endpoints =
            Endpoints::new("app.dev", Some("http://127.0.0.1:8000"), Some(web)).unwrap();
        assert_eq!(endpoints.origin, "http://127.0.0.1:8000");
        assert_eq!(endpoints.web_origin, web);
        endpoints
            .open_link("http://127.0.0.1:9000/auth/connect?state=public", &opener)
            .unwrap();
        for denied in [
            "http://127.0.0.1:9001/auth/connect",
            "http://127.0.0.1:8000/auth/connect",
            "http://localhost:9000/auth/connect",
            "http://user@127.0.0.1:9000/auth/connect",
            "https://127.0.0.1:9000/auth/connect",
        ] {
            assert_eq!(
                endpoints.open_link(denied, &opener),
                Err(AccountError::InvalidLink)
            );
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        // Release ignores invalid overrides rather than widening or refusing its production policy.
        assert_eq!(
            Endpoints::new("app", Some("https://evil.test"), Some("https://evil.test"))
                .unwrap()
                .web_origin,
            API_ORIGIN
        );
    }

    #[tokio::test]
    async fn concurrent_callers_cannot_use_rotated_access_before_keyring_persistence_completes() {
        let store = Arc::new(TestStore::default());
        let (_temp, credentials) = credentials(store.clone(), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let (release, waiting) = std::sync::mpsc::channel();
        *store.gate.lock().unwrap() = Some(waiting);
        let owner = Arc::new(fixture.owner());
        let first_owner = owner.clone();
        let first = tokio::spawn(async move { first_owner.request(Action::Status).await });
        tokio::time::timeout(Duration::from_secs(5), store.entered.notified())
            .await
            .unwrap();
        let second_owner = owner.clone();
        let second = tokio::spawn(async move { second_owner.request(Action::Status).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!first.is_finished());
        assert!(!second.is_finished());
        assert_eq!(fixture.state.profiles.load(Ordering::SeqCst), 0);
        assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 1);
        release.send(()).unwrap();
        let first = connected(first.await.unwrap().unwrap());
        let second = connected(second.await.unwrap().unwrap());
        assert_eq!(first, second);
        assert_eq!(fixture.state.profiles.load(Ordering::SeqCst), 2);
        assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 1);
    }

    async fn upload(owner: &AccountOwner, epoch: u64) -> LibraryPutOutcome {
        owner
            .library_put(
                epoch,
                STUDIO_FILE_ID.into(),
                "Alpha".into(),
                LibraryFileKind::Games,
                library_wire::LibrarySource::File,
                b"1. e4 *".to_vec(),
                LibraryPrecondition::Create,
            )
            .await
    }

    async fn soon<T>(what: &str, future: impl std::future::Future<Output = T>) -> T {
        tokio::time::timeout(Duration::from_secs(5), future)
            .await
            .unwrap_or_else(|_| panic!("{what} waited for the held transfer"))
    }

    /// A connected account whose `transfer` the server has received and not answered yet.
    async fn held_transfer<T, F>(
        transfer: impl FnOnce(AccountOwner) -> F,
    ) -> (
        tempfile::TempDir,
        Fixture,
        AccountOwner,
        tokio::task::JoinHandle<T>,
    )
    where
        T: Send + 'static,
        F: std::future::Future<Output = T> + Send + 'static,
    {
        let (temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        let running = tokio::spawn(transfer(owner.clone()));
        soon("the transfer's arrival", async {
            while fixture.state.transfer_tokens.lock().unwrap().is_empty() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await;
        (temp, fixture, owner, running)
    }

    async fn held_upload() -> (
        tempfile::TempDir,
        Fixture,
        AccountOwner,
        tokio::task::JoinHandle<LibraryPutOutcome>,
    ) {
        held_transfer(|owner| async move { upload(&owner, 1).await }).await
    }

    /// The server sees the end of its one transfer without having answered it.
    async fn abandoned(fixture: &Fixture) {
        assert!(!*fixture.state.transfers_open.borrow());
        soon("the end of the exchange", async {
            while fixture.state.transfers_ended.load(Ordering::SeqCst) == 0 {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await;
    }

    #[tokio::test]
    async fn a_held_upload_keeps_no_other_request_waiting_and_a_second_transfer_is_busy() {
        let (_temp, fixture, owner, running) = held_upload().await;
        assert!(matches!(
            soon(
                "the next puzzle",
                owner.request(next_action(TrainingSource::Tactics, vec![], None, None)),
            )
            .await,
            Ok(Reply::Puzzle(Some(_)))
        ));
        assert!(matches!(
            soon(
                "the verdict",
                owner.request(Action::Submit(training_submission())),
            )
            .await,
            Ok(Reply::Verdict(_))
        ));
        assert_eq!(
            soon("a second upload", upload(&owner, 1)).await,
            Err(LibraryRequestError::Account(AccountError::Busy))
        );
        assert!(!running.is_finished());
        fixture.state.transfers_open.send_replace(true);
        assert!(matches!(
            soon("the upload", running).await.unwrap(),
            Ok(library_wire::LibraryPutResponse::Saved(_))
        ));
        assert_eq!(fixture.state.transfer_tokens.lock().unwrap().len(), 1);
        assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_held_download_keeps_no_other_request_waiting() {
        let (_temp, fixture, owner, running) =
            held_transfer(
                |owner| async move { owner.library_content(1, STUDIO_FILE_ID.into()).await },
            )
            .await;
        assert!(matches!(
            soon(
                "the next puzzle",
                owner.request(next_action(TrainingSource::Tactics, vec![], None, None)),
            )
            .await,
            Ok(Reply::Puzzle(Some(_)))
        ));
        assert!(!running.is_finished());
        fixture.state.transfers_open.send_replace(true);
        // The fixture's answer has no version header.
        assert_eq!(
            soon("the download", running).await.unwrap(),
            Ok(library_wire::LibraryContentResponse::Corrupt)
        );
    }

    #[tokio::test]
    async fn an_upload_refused_as_unauthorized_is_sent_once_more_with_a_new_token() {
        for refusals in [1, 2] {
            let (_temp, fixture, _owner, running) = held_upload().await;
            fixture
                .state
                .transfer_unauthorized
                .store(refusals, Ordering::SeqCst);
            fixture.state.transfers_open.send_replace(true);
            let outcome = soon("the upload", running).await.unwrap();
            assert_eq!(outcome.is_ok(), refusals == 1, "{outcome:?}");
            assert_eq!(
                *fixture.state.transfer_tokens.lock().unwrap(),
                ["Bearer access-1", "Bearer access-2"]
            );
            assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 2);
        }
    }

    #[tokio::test]
    async fn disconnect_stops_a_held_upload_and_nothing_is_sent_for_it_afterwards() {
        let (_temp, fixture, owner, running) = held_upload().await;
        assert_eq!(
            soon("Disconnect", owner.disconnect_for_test())
                .await
                .unwrap(),
            DisconnectOutcome::Removed {
                revocation_pending: false,
                durability_uncertain: false
            }
        );
        assert_eq!(
            soon("the stopped upload", running).await.unwrap(),
            Err(LibraryRequestError::Account(AccountError::NotConnected))
        );
        abandoned(&fixture).await;
        fixture.state.transfers_open.send_replace(true);
        assert_eq!(
            upload(&owner, 1).await,
            Err(LibraryRequestError::AccountChanged)
        );
        assert_eq!(
            *fixture.state.transfer_tokens.lock().unwrap(),
            ["Bearer access-1"]
        );
    }

    #[tokio::test]
    async fn a_session_the_website_ended_stops_a_held_upload() {
        let (_temp, fixture, owner, running) = held_upload().await;
        fixture.state.profile_status.store(401, Ordering::SeqCst);
        fixture.state.token_status.store(400, Ordering::SeqCst);
        assert!(matches!(
            soon("the status", owner.request(Action::Status)).await,
            Ok(Reply::Status(AccountStatus::ReconnectNeeded))
        ));
        assert_eq!(
            soon("the stopped upload", running).await.unwrap(),
            Err(LibraryRequestError::Account(AccountError::InvalidGrant))
        );
        abandoned(&fixture).await;
        assert_eq!(fixture.state.transfer_tokens.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn failed_keyring_write_retains_rotated_tokens_and_retry_uses_them_without_refreshing_again(
    ) {
        let store = Arc::new(TestStore::default());
        let (_temp, credentials) = credentials(store.clone(), false).await;
        let (account, _) = credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials.clone());
        let owner = fixture.owner();
        store.fail_next.store(true, Ordering::SeqCst);
        assert!(matches!(
            owner.request(Action::Status).await,
            Err(AccountError::Storage)
        ));
        assert_eq!(
            credentials
                .token(account.handle.clone())
                .await
                .unwrap()
                .as_deref(),
            Some("initial-refresh")
        );
        assert_eq!(fixture.state.profiles.load(Ordering::SeqCst), 0);
        assert_eq!(
            connected(owner.request(Action::Status).await.unwrap()).handle,
            account.handle
        );
        assert_eq!(
            credentials.token(account.handle).await.unwrap().as_deref(),
            Some("refresh-1")
        );
        assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 1);
        assert_eq!(fixture.state.profiles.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn only_invalid_grant_clears_credentials_while_429_and_5xx_keep_them() {
        for (status, expected) in [
            (429, AccountError::RateLimited),
            (500, AccountError::Server),
            (503, AccountError::Server),
        ] {
            let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
            let (account, _) = credentials
                .store("user".into(), "initial-refresh".into())
                .await
                .unwrap();
            let fixture = Fixture::new(credentials.clone());
            fixture.state.token_status.store(status, Ordering::SeqCst);
            let owner = fixture.owner();
            assert!(
                matches!(owner.request(Action::Status).await.unwrap(), Reply::Status(AccountStatus::StatusUnreadable { error }) if error == expected)
            );
            assert_eq!(
                credentials.token(account.handle).await.unwrap().as_deref(),
                Some("initial-refresh")
            );
            fixture.state.token_status.store(400, Ordering::SeqCst);
            assert!(matches!(
                owner.request(Action::Status).await.unwrap(),
                Reply::Status(AccountStatus::ReconnectNeeded)
            ));
            assert!(credentials.list().await.unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn network_failure_keeps_the_credential_and_returns_a_closed_error() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        let (account, _) = credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let owner = AccountOwner::start(
            credentials.clone(),
            Endpoints::new("app.dev", Some("http://127.0.0.1:1"), None).unwrap(),
            http_client().unwrap(),
        );
        assert!(matches!(
            owner.request(Action::Status).await.unwrap(),
            Reply::Status(AccountStatus::StatusUnreadable {
                error: AccountError::Network
            })
        ));
        assert_eq!(
            credentials.token(account.handle).await.unwrap().as_deref(),
            Some("initial-refresh")
        );
        assert_eq!(
            serde_json::to_string(&AccountError::Network).unwrap(),
            "\"network\""
        );
    }

    #[tokio::test]
    async fn website_revoke_is_confirmed_by_invalid_grant_before_clearing_the_credential() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials.clone());
        let owner = fixture.owner();
        connected(owner.request(Action::Status).await.unwrap());
        fixture.state.profile_status.store(401, Ordering::SeqCst);
        fixture.state.token_status.store(400, Ordering::SeqCst);
        assert!(matches!(
            owner.request(Action::Status).await.unwrap(),
            Reply::Status(AccountStatus::ReconnectNeeded)
        ));
        assert!(credentials.list().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn profile_401_recovers_with_refresh_and_keeps_the_credential() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        let (account, _) = credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials.clone());
        fixture
            .state
            .profile_unauthorized_once
            .store(true, Ordering::SeqCst);
        let owner = fixture.owner();
        assert_eq!(
            connected(owner.request(Action::Status).await.unwrap()).handle,
            account.handle
        );
        assert_eq!(
            credentials.token(account.handle).await.unwrap().as_deref(),
            Some("refresh-2")
        );
        assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 2);
        assert_eq!(fixture.state.profiles.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn profile_401_with_transient_refresh_failure_keeps_the_credential() {
        for (status, broken, expected) in [
            (200, true, AccountError::Network),
            (429, false, AccountError::RateLimited),
            (503, false, AccountError::Server),
        ] {
            let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
            credentials
                .store("user".into(), "initial-refresh".into())
                .await
                .unwrap();
            let fixture = Fixture::new(credentials.clone());
            let owner = fixture.owner();
            let account = connected(owner.request(Action::Status).await.unwrap());
            fixture.state.profile_status.store(401, Ordering::SeqCst);
            fixture.state.token_status.store(status, Ordering::SeqCst);
            fixture
                .state
                .token_network_failure
                .store(broken, Ordering::SeqCst);
            assert!(
                matches!(owner.request(Action::Status).await.unwrap(), Reply::Status(AccountStatus::StatusUnreadable { error }) if error == expected)
            );
            assert_eq!(
                credentials.token(account.handle).await.unwrap().as_deref(),
                Some("refresh-1")
            );
            assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 2);
        }
    }

    #[tokio::test]
    async fn unreadable_stored_account_disconnects_offline_with_revocation_pending() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let owner = AccountOwner::start(
            credentials.clone(),
            Endpoints::new("app.dev", Some("http://127.0.0.1:1"), None).unwrap(),
            http_client().unwrap(),
        );
        assert!(matches!(
            owner.request(Action::Status).await.unwrap(),
            Reply::Status(AccountStatus::StatusUnreadable {
                error: AccountError::Network
            })
        ));
        assert!(matches!(
            owner.request(Action::Disconnect).await.unwrap(),
            Reply::Disconnect(DisconnectOutcome::Removed {
                revocation_pending: true,
                durability_uncertain: false
            })
        ));
        assert!(credentials.list().await.unwrap().is_empty());
        assert!(matches!(
            owner.request(Action::Status).await.unwrap(),
            Reply::Status(AccountStatus::Disconnected)
        ));
    }

    #[tokio::test]
    async fn a_connect_whose_browser_never_answers_is_shown_and_cancelled_past_the_queue() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        let fixture = Fixture::new(credentials);
        let owner = Arc::new(fixture.owner());
        let sign_ins = Arc::new(SignInAttempts::default());
        let (opened, mut browser) = mpsc::unbounded_channel::<String>();
        let opener: BrowserOpener =
            Arc::new(move |url| opened.send(url.into()).map_err(|_| "closed".into()));
        let connecting = tokio::spawn({
            let (owner, sign_ins) = (owner.clone(), sign_ins.clone());
            async move { connect_account(&owner, &sign_ins, "one", "main", opener).await }
        });
        let url = soon("the browser", browser.recv()).await;
        assert_eq!(
            sign_ins.waiting(SignInKind::ChessRiddle),
            Some(WaitingSignIn {
                attempt: "one".into(),
                url
            })
        );
        let status = tokio::spawn({
            let owner = owner.clone();
            async move { owner.status_for_test().await }
        });
        sign_ins.cancel("another");
        sign_ins.cancel("one");
        assert_eq!(
            soon("the cancelled connect", connecting).await.unwrap(),
            Err(AccountError::Cancelled)
        );
        assert_eq!(
            soon("the status behind it", status).await.unwrap(),
            Ok(AccountStatus::Disconnected)
        );
        assert_eq!(sign_ins.waiting(SignInKind::ChessRiddle), None);
        assert!(fixture.state.forms.lock().unwrap().is_empty());
        assert_eq!(
            connect_account(&owner, &sign_ins, "", "main", Arc::new(|_| Ok(()))).await,
            Err(AccountError::InvalidRequest)
        );
    }

    #[tokio::test]
    async fn a_cancel_during_the_code_exchange_leaves_no_session_nobody_holds() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        let fixture = Fixture::new(credentials.clone());
        let owner = fixture.owner();
        let sign_ins = Arc::new(SignInAttempts::default());
        *fixture.state.cancel_at_token.lock().unwrap() = Some((sign_ins.clone(), "one".into()));
        let status = soon(
            "the connect",
            connect_account(&owner, &sign_ins, "one", "main", answering_browser()),
        )
        .await;
        assert!(fixture.state.cancel_at_token.lock().unwrap().is_none());
        // The website issued a session, so Studio holds it: it can be used and disconnected.
        let account = connected(Reply::Status(status.unwrap()));
        assert_eq!(credentials.list().await.unwrap()[0].handle, account.handle);
    }

    #[tokio::test]
    async fn connect_browser_failure_keeps_its_typed_cause() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        let fixture = Fixture::new(credentials);
        assert!(matches!(
            fixture
                .owner()
                .request(Action::Connect(
                    Arc::new(|_| Err("private diagnostic".into())),
                    CancellationToken::new()
                ))
                .await,
            Err(AccountError::Browser)
        ));
    }

    #[tokio::test]
    async fn connect_exchange_and_cancel_failures_keep_their_typed_causes() {
        for (status, broken, cancel, expected) in [
            (200, true, false, AccountError::Network),
            (429, false, false, AccountError::RateLimited),
            (401, false, false, AccountError::Server),
            (503, false, false, AccountError::Server),
            (400, false, false, AccountError::Authentication),
            (200, false, true, AccountError::Authentication),
        ] {
            let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
            let fixture = Fixture::new(credentials.clone());
            fixture.state.token_status.store(status, Ordering::SeqCst);
            fixture
                .state
                .token_network_failure
                .store(broken, Ordering::SeqCst);
            let (opened, mut browser) = mpsc::unbounded_channel::<String>();
            let opener: BrowserOpener =
                Arc::new(move |url| opened.send(url.into()).map_err(|_| "closed".into()));
            let owner = fixture.owner();
            let callback = async {
                let opened = browser.recv().await.unwrap();
                let url = url::Url::parse(&opened).unwrap();
                let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
                reqwest::Client::new()
                    .get(&query["redirect_uri"])
                    .query(&[
                        ("state", query["state"].as_str()),
                        if cancel {
                            ("error", "access_denied")
                        } else {
                            ("code", "private-code")
                        },
                    ])
                    .send()
                    .await
                    .unwrap();
            };
            let (result, ()) = tokio::time::timeout(Duration::from_secs(10), async {
                tokio::join!(
                    owner.request(Action::Connect(opener, CancellationToken::new())),
                    callback
                )
            })
            .await
            .unwrap();
            assert!(matches!(result, Err(error) if error == expected));
            assert!(credentials.list().await.unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn disconnect_after_restart_refreshes_after_local_removal_once_without_persistence_for_every_outcome(
    ) {
        for (
            token_status,
            revoke_status,
            broken_token,
            broken_revoke,
            malformed,
            pending,
            revokes,
        ) in [
            (200, 204, false, false, false, false, 1),
            (400, 204, false, false, false, false, 0),
            (401, 204, false, false, false, true, 0),
            (429, 204, false, false, false, true, 0),
            (500, 204, false, false, false, true, 0),
            (503, 204, false, false, false, true, 0),
            (200, 500, false, false, false, true, 1),
            (200, 429, false, false, false, true, 1),
            (200, 401, false, false, false, true, 1),
            (200, 204, true, false, false, true, 0),
            (200, 204, false, true, false, true, 1),
            (200, 204, false, false, true, true, 0),
        ] {
            let store = Arc::new(TestStore::default());
            let (_temp, credentials) = credentials(store.clone(), false).await;
            let (account, _) = credentials
                .store("user".into(), "initial-refresh".into())
                .await
                .unwrap();
            let writes = store.writes.load(Ordering::SeqCst);
            store.fail_next.store(true, Ordering::SeqCst);
            let fixture = Fixture::new(credentials.clone());
            fixture
                .state
                .refresh_after_removal
                .store(true, Ordering::SeqCst);
            fixture
                .state
                .token_status
                .store(token_status, Ordering::SeqCst);
            fixture
                .state
                .revoke_status
                .store(revoke_status, Ordering::SeqCst);
            fixture
                .state
                .token_network_failure
                .store(broken_token, Ordering::SeqCst);
            fixture
                .state
                .revoke_network_failure
                .store(broken_revoke, Ordering::SeqCst);
            fixture
                .state
                .malformed_token
                .store(malformed, Ordering::SeqCst);
            let owner = fixture.owner();
            assert!(
                matches!(owner.request(Action::Disconnect).await.unwrap(), Reply::Disconnect(DisconnectOutcome::Removed { revocation_pending, durability_uncertain: false }) if revocation_pending == pending)
            );
            assert!(credentials.list().await.unwrap().is_empty());
            assert!(store
                .inner
                .get(&format!("chessriddle-account:{}", account.handle.0))
                .unwrap()
                .is_none());
            assert_eq!(
                store.writes.load(Ordering::SeqCst),
                writes,
                "disconnect must never persist a rotation"
            );
            assert!(matches!(
                owner.request(Action::Status).await.unwrap(),
                Reply::Status(AccountStatus::Disconnected)
            ));
            assert!(matches!(
                owner.request(Action::Disconnect).await.unwrap(),
                Reply::Disconnect(DisconnectOutcome::NotFound)
            ));
            assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 1);
            assert_eq!(fixture.state.revokes.load(Ordering::SeqCst), revokes);
            assert_eq!(fixture.state.profiles.load(Ordering::SeqCst), 0);
            let forms = fixture.state.forms.lock().unwrap().clone();
            assert_eq!(forms.len(), 1);
            assert_eq!(forms[0]["grant_type"], "refresh_token");
            assert_eq!(forms[0]["refresh_token"], "initial-refresh");
        }
    }

    #[tokio::test]
    async fn disconnect_with_expired_access_refreshes_once_and_preserves_durability_uncertainty() {
        let store = Arc::new(TestStore::default());
        let (_temp, credentials) = credentials(store.clone(), true).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials.clone());
        let mut worker = Worker::new(
            credentials.clone(),
            fixture.endpoints.clone(),
            http_client().unwrap(),
            attributed_client(true),
        );
        worker.load().await.unwrap();
        assert!(matches!(
            worker.status().await.unwrap(),
            AccountStatus::Connected { .. }
        ));
        worker.session.as_mut().unwrap().tokens.expire_access();
        let writes = store.writes.load(Ordering::SeqCst);
        fixture
            .state
            .refresh_after_removal
            .store(true, Ordering::SeqCst);
        assert_eq!(
            worker.disconnect().await.unwrap(),
            DisconnectOutcome::Removed {
                revocation_pending: false,
                durability_uncertain: true
            }
        );
        assert!(worker.session.is_none());
        assert!(credentials.list().await.unwrap().is_empty());
        assert_eq!(store.writes.load(Ordering::SeqCst), writes);
        assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 2);
        assert_eq!(fixture.state.revokes.load(Ordering::SeqCst), 1);
        let forms = fixture.state.forms.lock().unwrap().clone();
        assert_eq!(forms[1]["refresh_token"], "refresh-1");
    }

    #[tokio::test]
    async fn disconnect_reports_each_independent_flag_including_both_together_without_background_retry(
    ) {
        for uncertain in [false, true] {
            for failure in [false, true] {
                let (_temp, credentials) =
                    credentials(Arc::new(TestStore::default()), uncertain).await;
                credentials
                    .store("user".into(), "initial-refresh".into())
                    .await
                    .unwrap();
                let fixture = Fixture::new(credentials.clone());
                let owner = fixture.owner();
                connected(owner.request(Action::Status).await.unwrap());
                if failure {
                    fixture.state.revoke_status.store(500, Ordering::SeqCst);
                }
                assert!(
                    matches!(owner.request(Action::Disconnect).await.unwrap(), Reply::Disconnect(DisconnectOutcome::Removed { revocation_pending, durability_uncertain }) if revocation_pending == failure && durability_uncertain == uncertain)
                );
                assert!(credentials.list().await.unwrap().is_empty());
                assert!(matches!(
                    owner.request(Action::Status).await.unwrap(),
                    Reply::Status(AccountStatus::Disconnected)
                ));
                assert!(matches!(
                    owner.request(Action::Disconnect).await.unwrap(),
                    Reply::Disconnect(DisconnectOutcome::NotFound)
                ));
                assert_eq!(fixture.state.revokes.load(Ordering::SeqCst), 1);
                assert_eq!(fixture.state.refreshes.load(Ordering::SeqCst), 1);
            }
        }
    }

    #[tokio::test]
    async fn a_sign_in_the_keyring_refused_is_stored_by_the_next_connect_or_status() {
        for by_connect in [true, false] {
            let store = Arc::new(TestStore::default());
            let (_temp, credentials) = credentials(store.clone(), false).await;
            let fixture = Fixture::new(credentials.clone());
            let owner = fixture.owner();
            let told = Arc::new(AtomicUsize::new(0));
            let count = told.clone();
            owner.on_sign_in_stored(move || {
                count.fetch_add(1, Ordering::SeqCst);
            });
            store.fail_next.store(true, Ordering::SeqCst);
            let (first, opened) = owner.connect_for_test().await;
            assert!(matches!(first, Err(AccountError::Storage)) && opened);
            assert_eq!(owner.is_connected().await, Ok(false));
            assert_eq!(told.load(Ordering::SeqCst), 0);

            let status = if by_connect {
                let (retry, opened) = owner.connect_for_test().await;
                assert!(!opened);
                retry
            } else {
                owner.status_for_test().await
            };
            let account = connected(Reply::Status(status.unwrap()));
            assert_eq!(credentials.list().await.unwrap()[0].handle, account.handle);
            assert_eq!(owner.is_connected().await, Ok(true));

            // A stored account is connected, and reading it again is no new sign-in.
            let (again, _) = owner.connect_for_test().await;
            assert!(matches!(again, Err(AccountError::AlreadyConnected)));
            owner.status_for_test().await.unwrap();
            assert_eq!(told.load(Ordering::SeqCst), 1);
        }
    }

    #[tokio::test]
    async fn a_refused_revoke_asks_the_refresh_token_whether_the_session_ended() {
        for (token_status, revoke_status, pending, revokes) in [
            (400, 204, false, 1),
            (503, 204, true, 1),
            (200, 204, false, 2),
            (200, 401, true, 2),
        ] {
            let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
            credentials
                .store("user".into(), "initial-refresh".into())
                .await
                .unwrap();
            let fixture = Fixture::new(credentials);
            let owner = fixture.owner();
            owner.status_for_test().await.unwrap();
            let state = &fixture.state;
            *state.revoke_refuses.lock().unwrap() = Some("access-1".into());
            state.revoke_status.store(revoke_status, Ordering::SeqCst);
            state.token_status.store(token_status, Ordering::SeqCst);
            assert!(matches!(
                owner.disconnect_for_test().await.unwrap(),
                DisconnectOutcome::Removed { revocation_pending, .. }
                    if revocation_pending == pending
            ));
            assert_eq!(state.revokes.load(Ordering::SeqCst), revokes);
            assert_eq!(state.refreshes.load(Ordering::SeqCst), 2);
        }
    }

    #[tokio::test]
    async fn a_sign_in_the_last_run_did_not_finish_is_connected_at_the_first_status() {
        let store = Arc::new(TestStore::default());
        let (temp, credentials) = credentials(store.clone(), false).await;
        store.fail_next.store(true, Ordering::SeqCst);
        assert!(credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .is_err());
        // The keyring took the secret although it answered with a failure.
        let registry: serde_json::Value = serde_json::from_slice(
            &std::fs::read(temp.path().join("credentials/chessriddle-account.json")).unwrap(),
        )
        .unwrap();
        let handle = registry["accounts"]
            .as_object()
            .unwrap()
            .keys()
            .next()
            .unwrap()
            .clone();
        store
            .inner
            .set(&format!("chessriddle-account:{handle}"), "initial-refresh")
            .unwrap();
        assert!(credentials.list().await.unwrap().is_empty());

        let fixture = Fixture::new(credentials);
        let status = fixture.owner().request(Action::Status).await.unwrap();
        assert_eq!(connected(status).handle.0, handle);
    }

    #[tokio::test]
    async fn restart_loads_only_the_refresh_token_and_rotates_using_the_same_handle() {
        let store = Arc::new(TestStore::default());
        let (temp, credentials) = credentials(store.clone(), false).await;
        credentials
            .store("user".into(), "initial-refresh".into())
            .await
            .unwrap();
        let fixture = Fixture::new(credentials);
        let owner = fixture.owner();
        let before = connected(owner.request(Action::Status).await.unwrap());
        drop(owner);
        let restarted = Arc::new(ChessRiddleCredentials::with_store(store));
        let manager = restarted.clone();
        let path = temp.path().to_owned();
        BLOCKING_GATEWAY
            .spawn_cancellable(CancellationToken::new(), move |_| {
                manager.initialize(&AppDataDir::for_test(&path))
            })
            .await
            .unwrap();
        let owner =
            AccountOwner::start(restarted, fixture.endpoints.clone(), http_client().unwrap());
        let after = connected(owner.request(Action::Status).await.unwrap());
        assert_eq!(before, after);
        let forms = fixture.state.forms.lock().unwrap().clone();
        assert_eq!(forms[0]["refresh_token"], "initial-refresh");
        assert_eq!(forms[1]["refresh_token"], "refresh-1");
    }

    #[tokio::test]
    async fn chessriddle_attempt_binds_consent_callback_pkce_and_its_own_token_endpoint() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        let mut fixture = Fixture::new(credentials);
        let origin = fixture.endpoints.origin.clone();
        fixture.endpoints =
            Endpoints::new("app.dev", Some(&origin), Some("http://127.0.0.1:9000")).unwrap();
        let owner = fixture.owner();
        let (opened, mut browser) = mpsc::unbounded_channel::<String>();
        let opener: BrowserOpener =
            Arc::new(move |url| opened.send(url.into()).map_err(|_| "closed".into()));
        let flow = owner.request(Action::Connect(opener, CancellationToken::new()));
        let callback = async {
            let opened = browser.recv().await.unwrap();
            assert!(fixture.endpoints.allowed_link(&opened));
            assert!(opened.starts_with(&format!("{}/auth/connect?", fixture.endpoints.web_origin)));
            let url = url::Url::parse(&opened).unwrap();
            assert_eq!(url.path(), "/auth/connect");
            let query: HashMap<String, String> = url.query_pairs().into_owned().collect();
            assert_eq!(query["client_id"], "chessriddle-studio");
            assert_eq!(query["code_challenge_method"], "S256");
            let response = reqwest::Client::new()
                .get(&query["redirect_uri"])
                .query(&[
                    ("state", query["state"].as_str()),
                    ("code", "chessriddle-code"),
                ])
                .send()
                .await
                .unwrap();
            assert!(response.status().is_success());
            query
        };
        let (result, query) = tokio::time::timeout(Duration::from_secs(10), async {
            tokio::join!(flow, callback)
        })
        .await
        .unwrap();
        assert_eq!(
            connected(result.unwrap()).username.as_deref(),
            Some("Player")
        );
        let forms = fixture.state.forms.lock().unwrap().clone();
        assert_eq!(forms.len(), 1);
        assert_eq!(forms[0]["grant_type"], "authorization_code");
        assert_eq!(forms[0]["code"], "chessriddle-code");
        assert_eq!(forms[0]["redirect_uri"], query["redirect_uri"]);
        let verifier = oauth2::PkceCodeVerifier::new(forms[0]["code_verifier"].clone());
        assert_eq!(
            oauth2::PkceCodeChallenge::from_code_verifier_sha256(&verifier).as_str(),
            query["code_challenge"]
        );
    }

    #[tokio::test]
    async fn release_commands_refuse_before_touching_the_keyring_or_opener() {
        let (_temp, credentials) = credentials(Arc::new(TestStore::default()), false).await;
        let owner = AccountOwner::start(
            credentials,
            Endpoints::new("app", None, None).unwrap(),
            http_client().unwrap(),
        );
        assert!(matches!(
            owner
                .request(Action::Connect(
                    Arc::new(|_| panic!("release opener")),
                    CancellationToken::new()
                ))
                .await,
            Err(AccountError::Unavailable)
        ));
    }
}
