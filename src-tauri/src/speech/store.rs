//! The app-owned speech directory: which catalog artefacts (the speech helper, the recognizer, the
//! voices) are installed, and removing one.
//!
//! An artefact lives in `speech/<id>-<first 16 hex of its SHA-256>`, published complete by the
//! speech download class (`fs.rs`), with its full digest in `.sha256`. What is installed is read
//! from these directories, never from renderer state: a directory whose name or digest does not
//! parse is not an installed artefact.

use crate::error::Error;
use crate::infra::path_authority::AuthorizedDir;
use serde::{Deserialize, Serialize};
use specta::Type;
use std::ffi::OsStr;
use std::io::Read;
use std::path::Path;

/// The file inside an installed tree that holds its full SHA-256.
pub(crate) const DIGEST_FILE: &str = ".sha256";
/// Hex digits of the digest in a directory name: enough to keep two versions apart.
const NAME_DIGEST_LEN: usize = 16;
const MAX_ID_LEN: usize = 64;
const DIGEST_LEN: usize = 64;

/// One catalog artefact by its catalog id and the full SHA-256 of its archive.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SpeechArtefact {
    pub id: String,
    pub sha256: String,
}

impl SpeechArtefact {
    /// Checks the catalog id (lowercase letters, digits and inner hyphens, a portable directory
    /// name on every system) and the digest (64 lowercase hex digits).
    pub(crate) fn validated(id: &str, sha256: &str) -> Result<Self, Error> {
        let id_ok = !id.is_empty()
            && id.len() <= MAX_ID_LEN
            && !id.starts_with('-')
            && !id.ends_with('-')
            && id
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-');
        if !id_ok {
            return Err(Error::InvalidInput(format!(
                "{id:?} is no speech catalog id"
            )));
        }
        if !is_digest(sha256) {
            return Err(Error::InvalidInput(format!(
                "{sha256:?} is no SHA-256 for {id}"
            )));
        }
        Ok(Self {
            id: id.to_owned(),
            sha256: sha256.to_owned(),
        })
    }

    /// The directory the artefact is published as.
    pub(crate) fn directory_name(&self) -> String {
        format!("{}-{}", self.id, &self.sha256[..NAME_DIGEST_LEN])
    }
}

fn is_digest(value: &str) -> bool {
    value.len() == DIGEST_LEN
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

/// The id and digest prefix a directory name stands for, if it is an artefact's.
fn parse_directory_name(name: &str) -> Option<(&str, &str)> {
    let (id, prefix) = name.rsplit_once('-')?;
    (prefix.len() == NAME_DIGEST_LEN && prefix.bytes().all(|byte| byte.is_ascii_hexdigit()))
        .then_some((id, prefix))
}

/// The installed artefacts: every directory whose name parses and whose `.sha256` holds a full
/// digest that begins with the name's prefix. Staging directories and anything else are skipped.
pub(crate) fn installed(directory: &AuthorizedDir) -> Result<Vec<SpeechArtefact>, Error> {
    let entries =
        directory.entries(&mut |name| name.to_str().and_then(parse_directory_name).is_some())?;
    let mut artefacts = Vec::new();
    for entry in entries {
        if entry.kind != crate::infra::fs::DirectoryEntryKind::Directory {
            continue;
        }
        let Some(name) = entry.name.to_str() else {
            continue;
        };
        let Some((id, prefix)) = parse_directory_name(name) else {
            continue;
        };
        let Ok(mut file) = directory.open_regular_relative(&Path::new(name).join(DIGEST_FILE))
        else {
            continue;
        };
        let mut digest = String::new();
        // One more byte than a digest: a longer file is not a digest.
        if (&mut file)
            .take(DIGEST_LEN as u64 + 1)
            .read_to_string(&mut digest)
            .is_err()
        {
            continue;
        }
        if !is_digest(&digest) || !digest.starts_with(&prefix.to_ascii_lowercase()) {
            continue;
        }
        if let Ok(artefact) = SpeechArtefact::validated(id, &digest) {
            artefacts.push(artefact);
        }
    }
    artefacts.sort_by(|a, b| a.id.cmp(&b.id).then_with(|| a.sha256.cmp(&b.sha256)));
    Ok(artefacts)
}

/// Removes an installed artefact's tree; false when it is not there. The caller stops the helper
/// first, so no file of the tree is open.
pub(crate) fn remove(directory: &AuthorizedDir, artefact: &SpeechArtefact) -> Result<bool, Error> {
    let name = artefact.directory_name();
    let entries = directory.entries(&mut |leaf| leaf == OsStr::new(&name))?;
    let Some(entry) = entries
        .into_iter()
        .find(|entry| entry.kind == crate::infra::fs::DirectoryEntryKind::Directory)
    else {
        return Ok(false);
    };
    directory.remove_dir_identified_pair(OsStr::new(&name), entry.identity)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIGEST: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn ids_and_digests_are_checked() {
        assert!(SpeechArtefact::validated("voice-de-thorsten", DIGEST).is_ok());
        for id in [
            "",
            "-x",
            "x-",
            "Voice",
            "a b",
            "a/b",
            "a.b",
            &"x".repeat(65),
        ] {
            assert!(SpeechArtefact::validated(id, DIGEST).is_err(), "{id:?}");
        }
        for digest in [
            "",
            &DIGEST[1..],
            &DIGEST.to_ascii_uppercase(),
            &format!("{}g", &DIGEST[1..]),
        ] {
            assert!(
                SpeechArtefact::validated("voice", digest).is_err(),
                "{digest:?}"
            );
        }
    }

    #[test]
    fn a_directory_name_parses_back_to_its_id_and_prefix() {
        let artefact = SpeechArtefact::validated("voice-de-thorsten", DIGEST).unwrap();
        let name = artefact.directory_name();
        assert_eq!(name, "voice-de-thorsten-0123456789abcdef");
        assert_eq!(
            parse_directory_name(&name),
            Some(("voice-de-thorsten", "0123456789abcdef"))
        );
        assert_eq!(parse_directory_name(".archive-x"), None);
        assert_eq!(parse_directory_name("voice-de-thorsten-0123"), None);
    }

    /// A speech directory in a fresh app-data directory, with its path for arranging trees.
    fn speech_dir() -> (tempfile::TempDir, AuthorizedDir, std::path::PathBuf) {
        use crate::infra::path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
        };
        let root = tempfile::tempdir().unwrap();
        let directory = ensure_app_owned_default_dir(
            &AppDataDir::for_test(root.path()),
            AppOwnedDefaultRoot::Speech,
        )
        .unwrap();
        let path = directory.path().to_path_buf();
        (root, directory, path)
    }

    fn arrange(path: &Path, name: &str, digest: Option<&str>) {
        std::fs::create_dir(path.join(name)).unwrap();
        std::fs::write(path.join(name).join("model.onnx"), b"model").unwrap();
        if let Some(digest) = digest {
            std::fs::write(path.join(name).join(DIGEST_FILE), digest).unwrap();
        }
    }

    #[test]
    fn only_complete_trees_whose_digest_matches_their_name_are_installed() {
        let (_root, directory, path) = speech_dir();
        let other = "fedcba9876543210".repeat(4);
        arrange(&path, "voice-de-thorsten-0123456789abcdef", Some(DIGEST));
        arrange(&path, "voice-en-cori-fedcba9876543210", Some(&other));
        // No digest file: an install that never finished.
        arrange(&path, "voice-fr-siwis-0123456789abcdef", None);
        // A digest that does not begin with the name's prefix.
        arrange(&path, "voice-it-paola-0123456789abcdef", Some(&other));
        // A digest with a byte too many.
        arrange(
            &path,
            "voice-nl-pim-0123456789abcdef",
            Some(&format!("{DIGEST}0")),
        );
        // A name that is no artefact's, and a plain file with an artefact's name.
        arrange(&path, ".archive-staging", Some(DIGEST));
        std::fs::write(path.join("voice-pl-darkman-0123456789abcdef"), DIGEST).unwrap();

        assert_eq!(
            installed(&directory).unwrap(),
            [
                SpeechArtefact::validated("voice-de-thorsten", DIGEST).unwrap(),
                SpeechArtefact::validated("voice-en-cori", &other).unwrap(),
            ]
        );
    }

    #[test]
    fn removing_takes_away_exactly_the_named_tree() {
        let (_root, directory, path) = speech_dir();
        let thorsten = SpeechArtefact::validated("voice-de-thorsten", DIGEST).unwrap();
        let newer = SpeechArtefact::validated("voice-de-thorsten", &"f".repeat(64)).unwrap();
        arrange(&path, &thorsten.directory_name(), Some(DIGEST));
        arrange(&path, &newer.directory_name(), Some(&newer.sha256));

        assert!(remove(&directory, &thorsten).unwrap());
        assert!(!remove(&directory, &thorsten).unwrap());
        assert_eq!(installed(&directory).unwrap(), [newer]);
    }
}
