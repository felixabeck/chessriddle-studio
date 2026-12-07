//! The process's one tablebase service, owned by application state.
//!
//! It holds the built-in set and every downloaded set it has loaded. Downloaded sets live in the
//! app-owned `endgame-tables` directory as `<set id>.tables`; the directory not existing means
//! "no downloaded sets". A set installed while the app runs is found the next time a command
//! asks whether a download family is ready, or when a probe misses a table.

use std::collections::BTreeSet;
use std::io::Read as _;
use std::sync::{Arc, Mutex};

use shakmaty_syzygy::SyzygyError;

use super::catalogue::{EndgameFamily, TableSource, BUILT_IN_SET, FAMILIES};
use super::table_set::MAX_SET_BYTES;
use super::tables::{LoadedSet, SetBytes, Tables};
use crate::error::Error;
use crate::infra::path_authority::{
    open_existing_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
};

/// Every Syzygy table with at most four pieces, as one table-set file.
static BUILT_IN_BYTES: &[u8] = include_bytes!("../../data/endgame/builtin.tables");

/// The extension of a downloaded set file: `<set id>.tables`.
pub const SET_EXTENSION: &str = "tables";

#[cfg(test)]
pub fn set_file_name(set_id: &str) -> String {
    format!("{set_id}.{SET_EXTENSION}")
}

/// The set id a file name stands for, when it is a set the catalogue downloads.
pub fn downloaded_set_id(file_name: &str) -> Option<&'static str> {
    let stem = file_name.strip_suffix(SET_EXTENSION)?.strip_suffix('.')?;
    download_set_ids().into_iter().find(|id| *id == stem)
}

/// The ids of every set the catalogue downloads.
pub fn download_set_ids() -> Vec<&'static str> {
    let mut ids: Vec<&'static str> = FAMILIES
        .iter()
        .filter_map(|family| match family.table_source() {
            TableSource::Download(id) => Some(id),
            TableSource::BuiltIn => None,
        })
        .collect();
    ids.sort_unstable();
    ids.dedup();
    ids
}

pub fn built_in_set() -> Result<LoadedSet, Error> {
    LoadedSet::parse(BUILT_IN_SET, SetBytes::Static(BUILT_IN_BYTES))
        .map_err(|error| Error::EndgameTables(format!("built-in table set: {error}")))
}

pub fn built_in_tables() -> Result<Tables, Error> {
    Tables::new(vec![built_in_set()?])
        .map_err(|error| Error::EndgameTables(format!("built-in table set: {error}")))
}

/// The tables a family needs: its own material (WDL and DTZ), and for a downloaded family the
/// five-piece materials its promotions reach (WDL). Smaller materials are in the built-in set.
pub fn required_tables(family: EndgameFamily) -> &'static [&'static str] {
    match family {
        EndgameFamily::KingPawnKing => &["KPvK.rtbw", "KPvK.rtbz"],
        EndgameFamily::QueenPawn => &["KQvKP.rtbw", "KQvKP.rtbz"],
        EndgameFamily::RookPawn => &["KRvKP.rtbw", "KRvKP.rtbz"],
        EndgameFamily::BishopKnightMate => &["KBNvK.rtbw", "KBNvK.rtbz"],
        EndgameFamily::QueenRook => &["KQvKR.rtbw", "KQvKR.rtbz"],
        EndgameFamily::RookPawnRook => &[
            "KRPvKR.rtbw",
            "KRPvKR.rtbz",
            "KQRvKR.rtbw",
            "KRRvKR.rtbw",
            "KRBvKR.rtbw",
            "KRNvKR.rtbw",
        ],
    }
}

/// Whether a family can be played now.
#[derive(Debug, Clone)]
pub enum Readiness {
    Ready(Arc<Tables>),
    /// The family's set is a download and is not installed.
    Missing(&'static str),
    /// What is there cannot be read; the reason is path-free (it reaches the renderer).
    Unavailable(String),
}

/// Where downloaded set files are found. The production directory is the app-owned
/// `endgame-tables` root; tests supply their own.
pub trait SetDirectory: Send + Sync {
    /// The file names present, or `None` when the directory does not exist.
    fn names(&self) -> Result<Option<Vec<String>>, SetDirectoryError>;
    /// One set file's bytes, at most [`MAX_SET_BYTES`].
    fn read(&self, name: &str) -> Result<Vec<u8>, SetDirectoryError>;
}

/// A directory or file failure: `detail` (with the path) is logged natively, `reason` is what
/// the renderer may see.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SetDirectoryError {
    pub reason: String,
    pub detail: String,
}

/// The app-owned `endgame-tables` directory under application data, opened no-follow through
/// the path authority for every look; nothing is created here (the download creates it).
pub struct AppOwnedSetDirectory {
    app_data: Box<dyn Fn() -> Result<AppDataDir, Error> + Send + Sync>,
}

impl AppOwnedSetDirectory {
    pub fn new(app_data: impl Fn() -> Result<AppDataDir, Error> + Send + Sync + 'static) -> Self {
        Self {
            app_data: Box::new(app_data),
        }
    }

    fn open(
        &self,
    ) -> Result<Option<crate::infra::path_authority::AuthorizedDir>, SetDirectoryError> {
        let failure = |error: Error| SetDirectoryError {
            reason: format!(
                "the downloaded endgame tables cannot be read ({:?})",
                error.category()
            ),
            detail: format!("endgame tables directory: {error}"),
        };
        let app_data = (self.app_data)().map_err(failure)?;
        open_existing_app_owned_default_dir(&app_data, AppOwnedDefaultRoot::EndgameTables, false)
            .map_err(failure)
    }
}

impl SetDirectory for AppOwnedSetDirectory {
    fn names(&self) -> Result<Option<Vec<String>>, SetDirectoryError> {
        let Some(directory) = self.open()? else {
            return Ok(None);
        };
        let entries = directory
            .entries(&mut |name| {
                name.to_str()
                    .is_some_and(|name| name.ends_with(&format!(".{SET_EXTENSION}")))
            })
            .map_err(|error| SetDirectoryError {
                reason: format!(
                    "the downloaded endgame tables cannot be listed ({:?})",
                    error.category()
                ),
                detail: format!(
                    "endgame tables directory {}: {error}",
                    directory.path().display()
                ),
            })?;
        Ok(Some(
            entries
                .into_iter()
                .filter_map(|entry| entry.name.into_string().ok())
                .collect(),
        ))
    }

    fn read(&self, name: &str) -> Result<Vec<u8>, SetDirectoryError> {
        let Some(directory) = self.open()? else {
            return Err(SetDirectoryError {
                reason: "the downloaded endgame tables disappeared".into(),
                detail: format!("endgame tables directory vanished before reading {name}"),
            });
        };
        let failure = |error: std::io::Error| SetDirectoryError {
            reason: format!(
                "a downloaded endgame table set cannot be read ({:?})",
                error.kind()
            ),
            detail: format!(
                "endgame table set {}/{name}: {error}",
                directory.path().display()
            ),
        };
        let file = directory
            .open_regular_relative(std::path::Path::new(name))
            .map_err(|error| SetDirectoryError {
                reason: format!(
                    "a downloaded endgame table set cannot be opened ({:?})",
                    error.category()
                ),
                detail: format!(
                    "endgame table set {}/{name}: {error}",
                    directory.path().display()
                ),
            })?;
        let mut bytes = Vec::new();
        // One byte past the limit proves the file too large without reading more of it.
        file.take(MAX_SET_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(failure)?;
        Ok(bytes)
    }
}

struct Loaded {
    tables: Arc<Tables>,
    /// The ids of the downloaded sets in `tables`.
    downloaded: BTreeSet<&'static str>,
}

/// One table service per process. Built on first use, off the async workers (every caller runs
/// inside a `BLOCKING_GATEWAY` closure); a failed build is not cached, so the next call builds
/// again. Memory is bounded by the downloaded sets the catalogue names, each at most
/// [`MAX_SET_BYTES`].
pub struct EndgameTables {
    directory: Option<Box<dyn SetDirectory>>,
    current: Mutex<Option<Loaded>>,
}

#[cfg(test)]
impl Default for EndgameTables {
    /// The built-in set only: no downloaded directory is ever looked at.
    fn default() -> Self {
        Self {
            directory: None,
            current: Mutex::new(None),
        }
    }
}

impl EndgameTables {
    pub fn new(directory: impl SetDirectory + 'static) -> Self {
        Self {
            directory: Some(Box::new(directory)),
            current: Mutex::new(None),
        }
    }

    /// A service over the given tables, for tests that need a set without some family.
    #[cfg(test)]
    pub fn with_tables(tables: Tables) -> Self {
        Self {
            directory: None,
            current: Mutex::new(Some(Loaded {
                tables: Arc::new(tables),
                downloaded: BTreeSet::new(),
            })),
        }
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Option<Loaded>>, Error> {
        self.current
            .lock()
            .map_err(|_| Error::EndgameTables("table service lock poisoned".into()))
    }

    fn loaded(current: &mut Option<Loaded>) -> Result<&mut Loaded, Error> {
        if current.is_none() {
            let tables = built_in_tables().inspect_err(|error| {
                log::error!("endgame tables: {error}");
            })?;
            *current = Some(Loaded {
                tables: Arc::new(tables),
                downloaded: BTreeSet::new(),
            });
        }
        current
            .as_mut()
            .ok_or_else(|| Error::EndgameTables("table service not built".into()))
    }

    /// The tables loaded so far.
    #[cfg(test)]
    pub fn tables(&self) -> Result<Arc<Tables>, Error> {
        let mut current = self.lock()?;
        Ok(Self::loaded(&mut current)?.tables.clone())
    }

    /// Looks once for downloaded set files not loaded yet and loads the valid ones. Answers the
    /// failure of the directory or of an invalid set file, which never stops the valid sets from
    /// loading.
    fn scan(&self, loaded: &mut Loaded) -> Option<String> {
        let Some(directory) = &self.directory else {
            return None;
        };
        let names = match directory.names() {
            Ok(Some(names)) => names,
            Ok(None) => return None,
            Err(error) => {
                log::error!("{}", error.detail);
                return Some(error.reason);
            }
        };
        let mut failure = None;
        let mut new_sets = Vec::new();
        let mut wanted: Vec<(&'static str, String)> = names
            .into_iter()
            .filter_map(|name| Some((downloaded_set_id(&name)?, name)))
            .filter(|(id, _)| !loaded.downloaded.contains(id))
            .collect();
        wanted.sort();
        for (id, name) in wanted {
            let bytes = match directory.read(&name) {
                Ok(bytes) => bytes,
                Err(error) => {
                    log::error!("{}", error.detail);
                    failure = Some(error.reason);
                    continue;
                }
            };
            match LoadedSet::parse(id, SetBytes::Owned(Arc::from(bytes))) {
                Ok(set) => new_sets.push((id, set)),
                Err(error) => {
                    log::error!("endgame table set {name} is invalid: {error}");
                    failure = Some(format!("the downloaded endgame table set {id} is invalid"));
                }
            }
        }
        if new_sets.is_empty() {
            return failure;
        }
        let mut sets = loaded.tables.sets().to_vec();
        let ids: Vec<&'static str> = new_sets.iter().map(|(id, _)| *id).collect();
        sets.extend(new_sets.into_iter().map(|(_, set)| set));
        match Tables::new(sets) {
            Ok(tables) => {
                loaded.tables = Arc::new(tables);
                loaded.downloaded.extend(ids);
                failure
            }
            Err(error) => {
                log::error!("endgame tables: a downloaded set does not fit: {error}");
                Some("a downloaded endgame table set does not fit".into())
            }
        }
    }

    /// Whether `family` can be played now. A download family's set is looked for on disk when
    /// it is not loaded yet.
    pub fn readiness(&self, family: EndgameFamily) -> Readiness {
        let mut current = match self.lock() {
            Ok(current) => current,
            Err(error) => return Readiness::Unavailable(error.to_string()),
        };
        let loaded = match Self::loaded(&mut current) {
            Ok(loaded) => loaded,
            Err(error) => return Readiness::Unavailable(error.to_string()),
        };
        let has_tables = |tables: &Tables| {
            required_tables(family)
                .iter()
                .all(|name| tables.has_table(name))
        };
        match family.table_source() {
            TableSource::BuiltIn => {
                if has_tables(&loaded.tables) {
                    Readiness::Ready(loaded.tables.clone())
                } else {
                    Readiness::Unavailable(format!(
                        "the built-in tables lack the {family:?} tables"
                    ))
                }
            }
            TableSource::Download(id) => {
                let failure = if loaded.downloaded.contains(id) {
                    None
                } else {
                    self.scan(loaded)
                };
                if loaded.downloaded.contains(id) {
                    if has_tables(&loaded.tables) {
                        Readiness::Ready(loaded.tables.clone())
                    } else {
                        log::error!("endgame table set {id} lacks the {family:?} tables");
                        Readiness::Unavailable(format!(
                            "the downloaded endgame table set {id} lacks tables"
                        ))
                    }
                } else if let Some(reason) = failure {
                    Readiness::Unavailable(reason)
                } else {
                    Readiness::Missing(id)
                }
            }
        }
    }

    /// Runs `probe` over `tables`. When it misses a table, looks once for newly installed sets
    /// and, if the service's tables are no longer the ones probed (this look loaded a set, or
    /// another call did meanwhile), runs it again over them in the same call.
    pub fn probing<T, E>(
        &self,
        tables: Arc<Tables>,
        mut probe: impl FnMut(&Tables) -> Result<T, E>,
        missed_table: impl Fn(&E) -> bool,
    ) -> Result<T, E> {
        match probe(&tables) {
            Err(error) if missed_table(&error) => {
                let refreshed = self.lock().ok().and_then(|mut current| {
                    let loaded = Self::loaded(&mut current).ok()?;
                    self.scan(loaded);
                    (!Arc::ptr_eq(&loaded.tables, &tables)).then(|| loaded.tables.clone())
                });
                match refreshed {
                    Some(tables) => probe(&tables),
                    None => Err(error),
                }
            }
            other => other,
        }
    }
}

impl std::fmt::Debug for Tables {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let sets: Vec<&str> = self.sets().iter().map(|set| set.id.as_str()).collect();
        formatter
            .debug_struct("Tables")
            .field("sets", &sets)
            .finish()
    }
}

/// A probe failure as a command error, logged here because the renderer keeps only its category.
pub fn probe_error(error: SyzygyError) -> Error {
    log::error!("endgame tablebase probe failed: {error}");
    Error::Tablebase(Box::new(error))
}

/// Whether a probe failed only because a table is not loaded.
pub fn is_missing_table(error: &SyzygyError) -> bool {
    matches!(error, SyzygyError::MissingTable { .. })
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::endgame::catalogue::{tests::REFERENCES, ROOK_SET};
    use crate::endgame::table_set;
    use crate::endgame::tables::{tests::position, Value};
    use std::collections::HashMap;

    /// The files of a [`MemoryDirectory`]; `None` is a directory that does not exist.
    type MemoryFiles = Option<HashMap<String, Vec<u8>>>;

    /// A set directory in memory: `None` is a directory that does not exist, `refused` a refused one.
    #[derive(Clone, Default)]
    pub(crate) struct MemoryDirectory {
        pub files: Arc<Mutex<MemoryFiles>>,
        pub refused: Arc<Mutex<bool>>,
    }

    impl SetDirectory for MemoryDirectory {
        fn names(&self) -> Result<Option<Vec<String>>, SetDirectoryError> {
            if *self.refused.lock().unwrap() {
                return Err(SetDirectoryError {
                    reason: "refused".into(),
                    detail: "refused for the test".into(),
                });
            }
            Ok(self
                .files
                .lock()
                .unwrap()
                .as_ref()
                .map(|files| files.keys().cloned().collect()))
        }

        fn read(&self, name: &str) -> Result<Vec<u8>, SetDirectoryError> {
            self.files
                .lock()
                .unwrap()
                .as_ref()
                .and_then(|files| files.get(name).cloned())
                .ok_or_else(|| SetDirectoryError {
                    reason: "gone".into(),
                    detail: "gone".into(),
                })
        }
    }

    /// A stand-in rook set: placeholder tables (a Syzygy magic and zeros) under the rook set's
    /// table names, enough for the service's bookkeeping; no position is probed with it.
    pub(crate) fn fake_rook_set() -> Vec<u8> {
        table_set::encode(
            required_tables(EndgameFamily::RookPawnRook)
                .iter()
                .map(|name| ((*name).to_owned(), table_set::tests::fake_table(name)))
                .collect(),
        )
    }

    /// The built-in set plus the rook set file named by `ENDGAME_ROOK_SET`. Panics (never skips)
    /// when the variable is unset or the file is not a complete rook set.
    pub(crate) fn tables_with_rook_set() -> Tables {
        let path = std::env::var("ENDGAME_ROOK_SET")
            .expect("ENDGAME_ROOK_SET must name the rook table-set file");
        let bytes = std::fs::read(&path).unwrap_or_else(|error| panic!("{path}: {error}"));
        let rook = LoadedSet::parse(ROOK_SET, SetBytes::Owned(Arc::from(bytes)))
            .unwrap_or_else(|error| panic!("{path} is not a table set: {error}"));
        let tables = Tables::new(vec![built_in_set().unwrap(), rook]).expect("rook tables");
        for name in required_tables(EndgameFamily::RookPawnRook) {
            assert!(tables.has_table(name), "{path} lacks {name}");
        }
        tables
    }

    #[test]
    fn the_built_in_set_holds_every_table_with_up_to_four_pieces() {
        let set = built_in_set().expect("built-in set parses");
        let names: Vec<&str> = set.table_names().collect();
        assert_eq!(names.len(), 70);
        assert!(names.iter().all(|name| {
            let stem = name.split('.').next().unwrap_or_default();
            stem.chars().filter(char::is_ascii_uppercase).count() <= 4
        }));
    }

    #[test]
    fn the_service_answers_every_built_in_reference_with_its_expected_value() {
        let service = EndgameTables::default();
        for family in FAMILIES {
            let readiness = service.readiness(family);
            match family.table_source() {
                TableSource::BuiltIn => {
                    assert!(matches!(readiness, Readiness::Ready(_)), "{family:?}")
                }
                TableSource::Download(id) => {
                    assert!(
                        matches!(readiness, Readiness::Missing(missing) if missing == id),
                        "{family:?}"
                    )
                }
            }
        }
        let tables = service.tables().unwrap();
        for (technique, fen) in REFERENCES {
            if technique.family().table_source() != TableSource::BuiltIn {
                continue;
            }
            let expected = match technique.role() {
                crate::endgame::catalogue::EndgameRole::Attacker => Value::Win,
                crate::endgame::catalogue::EndgameRole::Defender => Value::Draw,
            };
            let position = position(fen);
            assert_eq!(tables.value(&position, false).unwrap(), expected, "{fen}");
            assert_eq!(tables.value(&position, true).unwrap(), expected, "{fen}");
        }
    }

    #[test]
    fn set_file_names_are_the_set_id_and_one_extension() {
        assert_eq!(set_file_name(ROOK_SET), "krpkr.tables");
        assert_eq!(downloaded_set_id("krpkr.tables"), Some(ROOK_SET));
        for foreign in [
            "krpkr",
            "krpkr.tables.part",
            "KRPKR.tables",
            "other.tables",
            "builtin.tables",
            "krpkr.rtbw",
        ] {
            assert_eq!(downloaded_set_id(foreign), None, "{foreign}");
        }
        assert_eq!(download_set_ids(), vec![ROOK_SET]);
    }

    #[test]
    fn an_absent_directory_means_missing_and_a_set_that_appears_is_seen_next_time() {
        let directory = MemoryDirectory::default();
        let service = EndgameTables::new(directory.clone());
        assert!(matches!(
            service.readiness(EndgameFamily::RookPawnRook),
            Readiness::Missing(ROOK_SET)
        ));
        *directory.files.lock().unwrap() = Some(HashMap::new());
        assert!(matches!(
            service.readiness(EndgameFamily::RookPawnRook),
            Readiness::Missing(ROOK_SET)
        ));
        directory
            .files
            .lock()
            .unwrap()
            .as_mut()
            .unwrap()
            .insert(set_file_name(ROOK_SET), fake_rook_set());
        assert!(matches!(
            service.readiness(EndgameFamily::RookPawnRook),
            Readiness::Ready(_)
        ));
        // The built-in families are untouched.
        assert!(matches!(
            service.readiness(EndgameFamily::KingPawnKing),
            Readiness::Ready(_)
        ));
    }

    #[test]
    fn a_refused_directory_or_an_invalid_set_is_unavailable_and_leaves_built_in_probes() {
        let directory = MemoryDirectory::default();
        *directory.refused.lock().unwrap() = true;
        let service = EndgameTables::new(directory.clone());
        assert!(matches!(
            service.readiness(EndgameFamily::RookPawnRook),
            Readiness::Unavailable(_)
        ));
        assert!(matches!(
            service.readiness(EndgameFamily::KingPawnKing),
            Readiness::Ready(_)
        ));
        let tables = service.tables().unwrap();
        assert_eq!(
            tables
                .value(&position("4k3/8/8/8/8/8/4P3/4K3 w - - 0 1"), false)
                .unwrap(),
            Value::Win
        );

        *directory.refused.lock().unwrap() = false;
        *directory.files.lock().unwrap() = Some(HashMap::from([(
            set_file_name(ROOK_SET),
            b"not a table set".to_vec(),
        )]));
        let Readiness::Unavailable(reason) = service.readiness(EndgameFamily::RookPawnRook) else {
            panic!("an invalid set is unavailable");
        };
        assert!(!reason.contains('/'), "{reason}");
        // A set lacking the family's tables loads but leaves the family unavailable.
        let partial = table_set::encode(vec![(
            "KRPvKR.rtbw".to_owned(),
            table_set::tests::fake_table("KRPvKR.rtbw"),
        )]);
        let directory = MemoryDirectory::default();
        *directory.files.lock().unwrap() =
            Some(HashMap::from([(set_file_name(ROOK_SET), partial)]));
        assert!(matches!(
            EndgameTables::new(directory).readiness(EndgameFamily::RookPawnRook),
            Readiness::Unavailable(_)
        ));
    }

    #[test]
    fn the_app_owned_directory_is_absent_listed_read_or_refused() {
        use crate::infra::path_authority::ensure_app_owned_default_dir;
        let app_data = tempfile::tempdir().unwrap();
        let root = app_data.path().to_path_buf();
        let directory = AppOwnedSetDirectory::new(move || Ok(AppDataDir::for_test(&root)));
        assert_eq!(directory.names(), Ok(None));
        // The path authority names and creates the directory, as the download does.
        let tables = ensure_app_owned_default_dir(
            &AppDataDir::for_test(app_data.path()),
            AppOwnedDefaultRoot::EndgameTables,
        )
        .unwrap()
        .path()
        .to_path_buf();
        std::fs::write(tables.join(set_file_name(ROOK_SET)), fake_rook_set()).unwrap();
        std::fs::write(tables.join("notes.txt"), b"ignored").unwrap();
        assert_eq!(directory.names(), Ok(Some(vec![set_file_name(ROOK_SET)])));
        assert_eq!(
            directory.read(&set_file_name(ROOK_SET)).unwrap(),
            fake_rook_set()
        );
        let service = EndgameTables::new(directory);
        assert!(matches!(
            service.readiness(EndgameFamily::RookPawnRook),
            Readiness::Ready(_)
        ));

        // A file where the directory should be is refused, never "no sets".
        let refused = tempfile::tempdir().unwrap();
        let leaf = ensure_app_owned_default_dir(
            &AppDataDir::for_test(refused.path()),
            AppOwnedDefaultRoot::EndgameTables,
        )
        .unwrap()
        .path()
        .to_path_buf();
        std::fs::remove_dir(&leaf).unwrap();
        std::fs::write(&leaf, b"not a directory").unwrap();
        let root = refused.path().to_path_buf();
        let directory = AppOwnedSetDirectory::new(move || Ok(AppDataDir::for_test(&root)));
        let error = directory.names().unwrap_err();
        assert!(!error.reason.contains(refused.path().to_str().unwrap()));
        assert!(matches!(
            EndgameTables::new(directory).readiness(EndgameFamily::RookPawnRook),
            Readiness::Unavailable(_)
        ));
    }

    #[test]
    fn a_probe_that_misses_a_table_retries_once_after_loading_a_new_set() {
        let directory = MemoryDirectory::default();
        let service = EndgameTables::new(directory.clone());
        let before = service.tables().unwrap();
        let mut calls = Vec::new();
        let missing = |tables: &Tables| -> Result<(), &'static str> {
            if tables.has_table("KRPvKR.rtbw") {
                Ok(())
            } else {
                Err("missing")
            }
        };
        // Nothing new on disk: the failure stands after one look.
        let result = service.probing(
            before.clone(),
            |tables| {
                calls.push(tables.sets().len());
                missing(tables)
            },
            |_| true,
        );
        assert_eq!(result, Err("missing"));
        assert_eq!(calls, vec![1]);
        *directory.files.lock().unwrap() =
            Some(HashMap::from([(set_file_name(ROOK_SET), fake_rook_set())]));
        calls.clear();
        let result = service.probing(
            before,
            |tables| {
                calls.push(tables.sets().len());
                missing(tables)
            },
            |_| true,
        );
        assert_eq!(result, Ok(()));
        assert_eq!(calls, vec![1, 2]);

        // Another call loaded the set between this call's look and its probe: the retry uses it.
        let directory = MemoryDirectory::default();
        let service = EndgameTables::new(directory.clone());
        let stale = service.tables().unwrap();
        *directory.files.lock().unwrap() =
            Some(HashMap::from([(set_file_name(ROOK_SET), fake_rook_set())]));
        assert!(matches!(
            service.readiness(EndgameFamily::RookPawnRook),
            Readiness::Ready(_)
        ));
        calls.clear();
        let result = service.probing(
            stale,
            |tables| {
                calls.push(tables.sets().len());
                missing(tables)
            },
            |_| true,
        );
        assert_eq!(result, Ok(()));
        assert_eq!(calls, vec![1, 2]);
    }
}
