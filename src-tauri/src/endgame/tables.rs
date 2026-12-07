//! Syzygy probing over table-set files held in memory.
//!
//! The library's `Filesystem` trait is implemented over validated sets, so no table is ever
//! opened by a free path: a table's "path" is `<set id>/<table name>` inside this module.

use std::collections::{HashMap, HashSet};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use shakmaty::{Chess, Position};
use shakmaty_syzygy::filesystem::{Filesystem, RandomAccessFile, ReadHint};
use shakmaty_syzygy::{AmbiguousWdl, SyzygyError, Tablebase, Wdl};

use super::table_set::{self, TableSetError, TableSetIndex};

/// The bytes of one set: embedded in the binary or read once from disk.
#[derive(Clone)]
pub enum SetBytes {
    Static(&'static [u8]),
    #[cfg(test)]
    Shared(Arc<[u8]>),
}

impl SetBytes {
    fn as_slice(&self) -> &[u8] {
        match self {
            Self::Static(bytes) => bytes,
            #[cfg(test)]
            Self::Shared(bytes) => bytes,
        }
    }
}

/// A validated table-set file.
#[derive(Clone)]
pub struct LoadedSet {
    pub id: String,
    bytes: SetBytes,
    index: TableSetIndex,
}

impl LoadedSet {
    pub fn parse(id: &str, bytes: SetBytes) -> Result<Self, TableSetError> {
        let index = table_set::parse(bytes.as_slice())?;
        Ok(Self {
            id: id.to_owned(),
            bytes,
            index,
        })
    }

    /// One table's bytes, for tests that assemble a smaller set.
    #[cfg(test)]
    pub fn table_bytes(&self, name: &str) -> Option<&[u8]> {
        let table = self.index.tables.iter().find(|table| table.name == name)?;
        Some(&self.bytes.as_slice()[table.offset..table.offset + table.length])
    }

    #[cfg(test)]
    pub fn table_names(&self) -> impl Iterator<Item = &str> {
        self.index.names()
    }
}

struct TableSlice {
    bytes: SetBytes,
    offset: usize,
    length: usize,
}

impl RandomAccessFile for TableSlice {
    fn read_at(&self, buf: &mut [u8], offset: u64, _hint: ReadHint) -> io::Result<usize> {
        let Ok(offset) = usize::try_from(offset) else {
            return Ok(0);
        };
        if offset >= self.length {
            return Ok(0);
        }
        let count = buf.len().min(self.length - offset);
        let start = self.offset + offset;
        buf[..count].copy_from_slice(&self.bytes.as_slice()[start..start + count]);
        Ok(count)
    }
}

#[derive(Default)]
struct MemoryFilesystem {
    files: HashMap<PathBuf, (SetBytes, usize, usize)>,
}

impl Filesystem for MemoryFilesystem {
    fn regular_file_size(&self, path: &Path) -> io::Result<u64> {
        self.files
            .get(path)
            .map(|(_, _, length)| *length as u64)
            .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))
    }

    fn read_dir(&self, _path: &Path) -> io::Result<Vec<PathBuf>> {
        // Tables are registered one by one; nothing lists a directory.
        Err(io::Error::from(io::ErrorKind::Unsupported))
    }

    fn open(&self, path: &Path) -> io::Result<Box<dyn RandomAccessFile>> {
        let (bytes, offset, length) = self
            .files
            .get(path)
            .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))?;
        Ok(Box::new(TableSlice {
            bytes: bytes.clone(),
            offset: *offset,
            length: *length,
        }))
    }
}

/// The value of a position for the side to move, under the fifty-move rule: a cursed win and a
/// blessed loss are draws.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Value {
    Loss,
    Draw,
    Win,
}

impl Value {
    pub fn negate(self) -> Self {
        match self {
            Self::Loss => Self::Win,
            Self::Draw => Self::Draw,
            Self::Win => Self::Loss,
        }
    }

    fn from_wdl(wdl: Wdl) -> Self {
        match wdl {
            Wdl::Loss => Self::Loss,
            Wdl::BlessedLoss | Wdl::Draw | Wdl::CursedWin => Self::Draw,
            Wdl::Win => Self::Win,
        }
    }
}

/// One probe-ready collection of sets. Immutable: adding a set builds a new one.
pub struct Tables {
    tablebase: Tablebase<Chess>,
    names: HashSet<String>,
    sets: Vec<LoadedSet>,
}

impl Tables {
    pub fn new(sets: Vec<LoadedSet>) -> io::Result<Self> {
        let mut filesystem = MemoryFilesystem::default();
        let mut names = HashSet::new();
        let mut paths = Vec::new();
        for set in &sets {
            for table in &set.index.tables {
                // A table name in two sets would make the answer depend on registration order.
                if !names.insert(table.name.clone()) {
                    return Err(io::Error::new(
                        io::ErrorKind::InvalidData,
                        format!("table {} is in two sets", table.name),
                    ));
                }
                let path = PathBuf::from(format!("{}/{}", set.id, table.name));
                filesystem.files.insert(
                    path.clone(),
                    (set.bytes.clone(), table.offset, table.length),
                );
                paths.push(path);
            }
        }
        let mut tablebase = Tablebase::with_filesystem(Arc::new(filesystem));
        for path in paths {
            tablebase.add_file(&path)?;
        }
        Ok(Self {
            tablebase,
            names,
            sets,
        })
    }

    pub fn has_table(&self, name: &str) -> bool {
        self.names.contains(name)
    }

    pub fn sets(&self) -> &[LoadedSet] {
        &self.sets
    }

    /// The value for the side to move. `zeroed` says the position was reached by a capture or a
    /// promotion: then only the WDL table is needed and the answer is exact. Otherwise the
    /// clock-aware probe is used, and a value it reports as uncertain because of DTZ rounding
    /// counts as its unqualified value.
    pub fn value(&self, position: &Chess, zeroed: bool) -> Result<Value, SyzygyError> {
        if position.is_checkmate() {
            return Ok(Value::Loss);
        }
        if position.is_stalemate() || position.is_insufficient_material() {
            return Ok(Value::Draw);
        }
        if zeroed {
            return self
                .tablebase
                .probe_wdl_after_zeroing(position)
                .map(Value::from_wdl);
        }
        self.tablebase.probe_wdl(position).map(|wdl| match wdl {
            AmbiguousWdl::MaybeWin => Value::Win,
            AmbiguousWdl::MaybeLoss => Value::Loss,
            other => Value::from_wdl(other.after_zeroing()),
        })
    }

    /// The value as if the position had just been reached by a zeroing move: WDL table only.
    /// Used by the look-ahead searches, which run a handful of plies from a known clock.
    pub fn value_ignoring_clock(&self, position: &Chess) -> Result<Value, SyzygyError> {
        self.value(position, true)
    }

    /// Plies to the next zeroing move under best play, ignoring DTZ rounding; 0 when the position
    /// is decided or drawn.
    pub fn distance_to_zeroing(&self, position: &Chess) -> Result<u32, SyzygyError> {
        if position.is_game_over() {
            return Ok(0);
        }
        self.tablebase
            .probe_dtz(position)
            .map(|dtz| dtz.ignore_rounding().0.unsigned_abs())
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use shakmaty::fen::Fen;
    use shakmaty::CastlingMode;

    pub(crate) fn position(fen: &str) -> Chess {
        fen.parse::<Fen>()
            .expect("valid FEN")
            .into_position(CastlingMode::Standard)
            .expect("legal position")
    }

    #[test]
    fn a_slice_reads_only_its_own_range() {
        let bytes: Arc<[u8]> = Arc::from((0u8..100).collect::<Vec<_>>());
        let slice = TableSlice {
            bytes: SetBytes::Shared(bytes),
            offset: 10,
            length: 20,
        };
        let mut buffer = [0u8; 8];
        assert_eq!(slice.read_at(&mut buffer, 0, ReadHint::Data).unwrap(), 8);
        assert_eq!(buffer, [10, 11, 12, 13, 14, 15, 16, 17]);
        assert_eq!(slice.read_at(&mut buffer, 16, ReadHint::Data).unwrap(), 4);
        assert_eq!(&buffer[..4], &[26, 27, 28, 29]);
        assert_eq!(slice.read_at(&mut buffer, 20, ReadHint::Data).unwrap(), 0);
        assert_eq!(
            slice
                .read_at(&mut buffer, u64::MAX, ReadHint::Data)
                .unwrap(),
            0
        );
    }

    #[test]
    fn a_table_name_in_two_sets_is_refused() {
        let table = table_set::tests::fake_table("KPvK.rtbw");
        let bytes = table_set::encode(vec![("KPvK.rtbw".to_owned(), table)]);
        let first = LoadedSet::parse("a", SetBytes::Shared(Arc::from(bytes.clone()))).unwrap();
        let second = LoadedSet::parse("b", SetBytes::Shared(Arc::from(bytes))).unwrap();
        let error = Tables::new(vec![first, second]).expect_err("duplicate refused");
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn a_cursed_win_and_a_blessed_loss_are_draws() {
        assert_eq!(Value::from_wdl(Wdl::CursedWin), Value::Draw);
        assert_eq!(Value::from_wdl(Wdl::BlessedLoss), Value::Draw);
        assert_eq!(Value::from_wdl(Wdl::Win), Value::Win);
        assert_eq!(Value::from_wdl(Wdl::Loss), Value::Loss);
    }

    #[test]
    fn the_clock_turns_a_long_win_into_a_draw_unless_the_position_was_just_zeroed() {
        let tables = crate::endgame::service::built_in_tables().unwrap();
        // The bishop and knight mate reference needs more than ten moves to mate.
        let fresh = position("8/8/8/4k3/8/8/8/KBN5 w - - 0 1");
        let late = position("8/8/8/4k3/8/8/8/KBN5 w - - 90 100");
        assert_eq!(tables.value(&fresh, false).unwrap(), Value::Win);
        assert_eq!(tables.value(&late, false).unwrap(), Value::Draw);
        assert_eq!(tables.value(&late, true).unwrap(), Value::Win);
    }

    #[test]
    fn terminal_positions_are_decided_without_a_table() {
        let tables = Tables::new(Vec::new()).unwrap();
        // Back-rank mate, Black to move: lost for Black.
        let mate = position("R5k1/5ppp/8/8/8/8/8/6K1 b - - 0 1");
        assert!(mate.is_checkmate());
        assert_eq!(tables.value(&mate, false).unwrap(), Value::Loss);
        let stalemate = position("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1");
        assert_eq!(tables.value(&stalemate, false).unwrap(), Value::Draw);
        let bare = position("8/8/4k3/8/8/4K3/8/8 w - - 0 1");
        assert_eq!(tables.value(&bare, false).unwrap(), Value::Draw);
        let missing = position("8/8/4k3/8/8/4K3/4P3/8 w - - 0 1");
        // Without tables, a position that needs one is an error, never a value.
        assert!(tables.value(&missing, false).is_err());
        assert!(tables.value(&missing, true).is_err());
    }
}
