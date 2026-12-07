//! The process's one tablebase service, owned by application state.

use std::sync::{Arc, Mutex};

use shakmaty_syzygy::SyzygyError;

use super::catalogue::{EndgameFamily, BUILT_IN_SET};
use super::tables::{LoadedSet, SetBytes, Tables};
use crate::error::Error;

/// Every Syzygy table with at most four pieces, as one table-set file.
static BUILT_IN_BYTES: &[u8] = include_bytes!("../../data/endgame/builtin.tables");

pub fn built_in_set() -> Result<LoadedSet, Error> {
    LoadedSet::parse(BUILT_IN_SET, SetBytes::Static(BUILT_IN_BYTES))
        .map_err(|error| Error::EndgameTables(format!("built-in table set: {error}")))
}

pub fn built_in_tables() -> Result<Tables, Error> {
    Tables::new(vec![built_in_set()?])
        .map_err(|error| Error::EndgameTables(format!("built-in table set: {error}")))
}

/// The tables a family's own material needs (WDL and DTZ); the smaller materials its captures and
/// promotions reach are in the built-in set too.
pub fn required_tables(family: EndgameFamily) -> &'static [&'static str] {
    match family {
        EndgameFamily::KingPawnKing => &["KPvK.rtbw", "KPvK.rtbz"],
        EndgameFamily::QueenPawn => &["KQvKP.rtbw", "KQvKP.rtbz"],
        EndgameFamily::RookPawn => &["KRvKP.rtbw", "KRvKP.rtbz"],
        EndgameFamily::BishopKnightMate => &["KBNvK.rtbw", "KBNvK.rtbz"],
        EndgameFamily::QueenRook => &["KQvKR.rtbw", "KQvKR.rtbz"],
    }
}

/// Whether a family can be played now.
#[derive(Debug, Clone)]
pub enum Readiness {
    Ready(Arc<Tables>),
    /// What is there cannot be read; the error says why.
    Unavailable(String),
}

/// One table service per process. Built on first use, off the async workers (every caller runs
/// inside a `BLOCKING_GATEWAY` closure); a failed build is not cached, so the next call builds
/// again.
#[derive(Default)]
pub struct EndgameTables {
    current: Mutex<Option<Arc<Tables>>>,
}

impl EndgameTables {
    /// A service over the given tables, for tests that need a set without some family.
    #[cfg(test)]
    pub fn with_tables(tables: Tables) -> Self {
        Self {
            current: Mutex::new(Some(Arc::new(tables))),
        }
    }

    pub fn tables(&self) -> Result<Arc<Tables>, Error> {
        let mut current = self
            .current
            .lock()
            .map_err(|_| Error::EndgameTables("table service lock poisoned".into()))?;
        if let Some(tables) = current.as_ref() {
            return Ok(tables.clone());
        }
        let built = Arc::new(built_in_tables().inspect_err(|error| {
            log::error!("endgame tables: {error}");
        })?);
        *current = Some(built.clone());
        Ok(built)
    }
}

/// Whether `family` can be played with the tables one call has looked at.
pub fn readiness(tables: &Result<Arc<Tables>, Error>, family: EndgameFamily) -> Readiness {
    let tables = match tables {
        Ok(tables) => tables,
        Err(error) => return Readiness::Unavailable(error.to_string()),
    };
    if required_tables(family)
        .iter()
        .all(|name| tables.has_table(name))
    {
        Readiness::Ready(tables.clone())
    } else {
        Readiness::Unavailable(format!("the tables lack the {family:?} tables"))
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::endgame::catalogue::{tests::REFERENCES, FAMILIES};
    use crate::endgame::tables::{tests::position, Value};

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
        let tables = service.tables();
        for family in FAMILIES {
            assert!(
                matches!(readiness(&tables, family), Readiness::Ready(_)),
                "{family:?}"
            );
        }
        let tables = service.tables().unwrap();
        for (technique, fen) in REFERENCES {
            let expected = match technique.role() {
                crate::endgame::catalogue::EndgameRole::Attacker => Value::Win,
                crate::endgame::catalogue::EndgameRole::Defender => Value::Draw,
            };
            let position = position(fen);
            assert_eq!(tables.value(&position, false).unwrap(), expected, "{fen}");
            assert_eq!(tables.value(&position, true).unwrap(), expected, "{fen}");
        }
    }
}
