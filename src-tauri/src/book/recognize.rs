//! On-device recognition of a printed diagram's 64 squares.
//!
//! Each square is reduced to a 32×32 grey tile by area averaging and classified by a small
//! convolutional network whose weights ship inside the binary. The network and the tile reduction
//! mirror `scripts/diagram-model/train.py` exactly: three 3×3 convolutions (1→16→32→64 channels,
//! zero padding 1, ReLU, 2×2 max pooling), a 1024→64 dense layer with ReLU and a 64→13 output
//! layer. The training diagrams have white light squares, so a tinted board is stretched to that
//! before the reduction. Runs only inside the book helper child (`super::helper`), on pixels of an
//! untrusted page.

use std::sync::OnceLock;

use super::detect::BoardBox;

/// Side of the grey tile one square is reduced to.
pub(crate) const TILE: usize = 32;
/// Classes in the order of the training script: empty, White P N B R Q K, Black p n b r q k.
pub(crate) const CLASS_LETTERS: [Option<char>; 13] = [
    None,
    Some('P'),
    Some('N'),
    Some('B'),
    Some('R'),
    Some('Q'),
    Some('K'),
    Some('p'),
    Some('n'),
    Some('b'),
    Some('r'),
    Some('q'),
    Some('k'),
];
const WEIGHTS_MAGIC: &[u8; 4] = b"CRDM";
const WEIGHTS_VERSION: u32 = 1;

/// The weights exported by the training script.
static WEIGHTS_BYTES: &[u8] = include_bytes!("../../assets/diagram-model.bin");

/// One convolution: `out × in × 3 × 3` kernel weights and `out` biases.
struct Conv {
    inputs: usize,
    outputs: usize,
    weight: Vec<f32>,
    bias: Vec<f32>,
}

/// One dense layer: `out × in` weights and `out` biases.
struct Dense {
    inputs: usize,
    outputs: usize,
    weight: Vec<f32>,
    bias: Vec<f32>,
}

pub(crate) struct Network {
    conv1: Conv,
    conv2: Conv,
    conv3: Conv,
    fc1: Dense,
    fc2: Dense,
}

/// The weights file did not have the layout the network expects.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct BadWeights;

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl Reader<'_> {
    fn floats(&mut self, count: usize) -> Result<Vec<f32>, BadWeights> {
        let len = count.checked_mul(4).ok_or(BadWeights)?;
        let end = self.at.checked_add(len).ok_or(BadWeights)?;
        let chunk = self.bytes.get(self.at..end).ok_or(BadWeights)?;
        self.at = end;
        let values: Vec<f32> = chunk
            .as_chunks::<4>()
            .0
            .iter()
            .map(|b| f32::from_le_bytes(*b))
            .collect();
        if values.iter().all(|value| value.is_finite()) {
            Ok(values)
        } else {
            Err(BadWeights)
        }
    }

    fn conv(&mut self, inputs: usize, outputs: usize) -> Result<Conv, BadWeights> {
        Ok(Conv {
            inputs,
            outputs,
            weight: self.floats(outputs * inputs * 9)?,
            bias: self.floats(outputs)?,
        })
    }

    fn dense(&mut self, inputs: usize, outputs: usize) -> Result<Dense, BadWeights> {
        Ok(Dense {
            inputs,
            outputs,
            weight: self.floats(outputs * inputs)?,
            bias: self.floats(outputs)?,
        })
    }
}

impl Network {
    /// Parses a weights file: magic, version, then every tensor in the training script's order,
    /// and nothing after it.
    pub(crate) fn parse(bytes: &[u8]) -> Result<Self, BadWeights> {
        if bytes.len() < 8 || &bytes[..4] != WEIGHTS_MAGIC {
            return Err(BadWeights);
        }
        if u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) != WEIGHTS_VERSION {
            return Err(BadWeights);
        }
        let mut reader = Reader { bytes, at: 8 };
        let network = Self {
            conv1: reader.conv(1, 16)?,
            conv2: reader.conv(16, 32)?,
            conv3: reader.conv(32, 64)?,
            fc1: reader.dense(64 * 4 * 4, 64)?,
            fc2: reader.dense(64, CLASS_LETTERS.len())?,
        };
        if reader.at != bytes.len() {
            return Err(BadWeights);
        }
        Ok(network)
    }

    /// The network built from the weights in the binary, parsed once.
    pub(crate) fn shipped() -> Result<&'static Self, BadWeights> {
        static NETWORK: OnceLock<Result<Network, BadWeights>> = OnceLock::new();
        NETWORK
            .get_or_init(|| Self::parse(WEIGHTS_BYTES))
            .as_ref()
            .map_err(|error| *error)
    }

    /// Class probabilities of one `TILE × TILE` tile of grey values in 0..=1.
    fn classify(&self, tile: &[f32]) -> [f32; 13] {
        let a = max_pool(&relu(conv3x3(&self.conv1, tile, TILE)), 16, TILE);
        let b = max_pool(&relu(conv3x3(&self.conv2, &a, TILE / 2)), 32, TILE / 2);
        let c = max_pool(&relu(conv3x3(&self.conv3, &b, TILE / 4)), 64, TILE / 4);
        let d = relu(dense(&self.fc1, &c));
        let logits = dense(&self.fc2, &d);
        softmax(&logits)
    }
}

/// A 3×3 convolution with zero padding 1 over `conv.inputs` channels of `side × side`.
fn conv3x3(conv: &Conv, input: &[f32], side: usize) -> Vec<f32> {
    let plane = side * side;
    let mut out = vec![0.0f32; conv.outputs * plane];
    for o in 0..conv.outputs {
        let out_plane = &mut out[o * plane..(o + 1) * plane];
        out_plane.fill(conv.bias[o]);
        for i in 0..conv.inputs {
            let in_plane = &input[i * plane..(i + 1) * plane];
            let kernel = &conv.weight[(o * conv.inputs + i) * 9..(o * conv.inputs + i) * 9 + 9];
            for y in 0..side {
                for x in 0..side {
                    let mut sum = 0.0f32;
                    for ky in 0..3 {
                        let sy = y + ky;
                        if sy == 0 || sy > side {
                            continue;
                        }
                        for kx in 0..3 {
                            let sx = x + kx;
                            if sx == 0 || sx > side {
                                continue;
                            }
                            sum += kernel[ky * 3 + kx] * in_plane[(sy - 1) * side + (sx - 1)];
                        }
                    }
                    out_plane[y * side + x] += sum;
                }
            }
        }
    }
    out
}

fn relu(mut values: Vec<f32>) -> Vec<f32> {
    for value in &mut values {
        *value = value.max(0.0);
    }
    values
}

/// 2×2 max pooling with stride 2 over `channels` planes of `side × side`.
fn max_pool(input: &[f32], channels: usize, side: usize) -> Vec<f32> {
    let half = side / 2;
    let mut out = vec![0.0f32; channels * half * half];
    for c in 0..channels {
        let plane = &input[c * side * side..(c + 1) * side * side];
        for y in 0..half {
            for x in 0..half {
                let at = |dy: usize, dx: usize| plane[(2 * y + dy) * side + 2 * x + dx];
                out[c * half * half + y * half + x] =
                    at(0, 0).max(at(0, 1)).max(at(1, 0)).max(at(1, 1));
            }
        }
    }
    out
}

fn dense(layer: &Dense, input: &[f32]) -> Vec<f32> {
    (0..layer.outputs)
        .map(|o| {
            let row = &layer.weight[o * layer.inputs..(o + 1) * layer.inputs];
            layer.bias[o] + row.iter().zip(input).map(|(w, x)| w * x).sum::<f32>()
        })
        .collect()
}

fn softmax(logits: &[f32]) -> [f32; 13] {
    let max = logits.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    let mut out = [0.0f32; 13];
    let mut total = 0.0f32;
    for (slot, logit) in out.iter_mut().zip(logits) {
        *slot = (logit - max).exp();
        total += *slot;
    }
    for slot in &mut out {
        *slot /= total;
    }
    out
}

/// A grey image: `width × height` values in 0..=255, row by row.
pub(crate) struct Gray<'a> {
    pub width: usize,
    pub height: usize,
    pub pixels: &'a [u8],
}

/// Overlap weights of `TILE` output cells over `size` pixels for the span `[start, start+length)`.
/// Pixels outside the image count as the nearest edge pixel; each cell's weights sum to 1.
/// Mirrors `axis_weights` in the training script.
fn axis_weights(start: f64, length: f64, size: usize) -> Vec<Vec<(usize, f64)>> {
    let step = length / TILE as f64;
    (0..TILE)
        .map(|i| {
            let (s0, s1) = (start + i as f64 * step, start + (i + 1) as f64 * step);
            let mut cell: Vec<(usize, f64)> = Vec::new();
            let mut p = s0.floor() as i64;
            while (p as f64) < s1 {
                let w = s1.min(p as f64 + 1.0) - s0.max(p as f64);
                if w > 0.0 {
                    let index = p.clamp(0, size as i64 - 1) as usize;
                    match cell.iter_mut().find(|(at, _)| *at == index) {
                        Some((_, weight)) => *weight += w,
                        None => cell.push((index, w)),
                    }
                }
                p += 1;
            }
            let total: f64 = cell.iter().map(|(_, w)| w).sum();
            if total > 0.0 {
                for (_, w) in &mut cell {
                    *w /= total;
                }
            }
            cell
        })
        .collect()
}

/// The `TILE × TILE` tile of the box `[x0,x1) × [y0,y1)` in pixels, grey values in 0..=1. The grey
/// value `light` ([`BoardBox::light`]) and everything lighter becomes white: the network was
/// trained on diagrams whose light squares are white.
pub(super) fn tile(image: &Gray<'_>, light: f64, x0: f64, y0: f64, x1: f64, y1: f64) -> Vec<f32> {
    let white = 255.0 * light;
    let wy = axis_weights(y0, y1 - y0, image.height);
    let wx = axis_weights(x0, x1 - x0, image.width);
    let mut out = vec![0.0f32; TILE * TILE];
    for (ty, row_weights) in wy.iter().enumerate() {
        for (tx, column_weights) in wx.iter().enumerate() {
            let mut sum = 0.0f64;
            for &(py, wyv) in row_weights {
                let row = &image.pixels[py * image.width..(py + 1) * image.width];
                for &(px, wxv) in column_weights {
                    sum += (f64::from(row[px]) / white).min(1.0) * wyv * wxv;
                }
            }
            out[ty * TILE + tx] = sum as f32;
        }
    }
    out
}

/// Reads the board at `board` on `image`: the class of every square (0 empty, 1–6 White P N B R Q
/// K, 7–12 Black p n b r q k; a8 first, rank by rank from the top of the picture) and the lowest
/// winning-class probability.
pub(crate) fn read_board_classes(
    network: &Network,
    image: &Gray<'_>,
    board: &BoardBox,
) -> ([u8; 64], f32) {
    let cell_w = (board.x1 - board.x0) / 8.0;
    let cell_h = (board.y1 - board.y0) / 8.0;
    let mut confidence = 1.0f32;
    let mut classes = [0u8; 64];
    for (index, slot) in classes.iter_mut().enumerate() {
        let (file, rank_from_top) = (index % 8, index / 8);
        let left = board.x0 + file as f64 * cell_w;
        let top = board.y0 + rank_from_top as f64 * cell_h;
        let probabilities = network.classify(&tile(
            image,
            board.light,
            left,
            top,
            left + cell_w,
            top + cell_h,
        ));
        let (class, best) = probabilities.iter().copied().enumerate().fold(
            (0usize, f32::NEG_INFINITY),
            |best, (i, p)| if p > best.1 { (i, p) } else { best },
        );
        confidence = confidence.min(best);
        *slot = class as u8;
    }
    (classes, confidence)
}
