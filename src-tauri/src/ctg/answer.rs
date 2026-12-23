//! What the explorer shows of a ChessBase opening book for one position.

use crate::infra::path_authority::Place;
use serde::Serialize;
use shakmaty::{fen::Fen, san::SanPlus};
use specta::Type;

use super::{open_book, BookMark, Results};
use crate::{
    db::database_setup_to_chess,
    error::Error,
    infra::path_authority::{OpeningBookHandle, SharedPathAuthority},
};

/// A book the user added to the explorer: its handle and the file's name without the extension.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ExplorerBook {
    pub handle: OpeningBookHandle,
    pub name: String,
}

/// Games of a position or move by result, with the players' average rating where the book has it.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpeningBookFigures {
    pub white: u32,
    pub draw: u32,
    pub black: u32,
    pub average_rating: Option<u32>,
}

impl OpeningBookFigures {
    fn new(results: Results, average_rating: Option<u32>) -> Self {
        Self {
            white: results.white,
            draw: results.draw,
            black: results.black,
            average_rating,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpeningBookMove {
    pub san: String,
    pub figures: OpeningBookFigures,
    /// The move's annotation as a NAG number.
    pub annotation: Option<u8>,
    pub mark: Option<BookMark>,
}

/// A position that is not in the book has no games and no moves.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct OpeningBookPosition {
    pub figures: OpeningBookFigures,
    pub moves: Vec<OpeningBookMove>,
}

/// Answers one position. The book's files are opened for this answer only.
pub(crate) fn read_opening_book_blocking(
    authority: &SharedPathAuthority,
    book: &OpeningBookHandle,
    fen: &str,
) -> Result<OpeningBookPosition, Error> {
    // A board set up by hand may be no legal position; no book holds it.
    let Ok(position) = database_setup_to_chess(fen.parse::<Fen>()?.into_setup()) else {
        return Ok(OpeningBookPosition::default());
    };
    let source = authority.with_paths(&[Place::Stored(book.path_ref())], |authority| {
        authority.opening_book_source(book.path_ref())
    })??;
    let Some(found) = open_book(source)?.lookup(&position)? else {
        return Ok(OpeningBookPosition::default());
    };
    Ok(OpeningBookPosition {
        figures: OpeningBookFigures::new(found.results, found.average_rating),
        moves: found
            .moves
            .into_iter()
            .map(|entry| OpeningBookMove {
                san: SanPlus::from_move(position.clone(), &entry.played).to_string(),
                figures: OpeningBookFigures::new(entry.results, entry.average_rating),
                annotation: entry.annotation,
                mark: entry.mark,
            })
            .collect(),
    })
}
