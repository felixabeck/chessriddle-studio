use crate::parse::{read2, read3, read4};
use crate::{AnnotationCount, IndexEntry, ReadError, ScidDatabase, Strings};
use memmap2::Mmap;
use std::fs::File;
use std::io::{BufRead, Error as IoError, Read};
use std::path::Path;

impl ScidDatabase<IndexEntryV4> {
    /**
    Open a version 4 database. This function derives the files to open from `prefix` using
    [`Path::with_extension()`], which _replaces_ an existing extension, so if your database name
    prefix contains a period, you will need to do something like
    `ScidDatabase::new_v4("period.prefix.si4")` to get the correct result; otherwise
    `ScidDatabase::new_v4("prefix")` is fine.

    The files opened have the extension `.sg4`, `.si4` and `.sn4` for games index and names,
    respectively.
    */
    pub fn new_v4<P: AsRef<Path>>(prefix: P) -> Result<Self, ReadError> {
        let prefix = prefix.as_ref();
        let mut out = Self::new(prefix.with_extension("sg4"), prefix.with_extension("si4"))?;

        parse_index(&mut out)?;
        read_strings(prefix.with_extension("sn4"), &mut out)?;

        Ok(out)
    }
}

fn parse_index(db: &mut ScidDatabase<IndexEntryV4>) -> Result<(), std::io::Error> {
    /* The index header has the following structure:
    - 8 bytes of magic string (b"Scid.si\0")
    - 2 bytes version number (must be 400)
    - 4 bytes base type. I don't think there's a code list as such in the C++ code, but an
        order of icons in the TCL code (switcher.tcl: 741) seems to be definitional.
    - 3 bytes game count
    - 3 bytes game number to autoload (0 = first, 1=none, 2=first, 3=second, etc.)
    - 108 bytes of database description (null terminated)
    - 6 custom flag descriptions, each 9 bytes (8 bytes data + null terminator)

    182 bytes in total.
    */
    if &db.index[0..8] != b"Scid.si\0" {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "This doesn't smell like a SCID4 index!",
        ));
    }
    let version = read2(&db.index[8..10]);
    if version != 400 {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("Bad SCID4 version in header: {version}"),
        ));
    }
    db.database_type = read4(&db.index[10..14]);
    let game_count = read3(&db.index[14..17]) as usize;
    let autoload = read3(&db.index[17..20]) as usize;
    db.autoload = if autoload == 0 {
        Some(0)
    } else if autoload == 1 {
        None
    } else {
        Some(autoload - 2)
    };

    db.description
        .extend_from_slice(null_terminated(&db.index[20..128]));
    db.flag_descriptions[0].extend_from_slice(null_terminated(&db.index[128..137]));
    db.flag_descriptions[1].extend_from_slice(null_terminated(&db.index[137..146]));
    db.flag_descriptions[2].extend_from_slice(null_terminated(&db.index[146..155]));
    db.flag_descriptions[3].extend_from_slice(null_terminated(&db.index[155..164]));
    db.flag_descriptions[4].extend_from_slice(null_terminated(&db.index[164..173]));
    db.flag_descriptions[5].extend_from_slice(null_terminated(&db.index[173..182]));

    let expected_len = game_count * 47 + 182;
    if db.index.len() != expected_len {
        let msg = format!(
            "Expected index of {game_count} games to be {expected_len} bytes, got {} bytes",
            db.index.len()
        );
        return Err(std::io::Error::new(std::io::ErrorKind::InvalidData, msg));
    }

    Ok(())
}

fn null_terminated(bytes: &[u8]) -> &[u8] {
    &bytes[0..bytes.iter().position(|x| *x == 0).unwrap_or(0)]
}

fn read_strings<P: AsRef<Path>>(
    path: P,
    db: &mut ScidDatabase<IndexEntryV4>,
) -> Result<(), ReadError> {
    let file = File::open(path)?;
    let mut reader = std::io::BufReader::new(file);

    /* The SCID4 namebase file has 8 bytes of a magic cookie, then a
     * 4-byte timestamp, and finally 8 three-byte counts. */
    let mut buf = [0u8; 8 + 4 + 8 * 3];
    reader.read_exact(&mut buf)?;
    if &buf[0..8] != b"Scid.sn\0" {
        return Err(ReadError::Io(IoError::new(
            std::io::ErrorKind::InvalidData,
            "This doesn't smell like a SCID4 namebase!",
        )));
    }
    let player_count = read3(&buf[12..15]);
    let event_count = read3(&buf[15..18]);
    let site_count = read3(&buf[18..21]);
    let round_count = read3(&buf[21..24]);
    let player_freq = read3(&buf[24..27]);
    let event_freq = read3(&buf[27..30]);
    let site_freq = read3(&buf[30..33]);
    let round_freq = read3(&buf[33..36]);

    read_strings_v4(&mut db.players, &mut reader, player_count, player_freq)?;
    read_strings_v4(&mut db.events, &mut reader, event_count, event_freq)?;
    read_strings_v4(&mut db.sites, &mut reader, site_count, site_freq)?;
    read_strings_v4(&mut db.rounds, &mut reader, round_count, round_freq)?;

    if reader.fill_buf()?.is_empty() {
        Ok(())
    } else {
        Err(ReadError::LeftoverData)
    }
}

fn read_strings_v4<R: BufRead>(
    strings: &mut Strings,
    input: &mut R,
    count: u32,
    freq: u32,
) -> Result<(), IoError> {
    let id_len = if count >= 65536 { 3 } else { 2 };
    let freq_len = if freq >= 65536 {
        3
    // ChessRiddle Studio patch (see CHESSFABLE.md): Scid writes two bytes from 256 on.
    } else if freq >= 256 {
        2
    } else {
        1
    };

    // We will need to read a maximum of 256 at any given point, so we can pre-allocate.
    let mut buf = [0u8; 256];
    let mut numbuf = [0u8; 2];

    /* Each entry in the database except the first is written as (id,
     * frequency, length, prefix length, bytes) where id and frequency
     * have variable sizes depending on the largest value in the dump and
     * the two lengths are bytes. The very first string is written
     * identically but missing the prefix length field.
     *
     * Each string is length bytes long, and constructed as the prefix
     * length first bytes of the previous value read with the remainder
     * read from the file.
     */
    // ChessRiddle Studio patch (see CHESSFABLE.md): an empty name table has no first entry.
    if count == 0 {
        return Ok(());
    }
    let id = read_variably(input, id_len)?;
    let _freq = read_variably(input, freq_len)?;
    input.read_exact(&mut numbuf[0..1])?;
    let length = numbuf[0] as usize;

    input.read_exact(&mut buf[0..length])?;
    // I * think* SCID should use UTF-8 internally.
    strings.insert(id, crate::parse::decode_text(&buf[0..length]));

    for _ in 1..count {
        let id = read_variably(input, id_len)?;
        let _freq = read_variably(input, freq_len)?;
        input.read_exact(&mut numbuf[0..2])?;
        let length = numbuf[0] as usize;
        let prefix_len = numbuf[1] as usize;

        input.read_exact(&mut buf[prefix_len..length])?;
        strings.insert(id, crate::parse::decode_text(&buf[0..length]));
    }

    Ok(())
}

fn read_variably<R: BufRead>(input: &mut R, bytes: u8) -> Result<u32, IoError> {
    if bytes == 1 {
        let mut buf = [0u8];
        input.read_exact(&mut buf)?;
        Ok(buf[0] as u32)
    } else if bytes == 2 {
        let mut buf = [0u8; 4];
        input.read_exact(&mut buf[2..])?;
        Ok(u32::from_be_bytes(buf))
    } else if bytes == 3 {
        let mut buf = [0u8; 4];
        input.read_exact(&mut buf[1..])?;
        Ok(u32::from_be_bytes(buf))
    } else {
        panic!("Programming error, can't read_variably more than 3 bytes!");
    }
}

#[allow(private_bounds)]
impl crate::Index<IndexEntryV4> for Mmap {
    fn game_count(&self) -> usize {
        (self.len() - 182) / 47
    }

    fn get_game(&self, index: usize) -> Option<IndexEntryV4> {
        let offset = 182 + index * 47;
        if offset + 47 <= self.len() {
            Some(IndexEntryV4::new(&self[offset..offset + 47]))
        } else {
            None
        }
    }
}

pub struct IndexEntryV4([u8; 47]);

/* The V4 index entry is 47 bytes long, and contains the following fields:
* - Offset (4 bytes, 0..4)
* - Length_Low (2 bytes, 4..6)
* - Length_High (1 byte, 6)
* - Flags (2 bytes, 7..9)
* - WhiteBlack_High (1 byte, 9)
* - WhiteID_Low (2 bytes, 10..12)
* - BlackID_Low (2 bytes, 12..14)
* - EventSiteRnd_High (1 byte, 14)
* - EventID_Low (2 bytes, 15..17)
* - SiteID_Low (2 bytes, 17..19)
* - RoundID_Low (2 bytes, 19..21)
* - VarCounts (2 bytes, 21..23)
* - EcoCode (2 bytes, 23..25)
* - Dates (4 bytes, 25..29)
* - WhiteElo (2 bytes, 29..31)
* - BlackElo (2 bytes, 31..33)
* - FinalMatSig (4 bytes, 33..37)
* - NumHalfMoves (1 byte, 37)
* - HomePawnData (9 bytes, 38..47)
*
* These are the names taken from the C++ code. Note however that the names
* are not always entirely descriptive:
*
* - LengthHigh: User defined flags, one bit of length, and one unused bit
* - WhiteElo, BlackElo: Low 12 bits are rating, high four encode rating type.
* - FinalMatSig: low 24 bits are final material signature, high 8 "stored line code" which is a
   hard-coded list of opening move SANs (see stored.cpp for full list).
* - VarCounts: four bits each of "count" of variations, comments and nags (the counts are placed
   into pre-defined bins). Four bits for result.
* - HomePawnData: First byte has six lower bits the number of pawns moved off their home squares
  and top two bits are high bits of NumHalfMoves
*
* Currently defined rating codes are: ["Elo", "Rating", "Rapid", "ICCF", "USCF", "DWZ", "ECF",]
*
* Final material signature is two 12 bit halves, first black then white, with piece counts.
* Non-pawn counts store minimum of the count and three, so that two bits suffice:
* - First four bits number of pawns
* - Two bits of knight count
* - Two bits of bishop count
* - Two bits of rook count
* - Two bits of queen count
*
* Variation/NAG/comment counts are binned such that:
* - count <= 10 -> count
* - count <= 12 -> 10
* - count <= 17 -> 11 (label "15")
* - count <= 24 -> 12 (label "20")
* - count <= 34 -> 13 (label "30")
* - count <= 44 -> 14 (label "40")
* - otherwise -> 15 (label "50")
*
* HomePawnData stores the order in which the pawns have been moved off their home squares. The
* low six bits of the first byte encode how many pawns have moved off their squares, while the
* following eight the order, with two pawns per byte (first upper bits, then lower bits). The pawns
* are numbered black-to-white, right-to-left, so that the pawn on H7 is 0, the one on A7 7, the
* one on h2 8 and finally the pawn on A2 15.
*/
impl IndexEntryV4 {
    fn new(data: &[u8]) -> Self {
        let mut buf = [0u8; 47];
        buf.copy_from_slice(data);
        IndexEntryV4(buf)
    }
}

impl IndexEntry for IndexEntryV4 {
    fn offset(&self) -> usize {
        read4(&self.0[0..4]) as usize
    }

    fn len(&self) -> usize {
        let length_low = read2(&self.0[4..6]) as usize;
        let length_high = self.0[6] as usize;
        /* The length field is *17* bits. The lower sixteen are in length_low,
         * while the last bit is in the high bit of length_high, the rest of
         * which is custom flags. */
        length_low | (length_high & 0x80) << 9
    }

    fn white_id(&self) -> u32 {
        let low = read2(&self.0[10..12]) as u32;
        let high = ((self.0[9] >> 4) as u32) << 16;
        low | high
    }

    fn white_elo(&self) -> Option<u16> {
        let elo = read2(&self.0[29..31]) & 0xfff;
        if elo > 0 {
            Some(elo)
        } else {
            None
        }
    }

    fn white_rating_type_code(&self) -> u8 {
        (read2(&self.0[29..31]) >> 12) as u8
    }

    fn black_id(&self) -> u32 {
        let low = read2(&self.0[12..14]) as u32;
        let high = ((self.0[9] & 0x0f) as u32) << 16;
        low | high
    }

    fn black_elo(&self) -> Option<u16> {
        let elo = read2(&self.0[31..33]) & 0xfff;
        if elo > 0 {
            Some(elo)
        } else {
            None
        }
    }

    fn black_rating_type_code(&self) -> u8 {
        (read2(&self.0[31..33]) >> 12) as u8
    }

    /* Event, site and round work similar to white and black, but with
     * slightly fewer bits. Byte 14 has three bits for event, three for site,
     * and two for round. */
    fn event_id(&self) -> u32 {
        let low = read2(&self.0[15..17]) as u32;
        let high = ((self.0[14] >> 5) as u32) << 16;
        low | high
    }

    /* 0 = None, 1 = White, 2 = Black, 3 = Draw */
    fn site_id(&self) -> u32 {
        let low = read2(&self.0[17..19]) as u32;
        let high = (((self.0[14] >> 2) & 0b0111) as u32) << 16;
        low | high
    }

    fn round_id(&self) -> u32 {
        let low = read2(&self.0[19..21]) as u32;
        let high = ((self.0[14] & 0b0011) as u32) << 16;
        low | high
    }

    fn result_code(&self) -> u8 {
        (read2(&self.0[21..23]) >> 12) as u8
    }

    fn date(&self) -> u32 {
        /* The date is written to the low 20 bits of bytes 25-28. The high
         * twelve hold the event date. */
        read4(&self.0[25..29]) & 0x000fffff
    }

    fn event_date(&self) -> u32 {
        let date_raw = read4(&self.0[25..29]) >> 20;
        let year_delta = date_raw >> 9;
        if year_delta == 0 {
            return 0;
        }

        let base_year = self.date() >> 9;
        (year_delta + base_year - 4) << 9 | (date_raw & 0x1ff)
    }

    fn eco_code(&self) -> u16 {
        read2(&self.0[23..25])
    }

    fn variation_count(&self) -> AnnotationCount {
        AnnotationCount::from_code(self.0[22] & 0xf)
    }

    fn nag_count(&self) -> AnnotationCount {
        AnnotationCount::from_code(self.0[21] & 0xf)
    }

    fn comment_count(&self) -> AnnotationCount {
        AnnotationCount::from_code(self.0[22] >> 4)
    }

    fn flags_code(&self) -> u16 {
        read2(&self.0[7..9])
    }

    fn user_flags_code(&self) -> u8 {
        self.0[6] & 0x3f
    }
}
