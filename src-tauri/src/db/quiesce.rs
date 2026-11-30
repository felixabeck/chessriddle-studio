//! The scope one quiesce barrier covers, shared by the database repository, the search cache and
//! content validation.
//!
//! A barrier covers every directory of a subtree, matched against the immediate parent each
//! holder records. Matching by directory identity rather than by path prefix keeps nested
//! databases, case or short-name spellings and databases created inside the subtree while the
//! barrier stands all covered.

use std::collections::HashSet;
use std::fs::File;

use tokio_util::sync::CancellationToken;

use crate::error::Error;
use crate::infra::fs::{open_directory_at, read_directory_entries_at, DirectoryEntryKind};

/// Same bound as the PGN workspace listing and the folder-switch copy.
pub(crate) const MAX_QUIESCE_TREE_DEPTH: usize = 64;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(crate) struct QuiesceScope {
    directories: HashSet<(u64, u64)>,
}

impl QuiesceScope {
    /// Covers `root` and every directory below it, without following links. A directory that
    /// cannot be read or lies deeper than [`MAX_QUIESCE_TREE_DEPTH`] fails the scope, because a
    /// barrier that silently misses a branch would let a handle survive the rename.
    pub(crate) fn for_tree(root: &File, cancellation: &CancellationToken) -> Result<Self, Error> {
        let mut directories = HashSet::new();
        directories.insert(crate::infra::path_authority::opened_file_identity(root)?);
        collect_directories(root, 0, cancellation, &mut directories)?;
        Ok(Self { directories })
    }

    pub(crate) fn include_directory(&mut self, directory: (u64, u64)) {
        self.directories.insert(directory);
    }

    /// Whether a database whose immediate parent directory is `parent` lies inside the scope.
    pub(crate) fn covers_parent(&self, parent: (u64, u64)) -> bool {
        self.directories.contains(&parent)
    }

    pub(crate) fn overlaps(&self, other: &Self) -> bool {
        self.directories
            .iter()
            .any(|directory| other.directories.contains(directory))
    }
}

fn collect_directories(
    dir: &File,
    depth: usize,
    cancellation: &CancellationToken,
    directories: &mut HashSet<(u64, u64)>,
) -> Result<(), Error> {
    if depth >= MAX_QUIESCE_TREE_DEPTH {
        return Err(Error::Conflict(
            "database folder is nested too deeply to pause".into(),
        ));
    }
    let entries = read_directory_entries_at(dir, cancellation, None, &mut |_| true)?;
    for entry in entries {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        if entry.kind != DirectoryEntryKind::Directory {
            continue;
        }
        // Enumeration reports a symlink as `Other`, and the no-follow open refuses a junction
        // with `InvalidInput`, so a link never extends the scope: nothing behind it is listed.
        let child = match open_directory_at(dir, &entry.name, false) {
            Ok(child) => child,
            Err(error) if error.is_missing_entry() => continue,
            Err(error) if matches!(error.unlabelled(), Error::InvalidInput(_)) => continue,
            Err(error) => return Err(error),
        };
        if directories.insert(crate::infra::path_authority::opened_file_identity(&child)?) {
            collect_directories(&child, depth + 1, cancellation, directories)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tree_scope_covers_nested_directories_and_overlap_is_symmetric() {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("a/b/c")).unwrap();
        std::fs::create_dir(root.path().join("d")).unwrap();
        let open = |path: &std::path::Path| {
            crate::infra::path_authority::open_directory_for_identity_probe(path).unwrap()
        };
        let identity = |path: &std::path::Path| {
            crate::infra::path_authority::opened_file_identity(&open(path)).unwrap()
        };
        let scope = QuiesceScope::for_tree(&open(root.path()), &CancellationToken::new()).unwrap();
        for nested in ["", "a", "a/b", "a/b/c", "d"] {
            assert!(
                scope.covers_parent(identity(&root.path().join(nested))),
                "{nested} must be covered"
            );
        }
        let sub =
            QuiesceScope::for_tree(&open(&root.path().join("a/b")), &CancellationToken::new())
                .unwrap();
        assert!(!sub.covers_parent(identity(root.path())));
        assert!(scope.overlaps(&sub) && sub.overlaps(&scope));
        let other =
            QuiesceScope::for_tree(&open(&root.path().join("d")), &CancellationToken::new())
                .unwrap();
        assert!(!sub.overlaps(&other));
    }

    #[cfg(unix)]
    #[test]
    fn tree_scope_does_not_follow_directory_symlinks() {
        let root = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(outside.path(), root.path().join("link")).unwrap();
        let open = |path: &std::path::Path| {
            crate::infra::path_authority::open_directory_for_identity_probe(path).unwrap()
        };
        let scope = QuiesceScope::for_tree(&open(root.path()), &CancellationToken::new()).unwrap();
        let outside_identity =
            crate::infra::path_authority::opened_file_identity(&open(outside.path())).unwrap();
        assert!(!scope.covers_parent(outside_identity));
    }
}
