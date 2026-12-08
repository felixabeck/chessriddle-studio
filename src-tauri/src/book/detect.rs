//! Finding printed chess diagrams on a rendered book page.
//!
//! A printed diagram is a square of 8×8 squares whose dark squares are shaded (grey or hatched),
//! often inside a frame. Detection works on the page's grey raster in two steps:
//!
//! 1. Candidates: the page is reduced to coarse cells; a cell is "shaded" when enough of its
//!    pixels are not white. Dark squares touch each other at their corners, so a board becomes one
//!    8-connected group of shaded cells whose bounding box is about square. Text lines form flat
//!    groups and are dropped by size and shape.
//! 2. Grid fit: inside each candidate, the 8×8 grid that makes the squares of the dark colour
//!    (a8 light, so the top-left square is light whichever side is at the bottom) darker than the
//!    light ones by the largest margin is searched over position and size. A candidate whose best
//!    contrast stays below [`MIN_CONTRAST`] is not a board.
//!
//! Runs only inside the book helper child, on pixels of an untrusted page; every loop is bounded by
//! the page size, which the renderer bounds to 2048 px on the long edge.

use super::recognize::Gray;

/// Most diagrams answered for one page.
pub(crate) const MAX_DIAGRAMS_PER_PAGE: usize = 12;
/// Side of one coarse cell in pixels.
const COARSE: usize = 6;
/// A pixel at or above this grey value is paper.
const PAPER: u8 = 236;
/// A coarse cell is shaded when at least this share of its pixels is not paper.
const SHADED_SHARE: f64 = 0.18;
/// Smallest board side in pixels (a 2048 px page shows boards of 250–700 px).
const MIN_SIDE: usize = 96;
/// Candidate boxes must be this close to square (shorter / longer side).
const MIN_SQUARENESS: f64 = 0.75;
/// The grid fit keeps a board only when dark squares are darker than light ones by this mean
/// ink share (0..=1).
pub(crate) const MIN_CONTRAST: f64 = 0.07;
/// How much of a square is measured by the grid fit; the edge left out keeps frame lines and the
/// neighbour's hatching out, while a grid off by more than that loses contrast at once.
const CENTRE_SHARE: f64 = 0.85;
/// The grid fit tries board sides from this share of a candidate's shorter side upwards, so a board
/// whose group took in nearby text or printed coordinates is still found inside it.
const MIN_SIDE_SHARE: f64 = 0.3;

/// A board's 8×8 squares in page pixels: `[x0, x1) × [y0, y1)`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct BoardBox {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
}

/// Prefix sums of ink (255 − grey) for constant-time box means.
pub(super) struct Integral {
    width: usize,
    sums: Vec<f64>,
}

impl Integral {
    pub(super) fn new(image: &Gray<'_>) -> Self {
        let width = image.width + 1;
        let mut sums = vec![0.0f64; width * (image.height + 1)];
        for y in 0..image.height {
            let mut row = 0.0f64;
            for x in 0..image.width {
                row += f64::from(255 - image.pixels[y * image.width + x]) / 255.0;
                sums[(y + 1) * width + x + 1] = sums[y * width + x + 1] + row;
            }
        }
        Self { width, sums }
    }

    /// Mean ink of the pixel box `[x0,x1) × [y0,y1)` (clamped to the image), 0..=1.
    pub(super) fn mean(&self, x0: f64, y0: f64, x1: f64, y1: f64) -> f64 {
        let height = self.sums.len() / self.width - 1;
        let clamp_x = |v: f64| (v.round().max(0.0) as usize).min(self.width - 1);
        let clamp_y = |v: f64| (v.round().max(0.0) as usize).min(height);
        let (ax, bx, ay, by) = (clamp_x(x0), clamp_x(x1), clamp_y(y0), clamp_y(y1));
        if bx <= ax || by <= ay {
            return 0.0;
        }
        let at = |x: usize, y: usize| self.sums[y * self.width + x];
        (at(bx, by) - at(ax, by) - at(bx, ay) + at(ax, ay)) / ((bx - ax) * (by - ay)) as f64
    }
}

/// Ranks and files that must each show their dark squares darker than their light ones.
const MIN_AGREEING_LINES: usize = 6;
/// A light square is blank paper below this mean ink.
const BLANK_INK: f64 = 0.04;
/// Light squares that must be blank: 16 of 32 are empty even in the opening position, while text
/// leaves ink in nearly every cell.
const MIN_BLANK_LIGHT_SQUARES: usize = 10;

/// Mean ink of the dark-colour squares minus that of the light-colour squares for the grid with its
/// top-left corner at `(x, y)` and square side `cell`, or `None` when fewer than
/// [`MIN_AGREEING_LINES`] ranks or files agree. Pieces move single squares either way; text, whose
/// gaps alternate by chance, disagrees in about half its lines.
fn contrast(integral: &Integral, x: f64, y: f64, cell: f64) -> Option<f64> {
    let inset = cell * (1.0 - CENTRE_SHARE) / 2.0;
    let mut by_rank = [0.0f64; 8];
    let mut by_file = [0.0f64; 8];
    let mut blank_light = 0usize;
    // Rank and file are the square's coordinates on the grid, not only indices into the sums.
    #[allow(clippy::needless_range_loop)]
    for rank in 0..8 {
        for file in 0..8 {
            let left = x + file as f64 * cell + inset;
            let top = y + rank as f64 * cell + inset;
            let ink = integral.mean(
                left,
                top,
                left + cell - 2.0 * inset,
                top + cell - 2.0 * inset,
            );
            let dark = (file + rank) % 2 == 1;
            if !dark && ink < BLANK_INK {
                blank_light += 1;
            }
            let signed = if dark { ink } else { -ink };
            by_rank[rank] += signed;
            by_file[file] += signed;
        }
    }
    let agreeing = |lines: &[f64; 8]| lines.iter().filter(|value| **value > 0.0).count();
    if blank_light < MIN_BLANK_LIGHT_SQUARES
        || agreeing(&by_rank) < MIN_AGREEING_LINES
        || agreeing(&by_file) < MIN_AGREEING_LINES
    {
        return None;
    }
    Some(by_rank.iter().sum::<f64>() / 32.0)
}

/// The best 8×8 grid inside the pixel box `[x0,x1) × [y0,y1)`, if its contrast reaches
/// [`MIN_CONTRAST`]. The grid's side is searched from [`MIN_SIDE_SHARE`] (at least [`MIN_SIDE`])
/// to 102 % of the box's shorter side.
fn fit_grid(
    integral: &Integral,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    min_side_share: f64,
) -> Option<(BoardBox, f64)> {
    let span = (x1 - x0).min(y1 - y0);
    if span < MIN_SIDE as f64 {
        return None;
    }
    let mut best: Option<(BoardBox, f64)> = None;
    let consider = |best: &mut Option<(BoardBox, f64)>, x: f64, y: f64, side: f64| {
        let Some(score) = contrast(integral, x, y, side / 8.0) else {
            return;
        };
        if best.as_ref().is_none_or(|(_, s)| score > *s) {
            *best = Some((
                BoardBox {
                    x0: x,
                    y0: y,
                    x1: x + side,
                    y1: y + side,
                },
                score,
            ));
        }
    };
    // Coarse search over sizes and positions, then a fine search around the best.
    let coarse_step = (span / 120.0).max(1.0);
    let mut side = (span * min_side_share).max(MIN_SIDE as f64);
    while side <= span * 1.02 {
        let mut y = y0 - span * 0.02;
        while y + side <= y1 + span * 0.02 {
            let mut x = x0 - span * 0.02;
            while x + side <= x1 + span * 0.02 {
                consider(&mut best, x, y, side);
                x += coarse_step;
            }
            y += coarse_step;
        }
        side += coarse_step;
    }
    let (coarse_best, _) = best?;
    let centre_side = coarse_best.x1 - coarse_best.x0;
    let step = coarse_step / 4.0;
    for ds in -4..=4 {
        for dy in -4..=4 {
            for dx in -4..=4 {
                consider(
                    &mut best,
                    coarse_best.x0 + f64::from(dx) * step,
                    coarse_best.y0 + f64::from(dy) * step,
                    centre_side + f64::from(ds) * step,
                );
            }
        }
    }
    best.filter(|(_, score)| *score >= MIN_CONTRAST)
}

/// Bounding boxes, in pixels, of 8-connected groups of shaded coarse cells that could be boards.
fn candidates(image: &Gray<'_>) -> Vec<(usize, usize, usize, usize)> {
    let cols = image.width.div_ceil(COARSE);
    let rows = image.height.div_ceil(COARSE);
    let mut shaded = vec![false; cols * rows];
    for cy in 0..rows {
        for cx in 0..cols {
            let (mut total, mut ink) = (0usize, 0usize);
            for y in cy * COARSE..((cy + 1) * COARSE).min(image.height) {
                for x in cx * COARSE..((cx + 1) * COARSE).min(image.width) {
                    total += 1;
                    if image.pixels[y * image.width + x] < PAPER {
                        ink += 1;
                    }
                }
            }
            shaded[cy * cols + cx] = total > 0 && ink as f64 >= SHADED_SHARE * total as f64;
        }
    }
    // Dark squares touch only at their corners, where a coarse cell is half light: grow the
    // shaded cells by one so a board's dark squares join into one group.
    let shaded = {
        let mut grown = shaded.clone();
        for cy in 0..rows {
            for cx in 0..cols {
                if !shaded[cy * cols + cx] {
                    continue;
                }
                for ny in cy.saturating_sub(1)..=(cy + 1).min(rows - 1) {
                    for nx in cx.saturating_sub(1)..=(cx + 1).min(cols - 1) {
                        grown[ny * cols + nx] = true;
                    }
                }
            }
        }
        grown
    };
    let mut seen = vec![false; cols * rows];
    let mut found = Vec::new();
    let mut stack = Vec::new();
    for start in 0..cols * rows {
        if !shaded[start] || seen[start] {
            continue;
        }
        seen[start] = true;
        stack.push(start);
        let (mut min_x, mut min_y, mut max_x, mut max_y) = (cols, rows, 0, 0);
        while let Some(at) = stack.pop() {
            let (x, y) = (at % cols, at / cols);
            min_x = min_x.min(x);
            min_y = min_y.min(y);
            max_x = max_x.max(x);
            max_y = max_y.max(y);
            for dy in -1i64..=1 {
                for dx in -1i64..=1 {
                    let (nx, ny) = (x as i64 + dx, y as i64 + dy);
                    if nx < 0 || ny < 0 || nx >= cols as i64 || ny >= rows as i64 {
                        continue;
                    }
                    let next = ny as usize * cols + nx as usize;
                    if shaded[next] && !seen[next] {
                        seen[next] = true;
                        stack.push(next);
                    }
                }
            }
        }
        let width = (max_x + 1 - min_x) * COARSE;
        let height = (max_y + 1 - min_y) * COARSE;
        let (short, long) = (width.min(height), width.max(height));
        if short >= MIN_SIDE && short as f64 >= MIN_SQUARENESS * long as f64 {
            found.push((
                min_x * COARSE,
                min_y * COARSE,
                ((max_x + 1) * COARSE).min(image.width),
                ((max_y + 1) * COARSE).min(image.height),
            ));
        }
    }
    found
}

fn overlaps(a: &BoardBox, b: &BoardBox) -> bool {
    a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
}

/// Every board found on the page, top to bottom, at most [`MAX_DIAGRAMS_PER_PAGE`].
pub(crate) fn find_boards(image: &Gray<'_>) -> Vec<BoardBox> {
    let integral = Integral::new(image);
    let mut boards: Vec<(BoardBox, f64)> = Vec::new();
    for (x0, y0, x1, y1) in candidates(image) {
        if let Some((board, score)) = fit_grid(
            &integral,
            x0 as f64,
            y0 as f64,
            x1 as f64,
            y1 as f64,
            MIN_SIDE_SHARE,
        ) {
            match boards.iter_mut().find(|(other, _)| overlaps(other, &board)) {
                Some(existing) if existing.1 < score => *existing = (board, score),
                Some(_) => {}
                None => boards.push((board, score)),
            }
        }
    }
    boards.sort_by(|a, b| a.0.y0.total_cmp(&b.0.y0).then(a.0.x0.total_cmp(&b.0.x0)));
    boards.truncate(MAX_DIAGRAMS_PER_PAGE);
    boards.into_iter().map(|(board, _)| board).collect()
}

/// A box the player drew holds a board of at least this share of its shorter side.
const MIN_BOX_SIDE_SHARE: f64 = 0.5;

/// The board inside the player's box `[x0,x1) × [y0,y1)` (pixels), if one is found there.
pub(crate) fn find_board_in(
    image: &Gray<'_>,
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
) -> Option<BoardBox> {
    let integral = Integral::new(image);
    fit_grid(&integral, x0, y0, x1, y1, MIN_BOX_SIDE_SHARE).map(|(board, _)| board)
}
