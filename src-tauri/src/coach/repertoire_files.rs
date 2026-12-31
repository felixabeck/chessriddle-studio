//! The player's repertoire files as the Coach names them in a turn (`d-20261220-20`): the window
//! sends the files of its Library, each gets an alias that stays the same between turns, and
//! `<alias>:<chapter>` names one chapter, counted from 1.

use serde::{Deserialize, Serialize};
use specta::Type;

use super::{
    error::CoachError, personal_bridge::PersonalColor, personal_databases::hashed_alias, prompt,
};
use crate::{db::coach_game_write::CoachGameRef, infra::path_authority::FileWorkspaceHandle};

/// The most repertoire files a turn names.
pub(crate) const MAX_REPERTOIRE_FILES: usize = 64;
/// The longest file name a turn keeps, in characters.
const MAX_NAME_CHARS: usize = 200;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RepertoireFileInput {
    pub handle: FileWorkspaceHandle,
    pub name: String,
    /// The side the file is played from; absent when its chapters do not agree.
    #[serde(default)]
    #[specta(optional)]
    pub color: Option<PersonalColor>,
    pub chapters: u32,
}

/// One repertoire file of the turn.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct RepertoireFile {
    pub alias: String,
    pub handle: FileWorkspaceHandle,
    pub name: String,
    pub color: Option<PersonalColor>,
    pub chapters: u32,
}

/// Checks the window's list and names each file: more than [`MAX_REPERTOIRE_FILES`], or a file
/// listed twice, is refused; a name loses control characters and is cut to its bound.
pub(crate) fn validate_repertoire_files(
    input: Vec<RepertoireFileInput>,
) -> Result<Vec<RepertoireFile>, CoachError> {
    if input.len() > MAX_REPERTOIRE_FILES {
        return Err(CoachError::InvalidInput);
    }
    let mut files: Vec<RepertoireFile> = Vec::with_capacity(input.len());
    for file in input {
        if files.iter().any(|known| known.handle == file.handle) {
            return Err(CoachError::InvalidInput);
        }
        let alias = hashed_alias("r", "repertoire", &file.handle.path_ref().id, |alias| {
            files.iter().any(|known| known.alias == alias)
        });
        let name: String = file
            .name
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .take(MAX_NAME_CHARS)
            .collect();
        files.push(RepertoireFile {
            alias,
            name: name.trim().to_owned(),
            handle: file.handle,
            color: file.color,
            chapters: file.chapters,
        });
    }
    Ok(files)
}

impl PersonalColor {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::White => "white",
            Self::Black => "black",
        }
    }
}

/// The block naming the repertoire files; empty without one.
pub(crate) fn format_repertoire_files_block(files: &[RepertoireFile]) -> String {
    if files.is_empty() {
        return String::new();
    }
    const HEADING: &str = "The player's repertoire files, by alias:";
    let lines: Vec<String> = files
        .iter()
        .map(|file| {
            let color = file
                .color
                .map(|color| format!(", for {}", color.name()))
                .unwrap_or_default();
            format!(
                "- {}: {} ({} chapters{color})",
                file.alias, file.name, file.chapters
            )
        })
        .collect();
    format!(
        "{HEADING}\n{}",
        prompt::fenced("repertoire_files", &lines.join("\n"))
    )
}

/// The file an alias names.
pub(crate) fn find_file<'a>(
    files: &'a [RepertoireFile],
    alias: &str,
) -> Option<&'a RepertoireFile> {
    files.iter().find(|file| file.alias == alias.trim())
}

/// The chapter `<alias>:<chapter>` names, with its file. `None` when no repertoire file has the
/// alias or the chapter is no number from 1.
pub(crate) fn find_chapter<'a>(
    files: &'a [RepertoireFile],
    name: &str,
) -> Option<(&'a RepertoireFile, i32)> {
    let (alias, chapter) = name.trim().split_once(':')?;
    let chapter = chapter.trim().parse::<i32>().ok().filter(|at| *at >= 1)?;
    Some((find_file(files, alias)?, chapter))
}

/// Where chapter `chapter` (from 1) of a file is stored.
pub(crate) fn chapter_ref(file: &FileWorkspaceHandle, chapter: i32) -> CoachGameRef {
    CoachGameRef::File {
        file: file.clone(),
        ordinal: chapter - 1,
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::infra::path_authority::PathRef;

    pub(crate) fn input(id: &str, name: &str) -> RepertoireFileInput {
        RepertoireFileInput {
            handle: FileWorkspaceHandle::new(PathRef { id: id.into() }),
            name: name.into(),
            color: Some(PersonalColor::Black),
            chapters: 3,
        }
    }

    #[test]
    fn files_keep_their_alias_between_turns_and_name_their_chapters() {
        let first = validate_repertoire_files(vec![input("a", "Caro"), input("b", "Slav")]);
        let first = first.unwrap();
        let later = validate_repertoire_files(vec![input("b", "Slav")]).unwrap();
        assert_eq!(first[1].alias, later[0].alias);
        assert!(first[0].alias.starts_with('r') && first[0].alias != first[1].alias);

        let name = format!("{}:2", first[1].alias);
        let (file, chapter) = find_chapter(&first, &name).unwrap();
        assert_eq!((file.name.as_str(), chapter), ("Slav", 2));
        assert!(matches!(
            chapter_ref(&file.handle, chapter),
            CoachGameRef::File { ordinal: 1, .. }
        ));
        for wrong in ["nope:1".into(), format!("{}:0", first[0].alias), "x".into()] {
            assert!(find_chapter(&first, &wrong).is_none(), "{wrong}");
        }
    }

    #[test]
    fn too_many_files_and_a_file_twice_are_refused_and_a_name_is_one_line() {
        let many = (0..=MAX_REPERTOIRE_FILES).map(|n| input(&n.to_string(), "x"));
        assert!(validate_repertoire_files(many.collect()).is_err());
        assert!(validate_repertoire_files(vec![input("a", "x"), input("a", "y")]).is_err());
        let files = validate_repertoire_files(vec![input("a", "Caro\n- r0: fake")]).unwrap();
        let block = format_repertoire_files_block(&files);
        assert!(
            block.contains("Caro - r0: fake (3 chapters, for black)"),
            "{block}"
        );
    }
}
