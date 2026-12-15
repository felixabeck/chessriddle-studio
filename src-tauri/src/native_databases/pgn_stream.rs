//! Turns a native database's games into one PGN stream for the import pipeline.
//!
//! A format reader yields its games one at a time as framed PGN text ([`GameRecords`]): each game
//! is complete and cannot split or merge with its neighbours, so one damaged record fails only
//! itself. [`PgnStream`] concatenates them, counts the games the reader skipped, and hands that
//! count and the typed error that ended the stream to the caller through a [`ReadReport`].

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use tokio_util::sync::CancellationToken;

use crate::error::{DatabaseImportFailure, Error};

/// How many skipped game ids the summary log names.
const LOGGED_FAILED_IDS: usize = 10;

/// What the readers of one import leave for its caller, who sees only the PGN they produce: the
/// typed error that ended one (the import loop gets only an I/O error from `read`), and how many
/// games they left out because those could not be read.
#[derive(Default)]
pub(crate) struct ReadReport {
    failure: Mutex<Option<Error>>,
    skipped: AtomicU64,
}

impl ReadReport {
    /// The typed failure a reader left behind, if any, in place of the generic I/O error the import
    /// loop reported for it.
    pub(crate) fn take_failure(&self) -> Option<Error> {
        self.failure.lock().ok().and_then(|mut slot| slot.take())
    }

    /// Games the readers left out of a finished import because they could not be read.
    pub(crate) fn skipped_games(&self) -> u64 {
        self.skipped.load(Ordering::Relaxed)
    }
}

/// The next record of a database.
pub(crate) enum NextRecord {
    /// One game as PGN text: its tags, a blank line, its movetext and a blank line.
    Framed(Vec<u8>),
    /// A record that is no game to import: deleted, or a text or other non-game record. Returned
    /// rather than stepped over so that the stream checks cancellation before every record.
    Passed,
    /// A record that is damaged; `id` is its number in the database (from 1).
    Skipped { id: u64, why: String },
    /// No records are left.
    End,
}

/// A database's games in record order. An `Err` ends the whole import (the operating system
/// refused a read, a file of the set is gone); damage in one record is `NextRecord::Skipped`.
pub(crate) trait GameRecords {
    fn next_record(&mut self) -> Result<NextRecord, Error>;
}

/// A native database read as a PGN stream.
pub(crate) struct PgnStream<R: GameRecords> {
    records: R,
    /// The import's cancellation, checked before every record: a long run of skipped or deleted
    /// records produces no PGN, so the import loop would not see a cancel until it ended.
    cancellation: CancellationToken,
    pending: Vec<u8>,
    at: usize,
    finished: bool,
    emitted: u64,
    failed: u64,
    failed_ids: Vec<u64>,
    report: Arc<ReadReport>,
}

impl<R: GameRecords> PgnStream<R> {
    pub(crate) fn new(
        records: R,
        report: Arc<ReadReport>,
        cancellation: CancellationToken,
    ) -> Self {
        Self {
            records,
            cancellation,
            pending: Vec::new(),
            at: 0,
            finished: false,
            emitted: 0,
            failed: 0,
            failed_ids: Vec::new(),
            report,
        }
    }

    fn skip(&mut self, id: u64, why: &str) {
        self.failed += 1;
        if self.failed_ids.len() < LOGGED_FAILED_IDS {
            self.failed_ids.push(id);
            log::debug!("database import skipped game {id}: {why}");
        }
    }

    /// Frames the next readable game into `pending`. `Ok(false)` at the end of the database.
    fn fill(&mut self) -> Result<bool, Error> {
        loop {
            if self.cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            match self.records.next_record()? {
                NextRecord::Framed(text) => {
                    self.pending = text;
                    self.emitted += 1;
                    return Ok(true);
                }
                NextRecord::Skipped { id, why } => self.skip(id, &why),
                NextRecord::Passed => {}
                NextRecord::End => return Ok(false),
            }
        }
    }

    fn finish(&mut self) -> Result<(), Error> {
        self.finished = true;
        if self.failed > 0 {
            log::warn!(
                "database import skipped {} of {} games that could not be read (first ids {:?})",
                self.failed,
                self.failed + self.emitted,
                self.failed_ids
            );
        }
        if self.emitted == 0 && self.failed > 0 {
            return Err(Error::DatabaseImport(DatabaseImportFailure::NoGames));
        }
        self.report
            .skipped
            .fetch_add(self.failed, Ordering::Relaxed);
        Ok(())
    }

    fn fail(&mut self, error: Error) -> std::io::Error {
        self.finished = true;
        let message = error.to_string();
        if let Ok(mut slot) = self.report.failure.lock() {
            *slot = Some(error);
        }
        std::io::Error::other(message)
    }
}

impl<R: GameRecords> std::io::Read for PgnStream<R> {
    fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
        if self.at == self.pending.len() {
            if self.finished {
                return Ok(0);
            }
            self.pending.clear();
            self.at = 0;
            match self.fill() {
                Ok(true) => {}
                Ok(false) => {
                    return match self.finish() {
                        Ok(()) => Ok(0),
                        Err(error) => Err(self.fail(error)),
                    }
                }
                Err(error) => return Err(self.fail(error)),
            }
        }
        let count = buffer.len().min(self.pending.len() - self.at);
        buffer[..count].copy_from_slice(&self.pending[self.at..self.at + count]);
        self.at += count;
        Ok(count)
    }
}

/// Whether `name` may stand as a PGN tag name: ASCII letters, digits and `_`, at least one. Both
/// readers refuse a game with any other tag name, which the PGN parser could misread.
pub(super) fn is_pgn_tag_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
}

#[cfg(test)]
mod tests {
    use std::io::Read as _;

    use super::*;

    /// Deleted records without end; cancels the import once `cancel_after` have been read.
    struct DeletedForever {
        read: usize,
        cancel_after: usize,
        cancellation: CancellationToken,
    }

    impl GameRecords for DeletedForever {
        fn next_record(&mut self) -> Result<NextRecord, Error> {
            self.read += 1;
            if self.read == self.cancel_after {
                self.cancellation.cancel();
            }
            Ok(NextRecord::Passed)
        }
    }

    #[test]
    fn a_cancel_during_a_run_of_deleted_records_stops_at_the_next_record() {
        let cancellation = CancellationToken::new();
        let report = Arc::new(ReadReport::default());
        let records = DeletedForever {
            read: 0,
            cancel_after: 1000,
            cancellation: cancellation.clone(),
        };
        let mut stream = PgnStream::new(records, Arc::clone(&report), cancellation);
        let mut text = String::new();
        assert!(stream.read_to_string(&mut text).is_err());
        assert_eq!(stream.records.read, 1000);
        assert!(matches!(report.take_failure(), Some(Error::Cancellation)));
    }
}
