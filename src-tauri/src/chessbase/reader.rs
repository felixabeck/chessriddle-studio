//! Reads a staged ChessBase database as PGN text for the import pipeline.
//!
//! Every record is rendered by `cbvault` and then re-framed here before it reaches the PGN parser,
//! so one damaged record can fail only itself: it cannot split a game in two, merge two games, or
//! stop the import with a parse error.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use cbvault::bridge::{Database, GameBuf, ReadMode};
use cbvault::pgn::PgnOptions;
use cbvault_format::game::RecordKind;

use super::staging::{reading_failure, StagedDatabase};
use crate::error::{ChessBaseImportFailure, Error};

/// How many failed game ids the summary log names.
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

/// A staged database as a stream of PGN games, in record order.
pub(crate) struct ChessBasePgnReader {
    // Declaration order is drop order: the database's files close before the staging folder that
    // holds them is removed (Windows cannot remove an open file).
    database: Database,
    // Held for its drop: the staging folder goes when the reader does.
    _staged: StagedDatabase,
    next: u32,
    records: u32,
    game: GameBuf,
    pending: Vec<u8>,
    at: usize,
    finished: bool,
    emitted: u64,
    failed: u64,
    failed_ids: Vec<u32>,
    report: Arc<ReadReport>,
}

impl ChessBasePgnReader {
    /// Opens the staged set without file mappings.
    pub(crate) fn open(staged: StagedDatabase, report: Arc<ReadReport>) -> Result<Self, Error> {
        let database = Database::open_with_mode(staged.headers(), ReadMode::Positioned)
            .map_err(reading_failure)?;
        let records = database.records();
        Ok(Self {
            database,
            _staged: staged,
            next: 1,
            records,
            game: GameBuf::new(),
            pending: Vec::new(),
            at: 0,
            finished: false,
            emitted: 0,
            failed: 0,
            failed_ids: Vec::new(),
            report,
        })
    }

    fn skip(&mut self, id: u32, why: &dyn std::fmt::Display) {
        self.failed += 1;
        if self.failed_ids.len() < LOGGED_FAILED_IDS {
            self.failed_ids.push(id);
            log::debug!("ChessBase import skipped game {id}: {why}");
        }
    }

    /// Renders the next game into `pending`. `Ok(false)` at the end of the database.
    fn fill(&mut self) -> Result<bool, Error> {
        while self.next <= self.records {
            let id = self.next;
            self.next += 1;
            let header = match self.database.header_ref(id) {
                Ok(header) => header,
                Err(error) if is_fatal(&error) => return Err(reading_failure(error)),
                Err(error) => {
                    self.skip(id, &error);
                    continue;
                }
            };
            if header.is_deleted()
                || !matches!(header.kind(), RecordKind::Game | RecordKind::Analysis)
            {
                continue;
            }
            let options = PgnOptions { gui_tags: true };
            match self
                .database
                .game_pgn_with_options(id, &mut self.game, true, options)
            {
                Ok(rendered) => {
                    if frame_game(&rendered, &mut self.pending) {
                        self.emitted += 1;
                        return Ok(true);
                    }
                    self.skip(id, &"its PGN framing was refused");
                }
                Err(error) if is_fatal(&error) => return Err(reading_failure(error)),
                Err(error) => self.skip(id, &error),
            }
        }
        Ok(false)
    }

    fn finish(&mut self) -> Result<(), Error> {
        self.finished = true;
        if self.failed > 0 {
            log::warn!(
                "ChessBase import skipped {} of {} games that could not be read (first ids {:?})",
                self.failed,
                self.failed + self.emitted,
                self.failed_ids
            );
        }
        if self.emitted == 0 && self.failed > 0 {
            return Err(Error::ChessBaseImport(ChessBaseImportFailure::NoGames));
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

impl std::io::Read for ChessBasePgnReader {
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

/// An error that ends the whole import rather than one game: the operating system refused a read,
/// or a file of the set is gone. The reader reads only the complete staged copy, so a record whose
/// offset points past the end of a file (`Truncated`) is damage in that record.
fn is_fatal(error: &cbvault_format::Error) -> bool {
    matches!(
        error,
        cbvault_format::Error::Io { .. } | cbvault_format::Error::MissingFile { .. }
    )
}

/// Appends one rendered game to `out` in framing the PGN parser cannot misread, or leaves `out`
/// untouched and returns `false`.
///
/// The tag block is rewritten in standard PGN escaping: `cbvault` escapes `"`, `[` and `]` with a
/// backslash and leaves a backslash itself unescaped, which the parser would read as an escape.
/// A tag line that does not have the `[Name "value"]` shape (a line break inside a name, say)
/// refuses the game. The movetext must have no carriage return, no nested or unbalanced comment,
/// and no line outside a comment that is blank or starts a tag or an escape (`[` or `%`, after
/// any spaces or tabs): the parser ends a game at such a line.
pub(crate) fn frame_game(rendered: &str, out: &mut Vec<u8>) -> bool {
    if rendered.contains('\r') {
        return false;
    }
    let start = out.len();
    let mut lines = rendered.lines();
    let mut movetext_first = None;
    for line in lines.by_ref() {
        if line.is_empty() {
            break;
        }
        if !line.starts_with('[') {
            movetext_first = Some(line);
            break;
        }
        if !push_tag(line, out) {
            out.truncate(start);
            return false;
        }
    }
    out.push(b'\n');
    // Blank lines at the end only close the game; a blank line before more movetext would end it
    // early.
    let mut movetext: Vec<&str> = movetext_first.into_iter().chain(lines).collect();
    while movetext
        .last()
        .is_some_and(|line| line.trim_start_matches([' ', '\t']).is_empty())
    {
        movetext.pop();
    }
    let mut in_comment = false;
    for line in movetext {
        let start_of_text = line.trim_start_matches([' ', '\t']);
        if !in_comment
            && (start_of_text.is_empty()
                || start_of_text.starts_with('[')
                || start_of_text.starts_with('%'))
        {
            out.truncate(start);
            return false;
        }
        for character in line.chars() {
            match character {
                '{' if in_comment => {
                    out.truncate(start);
                    return false;
                }
                '{' => in_comment = true,
                '}' if !in_comment => {
                    out.truncate(start);
                    return false;
                }
                '}' => in_comment = false,
                _ => {}
            }
        }
        out.extend_from_slice(line.as_bytes());
        out.push(b'\n');
    }
    if in_comment {
        out.truncate(start);
        return false;
    }
    out.push(b'\n');
    true
}

/// Rewrites one `cbvault` tag line in standard escaping. `false` if it is not a tag line.
fn push_tag(line: &str, out: &mut Vec<u8>) -> bool {
    let Some(inner) = line
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix("\"]"))
    else {
        return false;
    };
    let Some((name, raw)) = inner.split_once(" \"") else {
        return false;
    };
    if name.is_empty()
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
    {
        return false;
    }
    out.push(b'[');
    out.extend_from_slice(name.as_bytes());
    out.extend_from_slice(b" \"");
    let mut characters = raw.chars().peekable();
    while let Some(character) = characters.next() {
        // `cbvault` writes `\"`, `\[` and `\]`; any other backslash is the name's own.
        let value = match (character, characters.peek()) {
            ('\\', Some(&next)) if matches!(next, '"' | '[' | ']') => {
                characters.next();
                next
            }
            (character, _) => character,
        };
        match value {
            '"' => out.extend_from_slice(b"\\\""),
            '\\' => out.extend_from_slice(b"\\\\"),
            '\n' => return false,
            value => {
                let mut encoded = [0u8; 4];
                out.extend_from_slice(value.encode_utf8(&mut encoded).as_bytes());
            }
        }
    }
    out.extend_from_slice(b"\"]\n");
    true
}

#[cfg(test)]
mod tests {
    use super::frame_game;

    fn framed(rendered: &str) -> Option<String> {
        let mut out = b"before".to_vec();
        let accepted = frame_game(rendered, &mut out);
        let text = String::from_utf8(out).ok()?;
        let framed = text.strip_prefix("before")?.to_owned();
        if accepted {
            Some(framed)
        } else {
            assert_eq!(framed, "", "a refused game leaves the buffer as it was");
            None
        }
    }

    #[test]
    fn tags_are_rewritten_in_standard_escaping() {
        let rendered =
            "[Event \"Cup\\[A\\] \\\"x\\\" end\\\"]\n[White \"Back\\slash\"]\n\n1. e4 {ok} *\n";
        assert_eq!(
            framed(rendered).as_deref(),
            Some(
                "[Event \"Cup[A] \\\"x\\\" end\\\\\"]\n[White \"Back\\\\slash\"]\n\n1. e4 {ok} *\n\n"
            )
        );
    }

    #[test]
    fn a_line_break_inside_a_tag_refuses_the_game() {
        assert_eq!(framed("[Event \"Open\n2024\"]\n\n1. e4 *\n"), None);
    }

    #[test]
    fn carriage_returns_and_bad_comments_refuse_the_game() {
        assert_eq!(framed("[Event \"A\"]\r\n\r\n1. e4 *\r\n"), None);
        assert_eq!(framed("[Event \"A\"]\n\n1. e4 {a {b} c} *\n"), None);
        assert_eq!(framed("[Event \"A\"]\n\n1. e4 } *\n"), None);
        assert_eq!(framed("[Event \"A\"]\n\n1. e4 {open *\n"), None);
        assert_eq!(framed("[Event \"A\"]\n\n1. e4\n[Event \"B\"] *\n"), None);
        assert_eq!(framed("[Event \"A\"]\n\n1. e4\n% escape *\n"), None);
    }

    #[test]
    fn indented_tags_escapes_and_blank_lines_outside_comments_refuse_the_game() {
        // The parser skips spaces and tabs before `[` or `%`, and a blank line after a result
        // ends the game: each would split one ChessBase record into two games.
        assert_eq!(framed("[Event \"A\"]\n\n1. e4\n  [Event \"B\"] *\n"), None);
        assert_eq!(framed("[Event \"A\"]\n\n1. e4\n\t% escape *\n"), None);
        assert_eq!(framed("[Event \"A\"]\n\n1. e4 *\n\n2. d4 *\n"), None);
        assert_eq!(framed("[Event \"A\"]\n\n1. e4 *\n \t\n*\n"), None);
        assert_eq!(
            framed("[Event \"A\"]\n\n1. e4 *\n\n \n").as_deref(),
            Some("[Event \"A\"]\n\n1. e4 *\n\n"),
            "blank lines at the end only close the game"
        );
        let rendered = "[Event \"A\"]\n\n1. e4 {one\n\n  [two]} *\n";
        assert_eq!(
            framed(rendered).as_deref(),
            Some("[Event \"A\"]\n\n1. e4 {one\n\n  [two]} *\n\n"),
            "inside a comment the same lines are text"
        );
    }

    #[test]
    fn a_comment_may_wrap_onto_a_line_that_starts_with_a_command() {
        let rendered = "[Event \"A\"]\n\n1. e4 {long text\n[%cal Ge2e4]} *\n";
        assert_eq!(
            framed(rendered).as_deref(),
            Some("[Event \"A\"]\n\n1. e4 {long text\n[%cal Ge2e4]} *\n\n")
        );
    }

    #[test]
    fn bad_tag_names_refuse_the_game() {
        assert_eq!(framed("[Ev ent \"A\"]\n\n*\n"), None);
        assert_eq!(framed("[ \"A\"]\n\n*\n"), None);
        assert_eq!(framed("[Event A]\n\n*\n"), None);
    }
}
