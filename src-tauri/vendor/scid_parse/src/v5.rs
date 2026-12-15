use crate::parse::read4le;
use crate::{AnnotationCount, IndexEntry, ReadError, ScidDatabase};
use memmap2::Mmap;
use std::io::{BufRead, Read};
use std::path::Path;

impl ScidDatabase<IndexEntryV5> {
    /**
    Open a version 5 database. This function derives the files to open from `prefix` using
    [`Path::with_extension()`], which _replaces_ an existing extension, so if your database name
    prefix contains a period, you will need to do something like
    `ScidDatabase::new_v5("period.prefix.si5")` to get the correct result; otherwise
    `ScidDatabase::new_v5("prefix")` is fine.

    The files opened have the extension `.sg5`, `.si5` and `.sn5` for games index and names,
    respectively.
    */
    pub fn new_v5<P: AsRef<Path>>(prefix: P) -> Result<Self, ReadError> {
        let prefix = prefix.as_ref();
        let mut out = Self::new(prefix.with_extension("sg5"), prefix.with_extension("si5"))?;
        // ChessRiddle Studio patch (see CHESSFABLE.md): an index of whole 56-byte entries only.
        if out.index.len() % 56 != 0 {
            return Err(std::io::Error::from(std::io::ErrorKind::InvalidData).into());
        }

        read_strings(prefix.with_extension("sn5"), &mut out)?;

        Ok(out)
    }
}

fn read_strings<P: AsRef<Path>>(
    path: P,
    db: &mut ScidDatabase<IndexEntryV5>,
) -> Result<(), ReadError> {
    /* The SCID5 namebase format basically just dumps all the strings one
     * by one, LV-style. First a varint is written (7 data bits, high bit
     * set for more bytes left), where the low three bits are a type code
     * and the remaining bits are the length of the string. */
    let file = std::fs::File::open(path)?;
    // ChessRiddle Studio patch (see CHESSFABLE.md): no string is longer than the file holding it.
    let file_len = file.metadata()?.len();
    let mut reader = std::io::BufReader::new(file);
    let mut players = 0;
    let mut events = 0;
    let mut sites = 0;
    let mut rounds = 0;

    loop {
        // read varint
        let mut value = 0u64;
        let mut shift = 0;
        let mut buf = [0u8; 1];
        let read_count = reader.read(&mut buf)?;
        // This is the only place EOF is valid. Anywhere else is an error.
        if read_count == 0 {
            break;
        }

        loop {
            let val = buf
                .first()
                .ok_or(std::io::Error::from(std::io::ErrorKind::UnexpectedEof))?;
            value |= (*val as u64 & 0b0111_1111) << shift;
            if *val < 0b1000_0000 {
                break;
            }

            shift += 7;
            if shift >= 64 {
                break;
            }
            reader.read_exact(&mut buf)?;
        }

        // extract length and type
        let length = value >> 3;
        let type_code = value & 0b0111;

        // read string
        if length > file_len {
            return Err(std::io::Error::from(std::io::ErrorKind::InvalidData).into());
        }
        let mut buf = vec![0; length as usize];
        reader.read_exact(&mut buf)?;
        // SCID text *should* be UTF-8 encoded, I think.
        let s = crate::parse::decode_text(&buf);

        match type_code {
            0 => {
                db.players.insert(players, s);
                players += 1;
            }
            1 => {
                db.events.insert(events, s);
                events += 1;
            }
            2 => {
                db.sites.insert(sites, s);
                sites += 1;
            }
            3 => {
                db.rounds.insert(rounds, s);
                rounds += 1;
            }
            _ => {
                /* In the SCID v5 format, data that are in the database index header in the v4
                format have been moved to special values in the string database. */
                if buf.starts_with(b"type") {
                    db.database_type =
                        str::from_utf8(&buf[4..]).map_or(0, |s| s.parse::<u32>().unwrap_or(0));
                } else if buf.starts_with(b"description") {
                    db.description.clear();
                    db.description.extend_from_slice(&buf[11..]);
                } else if buf.starts_with(b"autoload") {
                    db.autoload =
                        str::from_utf8(&buf[8..]).map_or(None, |s| s.parse::<usize>().ok());
                } else if buf.starts_with(b"flag1") {
                    db.flag_descriptions[0].clear();
                    db.flag_descriptions[0].extend_from_slice(&buf[5..]);
                } else if buf.starts_with(b"flag2") {
                    db.flag_descriptions[1].clear();
                    db.flag_descriptions[1].extend_from_slice(&buf[5..]);
                } else if buf.starts_with(b"flag3") {
                    db.flag_descriptions[2].clear();
                    db.flag_descriptions[2].extend_from_slice(&buf[5..]);
                } else if buf.starts_with(b"flag4") {
                    db.flag_descriptions[3].clear();
                    db.flag_descriptions[3].extend_from_slice(&buf[5..]);
                } else if buf.starts_with(b"flag5") {
                    db.flag_descriptions[4].clear();
                    db.flag_descriptions[4].extend_from_slice(&buf[5..]);
                } else if buf.starts_with(b"flag6") {
                    db.flag_descriptions[5].clear();
                    db.flag_descriptions[5].extend_from_slice(&buf[5..]);
                }
            }
        }
    }

    if reader.fill_buf()?.is_empty() {
        Ok(())
    } else {
        Err(ReadError::LeftoverData)
    }
}

#[allow(private_bounds)]
impl crate::Index<IndexEntryV5> for Mmap {
    fn game_count(&self) -> usize {
        self.len() / 56
    }

    fn get_game(&self, index: usize) -> Option<IndexEntryV5> {
        let offset = index * 56;
        // We check that the index length is a multiple of 56 in ::new(), so this check suffices to make sure we're in bounds.
        if offset < self.len() {
            Some(IndexEntryV5::new(&self[offset..offset + 56]))
        } else {
            None
        }
    }
}

pub struct IndexEntryV5([u32; 12]);

impl IndexEntryV5 {
    fn new(input: &[u8]) -> Self {
        let mut buf = [0u32; 12];
        for i in 0..12 {
            buf[i] = read4le(&input[i * 4..i * 4 + 4]);
        }
        // There's another 8 bytes of data, but we don't care about those.
        Self(buf)
    }
}

/* Similar to the V4 index entry, the V5 entry contains a number of fields:
 * - White player ID (high four comment count rating)
 * - Black player ID (high four variation count rating)
 * - Event ID (high four NAG count rating)
 * - Site ID
 * - Round ID (high bit = 1 for Chess960)
 * - White Elo 12 bits, 20 bits game date
 * - Black Elo 12 bits, 20 bits event date
 * - Ply count 10 bits, flags 22 bits
 * - Length of game data 17 bits, high 15 bits of offset
 * - Low 32 bits of offset
 * - Stored line code (8 bits), final material signature (24 bits)
 * - Home pawn count, white and black rating types, result, ECO code
 * - Home pawn data (8 bytes)
 */
impl IndexEntry for IndexEntryV5 {
    fn offset(&self) -> usize {
        self.0[9] as usize | (((self.0[8] & 0x0000_7fff) as usize) << 32)
    }

    fn len(&self) -> usize {
        // High 17 bits
        (self.0[8] >> 15) as usize
    }

    fn white_id(&self) -> u32 {
        self.0[0] & 0x0fff_ffff
    }

    fn white_elo(&self) -> Option<u16> {
        let elo = self.0[5] >> 20;
        if elo != 0 {
            Some(elo as u16)
        } else {
            None
        }
    }

    fn white_rating_type_code(&self) -> u8 {
        ((self.0[11] >> 21) & 0x7) as u8
    }

    fn black_id(&self) -> u32 {
        self.0[1] & 0x0fff_ffff
    }

    fn black_elo(&self) -> Option<u16> {
        let elo = self.0[6] >> 20;
        if elo != 0 {
            Some(elo as u16)
        } else {
            None
        }
    }

    fn black_rating_type_code(&self) -> u8 {
        ((self.0[11] >> 18) & 0x7) as u8
    }

    fn event_id(&self) -> u32 {
        self.0[2] & 0x0fff_ffff
    }

    fn site_id(&self) -> u32 {
        self.0[3]
    }

    fn round_id(&self) -> u32 {
        self.0[4] & 0x7fff_ffff
    }

    fn result_code(&self) -> u8 {
        ((self.0[11] >> 16) & 0x3) as u8
    }

    fn date(&self) -> u32 {
        self.0[5] & 0x000f_ffff
    }

    fn event_date(&self) -> u32 {
        self.0[6] & 0x000f_ffff
    }

    fn eco_code(&self) -> u16 {
        (self.0[11] & 0xffff) as u16
    }

    fn variation_count(&self) -> AnnotationCount {
        AnnotationCount::from_code((self.0[1] >> 28) as u8)
    }

    fn nag_count(&self) -> AnnotationCount {
        AnnotationCount::from_code((self.0[2] >> 28) as u8)
    }

    fn comment_count(&self) -> AnnotationCount {
        AnnotationCount::from_code((self.0[0] >> 28) as u8)
    }

    fn flags_code(&self) -> u16 {
        (self.0[7] & 0xffff) as u16
    }

    fn user_flags_code(&self) -> u8 {
        ((self.0[7] >> 16) & 0x3f) as u8
    }
}
