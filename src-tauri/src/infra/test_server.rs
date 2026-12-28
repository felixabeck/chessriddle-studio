//! Test doubles: a loopback HTTP server that plays the remote side, also for the ChessRiddle account
//! and OAuth tests, and a keyring that can be made to fail.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

use axum::Router;
use tokio::sync::oneshot;

use crate::{
    credentials::{CredentialStore, MemoryCredentialStore},
    error::Error,
};

/// A keyring whose reads can be made to fail, as when the secret service does not answer, and
/// that can be made to refuse writes and deletes.
#[derive(Default)]
pub struct FaultyStore {
    inner: MemoryCredentialStore,
    pub silent: AtomicBool,
    pub refuse_writes: AtomicBool,
    pub refuse_next_write: AtomicBool,
    /// How many writes were refused.
    pub refused_writes: AtomicUsize,
    pub refuse_deletes: AtomicBool,
}

impl CredentialStore for FaultyStore {
    fn set(&self, key: &str, secret: &str) -> Result<(), Error> {
        let refused_next = self.refuse_next_write.swap(false, Ordering::SeqCst);
        if refused_next || self.refuse_writes.load(Ordering::SeqCst) {
            self.refused_writes.fetch_add(1, Ordering::SeqCst);
            return Err(Error::CredentialRecoveryRequired);
        }
        self.inner.set(key, secret)
    }
    fn get(&self, key: &str) -> Result<Option<String>, Error> {
        if self.silent.load(Ordering::SeqCst) {
            return Err(Error::CredentialRecoveryRequired);
        }
        self.inner.get(key)
    }
    fn delete(&self, key: &str) -> Result<(), Error> {
        if self.refuse_deletes.load(Ordering::SeqCst) {
            return Err(Error::CredentialRecoveryRequired);
        }
        self.inner.delete(key)
    }
}

/// An address nobody answers. A port that was free a moment ago is no substitute: another test's
/// server may take it. The system never hands out port 1.
pub const UNREACHABLE_ORIGIN: &str = "http://127.0.0.1:1";

pub struct TestServer {
    origin: String,
    shutdown: Option<oneshot::Sender<()>>,
}

impl TestServer {
    /// `http://127.0.0.1:<port>` followed by `path`.
    pub fn url(&self, path: &str) -> String {
        format!("{}{path}", self.origin)
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
    }
}

/// Serves `router` on an OS-chosen loopback port until the returned handle is dropped.
///
/// The drop only signals the shutdown, and nothing may wait for its end without a bound: hyper 0.14
/// keeps a connection that never carried a request open through a graceful shutdown, and an HTTP
/// client that is still alive can hold one in its pool for good (f-20261218-08).
pub fn serve(router: Router) -> TestServer {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("loopback port");
    listener
        .set_nonblocking(true)
        .expect("non-blocking listener");
    let origin = format!("http://{}", listener.local_addr().expect("local address"));
    let (shutdown, stopped) = oneshot::channel::<()>();
    let server = axum::Server::from_tcp(listener)
        .expect("test server")
        .serve(router.into_make_service())
        .with_graceful_shutdown(async move {
            let _ = stopped.await;
        });
    tokio::spawn(async move {
        let _ = server.await;
    });
    TestServer {
        origin,
        shutdown: Some(shutdown),
    }
}
