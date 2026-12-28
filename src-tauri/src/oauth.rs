use log::{error, info, warn};
use oauth2::{basic::BasicClient, AuthorizationCode, PkceCodeVerifier, TokenResponse};
use serde::Deserialize;
use std::{sync::Arc, time::Duration};

use crate::{
    credentials::{LichessAccountHandle, LichessAccountMetadata, LichessAccountStoreResult},
    error::Error,
    infra::sign_in_attempts::{AttemptError, Entry, SignInKind},
    oauth_pkce::{self, AttemptRegistry, CodeGrant, ListenerHandle, OAuthProvider, OAUTH_FAILURE},
    AppState,
};
use dashmap::DashMap;
use serde::Serialize;
use specta::Type;
use tokio_util::sync::CancellationToken;

const JOB_TTL: Duration = Duration::from_secs(15 * 60);
const LICHESS_ACCOUNT_URL: &str = "https://lichess.org/api/account";
const LICHESS_TOKEN_URL: &str = "https://lichess.org/api/token";
const LICHESS_TOKEN_TEST_URL: &str = "https://lichess.org/api/token/test";
const REVOCATION_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_TOKEN_TEST_RESPONSE_BYTES: usize = 64 * 1024;
const MAX_VERIFY_RESPONSE_BYTES: usize = 64 * 1024;

#[derive(Default)]
pub struct AuthLifecycle {
    attempts: Arc<AttemptRegistry>,
    jobs: DashMap<String, (AuthenticationStatus, tokio::time::Instant)>,
}

impl AuthLifecycle {
    fn create_job(&self) -> AuthenticationJob {
        let now = tokio::time::Instant::now();
        self.jobs
            .retain(|_, (_, created)| now.duration_since(*created) < JOB_TTL);
        let job = AuthenticationJob {
            id: uuid::Uuid::new_v4().to_string(),
        };
        self.jobs
            .insert(job.id.clone(), (AuthenticationStatus::Pending, now));
        job
    }
    fn complete_job(&self, id: &str, status: AuthenticationStatus) {
        self.jobs
            .insert(id.into(), (status, tokio::time::Instant::now()));
    }
    fn job(&self, id: &str) -> Option<AuthenticationStatus> {
        let status = self.jobs.get(id).and_then(|status| {
            (tokio::time::Instant::now().duration_since(status.1) < JOB_TTL)
                .then(|| status.0.clone())
        });
        if status.is_none() {
            self.jobs.remove(id);
        }
        status
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(transparent)]
pub struct AuthenticationJob {
    pub id: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum AuthenticationStatus {
    Pending,
    Succeeded {
        account: LichessAccountMetadata,
        #[serde(default)]
        durability_uncertain: bool,
    },
    Failed {
        reason: AuthenticationFailure,
    },
}

/// Why a sign-in failed, as far as the user can do something about it. `AccountMismatch`: the
/// account approved in the browser is not the one that was typed. `Cancelled` needs no message.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum AuthenticationFailure {
    AccountMismatch,
    Cancelled,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum LichessAccountRemoval {
    NotFound,
    Removed {
        revocation_pending: bool,
        revocation_outcome: Option<LichessRevocationOutcome>,
        durability_uncertain: bool,
    },
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum LichessRevocationOutcome {
    Revoked,
    AlreadyInvalid,
    Unreachable,
    RateLimited,
    Rejected,
}

impl LichessRevocationOutcome {
    fn is_pending(self) -> bool {
        !matches!(self, Self::Revoked | Self::AlreadyInvalid)
    }
}

pub(crate) trait OAuthServices: Send + Sync + 'static {
    async fn exchange_code(
        &self,
        client: &BasicClient,
        code: AuthorizationCode,
        verifier: PkceCodeVerifier,
    ) -> Result<String, Error>;

    async fn verify_identity(&self, access_token: &str) -> Result<String, Error>;

    async fn revoke_token(&self, access_token: &str) -> LichessRevocationOutcome;

    fn start_listener_and_server(
        &self,
        lifecycle: Arc<AuthLifecycle>,
    ) -> Result<ListenerHandle, Error>;
}

#[derive(Clone)]
pub struct ProdOAuthServices {
    http_client: Arc<reqwest::Client>,
    token_url: String,
    token_test_url: String,
}

impl ProdOAuthServices {
    pub(crate) fn new(http_client: Arc<reqwest::Client>) -> Self {
        Self {
            http_client,
            token_url: LICHESS_TOKEN_URL.into(),
            token_test_url: LICHESS_TOKEN_TEST_URL.into(),
        }
    }

    #[cfg(test)]
    fn with_token_urls(
        http_client: Arc<reqwest::Client>,
        token_url: String,
        token_test_url: String,
    ) -> Self {
        Self {
            http_client,
            token_url,
            token_test_url,
        }
    }

    #[cfg(test)]
    pub(crate) fn shares_http_client(&self, client: &Arc<reqwest::Client>) -> bool {
        Arc::ptr_eq(&self.http_client, client)
    }

    async fn revoke_token_before(
        &self,
        access_token: &str,
        deadline: tokio::time::Instant,
        #[cfg(test)] retained_body_bytes: Option<&std::sync::atomic::AtomicUsize>,
    ) -> LichessRevocationOutcome {
        use LichessRevocationOutcome::*;
        // One deadline owns both requests and all response reads. Dropping this future on
        // expiry also drops the response stream, with no retained task or retry state.
        tokio::time::timeout_at(deadline, async {
            let response = match self
                .http_client
                .delete(&self.token_url)
                .bearer_auth(access_token)
                .send()
                .await
            {
                Ok(response) => response,
                Err(_) => return Unreachable,
            };
            match response.status() {
                status if status.is_success() => return Revoked,
                reqwest::StatusCode::TOO_MANY_REQUESTS => return RateLimited,
                reqwest::StatusCode::UNAUTHORIZED => {}
                _ => return Rejected,
            }
            // DELETE bodies cannot establish invalidity, including "No such token".
            drop(response);
            let mut response = match self
                .http_client
                .post(&self.token_test_url)
                .header(reqwest::header::CONTENT_TYPE, "text/plain")
                .body(access_token.to_owned())
                .send()
                .await
            {
                Ok(response) => response,
                Err(_) => return Unreachable,
            };
            match response.status() {
                reqwest::StatusCode::OK => {}
                reqwest::StatusCode::TOO_MANY_REQUESTS => return RateLimited,
                _ => return Rejected,
            }
            if response
                .content_length()
                .is_some_and(|length| length > MAX_TOKEN_TEST_RESPONSE_BYTES as u64)
            {
                return Rejected;
            }
            let mut body = Vec::new();
            loop {
                match response.chunk().await {
                    Ok(Some(chunk)) => {
                        if chunk.len() > MAX_TOKEN_TEST_RESPONSE_BYTES - body.len() {
                            #[cfg(test)]
                            if let Some(counter) = retained_body_bytes {
                                counter.store(body.len(), std::sync::atomic::Ordering::Relaxed);
                            }
                            return Rejected;
                        }
                        body.extend_from_slice(&chunk);
                        #[cfg(test)]
                        if let Some(counter) = retained_body_bytes {
                            counter.store(body.len(), std::sync::atomic::Ordering::Relaxed);
                        }
                    }
                    Ok(None) => break,
                    Err(_) => return Unreachable,
                }
            }
            // The echoed token and body remain native, ephemeral, and never diagnostic data.
            match serde_json::from_slice::<serde_json::Value>(&body) {
                Ok(serde_json::Value::Object(values))
                    if values
                        .get(access_token)
                        .is_some_and(serde_json::Value::is_null) =>
                {
                    AlreadyInvalid
                }
                _ => Rejected,
            }
        })
        .await
        .unwrap_or(Unreachable)
    }
}

impl OAuthServices for ProdOAuthServices {
    async fn exchange_code(
        &self,
        client: &BasicClient,
        code: AuthorizationCode,
        verifier: PkceCodeVerifier,
    ) -> Result<String, Error> {
        let token_response = oauth_pkce::exchange_code(&self.http_client, client, code, verifier)
            .await
            .map_err(|failure| {
                error!("OAuth token exchange failed: {}", failure.diagnostic);
                Error::OAuthFailure(OAUTH_FAILURE.into())
            })?;
        Ok(token_response.access_token().secret().clone())
    }

    async fn verify_identity(&self, access_token: &str) -> Result<String, Error> {
        #[derive(Deserialize)]
        struct Account {
            username: String,
        }
        let response = self
            .http_client
            .get(LICHESS_ACCOUNT_URL)
            .bearer_auth(access_token)
            .send()
            .await
            .map_err(|_| Error::OAuthFailure(OAUTH_FAILURE.into()))?;
        if !response.status().is_success() {
            return Err(Error::OAuthFailure(OAUTH_FAILURE.into()));
        }
        if response
            .content_length()
            .is_some_and(|length| length > MAX_VERIFY_RESPONSE_BYTES as u64)
        {
            return Err(Error::OAuthFailure(OAUTH_FAILURE.into()));
        }
        let body = response
            .bytes()
            .await
            .map_err(|_| Error::OAuthFailure(OAUTH_FAILURE.into()))?;
        if body.len() > MAX_VERIFY_RESPONSE_BYTES {
            return Err(Error::OAuthFailure(OAUTH_FAILURE.into()));
        }
        let account = serde_json::from_slice::<Account>(&body)
            .map_err(|_| Error::OAuthFailure(OAUTH_FAILURE.into()))?;
        if account.username.trim().is_empty() {
            return Err(Error::OAuthFailure(OAUTH_FAILURE.into()));
        }
        Ok(account.username)
    }

    async fn revoke_token(&self, access_token: &str) -> LichessRevocationOutcome {
        self.revoke_token_before(
            access_token,
            tokio::time::Instant::now() + REVOCATION_TIMEOUT,
            #[cfg(test)]
            None,
        )
        .await
    }

    fn start_listener_and_server(
        &self,
        lifecycle: Arc<AuthLifecycle>,
    ) -> Result<ListenerHandle, Error> {
        oauth_pkce::start_listener_and_server(lifecycle.attempts.clone())
    }
}

pub struct AuthInternalConfig<'a> {
    pub client_id: &'a str,
    pub token_url_override: &'a str,
    pub timeout_duration: Duration,
}

fn auth_internal_config(config: &tauri::Config) -> AuthInternalConfig<'_> {
    AuthInternalConfig {
        client_id: &config.identifier,
        token_url_override: "https://lichess.org/api/token",
        timeout_duration: Duration::from_secs(300),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn authenticate(
    username: String,
    attempt: String,
    state: tauri::State<'_, AppState>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
) -> Result<AuthenticationJob, Error> {
    let label = window.label().to_owned();
    // Listed before this returns, so the user's cancel finds it however early it comes.
    let entry = state
        .sign_ins
        .enter(SignInKind::Lichess, &attempt, &label)
        .ok_or_else(|| Error::InvalidInput("sign-in attempt id is not usable".into()))?;
    let lifecycle = state.auth.clone();
    let credentials = state.credentials.clone();
    let http_client = state.json_http_client.clone();
    // The waiting window gets the link before the system browser is asked, so a browser that
    // never opens still leaves the user a link to open by hand (`infra::sign_in_link`).
    let open_browser = crate::infra::sign_in_link::sign_in_opener(app.clone(), label, attempt);
    Ok(start_job(
        state.auth.clone(),
        entry,
        |cancellation| async move {
            sign_in_lichess(
                username,
                lifecycle,
                credentials,
                move |url| open_browser(url),
                auth_internal_config(app.config()),
                cancellation,
                ProdOAuthServices::new(http_client),
            )
            .await
        },
    ))
}

/// Runs `work` as the entered attempt in a task of its own; the job carries its result.
fn start_job<F, Fut>(lifecycle: Arc<AuthLifecycle>, entry: Entry, work: F) -> AuthenticationJob
where
    F: FnOnce(CancellationToken) -> Fut + Send + 'static,
    Fut: std::future::Future<Output = Result<AuthenticationStatus, Error>> + Send,
{
    let job = lifecycle.create_job();
    let job_id = job.id.clone();
    tauri::async_runtime::spawn(async move {
        let result = entry.run(work).await;
        lifecycle.complete_job(&job_id, ended_status(result));
    });
    job
}

/// One sign-in from the browser to the stored account. `cancellation` ends it until the approved
/// token is handed over for storing; a token that was issued before that is revoked.
async fn sign_in_lichess<O, S>(
    username: String,
    lifecycle: Arc<AuthLifecycle>,
    credentials: Arc<crate::credentials::CredentialManager>,
    open_browser: O,
    config: AuthInternalConfig<'_>,
    cancellation: CancellationToken,
    services: S,
) -> Result<AuthenticationStatus, Error>
where
    O: FnOnce(&str) -> Result<(), String>,
    S: OAuthServices + Clone,
{
    let stashed_token = Arc::new(std::sync::Mutex::new(None));
    let token_for_delivery = stashed_token.clone();
    authenticate_internal(
        username.clone(),
        lifecycle,
        open_browser,
        move |access_token| {
            *token_for_delivery
                .lock()
                .map_err(|_| "OAuth token stash was unavailable".to_string())? = Some(access_token);
            Ok(())
        },
        config,
        cancellation,
        services.clone(),
    )
    .await?;
    persist_stashed_lichess_token(username, credentials, stashed_token, &services)
        .await
        .inspect_err(|source| {
            // `Debug`, not `Display`: the display text of a credential failure leaves its cause
            // out.
            error!("OAuth native credential persistence failed: {source:?}");
        })
}

fn ended_status(result: Result<AuthenticationStatus, AttemptError<Error>>) -> AuthenticationStatus {
    match result {
        Ok(status) => status,
        Err(AttemptError::Cancelled) => AuthenticationStatus::Failed {
            reason: AuthenticationFailure::Cancelled,
        },
        Err(AttemptError::InvalidId) => AuthenticationStatus::Failed {
            reason: AuthenticationFailure::Other,
        },
        Err(AttemptError::Failed(source)) => failed_status(&source),
    }
}

fn failed_status(source: &Error) -> AuthenticationStatus {
    AuthenticationStatus::Failed {
        reason: match source {
            Error::OAuthAccountMismatch => AuthenticationFailure::AccountMismatch,
            _ => AuthenticationFailure::Other,
        },
    }
}

async fn persist_stashed_lichess_token<S: OAuthServices>(
    username: String,
    credentials: Arc<crate::credentials::CredentialManager>,
    stashed_token: Arc<std::sync::Mutex<Option<String>>>,
    services: &S,
) -> Result<AuthenticationStatus, Error> {
    let token = stashed_token
        .lock()
        .map_err(|_| Error::Conflict("OAuth token stash was unavailable".into()))?
        .take()
        .ok_or_else(|| Error::OAuthFailure(OAUTH_FAILURE.into()))?;
    let stored = credentials
        .store_lichess_token_async(username.trim().to_owned(), token.clone())
        .await;
    revoke_given_up_tokens(&credentials, services).await;
    let result = match stored {
        Ok(result) => {
            info!("OAuth identity credential stored");
            result
        }
        Err(source) => {
            revoke_failed_authentication_token(services, &token).await;
            return Err(source);
        }
    };
    Ok(AuthenticationStatus::Succeeded {
        account: result.account,
        durability_uncertain: result.durability_uncertain,
    })
}

async fn revoke_failed_authentication_token<S: OAuthServices>(services: &S, token: &str) {
    let outcome = services.revoke_token(token).await;
    warn!("OAuth failed authentication token revocation outcome: {outcome:?}");
}

/// Revokes every token the credential store no longer keeps. Best effort: the operation that gave
/// the token up has its own result, and a failed revocation is only logged.
async fn revoke_given_up_tokens<S: OAuthServices>(
    credentials: &crate::credentials::CredentialManager,
    services: &S,
) {
    let tokens = credentials.take_given_up_tokens();
    futures_util::future::join_all(tokens.iter().map(|token| async move {
        let outcome = services.revoke_token(token).await;
        info!("replaced or removed Lichess token revocation outcome: {outcome:?}");
    }))
    .await;
}

/// Finishes the sign-ins and logouts the last run could not finish, and revokes the tokens of
/// those logouts. Runs once, after the credential store was initialized.
pub async fn finish_interrupted_at_start(state: &AppState) {
    finish_interrupted(
        &state.credentials,
        &ProdOAuthServices::new(state.json_http_client.clone()),
    )
    .await;
}

async fn finish_interrupted<S: OAuthServices>(
    credentials: &Arc<crate::credentials::CredentialManager>,
    services: &S,
) {
    if let Err(error) = credentials.finish_interrupted_async().await {
        warn!("an interrupted Lichess account change is not finished yet: {error:?}");
    }
    revoke_given_up_tokens(credentials, services).await;
}

#[tauri::command]
#[specta::specta]
pub fn get_authentication_status(
    job: AuthenticationJob,
    state: tauri::State<'_, AppState>,
) -> Result<AuthenticationStatus, Error> {
    state
        .auth
        .job(&job.id)
        .ok_or_else(|| Error::InvalidInput("authentication job not found".into()))
}

#[tauri::command]
#[specta::specta]
pub fn list_lichess_accounts(
    state: tauri::State<'_, AppState>,
) -> Result<Vec<LichessAccountMetadata>, Error> {
    state.credentials.list()
}

#[tauri::command]
#[specta::specta]
pub async fn remove_lichess_account(
    handle: LichessAccountHandle,
    state: tauri::State<'_, AppState>,
) -> Result<LichessAccountRemoval, Error> {
    let services = ProdOAuthServices::new(state.json_http_client.clone());
    remove_lichess_account_internal(handle, state.credentials.clone(), &services).await
}

async fn remove_lichess_account_internal<S: OAuthServices>(
    handle: LichessAccountHandle,
    credentials: Arc<crate::credentials::CredentialManager>,
    services: &S,
) -> Result<LichessAccountRemoval, Error> {
    let removal = credentials.remove_async(handle).await;
    revoke_given_up_tokens(&credentials, services).await;
    let Some(removal) = removal? else {
        return Ok(LichessAccountRemoval::NotFound);
    };
    // Local removal is already committed. A provider outage, or an unconfirmed parent
    // fsync, is reported on the result without rolling local access back into existence.
    let revocation_outcome = match removal.token {
        Some(token) => Some(services.revoke_token(&token).await),
        None => None,
    };
    Ok(LichessAccountRemoval::Removed {
        revocation_pending: revocation_outcome.is_some_and(LichessRevocationOutcome::is_pending),
        revocation_outcome,
        durability_uncertain: removal.durability_uncertain,
    })
}

/// Handle-free revocation: writes no keyring, registry or file, is not platform-gated,
/// and never echoes the supplied token.
#[tauri::command]
#[specta::specta]
pub async fn revoke_legacy_lichess_token(
    token: String,
    state: tauri::State<'_, AppState>,
) -> Result<LichessRevocationOutcome, Error> {
    revoke_legacy_lichess_token_internal(
        token,
        &ProdOAuthServices::new(state.json_http_client.clone()),
    )
    .await
}

async fn revoke_legacy_lichess_token_internal<S: OAuthServices>(
    token: String,
    services: &S,
) -> Result<LichessRevocationOutcome, Error> {
    Ok(services.revoke_token(&token).await)
}

/// One-way bridge for pre-credential-store renderer records. The caller must erase the supplied
/// legacy token from Web Storage after this succeeds; this command never returns it.
#[tauri::command]
#[specta::specta]
pub async fn migrate_legacy_lichess_token(
    username: String,
    token: String,
    state: tauri::State<'_, AppState>,
) -> Result<LichessAccountStoreResult, Error> {
    let services = ProdOAuthServices::new(state.json_http_client.clone());
    migrate_legacy_token_internal(username, token, state.credentials.clone(), &services).await
}

async fn migrate_legacy_token_internal<S: OAuthServices>(
    username: String,
    token: String,
    credentials: Arc<crate::credentials::CredentialManager>,
    services: &S,
) -> Result<LichessAccountStoreResult, Error> {
    let verified_username = services.verify_identity(&token).await?;
    if !verified_username.eq_ignore_ascii_case(username.trim()) {
        return Err(Error::OAuthFailure(OAUTH_FAILURE.into()));
    }
    let stored = credentials
        .store_lichess_token_async(verified_username, token)
        .await;
    revoke_given_up_tokens(&credentials, services).await;
    stored
}

pub(crate) async fn authenticate_internal<O, E, S>(
    username: String,
    lifecycle: Arc<AuthLifecycle>,
    open_browser: O,
    emit_token: E,
    config: AuthInternalConfig<'_>,
    cancellation: CancellationToken,
    services: S,
) -> Result<(), Error>
where
    O: FnOnce(&str) -> Result<(), String>,
    E: FnOnce(String) -> Result<(), String>,
    S: OAuthServices,
{
    // The hint sent to Lichess and the comparison with the approved account use the same name.
    let username = username.trim().to_owned();
    let provider = OAuthProvider {
        authorization_url: "https://lichess.org/oauth",
        token_url: config.token_url_override,
        client_id: config.client_id,
        scopes: &["preference:read"],
        extra_params: &[("username", username.as_str())],
    };
    let mut issued_token: Option<String> = None;
    let issued_token_for_attempt = &mut issued_token;
    let services_for_attempt = &services;
    let username_for_attempt = username.clone();
    let result = oauth_pkce::authenticate(
        provider,
        lifecycle.attempts.clone(),
        config.timeout_duration,
        &cancellation,
        || services.start_listener_and_server(lifecycle.clone()),
        open_browser,
        move |client, grant: CodeGrant, verifier| async move {
            complete_authentication(
                username_for_attempt,
                &client,
                grant.code,
                verifier,
                emit_token,
                services_for_attempt,
                issued_token_for_attempt,
            )
            .await
        },
    )
    .await;
    if let Some(token) = issued_token.take() {
        revoke_failed_authentication_token(&services, &token).await;
    }
    result
}

#[allow(clippy::too_many_arguments)]
async fn complete_authentication<E, S>(
    username: String,
    client: &BasicClient,
    code: AuthorizationCode,
    verifier: PkceCodeVerifier,
    emit_token: E,
    services: &S,
    issued_token: &mut Option<String>,
) -> Result<(), Error>
where
    E: FnOnce(String) -> Result<(), String>,
    S: OAuthServices,
{
    match services.exchange_code(client, code, verifier).await {
        Ok(access_token) => {
            *issued_token = Some(access_token.clone());
            match services.verify_identity(&access_token).await {
                Ok(verified_username) if verified_username.eq_ignore_ascii_case(&username) => {
                    if let Err(source) = emit_token(access_token) {
                        error!("OAuth token could not be handed over for storing: {source}");
                        Err(Error::OAuthFailure(OAUTH_FAILURE.into()))
                    } else {
                        issued_token.take();
                        Ok(())
                    }
                }
                Ok(_) => {
                    warn!("OAuth verified identity did not match requested account");
                    Err(Error::OAuthAccountMismatch)
                }
                Err(source) => {
                    error!("OAuth identity verification failed: {source}");
                    Err(Error::OAuthFailure(OAUTH_FAILURE.into()))
                }
            }
        }
        Err(source) => {
            error!("OAuth token exchange failed: {source}");
            Err(Error::OAuthFailure(OAUTH_FAILURE.into()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::{sign_in_attempts::SignInAttempts, test_server::FaultyStore};
    use crate::oauth_pkce::{
        callback_page, oauth_response_from_reqwest, CallbackQuery, CallbackResult, CallbackSignal,
        MAX_OAUTH_RESPONSE_BYTES,
    };
    use axum::extract::Query;
    use axum::http::Uri;
    use oauth2::CsrfToken;
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use tokio::{
        sync::{oneshot, Mutex},
        task::JoinHandle,
    };

    struct RejectingCredentialStore;

    impl crate::credentials::CredentialStore for RejectingCredentialStore {
        fn set(&self, _key: &str, _secret: &str) -> Result<(), Error> {
            Err(Error::CredentialFailure("injected".into()))
        }

        fn get(&self, _key: &str) -> Result<Option<String>, Error> {
            Ok(None)
        }

        fn delete(&self, _key: &str) -> Result<(), Error> {
            Ok(())
        }
    }

    #[test]
    fn oauth_http_response_conversion_preserves_http_02_status_headers_and_body() {
        let mut headers = reqwest::header::HeaderMap::new();
        headers.insert(
            reqwest::header::CONTENT_TYPE,
            reqwest::header::HeaderValue::from_static("application/json"),
        );
        headers.insert(
            "x-provider-request-id",
            reqwest::header::HeaderValue::from_static("request-123"),
        );

        let converted = oauth_response_from_reqwest(
            reqwest::StatusCode::OK,
            &headers,
            bytes::Bytes::from_static(br#"{\"access_token\":\"token\"}"#),
        )
        .unwrap();

        assert_eq!(converted.status_code, axum::http::StatusCode::OK);
        assert_eq!(
            converted.headers.get("content-type").unwrap(),
            "application/json"
        );
        assert_eq!(
            converted.headers.get("x-provider-request-id").unwrap(),
            "request-123"
        );
        assert_eq!(converted.body, br#"{\"access_token\":\"token\"}"#);
    }

    #[test]
    fn oauth_http_response_conversion_rejects_oversized_body_after_transfer() {
        let error = oauth_response_from_reqwest(
            reqwest::StatusCode::OK,
            &reqwest::header::HeaderMap::new(),
            bytes::Bytes::from(vec![0; MAX_OAUTH_RESPONSE_BYTES + 1]),
        )
        .unwrap_err();

        assert!(
            matches!(error, oauth2::reqwest::Error::Other(message) if message.contains("exceeded"))
        );
    }

    #[test]
    fn production_auth_config_sources_client_id_from_shipped_tauri_config() {
        let config = serde_json::from_str::<tauri::Config>(include_str!("../tauri.conf.json"))
            .expect("repository Tauri configuration must deserialize");
        let auth_config = auth_internal_config(&config);
        assert_eq!(config.identifier, "com.chessriddle.studio");
        assert_eq!(auth_config.client_id, config.identifier);
    }

    #[test]
    fn development_auth_config_uses_fork_identifier() {
        let config =
            serde_json::from_str::<serde_json::Value>(include_str!("../tauri.dev.conf.json"))
                .expect("repository development Tauri configuration must deserialize");
        assert_eq!(config["identifier"], "com.chessriddle.studio.dev");
    }

    #[derive(Clone)]
    struct MockServices {
        bind_error: Option<String>,
        exchange_error: Option<String>,
        exchange_pending: bool,
        verified_username: String,
        verify_error: Option<String>,
        verify_delay: Option<Duration>,
        revoke_outcome: LichessRevocationOutcome,
        server_error: bool,
        listener_ignores_shutdown: bool,
        exchange_started: Arc<AtomicBool>,
        revoke_calls: Arc<AtomicUsize>,
        revoked_tokens: Arc<Mutex<Vec<String>>>,
        listener_stopped: Arc<AtomicBool>,
        listener_aborted: Arc<AtomicBool>,
        listener_starts: Arc<AtomicUsize>,
    }

    impl MockServices {
        fn new() -> Self {
            Self {
                bind_error: None,
                exchange_error: None,
                exchange_pending: false,
                verified_username: "user".into(),
                verify_error: None,
                verify_delay: None,
                revoke_outcome: LichessRevocationOutcome::Revoked,
                server_error: false,
                listener_ignores_shutdown: false,
                exchange_started: Arc::new(AtomicBool::new(false)),
                revoke_calls: Arc::new(AtomicUsize::new(0)),
                revoked_tokens: Arc::new(Mutex::new(Vec::new())),
                listener_stopped: Arc::new(AtomicBool::new(false)),
                listener_aborted: Arc::new(AtomicBool::new(false)),
                listener_starts: Arc::new(AtomicUsize::new(0)),
            }
        }
    }

    impl OAuthServices for MockServices {
        async fn exchange_code(
            &self,
            _: &BasicClient,
            _: AuthorizationCode,
            _: PkceCodeVerifier,
        ) -> Result<String, Error> {
            self.exchange_started.store(true, Ordering::Relaxed);
            if self.exchange_pending {
                std::future::pending::<()>().await;
            }
            match self.exchange_error.clone() {
                Some(source) => Err(Error::OAuthFailure(source)),
                None => Ok("token".into()),
            }
        }

        async fn verify_identity(&self, _: &str) -> Result<String, Error> {
            if let Some(delay) = self.verify_delay {
                tokio::time::sleep(delay).await;
            }
            match self.verify_error.clone() {
                Some(source) => Err(Error::OAuthFailure(source)),
                None => Ok(self.verified_username.clone()),
            }
        }

        async fn revoke_token(&self, access_token: &str) -> LichessRevocationOutcome {
            self.revoke_calls.fetch_add(1, Ordering::Relaxed);
            self.revoked_tokens.lock().await.push(access_token.into());
            self.revoke_outcome
        }

        fn start_listener_and_server(
            &self,
            _: Arc<AuthLifecycle>,
        ) -> Result<ListenerHandle, Error> {
            self.listener_starts.fetch_add(1, Ordering::Relaxed);
            if let Some(source) = &self.bind_error {
                return Err(Error::OAuthFailure(source.clone()));
            }
            let (shutdown_tx, shutdown_rx) = oneshot::channel();
            let stopped = self.listener_stopped.clone();
            let aborted = self.listener_aborted.clone();
            let server_error = self.server_error;
            let ignores_shutdown = self.listener_ignores_shutdown;
            let task = tokio::spawn(async move {
                struct AbortMarker(Arc<AtomicBool>);
                impl Drop for AbortMarker {
                    fn drop(&mut self) {
                        self.0.store(true, Ordering::Relaxed);
                    }
                }
                if server_error {
                    return Err("mock server failure".into());
                }
                if ignores_shutdown {
                    let _aborted = AbortMarker(aborted);
                    std::future::pending::<()>().await;
                }
                let _ = shutdown_rx.await;
                stopped.store(true, Ordering::Relaxed);
                Ok(())
            });
            Ok(ListenerHandle {
                redirect_url: "http://mock/callback".into(),
                shutdown_tx: Some(shutdown_tx),
                task,
                task_completed: false,
            })
        }
    }

    fn config() -> AuthInternalConfig<'static> {
        AuthInternalConfig {
            client_id: "test-client-id",
            token_url_override: "http://mock/token",
            timeout_duration: Duration::from_secs(1),
        }
    }

    fn short_config() -> AuthInternalConfig<'static> {
        AuthInternalConfig {
            client_id: "test-client-id",
            token_url_override: "http://mock/token",
            timeout_duration: Duration::from_millis(20),
        }
    }

    fn deadline_config() -> AuthInternalConfig<'static> {
        AuthInternalConfig {
            client_id: "test-client-id",
            token_url_override: "http://mock/token",
            timeout_duration: Duration::from_millis(100),
        }
    }

    fn start_attempt(
        lifecycle: Arc<AuthLifecycle>,
        services: MockServices,
        emit: impl FnOnce(String) -> Result<(), String> + Send + 'static,
    ) -> JoinHandle<Result<(), Error>> {
        start_attempt_with_config(lifecycle, services, emit, config())
    }

    fn start_attempt_with_config(
        lifecycle: Arc<AuthLifecycle>,
        services: MockServices,
        emit: impl FnOnce(String) -> Result<(), String> + Send + 'static,
        config: AuthInternalConfig<'static>,
    ) -> JoinHandle<Result<(), Error>> {
        tokio::spawn(authenticate_internal(
            "user".into(),
            lifecycle,
            |_| Ok(()),
            emit,
            config,
            CancellationToken::new(),
            services,
        ))
    }

    async fn send_valid(lifecycle: Arc<AuthLifecycle>) -> CallbackResult {
        let state = lifecycle
            .attempts
            .active_state()
            .await
            .expect("active test transaction");
        lifecycle
            .attempts
            .accept_callback(CallbackQuery {
                code: Some(AuthorizationCode::new("code".into())),
                state: Some(state),
                error: None,
            })
            .await
    }

    #[tokio::test]
    async fn opener_failure_cleans_state_and_listener() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let services = MockServices::new();
        let result = authenticate_internal(
            "user".into(),
            lifecycle.clone(),
            |_| Err("opener failed".into()),
            |_| Ok(()),
            config(),
            CancellationToken::new(),
            services.clone(),
        )
        .await;
        assert!(matches!(result, Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE));
        assert!(lifecycle.attempts.is_idle().await);
        assert!(services.listener_stopped.load(Ordering::Relaxed));
    }

    /// The command's opener: the link goes to the waiting window first, and a system browser
    /// that fails afterwards leaves the attempt waiting for the user to open the link by hand.
    #[tokio::test]
    async fn the_link_reaches_the_window_and_the_sign_in_waits_when_the_browser_fails() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let services = MockServices::new();
        let steps: Arc<std::sync::Mutex<Vec<String>>> = Arc::default();
        let announced = steps.clone();
        let opened = steps.clone();
        let opener = crate::infra::sign_in_link::announce_then_open(
            "attempt-1".into(),
            "main".into(),
            move |link| {
                announced
                    .lock()
                    .unwrap()
                    .push(format!("announce {}", link.attempt));
                assert!(link.url.starts_with("https://lichess.org/oauth?"));
                Ok(())
            },
            move |_| {
                opened.lock().unwrap().push("open".into());
                Err("xdg-open failed".into())
            },
        );
        let attempt = tokio::spawn(authenticate_internal(
            "user".into(),
            lifecycle.clone(),
            move |url| opener(url),
            |_| Ok(()),
            config(),
            CancellationToken::new(),
            services,
        ));
        // Bounded, so an opener that never announces or opens fails the test instead of hanging it.
        tokio::time::timeout(Duration::from_secs(5), async {
            while lifecycle.attempts.active_state().await.is_none()
                || steps.lock().unwrap().len() < 2
            {
                assert!(
                    !attempt.is_finished(),
                    "the attempt ended before both steps ran"
                );
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("the link is announced and the browser asked");
        assert_eq!(*steps.lock().unwrap(), ["announce attempt-1", "open"]);
        assert!(!attempt.is_finished());
        send_valid(lifecycle.clone()).await;
        assert!(attempt.await.expect("attempt task").is_ok());
    }

    /// The command itself opens through the shared sign-in opener, never the bare system opener,
    /// so the waiting window always gets the link (f-20261221-06).
    #[test]
    fn the_authenticate_command_opens_through_the_sign_in_opener() {
        let source = include_str!("oauth.rs");
        let start = source
            .find("pub async fn authenticate(")
            .expect("authenticate command");
        let end = start
            + source[start..]
                .find("\n}\n")
                .expect("end of the authenticate command");
        let body = &source[start..end];
        assert!(body.contains("sign_in_link::sign_in_opener("));
        assert!(!body.contains("open_url("));
    }

    #[tokio::test]
    async fn authentication_url_carries_configured_client_id() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let services = MockServices::new();
        let opened_url = Arc::new(std::sync::Mutex::new(None));
        let captured_url = opened_url.clone();
        let result = authenticate_internal(
            "user".into(),
            lifecycle,
            move |url| {
                *captured_url.lock().expect("captured URL mutex") =
                    Some(url::Url::parse(url).expect("OAuth authorization URL"));
                Err("stop after capturing URL".into())
            },
            |_| Ok(()),
            config(),
            CancellationToken::new(),
            services,
        )
        .await;

        assert!(matches!(result, Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE));
        let opened_url = opened_url.lock().expect("captured URL mutex");
        let client_id = opened_url
            .as_ref()
            .expect("browser opener receives a URL")
            .query_pairs()
            .find_map(|(key, value)| (key == "client_id").then(|| value.into_owned()));
        assert_eq!(client_id.as_deref(), Some("test-client-id"));
    }

    #[tokio::test]
    async fn bind_failure_clears_reserved_attempt() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let mut services = MockServices::new();
        services.bind_error = Some("occupied".into());
        let result = authenticate_internal(
            "user".into(),
            lifecycle.clone(),
            |_| Ok(()),
            |_| Ok(()),
            config(),
            CancellationToken::new(),
            services,
        )
        .await;
        assert!(matches!(result, Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE));
        assert!(lifecycle.attempts.is_idle().await);
    }

    #[tokio::test]
    async fn stale_generation_cleanup_does_not_clear_new_attempt() {
        let lifecycle = AuthLifecycle::default();
        let (first_generation, first_rx) = lifecycle
            .attempts
            .begin(CsrfToken::new_random())
            .await
            .expect("first attempt");
        lifecycle.attempts.clear_generation(first_generation).await;
        drop(first_rx);
        let (second_generation, second_rx) = lifecycle
            .attempts
            .begin(CsrfToken::new_random())
            .await
            .expect("second attempt");
        lifecycle.attempts.clear_generation(first_generation).await;
        assert!(lifecycle.attempts.active_state().await.is_some());
        lifecycle.attempts.clear_generation(second_generation).await;
        drop(second_rx);
        assert!(lifecycle.attempts.is_idle().await);
    }

    #[test]
    fn authentication_jobs_are_correlated_and_token_free() {
        let lifecycle = AuthLifecycle::default();
        let first = lifecycle.create_job();
        let second = lifecycle.create_job();
        assert_ne!(first.id, second.id);
        assert_eq!(
            lifecycle.job(&first.id),
            Some(AuthenticationStatus::Pending)
        );
        let failed = failed_status(&Error::OAuthAccountMismatch);
        lifecycle.complete_job(&first.id, failed.clone());
        assert_eq!(lifecycle.job(&first.id), Some(failed));
        assert_eq!(
            lifecycle.job(&second.id),
            Some(AuthenticationStatus::Pending)
        );
    }

    #[test]
    fn expired_authentication_job_is_evicted_on_lookup() {
        let lifecycle = AuthLifecycle::default();
        let job = AuthenticationJob {
            id: uuid::Uuid::new_v4().to_string(),
        };
        lifecycle.jobs.insert(
            job.id.clone(),
            (
                AuthenticationStatus::Pending,
                tokio::time::Instant::now() - JOB_TTL,
            ),
        );
        assert_eq!(lifecycle.job(&job.id), None);
        assert!(!lifecycle.jobs.contains_key(&job.id));
    }

    #[test]
    fn provider_endpoints_are_exactly_allowlisted() {
        let services = ProdOAuthServices::new(Arc::new(reqwest::Client::new()));
        assert_eq!(services.token_url, LICHESS_TOKEN_URL);
        assert_eq!(services.token_test_url, LICHESS_TOKEN_TEST_URL);
        for (endpoint, path) in [
            (LICHESS_ACCOUNT_URL, "/api/account"),
            (LICHESS_TOKEN_URL, "/api/token"),
            (LICHESS_TOKEN_TEST_URL, "/api/token/test"),
        ] {
            let parsed = reqwest::Url::parse(endpoint).unwrap();
            assert_eq!(parsed.scheme(), "https");
            assert_eq!(parsed.host_str(), Some("lichess.org"));
            assert_eq!(parsed.path(), path);
            assert!(parsed.query().is_none());
        }
    }

    #[tokio::test]
    async fn legacy_revocation_calls_services_once_with_the_supplied_token() {
        let services = MockServices::new();
        let outcome = revoke_legacy_lichess_token_internal("legacy-secret".into(), &services)
            .await
            .unwrap();
        assert_eq!(outcome, LichessRevocationOutcome::Revoked);
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 1);
        assert_eq!(*services.revoked_tokens.lock().await, vec!["legacy-secret"]);
    }

    fn assert_token_free_outcome(outcome: LichessRevocationOutcome, token: &str) {
        assert!(!serde_json::to_string(&outcome).unwrap().contains(token));
        assert!(!format!("{outcome:?}").contains(token));
    }

    #[tokio::test]
    async fn legacy_revocation_preserves_every_safe_outcome_as_successful_data() {
        use LichessRevocationOutcome::*;
        let token = "legacy-private-secret";
        for outcome in [Revoked, AlreadyInvalid, Unreachable, RateLimited, Rejected] {
            let mut services = MockServices::new();
            services.revoke_outcome = outcome;
            let result = revoke_legacy_lichess_token_internal(token.into(), &services)
                .await
                .unwrap();
            assert_eq!(result, outcome);
            assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 1);
            assert_eq!(*services.revoked_tokens.lock().await, vec![token]);
            assert_token_free_outcome(result, token);
        }
    }

    async fn read_revocation_request(stream: &mut tokio::net::TcpStream) -> String {
        use tokio::io::AsyncReadExt;
        let mut request = Vec::new();
        while !request.ends_with(b"\r\n\r\n") {
            request.push(stream.read_u8().await.unwrap());
            assert!(request.len() <= 8192);
        }
        let headers = String::from_utf8(request.clone()).unwrap();
        let length = headers
            .lines()
            .find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().unwrap())
            })
            .unwrap_or(0);
        assert!(length <= 8192);
        let mut body = vec![0; length];
        stream.read_exact(&mut body).await.unwrap();
        request.extend(body);
        String::from_utf8(request).unwrap()
    }

    fn assert_revocation_delete_request(request: &str) {
        assert!(request.starts_with("DELETE /api/token HTTP/1.1\r\n"));
        assert!(request.contains("authorization: Bearer loopback-private-secret\r\n"));
    }

    fn assert_revocation_confirmation_request(request: &str) {
        assert!(request.starts_with("POST /api/token/test HTTP/1.1\r\n"));
        assert!(request.contains("content-type: text/plain\r\n"));
        assert!(!request.contains("authorization:"));
        assert_eq!(
            request.split_once("\r\n\r\n").unwrap().1,
            "loopback-private-secret"
        );
    }

    fn revocation_response(status: &str, body: &str) -> String {
        format!(
            "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
    }

    async fn loopback_revocation(
        responses: Vec<String>,
    ) -> (Vec<String>, LichessRevocationOutcome) {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        // Only the loopback test bypasses public DNS policy. Production retains AppState's client.
        let services = ProdOAuthServices::with_token_urls(
            Arc::new(reqwest::Client::builder().no_proxy().build().unwrap()),
            format!("{origin}/api/token"),
            format!("{origin}/api/token/test"),
        );
        let server = async {
            let mut requests = Vec::new();
            for response in responses {
                let (mut stream, _) = listener.accept().await.unwrap();
                requests.push(read_revocation_request(&mut stream).await);
                // A bounded reader may close before this over-cap test response finishes.
                let _ = stream.write_all(response.as_bytes()).await;
            }
            requests
        };
        let (requests, outcome) = tokio::time::timeout(Duration::from_secs(3), async {
            tokio::join!(server, services.revoke_token("loopback-private-secret"))
        })
        .await
        .expect("revocation must reach and finish the loopback server");
        // An unexpected extra token-test request cannot succeed after the server exits.
        assert_token_free_outcome(outcome, "loopback-private-secret");
        (requests, outcome)
    }

    #[tokio::test]
    async fn production_revocation_sends_delete_with_bearer_and_checks_status() {
        use LichessRevocationOutcome::*;
        for (status, expected) in [
            ("200 OK", Revoked),
            ("204 No Content", Revoked),
            ("429 Too Many Requests", RateLimited),
            ("403 Forbidden", Rejected),
            ("500 Internal Server Error", Rejected),
        ] {
            let (requests, outcome) =
                loopback_revocation(vec![revocation_response(status, "No such token")]).await;
            assert_eq!(outcome, expected);
            assert_eq!(requests.len(), 1);
            assert_revocation_delete_request(&requests[0]);
        }
    }

    #[tokio::test]
    async fn production_revocation_only_confirms_the_exact_token_null_after_401() {
        use LichessRevocationOutcome::*;
        for (status, body, expected) in [
            (
                "200 OK",
                r#"{"loopback-private-secret":null}"#,
                AlreadyInvalid,
            ),
            (
                "200 OK",
                r#"{"loopback-private-secret":{"userId":"existing"}}"#,
                Rejected,
            ),
            ("200 OK", r#"{"another-token":null}"#, Rejected),
            ("200 OK", r#"{"loopback-private-secret":false}"#, Rejected),
            ("200 OK", r#"{"loopback-private-secret":"null"}"#, Rejected),
            ("200 OK", "null", Rejected),
            ("200 OK", "malformed loopback-private-secret", Rejected),
            (
                "429 Too Many Requests",
                "loopback-private-secret",
                RateLimited,
            ),
            (
                "401 Unauthorized",
                r#"{"loopback-private-secret":null}"#,
                Rejected,
            ),
            (
                "201 Created",
                r#"{"loopback-private-secret":null}"#,
                Rejected,
            ),
        ] {
            // Signature rejection of an existing token uses this same ambiguous DELETE body.
            let (requests, outcome) = loopback_revocation(vec![
                revocation_response("401 Unauthorized", "No such token"),
                revocation_response(status, body),
            ])
            .await;
            assert_eq!(outcome, expected);
            assert_eq!(requests.len(), 2);
            assert_revocation_confirmation_request(&requests[1]);
        }
    }

    #[tokio::test]
    async fn production_revocation_bounds_streaming_confirmation_and_distinguishes_read_failure() {
        use tokio::io::AsyncWriteExt;
        use LichessRevocationOutcome::*;
        let prefix = r#"{"loopback-private-secret":null}"#;
        let exact_cap = format!(
            "{prefix}{}",
            " ".repeat(MAX_TOKEN_TEST_RESPONSE_BYTES - prefix.len())
        );
        assert_eq!(exact_cap.len(), MAX_TOKEN_TEST_RESPONSE_BYTES);
        let oversize = format!("{exact_cap} ");
        for (response, expected) in [
            (String::new(), Unreachable),
            (revocation_response("200 OK", &exact_cap), AlreadyInvalid),
            (revocation_response("200 OK", &oversize), Rejected),
            // No Content-Length: enforce the cap on chunks, not just response headers.
            (format!("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n{oversize}\r\n0\r\n\r\n", oversize.len()), Rejected),
            // A declared length is not trusted as evidence that the complete JSON arrived.
            ("HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{\"loopback-private-secret\":null}".into(), Unreachable),
        ] {
            let (_, outcome) = loopback_revocation(vec![revocation_response("401 Unauthorized", ""), response]).await;
            assert_eq!(outcome, expected);
        }

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let services = ProdOAuthServices::with_token_urls(
            Arc::new(reqwest::Client::builder().no_proxy().build().unwrap()),
            format!("{origin}/api/token"),
            format!("{origin}/api/token/test"),
        );
        let server = async {
            let (mut delete, _) = listener.accept().await.unwrap();
            read_revocation_request(&mut delete).await;
            delete
                .write_all(revocation_response("401 Unauthorized", "").as_bytes())
                .await
                .unwrap();
            drop(delete);
            let (mut confirmation, _) = listener.accept().await.unwrap();
            read_revocation_request(&mut confirmation).await;
            confirmation
                .write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n")
                .await
                .unwrap();
            confirmation.write_all(oversize.as_bytes()).await.unwrap();
            // Windows loopback can accept this trailer into the receive window
            // after the client has stopped. The retained-byte counter is the
            // proof that those bytes were not kept.
            let trailing_body = vec![b' '; 16 * 1024 * 1024];
            tokio::time::timeout(
                Duration::from_secs(2),
                confirmation.write_all(&trailing_body),
            )
            .await
        };
        let retained = AtomicUsize::new(usize::MAX);
        // The byte cap is proven by `retained`, not by speed. This bound only
        // catches a hang: the production deadline plus the server's own
        // trailer-write bound and slack for a loaded runner (f-20261124-18,
        // a 3 s wall clock timed out on hosted macOS).
        let hang_bound = REVOCATION_TIMEOUT + Duration::from_secs(5);
        let (_extra_write, outcome) = tokio::time::timeout(hang_bound, async {
            tokio::join!(
                server,
                services.revoke_token_before(
                    "loopback-private-secret",
                    tokio::time::Instant::now() + REVOCATION_TIMEOUT,
                    Some(&retained),
                )
            )
        })
        .await
        .expect("over-cap loopback revocation must not hang");
        assert_eq!(outcome, Rejected);
        assert!(
            retained.load(Ordering::Relaxed) <= MAX_TOKEN_TEST_RESPONSE_BYTES,
            "retained revocation body exceeded the cap"
        );
        assert_token_free_outcome(outcome, "loopback-private-secret");
    }

    #[tokio::test]
    async fn production_revocation_uses_one_absolute_deadline_for_both_requests_and_reads() {
        use std::{future::Future, pin::Pin};
        use tokio::io::AsyncWriteExt;
        use tokio::time::Instant;

        async fn checkpoint<T>(
            client: Pin<&mut impl Future<Output = LichessRevocationOutcome>>,
            stage: impl Future<Output = T>,
            name: &str,
        ) -> T {
            tokio::select! {
                biased;
                outcome = client => panic!("revocation completed before {name}: {outcome:?}"),
                result = tokio::time::timeout(REVOCATION_TIMEOUT / 3, stage) => {
                    result.unwrap_or_else(|_| panic!("revocation checkpoint timed out: {name}"))
                }
            }
        }

        assert_eq!(REVOCATION_TIMEOUT, Duration::from_secs(30));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let services = ProdOAuthServices::with_token_urls(
            Arc::new(reqwest::Client::builder().no_proxy().build().unwrap()),
            format!("{url}/api/token"),
            format!("{url}/api/token/test"),
        );
        let retained = AtomicUsize::new(0);
        let started = Instant::now();
        let deadline = started + REVOCATION_TIMEOUT;
        let client =
            services.revoke_token_before("loopback-private-secret", deadline, Some(&retained));
        tokio::pin!(client);
        let (mut delete, delete_request, delete_received) = checkpoint(
            client.as_mut(),
            async {
                let (mut delete, _) = listener.accept().await.unwrap();
                let request = read_revocation_request(&mut delete).await;
                (delete, request, Instant::now())
            },
            "DELETE receipt",
        )
        .await;
        assert_revocation_delete_request(&delete_request);
        let first_consumption = REVOCATION_TIMEOUT / 2;
        assert!(delete_received + first_consumption < deadline);
        // No stage watchdog survives a jump, and only this controller advances time.
        tokio::time::pause();
        tokio::time::advance(first_consumption).await;
        tokio::time::resume();

        // POST cannot begin before we release DELETE's 401. This lower bound is
        // earlier than POST receipt and also bounds any renewed body-read budget.
        let second_request_not_before = Instant::now();
        let earliest_renewed_deadline = second_request_not_before + REVOCATION_TIMEOUT;
        let body = r#"{"loopback-private-secret":null}"#;
        let prefix = r#"{"loopback-private-secret":"#;
        assert!(!prefix.is_empty() && prefix.len() < body.len());
        let (confirmation, post_request, post_received) = checkpoint(
            client.as_mut(),
            async {
                delete
                    .write_all(revocation_response("401 Unauthorized", "").as_bytes())
                    .await
                    .unwrap();
                drop(delete);
                let (mut confirmation, _) = listener.accept().await.unwrap();
                let request = read_revocation_request(&mut confirmation).await;
                let received = Instant::now();
                confirmation
                    .write_all(
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{prefix}",
                            body.len()
                        )
                        .as_bytes(),
                    )
                    .await
                    .unwrap();
                (confirmation, request, received)
            },
            "401 response and POST receipt",
        )
        .await;
        assert_revocation_confirmation_request(&post_request);
        let body_entered = checkpoint(
            client.as_mut(),
            async {
                while retained.load(Ordering::Relaxed) != prefix.len() {
                    tokio::task::yield_now().await;
                }
                Instant::now()
            },
            "client retention of the incomplete body prefix",
        )
        .await;
        assert_eq!(retained.load(Ordering::Relaxed), prefix.len());
        assert!(delete_received + first_consumption <= second_request_not_before);
        assert!(second_request_not_before <= post_received && post_received <= body_entered);
        assert!(body_entered < deadline);

        let margin = REVOCATION_TIMEOUT / 6;
        let expiry_probe = deadline + margin;
        let observation_limit = earliest_renewed_deadline - margin;
        assert!(body_entered < expiry_probe);
        assert!(deadline < expiry_probe && expiry_probe < observation_limit);
        assert!(observation_limit < earliest_renewed_deadline);
        tokio::time::pause();
        tokio::time::advance(expiry_probe - Instant::now()).await;
        tokio::time::resume();

        // Keep the incomplete response and its socket open. Tokio advance does
        // not guarantee immediate timer readiness, so await with time running.
        let outcome = tokio::time::timeout_at(observation_limit, client.as_mut())
            .await
            .expect("original revocation deadline must expire before any renewed budget");
        let completed = Instant::now();
        drop(confirmation);
        drop(listener);
        assert!(deadline < completed && completed < observation_limit);
        assert!(completed < earliest_renewed_deadline);
        assert_eq!(outcome, LichessRevocationOutcome::Unreachable);
        assert_token_free_outcome(outcome, "loopback-private-secret");
        eprintln!(
            "revocation boundaries from start: DELETE={:?}, before401={:?}, POST={:?}, body={:?}, original={:?}, completed={:?}, observation_limit={:?}, earliest_renewed={:?}",
            delete_received - started,
            second_request_not_before - started,
            post_received - started,
            body_entered - started,
            deadline - started,
            completed - started,
            observation_limit - started,
            earliest_renewed_deadline - started,
        );
    }

    #[tokio::test]
    async fn production_revocation_redacts_connection_failure() {
        // Keep the port reserved for the whole dial: a freed ephemeral port can be
        // handed to a concurrent loopback fixture (f-20261101-02).
        let reservation = tokio::net::TcpSocket::new_v4().unwrap();
        reservation.bind("127.0.0.1:0".parse().unwrap()).unwrap();
        let addr = reservation.local_addr().unwrap();
        let url = format!("http://{addr}/api/token");
        let assert_held = || {
            assert_eq!(
                std::net::TcpListener::bind(addr).unwrap_err().kind(),
                std::io::ErrorKind::AddrInUse,
            );
        };
        assert_held();
        // Distinguishes a non-listening reservation (dial fails) from a
        // listening-but-never-accepting one (loopback handshake completes in
        // the backlog, so connect_timeout returns Ok).
        //
        // Linux and Windows RST a SYN to a bound, never-listened socket
        // (ConnectionRefused). macOS tcp_input drops that SYN when the matching
        // socket is bound but in TCPS_CLOSED, so the dial times out (observed
        // on rust-macos-test run 41271269599). Production revocation on macOS
        // therefore reaches Unreachable through the 2 s client timeout rather
        // than a refusal. A listening reservation still completes the loopback
        // handshake well inside the macOS probe timeout and would turn this red.
        #[cfg(target_os = "macos")]
        const RESERVATION_REFUSE_TIMEOUT: Duration = Duration::from_secs(1);
        #[cfg(not(target_os = "macos"))]
        const RESERVATION_REFUSE_TIMEOUT: Duration = Duration::from_secs(10);
        #[cfg(target_os = "macos")]
        const RESERVATION_REFUSE_KIND: std::io::ErrorKind = std::io::ErrorKind::TimedOut;
        #[cfg(not(target_os = "macos"))]
        const RESERVATION_REFUSE_KIND: std::io::ErrorKind = std::io::ErrorKind::ConnectionRefused;
        assert_eq!(
            std::net::TcpStream::connect_timeout(&addr, RESERVATION_REFUSE_TIMEOUT)
                .unwrap_err()
                .kind(),
            RESERVATION_REFUSE_KIND,
        );
        let client = Arc::new(
            reqwest::Client::builder()
                .no_proxy()
                .timeout(Duration::from_secs(2))
                .build()
                .unwrap(),
        );
        let services = ProdOAuthServices::with_token_urls(client, url.clone(), url);
        let token = "refused-connection-private-secret";
        let outcome = services.revoke_token(token).await;
        assert_eq!(outcome, LichessRevocationOutcome::Unreachable);
        assert_token_free_outcome(outcome, token);
        assert_held();
        drop(reservation);
    }

    #[tokio::test]
    async fn legacy_migration_verifies_identity_before_storing_an_opaque_handle() {
        let temp = tempfile::tempdir().unwrap();
        let credentials = Arc::new(crate::credentials::CredentialManager::new(Arc::new(
            crate::credentials::MemoryCredentialStore::default(),
        )));
        credentials
            .initialize(&crate::infra::path_authority::AppDataDir::for_test(
                temp.path(),
            ))
            .unwrap();
        let result = migrate_legacy_token_internal(
            "user".into(),
            "legacy-token".into(),
            credentials.clone(),
            &MockServices::new(),
        )
        .await
        .unwrap();
        assert_eq!(result.account.username, "user");
        assert!(!result.durability_uncertain);
        assert_eq!(credentials.list().unwrap(), vec![result.account]);
        assert!(!std::fs::read_to_string(
            temp.path()
                .join("credentials")
                .join("lichess-accounts.json"),
        )
        .unwrap()
        .contains("legacy-token"));
    }

    #[tokio::test]
    async fn persist_stashed_token_returns_the_stored_account() {
        let credentials = Arc::new(crate::credentials::CredentialManager::new(Arc::new(
            crate::credentials::MemoryCredentialStore::default(),
        )));
        let stash = Arc::new(std::sync::Mutex::new(Some("token".into())));
        let services = MockServices::new();

        let status =
            persist_stashed_lichess_token("user".into(), credentials.clone(), stash, &services)
                .await
                .unwrap();

        let AuthenticationStatus::Succeeded {
            account,
            durability_uncertain,
        } = status
        else {
            panic!("successful persistence must produce a successful status");
        };
        assert_eq!(account.username, "user");
        assert!(!durability_uncertain);
        assert_eq!(credentials.list().unwrap(), vec![account]);
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 0);
        assert!(services.revoked_tokens.lock().await.is_empty());
    }

    #[tokio::test]
    async fn persist_stashed_token_rejects_a_poisoned_stash() {
        let credentials = Arc::new(crate::credentials::CredentialManager::new(Arc::new(
            crate::credentials::MemoryCredentialStore::default(),
        )));
        let stash = Arc::new(std::sync::Mutex::new(Some("token".into())));
        let stash_to_poison = stash.clone();
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = stash_to_poison.lock().unwrap();
            panic!("poison OAuth token stash");
        }));
        assert!(result.is_err());

        assert!(matches!(
            persist_stashed_lichess_token("user".into(), credentials, stash, &MockServices::new()).await,
            Err(Error::Conflict(message)) if message == "OAuth token stash was unavailable"
        ));
    }

    #[tokio::test]
    async fn persist_stashed_token_maps_uncertain_durability_to_success() {
        let temp = tempfile::tempdir().unwrap();
        let credentials = Arc::new(
            crate::credentials::CredentialManager::with_uncertain_persistence(Arc::new(
                crate::credentials::MemoryCredentialStore::default(),
            )),
        );
        credentials
            .initialize(&crate::infra::path_authority::AppDataDir::for_test(
                temp.path(),
            ))
            .unwrap();
        let stash = Arc::new(std::sync::Mutex::new(Some("token".into())));

        let services = MockServices::new();
        let status =
            persist_stashed_lichess_token("user".into(), credentials.clone(), stash, &services)
                .await
                .unwrap();

        let AuthenticationStatus::Succeeded {
            account,
            durability_uncertain,
        } = status
        else {
            panic!("uncertain persistence must remain successful");
        };
        assert!(durability_uncertain);
        assert_eq!(credentials.list().unwrap(), vec![account]);
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 0);
        assert!(services.revoked_tokens.lock().await.is_empty());
    }

    #[tokio::test]
    async fn persist_stashed_token_revokes_on_store_error_and_preserves_the_error() {
        use LichessRevocationOutcome::*;
        for outcome in [Revoked, AlreadyInvalid, Unreachable, RateLimited, Rejected] {
            let credentials = Arc::new(crate::credentials::CredentialManager::new(Arc::new(
                RejectingCredentialStore,
            )));
            let stash = Arc::new(std::sync::Mutex::new(Some("token".into())));
            let mut services = MockServices::new();
            services.revoke_outcome = outcome;

            assert!(matches!(
                persist_stashed_lichess_token("user".into(), credentials, stash.clone(), &services)
                    .await,
                Err(Error::CredentialRecoveryRequired)
            ));
            assert!(stash.lock().unwrap().is_none());
            assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 1);
            assert_eq!(*services.revoked_tokens.lock().await, vec!["token"]);
        }
    }

    #[tokio::test]
    async fn migration_rejects_identity_mismatch_without_storing_the_token() {
        let temp = tempfile::tempdir().unwrap();
        let credentials = Arc::new(crate::credentials::CredentialManager::new(Arc::new(
            crate::credentials::MemoryCredentialStore::default(),
        )));
        credentials
            .initialize(&crate::infra::path_authority::AppDataDir::for_test(
                temp.path(),
            ))
            .unwrap();
        assert!(migrate_legacy_token_internal(
            "different".into(),
            "legacy-token".into(),
            credentials.clone(),
            &MockServices::new()
        )
        .await
        .is_err());
        assert!(credentials.list().unwrap().is_empty());
    }

    #[tokio::test]
    async fn local_removal_stays_committed_for_every_provider_outcome() {
        use LichessRevocationOutcome::*;
        for outcome in [Revoked, AlreadyInvalid, Unreachable, RateLimited, Rejected] {
            let temp = tempfile::tempdir().unwrap();
            let credentials = Arc::new(crate::credentials::CredentialManager::new(Arc::new(
                crate::credentials::MemoryCredentialStore::default(),
            )));
            credentials
                .initialize(&crate::infra::path_authority::AppDataDir::for_test(
                    temp.path(),
                ))
                .unwrap();
            let account = credentials
                .store_lichess_token("user".into(), "token".into())
                .unwrap()
                .account;
            let mut services = MockServices::new();
            services.revoke_outcome = outcome;
            assert_eq!(
                remove_lichess_account_internal(
                    account.handle.clone(),
                    credentials.clone(),
                    &services
                )
                .await
                .unwrap(),
                LichessAccountRemoval::Removed {
                    revocation_pending: !matches!(outcome, Revoked | AlreadyInvalid),
                    revocation_outcome: Some(outcome),
                    durability_uncertain: false,
                }
            );
            assert!(credentials.list().unwrap().is_empty());
            assert_eq!(credentials.token(&account.handle).unwrap(), None);
            assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 1);
        }
    }

    #[tokio::test]
    async fn uncertain_removal_and_revocation_pending_are_independent() {
        use LichessRevocationOutcome::*;
        for outcome in [Revoked, AlreadyInvalid, Unreachable, RateLimited, Rejected] {
            let temp = tempfile::tempdir().unwrap();
            let credentials = Arc::new(
                crate::credentials::CredentialManager::with_uncertain_persistence(Arc::new(
                    crate::credentials::MemoryCredentialStore::default(),
                )),
            );
            credentials
                .initialize(&crate::infra::path_authority::AppDataDir::for_test(
                    temp.path(),
                ))
                .unwrap();
            let account = credentials
                .store_lichess_token("user".into(), "token".into())
                .unwrap()
                .account;
            let mut services = MockServices::new();
            services.revoke_outcome = outcome;

            assert_eq!(
                remove_lichess_account_internal(account.handle, credentials.clone(), &services)
                    .await
                    .unwrap(),
                LichessAccountRemoval::Removed {
                    revocation_pending: !matches!(outcome, Revoked | AlreadyInvalid),
                    revocation_outcome: Some(outcome),
                    durability_uncertain: true,
                }
            );
            assert!(credentials.list().unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn removal_without_a_local_token_does_not_claim_a_provider_attempt() {
        struct MissingTokenStore;
        impl crate::credentials::CredentialStore for MissingTokenStore {
            fn set(&self, _: &str, _: &str) -> Result<(), Error> {
                Ok(())
            }
            fn get(&self, _: &str) -> Result<Option<String>, Error> {
                Ok(None)
            }
            fn delete(&self, _: &str) -> Result<(), Error> {
                Ok(())
            }
        }
        let temp = tempfile::tempdir().unwrap();
        let credentials = Arc::new(crate::credentials::CredentialManager::new(Arc::new(
            MissingTokenStore,
        )));
        credentials
            .initialize(&crate::infra::path_authority::AppDataDir::for_test(
                temp.path(),
            ))
            .unwrap();
        let account = credentials
            .store_lichess_token("user".into(), "token".into())
            .unwrap()
            .account;
        let services = MockServices::new();
        assert_eq!(
            remove_lichess_account_internal(account.handle, credentials.clone(), &services)
                .await
                .unwrap(),
            LichessAccountRemoval::Removed {
                revocation_pending: false,
                revocation_outcome: None,
                durability_uncertain: false,
            }
        );
        assert!(credentials.list().unwrap().is_empty());
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 0);
    }

    fn started_credentials(
        store: Arc<FaultyStore>,
        app_data: &std::path::Path,
    ) -> Arc<crate::credentials::CredentialManager> {
        let credentials = Arc::new(crate::credentials::CredentialManager::new(store));
        credentials
            .initialize(&crate::infra::path_authority::AppDataDir::for_test(
                app_data,
            ))
            .unwrap();
        credentials
    }

    async fn sign_in(
        credentials: &Arc<crate::credentials::CredentialManager>,
        token: &str,
        services: &MockServices,
    ) -> LichessAccountMetadata {
        let stash = Arc::new(std::sync::Mutex::new(Some(token.to_owned())));
        match persist_stashed_lichess_token("user".into(), credentials.clone(), stash, services)
            .await
            .unwrap()
        {
            AuthenticationStatus::Succeeded { account, .. } => account,
            status => panic!("the sign-in must succeed, got {status:?}"),
        }
    }

    #[tokio::test]
    async fn signing_in_again_revokes_only_the_replaced_token() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(FaultyStore::default());
        let credentials = started_credentials(store.clone(), temp.path());
        let mut services = MockServices::new();

        let first = sign_in(&credentials, "first", &services).await;
        assert!(services.revoked_tokens.lock().await.is_empty());

        // A revocation that does not reach the provider leaves the sign-in successful.
        services.revoke_outcome = LichessRevocationOutcome::Unreachable;
        let second = sign_in(&credentials, "second", &services).await;
        assert_eq!(second, first);
        assert_eq!(*services.revoked_tokens.lock().await, vec!["first"]);
        assert_eq!(
            credentials.token(&second.handle).unwrap().as_deref(),
            Some("second")
        );

        // The replaced token cannot be read: the sign-in still succeeds, and nothing is revoked.
        store.silent.store(true, Ordering::Relaxed);
        sign_in(&credentials, "third", &services).await;
        store.silent.store(false, Ordering::Relaxed);
        assert_eq!(
            credentials.token(&second.handle).unwrap().as_deref(),
            Some("third")
        );
        assert_eq!(*services.revoked_tokens.lock().await, vec!["first"]);
    }

    #[tokio::test]
    async fn migrating_a_token_revokes_the_one_it_replaces_but_never_itself() {
        let temp = tempfile::tempdir().unwrap();
        let credentials = started_credentials(Arc::default(), temp.path());
        let services = MockServices::new();
        for (token, revoked) in [
            ("stored", vec![]),
            ("stored", vec![]),
            ("new", vec!["stored"]),
        ] {
            migrate_legacy_token_internal(
                "user".into(),
                token.into(),
                credentials.clone(),
                &services,
            )
            .await
            .unwrap();
            assert_eq!(*services.revoked_tokens.lock().await, revoked);
        }
    }

    #[tokio::test]
    async fn a_logout_whose_delete_fails_revokes_the_token_at_once() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(FaultyStore::default());
        let credentials = started_credentials(store.clone(), temp.path());
        let services = MockServices::new();
        let account = sign_in(&credentials, "token", &services).await;

        store.refuse_deletes.store(true, Ordering::Relaxed);
        assert!(
            remove_lichess_account_internal(account.handle, credentials, &services)
                .await
                .is_err()
        );
        assert_eq!(*services.revoked_tokens.lock().await, vec!["token"]);
    }

    #[tokio::test]
    async fn a_logout_the_keyring_refused_revokes_the_token_after_the_next_start() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(FaultyStore::default());
        let credentials = started_credentials(store.clone(), temp.path());
        let services = MockServices::new();
        let account = sign_in(&credentials, "token", &services).await;

        store.silent.store(true, Ordering::Relaxed);
        assert!(
            remove_lichess_account_internal(account.handle, credentials.clone(), &services)
                .await
                .is_err()
        );
        assert!(services.revoked_tokens.lock().await.is_empty());
        drop(credentials);

        store.silent.store(false, Ordering::Relaxed);
        let restarted = started_credentials(store.clone(), temp.path());
        assert!(restarted.list().unwrap().is_empty());
        finish_interrupted(&restarted, &services).await;
        assert_eq!(*services.revoked_tokens.lock().await, vec!["token"]);

        // The finished logout left nothing to revoke at the start after that.
        let later = started_credentials(store, temp.path());
        finish_interrupted(&later, &services).await;
        assert_eq!(*services.revoked_tokens.lock().await, vec!["token"]);
    }

    #[tokio::test]
    async fn removing_an_unknown_account_does_not_revoke_a_provider_token() {
        let temp = tempfile::tempdir().unwrap();
        let credentials = Arc::new(crate::credentials::CredentialManager::new(Arc::new(
            crate::credentials::MemoryCredentialStore::default(),
        )));
        credentials
            .initialize(&crate::infra::path_authority::AppDataDir::for_test(
                temp.path(),
            ))
            .unwrap();
        let services = MockServices::new();

        assert_eq!(
            remove_lichess_account_internal(LichessAccountHandle::new(), credentials, &services)
                .await
                .unwrap(),
            LichessAccountRemoval::NotFound
        );
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 0);
    }

    #[tokio::test]
    async fn concurrent_attempts_keep_independent_callback_transactions() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let first_state = CsrfToken::new_random();
        let second_state = CsrfToken::new_random();
        let (first_generation, first_rx) =
            lifecycle.attempts.begin(first_state.clone()).await.unwrap();
        let (second_generation, second_rx) = lifecycle
            .attempts
            .begin(second_state.clone())
            .await
            .unwrap();
        assert_eq!(
            lifecycle
                .attempts
                .accept_callback(CallbackQuery {
                    code: Some(AuthorizationCode::new("one".into())),
                    state: Some(second_state),
                    error: None
                })
                .await,
            CallbackResult::AcceptedCode
        );
        assert!(matches!(second_rx.await, Ok(CallbackSignal::Code(_))));
        assert_eq!(
            lifecycle
                .attempts
                .accept_callback(CallbackQuery {
                    code: Some(AuthorizationCode::new("two".into())),
                    state: Some(first_state),
                    error: None
                })
                .await,
            CallbackResult::AcceptedCode
        );
        assert!(matches!(first_rx.await, Ok(CallbackSignal::Code(_))));
        lifecycle.attempts.clear_generation(first_generation).await;
        lifecycle.attempts.clear_generation(second_generation).await;
        assert!(lifecycle.attempts.is_idle().await);
    }

    #[tokio::test]
    async fn mismatch_does_not_consume_then_valid_callback_succeeds() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let services = MockServices::new();
        let task = start_attempt(lifecycle.clone(), services, |_| Ok(()));
        tokio::task::yield_now().await;
        assert_eq!(
            lifecycle
                .attempts
                .accept_callback(CallbackQuery {
                    code: Some(AuthorizationCode::new("bad".into())),
                    state: Some(CsrfToken::new("wrong".into())),
                    error: None,
                })
                .await,
            CallbackResult::Mismatch
        );
        assert!(lifecycle.attempts.active_state().await.is_some());
        assert_eq!(
            send_valid(lifecycle.clone()).await,
            CallbackResult::AcceptedCode
        );
        assert!(task.await.expect("task join").is_ok());
    }

    #[tokio::test]
    async fn callback_without_state_is_rejected_before_transaction_lookup() {
        let lifecycle = AuthLifecycle::default();

        assert_eq!(
            lifecycle
                .attempts
                .accept_callback(CallbackQuery {
                    code: Some(AuthorizationCode::new("code".into())),
                    state: None,
                    error: None,
                })
                .await,
            CallbackResult::Mismatch
        );
    }

    #[tokio::test]
    async fn unknown_callback_state_reports_no_active_transaction_when_idle() {
        let lifecycle = AuthLifecycle::default();

        assert_eq!(
            lifecycle
                .attempts
                .accept_callback(CallbackQuery {
                    code: Some(AuthorizationCode::new("code".into())),
                    state: Some(CsrfToken::new("unknown".into())),
                    error: None,
                })
                .await,
            CallbackResult::Missing
        );
    }

    #[tokio::test]
    async fn callback_with_code_and_error_is_treated_as_rejection() {
        let lifecycle = AuthLifecycle::default();
        let state = CsrfToken::new_random();
        let (_, callback_rx) = lifecycle.attempts.begin(state.clone()).await.unwrap();

        assert_eq!(
            lifecycle
                .attempts
                .accept_callback(CallbackQuery {
                    code: Some(AuthorizationCode::new("code".into())),
                    state: Some(state),
                    error: Some("access_denied".into()),
                })
                .await,
            CallbackResult::AcceptedRejection
        );
        assert!(matches!(callback_rx.await, Ok(CallbackSignal::Rejected)));
    }

    #[tokio::test]
    async fn replay_fails_after_one_valid_callback() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let task = start_attempt(lifecycle.clone(), MockServices::new(), |_| Ok(()));
        tokio::task::yield_now().await;
        let state = lifecycle
            .attempts
            .active_state()
            .await
            .expect("active test transaction");
        assert_eq!(
            lifecycle
                .attempts
                .accept_callback(CallbackQuery {
                    code: Some(AuthorizationCode::new("code".into())),
                    state: Some(state.clone()),
                    error: None,
                })
                .await,
            CallbackResult::AcceptedCode
        );
        let (next_generation, next_rx) = lifecycle
            .attempts
            .begin(CsrfToken::new_random())
            .await
            .unwrap();
        assert_eq!(
            lifecycle
                .attempts
                .accept_callback(CallbackQuery {
                    code: Some(AuthorizationCode::new("replay".into())),
                    state: Some(state),
                    error: None,
                })
                .await,
            CallbackResult::Closed
        );
        assert!(task.await.expect("task join").is_ok());
        lifecycle.attempts.clear_generation(next_generation).await;
        drop(next_rx);
    }

    #[tokio::test]
    async fn timeout_returns_generic_error_and_cleans_up() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let services = MockServices::new();
        let task = start_attempt_with_config(
            lifecycle.clone(),
            services.clone(),
            |_| Ok(()),
            short_config(),
        );
        let result = task.await.expect("task join");
        assert!(matches!(result, Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE));
        assert!(lifecycle.attempts.is_idle().await);
        assert!(services.listener_stopped.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn a_cancelled_sign_in_leaves_its_job_cancelled_and_stores_nothing() {
        for verifying in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let store = Arc::new(crate::infra::test_server::FaultyStore::default());
            let credentials = started_credentials(store, directory.path());
            let lifecycle = Arc::new(AuthLifecycle::default());
            let mut services = MockServices::new();
            services.verify_delay = verifying.then_some(Duration::from_secs(60));
            let sign_ins = Arc::new(SignInAttempts::default());
            let entry = sign_ins.enter(SignInKind::Lichess, "one", "main").unwrap();
            let config = AuthInternalConfig {
                timeout_duration: Duration::from_secs(300),
                ..config()
            };
            let job = start_job(lifecycle.clone(), entry, {
                let (lifecycle, credentials, services) =
                    (lifecycle.clone(), credentials.clone(), services.clone());
                |cancellation| async move {
                    let user = "user".into();
                    let open = |_: &str| Ok(());
                    sign_in_lichess(
                        user,
                        lifecycle,
                        credentials,
                        open,
                        config,
                        cancellation,
                        services,
                    )
                    .await
                }
            });
            let started = async {
                while lifecycle.attempts.is_idle().await {
                    tokio::task::yield_now().await;
                }
            };
            tokio::time::timeout(Duration::from_secs(5), started)
                .await
                .expect("the sign-in waits for the browser");
            if verifying {
                assert_eq!(
                    send_valid(lifecycle.clone()).await,
                    CallbackResult::AcceptedCode
                );
                while !services.exchange_started.load(Ordering::Relaxed) {
                    tokio::task::yield_now().await;
                }
                tokio::task::yield_now().await;
            }
            assert_eq!(lifecycle.job(&job.id), Some(AuthenticationStatus::Pending));
            sign_ins.cancel("one");
            tokio::time::timeout(Duration::from_secs(5), sign_ins.shutdown())
                .await
                .expect("the cancelled sign-in ends");
            let ended = async {
                while lifecycle.job(&job.id) == Some(AuthenticationStatus::Pending) {
                    tokio::task::yield_now().await;
                }
            };
            tokio::time::timeout(Duration::from_secs(5), ended)
                .await
                .expect("the job leaves pending");
            assert_eq!(
                lifecycle.job(&job.id),
                Some(AuthenticationStatus::Failed {
                    reason: AuthenticationFailure::Cancelled
                })
            );
            assert!(lifecycle.attempts.is_idle().await);
            assert!(services.listener_stopped.load(Ordering::Relaxed));
            assert!(credentials.list().unwrap().is_empty());
            // A token that had been issued is given back.
            let revoked = if verifying { vec!["token"] } else { vec![] };
            assert_eq!(*services.revoked_tokens.lock().await, revoked);
        }
    }

    #[test]
    fn each_end_of_a_sign_in_has_its_own_job_status() {
        for (error, reason) in [
            (AttemptError::Cancelled, AuthenticationFailure::Cancelled),
            (AttemptError::InvalidId, AuthenticationFailure::Other),
            (
                AttemptError::Failed(Error::OAuthAccountMismatch),
                AuthenticationFailure::AccountMismatch,
            ),
        ] {
            assert_eq!(
                ended_status(Err(error)),
                AuthenticationStatus::Failed { reason }
            );
        }
    }

    #[tokio::test]
    async fn provider_denial_with_matching_state_is_terminal_and_cleans_up() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let services = MockServices::new();
        let task = start_attempt(lifecycle.clone(), services.clone(), |_| Ok(()));
        tokio::task::yield_now().await;
        let state = lifecycle
            .attempts
            .active_state()
            .await
            .expect("active test transaction");
        let uri: Uri = format!("/callback?error=access_denied&state={}", state.secret())
            .parse()
            .expect("valid callback URI");
        let Query(query) = Query::<CallbackQuery>::try_from_uri(&uri)
            .expect("provider denial query is accepted by Axum");
        assert_eq!(
            lifecycle.attempts.accept_callback(query).await,
            CallbackResult::AcceptedRejection
        );
        assert!(
            matches!(task.await.expect("task join"), Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE)
        );
        assert!(lifecycle.attempts.is_idle().await);
        assert!(services.listener_stopped.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn empty_callback_with_matching_state_is_rendered_as_rejection() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let services = MockServices::new();
        let task = start_attempt(lifecycle.clone(), services.clone(), |_| Ok(()));
        tokio::task::yield_now().await;
        let state = lifecycle
            .attempts
            .active_state()
            .await
            .expect("active test transaction");
        let result = lifecycle
            .attempts
            .accept_callback(CallbackQuery {
                code: None,
                state: Some(state),
                error: None,
            })
            .await;
        assert_eq!(result, CallbackResult::AcceptedRejection);
        assert_eq!(
            callback_page(result).0,
            "Authentication was cancelled or denied."
        );
        assert!(
            matches!(task.await.expect("task join"), Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE)
        );
        assert!(lifecycle.attempts.is_idle().await);
        assert!(services.listener_stopped.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn deadline_cancels_pending_exchange_and_cleans_up() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let mut services = MockServices::new();
        services.exchange_pending = true;
        let task = start_attempt_with_config(
            lifecycle.clone(),
            services.clone(),
            |_| Ok(()),
            deadline_config(),
        );
        tokio::task::yield_now().await;
        assert_eq!(
            send_valid(lifecycle.clone()).await,
            CallbackResult::AcceptedCode
        );
        assert!(tokio::time::timeout(Duration::from_millis(50), async {
            while !services.exchange_started.load(Ordering::Relaxed) {
                tokio::task::yield_now().await;
            }
        })
        .await
        .is_ok());
        let result = tokio::time::timeout(Duration::from_millis(200), task)
            .await
            .expect("transaction deadline");
        assert!(
            matches!(result.expect("task join"), Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE)
        );
        assert!(lifecycle.attempts.is_idle().await);
        assert!(services.listener_stopped.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn deadline_aborts_listener_that_ignores_shutdown() {
        // The 100 ms watchdog runs in paused (virtual) time, so wall-clock delay
        // cannot trip it: the blocking SIMULATED_RUNNER_STALL below stands in for a
        // loaded runner and fails the test only if the clock is not paused.
        // What still overruns the bound is virtual time: a shutdown that waited the
        // full LISTENER_DRAIN_TIMEOUT (1 s) instead of the remaining 20 ms
        // short_config deadline.
        tokio::time::pause();
        const SIMULATED_RUNNER_STALL: Duration = Duration::from_millis(150);
        let lifecycle = Arc::new(AuthLifecycle::default());
        let mut services = MockServices::new();
        services.listener_ignores_shutdown = true;
        let task = start_attempt_with_config(
            lifecycle.clone(),
            services.clone(),
            |_| Ok(()),
            short_config(),
        );
        let watchdog = tokio::time::timeout(Duration::from_millis(100), task);
        std::thread::sleep(SIMULATED_RUNNER_STALL);
        let result = watchdog.await.expect("bounded listener shutdown");
        assert!(
            matches!(result.expect("task join"), Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE)
        );
        assert!(lifecycle.attempts.is_idle().await);
        assert!(services.listener_aborted.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn token_endpoint_failure_cleans_up() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let mut services = MockServices::new();
        services.exchange_error = Some("token endpoint unavailable".into());
        let task = start_attempt(lifecycle.clone(), services.clone(), |_| Ok(()));
        tokio::task::yield_now().await;
        assert_eq!(
            send_valid(lifecycle.clone()).await,
            CallbackResult::AcceptedCode
        );
        assert!(
            matches!(task.await.expect("task join"), Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE)
        );
        assert!(lifecycle.attempts.is_idle().await);
        assert!(services.listener_stopped.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn a_typed_name_with_spaces_signs_in_the_same_account() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let services = MockServices::new();
        let (url_sender, url) = oneshot::channel();
        let task = tokio::spawn(authenticate_internal(
            " user ".into(),
            lifecycle.clone(),
            move |url| url_sender.send(url.to_owned()).map_err(|_| "closed".into()),
            |_| Ok(()),
            config(),
            CancellationToken::new(),
            services.clone(),
        ));
        let url = url.await.unwrap();
        assert_eq!(send_valid(lifecycle).await, CallbackResult::AcceptedCode);
        task.await.expect("task join").unwrap();
        assert!(
            url.contains("username=user&") || url.ends_with("username=user"),
            "{url}"
        );
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 0);

        let temp = tempfile::tempdir().unwrap();
        let credentials = started_credentials(Arc::default(), temp.path());
        let stash = Arc::new(std::sync::Mutex::new(Some("token".into())));
        persist_stashed_lichess_token(" user ".into(), credentials.clone(), stash, &services)
            .await
            .unwrap();
        assert_eq!(credentials.list().unwrap()[0].username, "user");
    }

    #[test]
    fn only_an_account_mismatch_is_named_as_the_reason_of_a_failure() {
        for (source, reason) in [
            (
                Error::OAuthAccountMismatch,
                AuthenticationFailure::AccountMismatch,
            ),
            (
                Error::OAuthFailure(OAUTH_FAILURE.into()),
                AuthenticationFailure::Other,
            ),
            (
                Error::CredentialRecoveryRequired,
                AuthenticationFailure::Other,
            ),
        ] {
            assert_eq!(
                failed_status(&source),
                AuthenticationStatus::Failed { reason }
            );
        }
    }

    #[tokio::test]
    async fn identity_mismatch_revokes_the_token_and_names_the_mismatch() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let mut services = MockServices::new();
        services.verified_username = "different-user".into();
        let task = start_attempt(lifecycle.clone(), services.clone(), |_| Ok(()));
        tokio::task::yield_now().await;
        assert_eq!(
            send_valid(lifecycle.clone()).await,
            CallbackResult::AcceptedCode
        );
        assert!(matches!(
            task.await.expect("task join"),
            Err(Error::OAuthAccountMismatch)
        ));
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 1);
        assert_eq!(*services.revoked_tokens.lock().await, vec!["token"]);
    }

    #[tokio::test]
    async fn verification_timeout_revokes_token_and_returns_generic_error() {
        tokio::time::pause();
        let lifecycle = Arc::new(AuthLifecycle::default());
        let mut services = MockServices::new();
        services.verify_delay = Some(Duration::from_secs(2));
        let task = start_attempt(lifecycle.clone(), services.clone(), |_| Ok(()));
        tokio::task::yield_now().await;
        assert_eq!(
            send_valid(lifecycle.clone()).await,
            CallbackResult::AcceptedCode
        );
        assert!(
            matches!(task.await.expect("task join"), Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE)
        );
        assert!(services.exchange_started.load(Ordering::Relaxed));
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 1);
        assert_eq!(*services.revoked_tokens.lock().await, vec!["token"]);
        assert!(lifecycle.attempts.is_idle().await);
    }

    #[tokio::test]
    async fn verification_failure_revokes_token_and_returns_generic_error() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let mut services = MockServices::new();
        services.verify_error = Some("identity endpoint unavailable".into());
        services.revoke_outcome = LichessRevocationOutcome::Unreachable;
        let task = start_attempt(lifecycle.clone(), services.clone(), |_| Ok(()));
        tokio::task::yield_now().await;
        assert_eq!(send_valid(lifecycle).await, CallbackResult::AcceptedCode);
        assert!(
            matches!(task.await.expect("task join"), Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE)
        );
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 1);
        assert_eq!(*services.revoked_tokens.lock().await, vec!["token"]);
    }

    #[tokio::test]
    async fn event_failure_cleans_up_without_broadcast() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let services = MockServices::new();
        let task = start_attempt(lifecycle.clone(), services.clone(), |_| {
            Err("event sink failed".into())
        });
        tokio::task::yield_now().await;
        assert_eq!(
            send_valid(lifecycle.clone()).await,
            CallbackResult::AcceptedCode
        );
        assert!(
            matches!(task.await.expect("task join"), Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE)
        );
        assert!(lifecycle.attempts.is_idle().await);
        assert!(services.listener_stopped.load(Ordering::Relaxed));
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 1);
        assert_eq!(*services.revoked_tokens.lock().await, vec!["token"]);
    }

    #[tokio::test]
    async fn success_delivers_token_once_and_cleans_up() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let deliveries = Arc::new(AtomicUsize::new(0));
        let delivered = deliveries.clone();
        let services = MockServices::new();
        let task = start_attempt(lifecycle.clone(), services.clone(), move |token| {
            assert_eq!(token, "token");
            delivered.fetch_add(1, Ordering::Relaxed);
            Ok(())
        });
        tokio::task::yield_now().await;
        assert_eq!(
            send_valid(lifecycle.clone()).await,
            CallbackResult::AcceptedCode
        );
        assert!(task.await.expect("task join").is_ok());
        assert_eq!(deliveries.load(Ordering::Relaxed), 1);
        assert_eq!(services.revoke_calls.load(Ordering::Relaxed), 0);
        assert!(services.revoked_tokens.lock().await.is_empty());
        assert!(lifecycle.attempts.is_idle().await);
        assert!(services.listener_stopped.load(Ordering::Relaxed));
    }

    #[tokio::test]
    async fn server_failure_cleans_state() {
        let lifecycle = Arc::new(AuthLifecycle::default());
        let mut services = MockServices::new();
        services.server_error = true;
        let result = authenticate_internal(
            "user".into(),
            lifecycle.clone(),
            |_| Ok(()),
            |_| Ok(()),
            config(),
            CancellationToken::new(),
            services,
        )
        .await;
        assert!(matches!(result, Err(Error::OAuthFailure(message)) if message == OAUTH_FAILURE));
        assert!(lifecycle.attempts.is_idle().await);
    }
}
