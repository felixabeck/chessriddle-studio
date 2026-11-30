//! The system clipboard, read through `arboard`. Every clipboard read in the app goes through
//! here, so the backend open and its failure classes exist once. Callers run these functions
//! off the UI thread and off the Tokio workers (through the blocking gateway): on Linux, reading
//! our own clipboard selection from the UI thread can deadlock. Clipboard content is never logged.

/// Why a clipboard read produced nothing usable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ClipboardReadError {
    /// The clipboard holds nothing of the requested kind.
    Empty,
    /// The clipboard holds content of the requested kind that cannot be converted.
    NotConvertible,
    /// The clipboard backend could not be reached or failed.
    Unavailable,
}

pub(crate) fn map_read_error(error: arboard::Error, what: &str) -> ClipboardReadError {
    match error {
        arboard::Error::ContentNotAvailable => ClipboardReadError::Empty,
        arboard::Error::ConversionFailure => ClipboardReadError::NotConvertible,
        other => {
            log::warn!("clipboard {what} read failed: {other}");
            ClipboardReadError::Unavailable
        }
    }
}

fn open(what: &str) -> Result<arboard::Clipboard, ClipboardReadError> {
    arboard::Clipboard::new().map_err(|error| {
        log::warn!("clipboard backend unavailable for a {what} read: {error}");
        ClipboardReadError::Unavailable
    })
}

/// The clipboard's text.
pub(crate) fn read_text() -> Result<String, ClipboardReadError> {
    open("text")?
        .get_text()
        .map_err(|error| map_read_error(error, "text"))
}

/// The clipboard's image as RGBA pixels.
pub(crate) fn read_image() -> Result<arboard::ImageData<'static>, ClipboardReadError> {
    open("image")?
        .get_image()
        .map_err(|error| map_read_error(error, "image"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn read_errors_map_to_empty_not_convertible_and_unavailable() {
        assert_eq!(
            map_read_error(arboard::Error::ContentNotAvailable, "text"),
            ClipboardReadError::Empty
        );
        assert_eq!(
            map_read_error(arboard::Error::ConversionFailure, "text"),
            ClipboardReadError::NotConvertible
        );
        assert_eq!(
            map_read_error(arboard::Error::ClipboardOccupied, "text"),
            ClipboardReadError::Unavailable
        );
        assert_eq!(
            map_read_error(
                arboard::Error::Unknown {
                    description: "backend down".into()
                },
                "text"
            ),
            ClipboardReadError::Unavailable
        );
    }
}
