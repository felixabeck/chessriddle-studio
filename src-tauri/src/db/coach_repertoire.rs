//! The chapters of a repertoire file, for the Coach (`d-20261220-20`): what the file holds, a
//! chapter added at its end, and the undo of that.

use tokio_util::sync::CancellationToken;

use super::coach_game_write::{file_game_at, game_frame, FileGameAt, GameLocation, RestoreOutcome};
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

/// Takes back a chapter the Coach added: deleted while it is the file's last one and reads as the
/// Coach wrote it. A file that is gone or in the trash keeps its chapter.
pub(super) async fn delete_added_chapter(
    state: &AppState,
    file: &FileWorkspaceHandle,
    ordinal: i32,
    written_stamp: &str,
    cancellation: &CancellationToken,
) -> Result<RestoreOutcome, Error> {
    let chapter = match file_game_at(state, file, ordinal, cancellation).await? {
        FileGameAt::Present(chapter) => chapter,
        FileGameAt::PastEnd => return Ok(RestoreOutcome::AlreadyRestored),
        FileGameAt::Gone => return Ok(RestoreOutcome::Missing),
    };
    if chapter.stamp != written_stamp {
        return Ok(RestoreOutcome::Changed);
    }
    if let Some(next) = ordinal.checked_add(1) {
        match file_game_at(state, file, next, cancellation).await? {
            FileGameAt::PastEnd => {}
            FileGameAt::Present(_) => return Ok(RestoreOutcome::NotLast),
            FileGameAt::Gone => return Ok(RestoreOutcome::Missing),
        }
    }
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let (stamp, revision) = (chapter.stamp, chapter.revision);
    match pgn::delete_workspace_game(state, file, ordinal, stamp, revision).await {
        Ok(()) => Ok(RestoreOutcome::Restored {
            location: GameLocation::File {
                file: file.clone(),
                ordinal,
            },
        }),
        Err(Error::StaleGame) => Ok(RestoreOutcome::Changed),
        Err(error) => Err(error),
    }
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
    // The PGN write runs under its own operation; a stopped turn writes nothing.
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let expected = pgn::WriteExpectation::GameAtRevision {
        stamp: pgn::game_stamp(b""),
        revision,
    };
    let written = pgn::write_game_with_state(state, file.clone(), ordinal, text, expected).await?;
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
        assert_eq!(undo(1, stamp.clone()).await, RestoreOutcome::Changed);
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
