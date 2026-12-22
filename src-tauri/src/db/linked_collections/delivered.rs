//! The games an account's downloads have brought into its file. A later download leaves out one
//! of them that the file no longer holds: the user deleted it, and a deletion is final
//! (f-20261222-37). The set lives in the record's identity database, so it goes with the file.
use super::*;

/// Drops what no longer counts: games of a batch that was never published, and games of another
/// source file the account was bound to before.
pub(super) fn begin_merge(db: &rusqlite::Transaction<'_>, binding: &str) -> Result<(), Error> {
    db.execute(
        "DELETE FROM Delivered WHERE Batch IS NOT NULL OR Binding!=?",
        [binding],
    )
    .map_err(batch::batch_error)?;
    Ok(())
}

pub(super) fn contains_id(
    db: &rusqlite::Transaction<'_>,
    account: &AccountIdentity,
    id: &str,
) -> Result<bool, Error> {
    contains(db, account, "id", id)
}

/// For a game that was stored without a readable ID.
pub(super) fn contains_content(
    db: &rusqlite::Transaction<'_>,
    account: &AccountIdentity,
    fingerprint: &str,
) -> Result<bool, Error> {
    contains(db, account, "content", fingerprint)
}

fn contains(
    db: &rusqlite::Transaction<'_>,
    account: &AccountIdentity,
    kind: &str,
    key: &str,
) -> Result<bool, Error> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM Delivered WHERE Provider=? AND Account=? AND Kind=? AND Key=?)",
        [&account.provider, &account.account, kind, key],
        |row| row.get(0),
    )
    .map_err(batch::batch_error)
}

/// Adds the games of the merge's `Written`, `Source` and `Batch` tables. A stored game counts at
/// once, which also seeds the set of an account file older than this record. A downloaded game
/// counts only after `confirm`: until its batch is published, the file may not hold it.
pub(super) fn record_merge(
    db: &rusqlite::Transaction<'_>,
    account: &AccountIdentity,
    binding: &str,
    batch: Uuid,
) -> Result<(), Error> {
    let AccountIdentity { provider, account } = account;
    db.execute("INSERT OR IGNORE INTO Delivered SELECT ?1,?2,Kind,Key,?3,NULL FROM (SELECT 'id' AS Kind,ID AS Key FROM Written UNION SELECT 'id',ID FROM Source WHERE ID IS NOT NULL UNION SELECT 'content',Fingerprint FROM Source WHERE ID IS NULL)", rusqlite::params![provider, account, binding])
        .map_err(batch::batch_error)?;
    // The stored game has its ID now. Its content must not hide another game with other IDs.
    db.execute("DELETE FROM Delivered WHERE Provider=?1 AND Account=?2 AND Kind='content' AND Key IN (SELECT Fingerprint FROM Source WHERE ID IS NOT NULL) AND Key NOT IN (SELECT Fingerprint FROM Source WHERE ID IS NULL)", rusqlite::params![provider, account])
        .map_err(batch::batch_error)?;
    db.execute("INSERT OR IGNORE INTO Delivered SELECT ?1,?2,CASE WHEN ID IS NULL THEN 'content' ELSE 'id' END,coalesce(ID,Fingerprint),?3,?4 FROM Batch", rusqlite::params![provider, account, binding, batch.to_string()])
        .map_err(batch::batch_error)?;
    Ok(())
}

/// The batch is published for good: its games count as delivered. This comes before the index
/// refresh, so that a deletion made while the refresh keeps failing is not undone by its retry.
pub(super) fn confirm(
    service: &CollectionService,
    collection: Uuid,
    batch: Uuid,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let record = service.record(collection, cancellation)?;
    if record.account.is_none() {
        return Ok(());
    }
    legacy::open(service, &record)?
        .execute(
            "UPDATE Delivered SET Batch=NULL WHERE Batch=?",
            [batch.to_string()],
        )
        .map_err(batch::batch_error)?;
    Ok(())
}
