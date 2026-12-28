//! Native-only provider-separated credential storage.
//!
//! Tokens are held exclusively by the operating-system credential manager.  The on-disk registry
//! contains only public metadata and a durable journal used to complete interrupted add/delete
//! operations without ever serialising a bearer token.

#[cfg(test)]
use std::fs;

use crate::{
    error::Error,
    infra::blocking::{BlockingGateway, BLOCKING_GATEWAY},
    infra::{
        fs::AtomicFileOutcome,
        path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, AuthorizedDir,
            DefaultRootLocation,
        },
    },
};
use keyring::Entry;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::OsStr,
    io::{Read, Write},
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;

/// How many Coach connections the user may add.
pub const MAX_CONNECTIONS: usize = 16;
/// How many the credential registry holds: one more, because a connection that moves to another
/// provider is stored as a new one before the old one is removed.
pub const MAX_STORED_CONNECTIONS: usize = MAX_CONNECTIONS + 1;

/// Appended to the bundle identifier to form the OS credential-manager service name.  The release
/// and development identifiers deliberately produce disjoint namespaces so neither build can
/// access tokens stored by the other.
const KEYRING_SERVICE_SUFFIX: &str = ".lichess";
const REGISTRY_FILE: &str = "lichess-accounts.json";
const REGISTRY_VERSION: u8 = 2;

/// Windows Credential Manager limits a credential blob to 2560 bytes of UTF-16. A secret that
/// must be storable on every platform stays within this many UTF-16 units.
pub const MAX_KEYRING_SECRET_UTF16_UNITS: usize = 1280;
/// The most a note beside a registry may hold; anything longer is not one of ours.
const MAX_NOTE_BYTES: u64 = 256;

#[derive(Clone, Copy, PartialEq, Eq)]
enum CredentialProvider {
    Lichess,
    ChessRiddle,
    Coach,
}

impl CredentialProvider {
    fn registry_file(self) -> &'static str {
        match self {
            Self::Lichess => REGISTRY_FILE,
            Self::ChessRiddle => "chessriddle-account.json",
            Self::Coach => "coach-connections.json",
        }
    }

    fn key(self, handle: &LichessAccountHandle) -> String {
        match self {
            Self::Lichess => format!("lichess-account:{}", handle.0),
            Self::ChessRiddle => format!("chessriddle-account:{}", handle.0),
            Self::Coach => format!("coach-connection:{}", handle.0),
        }
    }

    /// How many accounts the registry may hold, pending records included.
    fn max_accounts(self) -> Option<usize> {
        match self {
            Self::Lichess => None,
            Self::ChessRiddle => Some(1),
            Self::Coach => Some(MAX_STORED_CONNECTIONS),
        }
    }

    /// Storing under a known name re-authenticates that account and keeps its handle. A Coach
    /// connection's name is only a display label, so every store there is a new account.
    fn reauthenticates_by_name(self) -> bool {
        match self {
            Self::Lichess | Self::ChessRiddle => true,
            Self::Coach => false,
        }
    }

    /// A durable deletion intent removes local authority even while the keyring is unreachable.
    fn removal_survives_keyring_failure(self) -> bool {
        match self {
            Self::ChessRiddle | Self::Coach => true,
            Self::Lichess => false,
        }
    }

    /// Whether the journal collects the tokens it gives up for `take_given_up_tokens`. The other
    /// providers' owners know what they replace or remove and withdraw it themselves.
    fn collects_given_up_tokens(self) -> bool {
        match self {
            Self::Lichess => true,
            Self::ChessRiddle | Self::Coach => false,
        }
    }
}

/// This handle has no conversion into a Lichess handle at the provider boundary.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(transparent)]
pub struct ChessRiddleAccountHandle(pub String);

/// Names one Coach connection. Like the ChessRiddle handle it never converts into another
/// provider's handle.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(transparent)]
pub struct CoachConnectionHandle(pub String);

/// A provider's own opaque handle type over the shared journal's record key.
pub trait ProviderHandle: Clone + Send + 'static {
    fn from_raw(raw: String) -> Self;
    fn into_raw(self) -> String;
}

impl ProviderHandle for ChessRiddleAccountHandle {
    fn from_raw(raw: String) -> Self {
        Self(raw)
    }

    fn into_raw(self) -> String {
        self.0
    }
}

impl ProviderHandle for CoachConnectionHandle {
    fn from_raw(raw: String) -> Self {
        Self(raw)
    }

    fn into_raw(self) -> String {
        self.0
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ProviderAccount<H> {
    pub handle: H,
    pub username: String,
}

#[derive(Debug, PartialEq, Eq)]
pub struct ProviderRemoval {
    pub durability_uncertain: bool,
}

/// The async door to one provider's journaled credentials. Only this adapter may use the shared
/// journal's internal record representation: its manager and Lichess-shaped records never leave
/// the credential subsystem. Keyring and registry work runs on the manager's own gateway; `list`
/// answers from memory.
pub struct ProviderCredentials<H> {
    manager: CredentialManager,
    handle: std::marker::PhantomData<fn() -> H>,
}

pub type ChessRiddleAccountMetadata = ProviderAccount<ChessRiddleAccountHandle>;
pub type ChessRiddleCredentials = ProviderCredentials<ChessRiddleAccountHandle>;
pub type CoachCredentials = ProviderCredentials<CoachConnectionHandle>;

impl ProviderCredentials<ChessRiddleAccountHandle> {
    #[cfg(any(test, feature = "test-support"))]
    pub fn with_uncertain_store(store: Arc<dyn CredentialStore>) -> Self {
        Self::from_manager(
            CredentialManager::with_uncertain_persistence(store),
            CredentialProvider::ChessRiddle,
        )
    }

    pub fn new(identifier: &str) -> Self {
        Self::with_store(Arc::new(OsCredentialStore {
            service: format!("{identifier}.chessriddle"),
        }))
    }

    pub fn with_store(store: Arc<dyn CredentialStore>) -> Self {
        Self::from_manager(
            CredentialManager::new(store),
            CredentialProvider::ChessRiddle,
        )
    }
}

impl ProviderCredentials<CoachConnectionHandle> {
    pub fn new(identifier: &str) -> Self {
        Self::with_store(Arc::new(OsCredentialStore {
            service: format!("{identifier}.coach"),
        }))
    }

    pub(crate) fn with_store(store: Arc<dyn CredentialStore>) -> Self {
        Self::from_manager(CredentialManager::new(store), CredentialProvider::Coach)
    }

    /// Initialized credentials over `store` in a temporary app data directory.
    #[cfg(any(test, feature = "test-support"))]
    pub fn for_test(store: Arc<dyn CredentialStore>) -> (Self, tempfile::TempDir) {
        Self::for_test_recorded(store, Arc::default())
    }

    /// [`Self::for_test`] whose registry writes go through `persistence`.
    #[cfg(any(test, feature = "test-support"))]
    pub fn for_test_recorded(
        store: Arc<dyn CredentialStore>,
        persistence: Arc<recording_persistence::RecordingPersistence>,
    ) -> (Self, tempfile::TempDir) {
        let directory = tempfile::tempdir().expect("temporary app data directory");
        let credentials = Self::from_manager(
            CredentialManager::with_persistence(store, persistence),
            CredentialProvider::Coach,
        );
        credentials
            .initialize(&AppDataDir::for_test(directory.path()))
            .expect("coach credential registry");
        (credentials, directory)
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn poison_registry_for_test(&self) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = self.manager.registry.lock().unwrap();
            panic!("poison registry for test");
        }));
    }
}

impl<H: ProviderHandle> ProviderCredentials<H> {
    fn from_manager(mut manager: CredentialManager, provider: CredentialProvider) -> Self {
        manager.provider = provider;
        Self {
            manager,
            handle: std::marker::PhantomData,
        }
    }

    /// See [`CredentialManager::initialize`].
    pub fn initialize(&self, app_data_dir: &AppDataDir) -> Result<(), Error> {
        self.manager.initialize(app_data_dir)
    }

    /// See [`CredentialManager::finish_interrupted`].
    pub async fn finish_interrupted(self: &Arc<Self>) -> Result<(), Error> {
        self.blocking(CredentialManager::finish_interrupted).await
    }

    /// Finishes what the last run left behind, without keeping the start waiting for a keyring
    /// that may ask for its password.
    pub fn finish_interrupted_in_background(self: &Arc<Self>) {
        let credentials = self.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = credentials.finish_interrupted().await {
                log::warn!(
                    "an interrupted change of {} is not finished yet: {error:?}",
                    credentials.manager.provider.registry_file()
                );
            }
        });
    }

    async fn blocking<T, F>(self: &Arc<Self>, work: F) -> Result<T, Error>
    where
        T: Send + 'static,
        F: FnOnce(&CredentialManager) -> Result<T, Error> + Send + 'static,
    {
        let credentials = self.clone();
        self.manager
            .keyring_gateway
            .spawn_cancellable(CancellationToken::new(), move |_| {
                work(&credentials.manager)
            })
            .await
    }

    /// Answered from memory, also while a keyring call waits for the user.
    pub async fn list(self: &Arc<Self>) -> Result<Vec<ProviderAccount<H>>, Error> {
        Ok(self
            .manager
            .list()?
            .into_iter()
            .map(|account| ProviderAccount {
                handle: H::from_raw(account.handle.0),
                username: account.username,
            })
            .collect())
    }

    pub async fn token(self: &Arc<Self>, handle: H) -> Result<Option<String>, Error> {
        self.blocking(move |manager| manager.token(&LichessAccountHandle(handle.into_raw())))
            .await
    }

    pub async fn store(
        self: &Arc<Self>,
        username: String,
        token: String,
    ) -> Result<(ProviderAccount<H>, bool), Error> {
        self.blocking(move |manager| {
            manager.finish_interrupted()?;
            let result = manager.store_lichess_token(username, token)?;
            Ok((
                ProviderAccount {
                    handle: H::from_raw(result.account.handle.0),
                    username: result.account.username,
                },
                result.durability_uncertain,
            ))
        })
        .await
    }

    /// A stable identifier of this installation for the provider's sign-ins: the stored one, or a
    /// new random one that is stored before it is returned. It is not a credential.
    pub async fn installation_id(
        self: &Arc<Self>,
        filename: &'static str,
    ) -> Result<uuid::Uuid, Error> {
        // No keyring call, so it does not wait behind one.
        let credentials = self.clone();
        let work = move |_: &CancellationToken| {
            let manager = &credentials.manager;
            let stored = manager
                .read_note(filename)?
                .and_then(|bytes| String::from_utf8(bytes).ok())
                .and_then(|text| uuid::Uuid::parse_str(text.trim()).ok());
            if let Some(id) = stored {
                return Ok(id);
            }
            // Absent or unreadable as an id: a new one replaces it.
            let id = uuid::Uuid::new_v4();
            manager.write_note(filename, id.to_string().as_bytes())?;
            Ok(id)
        };
        BLOCKING_GATEWAY
            .spawn_cancellable(CancellationToken::new(), work)
            .await
    }

    /// Rewrites an active account's secret under its handle and keeps its name.
    pub async fn replace(self: &Arc<Self>, handle: H, token: String) -> Result<(), Error> {
        self.blocking(move |manager| {
            manager
                .update(&LichessAccountHandle(handle.into_raw()), None, &token)
                .map(|_| ())
        })
        .await
    }

    /// Rewrites an active account's secret and name under its handle. Returns whether the
    /// renamed registry was committed without a durability guarantee.
    pub async fn update(
        self: &Arc<Self>,
        handle: H,
        username: String,
        token: String,
    ) -> Result<bool, Error> {
        self.blocking(move |manager| {
            manager.update(
                &LichessAccountHandle(handle.into_raw()),
                Some(username),
                &token,
            )
        })
        .await
    }

    pub async fn remove(self: &Arc<Self>, handle: H) -> Result<Option<ProviderRemoval>, Error> {
        self.blocking(move |manager| {
            Ok(manager
                .remove(&LichessAccountHandle(handle.into_raw()))?
                .map(|result| ProviderRemoval {
                    durability_uncertain: result.durability_uncertain,
                }))
        })
        .await
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(transparent)]
pub struct LichessAccountHandle(pub String);

impl LichessAccountHandle {
    pub(crate) fn new() -> Self {
        Self(uuid::Uuid::new_v4().to_string())
    }

    #[cfg(test)]
    fn key(&self) -> String {
        format!("lichess-account:{}", self.0)
    }

    fn valid(&self) -> bool {
        self.0.parse::<uuid::Uuid>().is_ok()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LichessAccountMetadata {
    pub handle: LichessAccountHandle,
    pub username: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct LichessAccountStoreResult {
    pub account: LichessAccountMetadata,
    pub durability_uncertain: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub struct RemovedLichessCredential {
    pub token: Option<String>,
    pub durability_uncertain: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "state", content = "account", rename_all = "snake_case")]
enum AccountRecord {
    Active(LichessAccountMetadata),
    PendingAdd(LichessAccountMetadata),
    PendingDelete(LichessAccountMetadata),
}

impl AccountRecord {
    fn metadata(&self) -> &LichessAccountMetadata {
        match self {
            Self::Active(account) | Self::PendingAdd(account) | Self::PendingDelete(account) => {
                account
            }
        }
    }

    /// Whether this is an account named `username` that no deletion was recorded for.
    fn holds_name(&self, username: &str) -> bool {
        match self {
            Self::Active(account) | Self::PendingAdd(account) => {
                account.username.eq_ignore_ascii_case(username.trim())
            }
            Self::PendingDelete(_) => false,
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct RegistryFile {
    version: u8,
    accounts: BTreeMap<String, AccountRecord>,
}

impl RegistryFile {
    fn active_accounts(&self) -> Vec<LichessAccountMetadata> {
        self.accounts
            .values()
            .filter_map(|record| match record {
                AccountRecord::Active(account) => Some(account.clone()),
                AccountRecord::PendingAdd(_) | AccountRecord::PendingDelete(_) => None,
            })
            .collect()
    }
}

pub trait CredentialStore: Send + Sync + 'static {
    fn set(&self, key: &str, secret: &str) -> Result<(), Error>;
    fn get(&self, key: &str) -> Result<Option<String>, Error>;
    fn delete(&self, key: &str) -> Result<(), Error>;
}

/// The operating-system credential manager is shared by every build on the machine, so the service
/// name is derived from the bundle identifier rather than hard-coded.  A development build runs
/// under the development identifier and therefore cannot read, overwrite or delete the tokens of
/// an installed release.
pub struct OsCredentialStore {
    service: String,
}

impl OsCredentialStore {
    pub fn new(identifier: &str) -> Self {
        Self {
            service: format!("{identifier}{KEYRING_SERVICE_SUFFIX}"),
        }
    }
}

impl CredentialStore for OsCredentialStore {
    fn set(&self, key: &str, secret: &str) -> Result<(), Error> {
        write_secret(|| {
            Entry::new(&self.service, key).and_then(|entry| entry.set_password(secret))
        })?;
        REFUSED_READS.unlocked();
        Ok(())
    }

    fn get(&self, key: &str) -> Result<Option<String>, Error> {
        REFUSED_READS.read(|| Entry::new(&self.service, key).and_then(|entry| entry.get_password()))
    }

    fn delete(&self, key: &str) -> Result<(), Error> {
        delete_secret(|| Entry::new(&self.service, key).and_then(|entry| entry.delete_credential()))
    }
}

/// How long reads fail without asking after the user dismissed the keyring's password prompt.
const REFUSED_READ_PAUSE: Duration = Duration::from_secs(10);

/// All providers read the same keyring.
static REFUSED_READS: RefusedReads = RefusedReads::new();

/// Keeps one dismissed password prompt from coming back at once. Reads come in bursts (every Coach
/// connection, then the retries of the list), and each would open the prompt again. A write
/// belongs to one action and always asks.
struct RefusedReads(Mutex<Option<Instant>>);

impl RefusedReads {
    const fn new() -> Self {
        Self(Mutex::new(None))
    }

    fn read(
        &self,
        mut call: impl FnMut() -> keyring::Result<String>,
    ) -> Result<Option<String>, Error> {
        let refused_at = *credential_lock(&self.0)?;
        if refused_at.is_some_and(|at| at.elapsed() < REFUSED_READ_PAUSE) {
            return Err(Error::CredentialFailure(
                "the keyring was not unlocked a moment ago".into(),
            ));
        }
        let mut refused = false;
        let secret = read_secret(|| {
            let outcome = call();
            refused = matches!(outcome, Err(keyring::Error::NoStorageAccess(_)));
            outcome
        });
        // Counted from the answer: the prompt may have been open for long.
        *credential_lock(&self.0)? = refused.then(Instant::now);
        secret
    }

    /// The keyring just took a secret, so reads need no prompt any more.
    fn unlocked(&self) {
        if let Ok(mut refused_at) = self.0.lock() {
            *refused_at = None;
        }
    }
}

/// One keyring write, retried on a passing failure. A write replaces the item, so repeating it is
/// safe.
fn write_secret(call: impl FnMut() -> keyring::Result<()>) -> Result<(), Error> {
    with_one_retry("write", call).map_err(keyring_failure)
}

/// One keyring read, retried on a passing failure; an absent entry is `None`.
fn read_secret(call: impl FnMut() -> keyring::Result<String>) -> Result<Option<String>, Error> {
    match with_one_retry("read", call) {
        Ok(secret) => Ok(Some(secret)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(source) => Err(keyring_failure(source)),
    }
}

/// One keyring delete, retried on a passing failure; an absent entry is already deleted, so
/// repeating the delete is safe.
fn delete_secret(call: impl FnMut() -> keyring::Result<()>) -> Result<(), Error> {
    match with_one_retry("delete", call) {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(source) => Err(keyring_failure(source)),
    }
}

fn keyring_failure(source: keyring::Error) -> Error {
    Error::CredentialFailure(source.to_string())
}

/// Runs one keyring call, and runs it once more after a failure that passes: its Secret Service
/// session failed, or the keyring did not answer in time. Each call builds a new entry and with it
/// a new session, so the second attempt negotiates new keys; if it fails too, that failure is returned. Every other outcome is returned at once. Callers make
/// only calls that are safe to repeat.
fn with_one_retry<T>(
    operation: &'static str,
    mut call: impl FnMut() -> keyring::Result<T>,
) -> keyring::Result<T> {
    match call() {
        Err(error) if is_passing_keyring_failure(&error) => {
            log::warn!(
                "credentials: a keyring {operation} failed in passing ({error}); trying once more"
            );
            call()
        }
        outcome => outcome,
    }
}

/// The D-Bus error name KWallet answers when a session's client public key is not 128 bytes long.
#[cfg(target_os = "linux")]
const DBUS_INVALID_ARGS: &str = "org.freedesktop.DBus.Error.InvalidArgs";

/// The D-Bus error name KWallet answers when it no longer holds the call's session.
#[cfg(target_os = "linux")]
const DBUS_UNKNOWN_OBJECT: &str = "org.freedesktop.DBus.Error.UnknownObject";

/// The D-Bus error name of a call the keyring did not answer in time (dbus-secret-service waits
/// two seconds).
#[cfg(target_os = "linux")]
const DBUS_NO_REPLY: &str = "org.freedesktop.DBus.Error.NoReply";

/// Whether a second call with a new Secret Service session can avoid a keyring failure:
/// * `Crypto error: Unpad Error`, a session that could not decrypt the answer (logged against
///   KWallet on 2026-11-25/26, a later read of the same entry succeeded);
/// * `InvalidArgs: Client public key size is invalid` from opening the session. dbus-secret-service
///   sends its Diffie-Hellman public key without leading zero bytes, so about 1 key in 256 is 127
///   bytes long and KWallet refuses it (f-20261204-04);
/// * `UnknownObject: Can't find session …`, a session KWallet dropped between opening it and the
///   call (logged on 2026-12-17: the renewed ChessRiddle sign-in was not stored, and Library sync
///   stopped with a local error);
/// * `NoReply`, a keyring that was too busy to answer in time (logged on 2026-12-26, nine seconds
///   after the start of the app: a renewed ChatGPT sign-in was not stored).
fn is_passing_keyring_failure(error: &keyring::Error) -> bool {
    #[cfg(target_os = "linux")]
    if let keyring::Error::PlatformFailure(source) = error {
        return match source.downcast_ref::<dbus_secret_service::Error>() {
            Some(dbus_secret_service::Error::Crypto(_)) => true,
            Some(dbus_secret_service::Error::Dbus(error)) => {
                matches!(
                    error.name(),
                    Some(DBUS_INVALID_ARGS | DBUS_UNKNOWN_OBJECT | DBUS_NO_REPLY)
                )
            }
            _ => false,
        };
    }
    let _ = error;
    false
}

/// Stands in until the real store is injected with the running bundle identifier.  It refuses every
/// operation instead of guessing a namespace: a fallback would silently address the installed
/// release's secrets from a development build.
struct UnboundCredentialStore;

impl UnboundCredentialStore {
    fn refuse<T>() -> Result<T, Error> {
        Err(Error::CredentialFailure(
            "credential storage was used before it was bound to an application identifier".into(),
        ))
    }
}

impl CredentialStore for UnboundCredentialStore {
    fn set(&self, _key: &str, _secret: &str) -> Result<(), Error> {
        Self::refuse()
    }

    fn get(&self, _key: &str) -> Result<Option<String>, Error> {
        Self::refuse()
    }

    fn delete(&self, _key: &str) -> Result<(), Error> {
        Self::refuse()
    }
}

#[cfg(any(test, feature = "test-support"))]
#[derive(Default)]
pub struct MemoryCredentialStore(Mutex<BTreeMap<String, String>>);

#[cfg(any(test, feature = "test-support"))]
impl CredentialStore for MemoryCredentialStore {
    fn set(&self, key: &str, secret: &str) -> Result<(), Error> {
        self.0
            .lock()
            .expect("memory credential mutex poisoned")
            .insert(key.into(), secret.into());
        Ok(())
    }

    fn get(&self, key: &str) -> Result<Option<String>, Error> {
        Ok(self
            .0
            .lock()
            .expect("memory credential mutex poisoned")
            .get(key)
            .cloned())
    }

    fn delete(&self, key: &str) -> Result<(), Error> {
        self.0
            .lock()
            .expect("memory credential mutex poisoned")
            .remove(key);
        Ok(())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum RegistryCommit {
    Durable,
    CommittedDurabilityUncertain,
}

#[derive(Clone, Copy)]
enum CredentialWriteKind {
    Add,
    Reauthentication,
}

trait RegistryPersistence: Send + Sync + 'static {
    fn write(
        &self,
        directory: &AuthorizedDir,
        filename: &str,
        bytes: &[u8],
    ) -> Result<RegistryCommit, Error>;
}

#[derive(Default)]
struct AtomicRegistryPersistence;

impl RegistryPersistence for AtomicRegistryPersistence {
    fn write(
        &self,
        directory: &AuthorizedDir,
        filename: &str,
        bytes: &[u8],
    ) -> Result<RegistryCommit, Error> {
        match directory.atomic_replace_leaf_identified(OsStr::new(filename), |file| {
            file.write_all(bytes)
                .map_err(|source| Error::CredentialFailure(source.to_string()))
        })? {
            (AtomicFileOutcome::DurableCommit, _) => Ok(RegistryCommit::Durable),
            // The rename happened.  Keeping the new in-memory state is the only truthful action;
            // compensating can destroy the only committed copy after a parent-fsync failure.
            (AtomicFileOutcome::CommittedDurabilityUncertain(error), _) => {
                log::warn!("credential registry replacement parent sync failed: {error}");
                Ok(RegistryCommit::CommittedDurabilityUncertain)
            }
        }
    }
}

#[cfg(any(test, feature = "test-support"))]
struct UncertainRegistryPersistence;

#[cfg(any(test, feature = "test-support"))]
impl RegistryPersistence for UncertainRegistryPersistence {
    fn write(
        &self,
        directory: &AuthorizedDir,
        filename: &str,
        bytes: &[u8],
    ) -> Result<RegistryCommit, Error> {
        AtomicRegistryPersistence.write(directory, filename, bytes)?;
        Ok(RegistryCommit::CommittedDurabilityUncertain)
    }
}

#[derive(Clone)]
struct CredentialRegistryDir {
    directory: Arc<AuthorizedDir>,
    location: DefaultRootLocation,
}

/// One mutex (`registry`) covers the public journal and all credential-store calls. It prevents
/// this process from exposing an account before a durable intent exists or interleaving
/// compensations. A keyring call can wait for the user's password for as long as the prompt is
/// open, so `list` never takes that mutex: it answers from `active`.
pub struct CredentialManager {
    provider: CredentialProvider,
    store: Arc<dyn CredentialStore>,
    persistence: Arc<dyn RegistryPersistence>,
    registry: Mutex<RegistryFile>,
    /// The active accounts of `registry`, as of its last commit or the end of the last operation.
    /// Locked only to copy it.
    active: Mutex<Vec<LichessAccountMetadata>>,
    /// Admits one keyring operation at a time. The others wait without a thread, and a prompt
    /// nobody answers takes no permit of `BLOCKING_GATEWAY`.
    keyring_gateway: BlockingGateway,
    registry_dir: Mutex<Option<CredentialRegistryDir>>,
    /// Set when `initialize` could not open the registry. The store then refuses every operation
    /// for the rest of the process, so a sign-in can neither write an unrecorded keyring secret
    /// nor overwrite the registry file, whose journal and tombstones a later start settles.
    unavailable: AtomicBool,
    /// Tokens this store no longer keeps and nobody has revoked yet, held in memory only. Every
    /// caller of an operation that can add one empties it (`take_given_up_tokens`).
    given_up_tokens: Mutex<Vec<String>>,
}

/// The registry, held by one operation. What the operation leaves behind is what `list` answers.
struct RegistryOperation<'a> {
    registry: MutexGuard<'a, RegistryFile>,
    active: &'a Mutex<Vec<LichessAccountMetadata>>,
}

impl std::ops::Deref for RegistryOperation<'_> {
    type Target = RegistryFile;

    fn deref(&self) -> &RegistryFile {
        &self.registry
    }
}

impl std::ops::DerefMut for RegistryOperation<'_> {
    fn deref_mut(&mut self) -> &mut RegistryFile {
        &mut self.registry
    }
}

impl Drop for RegistryOperation<'_> {
    fn drop(&mut self) {
        // A poisoned lock stays poisoned, and `list` reports it.
        if let Ok(mut active) = self.active.lock() {
            *active = self.registry.active_accounts();
        }
    }
}

// Keep the credential manager's locks fail-closed after an unwind.
fn credential_lock<T>(mutex: &Mutex<T>) -> Result<MutexGuard<'_, T>, Error> {
    mutex.lock().map_err(|_| Error::CredentialRecoveryRequired)
}

impl Default for CredentialManager {
    fn default() -> Self {
        Self::new(Arc::new(UnboundCredentialStore))
    }
}

impl CredentialManager {
    pub fn new(store: Arc<dyn CredentialStore>) -> Self {
        Self::with_persistence(store, Arc::new(AtomicRegistryPersistence))
    }

    #[cfg(any(test, feature = "test-support"))]
    pub(crate) fn with_uncertain_persistence(store: Arc<dyn CredentialStore>) -> Self {
        Self::with_persistence(store, Arc::new(UncertainRegistryPersistence))
    }

    fn with_persistence(
        store: Arc<dyn CredentialStore>,
        persistence: Arc<dyn RegistryPersistence>,
    ) -> Self {
        Self {
            provider: CredentialProvider::Lichess,
            store,
            persistence,
            registry: Mutex::new(RegistryFile::default()),
            active: Mutex::new(Vec::new()),
            keyring_gateway: BlockingGateway::new(1),
            registry_dir: Mutex::new(None),
            unavailable: AtomicBool::new(false),
            given_up_tokens: Mutex::new(Vec::new()),
        }
    }

    /// The tokens given up since the last call, for the caller to revoke at the provider: one
    /// replaced by a new sign-in, one of a removal that failed or was finished later, and
    /// one of a second record of the same account.
    pub(crate) fn take_given_up_tokens(&self) -> Vec<String> {
        credential_lock(&self.given_up_tokens)
            .map(|mut tokens| std::mem::take(&mut *tokens))
            .unwrap_or_default()
    }

    fn give_up(&self, token: Option<String>) {
        let Some(token) = token.filter(|_| self.provider.collects_given_up_tokens()) else {
            return;
        };
        match credential_lock(&self.given_up_tokens) {
            Ok(mut tokens) => tokens.push(token),
            Err(error) => log::warn!("a token that was given up cannot be revoked: {error:?}"),
        }
    }

    /// The stored secret of an account about to lose it. A failed read is only logged: the
    /// operation goes on, and that token is not revoked.
    fn secret_to_give_up(&self, handle: &LichessAccountHandle) -> Option<String> {
        if !self.provider.collects_given_up_tokens() {
            return None;
        }
        self.store
            .get(&self.provider.key(handle))
            .unwrap_or_else(|error| {
                log::warn!(
                    "the old token of account {} could not be read and is not revoked: {error:?}",
                    handle.0
                );
                None
            })
    }

    /// Opens and validates the registry, without a keyring call: a locked keyring asks for its
    /// password, and that must not keep the window from opening. The caller has
    /// [`Self::finish_interrupted`] run afterwards. On failure the store stays unavailable for
    /// this process (see `unavailable`) and the error is returned for logging; the caller starts
    /// the application without this provider's accounts.
    pub fn initialize(&self, app_data_dir: &AppDataDir) -> Result<(), Error> {
        let result = self.open_registry(app_data_dir);
        if result.is_err() {
            self.unavailable.store(true, Ordering::SeqCst);
        }
        result
    }

    /// Refuses once `initialize` failed or an operation ended in a panic. Never waits.
    fn ensure_available(&self) -> Result<(), Error> {
        if self.unavailable.load(Ordering::SeqCst) {
            return Err(Error::CredentialFailure(
                "credential storage could not be initialized at startup".into(),
            ));
        }
        if self.registry.is_poisoned() {
            return Err(Error::CredentialRecoveryRequired);
        }
        Ok(())
    }

    /// The registry for one operation. Waits for the operation before it, which may be waiting
    /// for the user.
    fn available_registry(&self) -> Result<RegistryOperation<'_>, Error> {
        self.ensure_available()?;
        Ok(RegistryOperation {
            registry: credential_lock(&self.registry)?,
            active: &self.active,
        })
    }

    fn open_registry(&self, app_data_dir: &AppDataDir) -> Result<(), Error> {
        let location = app_data_dir.startup_location(AppOwnedDefaultRoot::Credentials);
        let directory = Arc::new(
            ensure_app_owned_default_dir(app_data_dir, AppOwnedDefaultRoot::Credentials)
                .map_err(credential_failure)?,
        );
        let registry = self.load_registry(&directory)?;
        *credential_lock(&self.registry)? = registry;
        *credential_lock(&self.registry_dir)? = Some(CredentialRegistryDir {
            directory: Arc::clone(&directory),
            location,
        });
        // Commit legacy metadata-only registries to the journalled format before any operation
        // is allowed to touch the native credential manager.
        let registry = credential_lock(&self.registry)?;
        log_uncertain_commit(
            self.persist_locked(&registry)?,
            "credential registry initialization",
        );
        drop(registry);
        // Reopening is the enforcement `secure_registry_file` used to perform: it applies the
        // 0600 the atomic replacement would otherwise inherit from a legacy file's bits, and an
        // absent registry here means one disappeared between the commit above and this line.
        let registry_file = open_named_private_registry(&directory, self.provider.registry_file())
            .map_err(credential_failure)?
            .ok_or_else(|| {
                Error::CredentialFailure(
                    "credential registry disappeared during initialization".into(),
                )
            })?;
        drop(registry_file);
        Ok(())
    }

    /// The active accounts, without a keyring call and without waiting for one. An account whose
    /// secret is gone is still listed: its first use finds that out.
    pub fn list(&self) -> Result<Vec<LichessAccountMetadata>, Error> {
        self.ensure_available()?;
        Ok(credential_lock(&self.active)?.clone())
    }

    pub fn token(&self, handle: &LichessAccountHandle) -> Result<Option<String>, Error> {
        if !handle.valid() {
            return Ok(None);
        }
        let registry = self.available_registry()?;
        if !matches!(
            registry.accounts.get(&handle.0),
            Some(AccountRecord::Active(_))
        ) {
            return Ok(None);
        }
        self.store.get(&self.provider.key(handle))
    }

    async fn spawn_blocking<T, F>(self: &Arc<Self>, work: F) -> Result<T, Error>
    where
        T: Send + 'static,
        F: FnOnce(Arc<Self>) -> Result<T, Error> + Send + 'static,
    {
        let manager = self.clone();
        self.keyring_gateway
            .spawn_cancellable(CancellationToken::new(), move |_| work(manager))
            .await
    }

    pub async fn token_async(
        self: &Arc<Self>,
        handle: LichessAccountHandle,
    ) -> Result<Option<String>, Error> {
        self.spawn_blocking(move |manager| manager.token(&handle))
            .await
    }

    /// The token of a Lichess account. A missing one fails with `Error::OAuthFailure`, which the
    /// renderer shows as "sign in again"; a keyring that could not be asked does not.
    pub(crate) async fn lichess_token_async(
        self: &Arc<Self>,
        handle: LichessAccountHandle,
    ) -> Result<String, Error> {
        self.token_async(handle)
            .await?
            .ok_or_else(|| Error::OAuthFailure("authenticated Lichess account unavailable".into()))
    }

    /// Resolves an optional Lichess credential handle for a download or export.
    /// Without a handle the caller runs anonymously (`Ok(None)`); a handle whose stored token is
    /// missing fails and is never retried anonymously.
    pub(crate) async fn optional_lichess_token_async(
        self: &Arc<Self>,
        handle: Option<LichessAccountHandle>,
    ) -> Result<Option<String>, Error> {
        match handle {
            Some(handle) => self.lichess_token_async(handle).await.map(Some),
            None => Ok(None),
        }
    }

    pub(crate) fn store_lichess_token(
        &self,
        username: String,
        token: String,
    ) -> Result<LichessAccountStoreResult, Error> {
        let mut registry = self.available_registry()?;
        // Re-authentication must retain the public opaque handle.  Otherwise a successful
        // refresh would orphan the old keyring entry and every persisted renderer session.
        // An add the keyring did not confirm is continued under its own handle: a second record of
        // the name would come back as a second account once the next start finds both secrets.
        let existing = if self.provider.reauthenticates_by_name() {
            let of_name = || {
                registry
                    .accounts
                    .values()
                    .filter(|record| record.holds_name(&username))
            };
            of_name()
                .find(|record| matches!(record, AccountRecord::Active(_)))
                .map(|record| (record, CredentialWriteKind::Reauthentication))
                .or_else(|| {
                    of_name()
                        .next()
                        .map(|record| (record, CredentialWriteKind::Add))
                })
                .map(|(record, kind)| (record.metadata().clone(), kind))
        } else {
            None
        };
        if let Some((account, kind)) = existing {
            let durability_uncertain =
                self.checked_keyring_write(&mut registry, &account, &token, kind)?;
            self.remove_other_records(&mut registry, &account);
            return Ok(LichessAccountStoreResult {
                account,
                durability_uncertain,
            });
        }
        if self
            .provider
            .max_accounts()
            .is_some_and(|max| registry.accounts.len() >= max)
        {
            return Err(Error::CredentialRecoveryRequired);
        }
        let metadata = LichessAccountMetadata {
            handle: LichessAccountHandle::new(),
            username,
        };
        let durability_uncertain =
            self.checked_keyring_write(&mut registry, &metadata, &token, CredentialWriteKind::Add)?;
        Ok(LichessAccountStoreResult {
            account: metadata,
            durability_uncertain,
        })
    }

    /// Rewrites an active account's keyring secret under its existing handle and, when a
    /// different `username` is given, its name in the registry. The secret is written first: a
    /// failed rename leaves the new secret under the old name, never the reverse.
    fn update(
        &self,
        handle: &LichessAccountHandle,
        username: Option<String>,
        token: &str,
    ) -> Result<bool, Error> {
        let mut registry = self.available_registry()?;
        let Some(AccountRecord::Active(metadata)) = registry.accounts.get(&handle.0).cloned()
        else {
            return Err(Error::CredentialRecoveryRequired);
        };
        self.checked_keyring_write(
            &mut registry,
            &metadata,
            token,
            CredentialWriteKind::Reauthentication,
        )?;
        let Some(username) = username.filter(|username| *username != metadata.username) else {
            return Ok(false);
        };
        registry.accounts.insert(
            handle.0.clone(),
            AccountRecord::Active(LichessAccountMetadata {
                handle: metadata.handle.clone(),
                username,
            }),
        );
        match self.persist_locked(&registry) {
            Ok(commit) => Ok(commit == RegistryCommit::CommittedDurabilityUncertain),
            Err(error) => {
                registry
                    .accounts
                    .insert(handle.0.clone(), AccountRecord::Active(metadata));
                Err(error)
            }
        }
    }

    /// Checks the registry location before writing and compensates if it changes during a write.
    /// Once the keyring write is attempted, the final check follows the call's last registry
    /// write on every exit: a detached secret is deleted, or recorded in a verified tombstone;
    /// if neither succeeds, the operation requires recovery.
    fn checked_keyring_write(
        &self,
        registry: &mut RegistryFile,
        metadata: &LichessAccountMetadata,
        token: &str,
        kind: CredentialWriteKind,
    ) -> Result<bool, Error> {
        let binding = credential_lock(&self.registry_dir)?.clone();
        let operation = match kind {
            CredentialWriteKind::Add => "add",
            CredentialWriteKind::Reauthentication => "re-authentication",
        };
        if !binding_is_at_startup(binding.as_ref()) {
            log::warn!(
                "credential {operation} detected a detached registry directory for account {}",
                metadata.handle.0
            );
            return Err(credential_directory_replaced());
        }

        // Only a handle that is already recorded can have a secret this write replaces.
        let replaced = if registry.accounts.contains_key(&metadata.handle.0) {
            self.secret_to_give_up(&metadata.handle)
                .filter(|old| old != token)
        } else {
            None
        };
        let mut durability_uncertain = false;
        if matches!(kind, CredentialWriteKind::Add) {
            registry.accounts.insert(
                metadata.handle.0.clone(),
                AccountRecord::PendingAdd(metadata.clone()),
            );
            durability_uncertain = matches!(
                self.persist_locked(registry)?,
                RegistryCommit::CommittedDurabilityUncertain
            );
        }

        let set_result = self.store.set(&self.provider.key(&metadata.handle), token);
        // After a failed write the old secret may still be the stored one.
        if set_result.is_ok() {
            self.give_up(replaced);
        }
        let mut active_result = Ok(());
        if set_result.is_ok() && matches!(kind, CredentialWriteKind::Add) {
            registry.accounts.insert(
                metadata.handle.0.clone(),
                AccountRecord::Active(metadata.clone()),
            );
            match self.persist_locked(registry) {
                Ok(RegistryCommit::Durable) => {}
                Ok(RegistryCommit::CommittedDurabilityUncertain) => {
                    durability_uncertain = true;
                }
                Err(error) => {
                    registry.accounts.insert(
                        metadata.handle.0.clone(),
                        AccountRecord::PendingAdd(metadata.clone()),
                    );
                    active_result = Err(error);
                }
            }
        }

        if let Some(binding) = binding.as_ref() {
            if !binding_is_at_startup(Some(binding)) {
                log::warn!(
                    "credential {operation} detected a detached registry directory for account {}",
                    metadata.handle.0
                );
                if matches!(kind, CredentialWriteKind::Add) {
                    registry.accounts.remove(&metadata.handle.0);
                }
                self.compensate_detached_secret(metadata, binding)?;
                return Err(credential_directory_replaced());
            }
        }

        if let Err(error) = &set_result {
            log::warn!("credential {operation} could not write the OS keyring: {error:?}");
            // A write-then-error may have stored the secret. Keep an add's PendingAdd intent so
            // `finish_interrupted` can settle it instead of dropping its only journal record.
            return Err(Error::CredentialRecoveryRequired);
        }
        active_result?;
        Ok(durability_uncertain)
    }

    fn compensate_detached_secret(
        &self,
        metadata: &LichessAccountMetadata,
        binding: &CredentialRegistryDir,
    ) -> Result<(), Error> {
        if let Err(error) = self.store.delete(&self.provider.key(&metadata.handle)) {
            log::error!(
                "failed to delete detached credential for account {}: {error:?}",
                metadata.handle.0
            );
        } else {
            return Ok(());
        }
        let directory = match binding.location.reacquire() {
            Ok(directory) => directory,
            Err(error) => {
                log::error!(
                    "failed to reacquire credential directory for tombstone for account {}: {error:?}",
                    metadata.handle.0
                );
                return Err(Error::CredentialRecoveryRequired);
            }
        };
        let mut registry = match self.load_registry(&directory) {
            Ok(registry) => registry,
            Err(error) => {
                log::error!(
                    "failed to load credential registry for tombstone for account {}: {error:?}",
                    metadata.handle.0
                );
                return Err(Error::CredentialRecoveryRequired);
            }
        };
        registry.accounts.insert(
            metadata.handle.0.clone(),
            AccountRecord::PendingDelete(metadata.clone()),
        );
        let bytes = match serde_json::to_vec(&registry) {
            Ok(bytes) => bytes,
            Err(error) => {
                log::error!(
                    "failed to serialize credential tombstone for account {}: {error:?}",
                    metadata.handle.0
                );
                return Err(Error::CredentialRecoveryRequired);
            }
        };
        match self
            .persistence
            .write(&directory, self.provider.registry_file(), &bytes)
        {
            Ok(RegistryCommit::Durable) => {}
            Ok(RegistryCommit::CommittedDurabilityUncertain) => {
                log::error!(
                    "credential tombstone commit has uncertain durability for account {}",
                    metadata.handle.0
                );
                return Err(Error::CredentialRecoveryRequired);
            }
            Err(error) => {
                log::error!(
                    "failed to persist credential tombstone for account {}: {error:?}",
                    metadata.handle.0
                );
                return Err(Error::CredentialRecoveryRequired);
            }
        }
        match directory.resides_at(&binding.location) {
            Ok(true) => {}
            Ok(false) => {
                log::error!(
                    "credential tombstone directory no longer resolves to startup location for account {}",
                    metadata.handle.0
                );
                return Err(Error::CredentialRecoveryRequired);
            }
            Err(error) => {
                log::error!(
                    "failed to verify credential tombstone location for account {}: {error:?}",
                    metadata.handle.0
                );
                return Err(Error::CredentialRecoveryRequired);
            }
        }
        Ok(())
    }

    pub(crate) async fn store_lichess_token_async(
        self: &Arc<Self>,
        username: String,
        token: String,
    ) -> Result<LichessAccountStoreResult, Error> {
        self.spawn_blocking(move |manager| manager.store_lichess_token(username, token))
            .await
    }

    /// Removes local access first. Provider revocation is deliberately a separate best-effort
    /// network concern; its failure cannot make the local deletion result untrue.
    pub(crate) fn remove(
        &self,
        handle: &LichessAccountHandle,
    ) -> Result<Option<RemovedLichessCredential>, Error> {
        if !handle.valid() {
            return Ok(None);
        }
        let mut registry = self.available_registry()?;
        let Some(record) = registry.accounts.get(&handle.0).cloned() else {
            return Ok(None);
        };
        let removed = self.remove_record(&mut registry, record.clone());
        // Another record of the same account would bring it back at the next start.
        if self.provider.reauthenticates_by_name()
            && !matches!(record, AccountRecord::PendingDelete(_))
        {
            self.remove_other_records(&mut registry, record.metadata());
        }
        removed.map(Some)
    }

    /// Removes every other record with the name of `account`. Best effort: when a secret cannot be
    /// deleted, the tombstone finishes that at the next start; when the tombstone cannot be
    /// written, the record is back at the next start and goes with the next sign-in or removal.
    fn remove_other_records(&self, registry: &mut RegistryFile, account: &LichessAccountMetadata) {
        let others: Vec<AccountRecord> = registry
            .accounts
            .values()
            .filter(|record| {
                record.holds_name(&account.username) && record.metadata().handle != account.handle
            })
            .cloned()
            .collect();
        for record in others {
            let handle = record.metadata().handle.0.clone();
            match self.remove_record(registry, record) {
                Ok(removed) => self.give_up(removed.token),
                Err(error) => log::warn!(
                    "the second record {handle} of an account could not be removed yet: {error:?}"
                ),
            }
        }
    }

    /// Records the deletion of one account, then deletes its secret and its record. When a step
    /// after the read fails, the token is returned if the removal still counts
    /// (`removal_survives_keyring_failure`), and given up otherwise.
    fn remove_record(
        &self,
        registry: &mut RegistryFile,
        record: AccountRecord,
    ) -> Result<RemovedLichessCredential, Error> {
        let metadata = record.metadata().clone();
        let handle = metadata.handle.clone();
        registry.accounts.insert(
            handle.0.clone(),
            AccountRecord::PendingDelete(metadata.clone()),
        );
        let commit = match self.persist_locked(registry) {
            Ok(commit) => commit,
            Err(error) => {
                if self.provider.removal_survives_keyring_failure() {
                    registry.accounts.insert(handle.0.clone(), record);
                }
                return Err(error);
            }
        };
        let mut durability_uncertain = commit == RegistryCommit::CommittedDurabilityUncertain;
        let token = if self.provider.removal_survives_keyring_failure() {
            // A durable deletion intent removes local authority even if the keyring is offline.
            self.store
                .get(&self.provider.key(&metadata.handle))
                .ok()
                .flatten()
        } else {
            self.store.get(&self.provider.key(&metadata.handle))?
        };
        if let Err(error) = self.store.delete(&self.provider.key(&metadata.handle)) {
            if self.provider.removal_survives_keyring_failure() {
                return Ok(RemovedLichessCredential {
                    token,
                    durability_uncertain,
                });
            }
            self.give_up(token);
            return Err(error);
        }
        registry.accounts.remove(&handle.0);
        match self.persist_locked(registry) {
            Ok(RegistryCommit::Durable) => {}
            Ok(RegistryCommit::CommittedDurabilityUncertain) => {
                durability_uncertain = true;
            }
            Err(error) => {
                registry
                    .accounts
                    .insert(handle.0.clone(), AccountRecord::PendingDelete(metadata));
                if self.provider.removal_survives_keyring_failure() {
                    return Ok(RemovedLichessCredential {
                        token,
                        durability_uncertain: true,
                    });
                }
                self.give_up(token);
                return Err(error);
            }
        }
        Ok(RemovedLichessCredential {
            token,
            durability_uncertain,
        })
    }

    pub async fn remove_async(
        self: &Arc<Self>,
        handle: LichessAccountHandle,
    ) -> Result<Option<RemovedLichessCredential>, Error> {
        self.spawn_blocking(move |manager| manager.remove(&handle))
            .await
    }

    pub async fn finish_interrupted_async(self: &Arc<Self>) -> Result<(), Error> {
        self.spawn_blocking(|manager| manager.finish_interrupted())
            .await
    }

    /// Settles every add and delete that was interrupted, by asking the keyring. An `Active`
    /// record is left alone, so a start without interrupted changes makes no keyring call. The
    /// first keyring failure ends it: the records stay for the next attempt, and a dismissed
    /// password prompt does not come back for each of them.
    fn finish_interrupted(&self) -> Result<(), Error> {
        let mut registry = self.available_registry()?;
        let records: Vec<(String, AccountRecord)> = registry
            .accounts
            .iter()
            .map(|(handle, record)| (handle.clone(), record.clone()))
            .collect();
        for (handle, record) in records {
            match record {
                AccountRecord::Active(_) => {}
                AccountRecord::PendingAdd(metadata) => {
                    if self
                        .store
                        .get(&self.provider.key(&metadata.handle))?
                        .is_some()
                    {
                        registry
                            .accounts
                            .insert(handle, AccountRecord::Active(metadata));
                    } else {
                        registry.accounts.remove(&handle);
                    }
                    log_uncertain_commit(
                        self.persist_locked(&registry)?,
                        "credential registry pending-add reconciliation",
                    );
                }
                AccountRecord::PendingDelete(metadata) => {
                    self.give_up(self.secret_to_give_up(&metadata.handle));
                    self.store.delete(&self.provider.key(&metadata.handle))?;
                    registry.accounts.remove(&handle);
                    log_uncertain_commit(
                        self.persist_locked(&registry)?,
                        "credential registry pending-delete reconciliation",
                    );
                }
            }
        }
        Ok(())
    }

    fn load_registry(&self, directory: &AuthorizedDir) -> Result<RegistryFile, Error> {
        let Some(mut file) = open_named_private_registry(directory, self.provider.registry_file())
            .map_err(credential_failure)?
        else {
            return Ok(RegistryFile {
                version: REGISTRY_VERSION,
                accounts: BTreeMap::new(),
            });
        };
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes)
            .map_err(|source| Error::CredentialFailure(source.to_string()))?;
        let value: serde_json::Value = serde_json::from_slice(&bytes)
            .map_err(|_| Error::CredentialFailure("credential registry is invalid".into()))?;
        let version = value.get("version").and_then(serde_json::Value::as_u64);
        let mut registry = if version == Some(1) {
            #[derive(Deserialize)]
            struct Legacy {
                accounts: Vec<LichessAccountMetadata>,
            }
            let legacy: Legacy = serde_json::from_value(value)
                .map_err(|_| Error::CredentialFailure("credential registry is invalid".into()))?;
            RegistryFile {
                version: REGISTRY_VERSION,
                accounts: legacy
                    .accounts
                    .into_iter()
                    .map(|account| (account.handle.0.clone(), AccountRecord::Active(account)))
                    .collect(),
            }
        } else {
            serde_json::from_value::<RegistryFile>(value)
                .map_err(|_| Error::CredentialFailure("credential registry is invalid".into()))?
        };
        self.validate_registry(&registry)?;
        registry.version = REGISTRY_VERSION;
        Ok(registry)
    }

    fn validate_registry(&self, registry: &RegistryFile) -> Result<(), Error> {
        if registry.version != REGISTRY_VERSION
            || self
                .provider
                .max_accounts()
                .is_some_and(|max| registry.accounts.len() > max)
        {
            return Err(Error::CredentialFailure(
                "credential registry is invalid".into(),
            ));
        }
        let handles: BTreeSet<_> = registry.accounts.keys().collect();
        if handles.len() != registry.accounts.len()
            || registry.accounts.iter().any(|(handle, record)| {
                handle != &record.metadata().handle.0
                    || !record.metadata().handle.valid()
                    || record.metadata().username.trim().is_empty()
            })
        {
            return Err(Error::CredentialFailure(
                "credential registry is invalid".into(),
            ));
        }
        Ok(())
    }

    /// A small document that is no credential but belongs with this provider's registry: it is
    /// read from the credentials directory under the registry's owner-only rule. `None` when it
    /// does not exist.
    fn read_note(&self, filename: &str) -> Result<Option<Vec<u8>>, Error> {
        self.ensure_available()?;
        let binding = credential_lock(&self.registry_dir)?.clone();
        let Some(binding) = binding else {
            return Ok(None);
        };
        let Some(file) = open_named_private_registry(&binding.directory, filename)
            .map_err(credential_failure)?
        else {
            return Ok(None);
        };
        let mut bytes = Vec::new();
        file.take(MAX_NOTE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|source| Error::CredentialFailure(source.to_string()))?;
        Ok(Some(bytes))
    }

    /// Writes such a document through the registry's atomic replacement.
    fn write_note(&self, filename: &str, bytes: &[u8]) -> Result<(), Error> {
        self.ensure_available()?;
        let binding = credential_lock(&self.registry_dir)?.clone();
        let Some(binding) = binding else {
            return Err(Error::CredentialFailure(
                "credential directory is not initialized".into(),
            ));
        };
        self.persistence
            .write(&binding.directory, filename, bytes)
            .map(|_| ())
            .map_err(|source| {
                Error::CredentialFailure(format!("credential note update failed: {source:?}"))
            })
    }

    /// Commits the registry; what was committed is what `list` answers from then on.
    fn persist_locked(&self, registry: &RegistryFile) -> Result<RegistryCommit, Error> {
        let binding = credential_lock(&self.registry_dir)?.clone();
        let Some(binding) = binding else {
            *credential_lock(&self.active)? = registry.active_accounts();
            return Ok(RegistryCommit::Durable);
        };
        let bytes = serde_json::to_vec(registry)
            .map_err(|source| Error::CredentialFailure(source.to_string()))?;
        let commit = self
            .persistence
            .write(&binding.directory, self.provider.registry_file(), &bytes)
            .map_err(|source| {
                Error::CredentialFailure(format!("credential registry update failed: {source:?}"))
            })?;
        *credential_lock(&self.active)? = registry.active_accounts();
        Ok(commit)
    }
}

fn binding_is_at_startup(binding: Option<&CredentialRegistryDir>) -> bool {
    let Some(binding) = binding else {
        return true;
    };
    match binding.directory.resides_at(&binding.location) {
        Ok(at_startup) => at_startup,
        Err(error) => {
            log::warn!("credential registry location check failed: {error:?}");
            false
        }
    }
}

fn credential_directory_replaced() -> Error {
    Error::CredentialFailure(
        "credential directory was replaced while the application was running".into(),
    )
}

fn log_uncertain_commit(commit: RegistryCommit, operation: &str) {
    if commit == RegistryCommit::CommittedDurabilityUncertain {
        log::warn!("{operation} committed, but durability could not be confirmed");
    }
}

fn credential_failure(error: Error) -> Error {
    // `Debug`, not `Display`: the display text of a wrapped failure leaves its cause out.
    Error::CredentialFailure(format!("{error:?}"))
}

#[cfg(all(test, unix))]
fn open_private_registry(
    dir: &AuthorizedDir,
) -> Result<Option<crate::infra::inode_ownership::OwnedFile>, Error> {
    open_named_private_registry(dir, REGISTRY_FILE)
}

fn open_named_private_registry(
    dir: &AuthorizedDir,
    filename: &str,
) -> Result<Option<crate::infra::inode_ownership::OwnedFile>, Error> {
    let file = match dir.open_regular_relative(Path::new(filename)) {
        Ok(file) => file,
        Err(error) if error.is_missing_entry() => return Ok(None),
        Err(error) => return Err(error),
    };
    #[cfg(unix)]
    chmod_registry_file(&file)?;
    Ok(Some(file))
}

#[cfg(unix)]
fn chmod_registry_file(file: &crate::infra::inode_ownership::OwnedFile) -> Result<(), Error> {
    use std::os::unix::fs::PermissionsExt;
    file.set_permissions(PermissionsExt::from_mode(0o600))
        .map_err(|source| Error::CredentialFailure(source.to_string()))
}

/// A registry persistence that counts its writes and can be made to fail one of them.
#[cfg(any(test, feature = "test-support"))]
pub mod recording_persistence {
    use std::collections::{BTreeMap, BTreeSet};

    use super::*;

    type PersistenceHook = Box<dyn FnOnce(&AuthorizedDir) + Send>;

    #[derive(Default)]
    pub struct RecordingPersistence {
        pub writes: std::sync::atomic::AtomicUsize,
        fail_on: Mutex<BTreeSet<usize>>,
        uncertain_on: Mutex<BTreeSet<usize>>,
        before_write: Mutex<BTreeMap<usize, PersistenceHook>>,
        after_write: Mutex<BTreeMap<usize, PersistenceHook>>,
    }

    impl RecordingPersistence {
        pub fn writes(&self) -> usize {
            self.writes.load(std::sync::atomic::Ordering::Relaxed)
        }

        pub fn fail_on(&self, write: usize) {
            self.fail_on.lock().unwrap().insert(write);
        }

        pub fn return_uncertain_on(&self, write: usize) {
            self.uncertain_on.lock().unwrap().insert(write);
        }

        #[cfg(all(test, unix))]
        pub(super) fn before_write(
            &self,
            write: usize,
            hook: impl FnOnce(&AuthorizedDir) + Send + 'static,
        ) {
            self.before_write
                .lock()
                .unwrap()
                .insert(write, Box::new(hook));
        }

        #[cfg(all(test, unix))]
        pub(super) fn after_write(
            &self,
            write: usize,
            hook: impl FnOnce(&AuthorizedDir) + Send + 'static,
        ) {
            self.after_write
                .lock()
                .unwrap()
                .insert(write, Box::new(hook));
        }
    }

    impl RegistryPersistence for RecordingPersistence {
        fn write(
            &self,
            directory: &AuthorizedDir,
            filename: &str,
            bytes: &[u8],
        ) -> Result<RegistryCommit, Error> {
            let write = self
                .writes
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed)
                + 1;
            if let Some(hook) = self.before_write.lock().unwrap().remove(&write) {
                hook(directory);
            }
            if self.fail_on.lock().unwrap().contains(&write) {
                return Err(Error::CredentialFailure("injected registry failure".into()));
            }
            let commit = AtomicRegistryPersistence.write(directory, filename, bytes)?;
            if let Some(hook) = self.after_write.lock().unwrap().remove(&write) {
                hook(directory);
            }
            if self.uncertain_on.lock().unwrap().contains(&write) {
                Ok(RegistryCommit::CommittedDurabilityUncertain)
            } else {
                Ok(commit)
            }
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::recording_persistence::RecordingPersistence;
    use super::*;
    #[cfg(unix)]
    use std::path::PathBuf;

    #[tokio::test]
    async fn chessriddle_namespace_keeps_lichess_addresses_registry_and_handles_unchanged() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(MemoryCredentialStore::default());
        let lichess = CredentialManager::new(store.clone());
        let root = AppDataDir::for_test(temp.path());
        lichess.initialize(&root).unwrap();
        let original = lichess
            .store_lichess_token("user".into(), "lichess-secret".into())
            .unwrap()
            .account;
        let before = fs::read(temp.path().join("credentials").join(REGISTRY_FILE)).unwrap();
        let chessriddle = Arc::new(ChessRiddleCredentials::with_store(store.clone()));
        chessriddle.initialize(&root).unwrap();
        let (account, _) = chessriddle
            .store("user".into(), "refresh-secret".into())
            .await
            .unwrap();
        chessriddle
            .replace(account.handle.clone(), "rotated".into())
            .await
            .unwrap();
        assert_eq!(
            lichess.token(&original.handle).unwrap().as_deref(),
            Some("lichess-secret")
        );
        assert_eq!(
            fs::read(temp.path().join("credentials").join(REGISTRY_FILE)).unwrap(),
            before
        );
        assert_eq!(
            OsCredentialStore::new("com.chessriddle.studio").service,
            "com.chessriddle.studio.lichess"
        );
        assert_eq!(
            CredentialProvider::Lichess.key(&original.handle),
            original.handle.key()
        );
        assert_eq!(
            store
                .get(&format!("chessriddle-account:{}", account.handle.0))
                .unwrap()
                .as_deref(),
            Some("rotated")
        );
        assert!(!String::from_utf8(
            fs::read(temp.path().join("credentials/chessriddle-account.json")).unwrap()
        )
        .unwrap()
        .contains("secret"));
        assert!(chessriddle
            .store("second".into(), "second-refresh".into())
            .await
            .is_err());
        assert_eq!(chessriddle.list().await.unwrap(), vec![account]);
    }

    #[tokio::test]
    async fn chessriddle_restart_reconciles_pending_add_and_pending_delete() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(MemoryCredentialStore::default());
        let credentials = Arc::new(ChessRiddleCredentials::with_store(store.clone()));
        let root = AppDataDir::for_test(temp.path());
        credentials.initialize(&root).unwrap();
        let (account, _) = credentials
            .store("user".into(), "refresh".into())
            .await
            .unwrap();
        let metadata = LichessAccountMetadata {
            handle: LichessAccountHandle(account.handle.0.clone()),
            username: account.username.clone(),
        };
        {
            let mut registry = credentials.manager.registry.lock().unwrap();
            registry.accounts.insert(
                account.handle.0.clone(),
                AccountRecord::PendingAdd(metadata.clone()),
            );
            credentials.manager.persist_locked(&registry).unwrap();
        }
        let restarted = Arc::new(ChessRiddleCredentials::with_store(store.clone()));
        restarted.initialize(&root).unwrap();
        assert!(restarted.list().await.unwrap().is_empty());
        restarted.finish_interrupted().await.unwrap();
        assert_eq!(restarted.list().await.unwrap(), vec![account.clone()]);
        {
            let mut registry = restarted.manager.registry.lock().unwrap();
            registry.accounts.insert(
                account.handle.0.clone(),
                AccountRecord::PendingDelete(metadata),
            );
            restarted.manager.persist_locked(&registry).unwrap();
        }
        let restarted = Arc::new(ChessRiddleCredentials::with_store(store.clone()));
        restarted.initialize(&root).unwrap();
        restarted.finish_interrupted().await.unwrap();
        assert!(restarted.list().await.unwrap().is_empty());
        assert!(store
            .get(&format!("chessriddle-account:{}", account.handle.0))
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn coach_connections_never_share_a_handle_by_name_and_are_bounded() {
        let store = Arc::new(MemoryCredentialStore::default());
        let (credentials, _directory) = CoachCredentials::for_test(store.clone());
        let credentials = Arc::new(credentials);

        let (first, _) = credentials
            .store("Home".into(), "first".into())
            .await
            .unwrap();
        let (second, _) = credentials
            .store("home".into(), "second".into())
            .await
            .unwrap();
        assert_ne!(first.handle, second.handle);
        assert_eq!(
            store
                .get(&format!("coach-connection:{}", first.handle.0))
                .unwrap()
                .as_deref(),
            Some("first")
        );
        assert_eq!(
            credentials.token(second.handle).await.unwrap().as_deref(),
            Some("second")
        );

        let bound = MAX_STORED_CONNECTIONS;
        for index in 2..bound {
            credentials
                .store(format!("Connection {index}"), "secret".into())
                .await
                .unwrap();
        }
        assert!(matches!(
            credentials.store("One more".into(), "secret".into()).await,
            Err(Error::CredentialRecoveryRequired)
        ));
        assert_eq!(credentials.list().await.unwrap().len(), bound);

        // Removing one leaves the other of the same label.
        credentials.remove(first.handle).await.unwrap().unwrap();
        let left = credentials.list().await.unwrap();
        assert_eq!(left.len(), bound - 1);
        assert!(left.iter().any(|account| account.username == "home"));
    }

    #[tokio::test]
    async fn an_installation_id_is_created_once_stored_beside_the_registry_and_read_again() {
        let temp = tempfile::tempdir().unwrap();
        let root = AppDataDir::for_test(temp.path());
        let credentials = Arc::new(CoachCredentials::with_store(Arc::new(
            MemoryCredentialStore::default(),
        )));
        credentials.initialize(&root).unwrap();
        let note = temp.path().join("credentials").join("host-id");
        assert!(!note.exists());

        let first = credentials.installation_id("host-id").await.unwrap();
        assert_eq!(fs::read_to_string(&note).unwrap(), first.to_string());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(&note).unwrap().permissions().mode() & 0o777,
                0o600
            );
        }
        assert_eq!(credentials.installation_id("host-id").await.unwrap(), first);

        // Another run of the application reads the same id.
        let restarted = Arc::new(CoachCredentials::with_store(Arc::new(
            MemoryCredentialStore::default(),
        )));
        restarted.initialize(&root).unwrap();
        assert_eq!(restarted.installation_id("host-id").await.unwrap(), first);

        // A note that is not an id, or far too long to be one, is replaced by a new id.
        for damaged in ["not an id".to_owned(), "f".repeat(4096)] {
            fs::write(&note, damaged).unwrap();
            let replaced = credentials.installation_id("host-id").await.unwrap();
            assert_ne!(replaced, first);
            assert_eq!(fs::read_to_string(&note).unwrap(), replaced.to_string());
        }

        // Before the credentials directory is known there is nowhere to keep an id.
        let unbound = Arc::new(CoachCredentials::with_store(Arc::new(
            MemoryCredentialStore::default(),
        )));
        assert!(unbound.installation_id("host-id").await.is_err());
    }

    #[tokio::test]
    async fn coach_update_rewrites_secret_and_name_under_the_same_handle() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(MemoryCredentialStore::default());
        let credentials = Arc::new(CoachCredentials::with_store(store.clone()));
        let root = AppDataDir::for_test(temp.path());
        credentials.initialize(&root).unwrap();
        let (account, _) = credentials
            .store("Old name".into(), "old".into())
            .await
            .unwrap();

        credentials
            .update(account.handle.clone(), "New name".into(), "new".into())
            .await
            .unwrap();
        credentials
            .replace(account.handle.clone(), "newer".into())
            .await
            .unwrap();

        let restarted = Arc::new(CoachCredentials::with_store(store));
        restarted.initialize(&root).unwrap();
        assert_eq!(
            restarted.list().await.unwrap(),
            vec![ProviderAccount {
                handle: account.handle.clone(),
                username: "New name".into(),
            }]
        );
        assert_eq!(
            restarted.token(account.handle).await.unwrap().as_deref(),
            Some("newer")
        );
        let unknown = CoachConnectionHandle(LichessAccountHandle::new().0);
        assert!(matches!(
            restarted
                .update(unknown, "Name".into(), "secret".into())
                .await,
            Err(Error::CredentialRecoveryRequired)
        ));
    }

    #[tokio::test]
    async fn coach_rename_failure_keeps_the_old_name_with_the_new_secret() {
        let temp = tempfile::tempdir().unwrap();
        let persistence = Arc::new(RecordingPersistence::default());
        let store = Arc::new(MemoryCredentialStore::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        let credentials = Arc::new(CoachCredentials::from_manager(
            manager,
            CredentialProvider::Coach,
        ));
        credentials
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let (account, _) = credentials
            .store("Old name".into(), "old".into())
            .await
            .unwrap();
        persistence.fail_on(
            persistence
                .writes
                .load(std::sync::atomic::Ordering::Relaxed)
                + 1,
        );

        assert!(credentials
            .update(account.handle.clone(), "New name".into(), "new".into())
            .await
            .is_err());

        assert_eq!(credentials.list().await.unwrap(), vec![account.clone()]);
        assert_eq!(
            credentials.token(account.handle).await.unwrap().as_deref(),
            Some("new")
        );
    }

    #[tokio::test]
    async fn chessriddle_disconnect_before_journal_failure_preserves_local_authority() {
        let temp = tempfile::tempdir().unwrap();
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(
            Arc::new(MemoryCredentialStore::default()),
            persistence.clone(),
        );
        let credentials = Arc::new(ChessRiddleCredentials::from_manager(
            manager,
            CredentialProvider::ChessRiddle,
        ));
        credentials
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let (account, _) = credentials
            .store("user".into(), "refresh".into())
            .await
            .unwrap();
        persistence.fail_on(
            persistence
                .writes
                .load(std::sync::atomic::Ordering::Relaxed)
                + 1,
        );
        assert!(credentials.remove(account.handle.clone()).await.is_err());
        assert_eq!(credentials.list().await.unwrap(), vec![account.clone()]);
        assert_eq!(
            credentials.token(account.handle).await.unwrap().as_deref(),
            Some("refresh")
        );
    }

    #[tokio::test]
    async fn chessriddle_disconnect_final_write_failure_reports_removed_and_uncertain() {
        let temp = tempfile::tempdir().unwrap();
        let persistence = Arc::new(RecordingPersistence::default());
        let store = Arc::new(MemoryCredentialStore::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        let credentials = Arc::new(ChessRiddleCredentials::from_manager(
            manager,
            CredentialProvider::ChessRiddle,
        ));
        let root = AppDataDir::for_test(temp.path());
        credentials.initialize(&root).unwrap();
        let (account, _) = credentials
            .store("user".into(), "refresh".into())
            .await
            .unwrap();
        persistence.fail_on(
            persistence
                .writes
                .load(std::sync::atomic::Ordering::Relaxed)
                + 2,
        );
        assert_eq!(
            credentials.remove(account.handle).await.unwrap(),
            Some(ProviderRemoval {
                durability_uncertain: true
            })
        );
        assert!(credentials.list().await.unwrap().is_empty());
        let restarted = Arc::new(ChessRiddleCredentials::with_store(store));
        restarted.initialize(&root).unwrap();
        assert!(restarted.list().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn chessriddle_disconnect_keyring_failure_leaves_a_durable_tombstone() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::configured(false, true));
        let credentials = Arc::new(ChessRiddleCredentials::with_store(store));
        credentials
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let (account, _) = credentials
            .store("user".into(), "refresh".into())
            .await
            .unwrap();
        assert_eq!(
            credentials.remove(account.handle).await.unwrap(),
            Some(ProviderRemoval {
                durability_uncertain: false
            })
        );
        assert!(credentials.list().await.unwrap().is_empty());
        assert!(
            fs::read_to_string(temp.path().join("credentials/chessriddle-account.json"))
                .unwrap()
                .contains("pending_delete")
        );
    }

    #[derive(Default)]
    struct ThreadRecordingStore {
        inner: MemoryCredentialStore,
        threads: Mutex<Vec<std::thread::ThreadId>>,
    }

    impl CredentialStore for ThreadRecordingStore {
        fn set(&self, key: &str, secret: &str) -> Result<(), Error> {
            self.threads
                .lock()
                .unwrap()
                .push(std::thread::current().id());
            self.inner.set(key, secret)
        }

        fn get(&self, key: &str) -> Result<Option<String>, Error> {
            self.threads
                .lock()
                .unwrap()
                .push(std::thread::current().id());
            self.inner.get(key)
        }

        fn delete(&self, key: &str) -> Result<(), Error> {
            self.threads
                .lock()
                .unwrap()
                .push(std::thread::current().id());
            self.inner.delete(key)
        }
    }

    #[derive(Default)]
    struct FailStore {
        inner: MemoryCredentialStore,
        fail_set: bool,
        fail_delete: bool,
    }

    #[derive(Default)]
    struct CountingStore {
        calls: std::sync::atomic::AtomicUsize,
    }

    impl CredentialStore for CountingStore {
        fn set(&self, _key: &str, _secret: &str) -> Result<(), Error> {
            self.calls
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(())
        }

        fn get(&self, _key: &str) -> Result<Option<String>, Error> {
            self.calls
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(None)
        }

        fn delete(&self, _key: &str) -> Result<(), Error> {
            self.calls
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(())
        }
    }

    fn poison<T>(mutex: &Mutex<T>) {
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = mutex.lock().unwrap();
            panic!("poison test mutex");
        }));
        assert!(result.is_err());
    }
    impl CredentialStore for FailStore {
        fn set(&self, key: &str, secret: &str) -> Result<(), Error> {
            if self.fail_set {
                Err(Error::CredentialFailure("injected".into()))
            } else {
                self.inner.set(key, secret)
            }
        }
        fn get(&self, key: &str) -> Result<Option<String>, Error> {
            self.inner.get(key)
        }
        fn delete(&self, key: &str) -> Result<(), Error> {
            if self.fail_delete {
                Err(Error::CredentialFailure("injected".into()))
            } else {
                self.inner.delete(key)
            }
        }
    }

    #[derive(Default)]
    struct RecordingStore {
        inner: MemoryCredentialStore,
        set_calls: std::sync::atomic::AtomicUsize,
        delete_calls: std::sync::atomic::AtomicUsize,
        set_keys: Mutex<Vec<String>>,
        write_then_error: std::sync::atomic::AtomicBool,
        fail_delete: std::sync::atomic::AtomicBool,
        on_set: Mutex<Option<Box<dyn FnOnce() + Send>>>,
    }

    impl RecordingStore {
        fn configured(write_then_error: bool, fail_delete: bool) -> Self {
            let store = Self::default();
            store.set_write_then_error(write_then_error);
            store
                .fail_delete
                .store(fail_delete, std::sync::atomic::Ordering::Relaxed);
            store
        }

        fn set_write_then_error(&self, enabled: bool) {
            self.write_then_error
                .store(enabled, std::sync::atomic::Ordering::Relaxed);
        }

        #[cfg(unix)]
        fn set_on_set_hook(&self, hook: impl FnOnce() + Send + 'static) {
            *self.on_set.lock().unwrap() = Some(Box::new(hook));
        }

        #[cfg(unix)]
        fn set_count(&self) -> usize {
            self.set_calls.load(std::sync::atomic::Ordering::Relaxed)
        }

        #[cfg(unix)]
        fn delete_count(&self) -> usize {
            self.delete_calls.load(std::sync::atomic::Ordering::Relaxed)
        }

        #[cfg(unix)]
        fn last_set_key(&self) -> String {
            self.set_keys.lock().unwrap().last().unwrap().clone()
        }
    }

    impl CredentialStore for RecordingStore {
        fn set(&self, key: &str, secret: &str) -> Result<(), Error> {
            self.set_calls
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            self.set_keys.lock().unwrap().push(key.to_owned());
            self.inner.set(key, secret)?;
            if let Some(hook) = self.on_set.lock().unwrap().take() {
                hook();
            }
            if self
                .write_then_error
                .load(std::sync::atomic::Ordering::Relaxed)
            {
                Err(Error::CredentialFailure(
                    "injected post-write failure".into(),
                ))
            } else {
                Ok(())
            }
        }

        fn get(&self, key: &str) -> Result<Option<String>, Error> {
            self.inner.get(key)
        }

        fn delete(&self, key: &str) -> Result<(), Error> {
            self.delete_calls
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            if self.fail_delete.load(std::sync::atomic::Ordering::Relaxed) {
                return Err(Error::CredentialFailure("injected delete failure".into()));
            }
            self.inner.delete(key)
        }
    }

    #[cfg(unix)]
    fn detach_credentials(app_data: &Path, displaced_name: &str, recreate: bool) -> PathBuf {
        let credentials = app_data.join("credentials");
        let displaced = app_data.join(displaced_name);
        fs::rename(&credentials, &displaced).unwrap();
        if recreate {
            fs::create_dir(&credentials).unwrap();
        }
        displaced
    }

    #[cfg(unix)]
    fn replace_credentials_with_file(app_data: &Path, displaced_name: &str) {
        detach_credentials(app_data, displaced_name, false);
        fs::write(app_data.join("credentials"), b"not a directory").unwrap();
    }

    #[cfg(unix)]
    struct PermissionRestore {
        path: PathBuf,
        mode: u32,
    }

    #[cfg(unix)]
    impl PermissionRestore {
        fn new(path: &Path) -> Self {
            use std::os::unix::fs::PermissionsExt;
            Self {
                path: path.to_path_buf(),
                mode: fs::metadata(path).unwrap().permissions().mode() & 0o777,
            }
        }
    }

    #[cfg(unix)]
    impl Drop for PermissionRestore {
        fn drop(&mut self) {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.path, fs::Permissions::from_mode(self.mode));
        }
    }

    #[cfg(unix)]
    fn make_unreadable(path: &Path) {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(path, fs::Permissions::from_mode(0o0)).unwrap();
    }

    #[cfg(unix)]
    fn is_replaced_directory_error(result: &Result<LichessAccountStoreResult, Error>) -> bool {
        matches!(
            result,
            Err(Error::CredentialFailure(message))
                if message == "credential directory was replaced while the application was running"
        )
    }

    #[cfg(unix)]
    enum RegistryMutationAfterWrite {
        Delete,
        Symlink,
    }

    #[cfg(unix)]
    impl RegistryPersistence for RegistryMutationAfterWrite {
        fn write(
            &self,
            directory: &AuthorizedDir,
            filename: &str,
            bytes: &[u8],
        ) -> Result<RegistryCommit, Error> {
            AtomicRegistryPersistence.write(directory, filename, bytes)?;
            let registry_path = directory.path().join(REGISTRY_FILE);
            fs::remove_file(&registry_path).unwrap();
            if matches!(self, Self::Symlink) {
                let target = directory.path().join("registry-target.json");
                fs::write(&target, b"{}").unwrap();
                std::os::unix::fs::symlink(&target, &registry_path).unwrap();
            }
            Ok(RegistryCommit::Durable)
        }
    }

    #[test]
    fn public_registry_survives_restart_without_secret() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(MemoryCredentialStore::default());
        let manager = CredentialManager::new(store.clone());
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        assert!(manager.list().unwrap().is_empty());
        let result = manager
            .store_lichess_token("Felix".into(), "not-in-registry".into())
            .unwrap();
        let account = result.account;
        let content =
            fs::read_to_string(temp.path().join("credentials").join(REGISTRY_FILE)).unwrap();
        assert!(!content.contains("not-in-registry"));
        let after_restart = CredentialManager::new(store);
        after_restart
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        assert_eq!(after_restart.list().unwrap(), vec![account]);
    }

    #[test]
    fn failed_keyring_add_is_not_visible_or_retained_after_restart() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(FailStore {
            fail_set: true,
            ..Default::default()
        });
        let manager = CredentialManager::new(store.clone());
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let capture = crate::error::LogCaptureScope::start();
        assert!(manager
            .store_lichess_token("a".into(), "secret".into())
            .is_err());
        // The keyring's own cause reaches the native log, not only "requires recovery".
        assert!(capture
            .messages()
            .iter()
            .any(|message| message.contains("injected")));
        assert!(manager.list().unwrap().is_empty());
        let after_restart = CredentialManager::new(store);
        after_restart
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        after_restart.finish_interrupted().unwrap();
        assert!(after_restart.list().unwrap().is_empty());
        assert!(after_restart.registry.lock().unwrap().accounts.is_empty());
    }

    #[test]
    fn write_then_error_keyring_add_recovers_after_restart_without_leaking_a_token() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::configured(true, false));
        let manager = CredentialManager::new(store.clone());
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        assert!(matches!(
            manager.store_lichess_token("a".into(), "secret".into()),
            Err(Error::CredentialRecoveryRequired)
        ));
        assert!(manager.list().unwrap().is_empty());
        assert!(
            !fs::read_to_string(temp.path().join("credentials").join(REGISTRY_FILE))
                .unwrap()
                .contains("secret")
        );
        let after_restart = CredentialManager::new(store);
        after_restart
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        after_restart.finish_interrupted().unwrap();
        assert_eq!(after_restart.list().unwrap().len(), 1);
    }

    #[test]
    fn a_retried_sign_in_continues_the_add_the_keyring_did_not_confirm() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::configured(true, false));
        let manager = CredentialManager::new(store.clone());
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        assert!(manager
            .store_lichess_token("a".into(), "first".into())
            .is_err());
        store.set_write_then_error(false);
        let account = manager
            .store_lichess_token("A".into(), "second".into())
            .unwrap()
            .account;
        assert_eq!(manager.take_given_up_tokens(), vec!["first"]);

        let after_restart = CredentialManager::new(store);
        after_restart
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        assert_eq!(after_restart.list().unwrap(), vec![account.clone()]);
        assert_eq!(
            after_restart.token(&account.handle).unwrap().as_deref(),
            Some("second")
        );
    }

    #[test]
    fn a_refused_reauthentication_does_not_give_up_the_stored_token() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(crate::infra::test_server::FaultyStore::default());
        let manager = CredentialManager::new(store.clone());
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let account = manager
            .store_lichess_token("a".into(), "working".into())
            .unwrap()
            .account;
        store.refuse_writes.store(true, Ordering::Relaxed);
        assert!(manager
            .store_lichess_token("a".into(), "new".into())
            .is_err());
        assert!(manager.take_given_up_tokens().is_empty());
        assert_eq!(
            manager.token(&account.handle).unwrap().as_deref(),
            Some("working")
        );
    }

    #[test]
    fn signing_in_again_prefers_the_active_record_over_an_unconfirmed_one() {
        let manager = CredentialManager::new(Arc::new(MemoryCredentialStore::default()));
        let [unconfirmed, active] = [
            "00000000-0000-4000-8000-000000000000",
            "ffffffff-ffff-4fff-bfff-ffffffffffff",
        ]
        .map(|handle| LichessAccountMetadata {
            handle: LichessAccountHandle(handle.into()),
            username: "user".into(),
        });
        manager.registry.lock().unwrap().accounts = BTreeMap::from([
            (
                unconfirmed.handle.0.clone(),
                AccountRecord::PendingAdd(unconfirmed),
            ),
            (
                active.handle.0.clone(),
                AccountRecord::Active(active.clone()),
            ),
        ]);
        let stored = manager
            .store_lichess_token("user".into(), "new".into())
            .unwrap();
        assert_eq!(stored.account, active);
        assert_eq!(manager.registry.lock().unwrap().accounts.len(), 1);
    }

    /// Two records of one account, as a retried sign-in left them before it continued the first.
    fn start_with_a_pair(
        root: &AppDataDir,
        store: &Arc<RecordingStore>,
    ) -> (CredentialManager, [LichessAccountMetadata; 2]) {
        let directory =
            ensure_app_owned_default_dir(root, AppOwnedDefaultRoot::Credentials).unwrap();
        let pair = ["user", "User"].map(|username| LichessAccountMetadata {
            handle: LichessAccountHandle::new(),
            username: username.into(),
        });
        let registry = RegistryFile {
            version: REGISTRY_VERSION,
            accounts: pair
                .iter()
                .map(|account| {
                    store
                        .set(&account.handle.key(), &format!("old-{}", account.username))
                        .unwrap();
                    (
                        account.handle.0.clone(),
                        AccountRecord::Active(account.clone()),
                    )
                })
                .collect(),
        };
        fs::write(
            directory.path().join(REGISTRY_FILE),
            serde_json::to_vec(&registry).unwrap(),
        )
        .unwrap();
        let manager = CredentialManager::new(store.clone());
        manager.initialize(root).unwrap();
        assert_eq!(manager.list().unwrap().len(), 2);
        (manager, pair)
    }

    #[test]
    fn signing_in_again_leaves_one_record_of_an_account_stored_twice() {
        let temp = tempfile::tempdir().unwrap();
        let root = AppDataDir::for_test(temp.path());
        let store = Arc::new(RecordingStore::default());
        let (manager, _) = start_with_a_pair(&root, &store);

        let kept = manager
            .store_lichess_token("user".into(), "new".into())
            .unwrap()
            .account;
        assert_eq!(manager.list().unwrap(), vec![kept.clone()]);
        assert_eq!(manager.token(&kept.handle).unwrap().as_deref(), Some("new"));
        let mut given_up = manager.take_given_up_tokens();
        given_up.sort();
        assert_eq!(given_up, vec!["old-User", "old-user"]);
    }

    #[test]
    fn removing_an_account_stored_twice_removes_both_records_even_when_deletes_fail() {
        for fail_delete in [false, true] {
            let temp = tempfile::tempdir().unwrap();
            let root = AppDataDir::for_test(temp.path());
            let store = Arc::new(RecordingStore::configured(false, fail_delete));
            let (manager, [first, _]) = start_with_a_pair(&root, &store);

            let removed = manager.remove(&first.handle);
            let mut tokens = manager.take_given_up_tokens();
            if fail_delete {
                assert!(removed.is_err());
            } else {
                tokens.extend(removed.unwrap().unwrap().token);
            }
            tokens.sort();
            assert_eq!(tokens, vec!["old-User", "old-user"]);
            assert!(manager.list().unwrap().is_empty());

            store
                .fail_delete
                .store(false, std::sync::atomic::Ordering::Relaxed);
            let after_restart = CredentialManager::new(store);
            after_restart.initialize(&root).unwrap();
            after_restart.finish_interrupted().unwrap();
            assert!(after_restart.registry.lock().unwrap().accounts.is_empty());
        }
    }

    #[test]
    fn removing_one_account_leaves_accounts_of_other_names() {
        let temp = tempfile::tempdir().unwrap();
        let manager = CredentialManager::new(Arc::new(MemoryCredentialStore::default()));
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let [removed, other] = ["one", "two"].map(|name| {
            manager
                .store_lichess_token(name.into(), format!("token-{name}"))
                .unwrap()
                .account
        });
        manager.remove(&removed.handle).unwrap().unwrap();
        assert_eq!(manager.list().unwrap(), vec![other]);
        assert!(manager.take_given_up_tokens().is_empty());
    }

    #[tokio::test]
    async fn pending_delete_tombstone_refuses_token_while_secret_remains() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::configured(false, true));
        let manager = Arc::new(CredentialManager::new(store.clone()));
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let account = manager
            .store_lichess_token("a".into(), "secret".into())
            .unwrap()
            .account;
        let handle = account.handle;

        assert!(manager.remove(&handle).is_err());
        assert!(manager.list().unwrap().is_empty());
        assert_eq!(store.get(&handle.key()).unwrap().as_deref(), Some("secret"));
        assert!(matches!(
            manager.registry.lock().unwrap().accounts.get(&handle.0),
            Some(AccountRecord::PendingDelete(_))
        ));
        assert!(matches!(manager.token(&handle), Ok(None)));
        assert!(matches!(manager.token_async(handle).await, Ok(None)));
    }

    #[test]
    fn pending_delete_reconciles_idempotently_after_restart() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(MemoryCredentialStore::default());
        let manager = CredentialManager::new(store.clone());
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let account = manager
            .store_lichess_token("a".into(), "secret".into())
            .unwrap()
            .account;
        {
            let mut registry = manager.registry.lock().unwrap();
            registry.accounts.insert(
                account.handle.0.clone(),
                AccountRecord::PendingDelete(account.clone()),
            );
            manager.persist_locked(&registry).unwrap();
        }
        let after_restart = CredentialManager::new(store.clone());
        after_restart
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        after_restart.finish_interrupted().unwrap();
        assert!(after_restart.list().unwrap().is_empty());
        assert_eq!(store.get(&account.handle.key()).unwrap(), None);
    }

    #[test]
    fn final_add_write_failure_keeps_journal_for_restart_reconciliation() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(MemoryCredentialStore::default());
        let persistence = Arc::new(RecordingPersistence::default());
        persistence.fail_on(3);
        let manager = CredentialManager::with_persistence(store.clone(), persistence);
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        // The failed write's own cause stays in the error, for the native log.
        assert!(matches!(
            manager.store_lichess_token("a".into(), "secret".into()),
            Err(Error::CredentialFailure(message))
                if message.starts_with("credential registry update failed: ")
                    && message.contains("injected")
        ));
        assert!(manager.list().unwrap().is_empty());
        let after_restart = CredentialManager::new(store);
        after_restart
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        after_restart.finish_interrupted().unwrap();
        assert_eq!(after_restart.list().unwrap().len(), 1);
    }

    #[test]
    fn durability_uncertain_pending_add_journal_is_reported() {
        let temp = tempfile::tempdir().unwrap();
        let persistence = Arc::new(RecordingPersistence::default());
        persistence.return_uncertain_on(2);
        let manager = CredentialManager::with_persistence(
            Arc::new(MemoryCredentialStore::default()),
            persistence,
        );
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let result = manager
            .store_lichess_token("a".into(), "secret".into())
            .unwrap();
        assert!(result.durability_uncertain);
        assert_eq!(manager.list().unwrap(), vec![result.account]);
    }

    #[test]
    fn durability_uncertain_final_add_journal_is_reported() {
        let temp = tempfile::tempdir().unwrap();
        let persistence = Arc::new(RecordingPersistence::default());
        persistence.return_uncertain_on(3);
        let manager = CredentialManager::with_persistence(
            Arc::new(MemoryCredentialStore::default()),
            persistence,
        );
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let result = manager
            .store_lichess_token("a".into(), "secret".into())
            .unwrap();
        assert!(result.durability_uncertain);
        assert_eq!(manager.list().unwrap(), vec![result.account]);
    }

    #[test]
    fn durability_uncertain_pending_delete_journal_is_reported() {
        let temp = tempfile::tempdir().unwrap();
        let persistence = Arc::new(RecordingPersistence::default());
        persistence.return_uncertain_on(4);
        let manager = CredentialManager::with_persistence(
            Arc::new(MemoryCredentialStore::default()),
            persistence,
        );
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let account = manager
            .store_lichess_token("a".into(), "secret".into())
            .unwrap()
            .account;
        let removal = manager.remove(&account.handle).unwrap().unwrap();
        assert!(removal.durability_uncertain);
        assert_eq!(removal.token.as_deref(), Some("secret"));
        assert!(manager.list().unwrap().is_empty());
    }

    #[test]
    fn durability_uncertain_final_delete_journal_is_reported() {
        let temp = tempfile::tempdir().unwrap();
        let persistence = Arc::new(RecordingPersistence::default());
        persistence.return_uncertain_on(5);
        let manager = CredentialManager::with_persistence(
            Arc::new(MemoryCredentialStore::default()),
            persistence,
        );
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let account = manager
            .store_lichess_token("a".into(), "secret".into())
            .unwrap()
            .account;
        let removal = manager.remove(&account.handle).unwrap().unwrap();
        assert!(removal.durability_uncertain);
        assert_eq!(removal.token.as_deref(), Some("secret"));
        assert!(manager.list().unwrap().is_empty());
    }

    #[test]
    fn reauthentication_reuses_the_existing_opaque_handle() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(MemoryCredentialStore::default());
        let manager = CredentialManager::new(store.clone());
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let first = manager
            .store_lichess_token("Felix".into(), "first-token".into())
            .unwrap()
            .account;
        let second = manager
            .store_lichess_token("felix".into(), "replacement-token".into())
            .unwrap();
        assert!(!second.durability_uncertain);
        assert_eq!(first, second.account);
        assert_eq!(manager.list().unwrap(), vec![first.clone()]);
        assert_eq!(
            store.get(&first.handle.key()).unwrap().as_deref(),
            Some("replacement-token")
        );
        assert!(
            !fs::read_to_string(temp.path().join("credentials").join(REGISTRY_FILE))
                .unwrap()
                .contains("replacement-token")
        );
    }

    #[cfg(unix)]
    #[test]
    fn registry_and_its_parent_are_private() {
        use std::os::unix::fs::PermissionsExt;
        let temp = tempfile::tempdir().unwrap();
        let directory = temp.path().join("credentials");
        let manager = CredentialManager::new(Arc::new(MemoryCredentialStore::default()));
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        assert_eq!(
            fs::metadata(&directory).unwrap().permissions().mode() & 0o777,
            0o700
        );
        assert_eq!(
            fs::metadata(directory.join(REGISTRY_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o600
        );
    }

    /// The configured release and development identifiers must produce their corresponding,
    /// disjoint credential-manager service names.
    #[test]
    fn keyring_service_is_derived_from_the_bundle_identifier() {
        assert_eq!(
            OsCredentialStore::new("com.chessriddle.studio").service,
            "com.chessriddle.studio.lichess"
        );
        assert_eq!(
            OsCredentialStore::new("com.chessriddle.studio.dev").service,
            "com.chessriddle.studio.dev.lichess"
        );
    }

    #[cfg(target_os = "linux")]
    fn session_decrypt_failure() -> keyring::Error {
        keyring::Error::PlatformFailure(Box::new(dbus_secret_service::Error::Crypto(
            "Unpad Error".into(),
        )))
    }

    /// What KWallet answered on 2026-12-04 when the session's public key was 127 bytes long.
    #[cfg(target_os = "linux")]
    fn session_key_refused() -> keyring::Error {
        keyring::Error::PlatformFailure(Box::new(dbus_secret_service::Error::Dbus(
            dbus::Error::new_custom(
                "org.freedesktop.DBus.Error.InvalidArgs",
                "Client public key size is invalid",
            ),
        )))
    }

    /// What KWallet answered on 2026-12-17 when it no longer held the call's session.
    #[cfg(target_os = "linux")]
    fn session_not_found() -> keyring::Error {
        keyring::Error::PlatformFailure(Box::new(dbus_secret_service::Error::Dbus(
            dbus::Error::new_custom(
                "org.freedesktop.DBus.Error.UnknownObject",
                "Can't find session /org/freedesktop/secrets/session/1279",
            ),
        )))
    }

    /// What a keyring answered on 2026-12-26 that was too busy at the start of the app.
    #[cfg(target_os = "linux")]
    fn no_reply() -> keyring::Error {
        keyring::Error::PlatformFailure(Box::new(dbus_secret_service::Error::Dbus(
            dbus::Error::new_custom(
                "org.freedesktop.DBus.Error.NoReply",
                "Did not receive a reply",
            ),
        )))
    }

    /// A keyring call that answers with the given outcomes in turn and counts its calls.
    fn scripted_call<T>(
        outcomes: Vec<keyring::Result<T>>,
    ) -> (
        impl FnMut() -> keyring::Result<T>,
        Arc<std::sync::atomic::AtomicUsize>,
    ) {
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = calls.clone();
        let mut outcomes = outcomes.into_iter();
        let call = move || {
            counter.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            outcomes
                .next()
                .expect("the call was made more often than scripted")
        };
        (call, calls)
    }

    fn call_count(calls: &Arc<std::sync::atomic::AtomicUsize>) -> usize {
        calls.load(std::sync::atomic::Ordering::SeqCst)
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_read_write_or_delete_that_failed_in_passing_is_made_again() {
        for failure in [
            session_decrypt_failure,
            session_key_refused,
            session_not_found,
            no_reply,
        ] {
            let (read, calls) = scripted_call(vec![Err(failure()), Ok("secret".to_string())]);
            assert_eq!(read_secret(read).unwrap().as_deref(), Some("secret"));
            assert_eq!(call_count(&calls), 2);

            let (write, calls) = scripted_call(vec![Err(failure()), Ok(())]);
            write_secret(write).unwrap();
            assert_eq!(call_count(&calls), 2);

            let (delete, calls) = scripted_call(vec![Err(failure()), Ok(())]);
            delete_secret(delete).unwrap();
            assert_eq!(call_count(&calls), 2);
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_second_session_failure_is_reported_without_a_third_call() {
        let (read, calls) = scripted_call::<String>(vec![
            Err(session_decrypt_failure()),
            Err(session_key_refused()),
        ]);
        let error = read_secret(read).unwrap_err();
        assert!(
            matches!(error, Error::CredentialFailure(ref text) if text.contains("Client public key size is invalid"))
        );
        assert_eq!(call_count(&calls), 2);

        let (write, calls) =
            scripted_call(vec![Err(session_key_refused()), Err(session_key_refused())]);
        assert!(matches!(
            write_secret(write),
            Err(Error::CredentialFailure(_))
        ));
        assert_eq!(call_count(&calls), 2);

        let (delete, calls) =
            scripted_call(vec![Err(session_key_refused()), Err(session_key_refused())]);
        assert!(matches!(
            delete_secret(delete),
            Err(Error::CredentialFailure(_))
        ));
        assert_eq!(call_count(&calls), 2);
    }

    #[test]
    fn successful_calls_and_absent_entries_are_made_once() {
        let (read, calls) = scripted_call(vec![Ok("secret".to_string())]);
        assert_eq!(read_secret(read).unwrap().as_deref(), Some("secret"));
        assert_eq!(call_count(&calls), 1);

        let (write, calls) = scripted_call(vec![Ok(())]);
        write_secret(write).unwrap();
        assert_eq!(call_count(&calls), 1);

        let (delete, calls) = scripted_call(vec![Ok(())]);
        delete_secret(delete).unwrap();
        assert_eq!(call_count(&calls), 1);

        let (read, calls) = scripted_call::<String>(vec![Err(keyring::Error::NoEntry)]);
        assert_eq!(read_secret(read).unwrap(), None);
        assert_eq!(call_count(&calls), 1);

        let (delete, calls) = scripted_call(vec![Err(keyring::Error::NoEntry)]);
        delete_secret(delete).unwrap();
        assert_eq!(call_count(&calls), 1);
    }

    #[test]
    fn other_keyring_failures_are_reported_after_one_call() {
        let (read, calls) =
            scripted_call::<String>(vec![Err(keyring::Error::NoStorageAccess("locked".into()))]);
        assert!(matches!(
            read_secret(read),
            Err(Error::CredentialFailure(_))
        ));
        assert_eq!(call_count(&calls), 1);

        #[cfg(target_os = "linux")]
        {
            let (write, calls) = scripted_call(vec![Err(keyring::Error::PlatformFailure(
                Box::new(dbus_secret_service::Error::Unavailable),
            ))]);
            assert!(matches!(
                write_secret(write),
                Err(Error::CredentialFailure(_))
            ));
            assert_eq!(call_count(&calls), 1);
        }
    }

    #[test]
    fn keyring_lockfile_includes_a_platform_backend() {
        let manifest = include_str!("../Cargo.toml");
        let lockfile = include_str!("../Cargo.lock");

        for feature in [
            "sync-secret-service",
            "crypto-rust",
            "apple-native",
            "windows-native",
        ] {
            assert!(
                manifest.contains(feature),
                "missing keyring feature {feature}"
            );
        }
        assert!(lockfile.contains("name = \"dbus-secret-service\""));
    }

    #[tokio::test]
    async fn async_store_methods_do_not_run_on_the_caller_thread() {
        let caller = std::thread::current().id();
        let store = Arc::new(ThreadRecordingStore::default());
        let manager = Arc::new(CredentialManager::new(store.clone()));
        let temp = tempfile::tempdir().unwrap();
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();

        let unknown = LichessAccountHandle::new();
        assert_eq!(manager.token_async(unknown).await.unwrap(), None);
        let account = manager
            .store_lichess_token_async("user".into(), "secret".into())
            .await
            .unwrap()
            .account;
        assert_eq!(
            manager
                .remove_async(account.handle)
                .await
                .unwrap()
                .and_then(|removal| removal.token),
            Some("secret".into()),
        );

        let observed = store.threads.lock().unwrap();
        assert!(!observed.is_empty());
        assert!(observed.iter().all(|thread| *thread != caller));
    }

    #[cfg(unix)]
    #[test]
    fn initialize_refuses_a_symlinked_credential_directory() {
        use std::os::unix::fs::symlink;

        let temp = tempfile::tempdir().unwrap();
        let target = temp.path().join("target");
        fs::create_dir(&target).unwrap();
        let link = temp.path().join("credentials");
        symlink(&target, &link).unwrap();
        let manager = CredentialManager::new(Arc::new(MemoryCredentialStore::default()));

        assert!(matches!(
            manager.initialize(&AppDataDir::for_test(temp.path())),
            Err(Error::CredentialFailure(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn initialize_refuses_a_symlinked_registry_file() {
        use std::os::unix::fs::symlink;

        let temp = tempfile::tempdir().unwrap();
        let directory = temp.path().join("credentials");
        fs::create_dir(&directory).unwrap();
        let target = temp.path().join("registry-target.json");
        fs::write(&target, r#"{"version":2,"accounts":{}}"#).unwrap();
        symlink(&target, directory.join(REGISTRY_FILE)).unwrap();
        let manager = CredentialManager::new(Arc::new(MemoryCredentialStore::default()));

        assert!(matches!(
            manager.initialize(&AppDataDir::for_test(temp.path())),
            Err(Error::CredentialFailure(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn open_private_registry_refuses_a_symlinked_registry_file() {
        use std::os::unix::fs::symlink;

        let temp = tempfile::tempdir().unwrap();
        let directory = ensure_app_owned_default_dir(
            &AppDataDir::for_test(temp.path()),
            AppOwnedDefaultRoot::Credentials,
        )
        .unwrap();
        let target = temp.path().join("registry-target.json");
        fs::write(&target, r#"{"version":2,"accounts":{}}"#).unwrap();
        symlink(&target, directory.path().join(REGISTRY_FILE)).unwrap();

        assert!(matches!(
            open_private_registry(&directory),
            Err(Error::Io(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn load_registry_enforces_private_mode() {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().unwrap();
        let directory = ensure_app_owned_default_dir(
            &AppDataDir::for_test(temp.path()),
            AppOwnedDefaultRoot::Credentials,
        )
        .unwrap();
        let registry_path = directory.path().join(REGISTRY_FILE);
        fs::write(&registry_path, br#"{"version":2,"accounts":{}}"#).unwrap();
        fs::set_permissions(&registry_path, fs::Permissions::from_mode(0o644)).unwrap();

        CredentialManager::default()
            .load_registry(&directory)
            .unwrap();

        assert_eq!(
            fs::metadata(registry_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    /// Every operation a failed store must refuse, with the number of keyring calls it made.
    async fn assert_unavailable(manager: &Arc<CredentialManager>, store: &CountingStore) {
        let calls = store.calls.load(std::sync::atomic::Ordering::Relaxed);
        let handle = LichessAccountHandle::new();
        assert!(matches!(manager.list(), Err(Error::CredentialFailure(_))));
        assert!(matches!(
            manager.token_async(handle.clone()).await,
            Err(Error::CredentialFailure(_))
        ));
        assert!(matches!(
            manager.store_lichess_token("user".into(), "secret".into()),
            Err(Error::CredentialFailure(_))
        ));
        assert!(matches!(
            manager.update(&handle, None, "secret"),
            Err(Error::CredentialFailure(_))
        ));
        assert!(matches!(
            manager.remove(&handle),
            Err(Error::CredentialFailure(_))
        ));
        assert!(matches!(
            manager.finish_interrupted(),
            Err(Error::CredentialFailure(_))
        ));
        assert!(matches!(
            manager.read_note("note"),
            Err(Error::CredentialFailure(_))
        ));
        assert!(matches!(
            manager.write_note("note", b"x"),
            Err(Error::CredentialFailure(_))
        ));
        assert_eq!(
            store.calls.load(std::sync::atomic::Ordering::Relaxed),
            calls
        );
    }

    /// A keyring that counts its reads, can fail the next one, and can keep one waiting.
    #[derive(Default)]
    struct LockedStore {
        inner: MemoryCredentialStore,
        reads: std::sync::atomic::AtomicUsize,
        refuse_next: AtomicBool,
        prompt: Mutex<Option<std::sync::mpsc::Receiver<()>>>,
        entered: tokio::sync::Notify,
    }

    impl CredentialStore for LockedStore {
        fn set(&self, key: &str, secret: &str) -> Result<(), Error> {
            self.inner.set(key, secret)
        }

        fn get(&self, key: &str) -> Result<Option<String>, Error> {
            self.reads.fetch_add(1, Ordering::Relaxed);
            let prompt = self.prompt.lock().unwrap().take();
            if let Some(prompt) = prompt {
                self.entered.notify_one();
                prompt.recv_timeout(Duration::from_secs(10)).unwrap();
            }
            if self.refuse_next.swap(false, Ordering::Relaxed) {
                return Err(Error::CredentialFailure("prompt dismissed".into()));
            }
            self.inner.get(key)
        }

        fn delete(&self, key: &str) -> Result<(), Error> {
            self.inner.delete(key)
        }
    }

    /// A start with one stored account, before anything asked the keyring.
    fn start_with_an_account(
        root: &AppDataDir,
    ) -> (
        Arc<LockedStore>,
        Arc<CredentialManager>,
        LichessAccountMetadata,
    ) {
        let store = Arc::new(LockedStore::default());
        let before = CredentialManager::new(store.clone());
        before.initialize(root).unwrap();
        let account = before
            .store_lichess_token("user".into(), "secret".into())
            .unwrap()
            .account;
        store.reads.store(0, Ordering::Relaxed);
        let manager = Arc::new(CredentialManager::new(store.clone()));
        manager.initialize(root).unwrap();
        (store, manager, account)
    }

    #[test]
    fn a_start_lists_an_account_without_a_keyring_call() {
        let temp = tempfile::tempdir().unwrap();
        let (store, manager, account) = start_with_an_account(&AppDataDir::for_test(temp.path()));
        manager.finish_interrupted().unwrap();
        assert_eq!(manager.list().unwrap(), vec![account]);
        assert_eq!(store.reads.load(Ordering::Relaxed), 0);
    }

    #[tokio::test]
    async fn a_failed_read_fails_only_that_call() {
        let temp = tempfile::tempdir().unwrap();
        let (store, manager, account) = start_with_an_account(&AppDataDir::for_test(temp.path()));
        store.refuse_next.store(true, Ordering::Relaxed);
        assert!(matches!(
            manager.lichess_token_async(account.handle.clone()).await,
            Err(Error::CredentialFailure(_))
        ));
        assert_eq!(
            manager
                .lichess_token_async(account.handle.clone())
                .await
                .unwrap(),
            "secret"
        );

        // A secret that is gone is no keyring failure: the account asks for a new sign-in.
        store.inner.delete(&account.handle.key()).unwrap();
        assert!(matches!(
            manager.lichess_token_async(account.handle.clone()).await,
            Err(Error::OAuthFailure(_))
        ));
        assert_eq!(manager.list().unwrap(), vec![account]);
    }

    #[tokio::test]
    async fn an_open_password_prompt_keeps_neither_the_list_nor_other_work_waiting() {
        let temp = tempfile::tempdir().unwrap();
        let (store, manager, account) = start_with_an_account(&AppDataDir::for_test(temp.path()));
        let (answer, prompt) = std::sync::mpsc::channel();
        *store.prompt.lock().unwrap() = Some(prompt);
        let mut reads = vec![tokio::spawn({
            let (manager, handle) = (manager.clone(), account.handle.clone());
            async move { manager.token_async(handle).await }
        })];
        store.entered.notified().await;
        for _ in 0..crate::infra::blocking::BLOCKING_GATEWAY_PERMITS {
            let (manager, handle) = (manager.clone(), account.handle.clone());
            reads.push(tokio::spawn(
                async move { manager.token_async(handle).await },
            ));
        }
        tokio::task::yield_now().await;

        let listing = {
            let manager = manager.clone();
            async move { BLOCKING_GATEWAY.spawn(move || manager.list()).await }
        };
        let listed = tokio::time::timeout(Duration::from_secs(5), listing)
            .await
            .expect("the list waits for the password prompt");
        assert_eq!(listed.unwrap(), vec![account]);
        assert_eq!(store.reads.load(Ordering::Relaxed), 1);

        answer.send(()).unwrap();
        for read in reads {
            assert_eq!(read.await.unwrap().unwrap().as_deref(), Some("secret"));
        }
    }

    #[tokio::test]
    async fn an_open_password_prompt_keeps_a_providers_list_and_installation_id_answering() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(LockedStore::default());
        let credentials = Arc::new(ChessRiddleCredentials::with_store(store.clone()));
        credentials
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let (account, _) = credentials
            .store("user".into(), "secret".into())
            .await
            .unwrap();
        let (answer, prompt) = std::sync::mpsc::channel();
        *store.prompt.lock().unwrap() = Some(prompt);
        let read = tokio::spawn({
            let (credentials, handle) = (credentials.clone(), account.handle.clone());
            async move { credentials.token(handle).await }
        });
        store.entered.notified().await;

        let (listed, id) = tokio::time::timeout(Duration::from_secs(5), async {
            (
                credentials.list().await.unwrap(),
                credentials.installation_id("installation").await.unwrap(),
            )
        })
        .await
        .expect("the password prompt keeps other answers waiting");
        assert_eq!(listed, vec![account]);
        assert_eq!(
            credentials.installation_id("installation").await.unwrap(),
            id
        );

        answer.send(()).unwrap();
        assert_eq!(read.await.unwrap().unwrap().as_deref(), Some("secret"));
    }

    #[test]
    fn a_dismissed_prompt_is_not_opened_again_by_the_next_reads() {
        let reads = RefusedReads::new();
        let calls = std::cell::Cell::new(0);
        let dismissed = || {
            calls.set(calls.get() + 1);
            Err(keyring::Error::NoStorageAccess("dismissed".into()))
        };
        assert!(reads.read(dismissed).is_err());
        assert!(reads.read(dismissed).is_err());
        assert_eq!(calls.get(), 1);

        // A write that unlocked the keyring ends the pause, and so does its time.
        reads.unlocked();
        assert!(reads.read(dismissed).is_err());
        assert_eq!(calls.get(), 2);
        *reads.0.lock().unwrap() = Instant::now().checked_sub(REFUSED_READ_PAUSE);
        assert_eq!(
            reads.read(|| Ok("secret".into())).unwrap().as_deref(),
            Some("secret")
        );
        // Another failure does not start a pause.
        assert!(reads
            .read(|| Err(keyring::Error::PlatformFailure("busy".into())))
            .is_err());
        assert!(reads
            .read(|| Err(keyring::Error::NoEntry))
            .unwrap()
            .is_none());
    }

    #[tokio::test]
    async fn a_credential_directory_that_cannot_be_created_leaves_the_store_unavailable() {
        let temp = tempfile::tempdir().unwrap();
        fs::write(temp.path().join("credentials"), b"not a directory").unwrap();
        let store = Arc::new(CountingStore::default());
        let manager = Arc::new(CredentialManager::new(store.clone()));

        assert!(manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .is_err());
        assert_unavailable(&manager, &store).await;
        assert_eq!(store.calls.load(std::sync::atomic::Ordering::Relaxed), 0);

        let chessriddle = Arc::new(ChessRiddleCredentials::with_store(store.clone()));
        assert!(chessriddle
            .initialize(&AppDataDir::for_test(temp.path()))
            .is_err());
        assert!(chessriddle.list().await.is_err());
        assert!(chessriddle
            .store("user".into(), "secret".into())
            .await
            .is_err());
        assert!(chessriddle.installation_id("installation").await.is_err());
        assert_eq!(store.calls.load(std::sync::atomic::Ordering::Relaxed), 0);
        assert_eq!(
            fs::read(temp.path().join("credentials")).unwrap(),
            b"not a directory"
        );
    }

    #[tokio::test]
    async fn an_unreadable_registry_leaves_the_store_unavailable_and_the_file_untouched() {
        let temp = tempfile::tempdir().unwrap();
        let root = AppDataDir::for_test(temp.path());
        let directory =
            ensure_app_owned_default_dir(&root, AppOwnedDefaultRoot::Credentials).unwrap();
        let registry_path = directory.path().join(REGISTRY_FILE);
        fs::write(&registry_path, b"{ not json").unwrap();
        let store = Arc::new(CountingStore::default());
        let manager = Arc::new(CredentialManager::new(store.clone()));

        assert!(manager.initialize(&root).is_err());
        assert_unavailable(&manager, &store).await;
        assert_eq!(store.calls.load(std::sync::atomic::Ordering::Relaxed), 0);
        assert_eq!(fs::read(&registry_path).unwrap(), b"{ not json");
    }

    #[tokio::test]
    async fn a_keyring_failure_keeps_the_tombstone_and_fails_only_that_call() {
        let temp = tempfile::tempdir().unwrap();
        let root = AppDataDir::for_test(temp.path());
        let directory =
            ensure_app_owned_default_dir(&root, AppOwnedDefaultRoot::Credentials).unwrap();
        let registry_path = directory.path().join(REGISTRY_FILE);
        let removed = LichessAccountMetadata {
            handle: LichessAccountHandle::new(),
            username: "removed".into(),
        };
        let tombstone = RegistryFile {
            version: REGISTRY_VERSION,
            accounts: BTreeMap::from([(
                removed.handle.0.clone(),
                AccountRecord::PendingDelete(removed.clone()),
            )]),
        };
        fs::write(&registry_path, serde_json::to_vec(&tombstone).unwrap()).unwrap();
        let keyring = Arc::new(MemoryCredentialStore::default());
        let key = CredentialProvider::Lichess.key(&removed.handle);
        keyring.set(&key, "orphaned-secret").unwrap();
        let failing = CredentialManager::new(Arc::new(FailStore {
            inner: MemoryCredentialStore::default(),
            fail_set: true,
            fail_delete: true,
        }));

        failing.initialize(&root).unwrap();
        assert!(matches!(
            failing.finish_interrupted(),
            Err(Error::CredentialFailure(_))
        ));
        // The store stays usable: the keyring may answer the next call.
        assert!(failing.list().unwrap().is_empty());
        failing.write_note("note", b"x").unwrap();
        assert_eq!(
            failing.read_note("note").unwrap().as_deref(),
            Some(&b"x"[..])
        );
        let kept: serde_json::Value =
            serde_json::from_slice(&fs::read(&registry_path).unwrap()).unwrap();
        assert_eq!(
            kept["accounts"][&removed.handle.0]["state"],
            serde_json::json!("pending_delete")
        );

        let next_start = CredentialManager::new(keyring.clone());
        next_start.initialize(&root).unwrap();
        next_start.finish_interrupted().unwrap();
        assert!(next_start.list().unwrap().is_empty());
        assert_eq!(keyring.get(&key).unwrap(), None);
        let reconciled: serde_json::Value =
            serde_json::from_slice(&fs::read(&registry_path).unwrap()).unwrap();
        assert_eq!(reconciled["accounts"], serde_json::json!({}));
    }

    #[cfg(unix)]
    #[test]
    fn initialize_rejects_a_registry_deleted_during_enforcement() {
        let temp = tempfile::tempdir().unwrap();
        let manager = CredentialManager::with_persistence(
            Arc::new(MemoryCredentialStore::default()),
            Arc::new(RegistryMutationAfterWrite::Delete),
        );

        assert!(matches!(
            manager.initialize(&AppDataDir::for_test(temp.path())),
            Err(Error::CredentialFailure(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn initialize_maps_a_registry_symlink_error_during_enforcement() {
        let temp = tempfile::tempdir().unwrap();
        let manager = CredentialManager::with_persistence(
            Arc::new(MemoryCredentialStore::default()),
            Arc::new(RegistryMutationAfterWrite::Symlink),
        );

        assert!(matches!(
            manager.initialize(&AppDataDir::for_test(temp.path())),
            Err(Error::CredentialFailure(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn open_private_registry_refuses_a_fifo_registry_file() {
        let temp = tempfile::tempdir().unwrap();
        let directory = ensure_app_owned_default_dir(
            &AppDataDir::for_test(temp.path()),
            AppOwnedDefaultRoot::Credentials,
        )
        .unwrap();
        let fifo = directory.path().join(REGISTRY_FILE);
        let status = std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap();
        assert!(status.success());
        let _fifo_endpoint = fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(&fifo)
            .unwrap();

        assert!(matches!(
            open_private_registry(&directory),
            Err(Error::InvalidInput(_))
        ));
    }

    #[cfg(unix)]
    #[test]
    fn retained_credential_directory_descriptor_is_used_after_rename() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::default());
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();

        let writes_before = persistence.writes();
        let renamed = detach_credentials(temp.path(), "credentials-renamed", true);

        let result = manager.store_lichess_token("user".into(), "secret".into());

        assert!(is_replaced_directory_error(&result));
        assert_eq!(store.set_count(), 0);
        assert_eq!(persistence.writes(), writes_before);
        assert!(manager.list().unwrap().is_empty());
        assert_eq!(
            fs::read_dir(temp.path().join("credentials"))
                .unwrap()
                .count(),
            0
        );
        assert_eq!(fs::read_dir(renamed).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn credential_add_refuses_a_renamed_directory_left_absent() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::default());
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let writes_before = persistence.writes();
        detach_credentials(temp.path(), "credentials-renamed", false);

        let result = manager.store_lichess_token("user".into(), "secret".into());

        assert!(is_replaced_directory_error(&result));
        assert_eq!(store.set_count(), 0);
        assert_eq!(persistence.writes(), writes_before);
        assert!(manager.list().unwrap().is_empty());
        assert!(!temp.path().join("credentials").exists());
    }

    #[cfg(unix)]
    #[test]
    fn credential_reauthentication_refuses_replaced_directory_without_changing_secret() {
        for recreate in [true, false] {
            let temp = tempfile::tempdir().unwrap();
            let store = Arc::new(RecordingStore::default());
            let persistence = Arc::new(RecordingPersistence::default());
            let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
            manager
                .initialize(&AppDataDir::for_test(temp.path()))
                .unwrap();
            let account = manager
                .store_lichess_token("user".into(), "existing-secret".into())
                .unwrap()
                .account;
            let sets_before = store.set_count();
            let writes_before = persistence.writes();
            detach_credentials(temp.path(), "credentials-renamed", recreate);

            let result = manager.store_lichess_token("USER".into(), "new-secret".into());

            assert!(is_replaced_directory_error(&result));
            assert_eq!(store.set_count(), sets_before);
            assert_eq!(persistence.writes(), writes_before);
            assert_eq!(
                store.inner.get(&account.handle.key()).unwrap().as_deref(),
                Some("existing-secret")
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn credential_add_refuses_an_unreadable_startup_location_before_writing() {
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(RecordingStore::default());
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();
        let writes_before = persistence.writes();
        let restore = PermissionRestore::new(temp.path());
        make_unreadable(temp.path());

        let result = manager.store_lichess_token("user".into(), "secret".into());
        drop(restore);

        assert!(is_replaced_directory_error(&result));
        assert_eq!(store.set_count(), 0);
        assert_eq!(persistence.writes(), writes_before);
    }

    #[cfg(unix)]
    #[test]
    fn replacement_during_successful_or_write_then_error_set_is_compensated_for_add_and_reauth() {
        for write_then_error in [false, true] {
            let temp = tempfile::tempdir().unwrap();
            let app_data = temp.path().to_path_buf();
            let store = Arc::new(RecordingStore::configured(write_then_error, false));
            let manager = CredentialManager::new(store.clone());
            manager
                .initialize(&AppDataDir::for_test(&app_data))
                .unwrap();
            store.set_on_set_hook(move || {
                detach_credentials(&app_data, "credentials-after-add-set", true);
            });

            let result = manager.store_lichess_token("user".into(), "secret".into());

            assert!(is_replaced_directory_error(&result));
            assert_eq!(store.set_count(), 1);
            assert_eq!(store.delete_count(), 1);
            assert_eq!(store.inner.get(&store.last_set_key()).unwrap(), None);
            assert!(manager.list().unwrap().is_empty());

            let temp = tempfile::tempdir().unwrap();
            let app_data = temp.path().to_path_buf();
            let store = Arc::new(RecordingStore::default());
            let manager = CredentialManager::new(store.clone());
            manager
                .initialize(&AppDataDir::for_test(&app_data))
                .unwrap();
            let account = manager
                .store_lichess_token("user".into(), "existing-secret".into())
                .unwrap()
                .account;
            store.set_write_then_error(write_then_error);
            store.set_on_set_hook(move || {
                detach_credentials(&app_data, "credentials-after-reauth-set", true);
            });

            let result = manager.store_lichess_token("USER".into(), "new-secret".into());

            assert!(is_replaced_directory_error(&result));
            assert_eq!(store.set_count(), 2);
            assert_eq!(store.delete_count(), 1);
            assert_eq!(store.inner.get(&account.handle.key()).unwrap(), None);
        }
    }

    #[cfg(unix)]
    #[test]
    fn replacement_before_successful_or_failing_active_write_is_compensated() {
        for fail_active_write in [false, true] {
            let temp = tempfile::tempdir().unwrap();
            let app_data = temp.path().to_path_buf();
            let store = Arc::new(RecordingStore::default());
            let persistence = Arc::new(RecordingPersistence::default());
            let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
            manager
                .initialize(&AppDataDir::for_test(&app_data))
                .unwrap();
            persistence.before_write(3, move |_| {
                detach_credentials(&app_data, "credentials-during-active-write", true);
            });
            if fail_active_write {
                persistence.fail_on(3);
            }

            let result = manager.store_lichess_token("user".into(), "secret".into());

            assert!(is_replaced_directory_error(&result));
            assert_eq!(persistence.writes(), 3);
            assert_eq!(store.set_count(), 1);
            assert_eq!(store.delete_count(), 1);
            assert_eq!(store.inner.get(&store.last_set_key()).unwrap(), None);
            assert!(manager.list().unwrap().is_empty());
        }
    }

    #[cfg(unix)]
    #[test]
    fn replacement_verification_error_after_set_is_compensated_for_add_and_reauth() {
        if unsafe { libc::geteuid() } == 0 {
            return;
        }
        for reauthenticate in [false, true] {
            let temp = tempfile::tempdir().unwrap();
            let app_data = temp.path().to_path_buf();
            let store = Arc::new(RecordingStore::default());
            let manager = CredentialManager::new(store.clone());
            manager
                .initialize(&AppDataDir::for_test(&app_data))
                .unwrap();
            let account = if reauthenticate {
                Some(
                    manager
                        .store_lichess_token("user".into(), "existing-secret".into())
                        .unwrap()
                        .account,
                )
            } else {
                None
            };
            let restore = PermissionRestore::new(&app_data);
            store.set_on_set_hook(move || make_unreadable(&app_data));

            let result = manager.store_lichess_token(
                if reauthenticate { "USER" } else { "user" }.into(),
                "new-secret".into(),
            );
            drop(restore);

            assert!(is_replaced_directory_error(&result));
            assert_eq!(store.delete_count(), 1);
            let key = account
                .as_ref()
                .map(|account| account.handle.key())
                .unwrap_or_else(|| store.last_set_key());
            assert_eq!(store.inner.get(&key).unwrap(), None);
        }
    }

    #[cfg(unix)]
    #[test]
    fn failed_compensating_delete_is_reconciled_from_startup_location_tombstone() {
        let temp = tempfile::tempdir().unwrap();
        let app_data = temp.path().to_path_buf();
        let store = Arc::new(RecordingStore::configured(false, true));
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        manager
            .initialize(&AppDataDir::for_test(&app_data))
            .unwrap();
        store.set_on_set_hook({
            let app_data = app_data.clone();
            move || {
                detach_credentials(&app_data, "credentials-before-tombstone", true);
            }
        });

        let result = manager.store_lichess_token("user".into(), "secret".into());

        assert!(is_replaced_directory_error(&result));
        assert_eq!(store.set_count(), 1);
        assert_eq!(store.delete_count(), 1);
        let key = store.last_set_key();
        assert_eq!(store.inner.get(&key).unwrap().as_deref(), Some("secret"));
        assert!(matches!(
            serde_json::from_slice::<RegistryFile>(
                &fs::read(app_data.join("credentials").join(REGISTRY_FILE)).unwrap()
            )
            .unwrap()
            .accounts
            .get(key.strip_prefix("lichess-account:").unwrap()),
            Some(AccountRecord::PendingDelete(_))
        ));

        let restart_store = Arc::new(MemoryCredentialStore::default());
        restart_store.set(&key, "secret").unwrap();
        let restarted = CredentialManager::new(restart_store.clone());
        restarted
            .initialize(&AppDataDir::for_test(&app_data))
            .unwrap();
        restarted.finish_interrupted().unwrap();
        assert_eq!(restart_store.get(&key).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn failed_compensating_delete_reacquires_a_missing_credential_leaf() {
        let temp = tempfile::tempdir().unwrap();
        let app_data = temp.path().to_path_buf();
        let store = Arc::new(RecordingStore::configured(false, true));
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence);
        manager
            .initialize(&AppDataDir::for_test(&app_data))
            .unwrap();
        store.set_on_set_hook({
            let app_data = app_data.clone();
            move || {
                detach_credentials(&app_data, "credentials-absent-before-tombstone", false);
            }
        });

        let result = manager.store_lichess_token("user".into(), "secret".into());

        assert!(is_replaced_directory_error(&result));
        assert_eq!(store.set_count(), 1);
        assert_eq!(store.delete_count(), 1);
        let key = store.last_set_key();
        assert_eq!(store.inner.get(&key).unwrap().as_deref(), Some("secret"));
        let registry: RegistryFile = serde_json::from_slice(
            &fs::read(app_data.join("credentials").join(REGISTRY_FILE)).unwrap(),
        )
        .unwrap();
        assert!(matches!(
            registry
                .accounts
                .get(key.strip_prefix("lichess-account:").unwrap()),
            Some(AccountRecord::PendingDelete(_))
        ));

        let restart_store = Arc::new(MemoryCredentialStore::default());
        restart_store.set(&key, "secret").unwrap();
        let restarted = CredentialManager::new(restart_store.clone());
        restarted
            .initialize(&AppDataDir::for_test(&app_data))
            .unwrap();
        restarted.finish_interrupted().unwrap();
        assert_eq!(restart_store.get(&key).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn failed_delete_and_tombstone_write_returns_recovery_required() {
        let temp = tempfile::tempdir().unwrap();
        let app_data = temp.path().to_path_buf();
        let store = Arc::new(RecordingStore::configured(false, true));
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        manager
            .initialize(&AppDataDir::for_test(&app_data))
            .unwrap();
        persistence.fail_on(4);
        store.set_on_set_hook({
            let app_data = app_data.clone();
            move || {
                detach_credentials(&app_data, "credentials-before-failed-tombstone", true);
            }
        });

        let result = manager.store_lichess_token("user".into(), "secret".into());

        assert!(matches!(result, Err(Error::CredentialRecoveryRequired)));
        assert_eq!(store.set_count(), 1);
        assert_eq!(store.delete_count(), 1);
        assert_eq!(persistence.writes(), 4, "the tombstone write was attempted");
    }

    #[cfg(unix)]
    #[test]
    fn failed_delete_and_regular_startup_leaf_returns_recovery_required_without_write() {
        let temp = tempfile::tempdir().unwrap();
        let app_data = temp.path().to_path_buf();
        let store = Arc::new(RecordingStore::configured(false, true));
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        manager
            .initialize(&AppDataDir::for_test(&app_data))
            .unwrap();
        store.set_on_set_hook({
            let app_data = app_data.clone();
            move || replace_credentials_with_file(&app_data, "credentials-before-file-leaf")
        });

        let result = manager.store_lichess_token("user".into(), "secret".into());

        assert!(matches!(result, Err(Error::CredentialRecoveryRequired)));
        assert_eq!(store.set_count(), 1);
        assert_eq!(store.delete_count(), 1);
        assert_eq!(
            persistence.writes(),
            3,
            "reacquire refused before a tombstone write"
        );
    }

    #[cfg(unix)]
    #[test]
    fn replaced_tombstone_directory_returns_recovery_required_after_write() {
        let temp = tempfile::tempdir().unwrap();
        let app_data = temp.path().to_path_buf();
        let store = Arc::new(RecordingStore::configured(false, true));
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        manager
            .initialize(&AppDataDir::for_test(&app_data))
            .unwrap();
        store.set_on_set_hook({
            let app_data = app_data.clone();
            move || {
                detach_credentials(&app_data, "credentials-before-postwrite-check", true);
            }
        });
        persistence.after_write(4, {
            let app_data = app_data.clone();
            move |_| {
                detach_credentials(&app_data, "credentials-after-tombstone-write", true);
            }
        });

        let result = manager.store_lichess_token("user".into(), "secret".into());

        assert!(matches!(result, Err(Error::CredentialRecoveryRequired)));
        assert_eq!(store.set_count(), 1);
        assert_eq!(store.delete_count(), 1);
        assert_eq!(persistence.writes(), 4, "the tombstone write was attempted");
        assert!(app_data
            .join("credentials-after-tombstone-write")
            .join(REGISTRY_FILE)
            .is_file());
    }

    #[cfg(unix)]
    #[test]
    fn uncertain_tombstone_is_left_for_fresh_startup_reconciliation() {
        let temp = tempfile::tempdir().unwrap();
        let app_data = temp.path().to_path_buf();
        let store = Arc::new(RecordingStore::configured(false, true));
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        manager
            .initialize(&AppDataDir::for_test(&app_data))
            .unwrap();
        persistence.return_uncertain_on(4);
        store.set_on_set_hook({
            let app_data = app_data.clone();
            move || {
                detach_credentials(&app_data, "credentials-before-uncertain-tombstone", true);
            }
        });

        let result = manager.store_lichess_token("user".into(), "secret".into());

        assert!(matches!(result, Err(Error::CredentialRecoveryRequired)));
        assert_eq!(store.set_count(), 1);
        assert_eq!(store.delete_count(), 1);
        assert_eq!(
            persistence.writes(),
            4,
            "the uncertain tombstone was committed"
        );
        let key = store.last_set_key();
        let restart_store = Arc::new(MemoryCredentialStore::default());
        restart_store.set(&key, "secret").unwrap();
        let restarted = CredentialManager::new(restart_store.clone());
        restarted
            .initialize(&AppDataDir::for_test(&app_data))
            .unwrap();
        restarted.finish_interrupted().unwrap();
        assert_eq!(restart_store.get(&key).unwrap(), None);
    }

    #[cfg(unix)]
    #[test]
    fn invalid_startup_registry_prevents_tombstone_write_and_requires_recovery() {
        let temp = tempfile::tempdir().unwrap();
        let app_data = temp.path().to_path_buf();
        let store = Arc::new(RecordingStore::configured(false, true));
        let persistence = Arc::new(RecordingPersistence::default());
        let manager = CredentialManager::with_persistence(store.clone(), persistence.clone());
        manager
            .initialize(&AppDataDir::for_test(&app_data))
            .unwrap();
        store.set_on_set_hook({
            let app_data = app_data.clone();
            move || {
                detach_credentials(&app_data, "credentials-before-invalid-registry", true);
                fs::write(
                    app_data.join("credentials").join(REGISTRY_FILE),
                    b"not json",
                )
                .unwrap();
            }
        });

        let result = manager.store_lichess_token("user".into(), "secret".into());

        assert!(matches!(result, Err(Error::CredentialRecoveryRequired)));
        assert_eq!(store.set_count(), 1);
        assert_eq!(store.delete_count(), 1);
        assert_eq!(
            persistence.writes(),
            3,
            "load failure prevented a tombstone write"
        );
    }

    #[cfg(unix)]
    #[test]
    fn pending_add_reconciliation_reacquires_the_registry_lock_without_deadlock() {
        let temp = tempfile::tempdir().unwrap();
        let credentials = temp.path().join("credentials");
        fs::create_dir(&credentials).unwrap();
        let account = LichessAccountMetadata {
            handle: LichessAccountHandle::new(),
            username: "user".into(),
        };
        fs::write(
            credentials.join(REGISTRY_FILE),
            serde_json::to_vec(&RegistryFile {
                version: REGISTRY_VERSION,
                accounts: BTreeMap::from([(
                    account.handle.0.clone(),
                    AccountRecord::PendingAdd(account.clone()),
                )]),
            })
            .unwrap(),
        )
        .unwrap();

        let manager = Arc::new(CredentialManager::new(Arc::new(
            MemoryCredentialStore::default(),
        )));
        let app_data_dir = AppDataDir::for_test(temp.path());
        let (result_tx, result_rx) = std::sync::mpsc::channel();
        let worker = Arc::clone(&manager);
        std::thread::spawn(move || {
            let result = worker
                .initialize(&app_data_dir)
                .and_then(|()| worker.finish_interrupted());
            result_tx.send(result).unwrap();
        });

        let result = result_rx
            .recv_timeout(std::time::Duration::from_secs(10))
            .expect("credential initialization deadlocked during reconciliation");
        assert!(
            result.is_ok(),
            "pending-add reconciliation failed: {result:?}"
        );

        let reloaded: RegistryFile =
            serde_json::from_slice(&fs::read(credentials.join(REGISTRY_FILE)).unwrap()).unwrap();
        assert!(!reloaded.accounts.contains_key(&account.handle.0));
    }

    /// Guessing a namespace would silently reach into the release's secrets, so the placeholder that
    /// stands in before the identifier is known must refuse rather than fall back.  Asserted on the
    /// message: the variant alone cannot be told apart from a keyring backend failure.
    #[test]
    fn unbound_store_refuses_every_operation() {
        let store = UnboundCredentialStore;
        for outcome in [
            store.set("lichess-account:x", "secret").err(),
            store.get("lichess-account:x").err(),
            store.delete("lichess-account:x").err(),
        ] {
            match outcome {
                Some(Error::CredentialFailure(message)) => {
                    assert!(
                        message.contains("before it was bound to an application identifier"),
                        "unexpected message: {message}"
                    );
                }
                other => panic!("expected a refusal, got {other:?}"),
            }
        }
    }

    #[test]
    fn invalid_and_absent_handles_do_not_reach_the_credential_store() {
        let invalid = LichessAccountMetadata {
            handle: LichessAccountHandle("not-a-uuid".into()),
            username: "invalid".into(),
        };
        let manager = CredentialManager {
            provider: CredentialProvider::Lichess,
            store: Arc::new(UnboundCredentialStore),
            persistence: Arc::new(AtomicRegistryPersistence),
            registry: Mutex::new(RegistryFile {
                version: REGISTRY_VERSION,
                accounts: BTreeMap::from([(
                    invalid.handle.0.clone(),
                    AccountRecord::Active(invalid.clone()),
                )]),
            }),
            active: Mutex::new(vec![invalid.clone()]),
            keyring_gateway: BlockingGateway::new(1),
            registry_dir: Mutex::new(None),
            unavailable: AtomicBool::new(false),
            given_up_tokens: Mutex::new(Vec::new()),
        };
        let absent = LichessAccountHandle("56d05779-a8d4-426b-97a6-a237a4b4d31d".into());

        assert_eq!(
            (
                manager.token(&invalid.handle).ok(),
                manager.remove(&invalid.handle).ok(),
                manager.remove(&absent).ok(),
                manager.list().unwrap(),
            ),
            (Some(None), Some(None), Some(None), vec![invalid],)
        );
    }

    #[test]
    fn poisoned_registry_rejects_operations_without_reaching_the_credential_store() {
        let store = Arc::new(CountingStore::default());
        let manager = CredentialManager::new(store.clone());
        poison(&manager.registry);

        let handle = LichessAccountHandle::new();
        assert!(matches!(
            manager.list(),
            Err(Error::CredentialRecoveryRequired)
        ));
        assert!(matches!(
            manager.token(&handle),
            Err(Error::CredentialRecoveryRequired)
        ));
        assert!(matches!(
            manager.store_lichess_token("user".into(), "secret".into()),
            Err(Error::CredentialRecoveryRequired)
        ));
        assert!(matches!(
            manager.remove(&handle),
            Err(Error::CredentialRecoveryRequired)
        ));
        assert_eq!(store.calls.load(std::sync::atomic::Ordering::Relaxed), 0);
    }

    #[tokio::test]
    async fn poisoned_registry_rejects_async_token_reads() {
        let store = Arc::new(CountingStore::default());
        let manager = Arc::new(CredentialManager::new(store.clone()));
        poison(&manager.registry);

        assert!(matches!(
            manager.token_async(LichessAccountHandle::new()).await,
            Err(Error::CredentialRecoveryRequired)
        ));
        assert_eq!(store.calls.load(std::sync::atomic::Ordering::Relaxed), 0);
    }

    #[tokio::test]
    async fn optional_lichess_token_async_resolves_anonymous_stored_and_missing_handles() {
        let temp = tempfile::tempdir().unwrap();
        let manager = Arc::new(CredentialManager::new(Arc::new(
            MemoryCredentialStore::default(),
        )));
        manager
            .initialize(&AppDataDir::for_test(temp.path()))
            .unwrap();

        assert_eq!(
            manager.optional_lichess_token_async(None).await.unwrap(),
            None
        );

        let stored = manager
            .store_lichess_token("player".into(), "disposable-token".into())
            .unwrap()
            .account;
        assert_eq!(
            manager
                .optional_lichess_token_async(Some(stored.handle))
                .await
                .unwrap(),
            Some("disposable-token".into())
        );

        let missing = manager
            .optional_lichess_token_async(Some(LichessAccountHandle::new()))
            .await
            .unwrap_err();
        assert!(matches!(missing, Error::OAuthFailure(_)));
    }

    #[test]
    fn poisoned_registry_dir_rejects_mutations_without_reaching_the_credential_store() {
        let store = Arc::new(CountingStore::default());
        let manager = CredentialManager::new(store.clone());
        let account = LichessAccountMetadata {
            handle: LichessAccountHandle::new(),
            username: "user".into(),
        };
        manager.registry.lock().unwrap().accounts.insert(
            account.handle.0.clone(),
            AccountRecord::Active(account.clone()),
        );
        poison(&manager.registry_dir);

        assert!(matches!(
            manager.store_lichess_token("other".into(), "secret".into()),
            Err(Error::CredentialRecoveryRequired)
        ));
        assert!(matches!(
            manager.remove(&account.handle),
            Err(Error::CredentialRecoveryRequired)
        ));
        assert_eq!(store.calls.load(std::sync::atomic::Ordering::Relaxed), 0);
    }

    #[cfg(unix)]
    #[test]
    fn registry_version_migration_and_pathless_persistence_are_explicit() {
        let manager = CredentialManager::default();
        let current = RegistryFile {
            version: REGISTRY_VERSION,
            accounts: BTreeMap::new(),
        };
        let outdated = RegistryFile {
            version: REGISTRY_VERSION - 1,
            accounts: BTreeMap::new(),
        };
        let temp = tempfile::tempdir().unwrap();
        let directory = ensure_app_owned_default_dir(
            &AppDataDir::for_test(temp.path()),
            AppOwnedDefaultRoot::Credentials,
        )
        .unwrap();
        let legacy_path = directory.path().join(REGISTRY_FILE);
        let legacy = LichessAccountMetadata {
            handle: LichessAccountHandle("56d05779-a8d4-426b-97a6-a237a4b4d31d".into()),
            username: "Felix".into(),
        };
        let write = fs::write(
            &legacy_path,
            r#"{"version":1,"accounts":[{"handle":"56d05779-a8d4-426b-97a6-a237a4b4d31d","username":"Felix"}]}"#,
        );
        let migrated = manager.load_registry(&directory).ok().map(|registry| {
            (
                registry.version,
                registry
                    .accounts
                    .values()
                    .map(|record| record.metadata().clone())
                    .collect::<Vec<_>>(),
            )
        });

        assert_eq!(
            (
                manager.validate_registry(&outdated).is_err(),
                manager.persist_locked(&current).ok(),
                write.is_ok(),
                migrated,
            ),
            (
                true,
                Some(RegistryCommit::Durable),
                true,
                Some((REGISTRY_VERSION, vec![legacy])),
            )
        );
    }
}
