//! Converts a source PGN into a catalog database with the converter Studio's own imports use.
//!
//! Not a test of behaviour: an ignored entry point for the monthly catalog refresh described in
//! `docs/catalog-databases.md`. It runs only when asked for by name:
//!
//! ```text
//! CATALOG_PGN=/abs/source.pgn CATALOG_DB=/abs/out.db3 CATALOG_TITLE="Lumbra's Gigabase" \
//! CATALOG_RELEASE=YYYY-MM CATALOG_DESCRIPTION="…" \
//! cargo test --bins catalog_conversion -- --ignored --nocapture
//! ```

use super::*;
use tauri::Manager;

/// An absolute path from the environment variable `name`; the catalog conversions' inputs.
pub(crate) fn required_path(name: &str) -> std::path::PathBuf {
    let value = std::env::var(name).unwrap_or_else(|_| panic!("{name} must be set"));
    let path = std::path::PathBuf::from(value);
    assert!(path.is_absolute(), "{name} must be an absolute path");
    path
}

#[test]
#[ignore = "catalog refresh tool; run by name, see docs/catalog-databases.md"]
fn catalog_conversion() {
    let pgn = required_path("CATALOG_PGN");
    let database = required_path("CATALOG_DB");
    let title = std::env::var("CATALOG_TITLE").expect("CATALOG_TITLE must be set");
    let release = std::env::var("CATALOG_RELEASE").expect("CATALOG_RELEASE must be set");
    assert!(
        release.len() == 7 && release.as_bytes()[4] == b'-',
        "CATALOG_RELEASE must be YYYY-MM"
    );
    let description = std::env::var("CATALOG_DESCRIPTION").ok();
    assert!(pgn.is_file(), "CATALOG_PGN is not a file");
    assert!(
        !database.exists(),
        "CATALOG_DB already exists; pick a new path"
    );
    let parent = database.parent().expect("CATALOG_DB has a parent");
    std::fs::File::create_new(&database).expect("create the empty target database");

    let registry = tempfile::tempdir().unwrap();
    let (app, db_handle) = database_app_with_grant(
        registry.path(),
        &database,
        &database.file_name().unwrap().to_string_lossy(),
        full_database_operations(),
    );
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(ConvertProgress))
        .mount_events(&app);
    let pgn_handle = grant_pgn_file(
        &app,
        &pgn,
        &pgn.file_name().unwrap().to_string_lossy(),
        vec![PathOperation::ReadPgn],
    );
    let start = std::time::Instant::now();
    {
        let state = app.state::<AppState>();
        convert_pgn_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            &state.search_cache,
            vec![pgn_handle],
            db_handle,
            None,
            app.clone(),
            title,
            description,
            "catalog-conversion".into(),
            &CancellationToken::new(),
        )
        .expect("conversion");
    }
    // Release the app and its repository connections before reopening the file.
    drop(app);
    // The Add database card compares this row with the catalog's `credit.release`.
    let mut connection =
        diesel::SqliteConnection::establish(database.to_str().expect("UTF-8 CATALOG_DB"))
            .expect("reopen the converted database");
    diesel::sql_query("INSERT INTO Info (Name, Value) VALUES ('CatalogRelease', ?)")
        .bind::<diesel::sql_types::Text, _>(&release)
        .execute(&mut connection)
        .expect("record the catalog release");
    drop(connection);
    eprintln!(
        "converted into {} in {:?}; leftovers in {}: {:?}",
        database.display(),
        start.elapsed(),
        parent.display(),
        std::fs::read_dir(parent)
            .unwrap()
            .filter_map(|entry| entry.ok().map(|entry| entry.file_name()))
            .collect::<Vec<_>>()
    );
}
