//! The book helper child and its parent side.
//!
//! A book's bytes are parsed, rendered and searched for diagrams only in a short-lived child: the
//! application's own executable started with [`BOOK_HELPER_ARG`] through the scoresheet's shared
//! launcher ([`run_helper_process`]): cleared environment, the memory cap [`BOOK_MEMORY_CAP_BYTES`]
//! applied before a byte of the request is read (Linux `RLIMIT_DATA`, Windows job object; macOS
//! relies on the deadline alone), core dumps off, the deadline [`HELPER_DEADLINE`] armed in the
//! child and the parent, bounded standard output, and the caller's cancellation, which kills and
//! reaps the child.
//!
//! Request: a mode byte, the mode's fields, then the file's length (u32) and bytes; integers little
//! endian. Answers:
//! * `info` → page count (u32), then per page its width and height in points (2 × f32).
//! * `page(n)` → JPEG length (u32) and bytes, then the diagram count (u8) and per diagram its box
//!   (4 × u16 in 0..=1000 page units), 64 square classes (u8 each, 0..=12, a8 first) and the
//!   lowest square confidence (f32).
//! * `region(n, box)` → 0 (no diagram) or 1 followed by one diagram as above.
//!
//! The parent trusts nothing of the answer: every length is bounded before allocation and every
//! field is checked ([`parse_page`], [`parse_region`], [`parse_info`]); a malformed answer fails
//! the whole call.

use std::{io::Read, io::Write, sync::Arc, time::Duration};

use hayro::{
    hayro_syntax::{page::Page, Pdf},
    RenderCache, RenderSettings,
};
use image::{DynamicImage, GrayImage, RgbImage};
use tokio_util::sync::CancellationToken;

use super::{
    detect::{find_board_in, find_boards, BoardBox, MAX_DIAGRAMS_PER_PAGE},
    recognize::{read_board_classes, Gray, Network},
    BookDiagram, PageBox, MAX_BOOK_BYTES, MAX_BOOK_PAGES, PAGE_UNITS,
};
use crate::coach::{
    scoresheet_pdf::{
        apply_child_limits, rasterize_page, read_bounded_bytes, run_helper_process,
        serve_helper_request, HelperCommandSpec, HelperFailure, HELPER_DEADLINE,
    },
    scoresheet_photo::{encode_rgb_jpeg_bounded, MAX_LONG_EDGE, MAX_OUTPUT_JPEG_BYTES},
};

/// Hidden exact-match argument that switches the binary into the book helper at the top of `main`.
pub(crate) const BOOK_HELPER_ARG: &str = "--internal-book-pdf";

/// The child's memory cap: the largest book plus room for parsing and one rendered page.
pub(crate) const BOOK_MEMORY_CAP_BYTES: usize = MAX_BOOK_BYTES + 512 * 1024 * 1024;

const MODE_INFO: u8 = 1;
const MODE_PAGE: u8 = 2;
const MODE_REGION: u8 = 3;

/// One diagram on the wire: box, 64 classes, confidence.
const DIAGRAM_WIRE_BYTES: usize = 4 * 2 + 64 + 4;
const MAX_CLASS: u8 = 12;

/// What the parent asks the child.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Request {
    Info,
    /// A 1-based page.
    Page(u32),
    /// A 1-based page and a box on it in page units.
    Region(u32, PageBox),
}

impl Request {
    fn header(&self, len: usize) -> Option<Vec<u8>> {
        let mut out = Vec::with_capacity(16);
        match self {
            Self::Info => out.push(MODE_INFO),
            Self::Page(page) => {
                out.push(MODE_PAGE);
                out.extend_from_slice(&page.to_le_bytes());
            }
            Self::Region(page, area) => {
                out.push(MODE_REGION);
                out.extend_from_slice(&page.to_le_bytes());
                for value in [area.x0, area.y0, area.x1, area.y1] {
                    out.extend_from_slice(&value.to_le_bytes());
                }
            }
        }
        out.extend_from_slice(&u32::try_from(len).ok()?.to_le_bytes());
        Some(out)
    }

    /// Longest answer this request may produce.
    fn max_answer_bytes(&self) -> usize {
        match self {
            Self::Info => 4 + MAX_BOOK_PAGES * 8,
            Self::Page(_) => {
                4 + MAX_OUTPUT_JPEG_BYTES + 1 + MAX_DIAGRAMS_PER_PAGE * DIAGRAM_WIRE_BYTES
            }
            Self::Region(..) => 1 + DIAGRAM_WIRE_BYTES,
        }
    }
}

// ---------------------------------------------------------------------------------------------
// Child side
// ---------------------------------------------------------------------------------------------

pub(crate) fn run_book_helper_stdio() -> i32 {
    let mut stdin = std::io::stdin().lock();
    let mut stdout = std::io::stdout().lock();
    serve_helper_request(
        || apply_child_limits(BOOK_MEMORY_CAP_BYTES, HELPER_DEADLINE),
        &mut stdin,
        &mut stdout,
        read_request,
        |(request, bytes)| answer(&request, bytes),
        |writer, answer: &Vec<u8>| {
            writer.write_all(answer)?;
            writer.flush()
        },
    )
}

fn read_u8<R: Read>(reader: &mut R) -> Result<u8, ()> {
    let mut buf = [0u8; 1];
    reader.read_exact(&mut buf).map_err(drop)?;
    Ok(buf[0])
}

fn read_u16<R: Read>(reader: &mut R) -> Result<u16, ()> {
    let mut buf = [0u8; 2];
    reader.read_exact(&mut buf).map_err(drop)?;
    Ok(u16::from_le_bytes(buf))
}

fn read_u32<R: Read>(reader: &mut R) -> Result<u32, ()> {
    let mut buf = [0u8; 4];
    reader.read_exact(&mut buf).map_err(drop)?;
    Ok(u32::from_le_bytes(buf))
}

fn read_request<R: Read>(reader: &mut R) -> Result<(Request, Vec<u8>), ()> {
    let request = match read_u8(reader)? {
        MODE_INFO => Request::Info,
        MODE_PAGE => Request::Page(read_u32(reader)?),
        MODE_REGION => {
            let page = read_u32(reader)?;
            let area = PageBox {
                x0: read_u16(reader)?,
                y0: read_u16(reader)?,
                x1: read_u16(reader)?,
                y1: read_u16(reader)?,
            };
            if !area.is_valid() {
                return Err(());
            }
            Request::Region(page, area)
        }
        _ => return Err(()),
    };
    Ok((request, read_bounded_bytes(reader, MAX_BOOK_BYTES)?))
}

/// The child's work for one request; `bytes` moves into the parser.
pub(crate) fn answer(request: &Request, bytes: Vec<u8>) -> Result<Vec<u8>, ()> {
    let pdf = Pdf::new(Arc::new(bytes)).map_err(drop)?;
    let pages = pdf.pages();
    if pages.is_empty() || pages.len() > MAX_BOOK_PAGES {
        return Err(());
    }
    match request {
        Request::Info => {
            let mut out = Vec::with_capacity(4 + pages.len() * 8);
            out.extend_from_slice(&u32::try_from(pages.len()).map_err(drop)?.to_le_bytes());
            for page in pages.iter() {
                let (width, height) = page.render_dimensions();
                if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
                    return Err(());
                }
                out.extend_from_slice(&width.to_le_bytes());
                out.extend_from_slice(&height.to_le_bytes());
            }
            Ok(out)
        }
        Request::Page(number) => {
            let page = page_at(pages, *number)?;
            let rgb = render(page)?;
            let gray = DynamicImage::ImageRgb8(rgb.clone()).into_luma8();
            let jpeg = encode_rgb_jpeg_bounded(&rgb, MAX_OUTPUT_JPEG_BYTES).map_err(drop)?;
            let network = Network::shipped().map_err(drop)?;
            let image = gray_view(&gray);
            let mut out = Vec::with_capacity(jpeg.len() + 256);
            out.extend_from_slice(&u32::try_from(jpeg.len()).map_err(drop)?.to_le_bytes());
            out.extend_from_slice(&jpeg);
            let boards = find_boards(&image);
            out.push(u8::try_from(boards.len()).map_err(drop)?);
            for board in boards {
                write_diagram(&mut out, &image, network, &board);
            }
            Ok(out)
        }
        Request::Region(number, area) => {
            let page = page_at(pages, *number)?;
            let gray = DynamicImage::ImageRgb8(render(page)?).into_luma8();
            let network = Network::shipped().map_err(drop)?;
            let image = gray_view(&gray);
            let scale_x = image.width as f64 / f64::from(PAGE_UNITS);
            let scale_y = image.height as f64 / f64::from(PAGE_UNITS);
            let found = find_board_in(
                &image,
                f64::from(area.x0) * scale_x,
                f64::from(area.y0) * scale_y,
                f64::from(area.x1) * scale_x,
                f64::from(area.y1) * scale_y,
            );
            let mut out = Vec::with_capacity(1 + DIAGRAM_WIRE_BYTES);
            match found {
                Some(board) => {
                    out.push(1);
                    write_diagram(&mut out, &image, network, &board);
                }
                None => out.push(0),
            }
            Ok(out)
        }
    }
}

fn page_at<'a>(pages: &'a [Page<'a>], number: u32) -> Result<&'a Page<'a>, ()> {
    let index = usize::try_from(number)
        .map_err(drop)?
        .checked_sub(1)
        .ok_or(())?;
    pages.get(index).ok_or(())
}

fn render(page: &Page<'_>) -> Result<RgbImage, ()> {
    rasterize_page(
        page,
        &RenderCache::new(),
        &RenderSettings::default(),
        MAX_LONG_EDGE,
    )
    .map_err(drop)
}

fn gray_view(gray: &GrayImage) -> Gray<'_> {
    Gray {
        width: gray.width() as usize,
        height: gray.height() as usize,
        pixels: gray.as_raw(),
    }
}

/// Page units of a pixel coordinate along an edge of `size` pixels, clamped to the page.
fn to_units(value: f64, size: usize) -> u16 {
    let units = (value / size as f64 * f64::from(PAGE_UNITS)).round();
    units.clamp(0.0, f64::from(PAGE_UNITS)) as u16
}

fn write_diagram(out: &mut Vec<u8>, image: &Gray<'_>, network: &Network, board: &BoardBox) {
    let (classes, confidence) =
        read_board_classes(network, image, board.x0, board.y0, board.x1, board.y1);
    let area = [
        to_units(board.x0, image.width),
        to_units(board.y0, image.height),
        to_units(board.x1, image.width),
        to_units(board.y1, image.height),
    ];
    for value in area {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out.extend_from_slice(&classes);
    out.extend_from_slice(&confidence.to_le_bytes());
}

// ---------------------------------------------------------------------------------------------
// Parent side
// ---------------------------------------------------------------------------------------------

/// The child's answer to a page request, validated.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RenderedBookPage {
    pub jpeg: Vec<u8>,
    pub diagrams: Vec<BookDiagram>,
}

/// Runs one request in the helper child. Must be called from a blocking worker.
pub(crate) fn run_request(
    spec: &HelperCommandSpec,
    request: &Request,
    bytes: Vec<u8>,
    deadline: Duration,
    cancellation: &CancellationToken,
) -> Result<Vec<u8>, HelperFailure> {
    if bytes.is_empty() || bytes.len() > MAX_BOOK_BYTES {
        return Err(HelperFailure::DecodeFailure);
    }
    let header = request
        .header(bytes.len())
        .ok_or(HelperFailure::DecodeFailure)?;
    run_helper_process(
        spec,
        header,
        bytes,
        deadline,
        request.max_answer_bytes(),
        cancellation,
    )
}

/// The production command of the helper child: this executable with [`BOOK_HELPER_ARG`].
pub(crate) fn helper_spec() -> Result<HelperCommandSpec, HelperFailure> {
    let exe = std::env::current_exe().map_err(|error| HelperFailure::SpawnFailed {
        stage: "current_exe",
        kind: Some(error.kind()),
    })?;
    Ok(HelperCommandSpec {
        exe,
        args: vec![BOOK_HELPER_ARG.to_owned()],
        extra_env: Vec::new(),
    })
}

struct Cursor<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Cursor<'a> {
    fn take(&mut self, len: usize) -> Result<&'a [u8], HelperFailure> {
        let end = self
            .at
            .checked_add(len)
            .ok_or(HelperFailure::MalformedOutput)?;
        let slice = self
            .bytes
            .get(self.at..end)
            .ok_or(HelperFailure::MalformedOutput)?;
        self.at = end;
        Ok(slice)
    }

    fn u8(&mut self) -> Result<u8, HelperFailure> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, HelperFailure> {
        let b = self.take(2)?;
        Ok(u16::from_le_bytes([b[0], b[1]]))
    }

    fn u32(&mut self) -> Result<u32, HelperFailure> {
        let b = self.take(4)?;
        Ok(u32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn f32(&mut self) -> Result<f32, HelperFailure> {
        let b = self.take(4)?;
        Ok(f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
    }

    fn finish(self) -> Result<(), HelperFailure> {
        if self.at == self.bytes.len() {
            Ok(())
        } else {
            Err(HelperFailure::MalformedOutput)
        }
    }
}

/// Page sizes in points, one per page.
pub(crate) fn parse_info(answer: &[u8]) -> Result<Vec<(f32, f32)>, HelperFailure> {
    let mut cursor = Cursor {
        bytes: answer,
        at: 0,
    };
    let count = usize::try_from(cursor.u32()?).map_err(|_| HelperFailure::MalformedOutput)?;
    if count == 0 || count > MAX_BOOK_PAGES {
        return Err(HelperFailure::MalformedOutput);
    }
    let mut sizes = Vec::with_capacity(count);
    for _ in 0..count {
        let (width, height) = (cursor.f32()?, cursor.f32()?);
        if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
            return Err(HelperFailure::MalformedOutput);
        }
        sizes.push((width, height));
    }
    cursor.finish()?;
    Ok(sizes)
}

fn parse_diagram(cursor: &mut Cursor<'_>) -> Result<BookDiagram, HelperFailure> {
    let area = PageBox {
        x0: cursor.u16()?,
        y0: cursor.u16()?,
        x1: cursor.u16()?,
        y1: cursor.u16()?,
    };
    if !area.is_valid() {
        return Err(HelperFailure::MalformedOutput);
    }
    let classes = cursor.take(64)?;
    if classes.iter().any(|class| *class > MAX_CLASS) {
        return Err(HelperFailure::MalformedOutput);
    }
    let confidence = cursor.f32()?;
    if !confidence.is_finite() || !(0.0..=1.0).contains(&confidence) {
        return Err(HelperFailure::MalformedOutput);
    }
    Ok(BookDiagram {
        area,
        placement: super::placement_of(classes),
        confidence,
    })
}

pub(crate) fn parse_page(answer: &[u8]) -> Result<RenderedBookPage, HelperFailure> {
    let mut cursor = Cursor {
        bytes: answer,
        at: 0,
    };
    let len = usize::try_from(cursor.u32()?).map_err(|_| HelperFailure::MalformedOutput)?;
    if len == 0 || len > MAX_OUTPUT_JPEG_BYTES {
        return Err(HelperFailure::MalformedOutput);
    }
    let jpeg = cursor.take(len)?.to_vec();
    let count = usize::from(cursor.u8()?);
    if count > MAX_DIAGRAMS_PER_PAGE {
        return Err(HelperFailure::MalformedOutput);
    }
    let mut diagrams = Vec::with_capacity(count);
    for _ in 0..count {
        diagrams.push(parse_diagram(&mut cursor)?);
    }
    cursor.finish()?;
    Ok(RenderedBookPage { jpeg, diagrams })
}

pub(crate) fn parse_region(answer: &[u8]) -> Result<Option<BookDiagram>, HelperFailure> {
    let mut cursor = Cursor {
        bytes: answer,
        at: 0,
    };
    let found = match cursor.u8()? {
        0 => None,
        1 => Some(parse_diagram(&mut cursor)?),
        _ => return Err(HelperFailure::MalformedOutput),
    };
    cursor.finish()?;
    Ok(found)
}

#[cfg(test)]
pub(crate) fn request_header_for_test(request: &Request, len: usize) -> Vec<u8> {
    request.header(len).expect("header")
}

#[cfg(test)]
pub(crate) fn read_request_for_test<R: Read>(reader: &mut R) -> Result<(Request, Vec<u8>), ()> {
    read_request(reader)
}
