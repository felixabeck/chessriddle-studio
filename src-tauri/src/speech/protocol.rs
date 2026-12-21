//! The frames between Studio and the helper.
//!
//! A frame is a little-endian `u32` header length, that many bytes of JSON header, then
//! `payload_bytes` bytes of payload as the header says (little-endian `f32` samples). Both sides
//! bound every length before reading it. Version 1 of this protocol is the only one.

use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};

pub const PROTOCOL_VERSION: u32 = 1;
pub const MAX_HEADER_BYTES: usize = 64 * 1024;
/// Two minutes of 16 kHz input, or a minute of 22.05 kHz speech, fit with room to spare.
pub const MAX_PAYLOAD_BYTES: usize = 32 * 1024 * 1024;
/// A chunk is one sentence or one line of moves; a longer text is a mistake of the sender.
pub const MAX_TEXT_BYTES: usize = 4096;

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Hello {
        id: u64,
    },
    /// A Piper voice reads espeak-ng's pronunciation data (`data_dir`); a voice with a lexicon
    /// (Chinese) reads that and its text rules (`rule_fsts`) instead.
    LoadVoice {
        id: u64,
        model: String,
        tokens: String,
        #[serde(default)]
        data_dir: Option<String>,
        #[serde(default)]
        lexicon: Option<String>,
        #[serde(default)]
        rule_fsts: Vec<String>,
    },
    LoadRecognizer {
        id: u64,
        encoder: String,
        decoder: String,
        tokens: String,
    },
    Synthesize {
        id: u64,
        text: String,
        speed: f32,
    },
    /// The payload holds mono samples at `sample_rate`.
    Recognize {
        id: u64,
        sample_rate: u32,
        payload_bytes: usize,
    },
    Cancel {
        id: u64,
    },
}

impl Request {
    pub fn id(&self) -> u64 {
        match self {
            Request::Hello { id }
            | Request::LoadVoice { id, .. }
            | Request::LoadRecognizer { id, .. }
            | Request::Synthesize { id, .. }
            | Request::Recognize { id, .. }
            | Request::Cancel { id } => *id,
        }
    }

    fn payload_bytes(&self) -> usize {
        match self {
            Request::Recognize { payload_bytes, .. } => *payload_bytes,
            _ => 0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErrorCode {
    BadFrame,
    BadRequest,
    NotLoaded,
    LoadFailed,
    SynthesisFailed,
    RecognitionFailed,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Response {
    Hello {
        id: u64,
        protocol: u32,
        version: String,
    },
    Ready {
        id: u64,
    },
    /// The payload holds mono samples at `sample_rate`.
    Audio {
        id: u64,
        sample_rate: u32,
        payload_bytes: usize,
    },
    Text {
        id: u64,
        text: String,
    },
    Cancelled {
        id: u64,
    },
    Error {
        id: Option<u64>,
        code: ErrorCode,
        message: String,
    },
}

/// What went wrong reading a frame. Only `BadJson` leaves the stream at a frame boundary.
#[derive(Debug)]
pub enum FrameError {
    /// The stream ended between two frames where a frame was awaited.
    Ended,
    /// The stream ended inside a frame.
    Truncated,
    HeaderTooLarge(usize),
    PayloadTooLarge(usize),
    /// A payload length that is not a whole number of samples.
    PayloadNotSamples(usize),
    /// A header that cannot be read but announces a payload: where the next frame starts is
    /// unknown, so the stream cannot be read on.
    UnreadablePayloadHeader(String),
    /// The header was read in full, so the next frame can still be read.
    BadJson {
        id: Option<u64>,
        message: String,
    },
    Io(io::Error),
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            FrameError::Ended => write!(f, "the stream ended"),
            FrameError::Truncated => write!(f, "the input ended inside a frame"),
            FrameError::HeaderTooLarge(n) => write!(f, "a header of {n} bytes is too large"),
            FrameError::PayloadTooLarge(n) => write!(f, "a payload of {n} bytes is too large"),
            FrameError::PayloadNotSamples(n) => {
                write!(f, "a payload of {n} bytes is not a whole number of samples")
            }
            FrameError::UnreadablePayloadHeader(message) => {
                write!(
                    f,
                    "a header that announces a payload could not be read: {message}"
                )
            }
            FrameError::BadJson { message, .. } => {
                write!(f, "a header could not be read: {message}")
            }
            FrameError::Io(e) => write!(f, "reading failed: {e}"),
        }
    }
}

/// Fills `buffer`, or reports whether the stream ended before its first byte (`Ok(false)`).
fn read_exact_or_end(reader: &mut impl Read, buffer: &mut [u8]) -> Result<bool, FrameError> {
    let mut filled = 0;
    while filled < buffer.len() {
        match reader.read(&mut buffer[filled..]) {
            Ok(0) if filled == 0 => return Ok(false),
            Ok(0) => return Err(FrameError::Truncated),
            Ok(n) => filled += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
            Err(e) => return Err(FrameError::Io(e)),
        }
    }
    Ok(true)
}

fn read_exact_inside(reader: &mut impl Read, buffer: &mut [u8]) -> Result<(), FrameError> {
    if buffer.is_empty() {
        return Ok(());
    }
    match read_exact_or_end(reader, buffer)? {
        true => Ok(()),
        false => Err(FrameError::Truncated),
    }
}

/// Reads one request with its samples, or `None` when the input ended between two frames.
pub fn read_request(reader: &mut impl Read) -> Result<Option<(Request, Vec<f32>)>, FrameError> {
    let mut length = [0u8; 4];
    if !read_exact_or_end(reader, &mut length)? {
        return Ok(None);
    }
    let header_bytes = u32::from_le_bytes(length) as usize;
    if header_bytes > MAX_HEADER_BYTES {
        return Err(FrameError::HeaderTooLarge(header_bytes));
    }
    let mut header = vec![0u8; header_bytes];
    read_exact_inside(reader, &mut header)?;
    let request: Request = match serde_json::from_slice(&header) {
        Ok(request) => request,
        Err(error) => {
            // A header that cannot be parsed is answered and the next frame read, unless it
            // announces a payload: then the stream's position is lost.
            let value: Option<serde_json::Value> = serde_json::from_slice(&header).ok();
            let id = value
                .as_ref()
                .and_then(|v| v.get("id"))
                .and_then(|v| v.as_u64());
            let named_payload = value
                .as_ref()
                .and_then(|v| v.get("payload_bytes"))
                .and_then(|v| v.as_u64())
                .unwrap_or(0);
            if named_payload != 0 {
                return Err(FrameError::UnreadablePayloadHeader(error.to_string()));
            }
            return Err(FrameError::BadJson {
                id,
                message: error.to_string(),
            });
        }
    };
    let payload_bytes = request.payload_bytes();
    if payload_bytes > MAX_PAYLOAD_BYTES {
        return Err(FrameError::PayloadTooLarge(payload_bytes));
    }
    if !payload_bytes.is_multiple_of(4) {
        return Err(FrameError::PayloadNotSamples(payload_bytes));
    }
    let mut payload = vec![0u8; payload_bytes];
    read_exact_inside(reader, &mut payload)?;
    let samples = payload
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    Ok(Some((request, samples)))
}

/// Reads one response with its samples: Studio's side of the pipe. `max_payload` bounds the
/// samples Studio accepts.
// The helper itself only writes responses; its tests and Studio read them.
pub fn read_response(
    reader: &mut impl Read,
    max_payload: usize,
) -> Result<(Response, Vec<f32>), FrameError> {
    let mut length = [0u8; 4];
    if !read_exact_or_end(reader, &mut length)? {
        return Err(FrameError::Ended);
    }
    let header_bytes = u32::from_le_bytes(length) as usize;
    if header_bytes > MAX_HEADER_BYTES {
        return Err(FrameError::HeaderTooLarge(header_bytes));
    }
    let mut header = vec![0u8; header_bytes];
    read_exact_inside(reader, &mut header)?;
    let response: Response = serde_json::from_slice(&header)
        .map_err(|error| FrameError::UnreadablePayloadHeader(error.to_string()))?;
    let payload_bytes = match &response {
        Response::Audio { payload_bytes, .. } => *payload_bytes,
        _ => 0,
    };
    if payload_bytes > max_payload {
        return Err(FrameError::PayloadTooLarge(payload_bytes));
    }
    if !payload_bytes.is_multiple_of(4) {
        return Err(FrameError::PayloadNotSamples(payload_bytes));
    }
    let mut payload = vec![0u8; payload_bytes];
    read_exact_inside(reader, &mut payload)?;
    let samples = payload
        .as_chunks::<4>()
        .0
        .iter()
        .map(|b| f32::from_le_bytes(*b))
        .collect();
    Ok((response, samples))
}

/// Writes a request with its samples (a recognition's audio), as Studio sends it.
pub fn write_request(
    writer: &mut impl Write,
    request: &Request,
    samples: &[f32],
) -> io::Result<()> {
    if request.payload_bytes() != samples.len() * 4 {
        return Err(io::Error::other("the payload does not match the samples"));
    }
    let header = serde_json::to_vec(request).map_err(io::Error::other)?;
    write_frame(writer, &header, samples)
}

/// Writes one response with its samples (empty for every response but `Audio`).
pub fn write_response(
    writer: &mut impl Write,
    response: &Response,
    samples: &[f32],
) -> io::Result<()> {
    let header = serde_json::to_vec(response).map_err(io::Error::other)?;
    write_frame(writer, &header, samples)
}

/// Writes one frame: the header's length, the header, the samples.
pub fn write_frame(writer: &mut impl Write, header: &[u8], samples: &[f32]) -> io::Result<()> {
    let mut frame = Vec::with_capacity(4 + header.len() + samples.len() * 4);
    frame.extend_from_slice(&(header.len() as u32).to_le_bytes());
    frame.extend_from_slice(header);
    for sample in samples {
        frame.extend_from_slice(&sample.to_le_bytes());
    }
    writer.write_all(&frame)?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(header: &str, payload: &[u8]) -> Vec<u8> {
        let mut bytes = (header.len() as u32).to_le_bytes().to_vec();
        bytes.extend_from_slice(header.as_bytes());
        bytes.extend_from_slice(payload);
        bytes
    }

    #[test]
    fn a_request_with_samples_is_read_in_full() {
        let samples = [0.5f32, -0.25];
        let payload: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        let bytes = frame(
            r#"{"type":"recognize","id":7,"sample_rate":16000,"payload_bytes":8}"#,
            &payload,
        );
        let (request, read) = read_request(&mut bytes.as_slice()).unwrap().unwrap();
        assert_eq!(request.id(), 7);
        assert_eq!(read, samples);
    }

    #[test]
    fn the_end_between_frames_is_no_error() {
        assert!(read_request(&mut [].as_slice()).unwrap().is_none());
    }

    #[test]
    fn an_end_inside_a_frame_is_truncated() {
        let bytes = frame(r#"{"type":"hello","id":1}"#, &[]);
        let cut = &bytes[..bytes.len() - 3];
        assert!(matches!(
            read_request(&mut &cut[..]),
            Err(FrameError::Truncated)
        ));
        assert!(matches!(
            read_request(&mut &bytes[..2]),
            Err(FrameError::Truncated)
        ));
    }

    #[test]
    fn oversize_lengths_are_refused_before_reading() {
        let bytes = (MAX_HEADER_BYTES as u32 + 1).to_le_bytes();
        assert!(matches!(
            read_request(&mut bytes.as_slice()),
            Err(FrameError::HeaderTooLarge(_))
        ));
        let bytes = frame(
            &format!(
                r#"{{"type":"recognize","id":1,"sample_rate":16000,"payload_bytes":{}}}"#,
                MAX_PAYLOAD_BYTES + 4
            ),
            &[],
        );
        assert!(matches!(
            read_request(&mut bytes.as_slice()),
            Err(FrameError::PayloadTooLarge(_))
        ));
    }

    #[test]
    fn a_payload_that_is_no_whole_number_of_samples_is_refused() {
        let bytes = frame(
            r#"{"type":"recognize","id":1,"sample_rate":16000,"payload_bytes":6}"#,
            &[0; 6],
        );
        assert!(matches!(
            read_request(&mut bytes.as_slice()),
            Err(FrameError::PayloadNotSamples(6))
        ));
    }

    #[test]
    fn an_unreadable_header_that_announces_a_payload_ends_the_stream() {
        let bytes = frame(
            r#"{"type":"recognize","id":1,"sample_rate":"x","payload_bytes":8}"#,
            &[0; 8],
        );
        assert!(matches!(
            read_request(&mut bytes.as_slice()),
            Err(FrameError::UnreadablePayloadHeader(_))
        ));
    }

    #[test]
    fn a_bad_header_keeps_the_next_frame_readable() {
        let mut bytes = frame(r#"{"type":"dance","id":4}"#, &[]);
        bytes.extend(frame(r#"{"type":"hello","id":5}"#, &[]));
        let mut reader = bytes.as_slice();
        match read_request(&mut reader) {
            Err(FrameError::BadJson { id, .. }) => assert_eq!(id, Some(4)),
            other => panic!("expected a bad header, got {other:?}"),
        }
        let (request, _) = read_request(&mut reader).unwrap().unwrap();
        assert_eq!(request, Request::Hello { id: 5 });
    }

    #[test]
    fn a_written_response_reads_back_with_its_samples() {
        let mut out = Vec::new();
        let response = Response::Audio {
            id: 9,
            sample_rate: 16000,
            payload_bytes: 8,
        };
        write_response(&mut out, &response, &[0.5, -0.5]).unwrap();
        let (read, samples) = read_response(&mut out.as_slice(), MAX_PAYLOAD_BYTES).unwrap();
        assert_eq!(read, response);
        assert_eq!(samples, [0.5, -0.5]);
        assert!(matches!(
            read_response(&mut out.as_slice(), 4),
            Err(FrameError::PayloadTooLarge(8))
        ));
        assert!(matches!(
            read_response(&mut [].as_slice(), MAX_PAYLOAD_BYTES),
            Err(FrameError::Ended)
        ));
    }

    #[test]
    fn a_response_round_trips() {
        let mut out = Vec::new();
        let response = Response::Audio {
            id: 3,
            sample_rate: 22050,
            payload_bytes: 4,
        };
        write_response(&mut out, &response, &[1.0]).unwrap();
        let length = u32::from_le_bytes(out[..4].try_into().unwrap()) as usize;
        let header: Response = serde_json::from_slice(&out[4..4 + length]).unwrap();
        assert_eq!(header, response);
        assert_eq!(&out[4 + length..], &1.0f32.to_le_bytes());
    }
}
