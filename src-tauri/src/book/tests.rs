//! Book module tests: the placement field, the helper protocol in both directions, detection and
//! recognition on generated pages, a real helper child, and cancellation.

use std::time::Duration;

use image::{GrayImage, Luma, RgbImage};
use tokio_util::sync::CancellationToken;

use super::{
    detect::{find_board_in, find_boards, BoardBox, Integral, MAX_DIAGRAMS_PER_PAGE},
    helper::{self, Request},
    open_book, placement_of, read_book_info,
    recognize::{read_board_classes, BadWeights, Gray, Network},
    recognize_region, render_page, BookHelpers, PageBox, MAX_BOOK_PAGES,
};
use crate::{
    coach::{
        scoresheet_pdf::{
            test_pdf::PdfBuilder, tests::helper_spec, HelperFailure, HELPER_DEADLINE,
        },
        scoresheet_photo::{encode_rgb_jpeg_bounded, MAX_OUTPUT_JPEG_BYTES},
    },
    error::{Error, ErrorCategory},
    infra::path_authority::{PathAuthority, SharedPathAuthority},
};

// ---------------------------------------------------------------------------------------------
// Placement and boxes
// ---------------------------------------------------------------------------------------------

#[test]
fn placement_of_writes_the_fen_board_field_from_a8() {
    let mut classes = [0u8; 64];
    classes[4] = 12; // e8 black king
    classes[60] = 6; // e1 white king
    classes[52] = 1; // e2 white pawn
    classes[0] = 10; // a8 black rook
    assert_eq!(placement_of(&classes), "r3k3/8/8/8/8/8/4P3/4K3");
    assert_eq!(placement_of(&[0u8; 64]), "8/8/8/8/8/8/8/8");
}

#[test]
fn page_box_needs_ordered_corners_within_the_page() {
    let ok = PageBox {
        x0: 0,
        y0: 0,
        x1: 1000,
        y1: 1000,
    };
    assert!(ok.is_valid());
    for bad in [
        PageBox {
            x0: 10,
            y0: 0,
            x1: 10,
            y1: 5,
        },
        PageBox {
            x0: 0,
            y0: 9,
            x1: 5,
            y1: 3,
        },
        PageBox {
            x0: 0,
            y0: 0,
            x1: 1001,
            y1: 5,
        },
        PageBox {
            x0: 0,
            y0: 0,
            x1: 5,
            y1: 1001,
        },
    ] {
        assert!(!bad.is_valid(), "{bad:?}");
    }
}

// ---------------------------------------------------------------------------------------------
// Parent-side answer validation
// ---------------------------------------------------------------------------------------------

fn diagram_bytes(area: [u16; 4], classes: &[u8; 64], confidence: f32) -> Vec<u8> {
    let mut out = Vec::new();
    for value in area {
        out.extend_from_slice(&value.to_le_bytes());
    }
    out.extend_from_slice(classes);
    out.extend_from_slice(&confidence.to_le_bytes());
    out
}

fn page_answer(jpeg: &[u8], diagrams: &[Vec<u8>]) -> Vec<u8> {
    let mut out = Vec::new();
    out.extend_from_slice(&(jpeg.len() as u32).to_le_bytes());
    out.extend_from_slice(jpeg);
    out.push(diagrams.len() as u8);
    for diagram in diagrams {
        out.extend_from_slice(diagram);
    }
    out
}

#[test]
fn a_well_formed_page_answer_parses() {
    let mut classes = [0u8; 64];
    classes[4] = 12;
    classes[60] = 6;
    let answer = page_answer(
        b"jpeg",
        &[diagram_bytes([100, 200, 500, 600], &classes, 0.9)],
    );
    let page = helper::parse_page(&answer).unwrap();
    assert_eq!(page.jpeg, b"jpeg");
    assert_eq!(page.diagrams.len(), 1);
    assert_eq!(page.diagrams[0].placement, "4k3/8/8/8/8/8/8/4K3");
    assert_eq!(
        page.diagrams[0].area,
        PageBox {
            x0: 100,
            y0: 200,
            x1: 500,
            y1: 600
        }
    );
}

#[test]
fn malformed_page_answers_fail_the_whole_call() {
    let classes = [0u8; 64];
    let mut bad_class = classes;
    bad_class[7] = 13;
    let cases: Vec<(&str, Vec<u8>)> = vec![
        ("empty", Vec::new()),
        ("zero-length jpeg", page_answer(b"", &[])),
        (
            "box out of order",
            page_answer(b"j", &[diagram_bytes([500, 0, 100, 10], &classes, 0.5)]),
        ),
        (
            "box past the page",
            page_answer(b"j", &[diagram_bytes([0, 0, 1001, 10], &classes, 0.5)]),
        ),
        (
            "class 13",
            page_answer(b"j", &[diagram_bytes([0, 0, 10, 10], &bad_class, 0.5)]),
        ),
        (
            "NaN confidence",
            page_answer(b"j", &[diagram_bytes([0, 0, 10, 10], &classes, f32::NAN)]),
        ),
        (
            "confidence above 1",
            page_answer(b"j", &[diagram_bytes([0, 0, 10, 10], &classes, 1.5)]),
        ),
        ("63 squares", {
            let mut answer = page_answer(b"j", &[diagram_bytes([0, 0, 10, 10], &classes, 0.5)]);
            answer.truncate(answer.len() - 5);
            answer
        }),
        ("trailing byte", {
            let mut answer = page_answer(b"j", &[]);
            answer.push(0);
            answer
        }),
        (
            "jpeg longer than the cap",
            page_answer(&vec![0u8; MAX_OUTPUT_JPEG_BYTES + 1], &[]),
        ),
        ("too many diagrams", {
            let one = diagram_bytes([0, 0, 10, 10], &classes, 0.5);
            page_answer(b"j", &vec![one; MAX_DIAGRAMS_PER_PAGE + 1])
        }),
    ];
    for (name, answer) in cases {
        assert_eq!(
            helper::parse_page(&answer),
            Err(HelperFailure::MalformedOutput),
            "{name}"
        );
    }
}

#[test]
fn region_and_info_answers_are_checked() {
    let classes = [0u8; 64];
    assert_eq!(helper::parse_region(&[0]), Ok(None));
    let mut found = vec![1];
    found.extend(diagram_bytes([1, 2, 3, 4], &classes, 0.7));
    assert!(helper::parse_region(&found).unwrap().is_some());
    assert_eq!(
        helper::parse_region(&[2]),
        Err(HelperFailure::MalformedOutput)
    );
    assert_eq!(
        helper::parse_region(&[0, 0]),
        Err(HelperFailure::MalformedOutput)
    );

    let mut info = Vec::new();
    info.extend_from_slice(&2u32.to_le_bytes());
    for value in [595.0f32, 842.0, 595.0, 842.0] {
        info.extend_from_slice(&value.to_le_bytes());
    }
    assert_eq!(helper::parse_info(&info).unwrap().len(), 2);
    assert_eq!(
        helper::parse_info(&0u32.to_le_bytes()),
        Err(HelperFailure::MalformedOutput)
    );
    assert_eq!(
        helper::parse_info(&((MAX_BOOK_PAGES + 1) as u32).to_le_bytes()),
        Err(HelperFailure::MalformedOutput)
    );
    let mut negative = Vec::new();
    negative.extend_from_slice(&1u32.to_le_bytes());
    negative.extend_from_slice(&(-1.0f32).to_le_bytes());
    negative.extend_from_slice(&1.0f32.to_le_bytes());
    assert_eq!(
        helper::parse_info(&negative),
        Err(HelperFailure::MalformedOutput)
    );
    for (width, height) in [(f32::NAN, 1.0), (1.0, f32::INFINITY), (1.0, 0.0)] {
        let mut size = 1u32.to_le_bytes().to_vec();
        size.extend_from_slice(&width.to_le_bytes());
        size.extend_from_slice(&height.to_le_bytes());
        assert_eq!(
            helper::parse_info(&size),
            Err(HelperFailure::MalformedOutput),
            "{width} × {height}"
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Generated pages
// ---------------------------------------------------------------------------------------------

/// Draws a diagram: grey or hatched dark squares, a frame, and round "pieces" on some squares.
fn draw_board(page: &mut GrayImage, left: u32, top: u32, square: u32, hatched: bool, framed: bool) {
    for rank in 0..8 {
        for file in 0..8 {
            let dark = (rank + file) % 2 == 1;
            for y in 0..square {
                for x in 0..square {
                    let value = if !dark {
                        255
                    } else if hatched {
                        if (x + y) % 4 == 0 {
                            0
                        } else {
                            255
                        }
                    } else {
                        175
                    };
                    page.put_pixel(
                        left + file * square + x,
                        top + rank * square + y,
                        Luma([value]),
                    );
                }
            }
            if (rank * 3 + file * 5) % 7 == 0 {
                let (cx, cy) = (
                    left + file * square + square / 2,
                    top + rank * square + square / 2,
                );
                let radius = square / 3;
                for y in cy - radius..cy + radius {
                    for x in cx - radius..cx + radius {
                        let (dx, dy) = (x as i64 - cx as i64, y as i64 - cy as i64);
                        if dx * dx + dy * dy <= (radius * radius) as i64 {
                            page.put_pixel(x, y, Luma([20]));
                        }
                    }
                }
            }
        }
    }
    if framed {
        let side = 8 * square;
        for k in 1..4 {
            for i in 0..side + 2 * k {
                page.put_pixel(left - k + i, top - k, Luma([0]));
                page.put_pixel(left - k + i, top + side + k - 1, Luma([0]));
                page.put_pixel(left - k, top - k + i, Luma([0]));
                page.put_pixel(left + side + k - 1, top - k + i, Luma([0]));
            }
        }
    }
}

/// Lines of "words": short dark bars, like a page of text.
fn draw_text(page: &mut GrayImage, top: u32, lines: u32) {
    for line in 0..lines {
        let y0 = top + line * 22;
        let mut x = 60;
        while x < page.width() - 80 {
            let word = 20 + (x * 7 + line * 13) % 50;
            for y in y0..y0 + 11 {
                for dx in 0..word.min(page.width() - 60 - x) {
                    page.put_pixel(x + dx, y, Luma([30]));
                }
            }
            x += word + 9;
        }
    }
}

fn blank_page() -> GrayImage {
    GrayImage::from_pixel(1448, 2048, Luma([255]))
}

fn view(page: &GrayImage) -> Gray<'_> {
    Gray {
        width: page.width() as usize,
        height: page.height() as usize,
        pixels: page.as_raw(),
    }
}

fn close_to(board: &BoardBox, left: f64, top: f64, side: f64) -> bool {
    let tolerance = side / 40.0;
    (board.x0 - left).abs() <= tolerance
        && (board.y0 - top).abs() <= tolerance
        && (board.x1 - (left + side)).abs() <= tolerance
        && (board.y1 - (top + side)).abs() <= tolerance
}

#[test]
fn detection_finds_framed_unframed_grey_and_hatched_boards_among_text() {
    let mut page = blank_page();
    draw_text(&mut page, 80, 8);
    draw_board(&mut page, 200, 320, 55, false, true);
    draw_text(&mut page, 800, 6);
    draw_board(&mut page, 760, 960, 60, true, false);
    draw_text(&mut page, 1500, 10);
    let boards = find_boards(&view(&page));
    assert_eq!(boards.len(), 2, "{boards:?}");
    assert!(close_to(&boards[0], 200.0, 320.0, 440.0), "{:?}", boards[0]);
    assert!(close_to(&boards[1], 760.0, 960.0, 480.0), "{:?}", boards[1]);
}

#[test]
fn a_page_of_text_has_no_diagrams() {
    let mut page = blank_page();
    draw_text(&mut page, 80, 80);
    assert!(find_boards(&view(&page)).is_empty());
    assert!(find_boards(&view(&blank_page())).is_empty());
}

#[test]
fn a_box_around_a_board_finds_it_and_a_box_of_text_or_paper_finds_nothing() {
    let mut page = blank_page();
    draw_text(&mut page, 80, 8);
    draw_board(&mut page, 300, 400, 50, false, false);
    let found = find_board_in(&view(&page), 260.0, 360.0, 760.0, 860.0).expect("board in box");
    assert!(close_to(&found, 300.0, 400.0, 400.0), "{found:?}");
    assert_eq!(find_board_in(&view(&page), 60.0, 80.0, 700.0, 260.0), None);
    assert_eq!(
        find_board_in(&view(&page), 900.0, 1200.0, 1400.0, 1700.0),
        None
    );
}

#[test]
fn boards_flush_with_the_page_edges_are_found() {
    let mut page = blank_page();
    draw_board(&mut page, 0, 0, 50, false, false);
    draw_board(&mut page, 1448 - 400, 2048 - 400, 50, false, false);
    let boards = find_boards(&view(&page));
    assert_eq!(boards.len(), 2, "{boards:?}");
    assert!(close_to(&boards[0], 0.0, 0.0, 400.0), "{:?}", boards[0]);
    assert!(
        close_to(&boards[1], 1048.0, 1648.0, 400.0),
        "{:?}",
        boards[1]
    );
}

#[test]
fn a_box_narrower_than_the_smallest_board_finds_nothing() {
    // A board of the smallest side (96 px) is found in a box a little wider than it, and not in
    // one a pixel narrower, though the search could still fit it there.
    let mut page = blank_page();
    draw_board(&mut page, 300, 400, 12, false, false);
    let found = find_board_in(&view(&page), 298.0, 398.0, 398.0, 498.0).expect("board in box");
    assert!(close_to(&found, 300.0, 400.0, 96.0), "{found:?}");
    assert_eq!(
        find_board_in(&view(&page), 300.0, 400.0, 395.0, 495.0),
        None
    );
}

#[test]
fn the_ink_of_an_empty_box_is_zero() {
    let mut page = blank_page();
    draw_board(&mut page, 300, 400, 50, false, false);
    let integral = Integral::new(&view(&page));
    assert!(integral.mean(300.0, 400.0, 700.0, 800.0) > 0.0);
    assert_eq!(integral.mean(500.0, 400.0, 500.0, 800.0), 0.0);
    assert_eq!(integral.mean(300.0, 600.0, 700.0, 600.0), 0.0);
    assert_eq!(integral.mean(2000.0, 400.0, 2600.0, 800.0), 0.0);
}

// ---------------------------------------------------------------------------------------------
// The network
// ---------------------------------------------------------------------------------------------

#[test]
fn the_shipped_weights_parse_and_damaged_weights_are_refused() {
    assert!(Network::shipped().is_ok());
    let shipped = include_bytes!("../../assets/diagram-model.bin");
    assert!(Network::parse(shipped).is_ok());
    assert_eq!(
        Network::parse(&shipped[..shipped.len() - 4]).err(),
        Some(BadWeights)
    );
    let mut longer = shipped.to_vec();
    longer.extend_from_slice(&[0, 0, 0, 0]);
    assert_eq!(Network::parse(&longer).err(), Some(BadWeights));
    assert_eq!(Network::parse(b"CRDM").err(), Some(BadWeights));
    let mut wrong_version = shipped.to_vec();
    wrong_version[4..8].copy_from_slice(&2u32.to_le_bytes());
    assert_eq!(Network::parse(&wrong_version).err(), Some(BadWeights));
    let mut wrong_magic = shipped.to_vec();
    wrong_magic[0] = b'X';
    assert_eq!(Network::parse(&wrong_magic).err(), Some(BadWeights));
    let mut not_finite = shipped.to_vec();
    not_finite[8..12].copy_from_slice(&f32::NAN.to_le_bytes());
    assert_eq!(Network::parse(&not_finite).err(), Some(BadWeights));
}

#[test]
fn reading_a_board_answers_64_classes_and_a_confidence() {
    let mut page = blank_page();
    draw_board(&mut page, 300, 400, 50, false, false);
    let network = Network::shipped().unwrap();
    let (classes, confidence) =
        read_board_classes(network, &view(&page), 300.0, 400.0, 700.0, 800.0);
    assert!(classes.iter().all(|class| *class <= 12));
    assert!(confidence.is_finite() && (0.0..=1.0).contains(&confidence));
}

/// The 64 squares of a FEN board field from a8, a space for an empty square.
fn squares_of(placement: &str) -> Vec<char> {
    placement
        .chars()
        .filter(|c| *c != '/')
        .flat_map(|c| match c.to_digit(10) {
            Some(empty) => vec![' '; empty as usize],
            None => vec![c],
        })
        .collect()
}

/// Diagrams the model never saw, one per training piece set, on pages of the size a book page
/// renders at (`scripts/diagram-model/fixture_sheets.py`): found by the detector and read by the
/// shipped network. The bar is 99 % of the squares and 90 % of the diagrams without an error.
#[test]
fn unseen_printed_diagrams_are_found_and_read() {
    let expected: Vec<(&str, &str)> = include_str!("fixtures/expected.txt")
        .lines()
        .map(|line| line.split_once(' ').expect("set and placement"))
        .collect();
    let sheets: [&[u8]; 3] = [
        include_bytes!("fixtures/sheet-1.png"),
        include_bytes!("fixtures/sheet-2.png"),
        include_bytes!("fixtures/sheet-3.png"),
    ];
    let network = Network::shipped().unwrap();
    let mut read = Vec::new();
    for sheet in sheets {
        let page = image::load_from_memory(sheet).unwrap().to_luma8();
        let row_height = f64::from(page.height()) / 3.0;
        let mut boards = find_boards(&view(&page));
        // Reading order: the sheet's three rows top to bottom, each left to right.
        boards.sort_by(|a, b| {
            let row = |board: &BoardBox| (((board.y0 + board.y1) / 2.0) / row_height).floor();
            row(a).total_cmp(&row(b)).then(a.x0.total_cmp(&b.x0))
        });
        for board in boards {
            let (classes, _) = read_board_classes(
                network,
                &view(&page),
                board.x0,
                board.y0,
                board.x1,
                board.y1,
            );
            read.push(placement_of(&classes));
        }
    }
    assert_eq!(
        read.len(),
        expected.len(),
        "every diagram is found once: {read:?}"
    );
    let mut right_squares = 0;
    let mut right_diagrams = 0;
    let mut misread = Vec::new();
    for ((set, want), got) in expected.iter().zip(&read) {
        let right = squares_of(want)
            .iter()
            .zip(squares_of(got))
            .filter(|(a, b)| **a == *b)
            .count();
        right_squares += right;
        if right == 64 {
            right_diagrams += 1;
        } else {
            misread.push(format!("{set}: {want} read as {got}"));
        }
    }
    let total = expected.len();
    assert!(
        right_squares * 100 >= total * 64 * 99,
        "{right_squares} of {} squares; {misread:#?}",
        total * 64
    );
    assert!(
        right_diagrams * 10 >= total * 9,
        "{right_diagrams} of {total} diagrams; {misread:#?}"
    );
}

/// The book page of the e2e spec as a real PDF (`scripts/diagram-model/fixture_page.py`): the
/// child renders it, finds its one diagram and reads it exactly.
#[test]
fn a_book_page_pdf_reads_its_diagram_exactly() {
    let pdf = include_bytes!("fixtures/book-page.pdf").to_vec();
    let page = helper::parse_page(&helper::answer(&Request::Page(1), pdf).unwrap()).unwrap();
    assert_eq!(page.diagrams.len(), 1, "{:?}", page.diagrams);
    assert_eq!(
        page.diagrams[0].placement,
        "r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N2N2/PP2BPPP/R2QKB1R"
    );
}

// ---------------------------------------------------------------------------------------------
// The child's work and a real child
// ---------------------------------------------------------------------------------------------

/// A one-page PDF of `width × height` points that draws `jpeg` over the whole page.
fn image_page_pdf(jpeg: &[u8], pixels: (u32, u32), points: (f32, f32)) -> Vec<u8> {
    let mut builder = PdfBuilder::new();
    let catalog = builder.add_object(b"<< /Type /Catalog /Pages 2 0 R >>".to_vec());
    builder.add_object(b"<< /Type /Pages /Kids [5 0 R] /Count 1 >>".to_vec());
    let mut image = format!(
        "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
        pixels.0,
        pixels.1,
        jpeg.len()
    )
    .into_bytes();
    image.extend_from_slice(jpeg);
    image.extend_from_slice(b"\nendstream");
    builder.add_object(image);
    let content = format!("q {} 0 0 {} 0 0 cm /Im0 Do Q", points.0, points.1);
    builder.add_object(
        format!(
            "<< /Length {} >>\nstream\n{content}\nendstream",
            content.len()
        )
        .into_bytes(),
    );
    builder.add_object(
        format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Resources << /XObject << /Im0 3 0 R >> >> /Contents 4 0 R >>",
            points.0, points.1
        )
        .into_bytes(),
    );
    builder.finish(catalog, None)
}

fn page_with_a_board_pdf() -> Vec<u8> {
    let mut page = blank_page();
    draw_text(&mut page, 80, 8);
    draw_board(&mut page, 300, 500, 60, true, true);
    let rgb = RgbImage::from_fn(page.width(), page.height(), |x, y| {
        let value = page.get_pixel(x, y).0[0];
        image::Rgb([value, value, value])
    });
    let jpeg = encode_rgb_jpeg_bounded(&rgb, 8 * 1024 * 1024).unwrap();
    image_page_pdf(&jpeg, (page.width(), page.height()), (595.0, 842.0))
}

#[test]
fn the_child_answers_info_pages_and_regions_and_refuses_pages_outside_the_book() {
    let pdf = page_with_a_board_pdf();
    let info = helper::parse_info(&helper::answer(&Request::Info, pdf.clone()).unwrap()).unwrap();
    assert_eq!(info.len(), 1);
    assert!((info[0].0 / info[0].1 - 595.0 / 842.0).abs() < 1e-3);

    let page =
        helper::parse_page(&helper::answer(&Request::Page(1), pdf.clone()).unwrap()).unwrap();
    assert_eq!(page.diagrams.len(), 1, "{:?}", page.diagrams);
    let area = page.diagrams[0].area;
    // The board spans 300..780 × 500..980 of a 1448 × 2048 picture.
    assert!((i32::from(area.x0) - 207).abs() <= 6, "{area:?}");
    assert!((i32::from(area.y0) - 244).abs() <= 6, "{area:?}");

    let inside = PageBox {
        x0: 180,
        y0: 220,
        x1: 560,
        y1: 500,
    };
    let region =
        helper::parse_region(&helper::answer(&Request::Region(1, inside), pdf.clone()).unwrap())
            .unwrap();
    assert!(region.is_some());
    let text = PageBox {
        x0: 30,
        y0: 30,
        x1: 900,
        y1: 120,
    };
    let none =
        helper::parse_region(&helper::answer(&Request::Region(1, text), pdf.clone()).unwrap())
            .unwrap();
    assert!(none.is_none());

    assert!(helper::answer(&Request::Page(0), pdf.clone()).is_err());
    assert!(helper::answer(&Request::Page(2), pdf.clone()).is_err());
    assert!(helper::answer(&Request::Info, b"not a pdf".to_vec()).is_err());
}

// ---------------------------------------------------------------------------------------------
// The command layer: picker, grant, promotion, stored handle, page and box
// ---------------------------------------------------------------------------------------------

struct Library {
    dir: tempfile::TempDir,
    authority: SharedPathAuthority,
    helpers: BookHelpers,
}

fn library() -> Library {
    let dir = tempfile::tempdir().unwrap();
    let authority = SharedPathAuthority::installed(
        PathAuthority::open(dir.path().join("registry.json"), vec![]).unwrap(),
    );
    Library {
        dir,
        authority,
        helpers: BookHelpers::default(),
    }
}

impl Library {
    fn write(&self, name: &str, bytes: &[u8]) -> std::path::PathBuf {
        let path = self.dir.path().join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    async fn open(&self, path: std::path::PathBuf) -> Result<super::BookInfo, Error> {
        open_book(
            &self.helpers,
            self.authority.clone(),
            move || Some(Ok(path)),
            helper_spec("book"),
            CancellationToken::new(),
        )
        .await
    }

    fn dialog_grants(&self) -> usize {
        self.authority
            .with_mut(|authority| authority.dialog_grant_count())
            .unwrap()
    }
}

/// Opening reads the book in the helper and promotes the grant; the stored handle then answers
/// the same title (a stem with dots kept whole), its pages and a drawn box. Out-of-range pages and
/// invalid boxes are refused before the helper runs.
#[tokio::test]
async fn an_opened_book_reads_again_from_its_handle_pages_and_boxes() {
    let library = library();
    let path = library.write("Vol.2 Endgames.pdf", &page_with_a_board_pdf());
    let opened = library.open(path).await.unwrap();
    assert_eq!(opened.title, "Vol.2 Endgames");
    assert_eq!(opened.page_ratios.len(), 1);
    assert_eq!(library.dialog_grants(), 0, "the promotion took the grant");

    let spec = || helper_spec("book");
    let token = CancellationToken::new;
    let again = read_book_info(
        &library.helpers,
        library.authority.clone(),
        opened.handle.clone(),
        spec(),
        token(),
    )
    .await
    .unwrap();
    assert_eq!(again.title, "Vol.2 Endgames");
    assert_eq!(again.page_ratios, opened.page_ratios);

    let page = render_page(
        &library.helpers,
        library.authority.clone(),
        opened.handle.clone(),
        1,
        spec(),
        token(),
    )
    .await
    .unwrap();
    assert!(page.picture.starts_with("data:image/jpeg;base64,"));
    assert_eq!(page.diagrams.len(), 1);

    let inside = PageBox {
        x0: 180,
        y0: 220,
        x1: 560,
        y1: 500,
    };
    let region = recognize_region(
        &library.helpers,
        library.authority.clone(),
        opened.handle.clone(),
        1,
        inside,
        spec(),
        token(),
    )
    .await
    .unwrap();
    assert!(matches!(region, super::RegionReading::Diagram { .. }));

    for page in [0, MAX_BOOK_PAGES as u32 + 1] {
        let refused = render_page(
            &library.helpers,
            library.authority.clone(),
            opened.handle.clone(),
            page,
            spec(),
            token(),
        )
        .await;
        assert!(
            matches!(refused, Err(Error::InvalidInput(_))),
            "{page}: {refused:?}"
        );
    }
    let reversed = PageBox {
        x0: 500,
        y0: 220,
        x1: 180,
        y1: 500,
    };
    let refused = recognize_region(
        &library.helpers,
        library.authority.clone(),
        opened.handle.clone(),
        1,
        reversed,
        spec(),
        token(),
    )
    .await;
    assert!(
        matches!(refused, Err(Error::InvalidInput(_))),
        "{refused:?}"
    );
}

/// A file that is no PDF fails as an unreadable book and leaves no grant behind; a dismissed
/// picker and a cancelled call are cancellations.
#[tokio::test]
async fn a_failed_or_dismissed_open_leaves_nothing_behind() {
    let library = library();
    let path = library.write("notes.pdf", b"not a pdf at all");
    assert!(matches!(
        library.open(path).await,
        Err(Error::UnreadableBook)
    ));
    assert_eq!(
        library.dialog_grants(),
        0,
        "the failed open revoked its grant"
    );

    let dismissed = open_book(
        &library.helpers,
        library.authority.clone(),
        || None,
        helper_spec("book"),
        CancellationToken::new(),
    )
    .await;
    assert!(
        matches!(dismissed, Err(Error::Cancellation)),
        "{dismissed:?}"
    );

    // Cancelling ends the wait for a picker that stays open; nothing is granted.
    let cancelled = CancellationToken::new();
    let path = library.write("book.pdf", &page_with_a_board_pdf());
    let cancel = cancelled.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(50)).await;
        cancel.cancel();
    });
    let started = std::time::Instant::now();
    let stopped = open_book(
        &library.helpers,
        library.authority.clone(),
        move || {
            std::thread::sleep(Duration::from_secs(2));
            Some(Ok(path))
        },
        helper_spec("book"),
        cancelled,
    )
    .await;
    assert!(matches!(stopped, Err(Error::Cancellation)), "{stopped:?}");
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "the picker wait itself was cancelled"
    );
    assert_eq!(library.dialog_grants(), 0);
}

/// A stored book whose file is gone or replaced answers the error class the panel turns into
/// "Open again…", never "could not be read".
#[tokio::test]
async fn a_moved_or_replaced_book_is_missing_or_a_conflict() {
    let library = library();
    let path = library.write("book.pdf", &page_with_a_board_pdf());
    let opened = library.open(path.clone()).await.unwrap();

    // Replaced: a new file renamed over the book. Both exist at once, so the new one is another
    // file object (deleting and writing again may get the freed inode back, f-20261208-09).
    let replacement = library.write("replacement.pdf", &page_with_a_board_pdf());
    std::fs::rename(&replacement, &path).unwrap();
    let replaced = read_book_info(
        &library.helpers,
        library.authority.clone(),
        opened.handle.clone(),
        helper_spec("book"),
        CancellationToken::new(),
    )
    .await;
    assert!(
        replaced.as_ref().is_err_and(|error| matches!(
            error.category(),
            ErrorCategory::MissingResource | ErrorCategory::Conflict
        )),
        "{replaced:?}"
    );

    std::fs::remove_file(&path).unwrap();
    let missing = render_page(
        &library.helpers,
        library.authority.clone(),
        opened.handle,
        1,
        helper_spec("book"),
        CancellationToken::new(),
    )
    .await;
    assert!(
        missing.as_ref().is_err_and(|error| matches!(
            error.category(),
            ErrorCategory::MissingResource | ErrorCategory::Conflict
        )),
        "{missing:?}"
    );
}

#[test]
fn a_real_helper_child_reads_the_book() {
    let pdf = page_with_a_board_pdf();
    let answer = helper::run_request(
        &helper_spec("book"),
        &Request::Info,
        pdf,
        HELPER_DEADLINE,
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(helper::parse_info(&answer).unwrap().len(), 1);
}

#[test]
fn an_empty_book_is_refused_before_a_child_starts() {
    let result = helper::run_request(
        &helper_spec("hang"),
        &Request::Info,
        Vec::new(),
        HELPER_DEADLINE,
        &CancellationToken::new(),
    );
    assert_eq!(result, Err(HelperFailure::DecodeFailure));
}

#[test]
fn a_cancelled_request_kills_the_child() {
    let token = CancellationToken::new();
    let cancel = token.clone();
    let stopper = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        cancel.cancel();
    });
    let started = std::time::Instant::now();
    let result = helper::run_request(
        &helper_spec("hang"),
        &Request::Info,
        b"%PDF-1.4".to_vec(),
        HELPER_DEADLINE,
        &token,
    );
    stopper.join().unwrap();
    assert_eq!(result, Err(HelperFailure::Cancelled));
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[test]
fn a_cancelled_helper_call_is_a_cancellation_not_a_parse_failure() {
    assert!(matches!(
        super::map_helper_failure(HelperFailure::Cancelled),
        crate::error::Error::Cancellation
    ));
    assert!(matches!(
        super::map_helper_failure(HelperFailure::Deadline),
        crate::error::Error::UnreadableBook
    ));
}

#[test]
fn the_dispatch_names_the_book_helper_exactly() {
    let source = include_str!("../coach/scoresheet_pdf.rs");
    assert!(source.contains("arg == OsStr::new(crate::book::helper::BOOK_HELPER_ARG)"));
    assert_eq!(helper::BOOK_HELPER_ARG, "--internal-book-pdf");
}

#[test]
fn requests_round_trip_through_the_childs_reader() {
    let area = PageBox {
        x0: 1,
        y0: 2,
        x1: 300,
        y1: 400,
    };
    for request in [Request::Info, Request::Page(7), Request::Region(3, area)] {
        let bytes = b"%PDF-1.4 body".to_vec();
        let mut wire = helper::request_header_for_test(&request, bytes.len());
        wire.extend_from_slice(&bytes);
        let (read, body) = helper::read_request_for_test(&mut wire.as_slice()).unwrap();
        assert_eq!(read, request);
        assert_eq!(body, bytes);
    }
    let bad_box = PageBox {
        x0: 5,
        y0: 2,
        x1: 5,
        y1: 400,
    };
    let mut wire = helper::request_header_for_test(&Request::Region(1, bad_box), 1);
    wire.push(b'x');
    assert!(helper::read_request_for_test(&mut wire.as_slice()).is_err());
}
