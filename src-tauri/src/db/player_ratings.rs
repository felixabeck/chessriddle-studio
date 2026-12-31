//! A player's rating in the player list and the name it sorts by (f-20261218-02).
//!
//! `Players.Elo` is derived data: the rating (> 0; `[WhiteElo "-"]` is stored as 0) of the
//! player's most recent game that carries one, most recent by the game's date (partial dates by
//! their known parts, undated games before every dated one), then by row id. Triggers on `Games`
//! (`create.sql`, "Player sort names and ratings") mark the players whose games changed in
//! `PlayerEloDirty`; `refresh_dirty_player_ratings` runs with the other derived data after every
//! write. The Unknown player (row 0) is never marked and never written.

use std::collections::HashMap;

use diesel::{
    connection::SimpleConnection,
    prelude::*,
    sql_query,
    sql_types::{Integer, Nullable, Text},
};

use crate::error::Error;

/// Above this many dirty players one scan over every game is cheaper than a lookup per player.
const FULL_SCAN_THRESHOLD: i64 = 50_000;

#[derive(QueryableByName)]
struct RatedSide {
    #[diesel(sql_type = Integer, column_name = "PlayerID")]
    player: i32,
    #[diesel(sql_type = Integer, column_name = "GameID")]
    game: i32,
    #[diesel(sql_type = Nullable<Text>, column_name = "Date")]
    date: Option<String>,
    #[diesel(sql_type = Integer, column_name = "Elo")]
    elo: i32,
}

#[derive(QueryableByName)]
struct Count {
    #[diesel(sql_type = diesel::sql_types::BigInt, column_name = "count")]
    count: i64,
}

#[derive(QueryableByName)]
struct NamedPlayer {
    #[diesel(sql_type = Integer, column_name = "ID")]
    id: i32,
    #[diesel(sql_type = Nullable<Text>, column_name = "Name")]
    name: Option<String>,
}

#[derive(QueryableByName)]
struct DirtyPlayer {
    #[diesel(sql_type = Integer, column_name = "ID")]
    id: i32,
}

/// The order of "most recent": dated games by year, month and day (unknown parts as 0), undated
/// games below all of them, then the row id.
type Recency = (bool, i32, u32, u32, i32);

fn recency(date: Option<&str>, game: i32) -> Recency {
    match super::pgn_date::parts(date) {
        Some((year, month, day)) => (true, year, month.unwrap_or(0), day.unwrap_or(0), game),
        None => (false, 0, 0, 0, game),
    }
}

/// Keeps, per player, the rating of the most recent rated side seen so far.
fn keep_latest(latest: &mut HashMap<i32, (Recency, i32)>, side: RatedSide) {
    let key = recency(side.date.as_deref(), side.game);
    match latest.get_mut(&side.player) {
        Some(best) if best.0 >= key => {}
        Some(best) => *best = (key, side.elo),
        None => {
            latest.insert(side.player, (key, side.elo));
        }
    }
}

const RATED_SIDES_SQL: &str = "SELECT WhiteID AS PlayerID, ID AS GameID, Date, WhiteElo AS Elo \
     FROM Games WHERE WhiteID != 0 AND WhiteElo > 0 \
     UNION ALL SELECT BlackID AS PlayerID, ID AS GameID, Date, BlackElo AS Elo \
     FROM Games WHERE BlackID != 0 AND BlackElo > 0";

fn write_ratings(
    db: &mut SqliteConnection,
    players: impl Iterator<Item = i32>,
    latest: &HashMap<i32, (Recency, i32)>,
) -> Result<(), Error> {
    for player in players {
        let elo = latest.get(&player).map(|(_, elo)| *elo);
        sql_query("UPDATE Players SET Elo = ? WHERE ID = ? AND ID != 0 AND Elo IS NOT ?")
            .bind::<Nullable<Integer>, _>(elo)
            .bind::<Integer, _>(player)
            .bind::<Nullable<Integer>, _>(elo)
            .execute(db)?;
    }
    Ok(())
}

/// Recomputes every player's rating from all games and clears the dirty set.
pub(super) fn refresh_all_player_ratings(db: &mut SqliteConnection) -> Result<(), Error> {
    // Streamed: the rated sides of a 15-million-game database do not fit in memory as rows.
    let mut latest = HashMap::new();
    for side in sql_query(RATED_SIDES_SQL)
        .load_iter::<RatedSide, diesel::connection::DefaultLoadingMode>(db)?
    {
        keep_latest(&mut latest, side?);
    }
    let players: Vec<i32> = sql_query("SELECT ID FROM Players WHERE ID != 0")
        .load::<DirtyPlayer>(db)?
        .into_iter()
        .map(|row| row.id)
        .collect();
    write_ratings(db, players.into_iter(), &latest)?;
    db.batch_execute("DELETE FROM PlayerEloDirty;")?;
    Ok(())
}

/// Recomputes the ratings of the players marked dirty since the last refresh.
pub(super) fn refresh_dirty_player_ratings(db: &mut SqliteConnection) -> Result<(), Error> {
    // An upgrade from before 2.8.0 refreshes event data before its 2.8.0 step creates the table;
    // that step then fills every player's rating itself.
    if !super::migrations::table_exists(db, "PlayerEloDirty")? {
        return Ok(());
    }
    let dirty = sql_query("SELECT COUNT(*) AS count FROM PlayerEloDirty")
        .get_result::<Count>(db)?
        .count;
    if dirty == 0 {
        return Ok(());
    }
    if dirty > FULL_SCAN_THRESHOLD {
        return refresh_all_player_ratings(db);
    }
    let players: Vec<i32> = sql_query("SELECT ID FROM PlayerEloDirty")
        .load::<DirtyPlayer>(db)?
        .into_iter()
        .map(|row| row.id)
        .collect();
    let mut latest = HashMap::new();
    for player in &players {
        for side in sql_query(
            "SELECT WhiteID AS PlayerID, ID AS GameID, Date, WhiteElo AS Elo \
                 FROM Games WHERE WhiteID = ? AND WhiteElo > 0 \
                 UNION ALL SELECT BlackID AS PlayerID, ID AS GameID, Date, BlackElo AS Elo \
                 FROM Games WHERE BlackID = ? AND BlackElo > 0",
        )
        .bind::<Integer, _>(*player)
        .bind::<Integer, _>(*player)
        .load::<RatedSide>(db)?
        {
            keep_latest(&mut latest, side);
        }
    }
    write_ratings(db, players.into_iter(), &latest)?;
    db.batch_execute("DELETE FROM PlayerEloDirty;")?;
    Ok(())
}

/// Fills `Players.SortName` for every player but the Unknown row.
pub(super) fn fill_sort_names(db: &mut SqliteConnection) -> Result<(), Error> {
    let players =
        sql_query("SELECT ID, Name FROM Players WHERE ID != 0").load::<NamedPlayer>(db)?;
    for player in players {
        let sort_name = player.name.as_deref().map(super::same_game::sort_name);
        sql_query("UPDATE Players SET SortName = ? WHERE ID = ?")
            .bind::<Nullable<Text>, _>(sort_name)
            .bind::<Integer, _>(player.id)
            .execute(db)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use diesel::connection::SimpleConnection;
    use pgn_reader::BufferedReader;
    use tokio_util::sync::CancellationToken;

    use crate::db::schema::{games, players};
    use crate::db::*;

    fn import(db: &mut SqliteConnection, pgn: &str) {
        let mut importer = Importer::new(None);
        for game in BufferedReader::new(pgn.as_bytes()).into_iter(&mut importer) {
            game.unwrap().unwrap().insert_to_db(db).unwrap();
        }
    }

    fn game(date: &str, white_elo: &str) -> String {
        format!(
            "[Date \"{date}\"]\n[White \"Kim, Lee\"]\n[Black \"Park, Su\"]\n[WhiteElo \"{white_elo}\"]\n[BlackElo \"2000\"]\n\n1. e4 e5 *\n\n"
        )
    }

    fn rating(db: &mut SqliteConnection, name: &str) -> Option<i32> {
        players::table
            .filter(players::name.eq(name))
            .select(players::elo)
            .first(db)
            .unwrap()
    }

    #[test]
    fn the_rating_is_the_latest_rated_game_and_follows_every_change() {
        let db = &mut setup_test_db();
        import(
            db,
            &[
                game("2024.01.01", "2400"),
                game("2025.03.??", "2450"),
                // "-" is stored as 0: unrated, never the rating.
                game("2025.12.31", "-"),
                // Undated: older than every dated game.
                game("????.??.??", "1000"),
            ]
            .concat(),
        );
        super::refresh_dirty_player_ratings(db).unwrap();
        assert_eq!(rating(db, "Kim, Lee"), Some(2450));
        assert_eq!(rating(db, "Park, Su"), Some(2000));

        // A rating edit, a new game and a deletion are seen through the dirty set.
        diesel::update(games::table.filter(games::date.eq("2025.03.??")))
            .set(games::white_elo.eq(2475))
            .execute(db)
            .unwrap();
        super::refresh_dirty_player_ratings(db).unwrap();
        assert_eq!(rating(db, "Kim, Lee"), Some(2475));
        import(db, &game("2026.01.02", "2500"));
        super::refresh_dirty_player_ratings(db).unwrap();
        assert_eq!(rating(db, "Kim, Lee"), Some(2500));
        diesel::delete(games::table.filter(games::date.eq("2026.01.02")))
            .execute(db)
            .unwrap();
        super::refresh_dirty_player_ratings(db).unwrap();
        assert_eq!(rating(db, "Kim, Lee"), Some(2475));
        // Without a rated game the rating goes.
        diesel::delete(games::table.filter(games::black_elo.eq(2000)))
            .execute(db)
            .unwrap();
        super::refresh_dirty_player_ratings(db).unwrap();
        assert_eq!(rating(db, "Kim, Lee"), None);
        // The Unknown row is never marked or written, also when its side has a rating.
        import(
            db,
            "[Date \"2024.01.01\"]\n[WhiteElo \"2600\"]\n[Black \"Park, Su\"]\n[BlackElo \"2100\"]\n\n1. e4 e5 *\n\n",
        );
        super::refresh_dirty_player_ratings(db).unwrap();
        assert_eq!(rating(db, "Park, Su"), Some(2100));
        let unknown: Option<i32> = players::table
            .find(0)
            .select(players::elo)
            .first(db)
            .unwrap();
        assert_eq!(unknown, None);
    }

    #[test]
    fn an_upgrade_from_two_seven_fills_ratings_and_sort_names() {
        let mut db = SqliteConnection::establish(":memory:").unwrap();
        db.batch_execute(&crate::db::migrations::pre_fide_schema())
            .unwrap();
        db.batch_execute(
            "INSERT INTO Info (Name, Value) VALUES ('Version', '2.7.0');
             INSERT INTO Players (ID, Name) VALUES (1, 'Østergaard, Jens'), (2, 'Park, Su');
             INSERT INTO Games (WhiteID, BlackID, WhiteElo, BlackElo, Date, Moves, PlyCount)
             VALUES (1, 2, 2300, 2100, '2024.05.05', X'', 0);",
        )
        .unwrap();
        crate::db::migrations::validate_existing_database(&mut db).unwrap();
        let (elo, sort_name): (Option<i32>, Option<String>) = players::table
            .find(1)
            .select((players::elo, players::sort_name))
            .first(&mut db)
            .unwrap();
        assert_eq!(elo, Some(2300));
        assert_eq!(sort_name.as_deref(), Some("ostergaard jens"));
    }

    #[test]
    fn fide_id_tags_survive_import_and_export() {
        let db = &mut setup_test_db();
        import(
            db,
            "[White \"So, Wesley\"]\n[Black \"Carlsen, Magnus\"]\n[WhiteFideId \"5202213\"]\n[BlackFideId \"abc\"]\n\n1. e4 e5 *\n\n",
        );
        let ids: (Option<i32>, Option<i32>) = games::table
            .select((games::white_fide_id, games::black_fide_id))
            .first(db)
            .unwrap();
        assert_eq!(ids, (Some(5_202_213), None));
        let (white_players, black_players) = diesel::alias!(players as white, players as black);
        let rows = games::table
            .inner_join(white_players.on(games::white_id.eq(white_players.field(players::id))))
            .inner_join(black_players.on(games::black_id.eq(black_players.field(players::id))))
            .inner_join(events::table.on(games::event_id.eq(events::id)))
            .inner_join(sites::table.on(games::site_id.eq(sites::id)))
            .load::<(Game, Player, Player, Event, Site)>(db)
            .unwrap();
        let mut exported = Vec::new();
        write_pgn_rows(
            &mut exported,
            rows.into_iter().map(Ok),
            &CancellationToken::new(),
            None,
        )
        .unwrap();
        let text = String::from_utf8(exported).unwrap();
        assert!(text.contains("[WhiteFideId \"5202213\"]"), "{text}");
        assert!(!text.contains("BlackFideId"), "{text}");
    }

    #[test]
    fn a_variant_studio_cannot_replay_is_skipped_and_chess960_and_normal_are_kept() {
        let db = &mut setup_test_db();
        let mut importer = Importer::new(None);
        let pgn = "[Variant \"Atomic\"]\n[White \"A, B\"]\n[Black \"C, D\"]\n\n1. e4 e5 *\n\n\
                   [Variant \"Chess960\"]\n[White \"A, B\"]\n[Black \"C, D\"]\n\n1. e4 e5 *\n\n\
                   [Variant \"normal\"]\n[White \"A, B\"]\n[Black \"C, D\"]\n\n1. d4 d5 *\n\n";
        let kept: Vec<_> = BufferedReader::new(pgn.as_bytes())
            .into_iter(&mut importer)
            .map(|game| game.unwrap())
            .collect();
        assert!(kept[0].is_none(), "the Atomic game is skipped");
        kept.into_iter().flatten().for_each(|game| {
            game.insert_to_db(db).unwrap();
        });
        assert_eq!(games::table.count().get_result::<i64>(db).unwrap(), 2);
    }
}
