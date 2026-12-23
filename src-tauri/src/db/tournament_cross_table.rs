//! The games of one tournament for its cross table: the `get_tournament_cross_table_games` command.
//!
//! A cross table needs every game of the tournament, but only who played whom, when and with what
//! result, so the rows carry no moves and none are decoded. The renderer builds the table
//! (`src/components/databases/tournamentCrossTableData.ts`) and reads a game it opens by its ID.

use super::*;

#[derive(Clone, Serialize, Type)]
pub struct CrossTableGame {
    pub id: i32,
    pub white_id: i32,
    pub white: String,
    pub white_elo: Option<i32>,
    pub black_id: i32,
    pub black: String,
    pub black_elo: Option<i32>,
    pub date: Option<String>,
    pub round: Option<String>,
    pub result: Outcome,
}

#[derive(Queryable)]
struct CrossTableRow {
    id: i32,
    white_id: i32,
    white: Option<String>,
    white_elo: Option<i32>,
    black_id: i32,
    black: Option<String>,
    black_elo: Option<i32>,
    date: Option<String>,
    round: Option<String>,
    result: Option<String>,
}

#[tauri::command]
#[specta::specta]
pub async fn get_tournament_cross_table_games(
    file: DatabaseHandle,
    tournament_id: i32,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<CrossTableGame>, Error> {
    crate::wait_for_read_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        window.label(),
    )
    .await?;
    let operation =
        crate::native_read_operation(ticket, &window, &state, "get_tournament_cross_table_games")?;
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    crate::infra::operations::run_native_operation(
        operation,
        "get_tournament_cross_table_games",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    get_tournament_cross_table_games_blocking(
                        &authority,
                        &repository,
                        file,
                        tournament_id,
                        token,
                    )
                })
                .await
        },
    )
    .await
}

pub(super) fn get_tournament_cross_table_games_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    file: DatabaseHandle,
    tournament_id: i32,
    cancellation: &CancellationToken,
) -> Result<Vec<CrossTableGame>, Error> {
    cancellation_check(cancellation)?;
    let target = resolve_database(authority, &file, PathOperation::DatabaseRead)?;

    let mut database_connection =
        get_db_or_create(repository, &target, Some(cancellation), authority, &file)?;
    let db = &mut *database_connection;
    linked_collections::read_snapshot(db, authority, &file, |db| {
        let (white, black) = diesel::alias!(players as white, players as black);
        sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
            let rows = games::table
                .inner_join(white.on(games::white_id.eq(white.field(players::id))))
                .inner_join(black.on(games::black_id.eq(black.field(players::id))))
                .filter(games::event_id.eq(tournament_id))
                .order(games::id.asc())
                .select((
                    games::id,
                    games::white_id,
                    white.field(players::name),
                    games::white_elo,
                    games::black_id,
                    black.field(players::name),
                    games::black_elo,
                    games::date,
                    games::round,
                    games::result,
                ))
                .load_iter::<CrossTableRow, DefaultLoadingMode>(db)?;
            let mut listed = Vec::new();
            for (index, row) in rows.enumerate() {
                if index % CANCELLATION_CHECK_INTERVAL == 0 {
                    cancellation_check(cancellation)?;
                }
                let row = row?;
                listed.push(CrossTableGame {
                    id: row.id,
                    white_id: row.white_id,
                    white: row.white.unwrap_or_default(),
                    white_elo: row.white_elo,
                    black_id: row.black_id,
                    black: row.black.unwrap_or_default(),
                    black_elo: row.black_elo,
                    date: row.date,
                    round: row.round,
                    result: row
                        .result
                        .as_deref()
                        .and_then(|result| Outcome::from_str(result).ok())
                        .unwrap_or_default(),
                });
            }
            Ok::<_, Error>(listed)
        })
    })
}
