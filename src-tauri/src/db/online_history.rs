//! The `Info` row that marks a database of downloaded online games: the player's own account
//! history or an opponent's games. Library sync leaves such a database out.
//!
//! The row belongs to the file, not to its games: a merge, an export and "Restore as copy" make a
//! database without it.

use super::*;

pub const ONLINE_HISTORY_INFO: &str = "OnlineHistory";

/// Whose downloaded games a database holds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OnlineHistory {
    Own,
    Opponent,
}

impl OnlineHistory {
    fn value(self) -> &'static str {
        match self {
            Self::Own => "own",
            Self::Opponent => "opponent",
        }
    }
}

/// Marks the database inside the caller's transaction.
pub(crate) fn mark_online_history(
    db: &mut SqliteConnection,
    history: OnlineHistory,
) -> Result<(), Error> {
    diesel::insert_into(info::table)
        .values((
            info::name.eq(ONLINE_HISTORY_INFO),
            info::value.eq(history.value()),
        ))
        .on_conflict(info::name)
        .do_update()
        .set(info::value.eq(history.value()))
        .execute(db)?;
    Ok(())
}

/// Marks an existing account database that no import has marked yet. A marked one is not written.
pub(super) fn mark_own_history_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    file: &DatabaseHandle,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let target = resolve_database(authority, file, PathOperation::DatabaseMutate)?;
    let marked = repository.with_read_only_connection(&target, cancellation, |db| {
        Ok(info::table
            .find(ONLINE_HISTORY_INFO)
            .select(info::name)
            .first::<String>(db)
            .optional()?
            .is_some())
    })?;
    if marked {
        return Ok(());
    }
    with_validated_mutation(
        repository,
        search_cache,
        &target,
        cancellation,
        authority,
        file,
        |db| mark_online_history(db, OnlineHistory::Own),
    )
}

/// Whether `leaf` is the name Studio gives an opponent's download,
/// `opponent-<uuid>-<8 hex digits>.db3` (`opponentDatabaseFilename` in the renderer). It
/// recognises downloads from before the mark existed.
pub fn is_opponent_download_name(leaf: &OsStr) -> bool {
    let Some((link, nonce)) = leaf
        .to_str()
        .and_then(|name| name.strip_prefix("opponent-"))
        .and_then(|name| name.strip_suffix(".db3"))
        .and_then(|name| name.rsplit_once('-'))
    else {
        return false;
    };
    nonce.len() == 8
        && nonce
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
        && uuid::Uuid::try_parse(link).is_ok_and(|id| id.hyphenated().to_string() == link)
}

/// The mark stored in the database at `path`.
#[cfg(test)]
pub(crate) fn stored_for_test(path: &std::path::Path) -> Option<String> {
    use rusqlite::OptionalExtension;
    rusqlite::Connection::open(path)
        .unwrap()
        .query_row(
            "SELECT Value FROM Info WHERE Name = ?1",
            [ONLINE_HISTORY_INFO],
            |row| row.get(0),
        )
        .optional()
        .unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_exact_opponent_download_name_is_recognised() {
        let recognised = |name: &str| is_opponent_download_name(OsStr::new(name));
        assert!(recognised(
            "opponent-0b9c1f2e-1111-4222-8333-444455556666-0a1b2c3d.db3"
        ));
        for name in [
            "opponent.db3",
            "opponent-games.db3",
            "opponent-0b9c1f2e-1111-4222-8333-444455556666.db3",
            "opponent-0b9c1f2e-1111-4222-8333-444455556666-0a1b2c3.db3",
            "opponent-0b9c1f2e-1111-4222-8333-444455556666-0a1b2c3g.db3",
            "opponent-0B9C1F2E-1111-4222-8333-444455556666-0a1b2c3d.db3",
            "opponent-0b9c1f2e111142228333444455556666-0a1b2c3d.db3",
            "opponent-0b9c1f2e-1111-4222-8333-444455556666-0a1b2c3d (1).db3",
            "my-opponent-0b9c1f2e-1111-4222-8333-444455556666-0a1b2c3d.db3",
        ] {
            assert!(!recognised(name), "{name}");
        }
    }
}
