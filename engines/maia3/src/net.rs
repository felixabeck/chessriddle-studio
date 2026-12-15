//! The Maia 3 (5M) network, evaluated on the CPU.
//!
//! A port of `MAIA3Model` from <https://github.com/CSSLab/maia3> for the fixed shape of the 5M
//! checkpoint. `engine::tests` compares it with the original.

use crate::weights::Weights;

/// Positions the network sees: the current one and the seven before it.
pub const HISTORY: usize = 8;
/// One plane per piece type and side.
pub const PLANES: usize = 12;
pub const SQUARES: usize = 64;
/// From-square times to-square, then the promotions.
pub const MOVES: usize = SQUARES * SQUARES + 8 * 8 * PROMOTION_PIECES;
pub const PROMOTION_PIECES: usize = 4;

const WIDTH: usize = 256;
const HEADS: usize = 8;
const HEAD_WIDTH: usize = WIDTH / HEADS;
const FEED_FORWARD: usize = 512;
const BLOCKS: usize = 8;
/// Size of the code a block turns into its attention bias.
const BIAS_CODE: usize = 64;
const BIAS_HIDDEN: usize = 64;
const RATING_WIDTH: usize = 128;
const MAX_RATING: f32 = 5000.0;
const INPUT: usize = PLANES * HISTORY + 2 * RATING_WIDTH;
const LAYER_NORM_EPSILON: f32 = 1e-5;

/// What the network says about a position, for the side to move.
pub struct Output {
    /// Unnormalised score per entry of the move table (`MOVES`).
    pub moves: Vec<f32>,
    /// Probabilities of a loss, a draw and a win.
    pub loss_draw_win: [f32; 3],
}

pub struct Net {
    rating_low: Vec<f32>,
    rating_high: Vec<f32>,
    input: Linear,
    bias_table: Vec<f32>,
    blocks: Vec<Block>,
    norm: LayerNorm,
    value_norm: LayerNorm,
    value_hidden: Linear,
    value: Linear,
    from: Linear,
    to: Linear,
    promotion: Linear,
}

struct Block {
    query_key_value: Linear,
    attention_out: Linear,
    bias_in: Linear,
    bias_in_norm: LayerNorm,
    bias_code: Linear,
    bias_code_norm: LayerNorm,
    attention_norm: Vec<f32>,
    expand: Linear,
    contract: Linear,
    feed_forward_norm: Vec<f32>,
}

impl Net {
    pub fn new(mut weights: Weights) -> Result<Self, String> {
        let w = &mut weights;
        let blocks = (0..BLOCKS)
            .map(|index| {
                let block = format!("transformer.layers.{index}");
                let attention = format!("{block}.self_attn");
                Ok(Block {
                    query_key_value: Linear {
                        weight: w.take(
                            &format!("{attention}.mha.in_proj_weight"),
                            &[3 * WIDTH, WIDTH],
                        )?,
                        bias: None,
                        inputs: WIDTH,
                    },
                    attention_out: Linear::new(
                        w,
                        &format!("{attention}.mha.out_proj"),
                        WIDTH,
                        WIDTH,
                        false,
                    )?,
                    bias_in: Linear::new(w, &format!("{attention}.sm2"), WIDTH, BIAS_HIDDEN, true)?,
                    bias_in_norm: LayerNorm::new(w, &format!("{attention}.ln1"), BIAS_HIDDEN)?,
                    bias_code: Linear::new(
                        w,
                        &format!("{attention}.sm3"),
                        BIAS_HIDDEN,
                        HEADS * BIAS_CODE,
                        true,
                    )?,
                    bias_code_norm: LayerNorm::new(
                        w,
                        &format!("{attention}.ln2"),
                        HEADS * BIAS_CODE,
                    )?,
                    attention_norm: w.take(&format!("{block}.norm1.weight"), &[WIDTH])?,
                    expand: Linear::new(w, &format!("{block}.linear1"), WIDTH, FEED_FORWARD, true)?,
                    contract: Linear::new(
                        w,
                        &format!("{block}.linear2"),
                        FEED_FORWARD,
                        WIDTH,
                        true,
                    )?,
                    feed_forward_norm: w.take(&format!("{block}.norm2.weight"), &[WIDTH])?,
                })
            })
            .collect::<Result<_, String>>()?;
        Ok(Self {
            rating_low: w.take("elo_embedding_low.weight", &[1, RATING_WIDTH])?,
            rating_high: w.take("elo_embedding_high.weight", &[1, RATING_WIDTH])?,
            input: Linear::new(w, "token_projection", INPUT, WIDTH, true)?,
            bias_table: w.take("smolgen_shared_weight", &[SQUARES * SQUARES, BIAS_CODE])?,
            blocks,
            norm: LayerNorm::new(w, "transformer.norm", WIDTH)?,
            value_norm: LayerNorm::new(w, "last_ln", WIDTH)?,
            value_hidden: Linear::new(w, "fc_value_hid", WIDTH, WIDTH, true)?,
            value: Linear::new(w, "fc_value", WIDTH, 3, true)?,
            from: Linear::new(w, "proj_sq_from", WIDTH, WIDTH, false)?,
            to: Linear::new(w, "proj_sq_to", WIDTH, WIDTH, false)?,
            promotion: Linear::new(w, "promo_bias_proj", WIDTH, PROMOTION_PIECES, false)?,
        })
    }

    /// `planes` holds, for each square, `PLANES` flags per history position, oldest first. Both
    /// players have the same `rating`.
    pub fn evaluate(&self, planes: &[f32], rating: f32) -> Output {
        assert_eq!(planes.len(), SQUARES * PLANES * HISTORY);
        let rating = self.rating(rating);
        let mut tokens = Vec::with_capacity(SQUARES * INPUT);
        for square in planes.as_chunks::<{ PLANES * HISTORY }>().0 {
            tokens.extend_from_slice(square);
            // The player to move, then the opponent.
            tokens.extend_from_slice(&rating);
            tokens.extend_from_slice(&rating);
        }
        let mut x = self.input.apply(&tokens);
        for block in &self.blocks {
            block.apply(&mut x, &self.bias_table);
        }
        self.norm.apply(&mut x);
        Output {
            moves: self.move_scores(&x),
            loss_draw_win: self.value(&x),
        }
    }

    fn rating(&self, rating: f32) -> Vec<f32> {
        // The higher the rating, the more of the tensor called `low`: the original is trained so.
        let low = rating.clamp(0.0, MAX_RATING) / MAX_RATING;
        self.rating_low
            .iter()
            .zip(&self.rating_high)
            .map(|(a, b)| low * a + (1.0 - low) * b)
            .collect()
    }

    fn move_scores(&self, x: &[f32]) -> Vec<f32> {
        let scale = (WIDTH as f32).sqrt();
        let from = self.from.apply(x);
        let to = self.to.apply(x);
        let mut scores = vec![0.0; SQUARES * SQUARES];
        multiply_transposed(&from, &to, WIDTH, &mut scores);
        scores.iter_mut().for_each(|score| *score /= scale);
        // The board is always seen from the mover's side, so promotions go from rank 7 to rank 8.
        let (seventh, eighth) = (48, 56);
        let bonus = self.promotion.apply(&to[eighth * WIDTH..]);
        for from_file in 0..8 {
            for to_file in 0..8 {
                let base = scores[(seventh + from_file) * SQUARES + eighth + to_file];
                for piece in 0..PROMOTION_PIECES {
                    scores.push(base + bonus[to_file * PROMOTION_PIECES + piece] * scale);
                }
            }
        }
        scores
    }

    fn value(&self, x: &[f32]) -> [f32; 3] {
        let mut mean = board_average(x);
        self.value_norm.apply(&mut mean);
        let mut hidden = self.value_hidden.apply(&mean);
        hidden.iter_mut().for_each(|v| *v = v.max(0.0));
        let mut value = self.value.apply(&hidden);
        softmax(&mut value);
        [value[0], value[1], value[2]]
    }
}

impl Block {
    fn apply(&self, x: &mut [f32], bias_table: &[f32]) {
        let attention = self.attention(x, bias_table);
        add(x, &attention);
        rms_norm(x, &self.attention_norm);

        let mut hidden = self.expand.apply(x);
        hidden.iter_mut().for_each(gelu);
        add(x, &self.contract.apply(&hidden));
        rms_norm(x, &self.feed_forward_norm);
    }

    fn attention(&self, x: &[f32], bias_table: &[f32]) -> Vec<f32> {
        let bias = self.attention_bias(x, bias_table);
        let projected = self.query_key_value.apply(x);
        let mut mixed = vec![0.0; SQUARES * WIDTH];
        let mut scores = vec![0.0; SQUARES * SQUARES];
        for head in 0..HEADS {
            // One head's share of the query, key or value (`part` 0, 1 or 2) of every square.
            let part = |part: usize| {
                let start = part * WIDTH + head * HEAD_WIDTH;
                projected
                    .as_chunks::<{ 3 * WIDTH }>()
                    .0
                    .iter()
                    .flat_map(|square| &square[start..start + HEAD_WIDTH])
                    .copied()
                    .collect::<Vec<f32>>()
            };
            let (query, key, value) = (part(0), part(1), part(2));
            multiply_transposed(&query, &key, HEAD_WIDTH, &mut scores);
            let scale = (HEAD_WIDTH as f32).sqrt();
            let head_bias = &bias[head * SQUARES * SQUARES..];
            for (score, bias) in scores.iter_mut().zip(head_bias) {
                *score = *score / scale + bias;
            }
            scores
                .as_chunks_mut::<SQUARES>()
                .0
                .iter_mut()
                .for_each(|row| softmax(row));
            for (square, weights) in scores.as_chunks::<SQUARES>().0.iter().enumerate() {
                let start = square * WIDTH + head * HEAD_WIDTH;
                let out = &mut mixed[start..start + HEAD_WIDTH];
                for (weight, value) in weights.iter().zip(value.as_chunks::<HEAD_WIDTH>().0.iter())
                {
                    for (o, v) in out.iter_mut().zip(value) {
                        *o += weight * v;
                    }
                }
            }
        }
        self.attention_out.apply(&mixed)
    }

    /// How strongly each square attends to each other one in this position, per head.
    fn attention_bias(&self, x: &[f32], bias_table: &[f32]) -> Vec<f32> {
        let mut hidden = self.bias_in.apply(&board_average(x));
        hidden.iter_mut().for_each(gelu);
        self.bias_in_norm.apply(&mut hidden);
        let mut code = self.bias_code.apply(&hidden);
        code.iter_mut().for_each(gelu);
        self.bias_code_norm.apply(&mut code);
        let mut bias = vec![0.0; HEADS * SQUARES * SQUARES];
        multiply_transposed(&code, bias_table, BIAS_CODE, &mut bias);
        bias
    }
}

struct Linear {
    /// One row of `inputs` weights per output.
    weight: Vec<f32>,
    bias: Option<Vec<f32>>,
    inputs: usize,
}

impl Linear {
    fn new(
        weights: &mut Weights,
        name: &str,
        inputs: usize,
        outputs: usize,
        bias: bool,
    ) -> Result<Self, String> {
        Ok(Self {
            weight: weights.take(&format!("{name}.weight"), &[outputs, inputs])?,
            bias: bias
                .then(|| weights.take(&format!("{name}.bias"), &[outputs]))
                .transpose()?,
            inputs,
        })
    }

    /// Applies the layer to every row of `x`.
    fn apply(&self, x: &[f32]) -> Vec<f32> {
        let outputs = self.weight.len() / self.inputs;
        let mut out = vec![0.0; x.len() / self.inputs * outputs];
        multiply_transposed(x, &self.weight, self.inputs, &mut out);
        if let Some(bias) = &self.bias {
            out.chunks_exact_mut(outputs).for_each(|row| add(row, bias));
        }
        out
    }
}

struct LayerNorm {
    weight: Vec<f32>,
    bias: Vec<f32>,
}

impl LayerNorm {
    fn new(weights: &mut Weights, name: &str, width: usize) -> Result<Self, String> {
        Ok(Self {
            weight: weights.take(&format!("{name}.weight"), &[width])?,
            bias: weights.take(&format!("{name}.bias"), &[width])?,
        })
    }

    fn apply(&self, x: &mut [f32]) {
        let width = self.weight.len();
        for row in x.chunks_exact_mut(width) {
            let mean = row.iter().sum::<f32>() / width as f32;
            let variance = row.iter().map(|v| (v - mean).powi(2)).sum::<f32>() / width as f32;
            let scale = (variance + LAYER_NORM_EPSILON).sqrt().recip();
            for ((v, weight), bias) in row.iter_mut().zip(&self.weight).zip(&self.bias) {
                *v = (*v - mean) * scale * weight + bias;
            }
        }
    }
}

fn rms_norm(x: &mut [f32], weight: &[f32]) {
    for row in x.chunks_exact_mut(weight.len()) {
        let mean_square = row.iter().map(|v| v * v).sum::<f32>() / weight.len() as f32;
        let scale = (mean_square + f32::EPSILON).sqrt().recip();
        for (v, weight) in row.iter_mut().zip(weight) {
            *v *= scale * weight;
        }
    }
}

fn gelu(v: &mut f32) {
    *v *= 0.5 * (1.0 + libm::erff(*v * std::f32::consts::FRAC_1_SQRT_2));
}

pub fn softmax(values: &mut [f32]) {
    let max = values.iter().copied().fold(f32::NEG_INFINITY, f32::max);
    values.iter_mut().for_each(|v| *v = (*v - max).exp());
    let sum: f32 = values.iter().sum();
    values.iter_mut().for_each(|v| *v /= sum);
}

fn add(x: &mut [f32], other: &[f32]) {
    x.iter_mut().zip(other).for_each(|(a, b)| *a += b);
}

/// Each feature averaged over the 64 squares of the board.
fn board_average(x: &[f32]) -> Vec<f32> {
    let mut mean = vec![0.0; WIDTH];
    x.as_chunks::<WIDTH>()
        .0
        .iter()
        .for_each(|row| add(&mut mean, row));
    mean.iter_mut().for_each(|v| *v /= SQUARES as f32);
    mean
}

/// `out = a · bᵀ` for matrices whose rows have `width` columns.
fn multiply_transposed(a: &[f32], b: &[f32], width: usize, out: &mut [f32]) {
    let (rows, columns) = (a.len() / width, b.len() / width);
    assert!(a.len() == rows * width && b.len() == columns * width);
    assert_eq!(out.len(), rows * columns);
    // SAFETY: the assertions above establish that every index the strides reach lies inside the
    // three slices, and `out` is borrowed mutably, so it does not overlap `a` or `b`.
    unsafe {
        matrixmultiply::sgemm(
            rows,
            width,
            columns,
            1.0,
            a.as_ptr(),
            width as isize,
            1,
            b.as_ptr(),
            1,
            width as isize,
            0.0,
            out.as_mut_ptr(),
            columns as isize,
            1,
        );
    }
}
