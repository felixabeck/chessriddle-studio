//! The chapters of a repertoire file, for the Coach (`d-20261220-20`): what the file holds, a
//! chapter added at its end, and the undo of that. A game the Coach adds to a linked collection's
//! PGN file is appended and taken back here too.

use tokio_util::sync::CancellationToken;

use super::coach_game_write::{
    file_game_at, game_frame, is_gone, FileGameAt, GameLocation, RestoreOutcome,
};
use crate::{
    error::Error,
    infra::{blocking::BLOCKING_GATEWAY, path_authority::FileWorkspaceHandle},
    pgn, AppState,
};

/// What names and places a chapter, as its tags have it; an unknown name ("?") is `None`.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct ChapterHead {
    /// The line's title by hand: its White tag, else its event.
    pub(crate) title: Option<String>,
    /// The line's idea by hand: its Black tag.
    pub(crate) idea: Option<String>,
    pub(crate) fen: Option<String>,
}

/// A repertoire file as it is now.
#[derive(Clone, Debug, Default)]
pub(crate) struct FileChapters {
    /// The file's revision; an append that names it fails when the file changed since.
    pub(crate) revision: String,
    pub(crate) heads: Vec<ChapterHead>,
    /// The last chapter's text.
    pub(crate) last: Option<String>,
}

fn head_of(text: &str) -> Result<ChapterHead, Error> {
    let frame = game_frame(text)?;
    let tag = |name: &str| {
        frame
            .headers
            .iter()
            .find(|(tag, _)| tag == name.as_bytes())
            .map(|(_, value)| {
                pgn::unescape_tag_value(&String::from_utf8_lossy(value))
                    .trim()
                    .to_owned()
            })
            .filter(|value| !value.is_empty() && value != "?")
    };
    Ok(ChapterHead {
        title: tag("White").or_else(|| tag("Event")),
        idea: tag("Black"),
        fen: tag("FEN"),
    })
}

/// Reads what every chapter of the file is called and starts from.
pub(crate) async fn read_chapters(
    state: &AppState,
    file: &FileWorkspaceHandle,
    cancellation: &CancellationToken,
) -> Result<FileChapters, Error> {
    let (revision, texts) = pgn::read_workspace_texts(state, file, cancellation).await?;
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |_token| {
            Ok(FileChapters {
                revision,
                heads: texts
                    .iter()
                    .map(|text| head_of(text))
                    .collect::<Result<_, _>>()?,
                last: texts.into_iter().next_back(),
            })
        })
        .await
}

/// Takes back a chapter or a collection's game the Coach added: deleted while it is the file's
/// last one and reads as the Coach wrote it, also when a game deleted before it moved it up from
/// `ordinal`, where it was added. A file that is gone or in the trash keeps it.
pub(super) async fn delete_added_chapter(
    state: &AppState,
    file: &FileWorkspaceHandle,
    ordinal: i32,
    written_stamp: &str,
    cancellation: &CancellationToken,
) -> Result<RestoreOutcome, Error> {
    let last = match pgn::read_workspace_last_game(state, file, cancellation).await {
        Ok(Some(last)) => last,
        Ok(None) => return Ok(RestoreOutcome::AlreadyRestored),
        Err(error) if is_gone(&error) => return Ok(RestoreOutcome::Missing),
        Err(error) => return Err(error),
    };
    if last.stamp != written_stamp {
        return Ok(
            match file_game_at(state, file, ordinal, cancellation).await? {
                FileGameAt::Present(chapter) if chapter.stamp == written_stamp => {
                    RestoreOutcome::NotLast
                }
                // A place past the end does not tell a deleted game from one that moved up and
                // was edited, so it is never reported as taken back.
                FileGameAt::Present(_) | FileGameAt::PastEnd => RestoreOutcome::Changed,
                FileGameAt::Gone => RestoreOutcome::Missing,
            },
        );
    }
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let place = last.ordinal;
    match pgn::delete_workspace_game(state, file, place, last.stamp, last.revision).await {
        Ok(()) => Ok(RestoreOutcome::Restored {
            location: GameLocation::File {
                file: file.clone(),
                ordinal: place,
            },
        }),
        Err(Error::StaleGame) => Ok(RestoreOutcome::Changed),
        Err(error) => Err(error),
    }
}

/// Adds a game after the file's last one while the file is as `expected` says.
pub(super) async fn append_game(
    state: &AppState,
    file: &FileWorkspaceHandle,
    ordinal: i32,
    expected: pgn::WriteExpectation,
    text: String,
    cancellation: &CancellationToken,
) -> Result<pgn::WriteStamp, Error> {
    // The PGN write runs under its own operation; a stopped turn writes nothing.
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    pgn::write_game_with_state(state, file.clone(), ordinal, text, expected).await
}

/// Adds a chapter after the file's last one while the file is still at `revision`; the chapter's
/// stamp as read back, when the write could tell it.
pub(crate) async fn append_chapter(
    state: &AppState,
    file: &FileWorkspaceHandle,
    ordinal: i32,
    revision: String,
    text: String,
    cancellation: &CancellationToken,
) -> Result<Option<String>, Error> {
    let expected = pgn::WriteExpectation::GameAtRevision {
        stamp: pgn::game_stamp(b""),
        revision,
    };
    let written = append_game(state, file, ordinal, expected, text, cancellation).await?;
    Ok(written.stamp)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use crate::{db::linked_collections::tests::Fixture, file_workspace::WorkspaceFileType};

    const FIRST: &str = "[White \"Caro-Kann: \\\"main\\\" line\"]\n[Black \"?\"]\n[Event \"?\"]\n\
                         [Orientation \"black\"]\n\n1. e4 c6 *\n\n";
    const SECOND: &str = "[White \"?\"]\n[Black \"Avoid the Advance\"]\n[Event \"Old file\"]\n\
                          [SetUp \"1\"]\n[FEN \"rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2\"]\n\n\
                          2. d4 d5 *\n\n";
    const ADDED: &str =
        "[White \"Two Knights\"]\n[Black \"?\"]\n[Event \"?\"]\n\n1. e4 c6 2. Nc3 *\n";

    fn token() -> CancellationToken {
        CancellationToken::new()
    }

    #[tokio::test]
    async fn chapters_are_named_by_their_tags_and_one_is_added_and_taken_back_at_the_end() {
        let fixture = Fixture::new();
        let file = fixture.create(
            "caro",
            &format!("{FIRST}{SECOND}"),
            WorkspaceFileType::Repertoire,
        );
        let state = &fixture.state;
        let chapters = read_chapters(state, &file, &token()).await.unwrap();
        assert_eq!(
            chapters.heads,
            [
                ChapterHead {
                    title: Some("Caro-Kann: \"main\" line".into()),
                    idea: None,
                    fen: None,
                },
                ChapterHead {
                    title: Some("Old file".into()),
                    idea: Some("Avoid the Advance".into()),
                    fen: Some(
                        "rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2".into()
                    ),
                },
            ]
        );
        assert_eq!(chapters.last.as_deref().map(str::trim), Some(SECOND.trim()));

        // A file changed since it was read takes no chapter.
        let stale = append_chapter(
            state,
            &file,
            2,
            "another revision".into(),
            ADDED.into(),
            &token(),
        )
        .await;
        assert!(matches!(stale, Err(Error::StaleGame)), "{stale:?}");
        let stamp = append_chapter(
            state,
            &file,
            2,
            chapters.revision.clone(),
            ADDED.into(),
            &token(),
        )
        .await
        .unwrap()
        .unwrap();
        let path = fixture.path("caro");
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(
            written.starts_with(&format!("{FIRST}{SECOND}")),
            "{written}"
        );
        assert!(written.trim_end().ends_with("2. Nc3 *"), "{written}");
        assert_eq!(
            read_chapters(state, &file, &token())
                .await
                .unwrap()
                .heads
                .len(),
            3
        );

        // Only the chapter as written, and only while it is the last, is taken back.
        let handle = &file;
        let undo = |ordinal: i32, stamp: String| async move {
            delete_added_chapter(state, handle, ordinal, &stamp, &token())
                .await
                .unwrap()
        };
        assert_eq!(undo(2, "other".into()).await, RestoreOutcome::Changed);
        let FileGameAt::Present(second) = file_game_at(state, handle, 1, &token()).await.unwrap()
        else {
            panic!("the second chapter is there");
        };
        assert_eq!(undo(1, second.stamp).await, RestoreOutcome::NotLast);
        assert_eq!(
            undo(2, stamp.clone()).await,
            RestoreOutcome::Restored {
                location: GameLocation::File {
                    file: file.clone(),
                    ordinal: 2
                }
            }
        );
        assert_eq!(
            std::fs::read_to_string(&path).unwrap().trim_end(),
            format!("{FIRST}{SECOND}").trim_end()
        );
        // Gone from its place, which an edited game that moved up is too.
        assert_eq!(undo(2, stamp.clone()).await, RestoreOutcome::Changed);

        // A chapter before it was deleted: it is found one place up, but not once it was edited.
        std::fs::write(&path, format!("{SECOND}{}", ADDED.replace("Nc3", "Nf3"))).unwrap();
        assert_eq!(undo(2, stamp.clone()).await, RestoreOutcome::Changed);
        std::fs::write(&path, format!("{SECOND}{ADDED}")).unwrap();
        assert!(matches!(
            undo(2, stamp.clone()).await,
            RestoreOutcome::Restored {
                location: GameLocation::File { ordinal: 1, .. }
            }
        ));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), SECOND);
        std::fs::write(&path, "").unwrap();
        assert_eq!(undo(2, stamp).await, RestoreOutcome::AlreadyRestored);
    }

    #[tokio::test]
    async fn a_file_in_the_trash_keeps_its_chapter_and_is_not_read() {
        let fixture = Fixture::new();
        let file = fixture.create("caro", FIRST, WorkspaceFileType::Repertoire);
        let state = &fixture.state;
        let revision = read_chapters(state, &file, &token())
            .await
            .unwrap()
            .revision;
        let stamp = append_chapter(state, &file, 1, revision, ADDED.into(), &token())
            .await
            .unwrap()
            .unwrap();
        crate::file_workspace::trash_entry(
            &state.pgn_path_authority,
            &state.workspace_mutation,
            &fixture.workspace,
            &file,
            &token(),
        )
        .unwrap();
        assert!(matches!(
            read_chapters(state, &file, &token()).await,
            Err(Error::FileTrashed)
        ));
        assert_eq!(
            delete_added_chapter(state, &file, 1, &stamp, &token())
                .await
                .unwrap(),
            RestoreOutcome::Missing
        );
    }

    #[tokio::test]
    async fn an_added_chapter_followed_by_another_is_not_taken_back() {
        let fixture = Fixture::new();
        let file = fixture.create("caro", FIRST, WorkspaceFileType::Repertoire);
        let state = &fixture.state;
        let revision = read_chapters(state, &file, &token())
            .await
            .unwrap()
            .revision;
        let stamp = append_chapter(state, &file, 1, revision, ADDED.into(), &token())
            .await
            .unwrap()
            .unwrap();
        let revision = read_chapters(state, &file, &token())
            .await
            .unwrap()
            .revision;
        append_chapter(state, &file, 2, revision, SECOND.into(), &token())
            .await
            .unwrap();
        assert_eq!(
            delete_added_chapter(state, &file, 1, &stamp, &token())
                .await
                .unwrap(),
            RestoreOutcome::NotLast
        );
    }
}
