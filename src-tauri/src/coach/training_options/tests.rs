use super::*;
use crate::{
    chessriddle_training::TrainingMode,
    coach::personal::PersonalActivitySource,
    credentials::{ChessRiddleCredentials, CredentialStore, MemoryCredentialStore},
    error::Error,
    infra::path_authority::AppDataDir,
};

/// A credential store whose reads wait until the test lets them go, so the account's owner stays
/// busy with its first request.
struct HeldStore {
    release: std::sync::Mutex<std::sync::mpsc::Receiver<()>>,
}

impl CredentialStore for HeldStore {
    fn set(&self, _: &str, _: &str) -> Result<(), Error> {
        Ok(())
    }
    fn get(&self, _: &str) -> Result<Option<String>, Error> {
        // Ends when the test drops its sender.
        let _ = self.release.lock().unwrap().recv();
        Ok(Some("token".into()))
    }
    fn delete(&self, _: &str) -> Result<(), Error> {
        Ok(())
    }
}

/// A credential store that cannot be read, as a locked keyring.
struct UnreadableStore;

impl CredentialStore for UnreadableStore {
    fn set(&self, _: &str, _: &str) -> Result<(), Error> {
        Ok(())
    }
    fn get(&self, _: &str) -> Result<Option<String>, Error> {
        Err(Error::CredentialRecoveryRequired)
    }
    fn delete(&self, _: &str) -> Result<(), Error> {
        Ok(())
    }
}

/// No request leaves: asking whether an account is connected reads the keyring only.
pub(crate) async fn account(
    store: Arc<dyn CredentialStore>,
    connected: bool,
) -> (tempfile::TempDir, Arc<OnceLock<AccountOwner>>) {
    account_at("http://127.0.0.1:9", store, connected).await
}

/// An account whose server is at `origin`.
pub(crate) async fn account_at(
    origin: &str,
    store: Arc<dyn CredentialStore>,
    connected: bool,
) -> (tempfile::TempDir, Arc<OnceLock<AccountOwner>>) {
    let dir = tempfile::tempdir().unwrap();
    let credentials = Arc::new(ChessRiddleCredentials::with_store(store));
    let (manager, app_data) = (Arc::clone(&credentials), AppDataDir::for_test(dir.path()));
    tokio::task::spawn_blocking(move || manager.initialize(&app_data))
        .await
        .unwrap()
        .unwrap();
    if connected {
        credentials
            .store("Solver".into(), "secret-token".into())
            .await
            .unwrap();
    }
    let http = reqwest::Client::builder().no_proxy().build().unwrap();
    let owner = AccountOwner::start_for_test(credentials, origin, http);
    (dir, Arc::new(OnceLock::from(owner)))
}

fn call(name: &str) -> ToolCall {
    ToolCall {
        id: "call-1".into(),
        name: name.into(),
        arguments: "{}".into(),
        extra_content: None,
    }
}

async fn read(
    account: Option<Arc<OnceLock<AccountOwner>>>,
    cancellation: CancellationToken,
) -> (Result<String, CoachError>, Vec<PersonalActivitySource>) {
    let tool = TrainingOptionsTool::new(account, "turn-1".into(), cancellation);
    let mut seen = Vec::new();
    let result = tool
        .execute(&call(TRAINING_OPTIONS), &mut |activity| {
            seen.push(activity.source);
        })
        .await
        .expect("the tool answers its own call");
    (result, seen)
}

#[tokio::test]
async fn it_says_whether_an_account_is_connected_and_nothing_else_of_it() {
    for (connected, line) in [
        (
            true,
            "\nChessRiddle account: connected. Do not suggest connecting it.\n",
        ),
        (false, "\nChessRiddle account: not connected.\n"),
    ] {
        let (_dir, owner) = account(Arc::new(MemoryCredentialStore::default()), connected).await;
        let (result, seen) = read(Some(owner), CancellationToken::new()).await;
        let text = result.unwrap();
        assert!(text.contains(line), "{text}");
        assert!(!text.contains("Solver") && !text.contains("secret-token"));
        assert!(text.contains("### Offline databases"));
        assert_eq!(seen, [PersonalActivitySource::ReadingTrainingOptions]);
    }
}

#[tokio::test]
async fn an_unknown_account_state_still_gives_the_options() {
    let (_dir, unreadable) = account(Arc::new(UnreadableStore), true).await;
    for owner in [None, Some(Arc::new(OnceLock::new())), Some(unreadable)] {
        let (result, _) = read(owner, CancellationToken::new()).await;
        let text = result.unwrap();
        assert!(
            text.contains("not known whether one is connected. Ask before you suggest"),
            "{text}"
        );
        assert!(text.contains("### ChessRiddle"));
    }
}

/// The clock is paused, so the wait ends as soon as nothing else can run.
#[tokio::test]
async fn a_busy_account_does_not_hold_the_options_back() {
    let (release, held) = std::sync::mpsc::channel();
    let store = HeldStore {
        release: std::sync::Mutex::new(held),
    };
    let (_dir, owner) = account(Arc::new(store), true).await;
    tokio::time::pause();
    let (result, _) = read(Some(owner), CancellationToken::new()).await;
    assert!(result
        .unwrap()
        .contains("not known whether one is connected"));
    drop(release);
}

#[tokio::test]
async fn a_cancelled_turn_ends_and_other_tools_are_left_alone() {
    let cancelled = CancellationToken::new();
    cancelled.cancel();
    let (result, _) = read(None, cancelled).await;
    assert_eq!(result, Err(CoachError::Cancelled));

    let tool = TrainingOptionsTool::new(None, "turn-1".into(), CancellationToken::new());
    let other = tool.execute(&call("practice_sessions"), &mut |_| {}).await;
    assert!(other.is_none());
}

/// A mode added to Studio must be explained here too. The match makes the compiler point here;
/// the new mode then also goes into the list below.
#[test]
fn the_options_name_every_chessriddle_mode_of_studio() {
    let name = |mode| match mode {
        TrainingMode::Tactic => "Tactics",
        TrainingMode::Positional => "Positional",
        TrainingMode::Mixed => "Mixed",
        TrainingMode::PreMoves => "Pre-moves",
        TrainingMode::Pieceless => "Pieceless",
        TrainingMode::OpeningBlunder => "Opening blunder",
        TrainingMode::Evaluation => "Evaluation",
        TrainingMode::Conversion => "Conversion",
        TrainingMode::Resistance => "Resistance",
    };
    for mode in [
        TrainingMode::Tactic,
        TrainingMode::Positional,
        TrainingMode::Mixed,
        TrainingMode::PreMoves,
        TrainingMode::Pieceless,
        TrainingMode::OpeningBlunder,
        TrainingMode::Evaluation,
        TrainingMode::Conversion,
        TrainingMode::Resistance,
    ] {
        let entry = format!("\n  - {}: ", name(mode));
        assert!(OPTIONS.contains(&entry), "missing: {entry}");
    }
    // The mistakes are a source of their own, not a mode.
    assert!(OPTIONS.contains("\n  - Mistakes: "));
}

/// What keeps the Coach honest about ChessRiddle: the free way beside it, its limit, and what
/// costs money.
#[test]
fn the_options_say_what_is_free_and_what_is_not() {
    for fact in [
        "no account and no internet connection, and no daily limit",
        "A free account has a daily puzzle limit; the paid plan, Gold, has none.",
        "Needs Gold on the website: Riddle Streak,",
        "Only on the website, not in Studio: Riddle Streak",
        "For prices and the exact limits send the player to chessriddle.com; you do not know them.",
        "## Training sessions\n",
        "## Coordinates\n",
        "## Outside Studio",
    ] {
        assert!(OPTIONS.contains(fact), "missing: {fact}");
    }
}

/// Small enough to be kept whole for the next question (`lookup_record.rs`).
#[test]
fn the_options_fit_a_kept_result() {
    let result = bound_tool_result(
        "training_options_result",
        &format!("{}\n\n{OPTIONS}", account_line(None)),
    );
    assert!(result.len() <= crate::coach::lookup_record::MAX_KEPT_RESULT_BYTES);
}
