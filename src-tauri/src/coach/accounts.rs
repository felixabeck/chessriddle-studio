//! The tokens of the signed-in connections.
//!
//! One worker task owns them: every use of a refresh token goes through its bounded queue, so two
//! turns that find the same access token refused cause one refresh, and no lock is held while the
//! provider or the keyring is being talked to. A caller gets an access token and does its request
//! itself; the worker is never busy with a model's answer.
//!
//! A keyring that does not take a rotated refresh token does not keep the player from asking: the
//! access token is used, and the worker goes on storing the rotation ([`SAVE_RETRY_DELAYS`]).

use std::{collections::HashMap, sync::Arc, time::Duration};

use async_trait::async_trait;
use tokio::{
    sync::{mpsc, oneshot},
    time::Instant,
};

use super::{
    chatgpt::ChatGpt,
    connections::{Connections, Secret},
    error::CoachError,
    grok::Grok,
};
use crate::{
    credentials::CoachConnectionHandle,
    infra::token_session::{
        Bearer, BearerError, IssuedTokens, RefreshError, TokenAuthority, TokenSession,
    },
};

/// Requests that may wait for the worker; a further one is refused as `busy`.
const QUEUE_CAPACITY: usize = 16;

/// When the worker tries again to store a rotation the keyring did not take. After the last one
/// the next use of the connection tries it, so a keyring that stays away is not asked forever.
const SAVE_RETRY_DELAYS: [Duration; 3] = if cfg!(test) {
    [Duration::from_millis(50); 3]
} else {
    [
        Duration::from_secs(2),
        Duration::from_secs(10),
        Duration::from_secs(60),
    ]
};

enum Action {
    /// A usable access token of the connection.
    Bearer(CoachConnectionHandle),
    /// The token of this generation was refused as unauthorized: a newer one.
    Rejected(CoachConnectionHandle, u64),
    /// A sign-in just stored this connection; these are the tokens that came with it.
    SignedIn(CoachConnectionHandle, SignInProvider, IssuedTokens),
    /// The connection was removed or changed behind the worker's back: forget what is held.
    Forget(CoachConnectionHandle),
}

/// What the worker answers with.
enum Reply {
    Bearer(Bearer),
    Done,
    /// What a forgotten connection still held, if anything.
    Forgotten(Option<HeldSignIn>),
}

struct Request {
    action: Action,
    reply: oneshot::Sender<Result<Reply, CoachError>>,
}

/// The sign-in a removed connection still held in memory: its provider and its newest refresh
/// token, which a rotation may not have brought to the keyring yet. No `Debug`: it is a token.
pub(crate) struct HeldSignIn {
    pub provider: SignInProvider,
    pub refresh: String,
}

/// Where a signed-in connection's refresh token is exchanged, with what that provider needs
/// named beside the token.
pub(crate) enum SignInProvider {
    /// The client id the provider issued to this installation.
    ChatGpt { client_id: String },
    /// The token endpoint the provider named at the sign-in.
    Grok { token_endpoint: String },
}

/// A signed-in connection as the worker holds it.
struct Signed {
    handle: CoachConnectionHandle,
    provider: SignInProvider,
    tokens: TokenSession,
}

/// The provider and the keyring entry behind one signed-in connection.
struct Keeper<'a> {
    chatgpt: &'a ChatGpt,
    grok: &'a Grok,
    connections: &'a Connections,
    handle: &'a CoachConnectionHandle,
    provider: &'a SignInProvider,
}

#[async_trait]
impl TokenAuthority for Keeper<'_> {
    type Error = CoachError;

    async fn refresh(&mut self, refresh: &str) -> Result<IssuedTokens, RefreshError<CoachError>> {
        match self.provider {
            SignInProvider::ChatGpt { client_id } => self.chatgpt.refresh(client_id, refresh).await,
            SignInProvider::Grok { token_endpoint } => {
                self.grok.refresh(token_endpoint, refresh).await
            }
        }
    }

    async fn persist(&mut self, refresh: &str) -> Result<(), CoachError> {
        self.connections
            .set_refresh_token(self.handle.clone(), Some(refresh.to_owned()))
            .await
    }

    /// The keyring being out of reach says nothing about the sign-in. The cause is logged where
    /// the write failed.
    fn may_use_unsaved(&self, error: &CoachError) -> bool {
        *error == CoachError::Storage
    }

    /// The connection stays where it is, without its refresh token: it is listed as "sign in
    /// again" and a new sign-in takes its place.
    async fn forget(&mut self) -> Result<(), CoachError> {
        self.connections
            .set_refresh_token(self.handle.clone(), None)
            .await
    }
}

struct Worker {
    connections: Connections,
    chatgpt: Arc<ChatGpt>,
    grok: Arc<Grok>,
    /// By handle. An entry exists from the first use after a start, or from a sign-in.
    sessions: HashMap<String, Signed>,
    /// The next attempt to store the rotations the keyring did not take.
    next_save: Option<SaveRetry>,
}

struct SaveRetry {
    at: Instant,
    /// How many of [`SAVE_RETRY_DELAYS`] came before this one.
    attempt: usize,
}

impl SaveRetry {
    fn after(attempt: usize) -> Option<Self> {
        SAVE_RETRY_DELAYS.get(attempt).map(|delay| Self {
            at: Instant::now() + *delay,
            attempt,
        })
    }
}

impl Worker {
    /// Takes every request to its end, and stores what the keyring did not take in between.
    async fn run(mut self, mut receiver: mpsc::Receiver<Request>) {
        loop {
            let request = match self.next_save.as_ref().map(|retry| retry.at) {
                None => receiver.recv().await,
                Some(at) => tokio::select! {
                    biased;
                    request = receiver.recv() => request,
                    () = tokio::time::sleep_until(at) => {
                        self.retry_save().await;
                        continue;
                    }
                },
            };
            let Some(Request { action, reply }) = request else {
                break;
            };
            let result = self.execute(action).await;
            let _ = reply.send(result);
            if !self.has_unsaved() {
                self.next_save = None;
            } else if self.next_save.is_none() {
                self.next_save = SaveRetry::after(0);
            }
        }
        self.save_unsaved().await;
    }

    fn has_unsaved(&self) -> bool {
        self.sessions
            .values()
            .any(|signed| signed.tokens.is_unsaved())
    }

    async fn retry_save(&mut self) {
        let Some(SaveRetry { attempt, .. }) = self.next_save.take() else {
            return;
        };
        self.save_unsaved().await;
        if self.has_unsaved() {
            self.next_save = SaveRetry::after(attempt + 1);
        }
    }

    /// Stores every rotation the keyring did not take. One that fails again stays unsaved, also
    /// when its connection was just removed: the removal asks for the held token to withdraw it.
    async fn save_unsaved(&mut self) {
        for signed in self.sessions.values_mut() {
            if !signed.tokens.is_unsaved() {
                continue;
            }
            let mut keeper = Keeper {
                chatgpt: &self.chatgpt,
                grok: &self.grok,
                connections: &self.connections,
                handle: &signed.handle,
                provider: &signed.provider,
            };
            match signed.tokens.persist(&mut keeper).await {
                Ok(()) => log::info!("coach: a sign-in's refresh token was stored"),
                Err(error) => {
                    log::warn!("coach: a sign-in's refresh token is still not stored: {error:?}");
                }
            }
        }
    }

    async fn bearer(&mut self, handle: CoachConnectionHandle) -> Result<Bearer, CoachError> {
        if !self.sessions.contains_key(&handle.0) {
            let (provider, refresh) = match self.connections.secret(handle.clone()).await? {
                Secret::ChatGpt(secret) => (
                    SignInProvider::ChatGpt {
                        client_id: secret.client_id,
                    },
                    secret.refresh_token,
                ),
                Secret::Grok(secret) => (
                    SignInProvider::Grok {
                        token_endpoint: secret.token_endpoint,
                    },
                    secret.refresh_token,
                ),
                Secret::Api { .. } => return Err(CoachError::InvalidInput),
            };
            let refresh = refresh.ok_or(CoachError::SignInAgain)?;
            self.sessions.insert(
                handle.0.clone(),
                Signed {
                    handle: handle.clone(),
                    provider,
                    tokens: TokenSession::restored(refresh),
                },
            );
        }
        let Some(signed) = self.sessions.get_mut(&handle.0) else {
            return Err(CoachError::SignInAgain);
        };
        let mut keeper = Keeper {
            chatgpt: &self.chatgpt,
            grok: &self.grok,
            connections: &self.connections,
            handle: &handle,
            provider: &signed.provider,
        };
        match signed.tokens.bearer(&mut keeper).await {
            Ok(bearer) => Ok(bearer),
            Err(BearerError::Ended) => {
                self.sessions.remove(&handle.0);
                Err(CoachError::SignInAgain)
            }
            // A connection that was removed while its token was being refreshed is simply gone.
            Err(BearerError::Failed(CoachError::NotFound)) => {
                self.sessions.remove(&handle.0);
                Err(CoachError::NotFound)
            }
            Err(BearerError::Failed(error)) => Err(error),
        }
    }

    async fn execute(&mut self, action: Action) -> Result<Reply, CoachError> {
        match action {
            Action::Bearer(handle) => self.bearer(handle).await.map(Reply::Bearer),
            Action::Rejected(handle, generation) => {
                if let Some(signed) = self.sessions.get_mut(&handle.0) {
                    signed.tokens.rejected(generation);
                }
                self.bearer(handle).await.map(Reply::Bearer)
            }
            Action::SignedIn(handle, provider, tokens) => {
                self.sessions.insert(
                    handle.0.clone(),
                    Signed {
                        handle,
                        provider,
                        tokens: TokenSession::signed_in(tokens),
                    },
                );
                // The sign-in stored its secret from outside the worker, so a token of the
                // session before it may have been written over it. The worker writes last.
                self.save_unsaved().await;
                Ok(Reply::Done)
            }
            Action::Forget(handle) => Ok(Reply::Forgotten(self.sessions.remove(&handle.0).map(
                |signed| HeldSignIn {
                    provider: signed.provider,
                    refresh: signed.tokens.into_revocable().refresh,
                },
            ))),
        }
    }
}

/// The door to the worker. Cloning it is cheap; the worker ends when the last door is dropped.
#[derive(Clone)]
pub(crate) struct Accounts {
    sender: mpsc::Sender<Request>,
}

impl Accounts {
    pub(crate) fn start(connections: Connections, chatgpt: Arc<ChatGpt>, grok: Arc<Grok>) -> Self {
        let (sender, receiver) = mpsc::channel::<Request>(QUEUE_CAPACITY);
        // The worker takes every accepted request to its end even if the caller is gone. Dropping
        // the last sender drains the queue, then drops every token.
        tauri::async_runtime::spawn(async move {
            let worker = Worker {
                connections,
                chatgpt,
                grok,
                sessions: HashMap::new(),
                next_save: None,
            };
            worker.run(receiver).await;
        });
        Self { sender }
    }

    /// A request for an access token. A worker that answers with anything else has no token.
    async fn request(&self, action: Action) -> Result<Bearer, CoachError> {
        let (reply, receiver) = oneshot::channel();
        self.sender
            .try_send(Request { action, reply })
            .map_err(|_| CoachError::Busy)?;
        match receiver.await.map_err(|_| CoachError::Unavailable)?? {
            Reply::Bearer(bearer) => Ok(bearer),
            Reply::Done | Reply::Forgotten(_) => Err(CoachError::SignInAgain),
        }
    }

    /// A message the worker must not miss: it waits for a place in the queue instead of being
    /// refused. A session the worker went on holding after a new sign-in or a removal would
    /// spend a refresh token that is no longer the connection's.
    async fn tell(&self, action: Action) -> Result<Reply, CoachError> {
        let (reply, receiver) = oneshot::channel();
        self.sender
            .send(Request { action, reply })
            .await
            .map_err(|_| CoachError::Unavailable)?;
        receiver.await.map_err(|_| CoachError::Unavailable)?
    }

    pub(crate) async fn bearer(&self, handle: CoachConnectionHandle) -> Result<Bearer, CoachError> {
        self.request(Action::Bearer(handle)).await
    }

    /// A request with the token of `generation` was refused as unauthorized before any of its
    /// answer was read. The caller repeats the request once with what this returns.
    pub(crate) async fn rejected(
        &self,
        handle: CoachConnectionHandle,
        generation: u64,
    ) -> Result<Bearer, CoachError> {
        self.request(Action::Rejected(handle, generation)).await
    }

    pub(crate) async fn signed_in(
        &self,
        handle: CoachConnectionHandle,
        provider: SignInProvider,
        tokens: IssuedTokens,
    ) -> Result<(), CoachError> {
        self.tell(Action::SignedIn(handle, provider, tokens))
            .await
            .map(|_| ())
    }

    /// Drops what is held for a connection and hands it back: the caller withdraws the sign-in
    /// with it. `None` for a connection the worker held nothing for.
    pub(crate) async fn forget(
        &self,
        handle: CoachConnectionHandle,
    ) -> Result<Option<HeldSignIn>, CoachError> {
        match self.tell(Action::Forget(handle)).await? {
            Reply::Forgotten(held) => Ok(held),
            Reply::Bearer(_) | Reply::Done => Ok(None),
        }
    }
}

/// Where a model backend gets the access token of its connection.
#[async_trait]
pub(crate) trait BearerSource: Send + Sync {
    async fn bearer(&self) -> Result<Bearer, CoachError>;
    async fn rejected(&self, generation: u64) -> Result<Bearer, CoachError>;
}

/// The token of one signed-in connection, through the worker.
pub(crate) struct ConnectionBearer {
    pub accounts: Accounts,
    pub handle: CoachConnectionHandle,
}

#[async_trait]
impl BearerSource for ConnectionBearer {
    async fn bearer(&self) -> Result<Bearer, CoachError> {
        self.accounts.bearer(self.handle.clone()).await
    }

    async fn rejected(&self, generation: u64) -> Result<Bearer, CoachError> {
        self.accounts
            .rejected(self.handle.clone(), generation)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        coach::{
            chatgpt::tests::{tokens, Provider},
            connections::{ApiConnectionInput, ChatGptSecret, ConnectionStatus, GrokSecret},
            grok::tests::grok,
            test_server::FaultyStore,
        },
        credentials::{CoachCredentials, CredentialStore},
    };
    use axum::http::StatusCode;
    use std::sync::atomic::Ordering;

    struct Fixture {
        provider: Provider,
        accounts: Accounts,
        connections: Connections,
        store: Arc<FaultyStore>,
        handle: CoachConnectionHandle,
        _directory: tempfile::TempDir,
    }

    async fn fixture() -> Fixture {
        let provider = Provider::start();
        let store = Arc::new(FaultyStore::default());
        let (credentials, directory) = CoachCredentials::for_test(store.clone());
        let connections = Connections::new(Arc::new(credentials));
        let saved = connections
            .save_chatgpt(ChatGptSecret {
                client_id: "oaiapp_issued".into(),
                refresh_token: Some("refresh-0".into()),
                subject: "user-123".into(),
                email: None,
            })
            .await
            .unwrap();
        let accounts = Accounts::start(
            connections.clone(),
            Arc::new(provider.chatgpt(Duration::from_secs(1))),
            Arc::new(grok(&provider.server)),
        );
        Fixture {
            provider,
            accounts,
            connections,
            store,
            handle: saved.connection.handle,
            _directory: directory,
        }
    }

    fn rotation(provider: &Provider, n: u32) {
        provider.answer(StatusCode::OK, tokens(n, None, ""));
    }

    fn stored_refresh(fixture: &Fixture) -> Option<String> {
        let stored = fixture
            .store
            .get(&format!("coach-connection:{}", fixture.handle.0))
            .unwrap()
            .unwrap();
        serde_json::from_str::<serde_json::Value>(&stored).unwrap()["refreshToken"]
            .as_str()
            .map(str::to_owned)
    }

    async fn wait_until_stored(fixture: &Fixture, refresh: &str) {
        tokio::time::timeout(Duration::from_secs(10), async {
            while stored_refresh(fixture).as_deref() != Some(refresh) {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the worker stores the rotated token");
    }

    fn refreshes(fixture: &Fixture) -> usize {
        fixture.provider.forms.lock().unwrap().len()
    }

    #[tokio::test]
    async fn the_first_use_refreshes_stores_the_rotation_and_later_uses_share_the_token() {
        let fixture = fixture().await;
        rotation(&fixture.provider, 1);
        let (first, second, third) = tokio::join!(
            fixture.accounts.bearer(fixture.handle.clone()),
            fixture.accounts.bearer(fixture.handle.clone()),
            fixture.accounts.bearer(fixture.handle.clone()),
        );
        for bearer in [first, second, third] {
            let bearer = bearer.unwrap();
            assert_eq!((bearer.token.as_str(), bearer.generation), ("access-1", 1));
        }
        // Three callers at once, one exchange, with the stored token and the issued client.
        assert_eq!(refreshes(&fixture), 1);
        let form = fixture.provider.forms.lock().unwrap()[0].clone();
        assert_eq!(form["refresh_token"], "refresh-0");
        assert_eq!(form["client_id"], "oaiapp_issued");
        assert_eq!(stored_refresh(&fixture).as_deref(), Some("refresh-1"));
    }

    #[tokio::test]
    async fn a_refresh_whose_caller_is_gone_is_still_stored() {
        let fixture = fixture().await;
        rotation(&fixture.provider, 1);
        {
            // Asked once, which hands the request to the worker, then dropped as a stop does.
            let mut asked = Box::pin(fixture.accounts.bearer(fixture.handle.clone()));
            assert!(futures_util::poll!(asked.as_mut()).is_pending());
        }
        // Nothing asks again: only the dropped request can have stored the rotation.
        wait_until_stored(&fixture, "refresh-1").await;
        assert_eq!(refreshes(&fixture), 1);
    }

    #[tokio::test]
    async fn any_number_of_refusals_of_one_token_cause_one_refresh() {
        let fixture = fixture().await;
        rotation(&fixture.provider, 1);
        let first = fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .unwrap();
        rotation(&fixture.provider, 2);
        let (one, two) = tokio::join!(
            fixture
                .accounts
                .rejected(fixture.handle.clone(), first.generation),
            fixture
                .accounts
                .rejected(fixture.handle.clone(), first.generation),
        );
        let (one, two) = (one.unwrap(), two.unwrap());
        assert_eq!(one.token, "access-2");
        assert_eq!(
            (two.token.as_str(), two.generation),
            ("access-2", one.generation)
        );
        assert_eq!(refreshes(&fixture), 2);
        assert_eq!(stored_refresh(&fixture).as_deref(), Some("refresh-2"));
    }

    #[tokio::test]
    async fn a_rotation_the_keyring_did_not_take_is_used_and_stored_without_another_use() {
        let fixture = fixture().await;
        rotation(&fixture.provider, 1);
        fixture.store.refuse_writes.store(true, Ordering::SeqCst);
        let bearer = fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .unwrap();
        assert_eq!(bearer.token, "access-1");
        assert_eq!(stored_refresh(&fixture).as_deref(), Some("refresh-0"));

        // The keyring answers again; nobody asks for a token meanwhile.
        fixture.store.refuse_writes.store(false, Ordering::SeqCst);
        wait_until_stored(&fixture, "refresh-1").await;
        assert_eq!(refreshes(&fixture), 1);
    }

    #[tokio::test]
    async fn a_keyring_that_stays_away_is_asked_again_by_the_next_use_only() {
        let fixture = fixture().await;
        rotation(&fixture.provider, 1);
        fixture.store.refuse_writes.store(true, Ordering::SeqCst);
        fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .unwrap();
        // The use itself and every later attempt of the worker were refused.
        tokio::time::timeout(Duration::from_secs(10), async {
            while fixture.store.refused_writes.load(Ordering::SeqCst) <= SAVE_RETRY_DELAYS.len() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the worker tries as often as it says");
        fixture.store.refuse_writes.store(false, Ordering::SeqCst);
        tokio::time::sleep(SAVE_RETRY_DELAYS.iter().sum::<Duration>()).await;
        assert_eq!(stored_refresh(&fixture).as_deref(), Some("refresh-0"));

        // No second exchange with the token that is spent.
        let bearer = fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .unwrap();
        assert_eq!(bearer.token, "access-1");
        assert_eq!(refreshes(&fixture), 1);
        assert_eq!(stored_refresh(&fixture).as_deref(), Some("refresh-1"));
    }

    #[tokio::test]
    async fn a_session_the_provider_ended_asks_for_a_new_sign_in_and_keeps_the_connection() {
        let fixture = fixture().await;
        fixture.provider.answer(
            StatusCode::BAD_REQUEST,
            serde_json::json!({ "error": "refresh_token_reused" }),
        );
        assert_eq!(
            fixture.accounts.bearer(fixture.handle.clone()).await.err(),
            Some(CoachError::SignInAgain)
        );
        // The connection keeps its place and its client id, without a refresh token.
        let listed = fixture.connections.list().await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].status, ConnectionStatus::SignInAgain);
        assert_eq!(stored_refresh(&fixture), None);
        let (_, secret) = fixture.connections.chatgpt().await.unwrap().unwrap();
        assert_eq!(secret.client_id, "oaiapp_issued");
        // Asking again does not reach the provider any more.
        assert_eq!(
            fixture.accounts.bearer(fixture.handle.clone()).await.err(),
            Some(CoachError::SignInAgain)
        );
        assert_eq!(refreshes(&fixture), 1);
    }

    #[tokio::test]
    async fn another_refresh_failure_is_reported_and_leaves_the_sign_in_alone() {
        let fixture = fixture().await;
        fixture
            .provider
            .answer(StatusCode::TOO_MANY_REQUESTS, serde_json::Value::Null);
        assert_eq!(
            fixture.accounts.bearer(fixture.handle.clone()).await.err(),
            Some(CoachError::RateLimited)
        );
        assert_eq!(stored_refresh(&fixture).as_deref(), Some("refresh-0"));
        rotation(&fixture.provider, 1);
        assert!(fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .is_ok());
    }

    #[tokio::test]
    async fn a_sign_in_hands_over_its_tokens_and_needs_no_refresh() {
        let fixture = fixture().await;
        fixture
            .accounts
            .signed_in(
                fixture.handle.clone(),
                SignInProvider::ChatGpt {
                    client_id: "oaiapp_issued".into(),
                },
                IssuedTokens {
                    access: "signed-in-access".into(),
                    refresh: "refresh-0".into(),
                    expires_in: Duration::from_secs(3600),
                },
            )
            .await
            .unwrap();
        let bearer = fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .unwrap();
        assert_eq!(bearer.token, "signed-in-access");
        // Neither the provider nor the keyring was touched: the sign-in stored its own result.
        assert_eq!(refreshes(&fixture), 0);
        assert_eq!(stored_refresh(&fixture).as_deref(), Some("refresh-0"));
    }

    #[tokio::test]
    async fn a_grok_sign_in_is_refreshed_at_its_own_token_endpoint() {
        let fixture = fixture().await;
        let saved = fixture
            .connections
            .save_grok(GrokSecret {
                token_endpoint: fixture.provider.server.url("/token"),
                refresh_token: Some("grok-refresh-0".into()),
                email: None,
            })
            .await
            .unwrap();
        let handle = saved.connection.handle;
        // The provider rotates; an answer without a new refresh token keeps the one in use.
        fixture.provider.answer(
            StatusCode::OK,
            serde_json::json!({ "access_token": "grok-access-1", "expires_in": 3600 }),
        );
        let bearer = fixture.accounts.bearer(handle.clone()).await.unwrap();
        assert_eq!(bearer.token, "grok-access-1");
        let form = fixture.provider.forms.lock().unwrap()[0].clone();
        assert_eq!(form["grant_type"], "refresh_token");
        assert_eq!(form["refresh_token"], "grok-refresh-0");
        assert_eq!(form["client_id"], crate::coach::grok::CLIENT_ID);
        assert!(!form.contains_key("resource"));
        let (_, secret) = fixture.connections.grok().await.unwrap().unwrap();
        assert_eq!(secret.refresh_token.as_deref(), Some("grok-refresh-0"));

        // A plan that may not be used from other apps is not a reason to sign in again.
        fixture
            .provider
            .answer(StatusCode::FORBIDDEN, serde_json::Value::Null);
        assert_eq!(
            fixture
                .accounts
                .rejected(handle.clone(), bearer.generation)
                .await
                .err(),
            Some(CoachError::SubscriptionNotEligible)
        );
        let (_, secret) = fixture.connections.grok().await.unwrap().unwrap();
        assert!(secret.refresh_token.is_some());

        // A refused refresh token ends the session; the connection keeps its place.
        fixture
            .provider
            .answer(StatusCode::BAD_REQUEST, serde_json::Value::Null);
        assert_eq!(
            fixture.accounts.bearer(handle.clone()).await.err(),
            Some(CoachError::SignInAgain)
        );
        let (kept, secret) = fixture.connections.grok().await.unwrap().unwrap();
        assert_eq!(kept, handle);
        assert_eq!(secret.refresh_token, None);
    }

    #[tokio::test]
    async fn forgetting_hands_back_the_newest_token_also_one_the_keyring_never_got() {
        let fixture = fixture().await;
        // Nothing held yet: nothing to hand back.
        assert!(fixture
            .accounts
            .forget(fixture.handle.clone())
            .await
            .unwrap()
            .is_none());

        // A rotation whose write to the keyring fails stays in memory only.
        rotation(&fixture.provider, 1);
        fixture.store.refuse_writes.store(true, Ordering::SeqCst);
        fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .unwrap();
        assert_eq!(stored_refresh(&fixture).as_deref(), Some("refresh-0"));
        let held = fixture
            .accounts
            .forget(fixture.handle.clone())
            .await
            .unwrap()
            .expect("the session was held");
        // The token to withdraw is the one the provider issued last, not the spent stored one.
        assert_eq!(held.refresh, "refresh-1");
        assert!(matches!(
            held.provider,
            SignInProvider::ChatGpt { ref client_id } if client_id == "oaiapp_issued"
        ));
        // Handed back once; the worker holds nothing any more.
        assert!(fixture
            .accounts
            .forget(fixture.handle.clone())
            .await
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn a_rotation_the_keyring_did_not_take_is_stored_when_the_worker_ends() {
        let mut fixture = fixture().await;
        rotation(&fixture.provider, 1);
        fixture.store.refuse_writes.store(true, Ordering::SeqCst);
        fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .unwrap();
        // Every timed attempt is refused, so only the end of the worker can store it.
        tokio::time::timeout(Duration::from_secs(10), async {
            while fixture.store.refused_writes.load(Ordering::SeqCst) <= SAVE_RETRY_DELAYS.len() {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("the worker tries as often as it says");
        fixture.store.refuse_writes.store(false, Ordering::SeqCst);
        fixture.accounts = Accounts::start(
            fixture.connections.clone(),
            Arc::new(fixture.provider.chatgpt(Duration::from_secs(1))),
            Arc::new(grok(&fixture.provider.server)),
        );
        wait_until_stored(&fixture, "refresh-1").await;
    }

    #[tokio::test]
    async fn a_new_sign_in_is_stored_over_a_late_save_of_the_one_before() {
        let fixture = fixture().await;
        // What a late save of the old session leaves behind after the new sign-in stored itself.
        fixture
            .connections
            .set_refresh_token(fixture.handle.clone(), Some("refresh-old".into()))
            .await
            .unwrap();
        fixture
            .accounts
            .signed_in(
                fixture.handle.clone(),
                SignInProvider::ChatGpt {
                    client_id: "oaiapp_issued".into(),
                },
                IssuedTokens {
                    access: "access-new".into(),
                    refresh: "refresh-new".into(),
                    expires_in: Duration::from_secs(3600),
                },
            )
            .await
            .unwrap();
        assert_eq!(stored_refresh(&fixture).as_deref(), Some("refresh-new"));
    }

    #[tokio::test]
    async fn a_later_save_leaves_the_token_of_a_removed_connection_for_its_withdrawal() {
        let fixture = fixture().await;
        rotation(&fixture.provider, 1);
        fixture.store.refuse_writes.store(true, Ordering::SeqCst);
        fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .unwrap();
        fixture
            .connections
            .remove(fixture.handle.clone())
            .await
            .unwrap();
        // The worker's attempts to store the rotation find the connection gone.
        tokio::time::sleep(SAVE_RETRY_DELAYS.iter().sum::<Duration>() * 2).await;
        let held = fixture
            .accounts
            .forget(fixture.handle.clone())
            .await
            .unwrap()
            .expect("the session was held");
        assert_eq!(held.refresh, "refresh-1");
    }

    #[tokio::test]
    async fn a_removed_or_foreign_connection_has_no_token() {
        let fixture = fixture().await;
        rotation(&fixture.provider, 1);
        fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .unwrap();

        // An API connection is not a sign-in.
        let api = fixture
            .connections
            .save_api(ApiConnectionInput {
                handle: None,
                label: "Local".into(),
                address: "http://localhost:11434/v1".into(),
                key: None,
            })
            .await
            .unwrap();
        assert_eq!(
            fixture.accounts.bearer(api.connection.handle).await.err(),
            Some(CoachError::InvalidInput)
        );

        // Removed: what the worker held is dropped, and nothing is found for it afterwards.
        fixture
            .connections
            .remove(fixture.handle.clone())
            .await
            .unwrap();
        fixture
            .accounts
            .forget(fixture.handle.clone())
            .await
            .unwrap();
        assert_eq!(
            fixture.accounts.bearer(fixture.handle.clone()).await.err(),
            Some(CoachError::NotFound)
        );
        assert_eq!(refreshes(&fixture), 1);
    }

    #[tokio::test]
    async fn a_connection_removed_while_it_is_refreshed_is_gone_without_a_trace() {
        let fixture = fixture().await;
        rotation(&fixture.provider, 1);
        let bearer = fixture
            .accounts
            .bearer(fixture.handle.clone())
            .await
            .unwrap();
        fixture
            .connections
            .remove(fixture.handle.clone())
            .await
            .unwrap();
        // The worker still holds the session; its next rotation finds no place to store.
        rotation(&fixture.provider, 2);
        assert_eq!(
            fixture
                .accounts
                .rejected(fixture.handle.clone(), bearer.generation)
                .await
                .err(),
            Some(CoachError::NotFound)
        );
        assert!(fixture.connections.list().await.unwrap().is_empty());
    }
}
