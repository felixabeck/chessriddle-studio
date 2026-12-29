use super::*;
#[cfg(unix)]
use crate::coach::sqlite_store::test_support::UnreadableFile;
use crate::infra::path_authority::AppDataDir;

const T0: f64 = 1_798_500_000_000.0;
const START: &str = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
const AFTER_E4: &str = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -";
const AFTER_D4: &str = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq -";

fn store_in(dir: &tempfile::TempDir, max_positions: i64) -> RepertoireCheckStore {
    RepertoireCheckStore::for_test(AppDataDir::for_test(dir.path()), max_positions)
}

fn store() -> (RepertoireCheckStore, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    (store_in(&dir, MAX_POSITIONS), dir)
}

fn answer(position: &str, asked_at: f64, moves: &[(&str, i32)]) -> ChessDbAnswer {
    ChessDbAnswer {
        position: position.into(),
        asked_at,
        moves: moves
            .iter()
            .map(|(uci, score)| ChessDbMove {
                uci: (*uci).into(),
                score: *score,
            })
            .collect(),
    }
}

fn keys(positions: &[&str]) -> Vec<String> {
    positions.iter().map(|key| (*key).to_owned()).collect()
}

#[tokio::test]
async fn an_answer_is_read_back_replaced_and_kept_over_a_restart() {
    let (store, dir) = store();
    let known = answer(START, T0, &[("e2e4", 1), ("g2g4", -120)]);
    let unknown = answer(AFTER_E4, T0 + 1.0, &[]);
    store.write(known.clone()).await.unwrap();
    store.write(unknown.clone()).await.unwrap();
    // The order asked for, without the position never asked.
    assert_eq!(
        store
            .read(keys(&[AFTER_E4, AFTER_D4, START]))
            .await
            .unwrap(),
        [unknown.clone(), known]
    );

    let newer = answer(START, T0 + 2.0, &[("d2d4", 3)]);
    store.write(newer.clone()).await.unwrap();
    store.shutdown().await;
    let store = store_in(&dir, MAX_POSITIONS);
    assert_eq!(
        store.read(keys(&[START, AFTER_E4])).await.unwrap(),
        [newer, unknown]
    );
}

#[tokio::test]
async fn the_oldest_answer_goes_when_one_more_than_the_bound_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let store = store_in(&dir, 2);
    store.write(answer(START, T0 + 5.0, &[])).await.unwrap();
    store.write(answer(AFTER_E4, T0, &[])).await.unwrap();
    // Asking the oldest again keeps it.
    store.write(answer(AFTER_E4, T0 + 9.0, &[])).await.unwrap();
    store.write(answer(AFTER_D4, T0 + 7.0, &[])).await.unwrap();
    let left = store
        .read(keys(&[START, AFTER_E4, AFTER_D4]))
        .await
        .unwrap();
    assert_eq!(
        left.iter().map(|a| a.position.as_str()).collect::<Vec<_>>(),
        [AFTER_E4, AFTER_D4]
    );
}

#[tokio::test]
async fn invalid_input_is_refused_and_stores_nothing() {
    let (store, _dir) = store();
    let too_many: Vec<(&str, i32)> = vec![("e2e4", 0); MAX_MOVES + 1];
    for refused in [
        answer("", T0, &[]),
        answer(&"x".repeat(MAX_KEY_BYTES + 1), T0, &[]),
        answer("a\nb", T0, &[]),
        answer(START, f64::NAN, &[]),
        answer(START, T0, &too_many),
        answer(START, T0, &[("e2", 0)]),
        answer(START, T0, &[("e2e4e5", 0)]),
        answer(START, T0, &[("e2 4", 0)]),
    ] {
        assert_eq!(
            store.write(refused).await,
            Err(RepertoireCheckError::InvalidInput)
        );
    }
    assert!(store.read(keys(&[START])).await.unwrap().is_empty());
    for refused in [vec![START.into(); MAX_KEYS_PER_READ + 1], keys(&["a\nb"])] {
        assert_eq!(
            store.read(refused).await,
            Err(RepertoireCheckError::InvalidInput)
        );
    }
}

fn store_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("coach").join(STORE_FILE_NAME)
}

#[tokio::test]
async fn an_answer_that_cannot_be_read_is_left_out_beside_the_others() {
    let (store, dir) = store();
    let kept = answer(AFTER_E4, T0, &[("e7e5", 0)]);
    store.write(answer(START, T0, &[])).await.unwrap();
    store.write(kept.clone()).await.unwrap();
    store.shutdown().await;
    rusqlite::Connection::open(store_path(&dir))
        .unwrap()
        .execute(
            "UPDATE ChessDbAnswers SET Moves = '[{' WHERE Position = ?1",
            [START],
        )
        .unwrap();
    let store = store_in(&dir, MAX_POSITIONS);
    assert_eq!(store.read(keys(&[START, AFTER_E4])).await.unwrap(), [kept]);
}

#[tokio::test]
async fn a_newer_store_is_left_untouched_and_a_damaged_one_is_created_again() {
    let dir = tempfile::tempdir().unwrap();
    let path = store_path(&dir);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch(&format!(
            "CREATE TABLE ChessDbAnswers (Position TEXT); PRAGMA user_version = {};",
            SCHEMA_VERSION + 1
        ))
        .unwrap();
    let before = std::fs::read(&path).unwrap();
    let store = store_in(&dir, MAX_POSITIONS);
    assert_eq!(
        store.read(keys(&[START])).await,
        Err(RepertoireCheckError::Unavailable)
    );
    assert_eq!(std::fs::read(&path).unwrap(), before);

    std::fs::write(&path, b"this is not a database at all, only some bytes").unwrap();
    let store = store_in(&dir, MAX_POSITIONS);
    store.write(answer(START, T0, &[])).await.unwrap();
    assert_eq!(store.read(keys(&[START])).await.unwrap().len(), 1);
}

#[cfg(unix)]
#[tokio::test]
async fn a_store_that_cannot_be_opened_is_left_untouched() {
    let (store, dir) = store();
    store.write(answer(START, T0, &[])).await.unwrap();
    store.shutdown().await;
    let path = store_path(&dir);
    let before = std::fs::read(&path).unwrap();
    let Some(unreadable) = UnreadableFile::new(&path) else {
        return;
    };
    assert_eq!(
        store_in(&dir, MAX_POSITIONS).read(keys(&[START])).await,
        Err(RepertoireCheckError::Unavailable)
    );
    drop(unreadable);
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

#[test]
fn errors_cross_the_boundary_in_their_closed_camel_case_form() {
    for (error, wire) in [
        (RepertoireCheckError::Unavailable, "unavailable"),
        (RepertoireCheckError::InvalidInput, "invalidInput"),
        (RepertoireCheckError::Storage, "storage"),
        (RepertoireCheckError::Cancelled, "cancelled"),
    ] {
        assert_eq!(serde_json::to_value(error).unwrap(), wire);
    }
}
