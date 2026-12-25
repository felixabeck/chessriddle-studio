//! Book module tests: the placement field, the helper protocol in both directions, detection and
//! recognition on generated pages, a real helper child, and cancellation.

use std::time::Duration;

use image::{GrayImage, Luma, RgbImage};
use tokio_util::sync::CancellationToken;

use super::{
    detect::{find_board_in, find_boards, BoardBox, Integral, MAX_DIAGRAMS_PER_PAGE},
    helper::{self, Request},
    open_book, placement_of, read_book_info, read_contents,
    recognize::{read_board_classes, tile, BadWeights, Gray, Network, TILE},
    recognize_region, render_page, render_sharp_page, search_book, BookHelpers, PageBox,
    MAX_BOOK_PAGES,
};
use crate::{
    coach::{
        pdf_text::tests::placed_lines,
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

fn data_url_bytes(url: &str) -> Vec<u8> {
    use base64::Engine as _;
    let data = url.strip_prefix("data:image/jpeg;base64,").expect("jpeg");
    base64::engine::general_purpose::STANDARD
        .decode(data)
        .expect("base64")
}

fn long_edge_of(jpeg: &[u8]) -> u32 {
    let picture = image::load_from_memory(jpeg).expect("picture");
    picture.width().max(picture.height())
}

#[test]
fn a_sharp_page_is_its_jpeg_alone_and_bounded() {
    assert_eq!(
        helper::parse_sharp(&page_answer(b"jpeg", &[])[..8]),
        Ok(b"jpeg".to_vec())
    );
    let mut trailing = page_answer(b"jpeg", &[]);
    trailing.truncate(8);
    trailing.push(0);
    let oversized = (helper::MAX_SHARP_JPEG_BYTES as u32 + 1).to_le_bytes();
    for answer in [&trailing[..], &oversized[..], &[0, 0, 0, 0][..], &[]] {
        assert_eq!(
            helper::parse_sharp(answer),
            Err(HelperFailure::MalformedOutput)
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

/// Tones of the generated pages: a grey dark square, a piece and a word.
const DARK_SQUARE: u8 = 175;
const PIECE: u8 = 20;
const WORD: u8 = 30;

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
                        DARK_SQUARE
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
                            page.put_pixel(x, y, Luma([PIECE]));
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
                    page.put_pixel(x + dx, y, Luma([WORD]));
                }
            }
            x += word + 9;
        }
    }
}

fn blank_page() -> GrayImage {
    GrayImage::from_pixel(1448, 2048, Luma([255]))
}

/// The page with its white turned to the grey `tone` wherever `tinted` holds; ink darkens with it,
/// as on tinted paper.
fn with_tint(page: &GrayImage, tone: u8, tinted: impl Fn(u32, u32) -> bool) -> GrayImage {
    GrayImage::from_fn(page.width(), page.height(), |x, y| {
        let value = page.get_pixel(x, y).0[0];
        if !tinted(x, y) {
            return Luma([value]);
        }
        Luma([(u32::from(value) * u32::from(tone) / 255) as u8])
    })
}

fn on_paper(page: &GrayImage, paper: u8) -> GrayImage {
    with_tint(page, paper, |_, _| true)
}

/// The page with the light squares of the board of `draw_board` at `(left, top)` printed in colour
/// (`#f0d9b5` is the grey 219).
fn with_coloured_squares(page: &GrayImage, left: u32, top: u32, square: u32) -> GrayImage {
    with_tint(page, 219, |x, y| {
        let inside = |at: u32, start: u32| (start..start + 8 * square).contains(&at);
        inside(x, left)
            && inside(y, top)
            && ((x - left) / square + (y - top) / square).is_multiple_of(2)
    })
}

/// Grey values of paper from white to a strong cream.
const PAPERS: [u8; 4] = [255, 240, 226, 210];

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
    let coloured = with_coloured_squares(&with_coloured_squares(&page, 200, 320, 55), 760, 960, 60);
    let pages = PAPERS
        .map(|paper| (paper, on_paper(&page, paper)))
        .into_iter()
        .chain([(219, coloured)]);
    for (light, page) in pages {
        let boards = find_boards(&view(&page));
        assert_eq!(boards.len(), 2, "{light}: {boards:?}");
        assert!(
            close_to(&boards[0], 200.0, 320.0, 440.0),
            "{light}: {:?}",
            boards[0]
        );
        assert!(
            close_to(&boards[1], 760.0, 960.0, 480.0),
            "{light}: {:?}",
            boards[1]
        );
        for board in &boards {
            let expected = f64::from(light) / 255.0;
            assert!((board.light - expected).abs() < 0.01, "{light}: {board:?}");
        }
    }
}

/// A scan of a cream sheet that leaves more white margin than sheet: both boards are found, the
/// small one too, though the sheet as a whole is one shaded area.
#[test]
fn boards_on_a_tinted_sheet_inside_a_white_margin_are_found() {
    let mut page = blank_page();
    draw_board(&mut page, 400, 400, 55, false, true);
    draw_board(&mut page, 500, 1000, 30, true, false);
    let page = with_tint(&page, 215, |x, y| {
        (200..1200).contains(&x) && (200..1614).contains(&y)
    });
    let boards = find_boards(&view(&page));
    assert_eq!(boards.len(), 2, "{boards:?}");
    assert!(close_to(&boards[0], 400.0, 400.0, 440.0), "{:?}", boards[0]);
    assert!(
        close_to(&boards[1], 500.0, 1000.0, 240.0),
        "{:?}",
        boards[1]
    );
}

/// A large dark picture on a white page is not the page's paper.
#[test]
fn a_board_below_a_large_dark_panel_is_found() {
    let mut page = blank_page();
    draw_board(&mut page, 400, 1200, 55, false, false);
    let page = with_tint(&page, 120, |x, y| {
        (100..1348).contains(&x) && (100..900).contains(&y)
    });
    let boards = find_boards(&view(&page));
    assert_eq!(boards.len(), 1, "{boards:?}");
    assert!(
        close_to(&boards[0], 400.0, 1200.0, 440.0),
        "{:?}",
        boards[0]
    );
}

/// Off-white paper with scan noise: many of its pixels are darker than paper on a white page.
#[test]
fn a_board_on_noisy_off_white_paper_is_found() {
    let mut page = blank_page();
    draw_board(&mut page, 400, 400, 55, false, true);
    let mut page = on_paper(&page, 240);
    for (index, pixel) in page.pixels_mut().enumerate() {
        let noise = (index * 7919 % 101 % 17) as i16 - 8;
        pixel.0[0] = (i16::from(pixel.0[0]) + noise).clamp(0, 255) as u8;
    }
    let boards = find_boards(&view(&page));
    assert_eq!(boards.len(), 1, "{boards:?}");
    assert!(close_to(&boards[0], 400.0, 400.0, 440.0), "{:?}", boards[0]);
}

/// Pale dark squares count by their share of the light level, on white and on tinted paper: the
/// grey 234 is 0.08 darker than white and, printed on paper of 200, only 0.067 darker than it.
#[test]
fn a_pale_board_is_found_on_tinted_paper_as_on_white() {
    let mut page = blank_page();
    draw_board(&mut page, 300, 400, 50, false, false);
    for pixel in page.pixels_mut().filter(|pixel| pixel.0[0] == DARK_SQUARE) {
        pixel.0[0] = 234;
    }
    // Without its pieces only the pale squares carry the contrast.
    for pixel in page.pixels_mut().filter(|pixel| pixel.0[0] == PIECE) {
        pixel.0[0] = 255;
    }
    for paper in [255, 200] {
        let found = find_board_in(&view(&on_paper(&page, paper)), 260.0, 360.0, 760.0, 860.0);
        assert!(
            found.is_some_and(|board| close_to(&board, 300.0, 400.0, 400.0)),
            "{paper}: {found:?}"
        );
    }
}

/// Bars of grey text are plain enough to look like a tint; the lighter cells beside them are not
/// blank squares of that tint.
#[test]
fn a_box_of_grey_text_has_no_board() {
    let mut page = blank_page();
    draw_text(&mut page, 80, 8);
    for ink in [140, 160, 180, 200] {
        let mut page = page.clone();
        for pixel in page.pixels_mut().filter(|pixel| pixel.0[0] == WORD) {
            pixel.0[0] = ink;
        }
        assert_eq!(
            find_board_in(&view(&page), 60.0, 80.0, 700.0, 260.0),
            None,
            "text of grey {ink}"
        );
    }
}

/// A grid whose only plain light squares are solid black has no light level: it is not a board.
#[test]
fn solid_black_squares_are_no_light_level() {
    let page = GrayImage::from_fn(400, 400, |x, y| {
        let (file, rank) = (x / 50, y / 50);
        let solid = (file + rank) % 2 == 1 || rank < 2 || (rank == 2 && file < 3);
        Luma([if solid || y % 2 == 0 { 0 } else { 255 }])
    });
    assert_eq!(find_board_in(&view(&page), 0.0, 0.0, 400.0, 400.0), None);
}

#[test]
fn a_page_of_text_has_no_diagrams() {
    let mut page = blank_page();
    draw_text(&mut page, 80, 80);
    for paper in PAPERS {
        assert!(
            find_boards(&view(&on_paper(&page, paper))).is_empty(),
            "text on {paper}"
        );
        assert!(
            find_boards(&view(&on_paper(&blank_page(), paper))).is_empty(),
            "blank {paper}"
        );
    }
}

#[test]
fn a_box_around_a_board_finds_it_and_a_box_of_text_or_paper_finds_nothing() {
    let mut page = blank_page();
    draw_text(&mut page, 80, 8);
    draw_board(&mut page, 300, 400, 50, false, false);
    let coloured = with_coloured_squares(&page, 300, 400, 50);
    let pages = PAPERS
        .map(|paper| (format!("paper {paper}"), on_paper(&page, paper)))
        .into_iter()
        .chain([("coloured board on white".to_owned(), coloured)]);
    for (name, page) in pages {
        let page = view(&page);
        for (x0, y0, x1, y1) in [(260.0, 360.0, 760.0, 860.0), (300.0, 400.0, 700.0, 800.0)] {
            let found = find_board_in(&page, x0, y0, x1, y1)
                .unwrap_or_else(|| panic!("{name}: no board in the box from {x0}"));
            assert!(close_to(&found, 300.0, 400.0, 400.0), "{name}: {found:?}");
        }
        assert_eq!(
            find_board_in(&page, 60.0, 80.0, 700.0, 260.0),
            None,
            "{name}: text"
        );
        assert_eq!(
            find_board_in(&page, 900.0, 1200.0, 1400.0, 1700.0),
            None,
            "{name}: paper"
        );
    }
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

/// The recogniser sees a tinted board as the white one it was trained on.
#[test]
fn a_tile_is_stretched_to_the_boards_light_level() {
    let pixels = [51, 102, 204, 255].map(|value| [value; TILE]).concat();
    let image = Gray {
        width: TILE,
        height: 4,
        pixels: &pixels,
    };
    let read = tile(&image, 0.8, 0.0, 0.0, TILE as f64, 4.0);
    for (row, want) in [(0, 0.25f32), (8, 0.5), (16, 1.0), (24, 1.0)] {
        for value in &read[row * TILE..(row + 8) * TILE] {
            assert!((value - want).abs() < 1e-6, "row {row}: {value}");
        }
    }
}

#[test]
fn reading_a_board_answers_64_classes_and_a_confidence() {
    let mut page = blank_page();
    draw_board(&mut page, 300, 400, 50, false, false);
    let network = Network::shipped().unwrap();
    let board = BoardBox {
        x0: 300.0,
        y0: 400.0,
        x1: 700.0,
        y1: 800.0,
        light: 1.0,
    };
    let (classes, confidence) = read_board_classes(network, &view(&page), &board);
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
    assert_sheets_are_read(&unseen_sheets(), 90);
}

#[test]
fn unseen_diagrams_on_tinted_paper_are_found_and_read() {
    assert_sheets_are_read(&unseen_sheets().map(|sheet| on_paper(&sheet, 210)), 90);
}

/// The boards alone printed in colour on white paper, light and dark squares in a tone of their own.
/// Their grid can land a pixel beside the one found on white, because the whole board is shaded and
/// not only its dark squares, and a pixel can cost one square: hence the lower bar for diagrams
/// without an error.
#[test]
fn unseen_diagrams_printed_in_colour_are_found_and_read() {
    let pages = unseen_sheets().map(|sheet| {
        let boards = find_boards(&view(&sheet));
        boards.iter().fold(sheet, |page, board| {
            let is_square = |x: u32, y: u32, dark: bool| {
                let on_board = |at: u32, start: f64, end: f64| {
                    ((f64::from(at) + 0.5 - start) / (end - start) * 8.0).floor()
                };
                let file = on_board(x, board.x0, board.x1);
                let rank = on_board(y, board.y0, board.y1);
                (0.0..8.0).contains(&file)
                    && (0.0..8.0).contains(&rank)
                    && ((file + rank) % 2.0 == 1.0) == dark
            };
            let page = with_tint(&page, 219, |x, y| is_square(x, y, false));
            with_tint(&page, 195, |x, y| is_square(x, y, true))
        })
    });
    assert_sheets_are_read(&pages, 80);
}

fn unseen_sheets() -> [GrayImage; 3] {
    let sheets: [&[u8]; 3] = [
        include_bytes!("fixtures/sheet-1.png"),
        include_bytes!("fixtures/sheet-2.png"),
        include_bytes!("fixtures/sheet-3.png"),
    ];
    sheets.map(|sheet| image::load_from_memory(sheet).unwrap().to_luma8())
}

/// Every diagram of the sheets is found once, 99 % of the squares are read right, and at least
/// `whole_percent` of the diagrams have no error.
fn assert_sheets_are_read(pages: &[GrayImage; 3], whole_percent: usize) {
    let expected: Vec<(&str, &str)> = include_str!("fixtures/expected.txt")
        .lines()
        .map(|line| line.split_once(' ').expect("set and placement"))
        .collect();
    let network = Network::shipped().unwrap();
    let mut read = Vec::new();
    for page in pages {
        let row_height = f64::from(page.height()) / 3.0;
        let mut boards = find_boards(&view(page));
        // Reading order: the sheet's three rows top to bottom, each left to right.
        boards.sort_by(|a, b| {
            let row = |board: &BoardBox| (((board.y0 + board.y1) / 2.0) / row_height).floor();
            row(a).total_cmp(&row(b)).then(a.x0.total_cmp(&b.x0))
        });
        for board in boards {
            let (classes, _) = read_board_classes(network, &view(page), &board);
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
        right_diagrams * 100 >= total * whole_percent,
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
    scanned_pdf(&page)
}

/// A book of one page that is a picture of `page`, as a scan is.
fn scanned_pdf(page: &GrayImage) -> Vec<u8> {
    let rgb = RgbImage::from_fn(page.width(), page.height(), |x, y| {
        let value = page.get_pixel(x, y).0[0];
        image::Rgb([value, value, value])
    });
    let jpeg = encode_rgb_jpeg_bounded(&rgb, 8 * 1024 * 1024).unwrap();
    image_page_pdf(&jpeg, (page.width(), page.height()), (595.0, 842.0))
}

/// The e2e book page scanned on cream paper: the page and a box drawn around its diagram both read
/// the position exactly, and the picture shown keeps the paper's tone.
#[test]
fn a_scan_on_tinted_paper_reads_its_diagram_exactly() {
    let pdf = include_bytes!("fixtures/book-page.pdf").to_vec();
    let white = helper::parse_page(&helper::answer(&Request::Page(1), pdf).unwrap()).unwrap();
    let page = image::load_from_memory(&white.jpeg).unwrap().to_luma8();
    let scan = scanned_pdf(&on_paper(&page, 215));

    let read =
        helper::parse_page(&helper::answer(&Request::Page(1), scan.clone()).unwrap()).unwrap();
    assert_eq!(read.diagrams.len(), 1, "{:?}", read.diagrams);
    assert_eq!(read.diagrams[0].placement, white.diagrams[0].placement);
    let shown = image::load_from_memory(&read.jpeg).unwrap().to_luma8();
    assert!(shown.get_pixel(5, 5).0[0].abs_diff(215) <= 3);

    let area = read.diagrams[0].area;
    let region = helper::answer(&Request::Region(1, area), scan).unwrap();
    let region = helper::parse_region(&region).unwrap().expect("a board");
    assert_eq!(region.placement, white.diagrams[0].placement);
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

    let sharp = render_sharp_page(
        &library.helpers,
        library.authority.clone(),
        opened.handle.clone(),
        1,
        spec(),
        token(),
    )
    .await
    .unwrap();
    assert_eq!(
        long_edge_of(&data_url_bytes(&sharp)),
        helper::SHARP_LONG_EDGE
    );
    assert_eq!(long_edge_of(&data_url_bytes(&page.picture)), 2_048);

    for page in [0, MAX_BOOK_PAGES as u32 + 1] {
        let refused = render_sharp_page(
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
    for request in [
        Request::Info,
        Request::Page(7),
        Request::Sharp(9),
        Request::Contents,
        Request::Search("f\u{fc}r die".into(), 12),
        Request::Region(3, area),
    ] {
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
    let mut short = helper::request_header_for_test(&Request::Search("x".into(), 1), 1);
    short.push(b'x');
    let mut not_text = helper::request_header_for_test(&Request::Search("ab".into(), 1), 1);
    // After the mode, the page and the query's length.
    not_text[1 + 4 + 2] = 0xFF;
    not_text.push(b'x');
    for wire in [short, not_text] {
        assert!(helper::read_request_for_test(&mut wire.as_slice()).is_err());
    }
}

// ---------------------------------------------------------------------------------------------
// Contents and search
// ---------------------------------------------------------------------------------------------

/// A text page of `lines`, each at its baseline (PDF points from the bottom) in 12 pt Helvetica.
fn text_content(lines: &[(f32, &str)]) -> Vec<u8> {
    let placed: Vec<_> = lines
        .iter()
        .map(|&(y, text)| (100.0, f64::from(y), text))
        .collect();
    placed_lines(12, &placed).into_bytes()
}

/// A 600 x 800 pt book with a page per entry and, if asked, an outline over its first two pages.
fn text_book(pages: &[Vec<u8>], outline: bool) -> Vec<u8> {
    let mut builder = PdfBuilder::new();
    let outline_root = 4 + 2 * pages.len();
    let outlines = if outline {
        format!(" /Outlines {outline_root} 0 R")
    } else {
        String::new()
    };
    builder.add_object(format!("<< /Type /Catalog /Pages 2 0 R{outlines} >>").into_bytes());
    let kids: Vec<String> = (0..pages.len())
        .map(|index| format!("{} 0 R", 5 + 2 * index))
        .collect();
    builder.add_object(
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            pages.len()
        )
        .into_bytes(),
    );
    builder.add_object(
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding << /Type /Encoding /BaseEncoding /WinAnsiEncoding /Differences [1 /fi] >> >>".to_vec(),
    );
    for (index, content) in pages.iter().enumerate() {
        let mut stream = format!("<< /Length {} >>\nstream\n", content.len()).into_bytes();
        stream.extend_from_slice(content);
        stream.extend_from_slice(b"\nendstream");
        builder.add_object(stream);
        builder.add_object(
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents {} 0 R >>",
                4 + 2 * index
            )
            .into_bytes(),
        );
    }
    if outline {
        let (chapter, section) = (outline_root + 1, outline_root + 2);
        builder.add_object(
            format!("<< /Type /Outlines /First {chapter} 0 R /Last {chapter} 0 R /Count 1 >>")
                .into_bytes(),
        );
        builder.add_object(
            format!("<< /Title (Rook endings) /Parent {outline_root} 0 R /Dest [5 0 R /Fit] /First {section} 0 R /Last {section} 0 R /Count 1 >>")
                .into_bytes(),
        );
        builder.add_object(
            format!("<< /Title (Lucena) /Parent {chapter} 0 R /Dest [7 0 R /Fit] >>").into_bytes(),
        );
    }
    builder.finish(1, None)
}

fn found(pdf: &[u8], query: &str) -> super::BookSearch {
    found_from(pdf, query, 1)
}

fn found_from(pdf: &[u8], query: &str, page: u32) -> super::BookSearch {
    let query = super::search::checked_query(query).expect("query");
    let answer = helper::answer(&Request::Search(query, page), pdf.to_vec()).unwrap();
    helper::parse_search(&answer).unwrap()
}

#[test]
fn the_contents_name_their_levels_and_one_based_pages() {
    let pages = [
        text_content(&[(700.0, "one")]),
        text_content(&[(700.0, "two")]),
    ];
    let read = |pdf| helper::parse_contents(&helper::answer(&Request::Contents, pdf).unwrap());
    let entry = |level, page, title: &str| super::BookContentsEntry {
        level,
        page,
        title: title.into(),
    };
    assert_eq!(
        read(text_book(&pages, true)).unwrap(),
        [entry(1, 1, "Rook endings"), entry(2, 2, "Lucena")]
    );
    assert_eq!(read(text_book(&pages, false)).unwrap(), []);
}

#[test]
fn a_search_finds_text_across_cases_lines_hyphens_and_ligatures() {
    let pdf = text_book(
        &[
            text_content(&[
                (700.0, "The Lucena  position"),
                (686.0, "wins with the rook end-"),
                (672.0, "game technique. King-"),
                (658.0, "side play and the \\001nal"),
                (644.0, "check"),
            ]),
            text_content(&[(700.0, "LUCENA again")]),
        ],
        false,
    );
    let pages = |query: &str| -> Vec<u32> {
        let found = found(&pdf, query);
        assert!(found.has_text && !found.more);
        found.hits.iter().map(|hit| hit.page).collect()
    };
    assert_eq!(pages("lucena"), [1, 2]);
    assert_eq!(pages("  Lucena \n position "), [1]);
    // Over a line's end: as one space, and with or without the hyphen printed there.
    assert_eq!(pages("position wins"), [1]);
    assert_eq!(pages("endgame"), [1]);
    assert_eq!(pages("end-game"), [1]);
    assert_eq!(pages("king-side"), [1]);
    assert_eq!(pages("final check"), [1]);
    assert_eq!(pages("philidor"), [] as [u32; 0]);

    // The boxes lie on the words, one per line: 100 pt of 600 from the left, 100 pt of 800 down.
    let one = &found(&pdf, "The Lucena").hits[0].areas;
    assert_eq!(one.len(), 1);
    assert!((i32::from(one[0].x0) - 167).abs() <= 2, "{one:?}");
    assert!(one[0].y0 < 125 && one[0].y1 > 125, "{one:?}");
    assert!(one[0].x1 > 230 && one[0].x1 < 330, "{one:?}");
    let two = &found(&pdf, "endgame").hits[0].areas;
    assert_eq!(two.len(), 2);
    assert!(two[0].y0 < two[1].y0 && two[0].x0 > two[1].x0, "{two:?}");
}

#[test]
fn a_search_typed_on_a_keyboard_finds_the_printed_signs() {
    // Printed: Queen’s Gambit, Grünfeld, Réti, Caro–Kann, 1–0.
    let pdf = text_book(
        &[text_content(&[
            (700.0, "The Queen\\222s Gambit and the Gr\\374nfeld"),
            (686.0, "R\\351ti\\222s plan: 1.e4 c6 is the Caro\\226Kann"),
            (672.0, "after 12.Nf3+ e5 White won \\(1\\2260\\)"),
            (658.0, "10. 0\\2260 is one of two only moves"),
            (644.0, "the \\221 bishop \\222 pair"),
        ])],
        false,
    );
    let hits = |query: &str| found(&pdf, query).hits.len();
    for query in [
        "Queen's Gambit",
        "queens gambit",
        "Queen\u{2019}s Gambit",
        "Grunfeld",
        "Gr\u{fc}nfeld",
        "Gru\u{308}nfeld",
        "Reti",
        "Caro-Kann",
        "caro kann",
        // Signs carry meaning, so they count as written; dashes are alike.
        "0-0",
        "1.e4",
        "Nf3+",
        "(1-0)",
        "Reti's plan: 1.e4",
        // Single quotes that stand apart leave one space.
        "the bishop pair",
    ] {
        assert_eq!(hits(query), 1, "{query:?}");
    }
    for query in [
        "1.d4",
        "1/e4",
        "Nf3#",
        "philidor",
        "O-O",
        "''",
        "' \u{2019}",
    ] {
        assert_eq!(hits(query), 0, "{query:?}");
    }
    // The box covers the printed word: "Queen’s Gambit" starts after "The ".
    let areas = &found(&pdf, "queens gambit").hits[0].areas;
    assert_eq!(areas.len(), 1);
    assert!(areas[0].x0 > 190 && areas[0].x1 < 370, "{areas:?}");
}

#[test]
fn a_cut_search_goes_on_from_the_page_it_was_asked_from() {
    let line = "rook ".repeat(10);
    let many: Vec<(f32, &str)> = (0..15)
        .map(|i| (700.0 - 14.0 * i as f32, line.as_str()))
        .collect();
    let pdf = text_book(
        &[
            text_content(&many),
            text_content(&many),
            text_content(&[(700.0, "rook and pawn")]),
        ],
        false,
    );
    let pages = |search: &super::BookSearch| {
        let mut pages: Vec<u32> = search.hits.iter().map(|hit| hit.page).collect();
        pages.dedup();
        pages
    };
    let cut = found_from(&pdf, "rook", 3);
    assert!(cut.more);
    assert_eq!(cut.hits.len(), super::search::MAX_HITS);
    assert_eq!(pages(&cut), [3, 1, 2]);
    assert_eq!(pages(&found_from(&pdf, "rook", 2)), [2, 3, 1]);
    // Nothing left out: in page order, wherever the search started.
    let whole = text_book(
        &[
            text_content(&[(700.0, "rook")]),
            text_content(&[(700.0, "rook")]),
        ],
        false,
    );
    let all = found_from(&whole, "rook", 2);
    assert_eq!((pages(&all), all.more), (vec![1, 2], false));
    for outside in [0, 3] {
        let request = Request::Search("rook".into(), outside);
        assert!(helper::answer(&request, whole.clone()).is_err());
    }
}

#[test]
fn a_search_counts_the_pages_it_could_not_read_but_not_blank_ones() {
    use crate::coach::pdf_text::tests::{test_pdf, TestPage};
    let mut pages = vec![TestPage::Lines(&["A rook"])];
    pages.extend((0..9).map(|_| TestPage::Picture));
    let half_scan = found(&test_pdf(&pages, &[], false), "rook");
    assert!(half_scan.has_text);
    assert_eq!((half_scan.hits.len(), half_scan.unsearched_pages), (1, 9));
    let damaged = [
        TestPage::Lines(&["A rook"]),
        TestPage::Blank,
        TestPage::Damaged,
    ];
    assert_eq!(
        found(&test_pdf(&damaged, &[], false), "rook").unsearched_pages,
        1
    );
    let blank = [
        TestPage::Lines(&["A rook"]),
        TestPage::Blank,
        TestPage::Lines(&["mate"]),
    ];
    assert_eq!(
        found(&test_pdf(&blank, &[], false), "rook").unsearched_pages,
        0
    );
    // Also after the cut: the picture page follows more hits than are answered.
    let line = "rook ".repeat(10);
    let lines = [line.as_str(); 21];
    let cut = found(
        &test_pdf(&[TestPage::Lines(&lines), TestPage::Picture], &[], false),
        "rook",
    );
    assert_eq!((cut.more, cut.unsearched_pages), (true, 1));
}

#[test]
fn a_search_finds_a_heading_printed_filled_and_outlined_or_twice() {
    let pdf = text_book(
        &[
            b"BT /F1 18 Tf 2 Tr 100 700 Td (King safety) Tj ET".to_vec(),
            b"BT /F1 12 Tf 100 700 Td (King safety) Tj ET \
              BT /F1 12 Tf 100.3 700 Td (King safety) Tj ET"
                .to_vec(),
        ],
        false,
    );
    let pages: Vec<u32> = found(&pdf, "safety")
        .hits
        .iter()
        .map(|hit| hit.page)
        .collect();
    assert_eq!(pages, [1, 2]);
    // The doubled letters are gone.
    assert!(found(&pdf, "ssaaffeettyy").hits.is_empty());
}

#[test]
fn a_search_reads_a_page_set_in_columns_one_column_after_the_other() {
    let left = [
        "The defender gives up the rook end-",
        "game once the king is cut off. Lucena",
        "position is the name of the winning",
        "method, which every player of rook",
        "endings learns before anything else.",
        "White builds a bridge.",
    ];
    let right = [
        "black king stands in front of the pawn",
        "and the side to move decides whether",
        "the draw is held. Philidor showed how",
        "to keep the rook on the sixth rank until",
        "the pawn has moved, and only then to",
        "check from behind.",
    ];
    let heading = "Chapter seven: rook endings with one pawn that every club player should know";
    // The columns share their baselines, or the right one stands half a line lower.
    for lower in [0.0, 7.0] {
        let mut lines = vec![(50.0, 740.0, heading)];
        for (index, (left, right)) in left.into_iter().zip(right).enumerate() {
            let y = 700.0 - 14.0 * index as f64;
            lines.push((50.0, y, left));
            lines.push((320.0, y - lower, right));
        }
        let pdf = text_book(&[placed_lines(12, &lines).into_bytes()], false);
        let areas = |query: &str| -> Vec<Vec<super::PageBox>> {
            let hits = found(&pdf, query).hits;
            hits.into_iter().map(|hit| hit.areas).collect()
        };
        let divided = areas("endgame");
        assert_eq!(divided.len(), 1, "{lower}");
        // Two boxes, both in the left half of the page.
        assert_eq!(divided[0].len(), 2, "{lower}");
        assert!(divided[0].iter().all(|area| area.x1 < 500), "{divided:?}");
        assert_eq!(areas("Lucena position").len(), 1, "{lower}");
        assert_eq!(areas("whether the draw").len(), 1, "{lower}");
        // The heading comes first, then the left column, then the right one.
        assert_eq!(areas("should know the defender").len(), 1, "{lower}");
        assert_eq!(areas("a bridge. black king").len(), 1, "{lower}");
        // Nothing runs across the gap.
        assert!(areas("end-black").is_empty(), "{lower}");
        assert!(areas("Lucena and the side").is_empty(), "{lower}");
    }
}

#[test]
fn a_search_is_cut_at_its_bound_and_says_so() {
    let line = "rook ".repeat(10);
    let lines: Vec<(f32, &str)> = (0..20)
        .map(|i| (700.0 - 14.0 * i as f32, line.as_str()))
        .collect();
    let full = text_book(&[text_content(&lines)], false);
    let exact = found(&full, "rook");
    assert_eq!(
        (exact.hits.len(), exact.more),
        (super::search::MAX_HITS, false)
    );
    let over = text_book(
        &[text_content(&lines), text_content(&[(700.0, "rook")])],
        false,
    );
    let cut = found(&over, "rook");
    assert_eq!((cut.hits.len(), cut.more), (super::search::MAX_HITS, true));
}

#[test]
fn a_scanned_book_has_no_text_to_search() {
    let scanned = found(&page_with_a_board_pdf(), "rook");
    assert!(!scanned.has_text && scanned.hits.is_empty());
}

#[test]
fn a_search_in_a_book_of_which_no_page_decodes_fails_instead_of_calling_it_a_scan() {
    use crate::coach::pdf_text::tests::{test_pdf, TestPage};
    let damaged = test_pdf(&[TestPage::Damaged, TestPage::Damaged], &[], false);
    assert!(helper::answer(&Request::Info, damaged.clone()).is_ok());
    assert!(helper::answer(&Request::Search("rook".into(), 1), damaged).is_err());
    let partly = test_pdf(
        &[TestPage::Lines(&["A rook"]), TestPage::Damaged],
        &[],
        false,
    );
    assert_eq!(found(&partly, "rook").hits.len(), 1);
}

#[test]
fn a_query_needs_two_to_a_hundred_characters() {
    let checked = super::search::checked_query;
    assert_eq!(checked(" a "), None);
    assert_eq!(checked(" a  b "), Some("a b".into()));
    assert!(checked(&"x".repeat(100)).is_some());
    assert_eq!(checked(&"x".repeat(101)), None);
}

#[test]
fn malformed_contents_and_search_answers_fail_the_whole_call() {
    let entry = |level: u8, page: u32, title: &[u8]| {
        let mut out = 1u32.to_le_bytes().to_vec();
        out.push(level);
        out.extend_from_slice(&page.to_le_bytes());
        out.extend_from_slice(&(title.len() as u32).to_le_bytes());
        out.extend_from_slice(title);
        out
    };
    assert!(helper::parse_contents(&entry(1, 1, b"ok")).is_ok());
    let mut trailing = entry(1, 1, b"ok");
    trailing.push(0);
    for answer in [
        entry(0, 1, b"level"),
        entry(4, 1, b"level"),
        entry(1, 0, b"page"),
        entry(1, MAX_BOOK_PAGES as u32 + 1, b"page"),
        entry(1, 1, &[0xFF]),
        2_001u32.to_le_bytes().to_vec(),
        trailing,
        Vec::new(),
    ] {
        assert_eq!(
            helper::parse_contents(&answer),
            Err(HelperFailure::MalformedOutput)
        );
    }
    let hits = |more: u8, page: u32, area: [u16; 4]| {
        let mut out = vec![more, 1, 0, 0, 0, 0];
        out.extend_from_slice(&1u32.to_le_bytes());
        out.extend_from_slice(&page.to_le_bytes());
        out.push(1);
        for value in area {
            out.extend_from_slice(&value.to_le_bytes());
        }
        out
    };
    assert!(helper::parse_search(&hits(1, 1, [1, 2, 3, 4])).is_ok());
    let mut too_many_pages = hits(1, 1, [1, 2, 3, 4]);
    too_many_pages[2..6].copy_from_slice(&(MAX_BOOK_PAGES as u32 + 1).to_le_bytes());
    for answer in [
        too_many_pages,
        hits(2, 1, [1, 2, 3, 4]),
        hits(0, 0, [1, 2, 3, 4]),
        hits(0, 1, [3, 2, 1, 4]),
        vec![0, 1, 0, 0, 0, 0, 201, 0, 0, 0],
        Vec::new(),
    ] {
        assert_eq!(
            helper::parse_search(&answer),
            Err(HelperFailure::MalformedOutput)
        );
    }
}

#[tokio::test]
async fn an_opened_book_answers_its_contents_and_a_search_through_its_handle() {
    let library = library();
    let pages = [
        text_content(&[(700.0, "Lucena")]),
        text_content(&[(700.0, "two")]),
    ];
    let path = library.write("text.pdf", &text_book(&pages, true));
    let opened = library.open(path).await.unwrap();
    let spec = || helper_spec("book");
    let contents = read_contents(
        &library.helpers,
        library.authority.clone(),
        opened.handle.clone(),
        spec(),
        CancellationToken::new(),
    )
    .await
    .unwrap();
    assert_eq!(contents.len(), 2);
    let search = |query: &'static str, from: u32| {
        search_book(
            &library.helpers,
            library.authority.clone(),
            opened.handle.clone(),
            query,
            from,
            spec(),
            CancellationToken::new(),
        )
    };
    assert_eq!(search("lucena", 2).await.unwrap().hits.len(), 1);
    for (query, from) in [("x", 1), ("lucena", 0)] {
        let refused = search(query, from).await;
        assert!(
            matches!(refused, Err(Error::InvalidInput(_))),
            "{refused:?}"
        );
    }
}
