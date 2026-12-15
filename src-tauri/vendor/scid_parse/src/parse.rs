use std::io::Error as IoError;

pub fn read4le(input: &[u8]) -> u32 {
    let mut buf = [0u8; 4];
    buf.copy_from_slice(input);
    u32::from_le_bytes(buf)
}

pub fn read4(input: &[u8]) -> u32 {
    let mut buf = [0u8; 4];
    buf.copy_from_slice(input);
    u32::from_be_bytes(buf)
}

pub fn read3(input: &[u8]) -> u32 {
    let mut buf = [0; 4];
    buf[1..].copy_from_slice(input);
    u32::from_be_bytes(buf)
}

pub fn read2(input: &[u8]) -> u16 {
    let mut buf = [0u8; 2];
    buf.copy_from_slice(input);
    u16::from_be_bytes(buf)
}

pub fn read_string(input: &mut &[u8]) -> Result<String, IoError> {
    let len = input[0];
    let bytes = input
        .get(1..len as usize + 1)
        .ok_or(std::io::ErrorKind::UnexpectedEof)?;
    // I *think* SCID uses UTF-8 internally.
    let s = decode_text(bytes);
    *input = &input[len as usize + 1..];
    Ok(s)
}

pub fn read_cstring(input: &mut &[u8]) -> Result<String, IoError> {
    for i in 0usize..input.len() {
        if input[i] == 0 {
            // I *think* SCID uses UTF-8 internally.
            let s = decode_text(&input[0..i]);
            *input = &input[i + 1..];
            return Ok(s);
        }
    }
    Err(std::io::ErrorKind::UnexpectedEof.into())
}

// ChessRiddle Studio patch (see CHESSFABLE.md): SCID before 4.7 and Scid vs. PC store the bytes of
// the imported PGN, typically Windows-1252, so a value that is not valid UTF-8 is read as
// Windows-1252 rather than lossily. The table is the application's `db::decode_pgn_text` table.
const WINDOWS_1252_C1: [char; 32] = [
    '\u{20AC}', '\u{0081}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
    '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{008D}', '\u{017D}', '\u{008F}',
    '\u{0090}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
    '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{009D}', '\u{017E}', '\u{0178}',
];

/// A valid UTF-8 value as it is; any other value read as Windows-1252 (a superset of Latin-1).
pub(crate) fn decode_text(bytes: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_owned();
    }
    bytes
        .iter()
        .map(|&byte| match byte {
            0x00..=0x7F | 0xA0..=0xFF => char::from(byte),
            c1 @ 0x80..=0x9F => WINDOWS_1252_C1[usize::from(c1 - 0x80)],
        })
        .collect()
}

#[cfg(test)]
mod decode_tests {
    use super::decode_text;

    #[test]
    fn utf8_is_kept_and_other_bytes_are_windows_1252() {
        assert_eq!(decode_text("Hübner".as_bytes()), "Hübner");
        assert_eq!(decode_text(b"H\xfcbner"), "Hübner");
        assert_eq!(decode_text(b"\x80 \x9f \xa0"), "\u{20AC} \u{0178} \u{00A0}");
    }
}
