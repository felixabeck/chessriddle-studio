use std::sync::Arc;

use super::*;
#[cfg(unix)]
use crate::coach::sqlite_store::test_support::UnreadableFile;
use crate::infra::path_authority::AppDataDir;

const T0: f64 = 1_765_620_000_000.0;
const ID_A: &str = "0b7c2f8e-4a1d-4c3e-9f00-1a2b3c4d5e6f";
const ID_B: &str = "1c8d3a9f-5b2e-4d4f-8a11-2b3c4d5e6f70";

fn store() -> (Arc<SavedConversationStore>, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let store = SavedConversationStore::for_test(AppDataDir::for_test(dir.path()));
    (store, dir)
}

fn summary(id: &str, title: &str, created: f64, updated: f64) -> SavedConversationSummary {
    SavedConversationSummary {
        id: id.into(),
        title: title.into(),
        created_at: created,
        updated_at: updated,
        messages: 2,
    }
}

fn body(id: &str) -> String {
    format!(r#"{{"version":1,"id":"{id}","messages":[]}}"#)
}

#[tokio::test]
async fn a_saved_conversation_is_listed_newest_first_read_back_and_replaced_under_its_id() {
    let (store, _dir) = store();
    save_conversation(&store, summary(ID_A, "First question", T0, T0), body(ID_A))
        .await
        .unwrap();
    save_conversation(
        &store,
        summary(ID_B, "Second question", T0 + 10.0, T0 + 10.0),
        body(ID_B),
    )
    .await
    .unwrap();
    let listed = store.list().await.unwrap();
    assert_eq!(
        listed.iter().map(|s| s.id.as_str()).collect::<Vec<_>>(),
        [ID_B, ID_A]
    );
    assert_eq!(
        read_conversation(&store, ID_A.into()).await.unwrap(),
        body(ID_A)
    );

    // A later save of A replaces its body and title, keeps its first creation time and moves it
    // to the top.
    let changed = r#"{"version":1,"messages":[1]}"#.to_owned();
    save_conversation(
        &store,
        summary(ID_A, "First question, changed", T0 + 5.0, T0 + 20.0),
        changed.clone(),
    )
    .await
    .unwrap();
    let listed = store.list().await.unwrap();
    assert_eq!(listed[0].id, ID_A);
    assert_eq!(listed[0].title, "First question, changed");
    assert_eq!(listed[0].created_at, T0);
    assert_eq!(listed[0].updated_at, T0 + 20.0);
    assert_eq!(listed.len(), 2);
    assert_eq!(
        read_conversation(&store, ID_A.into()).await.unwrap(),
        changed
    );
}

#[tokio::test]
async fn a_name_survives_later_saves_keeps_the_order_and_can_be_taken_away() {
    let (store, _dir) = store();
    for (id, at) in [(ID_A, T0), (ID_B, T0 + 10.0)] {
        save_conversation(&store, summary(id, "Question", at, at), body(id))
            .await
            .unwrap();
    }
    rename_conversation(&store, ID_A.into(), Some("Rook endings".into()))
        .await
        .unwrap();
    let listed = store.list().await.unwrap();
    assert_eq!(
        listed
            .iter()
            .map(|s| (s.id.as_str(), s.name.as_deref()))
            .collect::<Vec<_>>(),
        [(ID_B, None), (ID_A, Some("Rook endings"))]
    );
    assert_eq!(listed[1].title, "Question");
    assert_eq!(listed[1].updated_at, T0);

    save_conversation(
        &store,
        summary(ID_A, "Question, changed", T0, T0 + 20.0),
        body(ID_A),
    )
    .await
    .unwrap();
    let listed = store.list().await.unwrap();
    assert_eq!(listed[0].name.as_deref(), Some("Rook endings"));
    assert_eq!(listed[0].title, "Question, changed");

    rename_conversation(&store, ID_A.into(), None)
        .await
        .unwrap();
    assert_eq!(store.list().await.unwrap()[0].name, None);
}

#[tokio::test]
async fn a_rename_refuses_an_invalid_name_and_an_unknown_conversation() {
    let (store, _dir) = store();
    save_conversation(&store, summary(ID_A, "Q", T0, T0), body(ID_A))
        .await
        .unwrap();
    for (id, name) in [
        (ID_A, "  ".to_owned()),
        (ID_A, "a\u{7}b".to_owned()),
        (ID_A, "x".repeat(MAX_TITLE_CHARS + 1)),
        ("nope", "Name".to_owned()),
    ] {
        assert_eq!(
            rename_conversation(&store, id.into(), Some(name)).await,
            Err(SavedConversationError::InvalidInput)
        );
    }
    assert_eq!(
        rename_conversation(&store, ID_B.into(), Some("Name".into())).await,
        Err(SavedConversationError::NotFound)
    );
    assert_eq!(store.list().await.unwrap()[0].name, None);
}

#[tokio::test]
async fn a_store_from_before_names_keeps_its_conversations_and_takes_names() {
    let dir = tempfile::tempdir().unwrap();
    let path = store_path(&dir);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    // The schema Studio wrote until 2026-12-16.
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch(&format!(
            "CREATE TABLE Conversations (Id TEXT PRIMARY KEY NOT NULL, Title TEXT NOT NULL, \
             CreatedAt INTEGER NOT NULL, UpdatedAt INTEGER NOT NULL, Messages INTEGER NOT NULL, \
             Body TEXT NOT NULL); \
             INSERT INTO Conversations VALUES ('{ID_A}', 'Kept', 1, 2, 2, '{{}}'); \
             PRAGMA user_version = 1;"
        ))
        .unwrap();
    // Opened twice: the column is added once.
    for _ in 0..2 {
        let store = SavedConversationStore::for_test(AppDataDir::for_test(dir.path()));
        let listed = store.list().await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].title, "Kept");
        rename_conversation(&store, ID_A.into(), Some("Mine".into()))
            .await
            .unwrap();
        assert_eq!(store.list().await.unwrap()[0].name.as_deref(), Some("Mine"));
    }
}

#[tokio::test]
async fn a_delete_is_idempotent_and_an_unknown_id_reads_as_not_found() {
    let (store, _dir) = store();
    save_conversation(&store, summary(ID_A, "Q", T0, T0), body(ID_A))
        .await
        .unwrap();
    assert_eq!(delete_conversation(&store, ID_A.into()).await, Ok(true));
    assert_eq!(delete_conversation(&store, ID_A.into()).await, Ok(false));
    assert_eq!(
        read_conversation(&store, ID_A.into()).await,
        Err(SavedConversationError::NotFound)
    );
    assert!(store.list().await.unwrap().is_empty());
}

#[tokio::test]
async fn the_oldest_conversation_goes_when_one_more_than_the_bound_is_saved() {
    let (store, _dir) = store();
    let ids: Vec<String> = (0..=MAX_SAVED_CONVERSATIONS)
        .map(|_| uuid::Uuid::new_v4().to_string())
        .collect();
    for (index, id) in ids.iter().enumerate() {
        let at = T0 + index as f64;
        save_conversation(&store, summary(id, "Q", at, at), body(id))
            .await
            .unwrap();
    }
    let listed = store.list().await.unwrap();
    assert_eq!(listed.len() as i64, MAX_SAVED_CONVERSATIONS);
    assert!(listed.iter().all(|s| s.id != ids[0]));
    assert_eq!(listed[0].id, *ids.last().unwrap());
    assert_eq!(
        read_conversation(&store, ids[0].clone()).await,
        Err(SavedConversationError::NotFound)
    );
}

#[tokio::test]
async fn invalid_input_is_refused_before_the_store_and_an_oversized_body_is_too_large() {
    let (store, _dir) = store();
    let refused = [
        (summary("not-a-uuid", "Q", T0, T0), body(ID_A)),
        // Only the lower-case hyphenated form the renderer mints.
        (summary(&ID_A.to_uppercase(), "Q", T0, T0), body(ID_A)),
        (summary(ID_A, "  ", T0, T0), body(ID_A)),
        (summary(ID_A, "a\u{7}b", T0, T0), body(ID_A)),
        (
            summary(ID_A, &"x".repeat(MAX_TITLE_CHARS + 1), T0, T0),
            body(ID_A),
        ),
        (summary(ID_A, "Q", f64::NAN, T0), body(ID_A)),
        (summary(ID_A, "Q", T0, T0 - 1.0), body(ID_A)),
        (summary(ID_A, "Q", T0, T0), "[1,2]".into()),
        (summary(ID_A, "Q", T0, T0), "{not json".into()),
    ];
    for (input, text) in refused {
        assert_eq!(
            save_conversation(&store, input.clone(), text).await,
            Err(SavedConversationError::InvalidInput),
            "{input:?}"
        );
    }
    let mut none = summary(ID_A, "Q", T0, T0);
    none.messages = 0;
    assert_eq!(
        save_conversation(&store, none, body(ID_A)).await,
        Err(SavedConversationError::InvalidInput)
    );
    // A title of exactly the bound in multi-byte characters is fine.
    save_conversation(
        &store,
        summary(ID_A, &"ü".repeat(MAX_TITLE_CHARS), T0, T0),
        body(ID_A),
    )
    .await
    .unwrap();

    let big = format!(r#"{{"text":"{}"}}"#, "x".repeat(MAX_BODY_BYTES));
    assert_eq!(
        save_conversation(&store, summary(ID_B, "Q", T0, T0), big).await,
        Err(SavedConversationError::TooLarge)
    );
    assert_eq!(
        read_conversation(&store, "nope".into()).await,
        Err(SavedConversationError::InvalidInput)
    );
    assert_eq!(
        delete_conversation(&store, "nope".into()).await,
        Err(SavedConversationError::InvalidInput)
    );
}

fn store_path(dir: &tempfile::TempDir) -> std::path::PathBuf {
    dir.path().join("coach").join(STORE_FILE_NAME)
}

fn write_db(path: &std::path::Path, version: i32) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let connection = rusqlite::Connection::open(path).unwrap();
    connection
        .execute_batch(&format!(
            "CREATE TABLE Conversations (Id TEXT); PRAGMA user_version = {version};"
        ))
        .unwrap();
}

#[tokio::test]
async fn a_newer_store_is_left_untouched_and_answered_unavailable() {
    let dir = tempfile::tempdir().unwrap();
    let path = store_path(&dir);
    write_db(&path, SCHEMA_VERSION + 1);
    let before = std::fs::read(&path).unwrap();
    let store = SavedConversationStore::for_test(AppDataDir::for_test(dir.path()));
    assert_eq!(store.list().await, Err(SavedConversationError::Unavailable));
    assert_eq!(
        save_conversation(&store, summary(ID_A, "Q", T0, T0), body(ID_A)).await,
        Err(SavedConversationError::Unavailable)
    );
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

#[cfg(unix)]
#[tokio::test]
async fn a_store_that_cannot_be_read_is_left_untouched_and_read_again_later() {
    let dir = tempfile::tempdir().unwrap();
    let path = store_path(&dir);
    let store = SavedConversationStore::for_test(AppDataDir::for_test(dir.path()));
    save_conversation(&store, summary(ID_A, "Q", T0, T0), body(ID_A))
        .await
        .unwrap();
    store.shutdown().await;
    let before = std::fs::read(&path).unwrap();
    let Some(unreadable) = UnreadableFile::new(&path) else {
        return;
    };

    let store = SavedConversationStore::for_test(AppDataDir::for_test(dir.path()));
    assert_eq!(store.list().await, Err(SavedConversationError::Unavailable));

    drop(unreadable);
    assert_eq!(std::fs::read(&path).unwrap(), before);
    let store = SavedConversationStore::for_test(AppDataDir::for_test(dir.path()));
    assert_eq!(
        read_conversation(&store, ID_A.into()).await.unwrap(),
        body(ID_A)
    );
}

#[tokio::test]
async fn a_damaged_or_older_store_is_created_again_empty() {
    let dir = tempfile::tempdir().unwrap();
    let path = store_path(&dir);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, b"this is not a database at all, only some bytes").unwrap();
    let store = SavedConversationStore::for_test(AppDataDir::for_test(dir.path()));
    save_conversation(&store, summary(ID_A, "Q", T0, T0), body(ID_A))
        .await
        .unwrap();
    assert_eq!(store.list().await.unwrap().len(), 1);

    let dir = tempfile::tempdir().unwrap();
    write_db(&store_path(&dir), 0);
    let store = SavedConversationStore::for_test(AppDataDir::for_test(dir.path()));
    assert!(store.list().await.unwrap().is_empty());
}

#[test]
fn errors_cross_the_boundary_in_their_closed_camel_case_form() {
    for (error, wire) in [
        (SavedConversationError::Unavailable, "unavailable"),
        (SavedConversationError::InvalidInput, "invalidInput"),
        (SavedConversationError::TooLarge, "tooLarge"),
        (SavedConversationError::NotFound, "notFound"),
        (SavedConversationError::Storage, "storage"),
        (SavedConversationError::Cancelled, "cancelled"),
    ] {
        assert_eq!(serde_json::to_value(error).unwrap(), wire);
    }
}
