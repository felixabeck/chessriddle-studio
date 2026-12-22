//! Transactions that write, which SQLite may end by itself before Diesel rolls them back.

use crate::error::Error;
use diesel::{result::Error as DieselError, Connection, SqliteConnection};

/// Runs `body` in a transaction, or in a savepoint inside another one, and answers with the body's
/// own error. A full disk or an interrupt in the middle of a statement makes SQLite end the whole
/// transaction by itself. Diesel's ROLLBACK then fails, and Diesel alone would answer that failure
/// instead of the body's error. Any other failed rollback is returned as itself (`d-20261004-14`).
///
/// After SQLite ended the transaction, Diesel's manager is in error: the connection must not be
/// reused for a transaction. Repository pools discard it through `has_broken`.
pub(crate) fn write_transaction<T>(
    db: &mut SqliteConnection,
    body: impl FnOnce(&mut SqliteConnection) -> Result<T, Error>,
) -> Result<T, Error> {
    let mut failure = None;
    let answer = db.transaction(keeping_failure(body, &mut failure));
    body_outcome(answer, failure)
}

/// `write_transaction` that takes SQLite's write lock at the start.
pub(crate) fn immediate_write_transaction<T>(
    db: &mut SqliteConnection,
    body: impl FnOnce(&mut SqliteConnection) -> Result<T, Error>,
) -> Result<T, Error> {
    let mut failure = None;
    let answer = db.immediate_transaction(keeping_failure(body, &mut failure));
    body_outcome(answer, failure)
}

/// `body` with its error moved to `failure` and `RollbackTransaction` answered in its place.
fn keeping_failure<'a, T>(
    body: impl FnOnce(&mut SqliteConnection) -> Result<T, Error> + 'a,
    failure: &'a mut Option<Error>,
) -> impl FnOnce(&mut SqliteConnection) -> Result<T, Error> + 'a {
    move |db| {
        body(db).map_err(|error| {
            *failure = Some(error);
            DieselError::RollbackTransaction.into()
        })
    }
}

fn body_outcome<T>(answer: Result<T, Error>, failure: Option<Error>) -> Result<T, Error> {
    match (answer, failure) {
        (Err(answer), Some(failure)) if is_rolled_back(&answer) => Err(failure),
        (answer, _) => answer,
    }
}

/// Whether Diesel's answer to a failed body means that nothing of the transaction remains: its
/// rollback worked, or found that SQLite had already ended the transaction.
fn is_rolled_back(answer: &Error) -> bool {
    let Error::Diesel(answer) = answer else {
        return false;
    };
    match answer.as_ref() {
        DieselError::RollbackTransaction | DieselError::BrokenTransactionManager => true,
        DieselError::DatabaseError(diesel::result::DatabaseErrorKind::Unknown, information) => {
            let message = information.message();
            message == "cannot rollback - no transaction is active"
                || message.starts_with("no such savepoint: diesel_savepoint_")
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use diesel::{connection::SimpleConnection, sql_query, QueryableByName, RunQueryDsl};

    #[derive(QueryableByName)]
    struct Number {
        #[diesel(sql_type = diesel::sql_types::BigInt)]
        value: i64,
    }

    fn number(db: &mut SqliteConnection, sql: &str) -> i64 {
        sql_query(sql).get_result::<Number>(db).unwrap().value
    }

    /// A database that holds one row and has room for about two more pages.
    fn nearly_full() -> SqliteConnection {
        let mut db = SqliteConnection::establish(":memory:").unwrap();
        db.batch_execute("CREATE TABLE items (data BLOB); INSERT INTO items VALUES (x'00');")
            .unwrap();
        let pages = number(&mut db, "SELECT page_count AS value FROM pragma_page_count");
        db.batch_execute(&format!("PRAGMA max_page_count = {}", pages + 2))
            .unwrap();
        db
    }

    fn fill(db: &mut SqliteConnection) -> Result<(), Error> {
        db.batch_execute("INSERT INTO items VALUES (zeroblob(1000000));")?;
        Ok(())
    }

    fn rows(db: &mut SqliteConnection) -> i64 {
        number(db, "SELECT COUNT(*) AS value FROM items")
    }

    #[test]
    fn a_full_disk_in_mid_statement_is_answered_as_itself() {
        type Run = fn(&mut SqliteConnection) -> Result<(), Error>;
        let flat: Run = |db| write_transaction(db, fill);
        let immediate: Run = |db| immediate_write_transaction(db, fill);
        let nested: Run = |db| write_transaction(db, |db| write_transaction(db, fill));
        for (name, run) in [("flat", flat), ("immediate", immediate), ("nested", nested)] {
            let mut db = nearly_full();
            let error = run(&mut db).unwrap_err();
            assert!(error.is_database_disk_full(), "{name}: {error:?}");
            assert_eq!(rows(&mut db), 1, "{name}");
        }
        // The premise: Diesel alone answers its own failed ROLLBACK.
        let plain = nearly_full().transaction(fill).unwrap_err();
        assert!(!plain.is_database_disk_full(), "{plain:?}");
    }

    #[test]
    fn an_ordinary_error_rolls_back_and_stays_itself() {
        let mut db = SqliteConnection::establish(":memory:").unwrap();
        db.batch_execute("CREATE TABLE items (data BLOB);").unwrap();
        for nested in [false, true] {
            let refuse = |db: &mut SqliteConnection| -> Result<(), Error> {
                db.batch_execute("INSERT INTO items VALUES (x'00');")?;
                Err(Error::StaleGame)
            };
            let result = if nested {
                write_transaction(&mut db, |db| write_transaction(db, refuse))
            } else {
                write_transaction(&mut db, refuse)
            };
            assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
            assert_eq!(rows(&mut db), 0);
        }
        write_transaction(&mut db, |db| {
            db.batch_execute("INSERT INTO items VALUES (x'00');")?;
            Ok(())
        })
        .unwrap();
        assert_eq!(rows(&mut db), 1);
    }

    #[test]
    fn only_an_ended_transaction_yields_the_body_error() {
        let database_error = |message: &str| -> Error {
            DieselError::DatabaseError(
                diesel::result::DatabaseErrorKind::Unknown,
                Box::new(message.to_owned()),
            )
            .into()
        };
        for message in [
            "cannot rollback - no transaction is active",
            "no such savepoint: diesel_savepoint_1",
        ] {
            let result =
                body_outcome::<()>(Err(database_error(message)), Some(Error::Cancellation));
            assert!(matches!(result, Err(Error::Cancellation)), "{result:?}");
            let result = body_outcome::<()>(Err(database_error(message)), None);
            assert!(matches!(result, Err(Error::Diesel(error)) if error.to_string() == message));
        }
        let result = body_outcome::<()>(
            Err(database_error("out of memory")),
            Some(Error::Cancellation),
        );
        assert!(
            matches!(result, Err(Error::Diesel(error)) if error.to_string() == "out of memory")
        );
        assert_eq!(body_outcome(Ok(7), None).unwrap(), 7);
    }
}
