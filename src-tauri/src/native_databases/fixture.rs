//! Test-only writers of small ChessBase databases and archives, byte by byte from the format
//! description (`format/v1` of github.com/Yarin78/morphy). No real database's content is used.
//!
//! The archive container follows the layout `cbvault-format`'s own container tests write (MIT,
//! github.com/itshak/cbvault): a magic carrying the member count, one 173-byte record per member,
//! then the members' streams, here each made of stored blocks.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The move-byte translation of encoding mode 0 (`table[i]`).
const MODE0: [u8; 256] = [
    0xa2, 0x95, 0x43, 0xf5, 0xc1, 0x3d, 0x4a, 0x6c, 0x53, 0x83, 0xcc, 0x7c, 0xff, 0xae, 0x68, 0xad,
    0xd1, 0x92, 0x8b, 0x8d, 0x35, 0x81, 0x5e, 0x74, 0x26, 0x8e, 0xab, 0xca, 0xfd, 0x9a, 0xf3, 0xa0,
    0xa5, 0x15, 0xfc, 0xb1, 0x1e, 0xed, 0x30, 0xea, 0x22, 0xeb, 0xa7, 0xcd, 0x4e, 0x6f, 0x2e, 0x24,
    0x32, 0x94, 0x41, 0x8c, 0x6e, 0x58, 0x82, 0x50, 0xbb, 0x02, 0x8a, 0xd8, 0xfa, 0x60, 0xde, 0x52,
    0xba, 0x46, 0xac, 0x29, 0x9d, 0xd7, 0xdf, 0x08, 0x21, 0x01, 0x66, 0xa3, 0xf1, 0x19, 0x27, 0xb5,
    0x91, 0xd5, 0x42, 0x0e, 0xb4, 0x4c, 0xd9, 0x18, 0x5f, 0xbc, 0x25, 0xa6, 0x96, 0x04, 0x56, 0x6a,
    0xaa, 0x33, 0x1c, 0x2b, 0x73, 0xf0, 0xdd, 0xa4, 0x37, 0xd3, 0xc5, 0x10, 0xbf, 0x5a, 0x23, 0x34,
    0x75, 0x5b, 0xb8, 0x55, 0xd2, 0x6b, 0x09, 0x3a, 0x57, 0x12, 0xb3, 0x77, 0x48, 0x85, 0x9b, 0x0f,
    0x9e, 0xc7, 0xc8, 0xa1, 0x7f, 0x7a, 0xc0, 0xbd, 0x31, 0x6d, 0xf6, 0x3e, 0xc3, 0x11, 0x71, 0xce,
    0x7d, 0xda, 0xa8, 0x54, 0x90, 0x97, 0x1f, 0x44, 0x40, 0x16, 0xc9, 0xe3, 0x2c, 0xcb, 0x84, 0xec,
    0x9f, 0x3f, 0x5c, 0xe6, 0x76, 0x0b, 0x3c, 0x20, 0xb7, 0x36, 0x00, 0xdc, 0xe7, 0xf9, 0x4f, 0xf7,
    0xaf, 0x06, 0x07, 0xe0, 0x1a, 0x0a, 0xa9, 0x4b, 0x0c, 0xd6, 0x63, 0x87, 0x89, 0x1d, 0x13, 0x1b,
    0xe4, 0x70, 0x05, 0x47, 0x67, 0x7b, 0x2f, 0xee, 0xe2, 0xe8, 0x98, 0x0d, 0xef, 0xcf, 0xc4, 0xf4,
    0xfb, 0xb0, 0x17, 0x99, 0x64, 0xf2, 0xd4, 0x2a, 0x03, 0x4d, 0x78, 0xc6, 0xfe, 0x65, 0x86, 0x88,
    0x79, 0x45, 0x3b, 0xe5, 0x49, 0x8f, 0x2d, 0xb9, 0xbe, 0x62, 0x93, 0x14, 0xe9, 0xd0, 0x38, 0x9c,
    0xb2, 0xc2, 0x59, 0x5d, 0xb6, 0x72, 0x51, 0xf8, 0x28, 0x7e, 0x61, 0x39, 0xe1, 0xdb, 0x69, 0x80,
];

/// Compact-encoder codes of the moves the fixtures play from the start position.
pub(crate) mod code {
    /// White's e-pawn (the fifth pawn) two squares forward, `e2e4`; black's `e7e5` alike.
    pub(crate) const E_PAWN_TWO: u8 = 128;
    /// The c-pawn two forward, `c7c5`.
    pub(crate) const C_PAWN_TWO: u8 = 120;
    /// The d-pawn two forward, `d2d4`.
    pub(crate) const D_PAWN_TWO: u8 = 124;
    /// The second white knight, g1, by `(-1, +2)`: `g1f3`.
    pub(crate) const G_KNIGHT_TO_F3: u8 = 105;
    /// The first black knight, b8, by `(+1, -2)`: `b8c6`.
    pub(crate) const B_KNIGHT_TO_C6: u8 = 101;
    /// The second white bishop, f1, by `(+4, +4)` modulo 8: `f1b5`.
    pub(crate) const F_BISHOP_TO_B5: u8 = 84;
    pub(crate) const START_VARIATION: u8 = 254;
    pub(crate) const END_LINE: u8 = 255;
}

/// Translates compact codes into the stored bytes of mode 0: a byte `b` read at move counter `n`
/// means `MODE0[(b - n) mod 256]`, and the counter advances on every move, never on a marker.
fn translate(codes: &[u8]) -> Vec<u8> {
    let mut inverse = [0u8; 256];
    for (index, value) in MODE0.iter().enumerate() {
        inverse[*value as usize] = index as u8;
    }
    let mut counter = 0u8;
    codes
        .iter()
        .map(|&code| {
            let byte = inverse[code as usize].wrapping_add(counter);
            if code != code::START_VARIATION && code != code::END_LINE {
                counter = counter.wrapping_add(1);
            }
            byte
        })
        .collect()
}

/// Annotation types of the `.cba` file.
pub(crate) mod annotation {
    pub(crate) const TEXT_AFTER: u8 = 0x02;
    pub(crate) const SYMBOLS: u8 = 0x03;
    pub(crate) const SQUARES: u8 = 0x04;
    pub(crate) const ARROWS: u8 = 0x05;
    pub(crate) const TIME_SPENT: u8 = 0x07;
    pub(crate) const EVALUATION: u8 = 0x21;
    pub(crate) const MEDALS: u8 = 0x22;
    pub(crate) const TIME_CONTROL: u8 = 0x24;
    /// Language codes of a text annotation.
    pub(crate) const ENGLISH: u8 = 42;
    pub(crate) const GERMAN: u8 = 53;
}

/// A text annotation's data.
pub(crate) fn text(language: u8, text: &str) -> Vec<u8> {
    let mut data = vec![0, language];
    data.extend_from_slice(text.as_bytes());
    data
}

/// A square's or arrow's square number: `a1` = 1, `a2` = 2, `b1` = 9 (the 1-based numbering of
/// these two annotations).
pub(crate) fn square(name: &str) -> u8 {
    let bytes = name.as_bytes();
    (bytes[0] - b'a') * 8 + (bytes[1] - b'1') + 1
}

/// One record of the `.cbh` file.
pub(crate) struct Record {
    /// The type byte: 0x01 a game, 0x03 a guiding text, 0x81 a deleted game.
    pub(crate) kind: u8,
    pub(crate) white: u32,
    pub(crate) black: u32,
    pub(crate) tournament: u32,
    /// Result byte: 2 is 1-0, 1 is ½-½, 0 is 0-1.
    pub(crate) result: u8,
    /// Compact codes, translated on writing; empty for a guiding text.
    pub(crate) moves: Vec<u8>,
    /// `(position, type, data)`, in ascending position.
    pub(crate) annotations: Vec<(i32, u8, Vec<u8>)>,
    /// Point the record's moves past the end of `.cbg`, as a damaged record does.
    pub(crate) moves_past_end: bool,
}

impl Record {
    pub(crate) fn game(white: u32, black: u32, tournament: u32, result: u8, moves: &[u8]) -> Self {
        Self {
            kind: 0x01,
            white,
            black,
            tournament,
            result,
            moves: moves.to_vec(),
            annotations: Vec::new(),
            moves_past_end: false,
        }
    }
}

/// A classic database: its entities and its records.
pub(crate) struct Classic {
    /// `(last name, first name)`.
    pub(crate) players: Vec<(String, String)>,
    /// `(title, place)`.
    pub(crate) tournaments: Vec<(String, String)>,
    pub(crate) records: Vec<Record>,
}

fn u24(value: u32) -> [u8; 3] {
    let bytes = value.to_be_bytes();
    [bytes[1], bytes[2], bytes[3]]
}

fn fixed(text: &str, size: usize) -> Vec<u8> {
    let mut field = text.as_bytes().to_vec();
    assert!(field.len() < size, "fixture string too long: {text}");
    field.resize(size, 0);
    field
}

/// The 26-byte header of `.cbg` and `.cba`.
fn data_file_header(total: usize) -> Vec<u8> {
    let mut header = Vec::with_capacity(26);
    header.extend_from_slice(&26u16.to_be_bytes());
    header.extend_from_slice(&(total as u32).to_be_bytes());
    header.extend_from_slice(&0u32.to_be_bytes());
    header.extend_from_slice(&(total as u64).to_be_bytes());
    header.extend_from_slice(&0u64.to_be_bytes());
    header
}

/// An entity file: a 32-byte header and one record per entity, each a tree node (no children:
/// lookups go by id) and its data.
fn entity_file(data: &[Vec<u8>], data_size: usize) -> Vec<u8> {
    let count = data.len() as i32;
    let mut out = Vec::new();
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&(if count == 0 { -1i32 } else { 0 }).to_le_bytes());
    out.extend_from_slice(&1_234_567_890i32.to_le_bytes());
    out.extend_from_slice(&(data_size as i32).to_le_bytes());
    out.extend_from_slice(&(-1i32).to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&4i32.to_le_bytes());
    out.extend_from_slice(&0i32.to_le_bytes());
    for record in data {
        assert_eq!(record.len(), data_size);
        out.extend_from_slice(&(-1i32).to_le_bytes());
        out.extend_from_slice(&(-1i32).to_le_bytes());
        out.push(0);
        out.extend_from_slice(record);
    }
    out
}

impl Classic {
    /// The database's files by extension.
    pub(crate) fn files(&self) -> BTreeMap<&'static str, Vec<u8>> {
        let mut moves = Vec::new();
        let mut notes = Vec::new();
        let mut offsets = Vec::new();
        for (index, record) in self.records.iter().enumerate() {
            let move_offset = if record.moves.is_empty() {
                0
            } else {
                let stream = translate(&record.moves);
                let at = 26 + moves.len();
                moves.push(0); // flags: mode 0, standard start position
                moves.extend_from_slice(&u24((stream.len() + 4) as u32));
                moves.extend_from_slice(&stream);
                at
            };
            let note_offset = if record.annotations.is_empty() {
                0
            } else {
                let at = 26 + notes.len();
                let mut body = Vec::new();
                for (position, kind, data) in &record.annotations {
                    body.extend_from_slice(&position.to_be_bytes()[1..]);
                    body.push(*kind);
                    body.extend_from_slice(&((data.len() + 6) as u16).to_be_bytes());
                    body.extend_from_slice(data);
                }
                notes.extend_from_slice(&u24(index as u32 + 1));
                notes.extend_from_slice(&[0x01, 0x00, 0x0e, 0x0e]);
                notes.extend_from_slice(&u24(record.annotations.len() as u32 + 1));
                notes.extend_from_slice(&((body.len() + 14) as u32).to_be_bytes());
                notes.extend_from_slice(&body);
                at
            };
            offsets.push((move_offset, note_offset));
        }
        let moves_end = 26 + moves.len();
        let mut cbg = data_file_header(moves_end);
        cbg.extend_from_slice(&moves);
        let mut cba = data_file_header(26 + notes.len());
        cba.extend_from_slice(&notes);

        let next_id = self.records.len() as i32 + 1;
        let mut cbh = vec![0u8; 46];
        cbh[1..3].copy_from_slice(&44u16.to_be_bytes());
        cbh[3..5].copy_from_slice(&46u16.to_be_bytes());
        cbh[5] = 1;
        cbh[6..10].copy_from_slice(&next_id.to_be_bytes());
        cbh[0x28..0x2c].copy_from_slice(&next_id.to_be_bytes());
        for (record, (move_offset, note_offset)) in self.records.iter().zip(offsets) {
            let mut row = vec![0u8; 46];
            row[0] = record.kind;
            let move_offset = if record.moves_past_end {
                moves_end + 64
            } else {
                move_offset
            };
            row[1..5].copy_from_slice(&(move_offset as u32).to_be_bytes());
            row[5..9].copy_from_slice(&(note_offset as u32).to_be_bytes());
            row[0x09..0x0c].copy_from_slice(&u24(record.white));
            row[0x0c..0x0f].copy_from_slice(&u24(record.black));
            row[0x0f..0x12].copy_from_slice(&u24(record.tournament));
            // annotator 0 and source 0: the empty placeholders
            row[0x18..0x1b].copy_from_slice(&u24((2024 << 9) | (5 << 5) | 17));
            row[0x1b] = record.result;
            let mut flags = 0u32;
            if record.moves.contains(&code::START_VARIATION) {
                flags |= 0x02;
            }
            for (_, kind, _) in &record.annotations {
                flags |= match *kind {
                    annotation::TEXT_AFTER => 0x04,
                    annotation::SYMBOLS => 0x08,
                    annotation::SQUARES => 0x10,
                    annotation::ARROWS => 0x20,
                    annotation::TIME_SPENT => 0x80,
                    _ => 0,
                };
            }
            row[0x27..0x2b].copy_from_slice(&flags.to_be_bytes());
            let plies = record
                .moves
                .iter()
                .take_while(|&&code| code != code::START_VARIATION && code != code::END_LINE)
                .count();
            row[0x2d] = plies.min(255) as u8;
            cbh.extend_from_slice(&row);
        }

        let players = self
            .players
            .iter()
            .map(|(last, first)| {
                let mut data = fixed(last, 30);
                data.extend_from_slice(&fixed(first, 20));
                data.extend_from_slice(&0i32.to_le_bytes());
                data.extend_from_slice(&0i32.to_le_bytes());
                data
            })
            .collect::<Vec<_>>();
        let tournaments = self
            .tournaments
            .iter()
            .map(|(title, place)| {
                let mut data = fixed(title, 40);
                data.extend_from_slice(&fixed(place, 30));
                data.extend_from_slice(&((2024 << 9) | (5 << 5) | 1i32).to_le_bytes());
                data.extend_from_slice(&[3, 0, 0, 0, 0, 0, 9, 0]);
                data.extend_from_slice(&0i32.to_le_bytes());
                data.extend_from_slice(&0i32.to_le_bytes());
                data
            })
            .collect::<Vec<_>>();
        let mut annotator = fixed("", 45);
        annotator.extend_from_slice(&[0; 8]);
        let mut source = fixed("", 25);
        source.extend_from_slice(&fixed("", 16));
        source.extend_from_slice(&[0; 18]);

        BTreeMap::from([
            ("cbh", cbh),
            ("cbg", cbg),
            ("cba", cba),
            ("cbp", entity_file(&players, 58)),
            ("cbt", entity_file(&tournaments, 90)),
            ("cbc", entity_file(&[annotator], 53)),
            ("cbs", entity_file(&[source], 59)),
        ])
    }

    /// Writes the files as `stem.<extension>` in `directory`, each extension spelled by `case`.
    pub(crate) fn write(
        &self,
        directory: &Path,
        stem: &str,
        case: impl Fn(&str) -> String,
    ) -> PathBuf {
        for (extension, bytes) in self.files() {
            std::fs::write(directory.join(format!("{stem}.{}", case(extension))), bytes)
                .expect("write fixture member");
        }
        directory.join(format!("{stem}.{}", case("cbh")))
    }
}

/// Stored blocks carrying `content`: each a 4-byte head (payload length, `a5a5`) and a payload of
/// the mode byte 0 and up to 60,000 bytes.
fn stored_stream(content: &[u8]) -> Vec<u8> {
    let mut stream = Vec::new();
    let chunks: Vec<&[u8]> = if content.is_empty() {
        vec![&[]]
    } else {
        content.chunks(60_000).collect()
    };
    for chunk in chunks {
        stream.extend_from_slice(&((chunk.len() + 1) as u16).to_le_bytes());
        stream.extend_from_slice(&0xa5a5u16.to_le_bytes());
        stream.push(0);
        stream.extend_from_slice(chunk);
    }
    stream
}

/// A `.cbv` archive holding `members` (`name`, content), in the order given.
pub(crate) fn archive(members: &[(String, Vec<u8>)]) -> Vec<u8> {
    let mut out = cbvault_format::archive::MAGIC.to_vec();
    out[2..4].copy_from_slice(&(members.len() as u16).to_le_bytes());
    let record_size = cbvault_format::archive::ENTRY_SIZE as usize;
    let pool_start = out.len() + members.len() * record_size;
    let mut pool = Vec::new();
    for (name, content) in members {
        let stream = stored_stream(content);
        let offset = (pool_start + pool.len()) as u32;
        let packed = stream.len() as u32;
        let size = content.len() as u32;
        let mut record = vec![0u8; record_size];
        record[..name.len()].copy_from_slice(name.as_bytes());
        record[128..132].copy_from_slice(&offset.to_le_bytes());
        record[132..136].copy_from_slice(&packed.to_le_bytes());
        record[136..140].copy_from_slice(&size.to_le_bytes());
        record[140..149].copy_from_slice(&[0x01, 0x70, 0xb3, 0x34, 0x01, 0x80, 0xb1, 0x4f, 0x01]);
        record[149..153].copy_from_slice(&offset.to_le_bytes());
        record[157..165].copy_from_slice(&u64::from(packed).to_le_bytes());
        record[165..173].copy_from_slice(&u64::from(size).to_le_bytes());
        out.extend_from_slice(&record);
        pool.extend_from_slice(&stream);
    }
    out.extend_from_slice(&pool);
    out
}

/// Rewrites the unpacked size `archive` declares for its member `index`, both copies of it.
pub(crate) fn declare_member_size(archive: &mut [u8], index: usize, size: u32) {
    let record =
        cbvault_format::archive::MAGIC.len() + index * cbvault_format::archive::ENTRY_SIZE as usize;
    archive[record + 136..record + 140].copy_from_slice(&size.to_le_bytes());
    archive[record + 165..record + 173].copy_from_slice(&u64::from(size).to_le_bytes());
}

/// A `.cbz` archive: `archive`'s bytes enciphered block by block with `password`.
pub(crate) fn protected_archive(members: &[(String, Vec<u8>)], password: &str) -> Vec<u8> {
    let mut bytes = archive(members);
    bytes.resize(bytes.len().div_ceil(8) * 8, 0);
    let des = cbvault_format::des::Des::new(cbvault_format::des::key_from_password(password));
    for block in bytes.chunks_mut(8) {
        let mut plain = [0u8; 8];
        plain.copy_from_slice(block);
        block.copy_from_slice(&des.encrypt_block(plain));
    }
    bytes
}

/// The members of `database` named `stem.<extension>`, for an archive.
pub(crate) fn members(database: &Classic, stem: &str) -> Vec<(String, Vec<u8>)> {
    database
        .files()
        .into_iter()
        .map(|(extension, bytes)| (format!("{stem}.{extension}"), bytes))
        .collect()
}
