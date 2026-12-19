#[cfg(test)]
use std::path::PathBuf;
use std::{
    ffi::{OsStr, OsString},
    fs::File,
    io::{self, Seek, SeekFrom, Write},
    path::Path,
    sync::Arc,
};

use memmap2::Mmap;
use rayon::prelude::*;
use rkyv::{Archive, Deserialize, Serialize};
use tokio_util::sync::CancellationToken;

use crate::{
    error::Error,
    infra::fs::{atomic_replace_at, AtomicFileOutcome},
};

use crate::db::DatabaseIdentity;
use crate::error::DurabilityStage;
use std::io::Read;

// Only the test-only helpers below still replace an index by pathname; production
// writes go through the descriptor-relative `atomic_replace_at`.
#[cfg(test)]
use crate::infra::fs::atomic_replace;

const MAGIC: &[u8; 4] = b"ECSI";
const VERSION: u32 = 11;
const ARCHIVE_ALIGNMENT: usize = 16;
const HEADER_SIZE: usize = 32;
const CHUNK_HEADER_SIZE: usize = 16;
const MAX_SOURCE_BYTES: usize = 1024 * 1024;
pub(crate) const CHUNK_ENTRY_LIMIT: usize = 4_096;
pub(crate) const CHUNK_PAYLOAD_TARGET_BYTES: usize = 4 * 1024 * 1024;
/// Bit 63 of a record header's second word marks a signature segment record; a chunk record's
/// second word is its entry count, at most `CHUNK_ENTRY_LIMIT`.
const SEGMENT_RECORD_TAG: u64 = 1 << 63;
/// Every game's signatures are recorded up to its first depth above this bound
/// (`db::position_signature`). Measured on a 12.4M-game reference (2026-12-08): 207 of 210
/// positions sampled at plies 6-24 lie within it (179 with a bound of 24), its segments add about
/// 82 bytes per game (43 with 24), and a position within it costs 0.9 CPU-seconds on average
/// instead of the full scan's 17.5.
const SIGNATURE_DEPTH_BOUND: u16 = 32;
/// A signature segment covers the entries of the chunks written since the previous segment, at
/// least this many unless it is the last one. Its writer holds one `(key, offset)` pair per recorded
/// signature, about 17 per game with the depth bound above: some 300 MB for a segment of this size.
const SIGNATURE_SEGMENT_ENTRIES: usize = 1 << 20;

#[derive(Debug, Clone, Copy)]
struct ArchiveHeader {
    source_len: usize,
    entry_count: usize,
    chunk_count: usize,
}

fn invalid_data(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

fn read_u64(bytes: &[u8], offset: usize, name: &str) -> io::Result<u64> {
    let end = offset
        .checked_add(8)
        .ok_or_else(|| invalid_data(format!("{name} offset overflow")))?;
    let value = bytes
        .get(offset..end)
        .ok_or_else(|| invalid_data(format!("missing {name}")))?;
    Ok(u64::from_le_bytes(
        value
            .try_into()
            .map_err(|_| invalid_data(format!("invalid {name}")))?,
    ))
}

fn checked_usize(value: u64, name: &str) -> io::Result<usize> {
    usize::try_from(value).map_err(|_| invalid_data(format!("{name} exceeds platform limits")))
}

fn align_up(offset: usize) -> io::Result<usize> {
    offset
        .checked_add(ARCHIVE_ALIGNMENT - 1)
        .map(|value| value & !(ARCHIVE_ALIGNMENT - 1))
        .ok_or_else(|| invalid_data("archive offset overflow"))
}

fn verify_header(header: &[u8]) -> io::Result<ArchiveHeader> {
    if header.len() < HEADER_SIZE {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "File too small for header",
        ));
    }

    if &header[0..4] != MAGIC {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Invalid magic bytes",
        ));
    }

    let version = u32::from_le_bytes(
        header[4..8]
            .try_into()
            .map_err(|_| invalid_data("invalid version field"))?,
    );
    if version != VERSION {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("Unsupported version: {} (expected {})", version, VERSION),
        ));
    }

    Ok(ArchiveHeader {
        source_len: checked_usize(read_u64(header, 8, "source length")?, "source length")?,
        entry_count: checked_usize(read_u64(header, 16, "entry count")?, "entry count")?,
        chunk_count: checked_usize(read_u64(header, 24, "chunk count")?, "chunk count")?,
    })
}

fn decode_index_source<B: AsRef<[u8]>>(
    header_bytes: &[u8],
    read_source: impl FnOnce(usize) -> io::Result<B>,
) -> io::Result<(ArchiveHeader, IndexSource, usize)> {
    let header = verify_header(header_bytes)?;
    if header.source_len > MAX_SOURCE_BYTES {
        return Err(invalid_data("index source exceeds the metadata limit"));
    }
    if !header.source_len.is_multiple_of(ARCHIVE_ALIGNMENT) {
        return Err(invalid_data("misaligned index source length"));
    }
    let source_end = HEADER_SIZE
        .checked_add(header.source_len)
        .ok_or_else(|| invalid_data("source bounds overflow"))?;
    let source = read_source(header.source_len)?;
    let source_bytes = source.as_ref();
    if source_bytes.len() != header.source_len {
        return Err(invalid_data("truncated index source"));
    }
    if !(source_bytes.as_ptr() as usize).is_multiple_of(ARCHIVE_ALIGNMENT) {
        return Err(invalid_data("misaligned index source"));
    }
    let source = rkyv::from_bytes::<IndexSource, rkyv::rancor::Error>(source_bytes)
        .map_err(|error| invalid_data(format!("invalid index source archive: {error}")))?;
    Ok((header, source, source_end))
}

fn read_source_exact(reader: &mut impl Read, bytes: &mut [u8], truncation: &str) -> io::Result<()> {
    let result = reader.read_exact(bytes);
    #[cfg(test)]
    let result =
        super::inject_unlink_probe_fault(super::UnlinkProbeStage::SourceRead, None, result);
    result.map_err(|error| {
        if error.kind() == io::ErrorKind::UnexpectedEof {
            invalid_data(truncation)
        } else {
            error
        }
    })
}

/// Reads only the header and recorded source from an opened archive, without mapping it
/// or reading any chunks. The caller owns and closes the read handle before deletion.
pub(crate) fn read_index_source(reader: &mut impl Read) -> io::Result<IndexSource> {
    let mut header_bytes = [0; HEADER_SIZE];
    read_source_exact(reader, &mut header_bytes, "File too small for header")?;
    let (_, source, _) = decode_index_source(&header_bytes, |source_len| {
        let mut bytes = rkyv::util::AlignedVec::<ARCHIVE_ALIGNMENT>::with_capacity(source_len);
        bytes.resize(source_len, 0);
        read_source_exact(reader, &mut bytes, "truncated index source")?;
        Ok(bytes)
    })?;
    Ok(source)
}

/// Observed file provenance `(object, length, modified)` for rebinding copied database sidecars.
#[derive(Clone, Copy, Debug)]
pub(crate) struct SidecarFileStamp {
    pub(crate) object: (u64, u64),
    pub(crate) length: u64,
    pub(crate) modified: std::time::SystemTime,
}

/// Rebinds a copied search index archive's `IndexSource` header to the destination database's
/// newly observed identity and metadata, copying existing chunks verbatim without rebuilding.
/// Returns `Ok(true)` when the sidecar matched the source database provenance and was rebound,
/// or `Ok(false)` when the sidecar is absent, corrupt/truncated/older-version, or stale.
pub(crate) fn rebind_index_source_at(
    parent: &File,
    leaf: &OsStr,
    expected_source: SidecarFileStamp,
    new_target: SidecarFileStamp,
) -> Result<bool, Error> {
    let mut source_file = match crate::infra::fs::open_regular_at(
        parent,
        leaf,
        crate::infra::fs::RegularFileAccess::ReadOnly,
    ) {
        Ok(file) => file,
        Err(error) if error.is_missing_entry() => return Ok(false),
        Err(error) => return Err(error),
    };
    let mut header_bytes = [0; HEADER_SIZE];
    match read_source_exact(
        &mut source_file,
        &mut header_bytes,
        "File too small for header",
    ) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::InvalidData => {
            return Ok(false);
        }
        Err(error) => return Err(error.into()),
    }
    let (header, mut source, source_end) = match decode_index_source(&header_bytes, |source_len| {
        let mut bytes = rkyv::util::AlignedVec::<ARCHIVE_ALIGNMENT>::with_capacity(source_len);
        bytes.resize(source_len, 0);
        read_source_exact(&mut source_file, &mut bytes, "truncated index source")?;
        Ok(bytes)
    }) {
        Ok(decoded) => decoded,
        Err(error) if error.kind() == std::io::ErrorKind::InvalidData => {
            return Ok(false);
        }
        Err(error) => return Err(error.into()),
    };
    let expected_modified_nanos = expected_source
        .modified
        .duration_since(std::time::SystemTime::UNIX_EPOCH)
        .map_err(std::io::Error::other)?
        .as_nanos();
    if source.object != expected_source.object
        || source.database_length != expected_source.length
        || source.database_modified_nanos != expected_modified_nanos
    {
        return Ok(false);
    }
    let new_modified_nanos = new_target
        .modified
        .duration_since(std::time::SystemTime::UNIX_EPOCH)
        .map_err(std::io::Error::other)?
        .as_nanos();
    source.object = new_target.object;
    source.database_length = new_target.length;
    source.database_modified_nanos = new_modified_nanos;
    let source_bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&source).map_err(|error| {
        Error::InvalidInput(format!("index source serialization failed: {error}"))
    })?;
    if source_bytes.len() > MAX_SOURCE_BYTES {
        return Err(Error::ResourceLimit(
            "search index source exceeds the metadata limit".into(),
        ));
    }
    let aligned_source_len = align_up(source_bytes.len()).map_err(Error::from)?;
    let source_len_u64 = u64::try_from(aligned_source_len)
        .map_err(|_| Error::ResourceLimit("search index source is too large".into()))?;
    let entry_count_u64 = u64::try_from(header.entry_count)
        .map_err(|_| Error::ResourceLimit("search index entry count overflow".into()))?;
    let chunk_count_u64 = u64::try_from(header.chunk_count)
        .map_err(|_| Error::ResourceLimit("search index chunk count overflow".into()))?;
    source_file
        .seek(SeekFrom::Start(u64::try_from(source_end).map_err(
            |_| Error::InvalidInput("source offset overflow".into()),
        )?))
        .map_err(Error::from)?;
    // Move `source_file` into the write closure and drop it before `atomic_replace_at` commits
    // the rename so classic-rename Windows filesystems do not reject the replace.
    let outcome = atomic_replace_at(parent, leaf, move |dest| {
        write_header(dest, source_len_u64, entry_count_u64, chunk_count_u64)?;
        dest.write_all(&source_bytes)?;
        let _ = write_padding(dest, HEADER_SIZE + source_bytes.len())?;
        io::copy(&mut source_file, dest)?;
        drop(source_file);
        Ok(())
    })?;
    crate::infra::fs::require_durable(outcome, DurabilityStage::SearchIndexReplacement)?;
    Ok(true)
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Archive, Serialize, Deserialize)]
#[rkyv(compare(PartialEq), derive(Debug))]
#[repr(u8)]
pub enum GameResult {
    #[default]
    None = 0,
    WhiteWin = 1,
    BlackWin = 2,
    Draw = 3,
    Other = 4,
}

impl GameResult {
    pub fn from_str(s: Option<&str>) -> Self {
        match s {
            Some("1-0") => GameResult::WhiteWin,
            Some("0-1") => GameResult::BlackWin,
            Some("1/2-1/2") => GameResult::Draw,
            Some(_) => GameResult::Other,
            None => GameResult::None,
        }
    }

    pub fn to_str(self) -> Option<&'static str> {
        match self {
            GameResult::None => None,
            GameResult::WhiteWin => Some("1-0"),
            GameResult::BlackWin => Some("0-1"),
            GameResult::Draw => Some("1/2-1/2"),
            GameResult::Other => Some("*"),
        }
    }
}

#[derive(Debug, Clone, Archive, Serialize, Deserialize)]
#[rkyv(compare(PartialEq), derive(Debug))]
pub struct SearchGameEntry {
    pub id: i32,
    pub white_id: i32,
    pub black_id: i32,
    pub date: Option<String>,
    pub result: GameResult,
    pub pawn_home: u16,
    pub white_material: u8,
    pub black_material: u8,
    pub white_elo: i16,
    pub black_elo: i16,
    pub fen: Option<String>,
    pub moves: Vec<u8>,
    /// The time classes the game counts as, a never-empty bit set (`db::time_class`).
    pub time_classes: u8,
}

#[derive(Clone, Debug, Archive, Serialize, Deserialize)]
pub struct SearchIndexChunk {
    pub entries: Vec<SearchGameEntry>,
}

/// The games of a contiguous run of entries listed per signature (`db::position_signature`).
/// Entry offsets are relative to `first_entry`. A game whose start position or a mainline move up
/// to its first depth above `depth_bound` does not decode is listed in `unindexed` instead, and in
/// no posting list, so a covered query still replays it.
#[derive(Clone, Debug, Archive, Serialize, Deserialize)]
struct SignatureSegment {
    depth_bound: u16,
    first_entry: u64,
    entry_count: u32,
    /// Strictly ascending signature keys.
    keys: Vec<u64>,
    /// `ends[i]` is the end of `keys[i]`'s list in `postings`; the list starts at `ends[i - 1]`.
    ends: Vec<u32>,
    /// LEB128 deltas of each list's strictly ascending entry offsets, the first from 0.
    postings: Vec<u8>,
    /// Strictly ascending entry offsets of the games no posting list carries.
    unindexed: Vec<u32>,
}

/// Provenance recorded with every archive. The canonical database identity,
/// repository revision and filesystem freshness must agree before an archive
/// can be used for a query.
#[derive(Clone, Debug, Default, PartialEq, Eq, Hash, Archive, Serialize, Deserialize)]
pub struct IndexSource {
    pub object: (u64, u64),
    pub revision: u64,
    pub database_length: u64,
    pub database_modified_nanos: u128,
}

impl IndexSource {
    fn index_source_from_parts(
        object: (u64, u64),
        revision: u64,
        length: u64,
        modified: std::time::SystemTime,
    ) -> Result<Self, Error> {
        let database_modified_nanos = modified
            .duration_since(std::time::SystemTime::UNIX_EPOCH)
            .map_err(std::io::Error::other)?
            .as_nanos();
        Ok(Self {
            object,
            revision,
            database_length: length,
            database_modified_nanos,
        })
    }

    #[cfg(test)]
    pub fn from_database(database: &Path, revision: u64) -> Result<Self, Error> {
        let database = database.canonicalize()?;
        let metadata = database.metadata()?;
        Self::index_source_from_parts(
            crate::infra::path_authority::opened_file_identity(&File::open(&database)?)?,
            revision,
            metadata.len(),
            metadata.modified()?,
        )
    }

    pub fn from_database_identity(
        identity: &super::repository::DatabaseIdentity,
    ) -> Result<Self, Error> {
        Self::index_source_from_parts(
            identity.object,
            identity.data_revision,
            identity.length,
            identity.modified,
        )
    }
}

#[cfg(test)]
impl SearchIndexChunk {
    pub fn new() -> Self {
        Self {
            entries: Vec::new(),
        }
    }

    pub fn with_capacity(capacity: usize) -> Self {
        Self {
            entries: Vec::with_capacity(capacity),
        }
    }

    pub fn push(&mut self, entry: SearchGameEntry) {
        self.entries.push(entry);
    }

    pub fn write_to<P: AsRef<Path>>(&self, path: P) -> Result<(), Error> {
        crate::infra::fs::require_durable(
            self.write_to_with_source(path, IndexSource::default())?,
            DurabilityStage::SearchIndexReplacement,
        )
    }

    pub fn write_to_with_source<P: AsRef<Path>>(
        &self,
        path: P,
        source: IndexSource,
    ) -> Result<AtomicFileOutcome, Error> {
        atomic_replace(path.as_ref(), |file| {
            write_chunked_archive(file, source, self.entries.iter().cloned().map(Ok))
        })
    }
}

pub(crate) fn write_entries_to_at<I>(
    parent: &File,
    leaf: &OsStr,
    source: IndexSource,
    entries: I,
    cancellation: &CancellationToken,
) -> Result<AtomicFileOutcome, Error>
where
    I: IntoIterator<Item = Result<SearchGameEntry, Error>>,
{
    atomic_replace_at(parent, leaf, |file| {
        let mut entries = entries.into_iter();
        write_chunked_archive_cancellable(file, source, &mut entries, cancellation)
    })
}

fn write_header<W: Write + ?Sized>(
    file: &mut W,
    source_len: u64,
    entry_count: u64,
    chunk_count: u64,
) -> Result<(), Error> {
    file.write_all(MAGIC).map_err(Error::from)?;
    file.write_all(&VERSION.to_le_bytes())
        .map_err(Error::from)?;
    file.write_all(&source_len.to_le_bytes())?;
    file.write_all(&entry_count.to_le_bytes())?;
    file.write_all(&chunk_count.to_le_bytes())?;
    Ok(())
}

fn write_padding<W: Write + ?Sized>(file: &mut W, position: usize) -> Result<usize, Error> {
    let aligned = align_up(position).map_err(Error::from)?;
    file.write_all(&[0; ARCHIVE_ALIGNMENT][..aligned - position])?;
    Ok(aligned)
}

fn estimated_entry_bytes(entry: &SearchGameEntry) -> usize {
    std::mem::size_of::<SearchGameEntry>()
        .saturating_add(entry.date.as_ref().map_or(0, String::len))
        .saturating_add(entry.fen.as_ref().map_or(0, String::len))
        .saturating_add(entry.moves.len())
}

fn write_chunk<W: Write + Seek + ?Sized>(
    file: &mut W,
    entries: &mut Vec<SearchGameEntry>,
    cancellation: &CancellationToken,
) -> Result<u64, Error> {
    for entry in entries.iter() {
        crate::db::encoding::try_iter_mainline_move_bytes_cancellable(&entry.moves, cancellation)?;
    }
    let index = SearchIndexChunk {
        entries: std::mem::take(entries),
    };
    let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&index).map_err(|error| {
        Error::InvalidInput(format!("search index serialization failed: {error}"))
    })?;
    rkyv::access::<ArchivedSearchIndexChunk, rkyv::rancor::Error>(&bytes).map_err(|error| {
        Error::InvalidInput(format!(
            "search index validation before publish failed: {error}"
        ))
    })?;
    let entry_count = u64::try_from(index.entries.len())
        .map_err(|_| Error::ResourceLimit("search index chunk has too many entries".into()))?;
    write_record(file, &bytes, entry_count)?;
    Ok(entry_count)
}

/// One record: payload length, the second header word (a chunk's entry count, or a segment's
/// entry count tagged with `SEGMENT_RECORD_TAG`), the payload, and zero padding to the alignment.
fn write_record<W: Write + Seek + ?Sized>(
    file: &mut W,
    payload: &[u8],
    word: u64,
) -> Result<(), Error> {
    let payload_len = u64::try_from(payload.len())
        .map_err(|_| Error::ResourceLimit("search index record is too large".into()))?;
    file.write_all(&payload_len.to_le_bytes())?;
    file.write_all(&word.to_le_bytes())?;
    file.write_all(payload)?;
    let position = usize::try_from(file.stream_position()?)
        .map_err(|_| Error::ResourceLimit("search index position overflow".into()))?;
    let _ = write_padding(file, position)?;
    Ok(())
}

#[cfg(test)]
thread_local! {
    static RECORD_ENTRIES_OVERRIDE: std::cell::Cell<Option<usize>> =
        const { std::cell::Cell::new(None) };
}

/// Runs `run` with chunks and signature segments of at most `entries` games each, so a test writes
/// several of both from a few games. The writer runs on the calling thread; the previous size is
/// restored also when `run` panics.
#[cfg(test)]
pub(crate) fn with_small_records<T>(entries: usize, run: impl FnOnce() -> T) -> T {
    struct Restore(Option<usize>);
    impl Drop for Restore {
        fn drop(&mut self) {
            RECORD_ENTRIES_OVERRIDE.set(self.0);
        }
    }
    let _restore = Restore(RECORD_ENTRIES_OVERRIDE.replace(Some(entries)));
    run()
}

fn segment_entries() -> usize {
    #[cfg(test)]
    if let Some(entries) = RECORD_ENTRIES_OVERRIDE.get() {
        return entries;
    }
    SIGNATURE_SEGMENT_ENTRIES
}

fn chunk_entry_limit() -> usize {
    #[cfg(test)]
    if let Some(entries) = RECORD_ENTRIES_OVERRIDE.get() {
        return entries.min(CHUNK_ENTRY_LIMIT);
    }
    CHUNK_ENTRY_LIMIT
}

/// A game of `plies` pseudo-random legal moves from `fen` (or the standard start), seeded by
/// `seed`, encoded as the importer stores moves, with every position it passes.
#[cfg(test)]
pub(crate) fn random_encoded_game(
    seed: u64,
    plies: usize,
    fen: Option<&str>,
) -> (Vec<u8>, Vec<shakmaty::Chess>) {
    use shakmaty::Position;
    let mut chess = crate::db::encoding::database_start_position(0, fen).unwrap();
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut bytes = Vec::new();
    let mut positions = vec![chess.clone()];
    for _ in 0..plies {
        let moves = chess.legal_moves();
        if moves.is_empty() {
            break;
        }
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        let chosen = moves[(state >> 33) as usize % moves.len()].clone();
        bytes.push(crate::db::encoding::encode_move(&chosen, &chess).unwrap());
        chess.play_unchecked(&chosen);
        positions.push(chess.clone());
    }
    (bytes, positions)
}

/// The distinct signature keys a game passes with depth at most `bound`, replaying its mainline
/// to its first depth above `bound`; `None` when its start position or one of those moves does not
/// decode.
fn entry_signature_keys(fen: Option<&str>, moves: &[u8], bound: u16) -> Option<Vec<u64>> {
    use crate::db::position_signature::signature;
    use shakmaty::Position;
    let mut chess = crate::db::encoding::database_start_position(0, fen).ok()?;
    let mut keys = Vec::new();
    let start = signature(chess.board());
    if start.depth > bound {
        return Some(keys);
    }
    keys.push(start.key);
    for byte in crate::db::encoding::try_iter_mainline_move_bytes(moves).ok()? {
        let played = crate::db::encoding::decode_move(byte, &chess)?;
        chess.play_unchecked(&played);
        if crate::db::position_signature::is_irreversible(&played) {
            let next = signature(chess.board());
            if next.depth > bound {
                break;
            }
            keys.push(next.key);
        }
    }
    // Different signatures may share a key; a game is listed once per key.
    keys.sort_unstable();
    keys.dedup();
    Some(keys)
}

/// The signature segment being collected while chunks are written.
#[derive(Default)]
struct SegmentBuilder {
    first_entry: u64,
    entry_count: u32,
    pairs: Vec<(u64, u32)>,
    unindexed: Vec<u32>,
}

impl SegmentBuilder {
    /// Records the signatures of a chunk about to be written, computed in parallel.
    fn add_chunk(
        &mut self,
        chunk: &[SearchGameEntry],
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        // A child token per worker keeps the workers off the shared token's lock.
        let keys = chunk
            .par_iter()
            .map_init(
                || cancellation.child_token(),
                |token, entry| {
                    if token.is_cancelled() {
                        return Err(Error::Cancellation);
                    }
                    Ok(entry_signature_keys(
                        entry.fen.as_deref(),
                        &entry.moves,
                        SIGNATURE_DEPTH_BOUND,
                    ))
                },
            )
            .collect::<Result<Vec<_>, Error>>()?;
        for keys in keys {
            let offset = self.entry_count;
            match keys {
                Some(keys) => self.pairs.extend(keys.into_iter().map(|key| (key, offset))),
                None => self.unindexed.push(offset),
            }
            self.entry_count = self.entry_count.checked_add(1).ok_or_else(|| {
                Error::ResourceLimit("search index signature segment overflow".into())
            })?;
        }
        Ok(())
    }

    /// Writes the collected segment when it is full, or whenever it is non-empty with `last`.
    fn write_if_due(
        &mut self,
        file: &mut dyn WriteSeek,
        last: bool,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        let full = usize::try_from(self.entry_count).is_ok_and(|count| count >= segment_entries());
        if self.entry_count == 0 || !(full || last) {
            return Ok(());
        }
        let next = SegmentBuilder {
            first_entry: self
                .first_entry
                .checked_add(u64::from(self.entry_count))
                .ok_or_else(|| Error::ResourceLimit("search index entry count overflow".into()))?,
            ..SegmentBuilder::default()
        };
        let segment = std::mem::replace(self, next).finish(cancellation)?;
        let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&segment).map_err(|error| {
            Error::InvalidInput(format!(
                "search index segment serialization failed: {error}"
            ))
        })?;
        rkyv::access::<ArchivedSignatureSegment, rkyv::rancor::Error>(&bytes).map_err(|error| {
            Error::InvalidInput(format!(
                "search index segment validation before publish failed: {error}"
            ))
        })?;
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        write_record(
            file,
            &bytes,
            SEGMENT_RECORD_TAG | u64::from(segment.entry_count),
        )
    }

    fn finish(mut self, cancellation: &CancellationToken) -> Result<SignatureSegment, Error> {
        self.pairs.par_sort_unstable();
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let mut keys = Vec::new();
        let mut ends = Vec::new();
        let mut postings = Vec::new();
        let mut previous: Option<(u64, u32)> = None;
        for (key, offset) in self.pairs {
            let delta = match previous {
                Some((previous_key, previous_offset)) if previous_key == key => {
                    offset - previous_offset
                }
                _ => {
                    if previous.is_some() {
                        ends.push(postings_end(&postings)?);
                    }
                    keys.push(key);
                    offset
                }
            };
            write_varint(&mut postings, delta);
            previous = Some((key, offset));
        }
        if previous.is_some() {
            ends.push(postings_end(&postings)?);
        }
        Ok(SignatureSegment {
            depth_bound: SIGNATURE_DEPTH_BOUND,
            first_entry: self.first_entry,
            entry_count: self.entry_count,
            keys,
            ends,
            postings,
            unindexed: self.unindexed,
        })
    }
}

fn postings_end(postings: &[u8]) -> Result<u32, Error> {
    u32::try_from(postings.len())
        .map_err(|_| Error::ResourceLimit("search index posting lists are too large".into()))
}

fn write_varint(bytes: &mut Vec<u8>, mut value: u32) {
    while value >= 0x80 {
        bytes.push((value as u8 & 0x7F) | 0x80);
        value >>= 7;
    }
    bytes.push(value as u8);
}

/// Reads one LEB128 `u32` at `*position`, refusing a truncated, over-long or overflowing value.
fn read_varint(bytes: &[u8], position: &mut usize) -> Option<u32> {
    let mut value = 0_u32;
    for shift in [0_u32, 7, 14, 21, 28] {
        let byte = *bytes.get(*position)?;
        *position += 1;
        let low = u32::from(byte & 0x7F);
        if shift == 28 && low > 0x0F {
            return None;
        }
        value |= low << shift;
        if byte & 0x80 == 0 {
            // A trailing zero continuation group would encode the same value twice.
            if shift > 0 && byte == 0 {
                return None;
            }
            return Some(value);
        }
    }
    None
}

#[cfg(test)]
fn write_chunked_archive<W, I>(file: &mut W, source: IndexSource, entries: I) -> Result<(), Error>
where
    W: Write + Seek,
    I: IntoIterator<Item = Result<SearchGameEntry, Error>>,
{
    let mut entries = entries.into_iter();
    write_chunked_archive_cancellable(file, source, &mut entries, &CancellationToken::new())
}

trait WriteSeek: Write + Seek {}

impl<W: Write + Seek + ?Sized> WriteSeek for W {}

fn write_chunked_archive_cancellable(
    file: &mut dyn WriteSeek,
    source: IndexSource,
    entries: &mut dyn Iterator<Item = Result<SearchGameEntry, Error>>,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let source_bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&source).map_err(|error| {
        Error::InvalidInput(format!("index source serialization failed: {error}"))
    })?;
    rkyv::access::<ArchivedIndexSource, rkyv::rancor::Error>(&source_bytes).map_err(|error| {
        Error::InvalidInput(format!(
            "index source validation before publish failed: {error}"
        ))
    })?;
    let source_len = u64::try_from(source_bytes.len())
        .map_err(|_| Error::ResourceLimit("search index source is too large".into()))?;
    if source_bytes.len() > MAX_SOURCE_BYTES {
        return Err(Error::ResourceLimit(
            "search index source exceeds the metadata limit".into(),
        ));
    }
    if !source_bytes.len().is_multiple_of(ARCHIVE_ALIGNMENT) {
        return Err(Error::InvalidInput(
            "serialized index source has invalid alignment".into(),
        ));
    }
    write_header(file, source_len, 0, 0)?;
    file.write_all(&source_bytes)?;

    let mut chunk = Vec::with_capacity(CHUNK_ENTRY_LIMIT);
    let mut segment = SegmentBuilder::default();
    let mut estimated_bytes = 0_usize;
    let mut total_entries = 0_u64;
    let mut chunk_count = 0_u64;
    for entry in entries {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let entry = entry?;
        crate::db::encoding::try_iter_mainline_move_bytes_cancellable(&entry.moves, cancellation)?;
        let entry_bytes = estimated_entry_bytes(&entry);
        if !chunk.is_empty()
            && (chunk.len() >= chunk_entry_limit()
                || estimated_bytes.saturating_add(entry_bytes) > CHUNK_PAYLOAD_TARGET_BYTES)
        {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            segment.add_chunk(&chunk, cancellation)?;
            total_entries = total_entries
                .checked_add(write_chunk(file, &mut chunk, cancellation)?)
                .ok_or_else(|| Error::ResourceLimit("search index entry count overflow".into()))?;
            chunk_count = chunk_count
                .checked_add(1)
                .ok_or_else(|| Error::ResourceLimit("search index chunk count overflow".into()))?;
            segment.write_if_due(file, false, cancellation)?;
            estimated_bytes = 0;
        }
        estimated_bytes = estimated_bytes.saturating_add(entry_bytes);
        chunk.push(entry);
    }
    if !chunk.is_empty() {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        segment.add_chunk(&chunk, cancellation)?;
        total_entries = total_entries
            .checked_add(write_chunk(file, &mut chunk, cancellation)?)
            .ok_or_else(|| Error::ResourceLimit("search index entry count overflow".into()))?;
        chunk_count = chunk_count
            .checked_add(1)
            .ok_or_else(|| Error::ResourceLimit("search index chunk count overflow".into()))?;
    }
    segment.write_if_due(file, true, cancellation)?;
    file.seek(SeekFrom::Start(0))?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    write_header(file, source_len, total_entries, chunk_count)?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    Ok(())
}

#[cfg(test)]
impl Default for SearchIndexChunk {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Clone, Copy)]
pub struct SearchGameEntryRef<'a> {
    pub id: i32,
    pub white_id: i32,
    pub black_id: i32,
    pub date: Option<&'a str>,
    pub result: GameResult,
    pub pawn_home: u16,
    pub white_elo: i16,
    pub black_elo: i16,
    pub fen: Option<&'a str>,
    pub moves: &'a [u8],
    pub time_classes: u8,
}

impl<'a> From<&'a SearchGameEntry> for SearchGameEntryRef<'a> {
    fn from(entry: &'a SearchGameEntry) -> Self {
        Self {
            id: entry.id,
            white_id: entry.white_id,
            black_id: entry.black_id,
            date: entry.date.as_deref(),
            result: entry.result,
            pawn_home: entry.pawn_home,
            white_elo: entry.white_elo,
            black_elo: entry.black_elo,
            fen: entry.fen.as_deref(),
            moves: &entry.moves,
            time_classes: entry.time_classes,
        }
    }
}

impl<'a> From<&'a ArchivedSearchGameEntry> for SearchGameEntryRef<'a> {
    fn from(entry: &'a ArchivedSearchGameEntry) -> Self {
        Self {
            id: entry.id.into(),
            white_id: entry.white_id.into(),
            black_id: entry.black_id.into(),
            date: entry.date.as_ref().map(|date| date.as_str()),
            result: match entry.result {
                ArchivedGameResult::None => GameResult::None,
                ArchivedGameResult::WhiteWin => GameResult::WhiteWin,
                ArchivedGameResult::BlackWin => GameResult::BlackWin,
                ArchivedGameResult::Draw => GameResult::Draw,
                ArchivedGameResult::Other => GameResult::Other,
            },
            pawn_home: entry.pawn_home.into(),
            white_elo: entry.white_elo.into(),
            black_elo: entry.black_elo.into(),
            fen: entry.fen.as_ref().map(|fen| fen.as_str()),
            moves: &entry.moves,
            time_classes: entry.time_classes,
        }
    }
}

pub struct SearchGameData {
    pub id: i32,
    pub white_id: i32,
    pub black_id: i32,
    pub date: Option<String>,
    pub result: Option<String>,
    pub moves: Vec<u8>,
    pub fen: Option<String>,
    pub pawn_home: i32,
    pub white_material: i32,
    pub black_material: i32,
    pub white_elo: Option<i32>,
    pub black_elo: Option<i32>,
    pub time_control: Option<String>,
    pub event_name: Option<String>,
}

/// Import stores any rating that parses as an `i32`. Saturating it, instead of failing the
/// row, keeps one out-of-range tag from aborting index generation for the whole database.
/// The band filter (`search::elo_in_range`) and the max-Elo ordering key still agree with
/// the SQL path for every band whose bounds lie strictly inside `i16`; only a band touching
/// `i16::MIN` or `i16::MAX` can admit a saturated rating. `None` is the unrated value, 0.
fn clamp_elo(elo: Option<i32>) -> i16 {
    match elo {
        None => 0,
        Some(elo) => elo.clamp(i32::from(i16::MIN), i32::from(i16::MAX)) as i16,
    }
}

impl SearchGameEntry {
    pub fn from_game_data(data: SearchGameData) -> Result<Self, Error> {
        Self::from_game_data_cancellable(data, &CancellationToken::new())
    }

    pub(crate) fn from_game_data_cancellable(
        data: SearchGameData,
        cancellation: &CancellationToken,
    ) -> Result<Self, Error> {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        crate::db::encoding::try_iter_mainline_move_bytes_cancellable(&data.moves, cancellation)?;
        Ok(Self {
            id: data.id,
            white_id: data.white_id,
            black_id: data.black_id,
            date: data.date,
            result: GameResult::from_str(data.result.as_deref()),
            pawn_home: u16::try_from(data.pawn_home).map_err(|_| {
                Error::InvalidInput(format!("pawn_home out of range: {}", data.pawn_home))
            })?,
            white_material: u8::try_from(data.white_material).map_err(|_| {
                Error::InvalidInput(format!(
                    "white_material out of range: {}",
                    data.white_material
                ))
            })?,
            black_material: u8::try_from(data.black_material).map_err(|_| {
                Error::InvalidInput(format!(
                    "black_material out of range: {}",
                    data.black_material
                ))
            })?,
            white_elo: clamp_elo(data.white_elo),
            black_elo: clamp_elo(data.black_elo),
            fen: data.fen,
            moves: data.moves,
            time_classes: crate::db::time_class::game_time_class_mask(
                data.time_control.as_deref(),
                data.event_name.as_deref(),
            ),
        })
    }
}

#[derive(Clone, Debug)]
pub struct MmapSearchIndex {
    /// The mapping owns the bytes. Archive references are created only for an
    /// individual method call, never stored with a fabricated lifetime.
    mmap: Arc<Mmap>,
    entry_count: usize,
    source: IndexSource,
    chunks: Arc<[ChunkMetadata]>,
    /// Ascending, contiguous, covering every entry; empty only for an empty index.
    segments: Arc<[SegmentMetadata]>,
    signature_depth: u16,
    /// How often a chunk archive was accessed, for tests that pin how reads touch chunks.
    #[cfg(test)]
    chunk_accesses: Arc<std::sync::atomic::AtomicUsize>,
}

#[derive(Clone, Debug)]
struct ChunkMetadata {
    payload_offset: usize,
    payload_len: usize,
    first_entry: usize,
    entry_count: usize,
}

#[derive(Debug, Clone, Copy)]
struct SegmentMetadata {
    payload_offset: usize,
    payload_len: usize,
    first_entry: usize,
}

#[cfg(test)]
type MoveValidationHook = Arc<dyn Fn(i32) + Send + Sync>;

#[cfg(test)]
thread_local! {
    static MOVE_VALIDATION_HOOK: std::cell::RefCell<Option<MoveValidationHook>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(super) struct MoveValidationObserver(Option<MoveValidationHook>);

#[cfg(test)]
impl MoveValidationObserver {
    pub(super) fn install(hook: impl Fn(i32) + Send + Sync + 'static) -> Self {
        Self(MOVE_VALIDATION_HOOK.with(|slot| slot.replace(Some(Arc::new(hook)))))
    }
}

#[cfg(test)]
impl Drop for MoveValidationObserver {
    fn drop(&mut self) {
        MOVE_VALIDATION_HOOK.with(|slot| slot.replace(self.0.take()));
    }
}

impl MmapSearchIndex {
    /// A weak handle to the mapping shared by every clone of this index, so the search cache can
    /// tell when no reader of it remains.
    pub(crate) fn mapping_weak(&self) -> std::sync::Weak<Mmap> {
        Arc::downgrade(&self.mmap)
    }

    #[cfg(test)]
    pub fn open<P: AsRef<Path>>(path: P) -> io::Result<Self> {
        Self::open_file(File::open(path)?)
    }

    pub(crate) fn open_file(
        file: impl Into<crate::infra::inode_ownership::OwnedFile>,
    ) -> io::Result<Self> {
        Self::open_file_inner(file.into(), None)
    }

    pub(crate) fn open_file_cancellable(
        file: impl Into<crate::infra::inode_ownership::OwnedFile>,
        cancellation: &CancellationToken,
    ) -> Result<Self, Error> {
        Self::open_file_inner(file.into(), Some(cancellation)).map_err(|error| {
            if error.kind() == io::ErrorKind::Interrupted && cancellation.is_cancelled() {
                Error::Cancellation
            } else {
                Error::from(error)
            }
        })
    }

    fn open_file_inner(
        file: crate::infra::inode_ownership::OwnedFile,
        cancellation: Option<&CancellationToken>,
    ) -> io::Result<Self> {
        let check = |cancellation: Option<&CancellationToken>| {
            if cancellation.is_some_and(CancellationToken::is_cancelled) {
                Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"))
            } else {
                Ok(())
            }
        };
        check(cancellation)?;
        let file_len = checked_usize(file.metadata()?.len(), "archive file length")?;
        if file_len < HEADER_SIZE {
            return Err(invalid_data("File too small for header"));
        }
        // `Mmap::map` is unsafe because callers must retain the mapping. This
        // type owns it, never exposes mutable bytes, and validates every rkyv
        // offset before any archive data is read.
        let mmap = Arc::new(unsafe { Mmap::map(&file)? });
        let (header, source, source_end) = decode_index_source(&mmap, |source_len| {
            mmap.get(HEADER_SIZE..HEADER_SIZE + source_len)
                .ok_or_else(|| invalid_data("truncated index source"))
        })?;

        let mut cursor = source_end;
        let minimum_chunk_bytes = CHUNK_HEADER_SIZE + ARCHIVE_ALIGNMENT;
        if header.chunk_count > mmap.len().saturating_sub(cursor) / minimum_chunk_bytes + 1 {
            return Err(invalid_data("declared chunk count exceeds archive bounds"));
        }
        let mut chunks = Vec::new();
        let mut archived_chunks = Vec::new();
        let mut segments = Vec::new();
        let mut archived_segments = Vec::new();
        let mut counted_entries = 0_usize;
        let mut segmented_entries = 0_usize;
        while cursor < mmap.len() {
            check(cancellation)?;
            if cursor % ARCHIVE_ALIGNMENT != 0 {
                return Err(invalid_data("misaligned record header"));
            }
            let payload_len = checked_usize(
                read_u64(&mmap, cursor, "record payload length")?,
                "record payload length",
            )?;
            let entry_count_offset = cursor
                .checked_add(8)
                .ok_or_else(|| invalid_data("record entry-count offset overflow"))?;
            let word = read_u64(&mmap, entry_count_offset, "record entry count")?;
            let is_segment = word & SEGMENT_RECORD_TAG != 0;
            let entry_count = checked_usize(word & !SEGMENT_RECORD_TAG, "record entry count")?;
            if is_segment {
                if payload_len == 0 || entry_count == 0 {
                    return Err(invalid_data(
                        "invalid signature segment length or entry count",
                    ));
                }
            } else if chunks.len() == header.chunk_count {
                return Err(invalid_data("trailing bytes after search index chunks"));
            } else if payload_len == 0 || entry_count == 0 || entry_count > CHUNK_ENTRY_LIMIT {
                return Err(invalid_data("invalid chunk length or entry count"));
            }
            let payload_offset = cursor
                .checked_add(CHUNK_HEADER_SIZE)
                .ok_or_else(|| invalid_data("record payload offset overflow"))?;
            if payload_offset % ARCHIVE_ALIGNMENT != 0 {
                return Err(invalid_data("misaligned record payload"));
            }
            let payload_end = payload_offset
                .checked_add(payload_len)
                .ok_or_else(|| invalid_data("record payload bounds overflow"))?;
            let payload = mmap
                .get(payload_offset..payload_end)
                .ok_or_else(|| invalid_data("truncated search index record"))?;
            if !(payload.as_ptr() as usize).is_multiple_of(ARCHIVE_ALIGNMENT) {
                return Err(invalid_data("misaligned search index record"));
            }
            if is_segment {
                let archived =
                    rkyv::access::<ArchivedSignatureSegment, rkyv::rancor::Error>(payload)
                        .map_err(|error| {
                            invalid_data(format!("invalid signature segment: {error}"))
                        })?;
                let first_entry =
                    checked_usize(archived.first_entry.into(), "segment first entry")?;
                if first_entry != segmented_entries
                    || u32::from(archived.entry_count) as usize != entry_count
                {
                    return Err(invalid_data("signature segments are not contiguous"));
                }
                segmented_entries = segmented_entries
                    .checked_add(entry_count)
                    .ok_or_else(|| invalid_data("signature segment entry count overflow"))?;
                archived_segments.push(archived);
                segments.push(SegmentMetadata {
                    payload_offset,
                    payload_len,
                    first_entry,
                });
            } else {
                let archived =
                    rkyv::access::<ArchivedSearchIndexChunk, rkyv::rancor::Error>(payload)
                        .map_err(|error| {
                            invalid_data(format!("invalid search index chunk: {error}"))
                        })?;
                if archived.entries.len() != entry_count {
                    return Err(invalid_data("chunk entry count does not match payload"));
                }
                archived_chunks.push(archived);
                chunks.push(ChunkMetadata {
                    payload_offset,
                    payload_len,
                    first_entry: counted_entries,
                    entry_count,
                });
                counted_entries = counted_entries
                    .checked_add(entry_count)
                    .ok_or_else(|| invalid_data("total entry count overflow"))?;
            }
            cursor = align_up(payload_end)?;
            let padding = mmap
                .get(payload_end..cursor)
                .ok_or_else(|| invalid_data("truncated record padding"))?;
            if padding.iter().any(|byte| *byte != 0) {
                return Err(invalid_data("non-zero record padding"));
            }
        }
        if chunks.len() != header.chunk_count {
            return Err(invalid_data("truncated search index chunk"));
        }
        if counted_entries != header.entry_count {
            return Err(invalid_data("total entry count does not match chunks"));
        }
        if segmented_entries != header.entry_count {
            return Err(invalid_data("signature segments do not cover every entry"));
        }
        let signature_depth = match archived_segments.first() {
            Some(first) => u16::from(first.depth_bound),
            None => 0,
        };
        let segment_failure = archived_segments
            .par_iter()
            .map(|segment| -> io::Result<()> {
                check(cancellation)?;
                validate_segment(segment, signature_depth)
            })
            .find_first(Result::is_err);
        if let Some(failure) = segment_failure {
            failure?;
        }
        // Rayon stays in the caller's existing blocking job. Each chunk retains
        // sequential entry order, and find_first preserves the first failing
        // chunk while successful opens still validate every entry.
        #[cfg(test)]
        let validation_hook = MOVE_VALIDATION_HOOK.with(|slot| slot.borrow().clone());
        let failure = archived_chunks
            .par_iter()
            .map(|archived| -> io::Result<()> {
                check(cancellation)?;
                // is_cancelled locks token state. A child per active chunk keeps
                // byte-level checks independent while retaining parent cancellation.
                let chunk_cancellation = cancellation.map(CancellationToken::child_token);
                for entry in archived.entries.iter() {
                    #[cfg(test)]
                    if let Some(hook) = &validation_hook {
                        hook(entry.id.into());
                    }
                    check(chunk_cancellation.as_ref())?;
                    let validation = match chunk_cancellation.as_ref() {
                        Some(cancellation) => {
                            crate::db::encoding::try_iter_mainline_move_bytes_cancellable(
                                entry.moves.as_slice(),
                                cancellation,
                            )
                            .map(|_| ())
                        }
                        None => crate::db::encoding::try_iter_mainline_move_bytes(
                            entry.moves.as_slice(),
                        )
                        .map(|_| ()),
                    };
                    validation.map_err(|error| match error {
                        Error::Cancellation => io::Error::new(
                            io::ErrorKind::Interrupted,
                            "search index open cancelled",
                        ),
                        error => invalid_data(format!("invalid move stream: {error}")),
                    })?;
                }
                Ok(())
            })
            .find_first(Result::is_err);
        if let Some(failure) = failure {
            failure?;
        }
        check(cancellation)?;
        Ok(Self {
            mmap,
            entry_count: header.entry_count,
            source,
            chunks: chunks.into(),
            segments: segments.into(),
            signature_depth,
            #[cfg(test)]
            chunk_accesses: Arc::default(),
        })
    }

    fn archived_chunk(&self, chunk: &ChunkMetadata) -> &ArchivedSearchIndexChunk {
        #[cfg(test)]
        self.chunk_accesses
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        // `open` fully validates this immutable mapping. The checked access is
        // repeated to keep the lifetime local and avoid self-referential state.
        rkyv::access::<ArchivedSearchIndexChunk, rkyv::rancor::Error>(
            &self.mmap[chunk.payload_offset..chunk.payload_offset + chunk.payload_len],
        )
        .expect("validated immutable search archive")
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.entry_count
    }

    pub fn source(&self) -> &IndexSource {
        &self.source
    }

    /// The entry at `index` in archive order, or `None` past the end. Each call accesses its
    /// chunk's archive; production reads entries through `par_iter` or `par_entries_at`.
    #[cfg(test)]
    pub fn get_entry_ref(&self, index: usize) -> Option<SearchGameEntryRef<'_>> {
        let chunk = self.chunks.get(
            self.chunks
                .partition_point(|chunk| chunk.first_entry <= index)
                .checked_sub(1)?,
        )?;
        self.archived_chunk(chunk)
            .entries
            .get(index - chunk.first_entry)
            .map(SearchGameEntryRef::from)
    }

    /// Every game recorded with signature depth at most this bound is listed under each signature
    /// it passes up to that depth (`db::position_signature`); 0 for an empty index.
    pub(crate) fn signature_depth(&self) -> u16 {
        self.signature_depth
    }

    fn archived_segment(&self, segment: &SegmentMetadata) -> &ArchivedSignatureSegment {
        // `open` validated this segment's archive and contents in the immutable mapping.
        rkyv::access::<ArchivedSignatureSegment, rkyv::rancor::Error>(
            &self.mmap[segment.payload_offset..segment.payload_offset + segment.payload_len],
        )
        .expect("validated immutable search archive")
    }

    /// The entries that can reach a position whose signature key is `key` and whose depth is at
    /// most `signature_depth()`: those listed under `key` and the unindexed ones, ascending and
    /// without repeats. Cancellation is checked per segment.
    pub(crate) fn signature_candidates(
        &self,
        key: u64,
        cancellation: &CancellationToken,
    ) -> Result<Vec<usize>, Error> {
        let mut candidates = Vec::new();
        for metadata in self.segments.iter() {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let segment = self.archived_segment(metadata);
            let listed = segment_postings(segment, key).map_err(Error::from)?;
            let unindexed = segment.unindexed.iter().map(|offset| u32::from(*offset));
            let mut listed = listed.into_iter().peekable();
            let mut unindexed = unindexed.peekable();
            loop {
                let next = match (listed.peek(), unindexed.peek()) {
                    (Some(&a), Some(&b)) if a <= b => listed.next(),
                    (Some(_), Some(_)) => unindexed.next(),
                    (Some(_), None) => listed.next(),
                    (None, Some(_)) => unindexed.next(),
                    (None, None) => break,
                };
                if let Some(offset) = next {
                    candidates.push(metadata.first_entry + offset as usize);
                }
            }
        }
        Ok(candidates)
    }

    // The caller's reference remains tied to the immutable mapping.
    #[cfg(test)]
    pub fn iter(&self) -> SearchIndexIter<'_> {
        SearchIndexIter {
            index: self,
            next: 0,
        }
    }

    /// The entries at the ascending archive indices `indices`, in parallel over chunks, each chunk
    /// that holds one of them accessed once and no other: `(slot, entry)` for `indices[slot]`,
    /// `None` for an index past the end.
    pub(crate) fn par_entries_at<'a>(
        &'a self,
        indices: &'a [usize],
    ) -> impl ParallelIterator<Item = (usize, Option<SearchGameEntryRef<'a>>)> + 'a {
        let past_end = indices.partition_point(|index| *index < self.entry_count);
        self.chunks
            .par_iter()
            .flat_map_iter(move |chunk| {
                let start = indices.partition_point(|index| *index < chunk.first_entry);
                let end =
                    indices.partition_point(|index| *index < chunk.first_entry + chunk.entry_count);
                let archived = (start < end).then(|| self.archived_chunk(chunk));
                (start..end).map(move |slot| {
                    let entry = archived.and_then(|archived| {
                        archived
                            .entries
                            .get(indices[slot] - chunk.first_entry)
                            .map(SearchGameEntryRef::from)
                    });
                    (slot, entry)
                })
            })
            .chain(
                (past_end..indices.len())
                    .into_par_iter()
                    .map(|slot| (slot, None)),
            )
    }

    pub fn par_iter(&self) -> impl ParallelIterator<Item = SearchGameEntryRef<'_>> + '_ {
        self.chunks.par_iter().flat_map_iter(|chunk| {
            self.archived_chunk(chunk)
                .entries
                .iter()
                .take(chunk.entry_count)
                .map(SearchGameEntryRef::from)
        })
    }

    #[cfg(test)]
    pub fn is_valid<P: AsRef<Path>>(path: P) -> bool {
        Self::open(path).is_ok()
    }
}

/// The entry offsets listed under `key` in `segment`, decoded with every check `open` applies.
fn segment_postings(segment: &ArchivedSignatureSegment, key: u64) -> io::Result<Vec<u32>> {
    let Ok(index) = segment
        .keys
        .binary_search_by(|probe| u64::from(*probe).cmp(&key))
    else {
        return Ok(Vec::new());
    };
    let start = match index.checked_sub(1) {
        Some(previous) => u32::from(
            *segment
                .ends
                .get(previous)
                .ok_or_else(|| invalid_data("signature key without a posting list"))?,
        ),
        None => 0,
    };
    let end = u32::from(
        *segment
            .ends
            .get(index)
            .ok_or_else(|| invalid_data("signature key without a posting list"))?,
    );
    decode_postings(
        &segment.postings,
        start as usize,
        end as usize,
        u32::from(segment.entry_count),
    )
}

/// Decodes one posting list `postings[start..end]`: strictly ascending offsets below `entries`.
fn decode_postings(
    postings: &[u8],
    start: usize,
    end: usize,
    entries: u32,
) -> io::Result<Vec<u32>> {
    let list = postings
        .get(start..end)
        .ok_or_else(|| invalid_data("signature posting list out of bounds"))?;
    let mut offsets = Vec::new();
    let mut position = 0;
    let mut previous: Option<u32> = None;
    while position < list.len() {
        let delta = read_varint(list, &mut position)
            .ok_or_else(|| invalid_data("invalid signature posting varint"))?;
        let offset = match previous {
            None => delta,
            Some(_) if delta == 0 => {
                return Err(invalid_data(
                    "signature posting list is not strictly ascending",
                ))
            }
            Some(previous) => previous
                .checked_add(delta)
                .ok_or_else(|| invalid_data("signature posting offset overflow"))?,
        };
        if offset >= entries {
            return Err(invalid_data("signature posting offset beyond its segment"));
        }
        offsets.push(offset);
        previous = Some(offset);
    }
    if offsets.is_empty() {
        return Err(invalid_data("empty signature posting list"));
    }
    Ok(offsets)
}

/// Every check a signature segment must pass before any query reads it.
fn validate_segment(segment: &ArchivedSignatureSegment, depth: u16) -> io::Result<()> {
    if u16::from(segment.depth_bound) != depth {
        return Err(invalid_data(
            "signature segments disagree on their depth bound",
        ));
    }
    let entries = u32::from(segment.entry_count);
    if segment.ends.len() != segment.keys.len() {
        return Err(invalid_data(
            "signature keys and list ends differ in length",
        ));
    }
    if segment
        .keys
        .windows(2)
        .any(|pair| u64::from(pair[0]) >= u64::from(pair[1]))
    {
        return Err(invalid_data("signature keys are not strictly ascending"));
    }
    let unindexed = segment
        .unindexed
        .iter()
        .map(|offset| u32::from(*offset))
        .collect::<Vec<_>>();
    if unindexed.windows(2).any(|pair| pair[0] >= pair[1])
        || unindexed.last().is_some_and(|last| *last >= entries)
    {
        return Err(invalid_data(
            "unindexed signature entries are out of order or range",
        ));
    }
    let mut start = 0_usize;
    for end in segment.ends.iter() {
        let end = u32::from(*end) as usize;
        if end < start {
            return Err(invalid_data(
                "signature posting list ends are not ascending",
            ));
        }
        for offset in decode_postings(&segment.postings, start, end, entries)? {
            if unindexed.binary_search(&offset).is_ok() {
                return Err(invalid_data(
                    "an unindexed entry is listed under a signature",
                ));
            }
        }
        start = end;
    }
    if start != segment.postings.len() {
        return Err(invalid_data("trailing bytes after signature posting lists"));
    }
    Ok(())
}

#[cfg(test)]
pub struct SearchIndexIter<'a> {
    index: &'a MmapSearchIndex,
    next: usize,
}

#[cfg(test)]
impl<'a> Iterator for SearchIndexIter<'a> {
    type Item = SearchGameEntryRef<'a>;

    fn next(&mut self) -> Option<Self::Item> {
        let entry = self.index.get_entry_ref(self.next)?;
        self.next += 1;
        Some(entry)
    }

    fn size_hint(&self) -> (usize, Option<usize>) {
        let remaining = self.index.len().saturating_sub(self.next);
        (remaining, Some(remaining))
    }
}

// The iterator's borrowed entries never outlive the mapping.
#[cfg(test)]
impl ExactSizeIterator for SearchIndexIter<'_> {}

#[cfg(test)]
pub fn get_index_path(db_path: &Path) -> PathBuf {
    let filename = db_path
        .file_name()
        .map(preferred_sidecar_leaf)
        .unwrap_or_else(|| "database.ecsi".into());
    db_path.with_file_name(filename)
}

pub(crate) fn preferred_sidecar_leaf(database_leaf: &OsStr) -> OsString {
    let mut leaf = database_leaf.to_os_string();
    leaf.push(".ecsi");
    leaf
}

pub(crate) fn integrity_stamp_leaf(database_leaf: &OsStr) -> OsString {
    let mut leaf = database_leaf.to_os_string();
    leaf.push(".integrity");
    leaf
}

/// Pre-2.0 builds replaced the database extension (`foo.db3` → `foo.ecsi`).
/// Keep discovery separate from new writes, which always use `foo.db3.ecsi`
/// and therefore cannot collide with a database whose base name differs only
/// by extension.
#[cfg(test)]
pub fn legacy_index_path(db_path: &Path) -> PathBuf {
    let filename = db_path
        .file_name()
        .map(legacy_sidecar_leaf)
        .unwrap_or_else(|| "database.ecsi".into());
    db_path.with_file_name(filename)
}

pub(crate) fn legacy_sidecar_leaf(database_leaf: &OsStr) -> OsString {
    Path::new(database_leaf)
        .with_extension("ecsi")
        .into_os_string()
}

pub(crate) struct LegacySidecarProbe {
    pub(crate) file: crate::infra::inode_ownership::OwnedFile,
    pub(crate) identity: (u64, u64),
    pub(crate) source_matches: bool,
}

pub(crate) fn probe_legacy_index_sidecar_at(
    parent: &File,
    leaf: &OsStr,
    expected_source: &IndexSource,
    cancellation: Option<&CancellationToken>,
) -> Result<LegacySidecarProbe, Error> {
    let file = crate::infra::fs::open_regular_at(
        parent,
        leaf,
        crate::infra::fs::RegularFileAccess::ReadOnly,
    )?;
    let identity = crate::infra::path_authority::opened_file_identity(&file)?;
    let archive = match cancellation {
        Some(cancellation) => {
            MmapSearchIndex::open_file_cancellable(file.try_clone()?, cancellation)?
        }
        None => MmapSearchIndex::open_file(file.try_clone()?).map_err(Error::from)?,
    };
    let source_matches = archive.source() == expected_source;
    drop(archive);
    Ok(LegacySidecarProbe {
        file,
        identity,
        source_matches,
    })
}

/// Promotes the pre-2.0 extension-replacing sidecar without ever overwriting
/// an appended sidecar. Only a validated current-version archive whose complete recorded
/// database provenance matches `db_path` is eligible. The new file is
/// atomically published and synced by `atomic_replace_at`; only then is the
/// legacy name removed. If both names are present, the appended name wins and
/// the legacy file is deliberately kept: it may belong to another database
/// with the same stem.
///
/// POSIX does not expose a pathname compare-and-unlink primitive. We retain
/// the opened legacy file and re-check its identity immediately before publish
/// and removal; an external rename in the final check-to-unlink window can
/// still replace that pathname. In that case provenance on every later load
/// forces regeneration, while this bounded filesystem race remains visible
/// rather than being misrepresented as atomic deletion.
#[cfg(all(test, unix))]
pub fn promote_legacy_index_sidecar(db_path: &Path) -> Result<Option<PathBuf>, Error> {
    let database = db_path.canonicalize()?;
    let metadata = database.metadata()?;
    let object = crate::infra::path_authority::opened_file_identity(&File::open(&database)?)?;
    let identity = DatabaseIdentity {
        data_revision: 0,
        object,
        length: metadata.len(),
        modified: metadata.modified()?,
    };
    let (parent, database_leaf) = crate::infra::fs::open_verified_parent(
        &database,
        object,
        false,
        crate::infra::fs::ParentAccess::Readable,
    )?;
    let preferred_leaf = preferred_sidecar_leaf(&database_leaf);
    let legacy_leaf = legacy_sidecar_leaf(&database_leaf);
    Ok(promote_legacy_index_sidecar_at(
        &parent,
        &preferred_leaf,
        &legacy_leaf,
        &identity,
        &CancellationToken::new(),
    )?
    .then(|| database.with_file_name(preferred_leaf)))
}

pub(crate) fn promote_legacy_index_sidecar_at(
    parent: &File,
    preferred_leaf: &OsStr,
    legacy_leaf: &OsStr,
    db_identity: &DatabaseIdentity,
    cancellation: &CancellationToken,
) -> Result<bool, Error> {
    match crate::infra::fs::entry_identity_at(parent, preferred_leaf, false) {
        Ok(_) => return Ok(false),
        Err(error) => {
            match crate::infra::path_authority::classify_probe_error(&error, parent, preferred_leaf)
            {
                crate::infra::path_authority::ProbeErrorClass::NotFound => {}
                crate::infra::path_authority::ProbeErrorClass::Reparse
                | crate::infra::path_authority::ProbeErrorClass::WrongKind
                | crate::infra::path_authority::ProbeErrorClass::Malformed => return Ok(false),
                crate::infra::path_authority::ProbeErrorClass::MappedFile
                | crate::infra::path_authority::ProbeErrorClass::Other => return Err(error),
            }
        }
    }
    let expected = IndexSource::from_database_identity(db_identity)?;
    let probe =
        match probe_legacy_index_sidecar_at(parent, legacy_leaf, &expected, Some(cancellation)) {
            Ok(probe) => probe,
            Err(error) => {
                match crate::infra::path_authority::classify_probe_error(
                    &error,
                    parent,
                    legacy_leaf,
                ) {
                    crate::infra::path_authority::ProbeErrorClass::NotFound
                    | crate::infra::path_authority::ProbeErrorClass::Reparse
                    | crate::infra::path_authority::ProbeErrorClass::WrongKind
                    | crate::infra::path_authority::ProbeErrorClass::Malformed => return Ok(false),
                    crate::infra::path_authority::ProbeErrorClass::MappedFile
                    | crate::infra::path_authority::ProbeErrorClass::Other => return Err(error),
                }
            }
        };
    if !probe.source_matches {
        return Ok(false);
    }
    let mut source = probe.file;
    let legacy_object = probe.identity;
    let outcome = atomic_replace_at(parent, preferred_leaf, |destination| {
        crate::infra::fs::assert_entry_identity(parent, legacy_leaf, legacy_object, false)?;
        let mut buffer = [0_u8; 64 * 1024];
        loop {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            let read = source.read(&mut buffer).map_err(Error::from)?;
            if read == 0 {
                break;
            }
            destination
                .write_all(&buffer[..read])
                .map_err(Error::from)?;
        }
        Ok(())
    })?;
    match outcome {
        AtomicFileOutcome::DurableCommit => {
            crate::infra::fs::remove_entry_at(parent, legacy_leaf, legacy_object, false)?;
            Ok(true)
        }
        AtomicFileOutcome::CommittedDurabilityUncertain(error) => {
            log::warn!("search index parent sync failed: {error}");
            Err(Error::CommittedDurabilityUncertain(
                DurabilityStage::SearchIndexReplacement,
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    use crate::infra::fs::open_verified_parent;
    use crate::infra::fs::set_test_atomic_file_injector;
    use tempfile::tempdir;

    #[test]
    fn source_reader_reads_exactly_header_and_source_without_a_mapping_or_chunks() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("source-only.ecsi");
        let source = IndexSource {
            object: (17, 29),
            revision: 3,
            ..IndexSource::default()
        };
        SearchIndexChunk {
            entries: vec![test_entry(1, vec![12, 12])],
        }
        .write_to_with_source(&path, source.clone())
        .unwrap()
        .expect_durable();
        assert_eq!(
            read_index_source(&mut File::open(&path).unwrap()).unwrap(),
            source
        );
        let mut bytes = std::fs::read(&path).unwrap();
        let source_end = HEADER_SIZE + read_u64(&bytes, 8, "source").unwrap() as usize;
        // Corrupt the first chunk while leaving its header and source intact.
        bytes[source_end..source_end + 8].copy_from_slice(&0_u64.to_le_bytes());
        std::fs::write(&path, &bytes).unwrap();
        assert_eq!(
            read_index_source(&mut File::open(&path).unwrap()).unwrap(),
            source
        );
        assert_eq!(
            MmapSearchIndex::open_file(File::open(&path).unwrap())
                .unwrap_err()
                .kind(),
            io::ErrorKind::InvalidData
        );

        // A cursor has no file handle to map. Its position measures actual bytes consumed.
        let mut reader = io::Cursor::new(bytes.clone());
        assert_eq!(read_index_source(&mut reader).unwrap(), source);
        assert_eq!(reader.position(), source_end as u64);
        bytes.truncate(source_end);
        let mut reader = io::Cursor::new(bytes);
        assert_eq!(read_index_source(&mut reader).unwrap(), source);
        assert_eq!(reader.position(), source_end as u64);
    }

    #[test]
    fn source_reader_rejects_the_same_header_and_source_defects_as_the_mapping() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("source-defects.ecsi");
        SearchIndexChunk::default()
            .write_to_with_source(&path, IndexSource::default())
            .unwrap()
            .expect_durable();
        let valid = std::fs::read(&path).unwrap();
        let mutations: [fn(&mut Vec<u8>); 7] = [
            |bytes| bytes.truncate(HEADER_SIZE - 1),
            |bytes| bytes[0..4].copy_from_slice(b"NOPE"),
            |bytes| bytes[4..8].copy_from_slice(&(VERSION + 1).to_le_bytes()),
            |bytes| {
                bytes.pop();
            },
            |bytes| bytes[8..16].copy_from_slice(&((MAX_SOURCE_BYTES + 1) as u64).to_le_bytes()),
            |bytes| bytes[8..16].copy_from_slice(&17_u64.to_le_bytes()),
            // Valid, aligned and in-bounds length, but too short for IndexSource.
            |bytes| bytes[8..16].copy_from_slice(&16_u64.to_le_bytes()),
        ];
        for mutate in mutations {
            let mut bytes = valid.clone();
            mutate(&mut bytes);
            std::fs::write(&path, &bytes).unwrap();
            let read_error = read_index_source(&mut io::Cursor::new(bytes)).unwrap_err();
            let mapped_error = MmapSearchIndex::open_file(File::open(&path).unwrap()).unwrap_err();
            assert_eq!(read_error.kind(), io::ErrorKind::InvalidData);
            assert_eq!(read_error.kind(), mapped_error.kind());
            let without_addresses = |message: &str| {
                let mut parts = message.split("0x");
                let mut result = parts.next().unwrap_or_default().to_string();
                for part in parts {
                    let digits = part.bytes().take_while(u8::is_ascii_hexdigit).count();
                    if digits == 0 {
                        result.push_str("0x");
                    }
                    result.push_str(&part[digits..]);
                }
                result
            };
            assert_eq!(
                without_addresses(&read_error.to_string()),
                without_addresses(&mapped_error.to_string())
            );
        }
    }

    #[test]
    fn source_reader_preserves_non_truncation_io_errors() {
        struct FailingReader {
            prefix: io::Cursor<Vec<u8>>,
            kind: io::ErrorKind,
        }
        impl Read for FailingReader {
            fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
                if self.prefix.position() == self.prefix.get_ref().len() as u64 {
                    Err(io::Error::new(self.kind, "read failed"))
                } else {
                    self.prefix.read(bytes)
                }
            }
        }
        let dir = tempdir().unwrap();
        let path = dir.path().join("read-errors.ecsi");
        SearchIndexChunk::default()
            .write_to_with_source(&path, IndexSource::default())
            .unwrap()
            .expect_durable();
        let bytes = std::fs::read(&path).unwrap();
        for prefix_len in [0, HEADER_SIZE, HEADER_SIZE + 1] {
            for kind in [io::ErrorKind::PermissionDenied, io::ErrorKind::Other] {
                let mut reader = FailingReader {
                    prefix: io::Cursor::new(bytes[..prefix_len].to_vec()),
                    kind,
                };
                assert_eq!(read_index_source(&mut reader).unwrap_err().kind(), kind);
            }
        }
    }

    #[test]
    fn test_roundtrip() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("test.ecsi");

        // Create test entries
        let entries = vec![
            SearchGameEntry {
                id: 1,
                white_id: 100,
                black_id: 200,
                date: Some("2024.01.15".to_string()),
                result: GameResult::WhiteWin,
                pawn_home: 0xFFFF,
                white_material: 39,
                black_material: 39,
                white_elo: 2700,
                black_elo: 2650,
                fen: None,
                moves: vec![12, 12, 9, 9], // e4 e5 Nf3 Nc6
                time_classes: crate::db::time_class::NO_CLUE_TIME_CLASSES,
            },
            SearchGameEntry {
                id: 2,
                white_id: 150,
                black_id: 250,
                date: None,
                result: GameResult::Draw,
                pawn_home: 0xF0F0,
                white_material: 30,
                black_material: 28,
                white_elo: 0,
                black_elo: 2400,
                fen: Some(
                    "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2".to_string(),
                ),
                moves: vec![15, 10],
                time_classes: crate::db::time_class::NO_CLUE_TIME_CLASSES,
            },
        ];

        // Write
        let index = SearchIndexChunk {
            entries: entries.clone(),
        };
        index.write_to(&path).unwrap();

        // Verify valid
        assert!(MmapSearchIndex::is_valid(&path));

        // Read back using mmap
        let index = MmapSearchIndex::open(&path).unwrap();
        assert_eq!(index.len(), entries.len());

        let archived = index.archived_chunk(&index.chunks[0]);
        for (i, original) in entries.iter().enumerate() {
            let loaded = index.get_entry_ref(i).unwrap();
            assert_eq!(loaded.id, original.id);
            assert_eq!(loaded.white_id, original.white_id);
            assert_eq!(loaded.black_id, original.black_id);
            assert_eq!(loaded.result, original.result);
            assert_eq!(loaded.pawn_home, original.pawn_home);
            assert_eq!(archived.entries[i].white_material, original.white_material);
            assert_eq!(archived.entries[i].black_material, original.black_material);
            assert_eq!(loaded.fen, original.fen.as_deref());
            assert_eq!(loaded.moves, original.moves);
        }

        // Test iterator
        let loaded_vec: Vec<_> = index.iter().collect();
        assert_eq!(loaded_vec.len(), entries.len());
    }

    #[test]
    fn test_game_result_encoding() {
        assert_eq!(GameResult::from_str(Some("1-0")), GameResult::WhiteWin);
        assert_eq!(GameResult::from_str(Some("0-1")), GameResult::BlackWin);
        assert_eq!(GameResult::from_str(Some("1/2-1/2")), GameResult::Draw);
        assert_eq!(GameResult::from_str(Some("*")), GameResult::Other);
        assert_eq!(GameResult::from_str(None), GameResult::None);

        assert_eq!(GameResult::WhiteWin.to_str(), Some("1-0"));
        assert_eq!(GameResult::BlackWin.to_str(), Some("0-1"));
        assert_eq!(GameResult::Draw.to_str(), Some("1/2-1/2"));
        assert_eq!(GameResult::None.to_str(), None);
    }

    #[test]
    fn test_large_index() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("large.ecsi");

        let results = [
            GameResult::None,
            GameResult::WhiteWin,
            GameResult::BlackWin,
            GameResult::Draw,
            GameResult::Other,
        ];

        // Create many entries
        let mut index = SearchIndexChunk::with_capacity(1000);
        for i in 0..1000 {
            index.push(SearchGameEntry {
                id: i,
                white_id: i * 2,
                black_id: i * 2 + 1,
                date: if i % 2 == 0 {
                    Some("2024.01.15".to_string())
                } else {
                    None
                },
                result: results[(i % 5) as usize],
                pawn_home: 0xFFFF,
                white_material: 39,
                black_material: 39,
                white_elo: 2000 + (i % 800) as i16,
                black_elo: 1900 + (i % 700) as i16,
                fen: if i % 3 == 0 {
                    Some("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".to_string())
                } else {
                    None
                },
                moves: vec![12, 12, 9, 9],
                time_classes: crate::db::time_class::NO_CLUE_TIME_CLASSES,
            });
        }
        index.write_to(&path).unwrap();

        // Load with mmap
        let index = MmapSearchIndex::open(&path).unwrap();
        assert_eq!(index.len(), 1000);

        // Verify random access
        let entry = index.get_entry_ref(500).unwrap();
        assert_eq!(entry.id, 500);
        assert_eq!(entry.white_id, 1000);
        assert_eq!(entry.black_id, 1001);
    }

    #[test]
    fn test_parallel_iteration() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("parallel.ecsi");

        let mut index = SearchIndexChunk::with_capacity(100);
        for i in 0..100 {
            index.push(SearchGameEntry {
                id: i,
                white_id: i,
                black_id: i,
                date: None,
                result: GameResult::None,
                pawn_home: 0,
                white_material: 0,
                black_material: 0,
                white_elo: 0,
                black_elo: 0,
                fen: None,
                moves: vec![],
                time_classes: crate::db::time_class::NO_CLUE_TIME_CLASSES,
            });
        }
        index.write_to(&path).unwrap();

        let mmap_index = MmapSearchIndex::open(&path).unwrap();

        // Test parallel iteration
        let sum: i32 = mmap_index.par_iter().map(|e| e.id).sum();
        assert_eq!(sum, (0..100i32).sum::<i32>());
    }

    fn test_entry(id: i32, moves: Vec<u8>) -> SearchGameEntry {
        SearchGameEntry {
            id,
            white_id: id.saturating_mul(2),
            black_id: id.saturating_mul(2).saturating_add(1),
            date: Some(format!("2026.09.{:02}", id.rem_euclid(30) + 1)),
            result: GameResult::Draw,
            pawn_home: 0x0f0f,
            white_material: 31,
            black_material: 30,
            white_elo: 2_100,
            black_elo: 2_000,
            fen: None,
            moves,
            time_classes: crate::db::time_class::NO_CLUE_TIME_CLASSES,
        }
    }

    #[test]
    fn chunked_roundtrip_preserves_sequential_and_parallel_order() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("chunks.ecsi");
        let entries = (0..CHUNK_ENTRY_LIMIT + 17)
            .map(|id| test_entry(i32::try_from(id).unwrap(), vec![12, 12, 9, 9]))
            .collect::<Vec<_>>();
        SearchIndexChunk {
            entries: entries.clone(),
        }
        .write_to(&path)
        .unwrap();

        let mapped = MmapSearchIndex::open(&path).unwrap();
        assert_eq!(mapped.chunks.len(), 2);
        assert!(mapped
            .chunks
            .iter()
            .all(|chunk| chunk.entry_count <= CHUNK_ENTRY_LIMIT));
        let sequential = mapped.iter().map(|entry| entry.id).collect::<Vec<_>>();
        let parallel = mapped.par_iter().map(|entry| entry.id).collect::<Vec<_>>();
        let expected = entries.iter().map(|entry| entry.id).collect::<Vec<_>>();
        assert_eq!(sequential, expected);
        assert_eq!(parallel, expected);
        let borrowed = mapped.get_entry_ref(CHUNK_ENTRY_LIMIT).unwrap().moves;
        let mapping =
            mapped.mmap.as_ptr() as usize..mapped.mmap.as_ptr() as usize + mapped.mmap.len();
        assert!(mapping.contains(&(borrowed.as_ptr() as usize)));
    }

    #[test]
    fn parallel_open_validates_every_entry_and_rejects_corruption_in_every_chunk() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let dir = tempdir().unwrap();
        let path = dir.path().join("validation.ecsi");
        let total = CHUNK_ENTRY_LIMIT * 2 + 17;
        SearchIndexChunk {
            entries: (0..total)
                .map(|id| test_entry(id as i32, vec![12, 12]))
                .collect(),
        }
        .write_to(&path)
        .unwrap();
        let counts = Arc::new((0..total).map(|_| AtomicUsize::new(0)).collect::<Vec<_>>());
        let observed = Arc::clone(&counts);
        let observer = MoveValidationObserver::install(move |id| {
            observed[id as usize].fetch_add(1, Ordering::SeqCst);
        });
        let mapped = MmapSearchIndex::open(&path).unwrap();
        assert_eq!(mapped.chunks.len(), 3);
        assert!(counts.iter().all(|count| count.load(Ordering::SeqCst) == 1));
        drop(observer);
        let original = std::fs::read(&path).unwrap();
        for (chunk_index, chunk) in mapped.chunks.iter().enumerate() {
            assert!(chunk.entry_count >= 3);
            for entry_offset in [0, chunk.entry_count / 2, chunk.entry_count - 1] {
                let entry = mapped
                    .get_entry_ref(chunk.first_entry + entry_offset)
                    .unwrap();
                let offset = entry.moves.as_ptr() as usize - mapped.mmap.as_ptr() as usize;
                let mut corrupt = original.clone();
                corrupt[offset..offset + 2].copy_from_slice(&[crate::db::encoding::NAG_MARKER, 1]);
                let broken = dir.path().join("broken.ecsi");
                std::fs::write(&broken, corrupt).unwrap();
                let error = MmapSearchIndex::open(&broken).unwrap_err();
                assert_eq!(
                    error.kind(),
                    io::ErrorKind::InvalidData,
                    "chunk {chunk_index}, entry offset {entry_offset}"
                );
                assert!(error.to_string().starts_with("invalid move stream:"));
                assert!(
                    matches!(
                        MmapSearchIndex::open_file_cancellable(File::open(&broken).unwrap(), &CancellationToken::new()),
                        Err(Error::Io(error)) if error.kind() == io::ErrorKind::InvalidData
                    ),
                    "chunk {chunk_index}, entry offset {entry_offset}"
                );
            }
        }
    }

    #[test]
    fn parallel_open_cancellation_interrupts_validation_without_publishing_a_mapping() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        const CANCEL_AFTER: usize = 8;
        let total = CHUNK_ENTRY_LIMIT * 2 + 17;
        let dir = tempdir().unwrap();
        let path = dir.path().join("cancel.ecsi");
        SearchIndexChunk {
            entries: (0..total)
                .map(|id| test_entry(id as i32, vec![12, 12]))
                .collect(),
        }
        .write_to(&path)
        .unwrap();
        // Fix concurrency so the work bound is independent of the host's core count.
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(2)
            .build()
            .unwrap();
        for map_cancellation in [false, true] {
            let cancellation = CancellationToken::new();
            let token = cancellation.clone();
            let observed = Arc::new(AtomicUsize::new(0));
            let count = Arc::clone(&observed);
            let result = pool.install(|| {
                // Install on the opening thread, where open_file_inner captures
                // the observer before passing it to the parallel validators.
                let _observer = MoveValidationObserver::install(move |_| {
                    if count.fetch_add(1, Ordering::SeqCst) + 1 == CANCEL_AFTER {
                        token.cancel();
                    }
                });
                if map_cancellation {
                    MmapSearchIndex::open_file_cancellable(
                        File::open(&path).unwrap(),
                        &cancellation,
                    )
                } else {
                    MmapSearchIndex::open_file_inner(
                        File::open(&path).unwrap().into(),
                        Some(&cancellation),
                    )
                    .map_err(Error::from)
                }
            });
            if map_cancellation {
                assert!(matches!(result, Err(Error::Cancellation)));
            } else {
                assert!(
                    matches!(result, Err(Error::Io(error)) if error.kind() == io::ErrorKind::Interrupted)
                );
            }
            let observed = observed.load(Ordering::SeqCst);
            println!("Cancellation map_cancellation={map_cancellation}: observed {observed}/{total} entries, requested after {CANCEL_AFTER}");
            assert!(observed >= CANCEL_AFTER);
            // The observer runs before validation, so this bounds all attempted
            // entries, including the cancelling entry and concurrent work.
            assert!(
                observed < total / 8,
                "validation kept processing after cancellation: {observed}/{total} entries"
            );
        }
    }

    struct ObservedArchiveWriter {
        inner: std::io::Cursor<Vec<u8>>,
        produced: Arc<std::sync::atomic::AtomicUsize>,
        first_chunk_write_at: Arc<std::sync::atomic::AtomicUsize>,
    }

    impl Write for ObservedArchiveWriter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            let produced = self.produced.load(std::sync::atomic::Ordering::Relaxed);
            if produced > 0 {
                let _ = self.first_chunk_write_at.compare_exchange(
                    usize::MAX,
                    produced,
                    std::sync::atomic::Ordering::Relaxed,
                    std::sync::atomic::Ordering::Relaxed,
                );
            }
            self.inner.write(bytes)
        }

        fn flush(&mut self) -> io::Result<()> {
            self.inner.flush()
        }
    }

    impl Seek for ObservedArchiveWriter {
        fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
            self.inner.seek(position)
        }
    }

    #[test]
    fn production_writer_publishes_a_chunk_before_exhausting_its_input() {
        let total = CHUNK_ENTRY_LIMIT * 2 + 1;
        let produced = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let first_chunk_write_at = Arc::new(std::sync::atomic::AtomicUsize::new(usize::MAX));
        let counter = Arc::clone(&produced);
        let rows = (0..total).map(move |id| {
            counter.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            Ok(test_entry(i32::try_from(id).unwrap(), vec![]))
        });
        let mut writer = ObservedArchiveWriter {
            inner: std::io::Cursor::new(Vec::new()),
            produced: Arc::clone(&produced),
            first_chunk_write_at: Arc::clone(&first_chunk_write_at),
        };
        write_chunked_archive(&mut writer, IndexSource::default(), rows).unwrap();

        assert_eq!(produced.load(std::sync::atomic::Ordering::Relaxed), total);
        assert!(
            first_chunk_write_at.load(std::sync::atomic::Ordering::Relaxed)
                <= CHUNK_ENTRY_LIMIT + 1
        );
    }

    #[test]
    fn oversized_entry_gets_its_own_chunk() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("oversized.ecsi");
        SearchIndexChunk {
            entries: vec![
                test_entry(1, vec![7; CHUNK_PAYLOAD_TARGET_BYTES + 1]),
                test_entry(2, vec![8]),
            ],
        }
        .write_to(&path)
        .unwrap();
        let mapped = MmapSearchIndex::open(&path).unwrap();
        assert_eq!(mapped.chunks.len(), 2);
        assert_eq!(mapped.chunks[0].entry_count, 1);
        assert_eq!(
            mapped.get_entry_ref(0).unwrap().moves.len(),
            CHUNK_PAYLOAD_TARGET_BYTES + 1
        );
        assert_eq!(mapped.get_entry_ref(1).unwrap().moves, &[8]);
    }

    #[test]
    fn empty_archive_has_source_without_chunks() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("empty.ecsi");
        SearchIndexChunk::default().write_to(&path).unwrap();
        let mapped = MmapSearchIndex::open(&path).unwrap();
        assert_eq!(mapped.len(), 0);
        assert!(mapped.chunks.is_empty());
        assert_eq!(mapped.iter().len(), 0);
    }

    #[test]
    fn framing_rejects_corrupt_counts_lengths_alignment_and_trailing_bytes() {
        fn mutate_valid(mutator: impl FnOnce(&mut Vec<u8>)) -> io::Error {
            let dir = tempdir().unwrap();
            let path = dir.path().join("mutated.ecsi");
            SearchIndexChunk {
                entries: vec![test_entry(1, vec![12, 12])],
            }
            .write_to(&path)
            .unwrap();
            let mut bytes = std::fs::read(&path).unwrap();
            mutator(&mut bytes);
            std::fs::write(&path, bytes).unwrap();
            MmapSearchIndex::open(&path).unwrap_err()
        }

        assert_eq!(
            mutate_valid(|bytes| bytes[4..8].copy_from_slice(&6_u32.to_le_bytes())).kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            mutate_valid(|bytes| bytes[8..16].copy_from_slice(&u64::MAX.to_le_bytes())).kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            mutate_valid(|bytes| {
                bytes[8..16].copy_from_slice(&((MAX_SOURCE_BYTES + 1) as u64).to_le_bytes())
            })
            .kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            mutate_valid(|bytes| {
                let source_len = read_u64(bytes, 8, "source").unwrap() as usize;
                bytes[8..16].copy_from_slice(&((source_len + 1) as u64).to_le_bytes());
            })
            .kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            mutate_valid(|bytes| bytes[16..24].copy_from_slice(&2_u64.to_le_bytes())).kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            mutate_valid(|bytes| {
                let source_len = read_u64(bytes, 8, "source").unwrap() as usize;
                let chunk = align_up(HEADER_SIZE + source_len).unwrap();
                bytes[chunk + 8..chunk + 16].copy_from_slice(&2_u64.to_le_bytes());
            })
            .kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            mutate_valid(|bytes| {
                let source_len = read_u64(bytes, 8, "source").unwrap() as usize;
                let chunk = align_up(HEADER_SIZE + source_len).unwrap();
                bytes[chunk..chunk + 8].copy_from_slice(&u64::MAX.to_le_bytes());
            })
            .kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            mutate_valid(|bytes| {
                bytes.pop();
            })
            .kind(),
            io::ErrorKind::InvalidData
        );
        assert_eq!(
            mutate_valid(|bytes| bytes.push(1)).kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn rejects_misaligned_source_length_from_an_emitted_archive() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("source-alignment.ecsi");
        SearchIndexChunk::default().write_to(&path).unwrap();
        let mut bytes = std::fs::read(&path).unwrap();
        let source_len = read_u64(&bytes, 8, "source").unwrap();
        assert_eq!(source_len % ARCHIVE_ALIGNMENT as u64, 0);
        bytes[8..16].copy_from_slice(&(source_len - 1).to_le_bytes());
        std::fs::write(&path, bytes).unwrap();

        assert_eq!(
            MmapSearchIndex::open(&path)
                .expect_err("misaligned source length must fail")
                .kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn rejects_nonzero_chunk_padding_from_an_emitted_archive() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("chunk-padding.ecsi");
        let mut padding_offset = None;
        for move_bytes in 0..ARCHIVE_ALIGNMENT {
            SearchIndexChunk {
                entries: vec![test_entry(1, vec![0; move_bytes])],
            }
            .write_to(&path)
            .unwrap();
            let bytes = std::fs::read(&path).unwrap();
            let source_len = read_u64(&bytes, 8, "source").unwrap() as usize;
            let chunk_header = align_up(HEADER_SIZE + source_len).unwrap();
            let payload_len = read_u64(&bytes, chunk_header, "payload").unwrap() as usize;
            let payload_end = chunk_header + CHUNK_HEADER_SIZE + payload_len;
            if payload_end < align_up(payload_end).unwrap() {
                padding_offset = Some(payload_end);
                break;
            }
        }
        let padding_offset = padding_offset.expect("fixture must force chunk padding");
        let mut bytes = std::fs::read(&path).unwrap();
        bytes[padding_offset] = 1;
        std::fs::write(&path, bytes).unwrap();

        assert_eq!(
            MmapSearchIndex::open(&path)
                .expect_err("nonzero chunk padding must fail")
                .kind(),
            io::ErrorKind::InvalidData
        );
    }

    #[test]
    fn iterator_failure_preserves_the_previous_index() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("atomic.ecsi");
        SearchIndexChunk {
            entries: vec![test_entry(7, vec![])],
        }
        .write_to(&path)
        .unwrap();
        #[cfg(unix)]
        let parent = File::open(dir.path()).unwrap();
        #[cfg(windows)]
        let parent = crate::infra::fs::windows_test_parent(dir.path());
        let rows = vec![
            Ok(test_entry(8, vec![])),
            Err(Error::InvalidInput("injected row failure".into())),
        ];
        let result = write_entries_to_at(
            &parent,
            OsStr::new("atomic.ecsi"),
            IndexSource::default(),
            rows,
            &CancellationToken::new(),
        );
        assert!(matches!(result, Err(Error::InvalidInput(_))));
        let mapped = MmapSearchIndex::open(&path).unwrap();
        assert_eq!(mapped.get_entry_ref(0).unwrap().id, 7);
    }

    #[cfg(unix)]
    #[test]
    fn operational_open_failure_is_not_reclassified_as_invalid_archive() {
        let dir = tempdir().unwrap();
        let error = MmapSearchIndex::open(dir.path()).unwrap_err();
        assert_ne!(error.kind(), io::ErrorKind::InvalidData);
    }

    #[test]
    fn rejects_truncated_or_corrupt_archives() {
        let dir = tempdir().unwrap();
        let truncated = dir.path().join("truncated.ecsi");
        std::fs::write(
            &truncated,
            [MAGIC.as_slice(), &VERSION.to_le_bytes()].concat(),
        )
        .unwrap();
        let error = MmapSearchIndex::open(&truncated).expect_err("truncated archive must fail");
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);

        let corrupt = dir.path().join("corrupt.ecsi");
        std::fs::write(
            &corrupt,
            [MAGIC.as_slice(), &VERSION.to_le_bytes(), &[0xff; 32]].concat(),
        )
        .unwrap();
        let error = MmapSearchIndex::open(&corrupt).expect_err("corrupt archive must fail");
        assert_eq!(error.kind(), io::ErrorKind::InvalidData);
        assert!(!MmapSearchIndex::is_valid(&corrupt));
    }

    #[test]
    fn rejects_out_of_range_database_values() {
        let error = SearchGameEntry::from_game_data(SearchGameData {
            id: 1,
            white_id: 2,
            black_id: 3,
            date: None,
            result: None,
            moves: vec![],
            fen: None,
            pawn_home: -1,
            white_material: 39,
            black_material: 39,
            white_elo: Some(2_000),
            black_elo: Some(2_000),
            time_control: None,
            event_name: None,
        })
        .unwrap_err();
        assert!(matches!(error, Error::InvalidInput(_)));
    }

    #[test]
    fn saturates_out_of_range_elo() {
        let entry = |white_elo, black_elo| {
            SearchGameEntry::from_game_data(SearchGameData {
                id: 1,
                white_id: 2,
                black_id: 3,
                date: None,
                result: None,
                moves: vec![],
                fen: None,
                pawn_home: 0,
                white_material: 39,
                black_material: 39,
                white_elo,
                black_elo,
                time_control: None,
                event_name: None,
            })
            .unwrap()
        };
        let clamped = entry(Some(40_000), Some(-40_000));
        assert_eq!((clamped.white_elo, clamped.black_elo), (i16::MAX, i16::MIN));
        let unrated = entry(None, None);
        assert_eq!((unrated.white_elo, unrated.black_elo), (0, 0));
        let rated = entry(Some(2_500), Some(2_400));
        assert_eq!((rated.white_elo, rated.black_elo), (2_500, 2_400));
    }

    #[test]
    fn atomic_write_never_leaves_a_partial_replacement() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("atomic.ecsi");
        let first = SearchIndexChunk::default();
        first.write_to(&path).unwrap();
        let second = SearchIndexChunk::with_capacity(1);
        second.write_to(&path).unwrap();
        assert!(MmapSearchIndex::is_valid(&path));
    }

    #[test]
    fn sidecar_appends_instead_of_replacing_database_extension() {
        let database = Path::new("/tmp/opening.db3");
        assert_eq!(
            get_index_path(database),
            PathBuf::from("/tmp/opening.db3.ecsi")
        );
        assert_eq!(
            legacy_index_path(database),
            PathBuf::from("/tmp/opening.ecsi")
        );
        assert_ne!(
            get_index_path(Path::new("/tmp/opening.db")),
            get_index_path(database)
        );
    }

    #[cfg(unix)]
    #[test]
    fn legacy_sidecar_is_atomically_promoted_without_overwriting_a_collision() {
        use std::os::unix::fs::symlink;

        let dir = tempdir().unwrap();
        let database = dir.path().join("games.db3");
        std::fs::write(&database, b"database").unwrap();
        let legacy = legacy_index_path(&database);
        let source = IndexSource::from_database(&database, 0).unwrap();
        SearchIndexChunk::default()
            .write_to_with_source(&legacy, source)
            .unwrap()
            .expect_durable();
        let preferred = get_index_path(&database);
        assert_eq!(
            promote_legacy_index_sidecar(&database).unwrap(),
            Some(preferred.clone())
        );
        assert!(MmapSearchIndex::open(&preferred).is_ok());
        assert!(!legacy.exists());

        let collision_database = dir.path().join("other.db3");
        std::fs::write(&collision_database, b"database").unwrap();
        let collision_legacy = legacy_index_path(&collision_database);
        let collision_preferred = get_index_path(&collision_database);
        SearchIndexChunk::default()
            .write_to_with_source(
                &collision_legacy,
                IndexSource::from_database(&collision_database, 0).unwrap(),
            )
            .unwrap()
            .expect_durable();
        std::fs::write(&collision_preferred, b"preferred").unwrap();
        assert_eq!(
            promote_legacy_index_sidecar(&collision_database).unwrap(),
            None
        );
        assert_eq!(std::fs::read(&collision_preferred).unwrap(), b"preferred");
        assert!(collision_legacy.exists());

        for preferred_kind in ["directory", "symlink"] {
            let database = dir.path().join(format!("{preferred_kind}.db3"));
            std::fs::write(&database, b"database").unwrap();
            let legacy = legacy_index_path(&database);
            SearchIndexChunk::default()
                .write_to_with_source(&legacy, IndexSource::from_database(&database, 0).unwrap())
                .unwrap()
                .expect_durable();
            let preferred = get_index_path(&database);
            if preferred_kind == "directory" {
                std::fs::create_dir(&preferred).unwrap();
            } else {
                let outside = dir.path().join("preferred-target");
                std::fs::write(&outside, b"preferred").unwrap();
                symlink(&outside, &preferred).unwrap();
            }

            assert_eq!(promote_legacy_index_sidecar(&database).unwrap(), None);
            assert!(preferred.exists());
            assert!(legacy.exists());
        }
    }

    #[cfg(unix)]
    #[test]
    fn search_index_promotion_parent_sync_keeps_legacy_sidecar() {
        let dir = tempdir().unwrap();
        let database = dir.path().join("uncertain.db3");
        std::fs::write(&database, b"database").unwrap();
        let metadata = database.metadata().unwrap();
        let object =
            crate::infra::path_authority::opened_file_identity(&File::open(&database).unwrap())
                .unwrap();
        let identity = DatabaseIdentity {
            data_revision: 0,
            object,
            length: metadata.len(),
            modified: metadata.modified().unwrap(),
        };
        let legacy = legacy_index_path(&database);
        SearchIndexChunk::default()
            .write_to_with_source(
                &legacy,
                IndexSource::from_database_identity(&identity).unwrap(),
            )
            .unwrap()
            .expect_durable();
        let (parent, database_leaf) = open_verified_parent(
            &database,
            object,
            false,
            crate::infra::fs::ParentAccess::Readable,
        )
        .unwrap();
        let preferred_leaf = preferred_sidecar_leaf(&database_leaf);
        let legacy_leaf = legacy_sidecar_leaf(&database_leaf);

        set_test_atomic_file_injector(Some(Arc::new(crate::infra::fs::ParentSyncFault(
            "injected parent sync failure",
        ))));
        let result = promote_legacy_index_sidecar_at(
            &parent,
            &preferred_leaf,
            &legacy_leaf,
            &identity,
            &CancellationToken::new(),
        );
        set_test_atomic_file_injector(None);

        assert!(matches!(
            result,
            Err(Error::CommittedDurabilityUncertain(
                DurabilityStage::SearchIndexReplacement
            ))
        ));
        assert!(database.with_file_name(preferred_leaf).exists());
        assert!(legacy.exists());
    }

    #[test]
    fn search_index_write_to_reports_uncertain_parent_sync() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("uncertain.ecsi");
        set_test_atomic_file_injector(Some(Arc::new(crate::infra::fs::ParentSyncFault(
            "injected parent sync failure",
        ))));
        let result = SearchIndexChunk::default().write_to(&path);
        set_test_atomic_file_injector(None);

        assert!(matches!(
            result,
            Err(Error::CommittedDurabilityUncertain(
                DurabilityStage::SearchIndexReplacement
            ))
        ));
        assert!(path.exists());
    }

    #[cfg(unix)]
    #[test]
    fn search_index_write_to_at_refuses_substituted_symlink() {
        use std::os::unix::fs::symlink;

        let dir = tempdir().unwrap();
        let outside = dir.path().join("outside");
        std::fs::write(&outside, b"outside").unwrap();
        let parent = File::open(dir.path()).unwrap();
        let leaf = OsStr::new("database.db3.ecsi");
        symlink(&outside, dir.path().join(leaf)).unwrap();

        let result = write_entries_to_at(
            &parent,
            leaf,
            IndexSource::default(),
            std::iter::empty(),
            &CancellationToken::new(),
        );
        assert!(matches!(result, Err(Error::InvalidInput(_))));
        assert_eq!(std::fs::read(&outside).unwrap(), b"outside");
    }

    #[cfg(unix)]
    #[test]
    fn same_stem_legacy_sidecar_is_not_promoted_for_another_database_object() {
        let dir = tempdir().unwrap();
        let db3 = dir.path().join("foo.db3");
        let sqlite = dir.path().join("foo.sqlite");
        std::fs::write(&db3, b"db3").unwrap();
        std::fs::write(&sqlite, b"sqlite").unwrap();
        let shared_legacy = legacy_index_path(&db3);
        assert_eq!(shared_legacy, legacy_index_path(&sqlite));
        SearchIndexChunk::default()
            .write_to_with_source(&shared_legacy, IndexSource::from_database(&db3, 0).unwrap())
            .unwrap()
            .expect_durable();

        assert_eq!(promote_legacy_index_sidecar(&sqlite).unwrap(), None);
        assert!(shared_legacy.exists());
        assert!(!get_index_path(&sqlite).exists());
    }

    #[cfg(unix)]
    #[test]
    fn promote_skips_a_legacy_directory_and_unreadable_bytes() {
        let dir = tempdir().unwrap();
        let database = dir.path().join("games.db3");
        std::fs::write(&database, b"database").unwrap();
        let legacy = legacy_index_path(&database);
        std::fs::create_dir(&legacy).unwrap();
        assert_eq!(promote_legacy_index_sidecar(&database).unwrap(), None);
        std::fs::remove_dir(&legacy).unwrap();
        std::fs::write(&legacy, b"not an archive").unwrap();
        assert_eq!(promote_legacy_index_sidecar(&database).unwrap(), None);
        assert!(legacy.exists());
        assert!(!get_index_path(&database).exists());
    }

    #[cfg(unix)]
    #[test]
    fn unprovenanced_legacy_sidecar_is_left_for_regeneration() {
        let dir = tempdir().unwrap();
        let database = dir.path().join("old.db3");
        std::fs::write(&database, b"database").unwrap();
        let legacy = legacy_index_path(&database);
        std::fs::write(&legacy, b"pre-v5 archive").unwrap();
        assert_eq!(promote_legacy_index_sidecar(&database).unwrap(), None);
        assert!(legacy.exists());
        assert!(!get_index_path(&database).exists());
    }

    #[test]
    fn archive_source_roundtrips_with_the_index() {
        let dir = tempdir().unwrap();
        let database = dir.path().join("source.db3");
        std::fs::write(&database, b"database").unwrap();
        let source = IndexSource::from_database(&database, 9).unwrap();
        let path = get_index_path(&database);
        SearchIndexChunk::default()
            .write_to_with_source(&path, source.clone())
            .unwrap()
            .expect_durable();
        assert_eq!(MmapSearchIndex::open(&path).unwrap().source(), &source);
    }

    #[test]
    fn replacement_database_has_a_distinct_object_identity() {
        let dir = tempdir().unwrap();
        let database = dir.path().join("replacement.db3");
        let replacement = dir.path().join("replacement.tmp");
        std::fs::write(&database, b"same-size").unwrap();
        let before = IndexSource::from_database(&database, 0).unwrap();
        std::fs::write(&replacement, b"same-size").unwrap();
        std::fs::rename(&replacement, &database).unwrap();
        let after = IndexSource::from_database(&database, 0).unwrap();
        assert_eq!(before.database_length, after.database_length);
        assert_ne!(before.object, after.object);
        assert_ne!(before, after);
    }

    #[cfg(unix)]
    #[test]
    fn sources_with_the_same_identity_are_equal_without_a_pathname() {
        let first = IndexSource {
            object: (1, 2),
            revision: 7,
            database_length: 42,
            database_modified_nanos: 99,
        };
        let second = first.clone();
        assert_eq!(first, second);
    }

    /// Versions 7 and 8 lack the signature segments, version 9 the per-entry time classes, and
    /// version 10 read time controls in minutes as seconds (f-20261218-13): all four are
    /// regenerated, never read.
    #[test]
    fn version_7_to_10_headers_are_rejected() {
        for version in [7_u32, 8, 9, 10] {
            let dir = tempdir().unwrap();
            let path = dir.path().join("old.ecsi");
            SearchIndexChunk::default().write_to(&path).unwrap();
            let mut bytes = std::fs::read(&path).unwrap();
            assert_eq!(&bytes[4..8], &VERSION.to_le_bytes());
            bytes[4..8].copy_from_slice(&version.to_le_bytes());
            std::fs::write(&path, bytes).unwrap();
            let error = MmapSearchIndex::open(&path).expect_err("an old version must be rejected");
            assert_eq!(error.kind(), io::ErrorKind::InvalidData);
            assert!(error.to_string().contains("Unsupported version"));
        }
    }

    const CHESS960_FEN: &str = "bqnb1rkr/pp3ppp/3ppn2/2p5/5P2/P2P4/NPP1P1PP/BQ1BNRKR w HFhf - 2 9";

    /// Games with random moves, start FENs and Chess960, and one whose moves do not decode.
    fn signature_fixture() -> (Vec<SearchGameEntry>, Vec<Vec<shakmaty::Chess>>) {
        let mut entries = Vec::new();
        let mut positions = Vec::new();
        for id in 0..40 {
            let fen = match id % 8 {
                3 => Some("rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2"),
                5 => Some(CHESS960_FEN),
                _ => None,
            };
            let (moves, passed) = random_encoded_game(id as u64, 20 + (id as usize % 60), fen);
            let mut entry = test_entry(id, moves);
            entry.fen = fen.map(str::to_owned);
            entries.push(entry);
            positions.push(passed);
        }
        // Not a legal first move: the game is unindexed.
        entries.push(test_entry(40, vec![200, 200]));
        positions.push(Vec::new());
        (entries, positions)
    }

    fn write_segmented(path: &Path, entries: &[SearchGameEntry], segment: usize) {
        with_small_records(segment, || {
            SearchIndexChunk {
                entries: entries.to_vec(),
            }
            .write_to(path)
        })
        .unwrap();
    }

    /// Every game is a candidate of every signature it passes up to the depth bound, a game that
    /// does not decode is a candidate of every key, and candidates ascend without repeats.
    #[test]
    fn signature_segments_list_every_game_under_every_signature_it_passes() {
        use shakmaty::Position;
        let dir = tempdir().unwrap();
        let path = dir.path().join("segments.ecsi");
        let (entries, positions) = signature_fixture();
        write_segmented(&path, &entries, 3);
        let index = MmapSearchIndex::open(&path).unwrap();
        assert_eq!(index.signature_depth(), SIGNATURE_DEPTH_BOUND);
        assert!(
            index.segments.len() >= 3,
            "{} segments",
            index.segments.len()
        );
        let unindexed = entries.len() - 1;
        let token = CancellationToken::new();
        let mut covered = 0;
        for (game, passed) in positions.iter().enumerate() {
            for chess in passed {
                let signature = crate::db::position_signature::signature(chess.board());
                let candidates = index.signature_candidates(signature.key, &token).unwrap();
                assert!(candidates.windows(2).all(|pair| pair[0] < pair[1]));
                assert!(candidates.contains(&unindexed));
                if signature.depth <= index.signature_depth() {
                    covered += 1;
                    assert!(
                        candidates.contains(&game),
                        "game {game} under {signature:?}"
                    );
                }
            }
        }
        assert!(covered > 300, "{covered} covered positions");
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        assert!(matches!(
            index.signature_candidates(0, &cancelled),
            Err(Error::Cancellation)
        ));
    }

    /// Indices across chunk boundaries come back with their own entries, one past the end with
    /// none; each chunk holding an index is accessed once and a chunk holding none is not.
    #[test]
    fn entries_at_ascending_indices_are_read_once_per_chunk_that_holds_one() {
        use std::sync::atomic::Ordering;
        let dir = tempdir().unwrap();
        let path = dir.path().join("indices.ecsi");
        let entries = (0..12)
            .map(|id| test_entry(id, vec![12, 12]))
            .collect::<Vec<_>>();
        with_small_records(3, || SearchIndexChunk { entries }.write_to(&path)).unwrap();
        let index = MmapSearchIndex::open(&path).unwrap();
        // Chunks hold 0-2, 3-5, 6-8 and 9-11; 3-5 holds no requested index.
        assert_eq!(index.chunks.len(), 4);
        let indices = [0, 1, 2, 7, 8, 11, 12];
        index.chunk_accesses.store(0, Ordering::SeqCst);
        let mut found = index
            .par_entries_at(&indices)
            .map(|(slot, entry)| (slot, entry.map(|entry| entry.id)))
            .collect::<Vec<_>>();
        found.sort();
        assert_eq!(
            found,
            vec![
                (0, Some(0)),
                (1, Some(1)),
                (2, Some(2)),
                (3, Some(7)),
                (4, Some(8)),
                (5, Some(11)),
                (6, None)
            ]
        );
        assert_eq!(index.chunk_accesses.load(Ordering::SeqCst), 3);
        index.chunk_accesses.store(0, Ordering::SeqCst);
        assert_eq!(index.par_entries_at(&[]).count(), 0);
        assert_eq!(index.chunk_accesses.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn an_empty_index_has_no_segments_and_depth_zero() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("empty.ecsi");
        SearchIndexChunk::default().write_to(&path).unwrap();
        let index = MmapSearchIndex::open(&path).unwrap();
        assert_eq!(index.signature_depth(), 0);
        assert!(index
            .signature_candidates(1, &CancellationToken::new())
            .unwrap()
            .is_empty());
    }

    /// Writes one chunk of `entries` followed by `segments` exactly as given.
    fn write_with_segments(
        path: &Path,
        entries: Vec<SearchGameEntry>,
        segments: &[SignatureSegment],
    ) {
        let mut file = File::create(path).unwrap();
        let source_bytes = rkyv::to_bytes::<rkyv::rancor::Error>(&IndexSource::default()).unwrap();
        let entry_count = entries.len() as u64;
        write_header(&mut file, source_bytes.len() as u64, entry_count, 1).unwrap();
        file.write_all(&source_bytes).unwrap();
        let mut chunk = entries;
        write_chunk(&mut file, &mut chunk, &CancellationToken::new()).unwrap();
        for segment in segments {
            let bytes = rkyv::to_bytes::<rkyv::rancor::Error>(segment).unwrap();
            write_record(
                &mut file,
                &bytes,
                SEGMENT_RECORD_TAG | u64::from(segment.entry_count),
            )
            .unwrap();
        }
    }

    /// Four games; keys 10 and 20; game 3 unindexed.
    fn valid_segment() -> SignatureSegment {
        let mut postings = Vec::new();
        for delta in [0, 2] {
            write_varint(&mut postings, delta);
        }
        let first_end = postings.len() as u32;
        for delta in [1, 1] {
            write_varint(&mut postings, delta);
        }
        SignatureSegment {
            depth_bound: SIGNATURE_DEPTH_BOUND,
            first_entry: 0,
            entry_count: 4,
            keys: vec![10, 20],
            ends: vec![first_end, postings.len() as u32],
            postings,
            unindexed: vec![3],
        }
    }

    fn four_entries() -> Vec<SearchGameEntry> {
        (0..4).map(|id| test_entry(id, vec![12, 12])).collect()
    }

    #[test]
    fn a_hand_written_valid_segment_opens_and_lists_its_games() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("valid.ecsi");
        write_with_segments(&path, four_entries(), &[valid_segment()]);
        let index = MmapSearchIndex::open(&path).unwrap();
        let token = CancellationToken::new();
        assert_eq!(
            index.signature_candidates(10, &token).unwrap(),
            vec![0, 2, 3]
        );
        assert_eq!(
            index.signature_candidates(20, &token).unwrap(),
            vec![1, 2, 3]
        );
        assert_eq!(index.signature_candidates(15, &token).unwrap(), vec![3]);
    }

    /// A named way to corrupt the segments of `four_entries`.
    type CorruptSegments = (&'static str, Box<dyn Fn() -> Vec<SignatureSegment>>);

    /// Each rule `open` checks rejects an otherwise valid file, before any query can read it.
    #[test]
    fn every_corrupt_segment_is_rejected_at_open() {
        let corruptions: Vec<CorruptSegments> = vec![
            ("no segment", Box::new(Vec::new)),
            (
                "segment does not start at 0",
                Box::new(|| {
                    vec![SignatureSegment {
                        first_entry: 1,
                        ..valid_segment()
                    }]
                }),
            ),
            (
                "two segments with different bounds",
                Box::new(|| {
                    let mut first = valid_segment();
                    first.entry_count = 2;
                    first.keys = vec![10];
                    first.postings = vec![0];
                    first.ends = vec![1];
                    first.unindexed = Vec::new();
                    let mut second = first.clone();
                    second.first_entry = 2;
                    second.depth_bound = SIGNATURE_DEPTH_BOUND - 1;
                    vec![first, second]
                }),
            ),
            (
                "keys not ascending",
                Box::new(|| {
                    vec![SignatureSegment {
                        keys: vec![20, 10],
                        ..valid_segment()
                    }]
                }),
            ),
            (
                "ends shorter than keys",
                Box::new(|| {
                    let segment = valid_segment();
                    vec![SignatureSegment {
                        ends: vec![segment.ends[1]],
                        ..segment
                    }]
                }),
            ),
            (
                "ends descending",
                // The first list (0, 2) decodes, so only the descending second end fails.
                Box::new(|| {
                    let segment = valid_segment();
                    vec![SignatureSegment {
                        ends: vec![segment.ends[0], segment.ends[0] - 1],
                        ..segment
                    }]
                }),
            ),
            (
                "trailing posting bytes",
                Box::new(|| {
                    let mut segment = valid_segment();
                    segment.postings.push(1);
                    vec![segment]
                }),
            ),
            (
                "truncated varint",
                Box::new(|| {
                    vec![SignatureSegment {
                        keys: vec![10],
                        ends: vec![1],
                        postings: vec![0x80],
                        ..valid_segment()
                    }]
                }),
            ),
            (
                "over-long varint",
                Box::new(|| {
                    vec![SignatureSegment {
                        keys: vec![10],
                        ends: vec![2],
                        postings: vec![0x81, 0x00],
                        ..valid_segment()
                    }]
                }),
            ),
            (
                "list not strictly ascending",
                Box::new(|| {
                    vec![SignatureSegment {
                        keys: vec![10],
                        ends: vec![2],
                        postings: vec![1, 0],
                        ..valid_segment()
                    }]
                }),
            ),
            (
                "offset beyond the segment",
                Box::new(|| {
                    vec![SignatureSegment {
                        keys: vec![10],
                        ends: vec![1],
                        postings: vec![4],
                        ..valid_segment()
                    }]
                }),
            ),
            (
                "an unindexed game in a list",
                Box::new(|| {
                    vec![SignatureSegment {
                        unindexed: vec![2],
                        ..valid_segment()
                    }]
                }),
            ),
            (
                "unindexed beyond the segment",
                Box::new(|| {
                    vec![SignatureSegment {
                        unindexed: vec![3, 4],
                        ..valid_segment()
                    }]
                }),
            ),
            (
                "a list ending past the postings",
                Box::new(|| {
                    let segment = valid_segment();
                    let past = segment.postings.len() as u32 + 1;
                    vec![SignatureSegment {
                        ends: vec![segment.ends[0], past],
                        ..segment
                    }]
                }),
            ),
            (
                "an empty list",
                Box::new(|| {
                    let mut segment = valid_segment();
                    segment.postings.truncate(segment.ends[0] as usize);
                    segment.ends[1] = segment.ends[0];
                    vec![segment]
                }),
            ),
            (
                "unindexed not ascending",
                Box::new(|| {
                    vec![SignatureSegment {
                        unindexed: vec![3, 1],
                        ..valid_segment()
                    }]
                }),
            ),
            (
                "segment shorter than the chunks",
                Box::new(|| {
                    vec![SignatureSegment {
                        entry_count: 3,
                        unindexed: Vec::new(),
                        ..valid_segment()
                    }]
                }),
            ),
        ];
        let dir = tempdir().unwrap();
        for (name, segments) in corruptions {
            let path = dir.path().join("corrupt.ecsi");
            write_with_segments(&path, four_entries(), &segments());
            let error = MmapSearchIndex::open(&path).expect_err(name);
            assert_eq!(error.kind(), io::ErrorKind::InvalidData, "{name}: {error}");
        }
    }

    /// Copying a database rebinds its sidecar's source and keeps every segment byte for byte; the
    /// source reader reads a segmented file's source.
    #[test]
    fn rebinding_a_segmented_sidecar_keeps_its_candidates() {
        use shakmaty::Position;
        // The fixture's parent and leaf; the source fields are what the rebind compares.
        let case = MappedSidecarCase::new();
        let (entries, positions) = signature_fixture();
        let object = (17, 29);
        let modified = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_800_000_000);
        let source = IndexSource {
            object,
            revision: 4,
            database_length: 8,
            database_modified_nanos: 1_800_000_000 * 1_000_000_000,
        };
        with_small_records(4, || {
            SearchIndexChunk {
                entries: entries.clone(),
            }
            .write_to_with_source(&case.sidecar, source.clone())
        })
        .unwrap()
        .expect_durable();
        let token = CancellationToken::new();
        let keys = positions
            .iter()
            .flatten()
            .map(|chess| crate::db::position_signature::signature(chess.board()).key)
            .collect::<Vec<_>>();
        // Read before the rebind and unmapped again: Windows refuses to replace a mapped file.
        let (segments, candidates) = {
            let before = MmapSearchIndex::open(&case.sidecar).unwrap();
            let candidates = keys
                .iter()
                .map(|key| before.signature_candidates(*key, &token).unwrap())
                .collect::<Vec<_>>();
            (before.segments.len(), candidates)
        };
        assert_eq!(
            read_index_source(&mut File::open(&case.sidecar).unwrap()).unwrap(),
            source
        );

        let new_object = (object.0, object.1.wrapping_add(1));
        assert!(rebind_index_source_at(
            &case.parent(),
            &case.leaf(),
            SidecarFileStamp {
                object,
                length: 8,
                modified,
            },
            SidecarFileStamp {
                object: new_object,
                length: 8,
                modified,
            },
        )
        .unwrap());
        let after = MmapSearchIndex::open(&case.sidecar).unwrap();
        assert_eq!(after.source().object, new_object);
        assert_eq!(after.segments.len(), segments);
        for (key, candidates) in keys.iter().zip(candidates) {
            assert_eq!(
                after.signature_candidates(*key, &token).unwrap(),
                candidates
            );
        }
    }

    #[test]
    fn varints_round_trip_and_reject_overflow() {
        for value in [0, 1, 127, 128, 16_383, 16_384, u32::MAX] {
            let mut bytes = Vec::new();
            write_varint(&mut bytes, value);
            let mut position = 0;
            assert_eq!(read_varint(&bytes, &mut position), Some(value));
            assert_eq!(position, bytes.len());
        }
        let mut position = 0;
        assert_eq!(
            read_varint(&[0xFF, 0xFF, 0xFF, 0xFF, 0x1F], &mut position),
            None
        );
    }

    struct MappedSidecarCase {
        _dir: tempfile::TempDir,
        database: PathBuf,
        sidecar: PathBuf,
    }

    impl MappedSidecarCase {
        fn new() -> Self {
            let dir = tempdir().unwrap();
            let database = dir.path().join("games.db3");
            std::fs::write(&database, b"database").unwrap();
            let sidecar = get_index_path(&database);
            SearchIndexChunk {
                entries: vec![test_entry(1, vec![])],
            }
            .write_to(&sidecar)
            .unwrap();
            Self {
                _dir: dir,
                database,
                sidecar,
            }
        }

        fn parent(&self) -> File {
            #[cfg(unix)]
            let parent = File::open(self.database.parent().unwrap()).unwrap();
            #[cfg(windows)]
            let parent = crate::infra::fs::windows_test_parent(self.database.parent().unwrap());
            parent
        }

        fn leaf(&self) -> OsString {
            self.sidecar.file_name().unwrap().to_owned()
        }

        /// A mapping of the sidecar, standing in for a mapper outside this process,
        /// with the bytes it mapped. The file handle is returned for its identity.
        fn mapped_external(&self) -> (File, Mmap, Vec<u8>) {
            let before = std::fs::read(&self.sidecar).unwrap();
            let external = File::open(&self.sidecar).unwrap();
            let mapped = unsafe { Mmap::map(&external) }.unwrap();
            (external, mapped, before)
        }

        fn first_id(&self) -> i32 {
            MmapSearchIndex::open(&self.sidecar)
                .unwrap()
                .get_entry_ref(0)
                .unwrap()
                .id
        }
    }

    /// Runs a single descriptor-relative generation mutation.
    fn plain_generation(
        parent: &File,
        leaf: &OsStr,
        token: &CancellationToken,
    ) -> Result<AtomicFileOutcome, Error> {
        write_entries_to_at(
            parent,
            leaf,
            IndexSource::default(),
            vec![Ok(test_entry(2, vec![]))],
            token,
        )
    }

    /// The replace is a rename onto the leaf (POSIX semantics on Windows too), so it commits in one
    /// attempt and the mapper keeps the generation it mapped. `ERROR_USER_MAPPED_FILE` was the
    /// assumed Windows outcome until the runner measured a durable commit (`f-20260918-03`).
    #[test]
    fn search_index_external_mapper_keeps_its_generation_across_one_replace() {
        struct MutateAttempts(std::sync::atomic::AtomicUsize);

        impl crate::infra::fs::AtomicWriterInjector for MutateAttempts {
            fn inject(&self, point: crate::infra::fs::AtomicFileFaultPoint) -> io::Result<()> {
                if point == crate::infra::fs::AtomicFileFaultPoint::TempfileCreate {
                    self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                }
                Ok(())
            }
        }

        let case = MappedSidecarCase::new();
        let (_external, mapped, before) = case.mapped_external();
        let attempts = Arc::new(MutateAttempts(std::sync::atomic::AtomicUsize::new(0)));
        set_test_atomic_file_injector(Some(attempts.clone()));
        let result = plain_generation(&case.parent(), &case.leaf(), &CancellationToken::new());
        set_test_atomic_file_injector(None);

        assert!(result.is_ok(), "{result:?}");
        assert_eq!(attempts.0.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(&mapped[..], before.as_slice());
        assert_ne!(std::fs::read(&case.sidecar).unwrap(), before);
        assert_eq!(case.first_id(), 2);
    }

    /// The delete counterpart: removing the leaf under a live mapping unlinks the name and
    /// leaves the mapper its bytes.
    #[test]
    fn search_index_external_mapper_keeps_its_generation_across_unlink() {
        let case = MappedSidecarCase::new();
        let (external, mapped, before) = case.mapped_external();
        let object = crate::infra::path_authority::opened_file_identity(&external).unwrap();

        let removed =
            crate::infra::fs::remove_entry_at(&case.parent(), &case.leaf(), object, false);

        assert!(removed.is_ok(), "{removed:?}");
        assert!(!case.sidecar.exists());
        assert_eq!(&mapped[..], before.as_slice());

        let recreated = plain_generation(&case.parent(), &case.leaf(), &CancellationToken::new());
        assert!(recreated.is_ok(), "{recreated:?}");
        assert_eq!(case.first_id(), 2);
        assert_eq!(&mapped[..], before.as_slice());
    }

    #[test]
    fn archive_contains_no_pathname_bytes() {
        let dir = tempdir().unwrap();
        let database = dir.path().join("PATHMARK-v8-test.db3");
        std::fs::write(&database, b"database").unwrap();
        let path = get_index_path(&database);
        SearchIndexChunk::default()
            .write_to_with_source(&path, IndexSource::from_database(&database, 4).unwrap())
            .unwrap()
            .expect_durable();
        let bytes = std::fs::read(path).unwrap();
        assert!(!bytes
            .windows(b"PATHMARK-v8-test".len())
            .any(|window| window == b"PATHMARK-v8-test"));
    }
}
