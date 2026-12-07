//! Table-set files: several Syzygy tables in one file behind a small index.
//!
//! Layout (all integers little-endian):
//!
//! ```text
//! magic   8 bytes  "CFTBSET\0"
//! version u16      FORMAT_VERSION
//! count   u16      number of tables
//! count × { name_len u8, name [name_len], offset u64, length u64 }
//! table bytes
//! ```
//!
//! A set is valid only if every name is a Syzygy table name with at most five pieces and occurs
//! once, every range lies inside the file without overlapping another, and every table starts
//! with the Syzygy magic number of its kind. The builder writes tables in name order, so the same
//! input always gives the same bytes.

use std::collections::HashSet;
use std::fmt;

pub const MAGIC: &[u8; 8] = b"CFTBSET\0";
pub const FORMAT_VERSION: u16 = 1;
/// A set never holds more tables than this; the largest planned set holds 70.
pub const MAX_TABLES: usize = 256;
/// The largest table-set file Studio reads, downloaded or built in.
pub const MAX_SET_BYTES: u64 = 64 * 1024 * 1024;
const MAX_PIECES: usize = 5;
const WDL_MAGIC: [u8; 4] = [0x71, 0xe8, 0x23, 0x5d];
const DTZ_MAGIC: [u8; 4] = [0xd7, 0x66, 0x0c, 0xa5];
const HEADER_BYTES: usize = MAGIC.len() + 2 + 2;
const ENTRY_FIXED_BYTES: usize = 1 + 8 + 8;

/// Why a table-set file was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TableSetError {
    TooLarge,
    Truncated,
    BadMagic,
    UnsupportedVersion(u16),
    NoTables,
    TooManyTables,
    BadName(String),
    DuplicateName(String),
    RangeOutsideFile(String),
    Overlap(String),
    BadTableMagic(String),
    BadTableSize(String),
}

impl fmt::Display for TableSetError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::TooLarge => write!(formatter, "table set is larger than {MAX_SET_BYTES} bytes"),
            Self::Truncated => formatter.write_str("table set index is truncated"),
            Self::BadMagic => formatter.write_str("not a table set"),
            Self::UnsupportedVersion(version) => {
                write!(formatter, "unsupported table set version {version}")
            }
            Self::NoTables => formatter.write_str("table set holds no table"),
            Self::TooManyTables => {
                write!(formatter, "table set holds more than {MAX_TABLES} tables")
            }
            Self::BadName(name) => write!(formatter, "not a Syzygy table name: {name:?}"),
            Self::DuplicateName(name) => write!(formatter, "table {name} occurs twice"),
            Self::RangeOutsideFile(name) => write!(formatter, "table {name} lies outside the file"),
            Self::Overlap(name) => write!(formatter, "table {name} overlaps another table"),
            Self::BadTableMagic(name) => write!(formatter, "table {name} has a wrong magic number"),
            Self::BadTableSize(name) => write!(formatter, "table {name} has an impossible size"),
        }
    }
}

impl std::error::Error for TableSetError {}

/// One table inside a validated set.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TableEntry {
    pub name: String,
    pub offset: usize,
    pub length: usize,
}

/// The validated index of a set; the bytes stay with the caller.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TableSetIndex {
    pub tables: Vec<TableEntry>,
}

impl TableSetIndex {
    #[cfg(test)]
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.tables.iter().map(|table| table.name.as_str())
    }
}

/// Whether `name` is a standard-chess Syzygy table file name with at most five pieces, written
/// in the generator's canonical piece order (`KQRBNP` per side).
pub fn is_table_name(name: &str) -> bool {
    let Some((stem, extension)) = name.rsplit_once('.') else {
        return false;
    };
    if extension != "rtbw" && extension != "rtbz" {
        return false;
    }
    let Some((white, black)) = stem.split_once('v') else {
        return false;
    };
    let valid_side = |side: &str| {
        let mut chars = side.chars();
        if chars.next() != Some('K') {
            return false;
        }
        let order = |piece: char| "QRBNP".find(piece);
        let mut previous = 0usize;
        for piece in chars {
            match order(piece) {
                Some(rank) if rank >= previous => previous = rank,
                _ => return false,
            }
        }
        true
    };
    let pieces = white.len() + black.len();
    valid_side(white) && valid_side(black) && (3..=MAX_PIECES).contains(&pieces)
}

fn table_magic(name: &str) -> [u8; 4] {
    if name.ends_with(".rtbw") {
        WDL_MAGIC
    } else {
        DTZ_MAGIC
    }
}

fn read_u16(bytes: &[u8], at: usize) -> Option<u16> {
    bytes
        .get(at..at + 2)
        .map(|slice| u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u64(bytes: &[u8], at: usize) -> Option<u64> {
    let slice = bytes.get(at..at + 8)?;
    let mut buffer = [0u8; 8];
    buffer.copy_from_slice(slice);
    Some(u64::from_le_bytes(buffer))
}

/// Validates a whole set file held in memory and returns its index.
pub fn parse(bytes: &[u8]) -> Result<TableSetIndex, TableSetError> {
    if bytes.len() as u64 > MAX_SET_BYTES {
        return Err(TableSetError::TooLarge);
    }
    if bytes.len() < HEADER_BYTES {
        return Err(TableSetError::Truncated);
    }
    if &bytes[..MAGIC.len()] != MAGIC {
        return Err(TableSetError::BadMagic);
    }
    let version = read_u16(bytes, MAGIC.len()).ok_or(TableSetError::Truncated)?;
    if version != FORMAT_VERSION {
        return Err(TableSetError::UnsupportedVersion(version));
    }
    let count = usize::from(read_u16(bytes, MAGIC.len() + 2).ok_or(TableSetError::Truncated)?);
    if count == 0 {
        return Err(TableSetError::NoTables);
    }
    if count > MAX_TABLES {
        return Err(TableSetError::TooManyTables);
    }

    let mut cursor = HEADER_BYTES;
    let mut names = HashSet::with_capacity(count);
    let mut tables = Vec::with_capacity(count);
    for _ in 0..count {
        let name_len = usize::from(*bytes.get(cursor).ok_or(TableSetError::Truncated)?);
        let name_bytes = bytes
            .get(cursor + 1..cursor + 1 + name_len)
            .ok_or(TableSetError::Truncated)?;
        let name = std::str::from_utf8(name_bytes)
            .map_err(|_| TableSetError::BadName(String::from_utf8_lossy(name_bytes).into_owned()))?
            .to_owned();
        let offset = read_u64(bytes, cursor + 1 + name_len).ok_or(TableSetError::Truncated)?;
        let length = read_u64(bytes, cursor + 1 + name_len + 8).ok_or(TableSetError::Truncated)?;
        cursor += name_len + ENTRY_FIXED_BYTES;
        if !is_table_name(&name) {
            return Err(TableSetError::BadName(name));
        }
        if !names.insert(name.clone()) {
            return Err(TableSetError::DuplicateName(name));
        }
        tables.push((name, offset, length));
    }

    let index_end = cursor as u64;
    let file_len = bytes.len() as u64;
    let mut validated: Vec<TableEntry> = Vec::with_capacity(count);
    for (name, offset, length) in tables {
        let end = offset.checked_add(length);
        if offset < index_end || end.is_none_or(|end| end > file_len) {
            return Err(TableSetError::RangeOutsideFile(name));
        }
        // The Syzygy probe code refuses any other size; refusing it here keeps a set from
        // registering a table that can never answer.
        if length % 64 != 16 {
            return Err(TableSetError::BadTableSize(name));
        }
        // Both values fit in usize: they lie inside `bytes`, which is in memory.
        let (offset, length) = (offset as usize, length as usize);
        if bytes[offset..offset + 4] != table_magic(&name) {
            return Err(TableSetError::BadTableMagic(name));
        }
        validated.push(TableEntry {
            name,
            offset,
            length,
        });
    }
    let mut by_offset: Vec<&TableEntry> = validated.iter().collect();
    by_offset.sort_by_key(|table| table.offset);
    for pair in by_offset.windows(2) {
        if pair[0].offset + pair[0].length > pair[1].offset {
            return Err(TableSetError::Overlap(pair[1].name.clone()));
        }
    }
    Ok(TableSetIndex { tables: validated })
}

#[cfg(test)]
/// Writes a set file from `(name, bytes)` pairs, in name order. Used by the developer builder and
/// by tests; the result passes [`parse`] whenever every input is a valid table.
pub fn encode(mut tables: Vec<(String, Vec<u8>)>) -> Vec<u8> {
    tables.sort_by(|left, right| left.0.cmp(&right.0));
    let index_bytes: usize = tables
        .iter()
        .map(|(name, _)| ENTRY_FIXED_BYTES + name.len())
        .sum();
    let mut offset = (HEADER_BYTES + index_bytes) as u64;
    let mut out = Vec::new();
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&FORMAT_VERSION.to_le_bytes());
    out.extend_from_slice(&(tables.len() as u16).to_le_bytes());
    for (name, bytes) in &tables {
        out.push(name.len() as u8);
        out.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&offset.to_le_bytes());
        out.extend_from_slice(&(bytes.len() as u64).to_le_bytes());
        offset += bytes.len() as u64;
    }
    for (_, bytes) in &tables {
        out.extend_from_slice(bytes);
    }
    out
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A table body with a valid magic and a size the probe code accepts (16 mod 64).
    pub(crate) fn fake_table(name: &str) -> Vec<u8> {
        let mut bytes = vec![0u8; 80];
        bytes[..4].copy_from_slice(&table_magic(name));
        bytes
    }

    fn set(names: &[&str]) -> Vec<u8> {
        encode(
            names
                .iter()
                .map(|name| ((*name).to_owned(), fake_table(name)))
                .collect(),
        )
    }

    fn patch_u64(bytes: &mut [u8], at: usize, value: u64) {
        bytes[at..at + 8].copy_from_slice(&value.to_le_bytes());
    }

    /// Byte position of the first entry's offset field (first name "KPvK.rtbw", 9 bytes).
    const FIRST_OFFSET_AT: usize = HEADER_BYTES + 1 + 9;

    #[test]
    fn a_built_set_parses_to_its_tables_in_name_order() {
        let bytes = set(&["KPvK.rtbz", "KPvK.rtbw", "KQvK.rtbw"]);
        let index = parse(&bytes).expect("valid set");
        let names: Vec<&str> = index.names().collect();
        assert_eq!(names, ["KPvK.rtbw", "KPvK.rtbz", "KQvK.rtbw"]);
        for table in &index.tables {
            assert_eq!(
                &bytes[table.offset..table.offset + table.length],
                fake_table(&table.name)
            );
        }
        assert_eq!(
            set(&["KQvK.rtbw", "KPvK.rtbz", "KPvK.rtbw"]),
            bytes,
            "same input, same bytes"
        );
    }

    #[test]
    fn table_names_follow_the_syzygy_grammar() {
        for name in [
            "KPvK.rtbw",
            "KRPvKR.rtbz",
            "KQRvKR.rtbw",
            "KBNvK.rtbw",
            "KvKP.rtbw",
        ] {
            assert!(is_table_name(name), "{name}");
        }
        for name in [
            "KvK.rtbw",
            "KRPPvKR.rtbw",
            "KPvK.rtbx",
            "KPvK",
            "PKvK.rtbw",
            "KPQvK.rtbw",
            "KPvk.rtbw",
            "../KPvK.rtbw",
            "KPvK.rtbw.rtbw",
            "KXvK.rtbw",
            "KPKvK.rtbw",
        ] {
            assert!(!is_table_name(name), "{name}");
        }
    }

    #[test]
    fn every_malformed_set_is_refused_with_its_reason() {
        let valid = set(&["KPvK.rtbw", "KPvK.rtbz"]);

        assert_eq!(
            parse(&valid[..HEADER_BYTES - 1]),
            Err(TableSetError::Truncated)
        );
        assert_eq!(
            parse(&valid[..HEADER_BYTES + 3]),
            Err(TableSetError::Truncated)
        );

        let mut magic = valid.clone();
        magic[0] = b'X';
        assert_eq!(parse(&magic), Err(TableSetError::BadMagic));

        let mut version = valid.clone();
        version[8] = 2;
        assert_eq!(parse(&version), Err(TableSetError::UnsupportedVersion(2)));

        let mut empty = valid.clone();
        empty[10] = 0;
        assert_eq!(parse(&empty), Err(TableSetError::NoTables));

        let mut many = valid.clone();
        many[10..12].copy_from_slice(&((MAX_TABLES + 1) as u16).to_le_bytes());
        assert_eq!(parse(&many), Err(TableSetError::TooManyTables));

        let bad_name = encode(vec![("KvK.rtbw".to_owned(), fake_table("KvK.rtbw"))]);
        assert_eq!(
            parse(&bad_name),
            Err(TableSetError::BadName("KvK.rtbw".to_owned()))
        );

        let six = encode(vec![(
            "KRPPvKR.rtbw".to_owned(),
            fake_table("KRPPvKR.rtbw"),
        )]);
        assert!(matches!(parse(&six), Err(TableSetError::BadName(_))));

        let duplicate = encode(vec![
            ("KPvK.rtbw".to_owned(), fake_table("KPvK.rtbw")),
            ("KPvK.rtbw".to_owned(), fake_table("KPvK.rtbw")),
        ]);
        assert_eq!(
            parse(&duplicate),
            Err(TableSetError::DuplicateName("KPvK.rtbw".to_owned()))
        );

        let mut outside = valid.clone();
        let len = outside.len() as u64;
        patch_u64(&mut outside, FIRST_OFFSET_AT, len - 10);
        assert_eq!(
            parse(&outside),
            Err(TableSetError::RangeOutsideFile("KPvK.rtbw".to_owned()))
        );

        let mut overflow = valid.clone();
        patch_u64(&mut overflow, FIRST_OFFSET_AT, u64::MAX - 4);
        assert_eq!(
            parse(&overflow),
            Err(TableSetError::RangeOutsideFile("KPvK.rtbw".to_owned()))
        );

        let mut into_index = valid.clone();
        patch_u64(&mut into_index, FIRST_OFFSET_AT, 0);
        assert_eq!(
            parse(&into_index),
            Err(TableSetError::RangeOutsideFile("KPvK.rtbw".to_owned()))
        );

        // Point the second table at the first one's bytes: same magic kind is not required for
        // the overlap check to fire first, so give both the WDL kind.
        let mut overlap = set(&["KPvK.rtbw", "KQvK.rtbw"]);
        let first = parse(&overlap).unwrap().tables[0].offset as u64;
        let second_offset_at = FIRST_OFFSET_AT + 16 + 1 + 9;
        patch_u64(&mut overlap, second_offset_at, first + 64);
        // Lengths are 80, so [first, first+80) and [first+64, first+144) overlap.
        let error = parse(&overlap).unwrap_err();
        assert!(
            matches!(
                error,
                TableSetError::Overlap(_) | TableSetError::BadTableMagic(_)
            ),
            "{error:?}"
        );
        // With a valid magic at the overlapping offset, the overlap itself is the reason.
        let at = (first + 64) as usize;
        overlap[at..at + 4].copy_from_slice(&WDL_MAGIC);
        assert_eq!(
            parse(&overlap),
            Err(TableSetError::Overlap("KQvK.rtbw".to_owned()))
        );

        let mut wrong_kind = valid.clone();
        let first = parse(&wrong_kind).unwrap().tables[0].offset;
        wrong_kind[first..first + 4].copy_from_slice(&DTZ_MAGIC);
        assert_eq!(
            parse(&wrong_kind),
            Err(TableSetError::BadTableMagic("KPvK.rtbw".to_owned()))
        );

        let odd = encode(vec![("KPvK.rtbw".to_owned(), {
            let mut bytes = fake_table("KPvK.rtbw");
            bytes.push(0);
            bytes
        })]);
        assert_eq!(
            parse(&odd),
            Err(TableSetError::BadTableSize("KPvK.rtbw".to_owned()))
        );
    }

    #[test]
    fn a_set_over_the_size_cap_is_refused_before_reading_its_index() {
        let huge = vec![0u8; MAX_SET_BYTES as usize + 1];
        assert_eq!(parse(&huge), Err(TableSetError::TooLarge));
    }
}
