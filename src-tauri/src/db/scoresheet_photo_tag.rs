//! The `ScoresheetPhotos` PGN tag: which photos of its scoresheet a game carries.

pub const MAX_SCORESHEET_PHOTOS: usize = 4;

/// Exact length of a valid photo id: 32 SHA-256 bytes encoded as lowercase hex.
pub const PHOTO_ID_HEX_LEN: usize = 64;

/// PGN header tag name carrying a game's comma-separated scoresheet photo ids.
pub const SCORESHEET_PHOTOS_TAG: &str = "ScoresheetPhotos";

/// Maximum byte length of a valid `ScoresheetPhotos` PGN tag value (4 × 64 hex chars + 3 commas).
pub const MAX_SCORESHEET_PHOTOS_TAG_LEN: usize =
    MAX_SCORESHEET_PHOTOS * PHOTO_ID_HEX_LEN + (MAX_SCORESHEET_PHOTOS - 1);

/// Whether `id` is a valid content-addressed photo id (exactly 64 lowercase ASCII hex digits).
/// A photo reference is never treated as a path.
pub fn is_valid_photo_id(id: &str) -> bool {
    id.len() == PHOTO_ID_HEX_LEN
        && id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Strictly validates an untrusted `ScoresheetPhotos` PGN tag value (1–4 comma-separated lowercase
/// 64-hex photo ids, bounded length). Returns `Some(raw)` when valid, or `None` when absent or
/// malformed.
pub fn validate_scoresheet_photos_tag(raw: &str) -> Option<&str> {
    if raw.is_empty() || raw.len() > MAX_SCORESHEET_PHOTOS_TAG_LEN {
        return None;
    }
    let mut count = 0usize;
    for part in raw.split(',') {
        count += 1;
        if count > MAX_SCORESHEET_PHOTOS || !is_valid_photo_id(part) {
            return None;
        }
    }
    Some(raw)
}
