//! Allowlisted training wire boundary. Solution text lives only while building a DTO.

use crate::chessriddle::AccountError;
use serde::{Deserialize, Serialize};
use shakmaty::{
    fen::Fen,
    san::{San, SanPlus},
    uci::UciMove,
    CastlingMode, Chess, Color, EnPassantMode, Position, Square,
};
use specta::Type;

mod coordinates;
pub(crate) use coordinates::{
    coordinates_body, coordinates_saved, CoordinatesMode, CoordinatesSaved, CoordinatesSubmission,
    COORDINATES_SUBMIT_ROUTE,
};
mod explanation;
pub(crate) use explanation::{website_language, TrainingExplanation};
pub(crate) mod history;
pub(crate) mod runs;

// Mirrors the server submission contract.
pub(crate) const MAX_TRAINING_SUBMISSION_PLIES: usize = 7;
const MAX_TRAINING_CHILDREN: usize = 10;
// Depth 7, one solver move and ten opponent replies: 1+10+10+100+100+1000+1000.
const MAX_TRAINING_SUBMISSION_NODES: usize = 2221;
// Mirrors the server duration contract.
pub(crate) const MAX_TRAINING_DURATION_MS: u32 = 86_400_000;
// Mirrors the server exclusion contract.
pub(crate) const MAX_TRAINING_EXCLUSIONS: usize = 50;
// Bounds the allowlisted motif catalogue retained from the server.
const MAX_TRAINING_MOTIFS: usize = 200;
/// The website's catalogue has 118 openings with at most a few hundred variations each.
const MAX_OPENINGS: usize = 500;
const MAX_OPENING_VARIATIONS: usize = 1000;
const MAX_OPENING_ALIASES: usize = 32;
const MAX_OPENING_KEY_LENGTH: usize = 200;
/// Between the parts of a variation's key: "najdorf-variation--english-attack".
const VARIATION_SEPARATOR: &str = "--";
const MAX_OPENING_NAME_LENGTH: usize = 300;
// The length limit is the server's. ASCII alphanumeric identifiers are Studio's
// stricter boundary policy.
pub(crate) const MAX_TRAINING_MOTIF_LENGTH: usize = 50;
// Mirrors the server's timer duration range in seconds, for reads and saves.
const MIN_TIMER_DURATION: u32 = 1;
const MAX_TIMER_DURATION: u32 = 3600;
// Mirrors the server's default timer duration in seconds.
const DEFAULT_TIMER_DURATION: u32 = 300;
// The closed difficulty set accepted by the tactics next-puzzle route.
const TRAINING_DIFFICULTIES: [i32; 5] = [-500, -250, 0, 250, 500];
// Mirrors the server's mixed positional share: 10..90 in steps of 10, default 50.
const MIN_POSITIONAL_PERCENTAGE: u8 = 10;
const MAX_POSITIONAL_PERCENTAGE: u8 = 90;
const POSITIONAL_PERCENTAGE_STEP: u8 = 10;
const DEFAULT_POSITIONAL_PERCENTAGE: u8 = 50;
// Mirrors the server's ranges and defaults of the visualization modes: announced half-moves,
// pieces on the board, and an opening's length in full moves.
const PRE_MOVES: SettingRange = SettingRange::new(1, 10, 3);
const PIECES: SettingRange = SettingRange::new(4, 10, 6);
const OPENING_MOVES: SettingRange = SettingRange::new(4, 20, 8);
// Mirrors the website's speeds of the voice output in percent of its normal speed, and the value
// the account stores for that normal speed.
const VOICE_SPEEDS: [u8; 5] = [50, 75, 100, 125, 150];
const NORMAL_VOICE_SPEED: f64 = 0.75;
// The longest game line kept with a puzzle. An opening is shown to at most `OPENING_MOVES.max`.
pub(crate) const MAX_TRAINING_GAME_PLIES: usize = 600;
const MAX_OPENING_PLIES: usize = OPENING_MOVES.max as usize * 2;
// Mirrors the server's scale of an evaluation answer, in pawns and tenths of a pawn.
pub(crate) const MAX_EVALUATION: f64 = 5.0;
const EVALUATION_STEPS_PER_PAWN: f64 = 10.0;
// Two evaluations closer than this are the same one; the server rounds them to 0.01.
const SAME_EVALUATION: f64 = 1e-9;
// One-decision puzzles are the entrance move plus exactly one solver move.
const ONE_DECISION_PV_TOKENS: usize = 2;

/// A whole-number account setting with the server's range and default.
struct SettingRange {
    min: u8,
    max: u8,
    default: u8,
}

impl SettingRange {
    const fn new(min: u8, max: u8, default: u8) -> Self {
        Self { min, max, default }
    }

    fn contains(&self, value: u8) -> bool {
        (self.min..=self.max).contains(&value)
    }

    /// A stored value inside the range, clamped as the server clamps it; the default without one.
    fn read(&self, value: &serde_json::Value) -> u8 {
        value.as_i64().map_or(self.default, |value| {
            value.clamp(i64::from(self.min), i64::from(self.max)) as u8
        })
    }
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TrainingSource {
    Tactics,
    Mistakes,
}

/// The website's puzzle modes for the ChessRiddle source. Mistakes always use `Tactic`.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TrainingMode {
    Tactic,
    Positional,
    Mixed,
    PreMoves,
    Pieceless,
    OpeningBlunder,
    Evaluation,
    Conversion,
    Resistance,
}

impl TrainingMode {
    /// The server's next-puzzle route. Tactic, positional and mixed share one and name themselves
    /// in its `mode` parameter; every other mode has a route of its own.
    pub(crate) fn route(self) -> (&'static str, Option<&'static str>) {
        match self {
            Self::Tactic => ("/puzzles/next", Some("tactic")),
            Self::Positional => ("/puzzles/next", Some("positional")),
            Self::Mixed => ("/puzzles/next", Some("mixed")),
            Self::PreMoves => ("/puzzles/pre-moves/next", None),
            Self::Pieceless => ("/puzzles/pieceless/next", None),
            Self::OpeningBlunder => ("/puzzles/opening-blunder/next", None),
            Self::Evaluation => ("/puzzles/evaluation/next", None),
            Self::Conversion => ("/puzzles/conversion/next", None),
            Self::Resistance => ("/puzzles/resistance/next", None),
        }
    }
}

/// A puzzle's type, and a type guess. A mixed puzzle has none until it is classified; a guess is
/// only ever tactic or positional.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TrainingPuzzleType {
    Tactic,
    Positional,
    PreMoves,
    Pieceless,
    OpeningBlunder,
    Evaluation,
    Conversion,
    Resistance,
}

impl TrainingPuzzleType {
    /// Whether the type is answered with exactly one move (product decision p-20260817-01).
    fn is_one_decision(self) -> bool {
        matches!(self, Self::Positional | Self::Conversion | Self::Resistance)
    }

    /// The server's name of a type it publishes written explanations for.
    fn explained_wire(self) -> Option<&'static str> {
        match self {
            Self::Tactic => Some("TACTIC"),
            Self::Positional => Some("POSITIONAL"),
            Self::Evaluation => Some("EVALUATION"),
            Self::Conversion => Some("CONVERSION"),
            Self::Resistance => Some("RESISTANCE"),
            Self::PreMoves | Self::Pieceless | Self::OpeningBlunder => None,
        }
    }

    /// The server's name of a type guess; `None` for a type a mixed puzzle never has.
    fn guess_wire(self) -> Option<&'static str> {
        match self {
            Self::Tactic => Some("TACTIC"),
            Self::Positional => Some("POSITIONAL"),
            Self::PreMoves
            | Self::Pieceless
            | Self::OpeningBlunder
            | Self::Evaluation
            | Self::Conversion
            | Self::Resistance => None,
        }
    }

    /// The two types a mixed puzzle may have.
    fn from_wire(value: &str) -> Option<Self> {
        match value {
            "TACTIC" => Some(Self::Tactic),
            "POSITIONAL" => Some(Self::Positional),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TrainingSettings {
    pub difficulty: i32,
    pub motif: Option<String>,
    pub show_timer: bool,
    pub show_move_counter: bool,
    pub timer_mode: String,
    pub timer_duration: u32,
    // The website's `is_rated_default`: whether a new tactic starts rated.
    pub rated_default: bool,
    // The website's `show_moves_on_board`: whether the board plays the entered moves while
    // solving, or keeps the puzzle position still until the verdict.
    pub show_moves: bool,
    // The website's `show_entrance_move`: whether a solver sees the opponent's move into the
    // puzzle. Read only: it is changed on the website, so it has no `TrainingSettingField`.
    pub show_entrance_move: bool,
    // The website's `positional_percentage`: the positional share of mixed puzzles.
    pub positional_percentage: u8,
    // The website's `num_pre_moves`: the half-moves announced before a pre-moves puzzle.
    pub pre_moves: u8,
    // The website's `pieceless_pieces`: how many pieces a pieceless puzzle has.
    pub pieces: u8,
    // The website's `opening_blunder_max_moves`: an opening blunder's opening in full moves.
    pub opening_moves: u8,
    // The website's `show_opening_blunder_moves`: whether the board plays the browsed opening.
    pub show_opening_moves: bool,
    // The website's `move_announcer_enabled`: whether the visualization modes offer to read aloud.
    pub voice_output: bool,
    // The website's `move_announcer_speed` in percent of its normal speed.
    pub voice_speed: u8,
    // The website's `last_training_config`: the last Quickstart start. Read only, as a start
    // itself writes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_quickstart: Option<runs::Quickstart>,
}

/// One account setting. A save names the settings it changes, so it never writes back a value
/// the website changed since Studio read it.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TrainingSettingField {
    Difficulty,
    Motif,
    ShowTimer,
    ShowMoveCounter,
    TimerMode,
    TimerDuration,
    RatedDefault,
    ShowMoves,
    PositionalPercentage,
    PreMoves,
    Pieces,
    OpeningMoves,
    ShowOpeningMoves,
    VoiceOutput,
    VoiceSpeed,
}

impl TrainingSettingField {
    fn wire(self) -> &'static str {
        match self {
            Self::Difficulty => "puzzle_difficulty_offset",
            Self::Motif => "selected_motif",
            Self::ShowTimer => "show_timer",
            Self::ShowMoveCounter => "show_move_counter",
            Self::TimerMode => "timer_mode",
            Self::TimerDuration => "timer_duration",
            Self::RatedDefault => "is_rated_default",
            Self::ShowMoves => "show_moves_on_board",
            Self::PositionalPercentage => "positional_percentage",
            Self::PreMoves => "num_pre_moves",
            Self::Pieces => "pieceless_pieces",
            Self::OpeningMoves => "opening_blunder_max_moves",
            Self::ShowOpeningMoves => "show_opening_blunder_moves",
            Self::VoiceOutput => "move_announcer_enabled",
            Self::VoiceSpeed => "move_announcer_speed",
        }
    }
}

/// A save: the settings as the renderer holds them and the fields the user changed.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TrainingSettingsChange {
    pub settings: TrainingSettings,
    pub fields: Vec<TrainingSettingField>,
}

impl TrainingSettingsChange {
    /// The PATCH body: only the changed fields, each validated.
    pub(crate) fn body(&self) -> Result<serde_json::Value, AccountError> {
        let full = self.settings.body()?;
        let mut body = serde_json::Map::new();
        for field in &self.fields {
            let name = field.wire();
            body.insert(name.to_owned(), full[name].clone());
        }
        if body.is_empty() {
            return Err(AccountError::InvalidRequest);
        }
        Ok(serde_json::Value::Object(body))
    }
}

pub(crate) fn valid_motif(value: &str) -> bool {
    (1..=MAX_TRAINING_MOTIF_LENGTH).contains(&value.len())
        && value.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

pub(crate) fn validate_filters(
    source: TrainingSource,
    difficulty: Option<i32>,
    motif: Option<&str>,
) -> Result<(), AccountError> {
    if (source == TrainingSource::Mistakes && (difficulty.is_some() || motif.is_some()))
        || difficulty.is_some_and(|value| !TRAINING_DIFFICULTIES.contains(&value))
        || motif.is_some_and(|value| !valid_motif(value))
    {
        return Err(AccountError::InvalidRequest);
    }
    Ok(())
}

fn valid_positional_percentage(value: u8) -> bool {
    (MIN_POSITIONAL_PERCENTAGE..=MAX_POSITIONAL_PERCENTAGE).contains(&value)
        && value.is_multiple_of(POSITIONAL_PERCENTAGE_STEP)
}

/// The website's key of an opening or variation: words of `a-z` and `0-9` joined by hyphens.
fn valid_opening_key(value: &str) -> bool {
    (1..=MAX_OPENING_KEY_LENGTH).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

/// An opening of the website's catalogue, or one of its variations with everything under it.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct OpeningFilter {
    pub opening: String,
    pub variation: Option<String>,
}

impl OpeningFilter {
    fn is_valid(&self) -> bool {
        valid_opening_key(&self.opening) && self.variation.as_deref().is_none_or(valid_opening_key)
    }
}

/// A request for the next puzzle.
#[derive(Clone, Debug, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TrainingNextRequest {
    pub source: TrainingSource,
    pub mode: TrainingMode,
    /// Puzzles the mistake queue skips.
    pub exclude_ids: Vec<i32>,
    pub difficulty: Option<i32>,
    /// Tactic mode only.
    pub motif: Option<String>,
    /// Mixed mode only, where it is required.
    pub positional_percentage: Option<u8>,
    /// Pieceless mode only, where it is required.
    pub pieces: Option<u8>,
    /// Opening blunder mode only, where it is required: the opening's length in full moves.
    pub opening_moves: Option<u8>,
    /// Opening blunder mode only: the opening its puzzles come from; none for all openings.
    pub opening: Option<OpeningFilter>,
    /// The longest solution a training session asks for, in the server's count, which for every
    /// mode but the opening blunder includes the move into the puzzle.
    pub max_solution: Option<u8>,
}

impl TrainingNextRequest {
    /// Mistakes take no filters, and every mode exactly its own.
    pub(crate) fn validate(&self) -> Result<(), AccountError> {
        let Self {
            source,
            mode,
            exclude_ids,
            difficulty,
            motif,
            positional_percentage,
            pieces,
            opening_moves,
            opening,
            max_solution,
        } = self;
        validate_filters(*source, *difficulty, motif.as_deref())?;
        let belongs = |value: &Option<u8>, of: TrainingMode, valid: &dyn Fn(u8) -> bool| {
            value.is_some() == (*mode == of) && value.is_none_or(valid)
        };
        if (*source == TrainingSource::Mistakes && *mode != TrainingMode::Tactic)
            || (motif.is_some() && *mode != TrainingMode::Tactic)
            || !belongs(
                positional_percentage,
                TrainingMode::Mixed,
                &valid_positional_percentage,
            )
            || !belongs(pieces, TrainingMode::Pieceless, &|value| {
                PIECES.contains(value)
            })
            || !belongs(opening_moves, TrainingMode::OpeningBlunder, &|value| {
                OPENING_MOVES.contains(value)
            })
            || opening
                .as_ref()
                .is_some_and(|filter| *mode != TrainingMode::OpeningBlunder || !filter.is_valid())
            || max_solution.is_some_and(|tokens| {
                *source == TrainingSource::Mistakes
                    || !runs::takes_max_solution(*mode)
                    || !runs::valid_max_solution(tokens)
            })
            || exclude_ids.len() > MAX_TRAINING_EXCLUSIONS
            || exclude_ids.iter().any(|id| *id <= 0)
        {
            return Err(AccountError::InvalidRequest);
        }
        Ok(())
    }

    /// The route and its query. Call it on a validated request.
    pub(crate) fn query(&self) -> (&'static str, Vec<(&'static str, String)>) {
        if self.source == TrainingSource::Mistakes {
            let excluded = self.exclude_ids.iter();
            return (
                "/puzzles/mistakes/next",
                excluded.map(|id| ("exclude_ids", id.to_string())).collect(),
            );
        }
        let (route, mode) = self.mode.route();
        let mut query = Vec::new();
        if let Some(mode) = mode {
            query.push(("mode", mode.to_owned()));
        }
        query.push(("difficulty", self.difficulty.unwrap_or(0).to_string()));
        if let Some(motif) = &self.motif {
            query.push(("motif", motif.clone()));
        }
        // A mixed puzzle is served masked: its type stays hidden until the guess.
        if let Some(percentage) = self.positional_percentage {
            query.push(("positional_percentage", percentage.to_string()));
            query.push(("masked", "true".to_owned()));
        }
        if let Some(pieces) = self.pieces {
            query.push(("pieces", pieces.to_string()));
        }
        if let Some(moves) = self.opening_moves {
            query.push(("max_ply", (u16::from(moves) * 2).to_string()));
        }
        if let Some(filter) = &self.opening {
            query.push(("opening_family_key", filter.opening.clone()));
            if let Some(variation) = &filter.variation {
                query.push(("opening_node_key", variation.clone()));
            }
        }
        if let Some(tokens) = self.max_solution {
            query.push(("max_pv_length", tokens.to_string()));
        }
        (route, query)
    }
}

impl TrainingSettings {
    fn body(&self) -> Result<serde_json::Value, AccountError> {
        validate_filters(
            TrainingSource::Tactics,
            Some(self.difficulty),
            self.motif.as_deref(),
        )?;
        if !matches!(self.timer_mode.as_str(), "up" | "down")
            || !(MIN_TIMER_DURATION..=MAX_TIMER_DURATION).contains(&self.timer_duration)
            || !valid_positional_percentage(self.positional_percentage)
            || !PRE_MOVES.contains(self.pre_moves)
            || !PIECES.contains(self.pieces)
            || !OPENING_MOVES.contains(self.opening_moves)
            || !VOICE_SPEEDS.contains(&self.voice_speed)
        {
            return Err(AccountError::InvalidRequest);
        }
        Ok(serde_json::json!({
            "puzzle_difficulty_offset": self.difficulty,
            "selected_motif": self.motif,
            "show_timer": self.show_timer,
            "show_move_counter": self.show_move_counter,
            "timer_mode": self.timer_mode,
            "timer_duration": self.timer_duration,
            "is_rated_default": self.rated_default,
            "show_moves_on_board": self.show_moves,
            "positional_percentage": self.positional_percentage,
            "num_pre_moves": self.pre_moves,
            "pieceless_pieces": self.pieces,
            "opening_blunder_max_moves": self.opening_moves,
            "show_opening_blunder_moves": self.show_opening_moves,
            "move_announcer_enabled": self.voice_output,
            "move_announcer_speed": f64::from(self.voice_speed) / 100.0 * NORMAL_VOICE_SPEED,
        }))
    }
}

/// The offered speed closest to the account's value.
fn read_voice_speed(value: &serde_json::Value) -> u8 {
    let percent = value
        .as_f64()
        .map_or(100.0, |speed| speed / NORMAL_VOICE_SPEED * 100.0);
    VOICE_SPEEDS
        .into_iter()
        .min_by(|a, b| {
            let distance = |speed: &u8| (f64::from(*speed) - percent).abs();
            distance(a).total_cmp(&distance(b))
        })
        .unwrap_or(100)
}

pub(crate) fn settings(body: &[u8]) -> Result<TrainingSettings, AccountError> {
    #[derive(Deserialize)]
    struct Wire {
        puzzle_difficulty_offset: serde_json::Value,
        selected_motif: Option<serde_json::Value>,
        show_timer: bool,
        #[serde(default)]
        show_move_counter: serde_json::Value,
        timer_mode: serde_json::Value,
        timer_duration: serde_json::Value,
        #[serde(default)]
        is_rated_default: serde_json::Value,
        #[serde(default)]
        show_moves_on_board: serde_json::Value,
        #[serde(default)]
        show_entrance_move: serde_json::Value,
        #[serde(default)]
        positional_percentage: serde_json::Value,
        #[serde(default)]
        num_pre_moves: serde_json::Value,
        #[serde(default)]
        pieceless_pieces: serde_json::Value,
        #[serde(default)]
        opening_blunder_max_moves: serde_json::Value,
        #[serde(default)]
        show_opening_blunder_moves: serde_json::Value,
        #[serde(default)]
        move_announcer_enabled: serde_json::Value,
        #[serde(default)]
        move_announcer_speed: serde_json::Value,
        #[serde(default)]
        last_training_config: serde_json::Value,
    }
    let wire: Wire = serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    Ok(TrainingSettings {
        difficulty: wire
            .puzzle_difficulty_offset
            .as_i64()
            .and_then(|value| i32::try_from(value).ok())
            .filter(|value| TRAINING_DIFFICULTIES.contains(value))
            .unwrap_or(0),
        motif: wire.selected_motif.and_then(|value| {
            value
                .as_str()
                .filter(|name| valid_motif(name))
                .map(str::to_owned)
        }),
        show_timer: wire.show_timer,
        show_move_counter: wire.show_move_counter.as_bool().unwrap_or(false),
        timer_mode: wire
            .timer_mode
            .as_str()
            .filter(|value| matches!(*value, "up" | "down"))
            .unwrap_or("up")
            .into(),
        timer_duration: wire
            .timer_duration
            .as_u64()
            .filter(|value| {
                (u64::from(MIN_TIMER_DURATION)..=u64::from(MAX_TIMER_DURATION)).contains(value)
            })
            .map_or(DEFAULT_TIMER_DURATION, |value| value as u32),
        // The server's default: puzzles are rated unless the user turned it off.
        rated_default: wire.is_rated_default.as_bool().unwrap_or(true),
        // The website's default: the board stays still while solving.
        show_moves: wire.show_moves_on_board.as_bool().unwrap_or(false),
        // The website's default: the entrance move is shown.
        show_entrance_move: wire.show_entrance_move.as_bool().unwrap_or(true),
        // The server snaps a stored share to the step and clamps it to the mixed range.
        positional_percentage: wire.positional_percentage.as_i64().map_or(
            DEFAULT_POSITIONAL_PERCENTAGE,
            |value| {
                let step = i64::from(POSITIONAL_PERCENTAGE_STEP);
                let snapped = (value.saturating_add(step / 2)).div_euclid(step) * step;
                snapped.clamp(
                    i64::from(MIN_POSITIONAL_PERCENTAGE),
                    i64::from(MAX_POSITIONAL_PERCENTAGE),
                ) as u8
            },
        ),
        pre_moves: PRE_MOVES.read(&wire.num_pre_moves),
        pieces: PIECES.read(&wire.pieceless_pieces),
        opening_moves: OPENING_MOVES.read(&wire.opening_blunder_max_moves),
        show_opening_moves: wire.show_opening_blunder_moves.as_bool().unwrap_or(false),
        voice_output: wire.move_announcer_enabled.as_bool().unwrap_or(false),
        voice_speed: read_voice_speed(&wire.move_announcer_speed),
        last_quickstart: runs::last_quickstart(&wire.last_training_config),
    })
}

pub(crate) fn motifs(body: &[u8]) -> Result<Vec<String>, AccountError> {
    #[derive(Deserialize)]
    struct Wire {
        motifs: Vec<serde_json::Value>,
    }
    let wire: Wire = serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    let mut names = Vec::new();
    for value in wire.motifs {
        if let Some(name) = value
            .get("name")
            .and_then(serde_json::Value::as_str)
            .filter(|name| valid_motif(name))
        {
            if !names.iter().any(|value| value == name) {
                names.push(name.to_owned());
            }
        }
        if names.len() == MAX_TRAINING_MOTIFS {
            break;
        }
    }
    Ok(names)
}

/// A variation of an opening the website has opening blunder puzzles for.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpeningVariation {
    pub key: String,
    /// English, without the opening's name: "Najdorf Variation, English Attack".
    pub name: String,
    pub count: u32,
    /// Other spellings of the name, some with the opening's name before them.
    pub aliases: Vec<String>,
}

/// An opening the website has opening blunder puzzles for. The catalogue's spellings of it are left
/// out: they also hold the names of its variations, which would find the opening instead.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingOpening {
    pub key: String,
    /// English, as Studio names openings everywhere.
    pub name: String,
    pub count: u32,
    pub popular: bool,
    pub variations: Vec<OpeningVariation>,
}

/// The website's catalogue of openings. An entry Studio cannot use is left out alone; when
/// none of the entries sent can be used, that is an error, not an empty choice.
pub(crate) fn openings(body: &[u8]) -> Result<Vec<TrainingOpening>, AccountError> {
    #[derive(Deserialize)]
    struct Wire {
        families: Vec<serde_json::Value>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Family {
        family_key: String,
        label: String,
        count: u32,
        popular: bool,
        nodes: Vec<serde_json::Value>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Node {
        node_key: String,
        label: String,
        count: u32,
        search_aliases: Vec<String>,
    }
    // "base" is the website's own mark for an opening without a variation, not a name.
    let usable = |key: &str, name: &str| {
        valid_opening_key(key)
            && valid_opening_name(name)
            && !name.trim().eq_ignore_ascii_case("base")
            && key.split(VARIATION_SEPARATOR).all(|part| part != "base")
    };
    let aliases = |names: Vec<String>| -> Vec<String> {
        let names = names.into_iter().filter(|name| valid_opening_name(name));
        names.take(MAX_OPENING_ALIASES).collect()
    };
    let wire: Wire = serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    let sent = wire.families.len();
    let families = wire.families.into_iter().filter_map(|value| {
        let family: Family = serde_json::from_value(value).ok()?;
        if !usable(&family.family_key, &family.label) {
            return None;
        }
        Some(TrainingOpening {
            key: family.family_key,
            name: family.label,
            count: family.count,
            popular: family.popular,
            variations: family
                .nodes
                .into_iter()
                .filter_map(|value| serde_json::from_value::<Node>(value).ok())
                .filter(|node| usable(&node.node_key, &node.label))
                .take(MAX_OPENING_VARIATIONS)
                .map(|node| OpeningVariation {
                    key: node.node_key,
                    name: node.label,
                    count: node.count,
                    aliases: aliases(node.search_aliases),
                })
                .collect(),
        })
    });
    let openings: Vec<_> = families.take(MAX_OPENINGS).collect();
    if openings.is_empty() && sent > 0 {
        return Err(AccountError::Server);
    }
    Ok(openings)
}

fn valid_opening_name(value: &str) -> bool {
    !value.trim().is_empty()
        && value.len() <= MAX_OPENING_NAME_LENGTH
        && !value.chars().any(char::is_control)
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingPuzzle {
    pub id: i32,
    pub source: TrainingSource,
    // The position before the opponent's entrance move; the decision position without one.
    pub pre_entrance_fen: String,
    // Only an evaluation puzzle has none: the position itself is the question.
    pub entrance_move: Option<String>,
    pub decision_fen: String,
    pub side_to_move: TrainingSide,
    // Missing for a masked mixed puzzle: the server withholds its rating until it is classified.
    pub puzzle_rating: Option<f64>,
    // `0` for a masked mixed puzzle, whose solution length is withheld too, and for an evaluation
    // puzzle, which is solved without moves.
    pub solution_ply_count: u8,
    // Missing until a mixed puzzle is classified.
    pub kind: Option<TrainingPuzzleType>,
    // The game around a pre-moves or opening blunder puzzle; none for the other types.
    pub game: Option<TrainingGame>,
    // Whether the server rates this puzzle, once a first submission, also one that was only too
    // short, or a hint after it has fixed that for the account.
    pub rated_pin: Option<bool>,
}

/// A game from the initial position, as a puzzle shows it: before a pre-moves puzzle the moves up
/// to and including the opponent's entrance move, around an opening blunder the opening, which runs
/// on past the blunder so that its end gives nothing away.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingGame {
    /// SAN.
    pub moves: Vec<String>,
    /// The half-move the puzzle's decision position stands after, from 1: the entrance move or the
    /// blunder.
    pub ply: u16,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TrainingSide {
    White,
    Black,
}

#[derive(Deserialize)]
struct PuzzleWire {
    id: i64,
    puzzle_type: String,
    go_deeper_rated_pin: Option<bool>,
    tactic_puzzle: Option<TacticWire>,
    positional_puzzle: Option<PositionalWire>,
    mixed_puzzle: Option<MixedWire>,
    pre_moves_puzzle: Option<VisualizationWire>,
    pieceless_puzzle: Option<VisualizationWire>,
    opening_blunder_puzzle: Option<VisualizationWire>,
    evaluation_puzzle: Option<EvaluationWire>,
    strategy_puzzle: Option<StrategyWire>,
}

#[derive(Deserialize)]
struct TacticWire {
    tactic_rating: f64,
    fen_position: String,
    principal_variation: String,
}

#[derive(Deserialize)]
struct PositionalWire {
    positional_rating: f64,
    fen_position: String,
    principal_variation: String,
}

/// The three visualization types. A pieceless puzzle has no game; an opening blunder's position is
/// the one after the blunder, and its line starts with the refutation instead of an entrance move.
#[derive(Deserialize)]
struct VisualizationWire {
    rating: f64,
    fen_position: String,
    principal_variation: String,
    game_moves: Option<String>,
    full_game_moves: Option<String>,
    puzzle_ply: Option<u16>,
}

/// An evaluation puzzle's position is the one to judge.
#[derive(Deserialize)]
struct EvaluationWire {
    rating: f64,
    fen_position: String,
}

/// A conversion or resistance puzzle. The server withholds its solution move.
#[derive(Deserialize)]
struct StrategyWire {
    rating: f64,
    fen_position: String,
    entrance_move: String,
}

/// The website's masked mixed serve: the position and the entrance move, nothing about the type.
#[derive(Deserialize)]
struct MixedWire {
    fen_position: String,
    entrance_move: Option<String>,
}

fn position(fen: &str) -> Result<Chess, AccountError> {
    let fen: Fen = fen.parse().map_err(|_| AccountError::Server)?;
    fen.into_position(CastlingMode::Standard)
        .map_err(|_| AccountError::Server)
}

fn uci(token: &str) -> Result<UciMove, AccountError> {
    // Null moves, drops, SAN and noncanonical promotions are outside this contract.
    let bytes = token.as_bytes();
    if !(bytes.len() == 4 || bytes.len() == 5)
        || !matches!(bytes[0], b'a'..=b'h')
        || !matches!(bytes[1], b'1'..=b'8')
        || !matches!(bytes[2], b'a'..=b'h')
        || !matches!(bytes[3], b'1'..=b'8')
        || (bytes.len() == 5 && !matches!(bytes[4], b'q' | b'r' | b'b' | b'n'))
        || (bytes.len() == 5 && !matches!(bytes[3], b'1' | b'8'))
    {
        return Err(AccountError::Server);
    }
    token.parse().map_err(|_| AccountError::Server)
}

fn play(pos: &mut Chess, token: &str) -> Result<String, AccountError> {
    let mv = uci(token)?.to_move(pos).map_err(|_| AccountError::Server)?;
    let canonical = UciMove::from_standard(&mv).to_string();
    pos.play_unchecked(&mv);
    Ok(canonical)
}

/// Plays one SAN move of a game and returns it as shakmaty writes it, with its UCI spelling.
pub(crate) fn play_san(pos: &mut Chess, token: &str) -> Result<(String, String), AccountError> {
    let san = SanPlus::from_ascii(token.as_bytes()).map_err(|_| AccountError::Server)?;
    let mv = san.san.to_move(pos).map_err(|_| AccountError::Server)?;
    let uci = UciMove::from_standard(&mv).to_string();
    let san = SanPlus::from_move_and_play_unchecked(pos, &mv).to_string();
    Ok((san, uci))
}

/// Whether two positions are the same one: pieces, side to move, castling rights and a legal en
/// passant capture, as the renderer's `getBoardState` compares them.
pub(crate) fn same_position(a: &Chess, b: &Chess) -> bool {
    a.board() == b.board()
        && a.turn() == b.turn()
        && a.castles().castling_rights() == b.castles().castling_rights()
        && a.ep_square(EnPassantMode::Legal) == b.ep_square(EnPassantMode::Legal)
}

/// The position after the first `ply` moves of a game, all of them legal.
pub(crate) fn game_position(moves: &[String], ply: usize) -> Option<Chess> {
    let mut pos = Chess::default();
    for token in moves.get(..ply)? {
        play_san(&mut pos, token).ok()?;
    }
    Some(pos)
}

/// A pre-moves puzzle: the game must lead to the position before the entrance move, which ends it.
fn pre_moves_puzzle(
    id: i32,
    source: TrainingSource,
    wire: VisualizationWire,
) -> Result<TrainingPuzzle, AccountError> {
    let game = wire.game_moves.ok_or(AccountError::Server)?;
    let tokens: Vec<&str> = game.split_whitespace().collect();
    if tokens.len() >= MAX_TRAINING_GAME_PLIES {
        return Err(AccountError::Server);
    }
    let mut pos = Chess::default();
    let mut moves = tokens
        .iter()
        .map(|token| play_san(&mut pos, token).map(|(san, _)| san))
        .collect::<Result<Vec<_>, _>>()?;
    if !same_position(&pos, &position(&wire.fen_position)?) {
        return Err(AccountError::Server);
    }
    let line: Vec<&str> = wire.principal_variation.split_whitespace().collect();
    if line.len() < 2 {
        return Err(AccountError::Server);
    }
    let entrance = uci(line[0])?
        .to_move(&pos)
        .map_err(|_| AccountError::Server)?;
    moves.push(SanPlus::from_move_and_play_unchecked(&mut pos, &entrance).to_string());
    let ply = u16::try_from(moves.len()).map_err(|_| AccountError::Server)?;
    let mut puzzle = training_puzzle(
        id,
        source,
        wire.fen_position,
        &line,
        Some(wire.rating),
        Some(TrainingPuzzleType::PreMoves),
    )?;
    puzzle.game = Some(TrainingGame { moves, ply });
    Ok(puzzle)
}

/// An opening blunder: the blunder is the move into the puzzle's position, so it takes the place
/// of the entrance move other puzzles have.
fn opening_blunder_puzzle(
    id: i32,
    source: TrainingSource,
    wire: VisualizationWire,
) -> Result<TrainingPuzzle, AccountError> {
    let ply = wire.puzzle_ply.ok_or(AccountError::Server)?;
    let blunder = usize::from(ply);
    let game = wire
        .full_game_moves
        .filter(|moves| !moves.trim().is_empty())
        .or(wire.game_moves)
        .ok_or(AccountError::Server)?;
    let mut pos = Chess::default();
    let mut moves = Vec::new();
    let mut entrance = None;
    for token in game.split_whitespace().take(blunder.max(MAX_OPENING_PLIES)) {
        let before = pos.clone();
        match play_san(&mut pos, token) {
            Ok((san, uci)) => {
                moves.push(san);
                if moves.len() == blunder {
                    if !same_position(&pos, &position(&wire.fen_position)?) {
                        return Err(AccountError::Server);
                    }
                    let fen = Fen::from_position(before, EnPassantMode::Legal).to_string();
                    entrance = Some((fen, uci));
                }
            }
            // The game after the blunder only surrounds it: what is legal of it is shown.
            Err(_) if moves.len() >= blunder => break,
            Err(error) => return Err(error),
        }
    }
    let (fen, entrance) = entrance.ok_or(AccountError::Server)?;
    let mut line = vec![entrance.as_str()];
    line.extend(wire.principal_variation.split_whitespace());
    if line.len() < 2 {
        return Err(AccountError::Server);
    }
    let mut puzzle = training_puzzle(
        id,
        source,
        fen,
        &line,
        Some(wire.rating),
        Some(TrainingPuzzleType::OpeningBlunder),
    )?;
    puzzle.game = Some(TrainingGame { moves, ply });
    Ok(puzzle)
}

/// Builds the DTO from the position before the entrance move. The solution line beyond the
/// entrance move is used only for its length and is never kept.
fn training_puzzle(
    id: i32,
    source: TrainingSource,
    fen: String,
    line: &[&str],
    rating: Option<f64>,
    kind: Option<TrainingPuzzleType>,
) -> Result<TrainingPuzzle, AccountError> {
    let (entrance, solution) = line.split_first().ok_or(AccountError::Server)?;
    for token in line {
        uci(token)?;
    }
    if rating.is_some_and(|value| !value.is_finite()) {
        return Err(AccountError::Server);
    }
    let mut pos = position(&fen)?;
    play(&mut pos, entrance)?;
    Ok(TrainingPuzzle {
        id,
        source,
        pre_entrance_fen: fen,
        entrance_move: Some(entrance.to_string()),
        decision_fen: Fen::from_position(pos.clone(), EnPassantMode::Legal).to_string(),
        side_to_move: side_to_move(&pos),
        puzzle_rating: rating,
        solution_ply_count: solution.len().min(MAX_TRAINING_SUBMISSION_PLIES) as u8,
        kind,
        game: None,
        rated_pin: None,
    })
}

fn side_to_move(pos: &Chess) -> TrainingSide {
    match pos.turn() {
        Color::White => TrainingSide::White,
        Color::Black => TrainingSide::Black,
    }
}

fn evaluation_puzzle(
    id: i32,
    source: TrainingSource,
    wire: EvaluationWire,
) -> Result<TrainingPuzzle, AccountError> {
    if !wire.rating.is_finite() {
        return Err(AccountError::Server);
    }
    let pos = position(&wire.fen_position)?;
    let fen = Fen::from_position(pos.clone(), EnPassantMode::Legal).to_string();
    Ok(TrainingPuzzle {
        id,
        source,
        pre_entrance_fen: fen.clone(),
        entrance_move: None,
        decision_fen: fen,
        side_to_move: side_to_move(&pos),
        puzzle_rating: Some(wire.rating),
        solution_ply_count: 0,
        kind: Some(TrainingPuzzleType::Evaluation),
        game: None,
        rated_pin: None,
    })
}

fn strategy_puzzle(
    id: i32,
    source: TrainingSource,
    wire: Option<StrategyWire>,
    kind: TrainingPuzzleType,
) -> Result<TrainingPuzzle, AccountError> {
    let wire = wire.ok_or(AccountError::Server)?;
    let mut puzzle = training_puzzle(
        id,
        source,
        wire.fen_position,
        &[&wire.entrance_move],
        Some(wire.rating),
        Some(kind),
    )?;
    puzzle.solution_ply_count = 1;
    Ok(puzzle)
}

/// One served puzzle object: a puzzle of a known type, or, when `masked` allows it, a mixed puzzle
/// whose type is still hidden.
fn puzzle_object(
    wire: PuzzleWire,
    source: TrainingSource,
    masked: bool,
) -> Result<TrainingPuzzle, AccountError> {
    let id = i32::try_from(wire.id)
        .ok()
        .filter(|id| *id > 0)
        .ok_or(AccountError::Server)?;
    let rated_pin = wire.go_deeper_rated_pin;
    let puzzle = match wire.puzzle_type.as_str() {
        "TACTIC" => {
            let tactic = wire.tactic_puzzle.ok_or(AccountError::Server)?;
            let line: Vec<&str> = tactic.principal_variation.split_whitespace().collect();
            if line.len() < 2 {
                return Err(AccountError::Server);
            }
            training_puzzle(
                id,
                source,
                tactic.fen_position,
                &line,
                Some(tactic.tactic_rating),
                Some(TrainingPuzzleType::Tactic),
            )
        }
        "POSITIONAL" => {
            let positional = wire.positional_puzzle.ok_or(AccountError::Server)?;
            let line: Vec<&str> = positional.principal_variation.split_whitespace().collect();
            if line.len() != ONE_DECISION_PV_TOKENS {
                return Err(AccountError::Server);
            }
            training_puzzle(
                id,
                source,
                positional.fen_position,
                &line,
                Some(positional.positional_rating),
                Some(TrainingPuzzleType::Positional),
            )
        }
        "PRE_MOVES" => pre_moves_puzzle(
            id,
            source,
            wire.pre_moves_puzzle.ok_or(AccountError::Server)?,
        ),
        "PIECELESS" => {
            let pieceless = wire.pieceless_puzzle.ok_or(AccountError::Server)?;
            let line: Vec<&str> = pieceless.principal_variation.split_whitespace().collect();
            if line.len() < 2 {
                return Err(AccountError::Server);
            }
            training_puzzle(
                id,
                source,
                pieceless.fen_position,
                &line,
                Some(pieceless.rating),
                Some(TrainingPuzzleType::Pieceless),
            )
        }
        "OPENING_BLUNDER" => opening_blunder_puzzle(
            id,
            source,
            wire.opening_blunder_puzzle.ok_or(AccountError::Server)?,
        ),
        "EVALUATION" => evaluation_puzzle(
            id,
            source,
            wire.evaluation_puzzle.ok_or(AccountError::Server)?,
        ),
        "CONVERSION" => strategy_puzzle(
            id,
            source,
            wire.strategy_puzzle,
            TrainingPuzzleType::Conversion,
        ),
        "RESISTANCE" => strategy_puzzle(
            id,
            source,
            wire.strategy_puzzle,
            TrainingPuzzleType::Resistance,
        ),
        "MIXED" if masked => {
            let mixed = wire.mixed_puzzle.ok_or(AccountError::Server)?;
            let entrance = mixed.entrance_move.ok_or(AccountError::Server)?;
            // Only the entrance move: the solution length stays hidden too.
            training_puzzle(id, source, mixed.fen_position, &[&entrance], None, None)
        }
        _ => Err(AccountError::Server),
    }?;
    Ok(TrainingPuzzle {
        rated_pin,
        ..puzzle
    })
}

/// A next-puzzle answer. Each mode accepts only what it asked for: a mixed request may also get
/// a puzzle the server already revealed; mistakes contain every type Studio solves.
pub(crate) fn puzzle(
    body: &[u8],
    source: TrainingSource,
    mode: TrainingMode,
) -> Result<Option<TrainingPuzzle>, AccountError> {
    let wire: Option<PuzzleWire> =
        serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    let Some(wire) = wire else {
        return if source == TrainingSource::Mistakes {
            Ok(None)
        } else {
            Err(AccountError::Server)
        };
    };
    let masked = source == TrainingSource::Tactics && mode == TrainingMode::Mixed;
    let puzzle = puzzle_object(wire, source, masked)?;
    let accepted = matches!(
        (source, mode, puzzle.kind),
        (TrainingSource::Mistakes, _, Some(_))
            | (
                _,
                TrainingMode::Mixed,
                None | Some(TrainingPuzzleType::Tactic | TrainingPuzzleType::Positional)
            )
            | (_, TrainingMode::Tactic, Some(TrainingPuzzleType::Tactic))
            | (
                _,
                TrainingMode::Positional,
                Some(TrainingPuzzleType::Positional)
            )
            | (
                _,
                TrainingMode::PreMoves,
                Some(TrainingPuzzleType::PreMoves)
            )
            | (
                _,
                TrainingMode::Pieceless,
                Some(TrainingPuzzleType::Pieceless)
            )
            | (
                _,
                TrainingMode::OpeningBlunder,
                Some(TrainingPuzzleType::OpeningBlunder)
            )
            | (
                _,
                TrainingMode::Evaluation,
                Some(TrainingPuzzleType::Evaluation)
            )
            | (
                _,
                TrainingMode::Conversion,
                Some(TrainingPuzzleType::Conversion)
            )
            | (
                _,
                TrainingMode::Resistance,
                Some(TrainingPuzzleType::Resistance)
            )
    );
    if !accepted {
        return Err(AccountError::Server);
    }
    Ok(Some(puzzle))
}

/// A type guess for a mixed puzzle, bound to the masked puzzle it was made for.
#[derive(Clone, Debug, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TrainingClassifyRequest {
    pub puzzle_id: i32,
    pub decision_fen: String,
    pub guess: TrainingPuzzleType,
}

/// The server's answer to a guess: its first committed guess (which wins over a later one), the
/// real type, and the now unmasked puzzle.
#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingClassification {
    pub classified_as: TrainingPuzzleType,
    pub resolved_type: TrainingPuzzleType,
    pub correct: bool,
    pub puzzle: TrainingPuzzle,
}

pub(crate) fn classify_body(
    request: &TrainingClassifyRequest,
) -> Result<serde_json::Value, AccountError> {
    if request.puzzle_id <= 0 {
        return Err(AccountError::InvalidRequest);
    }
    position(&request.decision_fen).map_err(|_| AccountError::InvalidRequest)?;
    let guess = request
        .guess
        .guess_wire()
        .ok_or(AccountError::InvalidRequest)?;
    Ok(serde_json::json!({ "classified_as": guess }))
}

pub(crate) fn classification(
    body: &[u8],
    request: &TrainingClassifyRequest,
) -> Result<TrainingClassification, AccountError> {
    #[derive(Deserialize)]
    struct Wire {
        classified_as: String,
        resolved_type: String,
        puzzle: PuzzleWire,
    }
    let wire: Wire = serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    let classified_as =
        TrainingPuzzleType::from_wire(&wire.classified_as).ok_or(AccountError::Server)?;
    let resolved_type =
        TrainingPuzzleType::from_wire(&wire.resolved_type).ok_or(AccountError::Server)?;
    let puzzle = puzzle_object(wire.puzzle, TrainingSource::Tactics, false)?;
    if puzzle.id != request.puzzle_id
        || puzzle.decision_fen != request.decision_fen
        || puzzle.kind != Some(resolved_type)
    {
        return Err(AccountError::Server);
    }
    Ok(TrainingClassification {
        classified_as,
        resolved_type,
        correct: classified_as == resolved_type,
        puzzle,
    })
}

#[derive(Clone, Debug, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TrainingSubmission {
    pub puzzle_id: i32,
    pub source: TrainingSource,
    pub decision_fen: String,
    pub tree: TrainingTreeNode,
    pub elapsed_ms: u32,
    pub solution_shown: bool,
    // The user's Rated/Unrated choice; only a tactic without the shown solution can be rated.
    pub rated: bool,
    pub idempotency_key: String,
    pub motif: Option<String>,
    /// The puzzle's type; a mixed puzzle is submitted only once it is classified.
    pub kind: TrainingPuzzleType,
    /// The committed type guess of a mixed puzzle.
    pub classified_as: Option<TrainingPuzzleType>,
    /// The answer's place in the opening; only an opening blunder has one, and always.
    pub opening: Option<TrainingOpeningAnswer>,
    // The estimated evaluation in pawns from White's side, in whole tenths; only an evaluation
    // puzzle has one, and always: it is answered with a number and an empty tree.
    pub evaluation_guess: Option<f64>,
    /// The interface language, such as `de-DE`: the verdict's explanation is asked for in it.
    pub language: String,
}

/// Which move of an opening was named as the blunder. `TrainingSubmission::decision_fen` is then the
/// position after that move, where the submitted line starts.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TrainingOpeningAnswer {
    /// The half-move named, from 1; none only when the solution was asked for before any answer.
    pub selected_ply: Option<u16>,
    /// The position after the real blunder, which the verdict's solution is read from.
    pub solution_fen: String,
}

impl TrainingSubmission {
    /// The position the verdict's solution starts from.
    pub(crate) fn solution_fen(&self) -> &str {
        self.opening
            .as_ref()
            .map_or(&self.decision_fen, |opening| &opening.solution_fen)
    }

    /// Where the answer is sent.
    pub(crate) fn route(&self) -> String {
        match self.kind {
            TrainingPuzzleType::Evaluation => {
                format!("/puzzles/evaluation/{}/submit", self.puzzle_id)
            }
            _ => format!("/puzzles/{}/submit", self.puzzle_id),
        }
    }

    /// The server's answer to this submission.
    pub(crate) fn verdict(&self, body: &[u8]) -> Result<TrainingVerdict, AccountError> {
        let mut verdict = match self.evaluation_guess {
            Some(guess) => evaluation_verdict(body, (!self.solution_shown).then_some(guess)),
            None => verdict(body, self.solution_fen(), self.solution_shown),
        }?;
        // A puzzle that goes on is not explained yet.
        if !verdict.too_short {
            verdict.explanation = explanation::explanation(
                body,
                self.puzzle_id,
                self.kind,
                &self.decision_fen,
                website_language(&self.language),
            );
        }
        Ok(verdict)
    }

    /// An opening answer belongs to an opening blunder and names a move once a line is entered.
    fn valid_opening(&self) -> bool {
        let Some(opening) = &self.opening else {
            return self.kind != TrainingPuzzleType::OpeningBlunder;
        };
        self.kind == TrainingPuzzleType::OpeningBlunder
            && position(&opening.solution_fen).is_ok()
            && match opening.selected_ply {
                Some(ply) => (1..=MAX_TRAINING_GAME_PLIES).contains(&usize::from(ply)),
                None => self.tree.r#move.is_empty(),
            }
    }
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, Type)]
#[serde(deny_unknown_fields)]
pub(crate) struct TrainingTreeNode {
    pub r#move: String,
    pub children: Vec<TrainingTreeNode>,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(crate) enum SubmitBody {
    Line(LineBody),
    Evaluation(EvaluationBody),
}

/// An evaluation puzzle's answer; the server refuses any other field.
#[derive(Debug, Serialize)]
pub(crate) struct EvaluationBody {
    eval_guess: f64,
    time_taken_ms: u32,
    is_rated: bool,
    is_revealed: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct LineBody {
    variation_tree: TrainingTreeNode,
    time_taken_ms: u32,
    is_rated: bool,
    solution_shown: bool,
    motif: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    classified_as: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    selected_ply: Option<u16>,
}

/// `tree` with canonical moves when it is a submission the server takes from `decision_fen`: legal
/// moves within its bounds. An empty tree stands only for a shown solution.
pub(crate) fn canonical_tree(
    tree: &TrainingTreeNode,
    decision_fen: &str,
    solution_shown: bool,
) -> Result<TrainingTreeNode, AccountError> {
    let pos = position(decision_fen).map_err(|_| AccountError::InvalidRequest)?;
    fn validate(
        node: &TrainingTreeNode,
        mut pos: Chess,
        depth: usize,
        count: &mut usize,
    ) -> Result<TrainingTreeNode, AccountError> {
        *count += 1;
        // Seven plies, one solver continuation and at most ten opponent replies.
        if depth > MAX_TRAINING_SUBMISSION_PLIES
            || *count > MAX_TRAINING_SUBMISSION_NODES
            || node.children.len() > MAX_TRAINING_CHILDREN
            || (depth.is_multiple_of(2) && node.children.len() > 1)
        {
            return Err(AccountError::InvalidRequest);
        }
        let canonical = play(&mut pos, &node.r#move).map_err(|_| AccountError::InvalidRequest)?;
        let mut children: Vec<TrainingTreeNode> = Vec::with_capacity(node.children.len());
        for child in &node.children {
            let child = validate(child, pos.clone(), depth + 1, count)?;
            if children
                .iter()
                .any(|sibling| sibling.r#move == child.r#move)
            {
                return Err(AccountError::InvalidRequest);
            }
            children.push(child);
        }
        Ok(TrainingTreeNode {
            r#move: canonical,
            children,
        })
    }
    if tree.r#move.is_empty() {
        if !solution_shown || !tree.children.is_empty() {
            return Err(AccountError::InvalidRequest);
        }
        return Ok(tree.clone());
    }
    validate(tree, pos, 1, &mut 0)
}

/// Whether `value` is an answer the server's scale has: a whole tenth of a pawn within its ends.
pub(crate) fn valid_evaluation_guess(value: f64) -> bool {
    let steps = value * EVALUATION_STEPS_PER_PAWN;
    value.abs() <= MAX_EVALUATION && (steps - steps.round()).abs() < SAME_EVALUATION
}

pub(crate) fn submit_body(request: &TrainingSubmission) -> Result<SubmitBody, AccountError> {
    validate_filters(request.source, None, request.motif.as_deref())?;
    if request.puzzle_id <= 0
        || request.elapsed_ms > MAX_TRAINING_DURATION_MS
        || request.idempotency_key.len() > 36
        || uuid::Uuid::parse_str(&request.idempotency_key).is_err()
        || (request.source == TrainingSource::Mistakes && request.classified_as.is_some())
        || (request.kind.is_one_decision() && !request.tree.children.is_empty())
        || !request.valid_opening()
        || request.evaluation_guess.is_some() != (request.kind == TrainingPuzzleType::Evaluation)
    {
        return Err(AccountError::InvalidRequest);
    }
    let is_rated =
        request.rated && request.source == TrainingSource::Tactics && !request.solution_shown;
    if let Some(guess) = request.evaluation_guess {
        if !valid_evaluation_guess(guess)
            || !request.tree.r#move.is_empty()
            || !request.tree.children.is_empty()
            || request.classified_as.is_some()
            || request.motif.is_some()
            || position(&request.decision_fen).is_err()
        {
            return Err(AccountError::InvalidRequest);
        }
        return Ok(SubmitBody::Evaluation(EvaluationBody {
            eval_guess: guess,
            time_taken_ms: request.elapsed_ms,
            is_rated,
            is_revealed: request.solution_shown,
        }));
    }
    let classified_as = request
        .classified_as
        .map(|guess| guess.guess_wire().ok_or(AccountError::InvalidRequest))
        .transpose()?;
    let variation_tree =
        canonical_tree(&request.tree, &request.decision_fen, request.solution_shown)?;
    Ok(SubmitBody::Line(LineBody {
        variation_tree,
        time_taken_ms: request.elapsed_ms,
        is_rated,
        solution_shown: request.solution_shown,
        motif: request.motif.clone(),
        classified_as,
        selected_ply: request
            .opening
            .as_ref()
            .and_then(|opening| opening.selected_ply),
    }))
}

/// A hint for the position reached by `moves` (UCI) from the puzzle's decision position.
#[derive(Clone, Debug, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct TrainingHintRequest {
    pub puzzle_id: i32,
    pub decision_fen: String,
    pub moves: Vec<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct HintBody {
    fen: String,
    moves: Vec<String>,
}

/// The server replays `moves` itself and compares the position with `fen`, so both are built here
/// from legal moves rather than taken from the renderer.
pub(crate) fn hint_body(request: &TrainingHintRequest) -> Result<HintBody, AccountError> {
    if request.puzzle_id <= 0 || request.moves.len() > MAX_TRAINING_SUBMISSION_PLIES {
        return Err(AccountError::InvalidRequest);
    }
    let mut pos = position(&request.decision_fen).map_err(|_| AccountError::InvalidRequest)?;
    let moves = request
        .moves
        .iter()
        .map(|token| play(&mut pos, token))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| AccountError::InvalidRequest)?;
    Ok(HintBody {
        fen: Fen::from_position(pos, EnPassantMode::Legal).to_string(),
        moves,
    })
}

#[derive(Deserialize)]
struct HintWire {
    from_square: Option<String>,
}

/// The source square of the best move, or `None` when the server has no hint for the position.
pub(crate) fn hint_square(body: &[u8]) -> Result<Option<String>, AccountError> {
    let wire: HintWire = serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    wire.from_square
        .map(|square| {
            Square::from_ascii(square.as_bytes())
                .map(|square| square.to_string())
                .map_err(|_| AccountError::Server)
        })
        .transpose()
}

/// Why the server judged a submission as it did, as the website words it. Moves are English SAN.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(
    tag = "code",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum TrainingFeedback {
    Correct,
    NoMistakes,
    Incorrect,
    PlayerMoveNotBest {
        san: String,
    },
    IllegalMove {
        san: String,
    },
    PlayerMated,
    Draw {
        detail: Option<TrainingDrawDetail>,
    },
    OpponentDefenseWeak {
        sans: Vec<String>,
    },
    OpponentResponseMissing,
    /// The line was too short. A submission that may continue stays in solving with its own notice,
    /// so a verdict carries this only as the final answer.
    LineTooShort,
    /// The moves were right or only too short; the puzzle's type was guessed wrong.
    Misclassified,
    /// Another move of the opening was the blunder; `actual` and `selected` are full moves.
    /// `san` is the refutation, played as `move_number`, by Black when `black`.
    WrongPosition {
        actual: u32,
        selected: u32,
        // Spelled out because the exported type does not follow `rename_all_fields`.
        #[serde(rename = "moveNumber")]
        move_number: u32,
        black: bool,
        san: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingDrawDetail {
    pub kind: TrainingDrawKind,
    pub san: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TrainingDrawKind {
    Stalemate,
    InsufficientMaterial,
    ThreefoldRepetition,
    FiftyMoves,
}

// Mirrors the server's feedback move bounds (`FeedbackMove`, `MovesFeedbackParams`).
pub(crate) const MAX_FEEDBACK_SAN_LENGTH: usize = 32;
pub(crate) const MAX_FEEDBACK_MOVES: usize = 10;

/// One standard-chess SAN move, written back in shakmaty's canonical spelling.
fn feedback_san(value: &serde_json::Value) -> Option<String> {
    let text = value.as_str()?;
    if text.is_empty() || text.len() > MAX_FEEDBACK_SAN_LENGTH {
        return None;
    }
    let san = SanPlus::from_ascii(text.as_bytes()).ok()?;
    matches!(san.san, San::Normal { .. } | San::Castle(_)).then(|| san.to_string())
}

/// A move with its number as the server writes it: `6.Nxe5` or `6...Nxe4`.
fn numbered_move(value: &serde_json::Value) -> Option<(u32, bool, String)> {
    let (number, rest) = value.as_str()?.split_once('.')?;
    let san = rest.trim_start_matches('.').trim();
    Some((
        number.trim().parse().ok()?,
        rest.starts_with(".."),
        feedback_san(&serde_json::Value::from(san))?,
    ))
}

/// The descriptor Studio words, or `None` for a code or parameters outside that set.
fn feedback(
    code: &str,
    params: Option<&serde_json::Value>,
    detail: Option<&serde_json::Value>,
) -> Option<TrainingFeedback> {
    let param = |name: &str| params.and_then(|params| params.get(name));
    Some(match code {
        "correct" => TrainingFeedback::Correct,
        "no_mistakes" => TrainingFeedback::NoMistakes,
        "incorrect" => TrainingFeedback::Incorrect,
        "player_move_not_best" => TrainingFeedback::PlayerMoveNotBest {
            san: feedback_san(param("move")?)?,
        },
        "illegal_move" => TrainingFeedback::IllegalMove {
            san: feedback_san(param("move")?)?,
        },
        "player_mated" => TrainingFeedback::PlayerMated,
        "draw" => TrainingFeedback::Draw {
            detail: match detail {
                None | Some(serde_json::Value::Null) => None,
                Some(detail) => Some(TrainingDrawDetail {
                    kind: match detail.get("kind")?.as_str()? {
                        "stalemate" => TrainingDrawKind::Stalemate,
                        "insufficient_material" => TrainingDrawKind::InsufficientMaterial,
                        "threefold_repetition" => TrainingDrawKind::ThreefoldRepetition,
                        "fifty_moves" => TrainingDrawKind::FiftyMoves,
                        _ => return None,
                    },
                    san: feedback_san(detail.get("move")?)?,
                }),
            },
        },
        "opponent_defense_weak" => {
            let moves = param("moves")?.as_array()?;
            if moves.is_empty() || moves.len() > MAX_FEEDBACK_MOVES {
                return None;
            }
            TrainingFeedback::OpponentDefenseWeak {
                sans: moves.iter().map(feedback_san).collect::<Option<_>>()?,
            }
        }
        "opponent_response_missing" => TrainingFeedback::OpponentResponseMissing,
        "line_too_short" => TrainingFeedback::LineTooShort,
        "misclassified" => TrainingFeedback::Misclassified,
        "wrong_position" => {
            let full_move = |name| param(name)?.as_u64().and_then(|n| u32::try_from(n).ok());
            let (move_number, black, san) = numbered_move(param("move")?)?;
            TrainingFeedback::WrongPosition {
                actual: full_move("actual")?,
                selected: full_move("selected")?,
                move_number,
                black,
                san,
            }
        }
        _ => return None,
    })
}

#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TrainingVerdict {
    pub is_correct: bool,
    pub too_short: bool,
    pub rating_change: f64,
    pub player_rating: Option<f64>,
    pub puzzle_rating: f64,
    pub rated: bool,
    pub rating_pending: bool,
    pub feedback: TrainingFeedback,
    pub correct_variation: Vec<String>,
    pub incorrect_move: Option<String>,
    pub correct_move: Option<String>,
    pub incorrect_move_path: Option<Vec<i32>>,
    // The numbers of an evaluation puzzle; none for the other types and in older records.
    #[serde(default)]
    pub evaluation: Option<EvaluationVerdict>,
    // Shown with the answer only: a record kept for the Coach never holds one.
    #[serde(default)]
    pub explanation: Option<TrainingExplanation>,
}

/// How an estimate compares with the engine, in pawns from White's side.
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(crate) struct EvaluationVerdict {
    // None with a shown solution: the number sent with it is only where the slider stood.
    pub guess: Option<f64>,
    // What the guess was graded against, never beyond the ends of the scale.
    pub actual: f64,
    // The engine's real value where it lies beyond the scale.
    pub uncapped: Option<f64>,
    // The accepted range, both ends included.
    pub lower: f64,
    pub upper: f64,
    // Stockfish's search depth behind the value.
    pub depth: Option<u32>,
}

/// The estimates accepted for `actual`, as the server's `compute_evaluation_bounds` grades them and
/// the website shows them: 40 % of the value but at least 0.7 pawns to either side, each end rounded
/// to a tenth with ties outward, within the ends of the scale.
pub(crate) fn accepted_evaluations(actual: f64) -> (f64, f64) {
    // Whole millionths of a pawn decide the ties free of float noise.
    const UNITS: f64 = 1e6;
    const STEP: i64 = 100_000;
    let tolerance = (actual.abs() * 0.4).max(0.7);
    let units = |value: f64| (value * UNITS).round() as i64;
    let lower = -(STEP / 2 - units(actual - tolerance)).div_euclid(STEP);
    let upper = (units(actual + tolerance) + STEP / 2).div_euclid(STEP);
    let pawns = |steps: i64| {
        (steps as f64 / EVALUATION_STEPS_PER_PAWN).clamp(-MAX_EVALUATION, MAX_EVALUATION)
    };
    (pawns(lower), pawns(upper))
}

/// The verdict on an evaluation puzzle. It is already stored, so what Studio only shows beside the
/// numbers is dropped when it is unusable.
fn evaluation_verdict(body: &[u8], guess: Option<f64>) -> Result<TrainingVerdict, AccountError> {
    #[derive(Deserialize)]
    struct Wire {
        is_correct: bool,
        actual_eval: f64,
        #[serde(default)]
        uncapped_eval: serde_json::Value,
        rating_change: f64,
        player_rating: Option<f64>,
        puzzle_rating: f64,
        rated: Option<bool>,
        #[serde(default)]
        rating_pending: bool,
        #[serde(default)]
        engine_depth: serde_json::Value,
    }
    let wire: Wire = serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    let actual = wire.actual_eval;
    let (lower, upper) = accepted_evaluations(actual);
    Ok(TrainingVerdict {
        is_correct: wire.is_correct,
        too_short: false,
        rating_change: wire.rating_change,
        player_rating: wire.player_rating,
        puzzle_rating: wire.puzzle_rating,
        rated: wire.rated.unwrap_or(false),
        rating_pending: wire.rating_pending,
        feedback: if wire.is_correct {
            TrainingFeedback::Correct
        } else {
            TrainingFeedback::Incorrect
        },
        correct_variation: Vec::new(),
        incorrect_move: None,
        correct_move: None,
        incorrect_move_path: None,
        evaluation: Some(EvaluationVerdict {
            guess,
            actual,
            uncapped: wire
                .uncapped_eval
                .as_f64()
                .filter(|value| (value - actual).abs() > SAME_EVALUATION),
            lower,
            upper,
            depth: wire
                .engine_depth
                .as_u64()
                .and_then(|depth| u32::try_from(depth).ok()),
        }),
        explanation: None,
    })
}

#[derive(Deserialize)]
struct VerdictWire {
    is_correct: bool,
    #[serde(default)]
    is_on_path_too_short: bool,
    rating_change: f64,
    player_rating: Option<f64>,
    puzzle_rating: f64,
    rated: Option<bool>,
    #[serde(default)]
    rating_pending: bool,
    // Read loosely: a descriptor shape Studio does not know must not fail the stored verdict.
    #[serde(default)]
    feedback_descriptor: serde_json::Value,
    correct_variation: String,
    incorrect_move_uci: Option<String>,
    correct_move_uci: Option<String>,
    incorrect_move_path: Option<serde_json::Value>,
}

/// `solution_fen` is the position the puzzle's solution starts from. `solution_shown` makes the
/// verdict final: ChessRiddle never offers a go-deeper continuation after
/// a reveal, yet its final answer to a correct but too-short revealed line still carries
/// `is_on_path_too_short` (`go_deeper_eligible` and `final_on_path_too_short` on the server).
pub(crate) fn verdict(
    body: &[u8],
    solution_fen: &str,
    solution_shown: bool,
) -> Result<TrainingVerdict, AccountError> {
    let wire: VerdictWire = serde_json::from_slice(body).map_err(|_| AccountError::Server)?;
    let mut pos = position(solution_fen)?;
    let mut line: Vec<String> = wire
        .correct_variation
        .split_whitespace()
        .map(str::to_string)
        .collect();
    // The verdict is already stored. Bad optional move data must not make it retryable.
    if line.iter().any(|token| play(&mut pos, token).is_err()) {
        line.clear();
    }
    // The verdict is already stored: an unknown code or malformed parameters fall back to the
    // plain verdict, never to an error.
    let descriptor = &wire.feedback_descriptor;
    let feedback = descriptor
        .get("code")
        .and_then(serde_json::Value::as_str)
        .and_then(|code| feedback(code, descriptor.get("params"), descriptor.get("detail")))
        .unwrap_or(if wire.is_correct {
            TrainingFeedback::Correct
        } else {
            TrainingFeedback::Incorrect
        });
    Ok(TrainingVerdict {
        is_correct: wire.is_correct,
        too_short: wire.is_on_path_too_short && !solution_shown,
        rating_change: wire.rating_change,
        player_rating: wire.player_rating,
        puzzle_rating: wire.puzzle_rating,
        rated: wire.rated.unwrap_or(false),
        rating_pending: wire.rating_pending,
        feedback,
        correct_variation: line,
        incorrect_move: wire.incorrect_move_uci.filter(|token| uci(token).is_ok()),
        correct_move: wire.correct_move_uci.filter(|token| uci(token).is_ok()),
        incorrect_move_path: wire.incorrect_move_path.and_then(|value| {
            let path: Vec<i32> = serde_json::from_value(value).ok()?;
            ((path == [-1])
                || (!path.is_empty()
                    && path.len() < MAX_TRAINING_SUBMISSION_PLIES
                    && path.iter().all(|index| {
                        usize::try_from(*index).is_ok_and(|index| index < MAX_TRAINING_CHILDREN)
                    })))
            .then_some(path)
        }),
        evaluation: None,
        explanation: None,
    })
}

pub(crate) fn mistake_count(body: &[u8]) -> Result<u32, AccountError> {
    #[derive(Deserialize)]
    struct Count {
        count: u32,
    }
    serde_json::from_slice::<Count>(body)
        .map(|value| value.count)
        .map_err(|_| AccountError::Server)
}

/// Shared reader for the ChessRiddle JSON error envelope (`code`, `error.code`, `detail.code`,
/// and `details` / `error.details` / `detail.details`). Used by both training and Library sync.
pub(crate) struct ErrorEnvelope {
    value: serde_json::Value,
}

impl ErrorEnvelope {
    pub(crate) fn parse(body: &[u8]) -> Self {
        Self {
            value: serde_json::from_slice::<serde_json::Value>(body).unwrap_or_default(),
        }
    }

    pub(crate) fn code(&self) -> Option<&str> {
        self.value
            .get("code")
            .and_then(serde_json::Value::as_str)
            .or_else(|| {
                self.value
                    .pointer("/error/code")
                    .and_then(serde_json::Value::as_str)
            })
            .or_else(|| {
                self.value
                    .pointer("/detail/code")
                    .and_then(serde_json::Value::as_str)
            })
    }

    pub(crate) fn details(&self) -> Option<&serde_json::Value> {
        self.value
            .get("details")
            .filter(|v| v.is_object())
            .or_else(|| {
                self.value
                    .pointer("/error/details")
                    .filter(|v| v.is_object())
            })
            .or_else(|| {
                self.value
                    .pointer("/detail/details")
                    .filter(|v| v.is_object())
            })
    }

    pub(crate) fn reason(&self) -> Option<&str> {
        self.details()
            .and_then(|details| details.get("reason"))
            .and_then(serde_json::Value::as_str)
    }
}

pub(crate) fn server_error(status: u16, body: &[u8]) -> AccountError {
    let envelope = ErrorEnvelope::parse(body);
    let code = envelope.code();
    let reason = envelope.reason();
    // Specific reasons refine generic envelope codes such as CONFLICT and FORBIDDEN.
    let specific_reason = match (status, reason) {
        (403, Some("desktop_route_forbidden" | "desktop_settings_field_forbidden")) => {
            Some(AccountError::UpdateRequired)
        }
        (403, Some("tier_required")) => Some(AccountError::GoldRequired),
        (409, Some("submission_in_progress")) => Some(AccountError::SubmissionInProgress),
        // The key belongs to another request, so the same one would be refused again.
        (409, Some("idempotency_key_request_mismatch")) => Some(AccountError::InvalidRequest),
        _ => None,
    };
    if let Some(error) = specific_reason {
        return error;
    }
    match (status, code) {
        (404 | 503, Some("PUZZLE_FILTER_NO_MATCH")) => AccountError::NoMatch,
        (429, _) => AccountError::RateLimited,
        (403, Some("DAILY_LIMIT_REACHED")) => AccountError::DailyLimit,
        (403, Some("desktop_route_forbidden")) | (409, Some("CLIENT_UPDATE_REQUIRED")) => {
            AccountError::UpdateRequired
        }
        (409, Some("submission_in_progress")) => AccountError::SubmissionInProgress,
        (_, Some("ENGINE_TIMEOUT")) => match reason {
            Some("evaluation_pending") => AccountError::EvaluationPending,
            Some("evaluation_unverifiable") => AccountError::EvaluationUnverifiable,
            _ => AccountError::EngineTimeout,
        },
        (_, Some("ENGINE_BUSY")) => AccountError::EngineBusy,
        (_, Some("ENGINE_UNAVAILABLE")) => AccountError::EngineUnavailable,
        (401, _) => AccountError::Authentication,
        (400 | 422, _) => AccountError::InvalidRequest,
        _ => AccountError::Server,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn a_settings_change_sends_only_its_fields() {
        let settings = settings(&serde_json::to_vec(&json!({"puzzle_difficulty_offset":250,"selected_motif":null,"show_timer":true,"timer_mode":"down","timer_duration":180})).unwrap()).unwrap();
        let change = |fields: Vec<TrainingSettingField>| TrainingSettingsChange {
            settings: settings.clone(),
            fields,
        };
        assert_eq!(
            change(vec![TrainingSettingField::ShowMoves])
                .body()
                .unwrap(),
            json!({"show_moves_on_board": false})
        );
        assert_eq!(
            change(vec![
                TrainingSettingField::Motif,
                TrainingSettingField::RatedDefault
            ])
            .body()
            .unwrap(),
            json!({"selected_motif": null, "is_rated_default": true})
        );
        let every = [
            TrainingSettingField::Difficulty,
            TrainingSettingField::Motif,
            TrainingSettingField::ShowTimer,
            TrainingSettingField::ShowMoveCounter,
            TrainingSettingField::TimerMode,
            TrainingSettingField::TimerDuration,
            TrainingSettingField::RatedDefault,
            TrainingSettingField::ShowMoves,
            TrainingSettingField::PositionalPercentage,
            TrainingSettingField::PreMoves,
            TrainingSettingField::Pieces,
            TrainingSettingField::OpeningMoves,
            TrainingSettingField::ShowOpeningMoves,
            TrainingSettingField::VoiceOutput,
            TrainingSettingField::VoiceSpeed,
        ];
        assert_eq!(
            change(every.to_vec()).body().unwrap(),
            settings.body().unwrap()
        );
        assert_eq!(change(vec![]).body(), Err(AccountError::InvalidRequest));
        // Every value is validated, also one the change does not send.
        assert_eq!(
            TrainingSettingsChange {
                settings: TrainingSettings {
                    timer_mode: "sideways".into(),
                    ..settings.clone()
                },
                fields: vec![TrainingSettingField::ShowMoves],
            }
            .body(),
            Err(AccountError::InvalidRequest)
        );
    }

    #[test]
    fn settings_normalise_reads_and_validate_every_renderer_field() {
        let valid = json!({"puzzle_difficulty_offset":250,"selected_motif":"mateIn2","show_timer":true,"timer_mode":"down","timer_duration":180,"secret":"hidden"});
        let dto = settings(&serde_json::to_vec(&valid).unwrap()).unwrap();
        assert_eq!(dto.difficulty, 250);
        assert_eq!(dto.body().unwrap().as_object().unwrap().len(), 15);
        assert!(dto.rated_default);
        assert!(!dto.show_moves);
        // Shown unless the account turned it off on the website; Studio never writes it.
        assert!(dto.show_entrance_move);
        let mut hidden = valid.clone();
        hidden["show_entrance_move"] = json!(false);
        let hidden = settings(&serde_json::to_vec(&hidden).unwrap()).unwrap();
        assert!(!hidden.show_entrance_move);
        assert!(hidden.body().unwrap().get("show_entrance_move").is_none());
        assert_eq!(dto.body().unwrap()["show_moves_on_board"], false);
        let mut moves = valid.clone();
        moves["show_moves_on_board"] = json!(true);
        assert!(
            settings(&serde_json::to_vec(&moves).unwrap())
                .unwrap()
                .show_moves
        );
        assert_eq!(dto.body().unwrap()["is_rated_default"], true);
        let mut unrated = valid.clone();
        unrated["is_rated_default"] = json!(false);
        let unrated = settings(&serde_json::to_vec(&unrated).unwrap()).unwrap();
        assert!(!unrated.rated_default);
        assert_eq!(unrated.body().unwrap()["is_rated_default"], false);
        assert!(!dto.show_move_counter);
        assert_eq!(dto.body().unwrap()["show_move_counter"], false);
        assert_eq!(dto.body().unwrap()["selected_motif"], "mateIn2");
        assert_eq!(
            serde_json::to_value(&dto)
                .unwrap()
                .as_object()
                .unwrap()
                .len(),
            16
        );
        for (field, bad) in [
            ("puzzle_difficulty_offset", json!(42)),
            ("puzzle_difficulty_offset", json!(0.5)),
            ("selected_motif", json!("bad/value")),
            ("timer_mode", json!("other")),
            ("timer_duration", json!(0)),
            ("timer_duration", json!(3601)),
            ("timer_duration", json!(-1)),
        ] {
            let mut wire = valid.clone();
            wire[field] = bad;
            let normal = settings(&serde_json::to_vec(&wire).unwrap()).unwrap();
            match field {
                "puzzle_difficulty_offset" => assert_eq!(normal.difficulty, 0),
                "selected_motif" => assert_eq!(normal.motif, None),
                "timer_mode" => assert_eq!(normal.timer_mode, "up"),
                _ => assert_eq!(normal.timer_duration, 300),
            }
        }
        for difficulty in [-501, -1, 1, 501] {
            assert_eq!(
                TrainingSettings {
                    difficulty,
                    ..dto.clone()
                }
                .body(),
                Err(AccountError::InvalidRequest)
            );
        }
        for motif in ["", "a_b", "ä", &"a".repeat(51)] {
            assert_eq!(
                TrainingSettings {
                    motif: Some(motif.into()),
                    ..dto.clone()
                }
                .body(),
                Err(AccountError::InvalidRequest)
            );
            assert!(validate_filters(TrainingSource::Tactics, None, Some(motif)).is_err());
        }
        for mode in ["", "sideways"] {
            assert!(TrainingSettings {
                timer_mode: mode.into(),
                ..dto.clone()
            }
            .body()
            .is_err());
        }
        for duration in [0, 3601] {
            assert!(TrainingSettings {
                timer_duration: duration,
                ..dto.clone()
            }
            .body()
            .is_err());
        }
        assert!(validate_filters(TrainingSource::Mistakes, Some(0), None).is_err());
        assert!(validate_filters(TrainingSource::Mistakes, None, Some("fork")).is_err());
        let mut request = request();
        request.motif = Some("fork".into());
        assert_eq!(
            serde_json::to_value(submit_body(&request).unwrap()).unwrap()["motif"],
            "fork"
        );
        request.source = TrainingSource::Mistakes;
        assert!(submit_body(&request).is_err());
    }

    #[test]
    fn motifs_are_bounded_deduplicated_allowlisted_names() {
        let mut values = vec![
            json!({"name":"fork","secret":"hidden"}),
            json!({"name":"fork"}),
            json!({"name":"bad_motif"}),
            json!({"name":null}),
            json!({"name":""}),
            json!("raw"),
        ];
        values.extend((0..250).map(|index| json!({"name":format!("motif{index}")})));
        let result =
            motifs(&serde_json::to_vec(&json!({"motifs":values,"secret":"hidden"})).unwrap())
                .unwrap();
        assert_eq!(result.len(), 200);
        assert_eq!(result[0], "fork");
        assert_eq!(result[1], "motif0");
        for status in [404, 503] {
            assert_eq!(
                server_error(status, br#"{"code":"PUZZLE_FILTER_NO_MATCH"}"#),
                AccountError::NoMatch
            );
        }
        assert_eq!(
            server_error(403, br#"{"detail":{"code":"desktop_route_forbidden"}}"#),
            AccountError::UpdateRequired
        );
    }
    pub(super) const PUZZLE: &str =
        include_str!("chessriddle_training_samples/puzzle_response.json");
    pub(super) const VERDICT: &str =
        include_str!("chessriddle_training_samples/verdict_correct.json");

    fn chain(line: &[&str]) -> TrainingTreeNode {
        let mut children = vec![];
        for token in line.iter().rev() {
            children = vec![TrainingTreeNode {
                r#move: (*token).into(),
                children,
            }];
        }
        children.pop().unwrap_or(TrainingTreeNode {
            r#move: String::new(),
            children: vec![],
        })
    }

    fn line_body(request: &TrainingSubmission) -> LineBody {
        match submit_body(request).unwrap() {
            SubmitBody::Line(body) => body,
            SubmitBody::Evaluation(_) => panic!("expected a line"),
        }
    }

    fn request() -> TrainingSubmission {
        TrainingSubmission {
            puzzle_id: 1,
            source: TrainingSource::Tactics,
            decision_fen: puzzle(
                PUZZLE.as_bytes(),
                TrainingSource::Tactics,
                TrainingMode::Tactic,
            )
            .unwrap()
            .unwrap()
            .decision_fen,
            tree: chain(&["e7e5", "g1f3"]),
            elapsed_ms: 30000,
            solution_shown: false,
            rated: true,
            idempotency_key: "bfe2ba6e-b195-4e7d-8b1e-5919ac36a37c".into(),
            motif: None,
            kind: TrainingPuzzleType::Tactic,
            classified_as: None,
            opening: None,
            evaluation_guess: None,
            language: "en-US".into(),
        }
    }

    #[test]
    fn golden_requests_are_built_natively() {
        let mut request = request();
        assert_eq!(
            serde_json::to_value(submit_body(&request).unwrap()).unwrap(),
            serde_json::from_str::<Value>(include_str!(
                "chessriddle_training_samples/submit_request_line.json"
            ))
            .unwrap()
        );
        request.tree = chain(&[]);
        request.solution_shown = true;
        assert_eq!(
            serde_json::to_value(submit_body(&request).unwrap()).unwrap(),
            serde_json::from_str::<Value>(include_str!(
                "chessriddle_training_samples/submit_request_reveal.json"
            ))
            .unwrap()
        );
        request.solution_shown = false;
        assert!(submit_body(&request).is_err());
        request.tree = chain(&["e7e5"]);
        assert!(line_body(&request).is_rated);
        request.rated = false;
        assert!(!line_body(&request).is_rated);
        request.rated = true;
        request.source = TrainingSource::Mistakes;
        assert!(!line_body(&request).is_rated);
        for token in ["0000", "e7e5q", "Nf3", "a9a1"] {
            request.tree = chain(&[token]);
            assert!(submit_body(&request).is_err());
        }
        request.tree = chain(&["e7e5"; 8]);
        assert!(submit_body(&request).is_err());
        request.tree = chain(&["e7e5"]);
        request.elapsed_ms = 86_400_001;
        assert!(submit_body(&request).is_err());
        request.elapsed_ms = 1;
        request.idempotency_key = "bad".into();
        assert!(submit_body(&request).is_err());
    }

    #[test]
    fn branching_submissions_preserve_both_replies_and_reject_invalid_trees() {
        let mut request = request();
        request.tree.children = vec![chain(&["g1f3", "b8c6"]), chain(&["f1c4", "g8f6"])];
        let body = serde_json::to_value(submit_body(&request).unwrap()).unwrap();
        assert_eq!(
            body["variation_tree"],
            serde_json::to_value(&request.tree).unwrap()
        );
        assert_eq!(
            body["variation_tree"]["children"].as_array().unwrap().len(),
            2
        );
        let valid = request.tree.clone();
        let mut second_solver = valid.clone();
        second_solver.children[0].children.push(chain(&["g8f6"]));
        for tree in [
            second_solver,
            chain(&[
                "e7e5", "g1f3", "b8c6", "f1c4", "g8f6", "d2d3", "f8c5", "e1g1",
            ]),
            chain(&["e7e4"]),
            chain(&[]),
        ] {
            request.tree = tree;
            assert!(matches!(
                submit_body(&request),
                Err(AccountError::InvalidRequest)
            ));
        }
    }

    #[test]
    fn submission_child_limit_rejects_eleven_distinct_legal_replies() {
        let mut request = request();
        let replies = [
            "a2a3", "a2a4", "b2b3", "b2b4", "c2c3", "c2c4", "d2d3", "d2d4", "f2f3", "f2f4", "g1f3",
        ];
        let mut pos = position(&request.decision_fen).unwrap();
        play(&mut pos, &request.tree.r#move).unwrap();
        for reply in replies {
            assert!(play(&mut pos.clone(), reply).is_ok(), "{reply}");
        }
        request.tree.children = replies[..MAX_TRAINING_CHILDREN]
            .iter()
            .map(|reply| chain(&[reply]))
            .collect();
        assert!(submit_body(&request).is_ok());
        request
            .tree
            .children
            .push(chain(&[replies[MAX_TRAINING_CHILDREN]]));
        assert!(matches!(
            submit_body(&request),
            Err(AccountError::InvalidRequest)
        ));
    }

    #[test]
    fn submission_rejects_duplicate_siblings() {
        let mut request = request();
        request.tree.children = vec![chain(&["g1f3"]); 2];
        assert!(matches!(
            submit_body(&request),
            Err(AccountError::InvalidRequest)
        ));
    }

    #[test]
    fn submission_canonicalizes_both_castling_gestures() {
        for (fen, standard, rook) in [
            ("4k3/8/8/8/8/8/8/4K2R w K - 0 1", "e1g1", "e1h1"),
            ("4k3/8/8/8/8/8/8/R3K3 w Q - 0 1", "e1c1", "e1a1"),
            ("4k2r/8/8/8/8/8/8/4K3 b k - 0 1", "e8g8", "e8h8"),
            ("r3k3/8/8/8/8/8/8/4K3 b q - 0 1", "e8c8", "e8a8"),
        ] {
            for gesture in [standard, rook] {
                let mut request = request();
                request.decision_fen = fen.into();
                request.tree = chain(&[gesture]);
                assert_eq!(line_body(&request).variation_tree.r#move, standard);
            }
        }
    }

    #[test]
    fn submission_rejects_castling_aliases_as_duplicate_siblings() {
        let mut request = request();
        request.decision_fen = "4k3/8/8/8/8/8/8/4K2R b K - 0 1".into();
        request.tree = chain(&["e8d8", "e1g1"]);
        assert!(submit_body(&request).is_ok());
        request.tree.children = vec![chain(&["e1h1"])];
        assert_eq!(
            line_body(&request).variation_tree.children[0].r#move,
            "e1g1"
        );
        for gestures in [["e1g1", "e1h1"], ["e1h1", "e1g1"]] {
            request.tree.children = gestures.iter().map(|gesture| chain(&[gesture])).collect();
            assert!(matches!(
                submit_body(&request),
                Err(AccountError::InvalidRequest)
            ));
        }
    }

    #[test]
    fn move_counter_defaults_and_optional_verdict_paths_are_allowlisted() {
        let mut wire = json!({"puzzle_difficulty_offset":0,"show_timer":false,"timer_mode":"up","timer_duration":300});
        for value in [Value::Null, json!("true"), json!(1), json!(false)] {
            wire["show_move_counter"] = value;
            assert!(
                !settings(&serde_json::to_vec(&wire).unwrap())
                    .unwrap()
                    .show_move_counter
            );
        }
        wire["show_move_counter"] = json!(true);
        assert_eq!(
            settings(&serde_json::to_vec(&wire).unwrap())
                .unwrap()
                .body()
                .unwrap()["show_move_counter"],
            true
        );
        let mut wire: Value = serde_json::from_str(VERDICT).unwrap();
        for path in [json!([-1]), json!([1, 0]), json!([0, 1, 0])] {
            wire["incorrect_move_path"] = path.clone();
            let dto = verdict(
                &serde_json::to_vec(&wire).unwrap(),
                &request().decision_fen,
                false,
            )
            .unwrap();
            assert_eq!(serde_json::to_value(dto.incorrect_move_path).unwrap(), path);
        }
        for path in [
            json!([-2]),
            json!([-1, 0]),
            json!([10]),
            json!("broken"),
            json!([]),
        ] {
            wire["incorrect_move_path"] = path;
            let dto = verdict(
                &serde_json::to_vec(&wire).unwrap(),
                &request().decision_fen,
                false,
            )
            .unwrap();
            assert!(dto.incorrect_move_path.is_none());
            assert!(dto.is_correct);
        }
    }

    #[test]
    fn puzzle_dto_has_only_allowlisted_keys_and_no_solution() {
        let puzzle = puzzle(
            PUZZLE.as_bytes(),
            TrainingSource::Tactics,
            TrainingMode::Tactic,
        )
        .unwrap()
        .unwrap();
        let dto = serde_json::to_value(&puzzle).unwrap();
        let mut keys: Vec<_> = dto
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "decisionFen",
                "entranceMove",
                "game",
                "id",
                "kind",
                "preEntranceFen",
                "puzzleRating",
                "ratedPin",
                "sideToMove",
                "solutionPlyCount",
                "source"
            ]
        );
        let serialized = dto.to_string();
        for hidden in [
            "e7e5",
            "g1f3",
            "b8c6",
            "explanation",
            "future_field",
            "principal_variation",
        ] {
            assert!(!serialized.contains(hidden));
        }
        assert_eq!(puzzle.solution_ply_count, 3);
        assert_eq!(dto["sideToMove"], "black");
        assert_eq!(dto["kind"], "tactic");
    }

    fn positional_wire() -> Value {
        json!({
            "id": 7,
            "puzzle_type": "POSITIONAL",
            "explanation": "Improve the worst piece.",
            "positional_puzzle": {
                "positional_rating": 1610,
                "fen_position": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                "principal_variation": "e2e4 c7c5",
                "evaluation": 0.2,
                "rating_deviation": 80,
                "popularity": 3
            }
        })
    }

    fn mixed_wire() -> Value {
        json!({
            "id": 7,
            "puzzle_type": "MIXED",
            "mixed_puzzle": {
                "fen_position": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                "entrance_move": "e2e4"
            }
        })
    }

    fn parse(
        wire: &Value,
        source: TrainingSource,
        mode: TrainingMode,
    ) -> Result<TrainingPuzzle, AccountError> {
        puzzle(&serde_json::to_vec(wire).unwrap(), source, mode).map(Option::unwrap)
    }

    #[test]
    fn positional_puzzles_take_one_move_and_carry_their_rating() {
        let dto = parse(
            &positional_wire(),
            TrainingSource::Tactics,
            TrainingMode::Positional,
        )
        .unwrap();
        assert_eq!(dto.kind, Some(TrainingPuzzleType::Positional));
        assert_eq!(dto.puzzle_rating, Some(1610.0));
        assert_eq!(dto.solution_ply_count, 1);
        assert_eq!(dto.entrance_move.as_deref(), Some("e2e4"));
        assert!(!serde_json::to_string(&dto).unwrap().contains("c7c5"));
        // A one-decision puzzle is the entrance move plus exactly one move.
        let mut long = positional_wire();
        long["positional_puzzle"]["principal_variation"] = json!("e2e4 c7c5 g1f3");
        assert_eq!(
            parse(&long, TrainingSource::Tactics, TrainingMode::Positional).unwrap_err(),
            AccountError::Server
        );
        // Mistakes may hold positional puzzles once the server serves them to this build.
        assert_eq!(
            parse(
                &positional_wire(),
                TrainingSource::Mistakes,
                TrainingMode::Tactic
            )
            .unwrap()
            .kind,
            Some(TrainingPuzzleType::Positional)
        );
    }

    #[test]
    fn masked_mixed_puzzles_have_no_type_rating_or_length() {
        let dto = parse(&mixed_wire(), TrainingSource::Tactics, TrainingMode::Mixed).unwrap();
        assert_eq!(dto.kind, None);
        assert_eq!(dto.puzzle_rating, None);
        assert_eq!(dto.solution_ply_count, 0);
        assert_eq!(
            dto.decision_fen,
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"
        );
        // A mixed request may also get a puzzle the server already revealed, of either type.
        let tactic: Value = serde_json::from_str(PUZZLE).unwrap();
        assert_eq!(
            parse(&tactic, TrainingSource::Tactics, TrainingMode::Mixed)
                .unwrap()
                .kind,
            Some(TrainingPuzzleType::Tactic)
        );
        assert_eq!(
            parse(
                &positional_wire(),
                TrainingSource::Tactics,
                TrainingMode::Mixed
            )
            .unwrap()
            .kind,
            Some(TrainingPuzzleType::Positional)
        );
        let mut entrance = mixed_wire();
        entrance["mixed_puzzle"]["entrance_move"] = Value::Null;
        assert!(parse(&entrance, TrainingSource::Tactics, TrainingMode::Mixed).is_err());
        entrance["mixed_puzzle"]["entrance_move"] = json!("e2e5");
        assert!(parse(&entrance, TrainingSource::Tactics, TrainingMode::Mixed).is_err());
    }

    #[test]
    fn each_mode_accepts_only_the_puzzles_it_asked_for() {
        let tactic: Value = serde_json::from_str(PUZZLE).unwrap();
        for (wire, source, mode) in [
            (
                &positional_wire(),
                TrainingSource::Tactics,
                TrainingMode::Tactic,
            ),
            (&mixed_wire(), TrainingSource::Tactics, TrainingMode::Tactic),
            (&tactic, TrainingSource::Tactics, TrainingMode::Positional),
            (
                &mixed_wire(),
                TrainingSource::Tactics,
                TrainingMode::Positional,
            ),
            (
                &mixed_wire(),
                TrainingSource::Mistakes,
                TrainingMode::Tactic,
            ),
        ] {
            assert_eq!(
                parse(wire, source, mode).unwrap_err(),
                AccountError::Server,
                "{source:?} {mode:?}"
            );
        }
    }

    fn next(source: TrainingSource, mode: TrainingMode) -> TrainingNextRequest {
        TrainingNextRequest {
            source,
            mode,
            exclude_ids: vec![],
            difficulty: None,
            motif: None,
            positional_percentage: None,
            pieces: None,
            opening_moves: None,
            opening: None,
            max_solution: None,
        }
    }

    fn najdorf() -> OpeningFilter {
        OpeningFilter {
            opening: "sicilian-defense".into(),
            variation: Some("najdorf-variation--english-attack".into()),
        }
    }

    #[test]
    fn an_opening_belongs_to_opening_blunders_and_is_a_key_of_the_catalogue() {
        let asked = |source, mode, opening| TrainingNextRequest {
            opening_moves: (mode == TrainingMode::OpeningBlunder).then_some(8),
            opening: Some(opening),
            ..next(source, mode)
        };
        let whole = OpeningFilter {
            variation: None,
            ..najdorf()
        };
        for filter in [najdorf(), whole.clone()] {
            let request = asked(
                TrainingSource::Tactics,
                TrainingMode::OpeningBlunder,
                filter,
            );
            assert_eq!(request.validate(), Ok(()), "{request:?}");
        }
        for (source, mode) in [
            (TrainingSource::Tactics, TrainingMode::Tactic),
            (TrainingSource::Tactics, TrainingMode::PreMoves),
            (TrainingSource::Mistakes, TrainingMode::Tactic),
        ] {
            assert!(
                asked(source, mode, najdorf()).validate().is_err(),
                "{mode:?}"
            );
        }
        for key in ["", "Sicilian Defense", "a&b=c", &"a".repeat(201)] {
            for filter in [
                OpeningFilter {
                    opening: key.into(),
                    ..najdorf()
                },
                OpeningFilter {
                    variation: Some(key.into()),
                    ..najdorf()
                },
            ] {
                let request = asked(
                    TrainingSource::Tactics,
                    TrainingMode::OpeningBlunder,
                    filter,
                );
                assert!(request.validate().is_err(), "{request:?}");
            }
        }
        let (_, query) =
            asked(TrainingSource::Tactics, TrainingMode::OpeningBlunder, whole).query();
        assert!(query.contains(&("opening_family_key", "sicilian-defense".into())));
        assert!(!query.iter().any(|(name, _)| *name == "opening_node_key"));
    }

    #[test]
    fn the_opening_catalogue_leaves_out_only_what_it_cannot_use() {
        let node = |key: &str, label: &str| json!({"nodeKey": key, "label": label, "count": 3, "searchAliases": [label, ""]});
        let family = |key: &str, label: &str, nodes: Vec<Value>| {
            json!({"familyKey": key, "label": label, "count": 9, "popular": true,
                "searchAliases": [label], "nodes": nodes})
        };
        let body = json!({"version": 1, "families": [
            family("sicilian-defense", "Sicilian Defense", vec![
                node("najdorf-variation", "Najdorf Variation"),
                node("base", "Main"),
                node("najdorf-variation--base", "Najdorf Variation, Main"),
                node("main", " BASE "),
                node("long", &"a".repeat(301)),
                node("control", "Two\nlines"),
                node("Bad Key", "Bad"),
                json!({"nodeKey": "no-count"}),
            ]),
            family("base", "Base", vec![]),
            json!({"familyKey": "broken"}),
            family("ruy-lopez", "Ruy Lopez", vec![]),
        ]});
        let openings = openings(body.to_string().as_bytes()).unwrap();
        let keys: Vec<&str> = openings
            .iter()
            .map(|opening| opening.key.as_str())
            .collect();
        assert_eq!(keys, ["sicilian-defense", "ruy-lopez"]);
        assert_eq!(
            openings[0].variations,
            [OpeningVariation {
                key: "najdorf-variation".into(),
                name: "Najdorf Variation".into(),
                count: 3,
                aliases: vec!["Najdorf Variation".into()],
            }]
        );
        for unusable in [
            json!({}),
            json!({"families": [{"key": "sicilian-defense"}]}),
        ] {
            let read = super::openings(unusable.to_string().as_bytes());
            assert_eq!(read, Err(AccountError::Server));
        }
        assert_eq!(super::openings(br#"{"families": []}"#), Ok(vec![]));
    }

    #[test]
    fn next_filters_belong_to_their_mode() {
        use TrainingMode::{
            Evaluation, Mixed, OpeningBlunder, Pieceless, Positional, PreMoves, Tactic,
        };
        use TrainingSource::{Mistakes, Tactics};
        type Filters = (Option<&'static str>, Option<u8>, Option<u8>, Option<u8>);
        let built = |source, mode, (motif, share, pieces, opening): Filters| TrainingNextRequest {
            motif: motif.map(str::to_owned),
            positional_percentage: share,
            pieces,
            opening_moves: opening,
            ..next(source, mode)
        };
        for (source, mode, filters) in [
            (Tactics, Tactic, (Some("fork"), None, None, None)),
            (Tactics, Positional, (None, None, None, None)),
            (Tactics, Mixed, (None, Some(10), None, None)),
            (Tactics, Mixed, (None, Some(90), None, None)),
            (Tactics, PreMoves, (None, None, None, None)),
            (Tactics, Pieceless, (None, None, Some(4), None)),
            (Tactics, Pieceless, (None, None, Some(10), None)),
            (Tactics, OpeningBlunder, (None, None, None, Some(4))),
            (Tactics, OpeningBlunder, (None, None, None, Some(20))),
            (Tactics, Evaluation, (None, None, None, None)),
            (Mistakes, Tactic, (None, None, None, None)),
        ] {
            let request = built(source, mode, filters);
            assert_eq!(request.validate(), Ok(()), "{request:?}");
        }
        for (source, mode, filters) in [
            (Tactics, Positional, (Some("fork"), None, None, None)),
            (Tactics, PreMoves, (Some("fork"), None, None, None)),
            (Tactics, Evaluation, (Some("fork"), None, None, None)),
            (Tactics, Mixed, (Some("fork"), Some(50), None, None)),
            (Tactics, Mixed, (None, None, None, None)),
            (Tactics, Tactic, (None, Some(50), None, None)),
            (Tactics, Positional, (None, Some(50), None, None)),
            (Tactics, Mixed, (None, Some(0), None, None)),
            (Tactics, Mixed, (None, Some(55), None, None)),
            (Tactics, Mixed, (None, Some(100), None, None)),
            (Tactics, Pieceless, (None, None, None, None)),
            (Tactics, Pieceless, (None, None, Some(3), None)),
            (Tactics, Pieceless, (None, None, Some(11), None)),
            (Tactics, PreMoves, (None, None, Some(6), None)),
            (Tactics, OpeningBlunder, (None, None, None, None)),
            (Tactics, OpeningBlunder, (None, None, None, Some(3))),
            (Tactics, OpeningBlunder, (None, None, None, Some(21))),
            (Tactics, Pieceless, (None, None, Some(6), Some(8))),
            (Mistakes, Positional, (None, None, None, None)),
            (Mistakes, Mixed, (None, Some(50), None, None)),
            (Mistakes, Pieceless, (None, None, Some(6), None)),
        ] {
            let request = built(source, mode, filters);
            assert_eq!(
                request.validate(),
                Err(AccountError::InvalidRequest),
                "{request:?}"
            );
        }
    }

    #[test]
    fn a_longest_solution_belongs_to_the_modes_that_take_one() {
        use TrainingMode::{
            Conversion, Evaluation, Mixed, OpeningBlunder, Pieceless, Positional, PreMoves,
            Resistance, Tactic,
        };
        let asked = |source, mode, tokens| TrainingNextRequest {
            positional_percentage: (mode == Mixed).then_some(50),
            pieces: (mode == Pieceless).then_some(4),
            opening_moves: (mode == OpeningBlunder).then_some(6),
            max_solution: Some(tokens),
            ..next(source, mode)
        };
        for mode in [Tactic, PreMoves, Pieceless, OpeningBlunder] {
            let request = asked(TrainingSource::Tactics, mode, 4);
            assert_eq!(request.validate(), Ok(()), "{mode:?}");
            let (_, query) = request.query();
            assert!(query.contains(&("max_pv_length", "4".into())), "{mode:?}");
            for tokens in [0, 13] {
                assert!(asked(TrainingSource::Tactics, mode, tokens)
                    .validate()
                    .is_err());
            }
        }
        for mode in [Positional, Mixed, Evaluation, Conversion, Resistance] {
            let refused = asked(TrainingSource::Tactics, mode, 4).validate();
            assert_eq!(refused, Err(AccountError::InvalidRequest), "{mode:?}");
        }
        assert!(asked(TrainingSource::Mistakes, Tactic, 4)
            .validate()
            .is_err());
    }

    #[test]
    fn each_mode_asks_its_own_route() {
        use TrainingMode::{
            Conversion, Evaluation, Mixed, OpeningBlunder, Pieceless, PreMoves, Resistance, Tactic,
        };
        let spelled = |request: &TrainingNextRequest| {
            let (route, query) = request.query();
            let query: Vec<String> = query.iter().map(|(k, v)| format!("{k}={v}")).collect();
            format!("{route}?{}", query.join("&"))
        };
        let tactics = |mode| TrainingNextRequest {
            difficulty: Some(250),
            ..next(TrainingSource::Tactics, mode)
        };
        assert_eq!(
            spelled(&TrainingNextRequest {
                motif: Some("fork".into()),
                ..tactics(Tactic)
            }),
            "/puzzles/next?mode=tactic&difficulty=250&motif=fork"
        );
        assert_eq!(
            spelled(&TrainingNextRequest {
                positional_percentage: Some(30),
                ..tactics(Mixed)
            }),
            "/puzzles/next?mode=mixed&difficulty=250&positional_percentage=30&masked=true"
        );
        assert_eq!(
            spelled(&tactics(Evaluation)),
            "/puzzles/evaluation/next?difficulty=250"
        );
        assert_eq!(
            spelled(&tactics(Conversion)),
            "/puzzles/conversion/next?difficulty=250"
        );
        assert_eq!(
            spelled(&tactics(Resistance)),
            "/puzzles/resistance/next?difficulty=250"
        );
        assert_eq!(
            spelled(&tactics(PreMoves)),
            "/puzzles/pre-moves/next?difficulty=250"
        );
        assert_eq!(
            spelled(&TrainingNextRequest {
                pieces: Some(6),
                ..tactics(Pieceless)
            }),
            "/puzzles/pieceless/next?difficulty=250&pieces=6"
        );
        assert_eq!(
            spelled(&TrainingNextRequest {
                opening_moves: Some(8),
                ..tactics(OpeningBlunder)
            }),
            "/puzzles/opening-blunder/next?difficulty=250&max_ply=16"
        );
        assert_eq!(
            spelled(&TrainingNextRequest {
                opening_moves: Some(8),
                opening: Some(najdorf()),
                ..tactics(OpeningBlunder)
            }),
            "/puzzles/opening-blunder/next?difficulty=250&max_ply=16\
             &opening_family_key=sicilian-defense\
             &opening_node_key=najdorf-variation--english-attack"
        );
        assert_eq!(
            spelled(&TrainingNextRequest {
                exclude_ids: vec![3, 9],
                ..next(TrainingSource::Mistakes, Tactic)
            }),
            "/puzzles/mistakes/next?exclude_ids=3&exclude_ids=9"
        );
    }

    /// 1.e4 e5 2.Nf3 Nc6 3.Bc4, then 3...Nf6 enters the puzzle.
    fn pre_moves_wire() -> Value {
        json!({"id": 11, "puzzle_type": "PRE_MOVES", "pre_moves_puzzle": {
            "fen_position": "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3",
            "principal_variation": "g8f6 f3g5 d7d5 e4d5",
            "rating": 1480, "rating_deviation": 90,
            "game_moves": "e4 e5 Nf3 Nc6 Bc4", "puzzle_ply": 5
        }})
    }

    /// 1.e4 e5 2.Nf3 f6 is the blunder; 3.Nxe5 refutes it.
    fn opening_wire() -> Value {
        json!({"id": 12, "puzzle_type": "OPENING_BLUNDER", "opening_blunder_puzzle": {
            "fen_position": "rnbqkbnr/pppp2pp/5p2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3",
            "principal_variation": "f3e5 f6e5 d1h5",
            "rating": 1510, "rating_deviation": 90,
            "game_moves": "e4 e5 Nf3 f6", "full_game_moves": "e4 e5 Nf3 f6 Bc4 Nc6 O-O", "puzzle_ply": 4
        }})
    }

    fn served(wire: &Value, mode: TrainingMode) -> Result<Option<TrainingPuzzle>, AccountError> {
        puzzle(
            &serde_json::to_vec(wire).unwrap(),
            TrainingSource::Tactics,
            mode,
        )
    }

    #[test]
    fn a_pre_moves_puzzle_carries_the_game_up_to_its_entrance_move() {
        let puzzle = served(&pre_moves_wire(), TrainingMode::PreMoves)
            .unwrap()
            .unwrap();
        assert_eq!(puzzle.kind, Some(TrainingPuzzleType::PreMoves));
        assert_eq!(puzzle.puzzle_rating, Some(1480.0));
        assert_eq!(puzzle.entrance_move.as_deref(), Some("g8f6"));
        assert_eq!(puzzle.solution_ply_count, 3);
        assert!(matches!(puzzle.side_to_move, TrainingSide::White));
        let game = puzzle.game.unwrap();
        assert_eq!(game.moves, ["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6"]);
        assert_eq!(game.ply, 6);
        assert!(same_position(
            &game_position(&game.moves, 6).unwrap(),
            &position(&puzzle.decision_fen).unwrap()
        ));
        for (field, bad) in [
            ("game_moves", json!("e4 e5 Nf3 Nc6")),
            ("game_moves", json!("e4 e5 Nf3 Nc6 Ke3")),
            ("game_moves", json!(null)),
            ("principal_variation", json!("g8f6")),
            // The same pieces, but the served position has no castling rights.
            (
                "fen_position",
                json!("r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b - - 3 3"),
            ),
            ("principal_variation", json!("g8g5 f3g5")),
        ] {
            let mut wire = pre_moves_wire();
            wire["pre_moves_puzzle"][field] = bad;
            let answer = served(&wire, TrainingMode::PreMoves);
            assert!(matches!(answer, Err(AccountError::Server)), "{wire}");
        }
    }

    #[test]
    fn an_en_passant_capture_is_part_of_the_position() {
        // 1.e4 e6 2.e5 f5: exf6 is legal only with the en passant square.
        let served_as = |ep: &str| {
            let mut wire = opening_wire();
            wire["opening_blunder_puzzle"]["fen_position"] = json!(format!(
                "rnbqkbnr/pppp2pp/4p3/4Pp2/8/8/PPPP1PPP/RNBQKBNR w KQkq {ep} 0 3"
            ));
            wire["opening_blunder_puzzle"]["full_game_moves"] = json!("e4 e6 e5 f5");
            wire["opening_blunder_puzzle"]["principal_variation"] = json!("e5f6");
            served(&wire, TrainingMode::OpeningBlunder)
        };
        assert!(served_as("f6").is_ok());
        assert!(matches!(served_as("-"), Err(AccountError::Server)));
    }

    #[test]
    fn black_solves_when_white_blundered() {
        // 1.f3 e5 2.g4 allows 2...Qh4#.
        let served_as = |side: &str| {
            let mut wire = opening_wire();
            wire["opening_blunder_puzzle"]["fen_position"] = json!(format!(
                "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR {side} KQkq - 0 2"
            ));
            wire["opening_blunder_puzzle"]["game_moves"] = json!("f3 e5 g4");
            wire["opening_blunder_puzzle"]["full_game_moves"] = json!("f3 e5 g4 Nc6 Bg2");
            wire["opening_blunder_puzzle"]["puzzle_ply"] = json!(3);
            wire["opening_blunder_puzzle"]["principal_variation"] =
                json!(if side == "b" { "d8h4" } else { "g1h3" });
            served(&wire, TrainingMode::OpeningBlunder)
        };
        let puzzle = served_as("b").unwrap().unwrap();
        assert!(matches!(puzzle.side_to_move, TrainingSide::Black));
        assert_eq!(puzzle.entrance_move.as_deref(), Some("g2g4"));
        assert_eq!(puzzle.game.unwrap().ply, 3);
        // The same pieces with the other side to move are another position.
        assert!(matches!(served_as("w"), Err(AccountError::Server)));
    }

    #[test]
    fn a_served_puzzle_keeps_the_rated_choice_the_server_has_fixed() {
        for mut wire in [
            json!({"id": 13, "puzzle_type": "PIECELESS", "pieceless_puzzle": {
                "fen_position": "4k3/8/8/8/8/8/4q3/R3K2R w KQ - 0 1",
                "principal_variation": "e1e2 e8e7 a1a7", "rating": 1400
            }}),
            pre_moves_wire(),
            opening_wire(),
        ] {
            let mode = match wire["puzzle_type"].as_str().unwrap() {
                "PIECELESS" => TrainingMode::Pieceless,
                "PRE_MOVES" => TrainingMode::PreMoves,
                _ => TrainingMode::OpeningBlunder,
            };
            assert_eq!(served(&wire, mode).unwrap().unwrap().rated_pin, None);
            for (sent, pin) in [
                (json!(true), Some(true)),
                (json!(false), Some(false)),
                (json!(null), None),
            ] {
                wire["go_deeper_rated_pin"] = sent;
                assert_eq!(served(&wire, mode).unwrap().unwrap().rated_pin, pin);
            }
        }
    }

    #[test]
    fn a_pieceless_puzzle_is_a_line_puzzle_without_a_game() {
        let wire = json!({"id": 13, "puzzle_type": "PIECELESS", "pieceless_puzzle": {
            "fen_position": "4k3/8/8/8/8/8/4q3/R3K2R w KQ - 0 1",
            "principal_variation": "e1e2 e8e7 a1a7", "rating": 1400, "rating_deviation": 90
        }});
        let puzzle = served(&wire, TrainingMode::Pieceless).unwrap().unwrap();
        assert_eq!(puzzle.kind, Some(TrainingPuzzleType::Pieceless));
        assert_eq!(puzzle.solution_ply_count, 2);
        assert_eq!(puzzle.game, None);
        assert!(matches!(
            served(&wire, TrainingMode::PreMoves),
            Err(AccountError::Server)
        ));
        assert!(matches!(
            served(&wire, TrainingMode::Mixed),
            Err(AccountError::Server)
        ));
    }

    #[test]
    fn an_opening_blunder_enters_with_the_blunder_and_runs_on_past_it() {
        let puzzle = served(&opening_wire(), TrainingMode::OpeningBlunder)
            .unwrap()
            .unwrap();
        assert_eq!(puzzle.entrance_move.as_deref(), Some("f7f6"));
        assert_eq!(
            puzzle.pre_entrance_fen,
            "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2"
        );
        assert!(matches!(puzzle.side_to_move, TrainingSide::White));
        // The line starts with the refutation, so all of it is the solution.
        assert_eq!(puzzle.solution_ply_count, 3);
        let game = puzzle.game.unwrap();
        assert_eq!(game.ply, 4);
        assert_eq!(game.moves, ["e4", "e5", "Nf3", "f6", "Bc4", "Nc6", "O-O"]);

        // Without the full game the opening ends on the blunder; moves after it that do not
        // replay are left out.
        for (full, expected) in [(json!(null), 4), (json!("e4 e5 Nf3 f6 Bc4 Kd4 a3"), 5)] {
            let mut wire = opening_wire();
            wire["opening_blunder_puzzle"]["full_game_moves"] = full;
            let puzzle = served(&wire, TrainingMode::OpeningBlunder)
                .unwrap()
                .unwrap();
            assert_eq!(puzzle.game.unwrap().moves.len(), expected);
        }
        // Never more than the longest opening a user may choose.
        let shuffle = "Nc3 Nc6 Nb1 Nb8 ".repeat(20);
        let mut long = opening_wire();
        long["opening_blunder_puzzle"]["full_game_moves"] =
            json!(format!("e4 e5 Nf3 f6 {shuffle}"));
        let puzzle = served(&long, TrainingMode::OpeningBlunder)
            .unwrap()
            .unwrap();
        assert_eq!(puzzle.game.unwrap().moves.len(), 40);

        for (field, bad) in [
            ("puzzle_ply", json!(3)),
            ("puzzle_ply", json!(0)),
            ("puzzle_ply", json!(9)),
            ("puzzle_ply", json!(null)),
            ("full_game_moves", json!("e4 e5 Ke3 f6")),
            ("principal_variation", json!("")),
        ] {
            let mut wire = opening_wire();
            wire["opening_blunder_puzzle"][field] = bad;
            let answer = served(&wire, TrainingMode::OpeningBlunder);
            assert!(matches!(answer, Err(AccountError::Server)), "{wire}");
        }
    }

    const AFTER_NF3: &str = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
    const AFTER_F6: &str = "rnbqkbnr/pppp2pp/5p2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3";

    #[test]
    fn an_opening_answer_names_its_half_move_and_belongs_to_an_opening_blunder() {
        let answer = |selected_ply, tree, shown| TrainingSubmission {
            decision_fen: if selected_ply == Some(3) {
                AFTER_NF3.into()
            } else {
                AFTER_F6.into()
            },
            tree,
            solution_shown: shown,
            kind: TrainingPuzzleType::OpeningBlunder,
            opening: Some(TrainingOpeningAnswer {
                selected_ply,
                solution_fen: AFTER_F6.into(),
            }),
            ..request()
        };
        let body = |request: &TrainingSubmission| {
            submit_body(request).map(|body| serde_json::to_value(body).unwrap())
        };
        let right = answer(Some(4), chain(&["f3e5"]), false);
        assert_eq!(body(&right).unwrap()["selected_ply"], 4);
        let wrong = answer(Some(3), chain(&["b8c6"]), false);
        assert_eq!(body(&wrong).unwrap()["selected_ply"], 3);
        assert_eq!(wrong.solution_fen(), AFTER_F6);
        let reveal = answer(None, chain(&[""]), true);
        assert!(body(&reveal).unwrap().get("selected_ply").is_none());
        assert!(body(&request()).unwrap().get("selected_ply").is_none());
        assert_eq!(request().solution_fen(), request().decision_fen);

        let bare = TrainingSubmission {
            opening: None,
            ..right.clone()
        };
        let foreign = TrainingSubmission {
            opening: right.opening.clone(),
            ..request()
        };
        let unreadable = TrainingSubmission {
            opening: Some(TrainingOpeningAnswer {
                selected_ply: Some(4),
                solution_fen: "nonsense".into(),
            }),
            ..right.clone()
        };
        for refused in [
            answer(None, chain(&["f3e5"]), false),
            answer(Some(0), chain(&["f3e5"]), false),
            answer(Some(601), chain(&["f3e5"]), false),
            bare,
            foreign,
            unreadable,
        ] {
            assert_eq!(
                body(&refused),
                Err(AccountError::InvalidRequest),
                "{refused:?}"
            );
        }
        let guess = TrainingSubmission {
            classified_as: Some(TrainingPuzzleType::Pieceless),
            ..request()
        };
        assert_eq!(body(&guess), Err(AccountError::InvalidRequest));
        assert_eq!(
            classify_body(&classify_request(TrainingPuzzleType::PreMoves)),
            Err(AccountError::InvalidRequest)
        );
    }

    #[test]
    fn an_evaluation_puzzle_is_the_position_itself() {
        let wire = json!({"id": 21, "puzzle_type": "EVALUATION", "evaluation_puzzle": {
            "fen_position": AFTER_F6, "rating": 1490, "rating_deviation": 80,
            "move_number": 3, "game_url": "https://lichess.org/abc"
        }});
        let puzzle = served(&wire, TrainingMode::Evaluation).unwrap().unwrap();
        assert_eq!(puzzle.kind, Some(TrainingPuzzleType::Evaluation));
        assert_eq!(puzzle.entrance_move, None);
        assert_eq!(puzzle.decision_fen, AFTER_F6);
        assert_eq!(puzzle.pre_entrance_fen, AFTER_F6);
        assert_eq!(puzzle.puzzle_rating, Some(1490.0));
        assert_eq!(puzzle.solution_ply_count, 0);
        assert!(served(&wire, TrainingMode::Tactic).is_err());
        assert!(served(&positional_wire(), TrainingMode::Evaluation).is_err());
        let mut broken = wire.clone();
        broken["evaluation_puzzle"]["fen_position"] = json!("nonsense");
        assert!(served(&broken, TrainingMode::Evaluation).is_err());
    }

    const STRATEGY: [(&str, TrainingMode, TrainingPuzzleType); 2] = [
        (
            "CONVERSION",
            TrainingMode::Conversion,
            TrainingPuzzleType::Conversion,
        ),
        (
            "RESISTANCE",
            TrainingMode::Resistance,
            TrainingPuzzleType::Resistance,
        ),
    ];

    #[test]
    fn strategy_puzzles_take_one_move_whose_solution_stays_withheld() {
        for (name, mode, kind) in STRATEGY {
            let wire = json!({"id": 41, "puzzle_type": name, "strategy_puzzle": {
                "fen_position": "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
                "entrance_move": "e2e4", "rating": 1640, "rating_deviation": 90,
                "source_game": "https://lichess.org/abc"
            }});
            let puzzle = served(&wire, mode).unwrap().unwrap();
            assert_eq!(puzzle.kind, Some(kind));
            assert_eq!(puzzle.entrance_move.as_deref(), Some("e2e4"));
            assert!(matches!(puzzle.side_to_move, TrainingSide::Black));
            assert_eq!(puzzle.puzzle_rating, Some(1640.0));
            assert_eq!(puzzle.solution_ply_count, 1);
            for (_, other, _) in STRATEGY.iter().filter(|(_, other, _)| *other != mode) {
                assert!(served(&wire, *other).is_err());
            }
            assert!(served(&wire, TrainingMode::Positional).is_err());
            assert!(served(&positional_wire(), mode).is_err());
            let mistake = super::puzzle(
                &serde_json::to_vec(&wire).unwrap(),
                TrainingSource::Mistakes,
                TrainingMode::Tactic,
            );
            assert_eq!(mistake.unwrap().unwrap().kind, Some(kind));
            let mut broken = wire.clone();
            broken["strategy_puzzle"] = json!(null);
            assert_eq!(served(&broken, mode).unwrap_err(), AccountError::Server);

            let answer = |moves: &[&str]| TrainingSubmission {
                tree: chain(moves),
                kind,
                ..request()
            };
            assert_eq!(
                line_body(&answer(&["e7e5"])).variation_tree,
                chain(&["e7e5"])
            );
            assert_eq!(answer(&["e7e5"]).route(), "/puzzles/1/submit");
            assert_eq!(
                submit_body(&answer(&["e7e5", "g1f3"])).unwrap_err(),
                AccountError::InvalidRequest
            );
            // Never a type guess of a mixed puzzle.
            assert_eq!(
                classify_body(&classify_request(kind)),
                Err(AccountError::InvalidRequest)
            );
        }
    }

    #[test]
    fn a_missed_tactic_is_explained_once_its_verdict_is_final() {
        let request = TrainingSubmission {
            tree: chain(&["a7a6"]),
            kind: TrainingPuzzleType::Tactic,
            language: "de-DE".into(),
            ..request()
        };
        let read = |too_short: bool| {
            let body = json!({
                "is_correct": false, "is_on_path_too_short": too_short, "rating_change": -8,
                "player_rating": 1492, "puzzle_rating": 1500, "rated": true,
                "correct_variation": "e7e5 g1f3 b8c6",
                "incorrect_move_uci": "a7a6", "correct_move_uci": "e7e5",
                "incorrect_move_path": [-1],
                "coach_explanation": {
                    "puzzle_id": 1, "puzzle_type": "TACTIC", "locale": "de",
                    "text": "Schwarz nimmt das Zentrum.", "revision": "r",
                    "reference_move_uci": "e7e5"
                }
            });
            request
                .verdict(&serde_json::to_vec(&body).unwrap())
                .unwrap()
                .explanation
        };
        assert_eq!(
            read(false),
            Some(TrainingExplanation {
                text: "Schwarz nimmt das Zentrum.".into(),
                language: "de".into(),
                reference_move: Some("e7e5".into()),
            })
        );
        assert_eq!(read(true), None);
    }

    #[test]
    fn only_a_final_verdict_is_explained_and_a_bad_explanation_leaves_it_whole() {
        let request = TrainingSubmission {
            tree: chain(&["e7e5"]),
            kind: TrainingPuzzleType::Conversion,
            language: "de-DE".into(),
            ..request()
        };
        let read = |too_short: bool, explanation: Value| {
            let body = json!({
                "is_correct": true, "is_on_path_too_short": too_short, "rating_change": 8,
                "player_rating": 1508, "puzzle_rating": 1640, "rated": true,
                "correct_variation": "e7e5", "coach_explanation": explanation
            });
            request
                .verdict(&serde_json::to_vec(&body).unwrap())
                .unwrap()
        };
        let sent = json!({
            "puzzle_id": 1, "puzzle_type": "CONVERSION", "locale": "de",
            "text": "Schwarz nimmt das Zentrum.", "revision": "r", "reference_move_uci": "e7e5"
        });
        let explained = read(false, sent.clone()).explanation.unwrap();
        assert_eq!(explained.reference_move.as_deref(), Some("e7e5"));
        assert_eq!(read(true, sent).explanation, None);
        for unusable in [json!(null), json!("text"), json!({"text": "alone"})] {
            let verdict = read(false, unusable);
            assert!(verdict.is_correct);
            assert_eq!(verdict.explanation, None);
            assert_eq!(verdict.correct_variation, ["e7e5"]);
        }
    }

    #[test]
    fn an_estimate_is_a_tenth_on_the_scale_and_belongs_to_an_evaluation_puzzle() {
        let estimate = |guess| TrainingSubmission {
            tree: chain(&[""]),
            kind: TrainingPuzzleType::Evaluation,
            evaluation_guess: guess,
            ..request()
        };
        let body = |request: &TrainingSubmission| {
            submit_body(request).map(|body| serde_json::to_value(body).unwrap())
        };
        assert_eq!(
            body(&estimate(Some(-0.3))).unwrap(),
            json!({
                "eval_guess": -0.3, "time_taken_ms": 30000, "is_rated": true, "is_revealed": false
            })
        );
        let shown = TrainingSubmission {
            solution_shown: true,
            ..estimate(Some(0.0))
        };
        let shown = body(&shown).unwrap();
        assert_eq!(
            (&shown["is_rated"], &shown["is_revealed"]),
            (&json!(false), &json!(true))
        );
        let mistake = TrainingSubmission {
            source: TrainingSource::Mistakes,
            ..estimate(Some(5.0))
        };
        assert_eq!(body(&mistake).unwrap()["is_rated"], json!(false));
        for refused in [
            estimate(None),
            estimate(Some(5.1)),
            estimate(Some(0.25)),
            estimate(Some(f64::NAN)),
            TrainingSubmission {
                tree: chain(&["e7e5"]),
                ..estimate(Some(1.0))
            },
            TrainingSubmission {
                evaluation_guess: Some(1.0),
                ..request()
            },
        ] {
            assert_eq!(
                body(&refused),
                Err(AccountError::InvalidRequest),
                "{refused:?}"
            );
        }
    }

    /// The server's own examples (`compute_evaluation_bounds`, ChessRiddle p-20261028-04).
    #[test]
    fn the_accepted_range_is_the_one_the_server_grades() {
        for (actual, range) in [
            (1.77, (1.1, 2.5)),
            (-1.77, (-2.5, -1.1)),
            (0.0, (-0.7, 0.7)),
            // Ties round outward on both sides of zero.
            (0.25, (-0.5, 1.0)),
            (1.05, (0.3, 1.8)),
            (-1.05, (-1.8, -0.3)),
            (2.0, (1.2, 2.8)),
            (5.0, (3.0, 5.0)),
            (-5.0, (-5.0, -3.0)),
        ] {
            assert_eq!(accepted_evaluations(actual), range, "{actual}");
        }
    }

    #[test]
    fn a_stored_estimate_survives_unusable_details() {
        let wire = |uncapped: Value, depth: Value| {
            serde_json::to_vec(&json!({
                "is_correct": false, "actual_eval": 5.0, "uncapped_eval": uncapped,
                "top_moves": [], "rating_change": -9, "player_rating": 1491,
                "puzzle_rating": 1500, "rated": true, "error": 4.0, "engine_depth": depth
            }))
            .unwrap()
        };
        let read = |uncapped, depth| {
            TrainingSubmission {
                kind: TrainingPuzzleType::Evaluation,
                evaluation_guess: Some(1.0),
                ..request()
            }
            .verdict(&wire(uncapped, depth))
            .unwrap()
        };
        let capped = read(json!(7.31), json!(26));
        assert_eq!(capped.rating_change, -9.0);
        assert!(!capped.too_short && capped.rated);
        assert_eq!(
            capped.evaluation,
            Some(EvaluationVerdict {
                guess: Some(1.0),
                actual: 5.0,
                uncapped: Some(7.31),
                lower: 3.0,
                upper: 5.0,
                depth: Some(26),
            })
        );
        let bare = read(json!("much"), json!(-1)).evaluation.unwrap();
        assert_eq!((bare.uncapped, bare.depth), (None, None));
        let shown = TrainingSubmission {
            kind: TrainingPuzzleType::Evaluation,
            evaluation_guess: Some(0.0),
            solution_shown: true,
            ..request()
        }
        .verdict(&wire(json!(null), json!(26)))
        .unwrap();
        assert_eq!(shown.evaluation.unwrap().guess, None);
        // The same value twice is no value beyond the scale.
        assert_eq!(
            read(json!(5.0), json!(26)).evaluation.unwrap().uncapped,
            None
        );
    }

    #[test]
    fn a_wrong_position_names_both_moves_and_the_refutation() {
        let wire = |params: Value| {
            serde_json::to_vec(&json!({
                "is_correct": false, "rating_change": -7, "player_rating": 1500,
                "puzzle_rating": 1510, "rated": true,
                "feedback_descriptor": {"code": "wrong_position", "params": params},
                "correct_variation": "f3e5 f6e5 d1h5", "correct_move_uci": "f3e5"
            }))
            .unwrap()
        };
        let read = |params| verdict(&wire(params), AFTER_F6, false).unwrap();
        let judged = read(json!({"actual": 2, "selected": 5, "move": "3.Nxe5"}));
        assert_eq!(
            judged.feedback,
            TrainingFeedback::WrongPosition {
                actual: 2,
                selected: 5,
                move_number: 3,
                black: false,
                san: "Nxe5".into()
            }
        );
        // Read from the position after the blunder, not from where the answer started.
        assert_eq!(judged.correct_variation, ["f3e5", "f6e5", "d1h5"]);
        assert!(matches!(
            read(json!({"actual": 2, "selected": 5, "move": "3...Nxe4"})).feedback,
            TrainingFeedback::WrongPosition { black: true, .. }
        ));
        for params in [
            json!({"actual": 2, "selected": 5, "move": "f3e5"}),
            json!({"actual": -2, "selected": 5, "move": "3.Nxe5"}),
            json!({"selected": 5, "move": "3.Nxe5"}),
            json!({"actual": 2, "selected": 5}),
        ] {
            assert_eq!(read(params).feedback, TrainingFeedback::Incorrect);
        }
    }

    #[test]
    fn the_visualization_settings_are_read_in_range_and_saved_under_the_account_names() {
        let read = |fields: Value| {
            let mut wire = json!({"puzzle_difficulty_offset":0,"selected_motif":null,"show_timer":false,"timer_mode":"up","timer_duration":300});
            for (name, value) in fields.as_object().unwrap() {
                wire[name] = value.clone();
            }
            settings(&serde_json::to_vec(&wire).unwrap()).unwrap()
        };
        let shown =
            |s: &TrainingSettings| (s.pre_moves, s.pieces, s.opening_moves, s.show_opening_moves);
        assert_eq!(shown(&read(json!({}))), (3, 6, 8, false));
        assert_eq!(
            shown(&read(
                json!({"num_pre_moves":0,"pieceless_pieces":16,"opening_blunder_max_moves":1,"show_opening_blunder_moves":null})
            )),
            (1, 10, 4, false)
        );
        let set = read(
            json!({"num_pre_moves":5,"pieceless_pieces":7,"opening_blunder_max_moves":12,"show_opening_blunder_moves":true}),
        );
        let body = TrainingSettingsChange {
            settings: set.clone(),
            fields: vec![
                TrainingSettingField::PreMoves,
                TrainingSettingField::Pieces,
                TrainingSettingField::OpeningMoves,
                TrainingSettingField::ShowOpeningMoves,
            ],
        }
        .body()
        .unwrap();
        assert_eq!(
            body,
            json!({"num_pre_moves":5,"pieceless_pieces":7,"opening_blunder_max_moves":12,"show_opening_blunder_moves":true})
        );
        for refused in [
            TrainingSettings {
                pre_moves: 11,
                ..set.clone()
            },
            TrainingSettings {
                pieces: 3,
                ..set.clone()
            },
            TrainingSettings {
                opening_moves: 21,
                ..set.clone()
            },
        ] {
            assert_eq!(refused.body(), Err(AccountError::InvalidRequest));
        }
    }

    #[test]
    fn the_voice_settings_are_read_as_an_offered_speed_and_saved_under_the_account_names() {
        let read = |fields: Value| {
            let mut wire = json!({"puzzle_difficulty_offset":0,"selected_motif":null,"show_timer":false,"timer_mode":"up","timer_duration":300});
            for (name, value) in fields.as_object().unwrap() {
                wire[name] = value.clone();
            }
            settings(&serde_json::to_vec(&wire).unwrap()).unwrap()
        };
        let voice = |fields| {
            let settings = read(fields);
            (settings.voice_output, settings.voice_speed)
        };
        assert_eq!(voice(json!({})), (false, 100));
        assert_eq!(
            voice(json!({"move_announcer_enabled":true,"move_announcer_speed":0.5})),
            (true, 75)
        );
        // Every speed the website offers comes back exactly as the website stores it.
        for (speed, percent) in [
            (0.375, 50),
            (0.5625, 75),
            (0.75, 100),
            (0.9375, 125),
            (1.125, 150),
        ] {
            let set = read(json!({"move_announcer_enabled":true,"move_announcer_speed":speed}));
            assert_eq!(set.voice_speed, percent);
            let body = TrainingSettingsChange {
                settings: set,
                fields: vec![
                    TrainingSettingField::VoiceOutput,
                    TrainingSettingField::VoiceSpeed,
                ],
            }
            .body()
            .unwrap();
            assert_eq!(
                body,
                json!({"move_announcer_enabled":true,"move_announcer_speed":speed})
            );
        }
        let refused = TrainingSettings {
            voice_speed: 90,
            ..read(json!({}))
        };
        assert_eq!(refused.body(), Err(AccountError::InvalidRequest));
    }

    fn classify_request(guess: TrainingPuzzleType) -> TrainingClassifyRequest {
        TrainingClassifyRequest {
            puzzle_id: 7,
            decision_fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1".into(),
            guess,
        }
    }

    fn classify_answer(classified_as: &str) -> Vec<u8> {
        serde_json::to_vec(&json!({
            "classified_as": classified_as,
            "resolved_type": "POSITIONAL",
            "classification_correct": classified_as == "POSITIONAL",
            "puzzle": positional_wire(),
        }))
        .unwrap()
    }

    #[test]
    fn a_classification_unmasks_the_same_puzzle_and_keeps_the_first_guess() {
        assert_eq!(
            classify_body(&classify_request(TrainingPuzzleType::Tactic)).unwrap(),
            json!({"classified_as": "TACTIC"})
        );
        let request = classify_request(TrainingPuzzleType::Positional);
        let result = classification(&classify_answer("POSITIONAL"), &request).unwrap();
        assert_eq!(result.classified_as, TrainingPuzzleType::Positional);
        assert_eq!(result.resolved_type, TrainingPuzzleType::Positional);
        assert!(result.correct);
        assert_eq!(result.puzzle.kind, Some(TrainingPuzzleType::Positional));
        assert_eq!(result.puzzle.solution_ply_count, 1);
        // An earlier committed guess wins over the one just sent, and decides the result.
        let earlier = classification(&classify_answer("TACTIC"), &request).unwrap();
        assert_eq!(earlier.classified_as, TrainingPuzzleType::Tactic);
        assert!(!earlier.correct);
    }

    #[test]
    fn a_classification_for_another_puzzle_or_position_is_refused() {
        let other_id = TrainingClassifyRequest {
            puzzle_id: 8,
            ..classify_request(TrainingPuzzleType::Tactic)
        };
        let other_fen = TrainingClassifyRequest {
            decision_fen: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1".into(),
            ..classify_request(TrainingPuzzleType::Tactic)
        };
        for request in [other_id, other_fen] {
            assert_eq!(
                classification(&classify_answer("TACTIC"), &request).unwrap_err(),
                AccountError::Server
            );
        }
        let mut masked = json!({
            "classified_as": "TACTIC",
            "resolved_type": "POSITIONAL",
            "puzzle": mixed_wire(),
        });
        let request = classify_request(TrainingPuzzleType::Tactic);
        assert!(classification(&serde_json::to_vec(&masked).unwrap(), &request).is_err());
        masked["puzzle"] = positional_wire();
        masked["resolved_type"] = json!("TACTIC");
        assert!(classification(&serde_json::to_vec(&masked).unwrap(), &request).is_err());
        assert_eq!(
            classify_body(&TrainingClassifyRequest {
                puzzle_id: 0,
                ..classify_request(TrainingPuzzleType::Tactic)
            })
            .unwrap_err(),
            AccountError::InvalidRequest
        );
    }

    #[test]
    fn a_positional_submission_carries_one_move_and_the_guess() {
        let positional = TrainingSubmission {
            kind: TrainingPuzzleType::Positional,
            classified_as: Some(TrainingPuzzleType::Tactic),
            tree: chain(&["e7e5"]),
            ..request()
        };
        let body = serde_json::to_value(submit_body(&positional).unwrap()).unwrap();
        assert_eq!(body["classified_as"], "TACTIC");
        assert_eq!(
            body["variation_tree"],
            json!({"move": "e7e5", "children": []})
        );
        // A one-decision puzzle refuses a second ply before HTTP.
        let deeper = TrainingSubmission {
            tree: chain(&["e7e5", "g1f3"]),
            ..positional.clone()
        };
        assert_eq!(
            submit_body(&deeper).unwrap_err(),
            AccountError::InvalidRequest
        );
        // Mistakes carry no type guess; a tactic omits it on the wire.
        let mistake = TrainingSubmission {
            source: TrainingSource::Mistakes,
            ..positional
        };
        assert_eq!(
            submit_body(&mistake).unwrap_err(),
            AccountError::InvalidRequest
        );
        let tactic = serde_json::to_value(submit_body(&request()).unwrap()).unwrap();
        assert!(tactic.get("classified_as").is_none());
    }

    #[test]
    fn the_positional_share_is_snapped_like_the_server_and_validated_on_save() {
        let base = json!({"puzzle_difficulty_offset":0,"selected_motif":null,"show_timer":true,"timer_mode":"up","timer_duration":300});
        for (stored, expected) in [
            (None, 50),
            (Some(json!(70)), 70),
            (Some(json!(74)), 70),
            (Some(json!(75)), 80),
            (Some(json!(0)), 10),
            (Some(json!(100)), 90),
            (Some(json!("80")), 50),
        ] {
            let mut wire = base.clone();
            if let Some(value) = stored {
                wire["positional_percentage"] = value;
            }
            let read = settings(&serde_json::to_vec(&wire).unwrap()).unwrap();
            assert_eq!(read.positional_percentage, expected);
        }
        let read = settings(&serde_json::to_vec(&base).unwrap()).unwrap();
        let change = TrainingSettingsChange {
            settings: TrainingSettings {
                positional_percentage: 30,
                ..read.clone()
            },
            fields: vec![TrainingSettingField::PositionalPercentage],
        };
        assert_eq!(change.body().unwrap(), json!({"positional_percentage": 30}));
        for invalid in [0, 5, 35, 95, 100] {
            let change = TrainingSettingsChange {
                settings: TrainingSettings {
                    positional_percentage: invalid,
                    ..read.clone()
                },
                fields: vec![TrainingSettingField::ShowMoves],
            };
            assert_eq!(change.body().unwrap_err(), AccountError::InvalidRequest);
        }
    }

    #[test]
    fn malformed_puzzles_and_out_of_range_ids_are_closed_errors() {
        for (path, value) in [
            ("/id", json!(2147483648_i64)),
            ("/puzzle_type", json!("STRATEGY")),
            ("/tactic_puzzle", Value::Null),
            ("/tactic_puzzle/fen_position", json!("bad")),
            ("/tactic_puzzle/principal_variation", json!("e2e5 e7e5")),
            ("/tactic_puzzle/principal_variation", json!("e2e4 Nf6")),
        ] {
            let mut wire: Value = serde_json::from_str(PUZZLE).unwrap();
            *wire.pointer_mut(path).unwrap() = value;
            assert!(matches!(
                puzzle(
                    &serde_json::to_vec(&wire).unwrap(),
                    TrainingSource::Tactics,
                    TrainingMode::Tactic
                ),
                Err(AccountError::Server)
            ));
        }
    }

    #[test]
    fn golden_verdict_is_allowlisted_and_legally_replayed() {
        let decision = puzzle(
            PUZZLE.as_bytes(),
            TrainingSource::Tactics,
            TrainingMode::Tactic,
        )
        .unwrap()
        .unwrap()
        .decision_fen;
        let dto =
            serde_json::to_value(verdict(VERDICT.as_bytes(), &decision, false).unwrap()).unwrap();
        assert_eq!(dto["correctVariation"], json!(["e7e5", "g1f3", "b8c6"]));
        let mut keys: Vec<_> = dto
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "correctMove",
                "correctVariation",
                "evaluation",
                "explanation",
                "feedback",
                "incorrectMove",
                "incorrectMovePath",
                "isCorrect",
                "playerRating",
                "puzzleRating",
                "rated",
                "ratingChange",
                "ratingPending",
                "tooShort"
            ]
        );
        for hidden in [
            "feedback_message",
            "coach_explanation",
            "source_game_url",
            "Well done",
            "Develop",
            "lichess",
        ] {
            assert!(!dto.to_string().contains(hidden));
        }
        let short = verdict(
            include_str!("chessriddle_training_samples/verdict_too_short.json").as_bytes(),
            &decision,
            false,
        )
        .unwrap();
        assert!(short.too_short);
        assert!(short.correct_variation.is_empty());
        // The server's final answer to a revealed too-short line keeps the flag; it is not a
        // continuation (live production 2026-11-11: Studio stayed in "continue entering moves").
        let revealed = verdict(
            include_str!("chessriddle_training_samples/verdict_too_short.json").as_bytes(),
            &decision,
            true,
        )
        .unwrap();
        assert!(!revealed.too_short);
        let mut wire: Value = serde_json::from_str(VERDICT).unwrap();
        wire["feedback_descriptor"] =
            json!({"code":"unknown server text", "params":{"context":"arbitrary"}});
        assert_eq!(
            verdict(&serde_json::to_vec(&wire).unwrap(), &decision, false)
                .unwrap()
                .feedback,
            TrainingFeedback::Correct
        );
    }

    #[test]
    fn feedback_descriptor_keeps_every_worded_code_and_its_moves() {
        let decision = puzzle(
            PUZZLE.as_bytes(),
            TrainingSource::Tactics,
            TrainingMode::Tactic,
        )
        .unwrap()
        .unwrap()
        .decision_fen;
        let read = |is_correct: bool, descriptor: Value| {
            let mut wire: Value = serde_json::from_str(VERDICT).unwrap();
            wire["is_correct"] = json!(is_correct);
            wire["feedback_descriptor"] = descriptor;
            let dto = verdict(&serde_json::to_vec(&wire).unwrap(), &decision, false).unwrap();
            (
                dto.feedback.clone(),
                serde_json::to_value(dto).unwrap()["feedback"].clone(),
            )
        };
        let san = |value: &str| value.to_string();
        for (descriptor, expected, wire) in [
            (
                json!({"code":"opponent_defense_weak","params":{"moves":["Qc7","Nxd4+"]}}),
                TrainingFeedback::OpponentDefenseWeak {
                    sans: vec![san("Qc7"), san("Nxd4+")],
                },
                json!({"code":"opponentDefenseWeak","sans":["Qc7","Nxd4+"]}),
            ),
            (
                json!({"code":"player_move_not_best","params":{"move":"exf5"}}),
                TrainingFeedback::PlayerMoveNotBest { san: san("exf5") },
                json!({"code":"playerMoveNotBest","san":"exf5"}),
            ),
            (
                json!({"code":"illegal_move","params":{"move":"e8=Q#"}}),
                TrainingFeedback::IllegalMove { san: san("e8=Q#") },
                json!({"code":"illegalMove","san":"e8=Q#"}),
            ),
            (
                json!({"code":"draw","params":{},"detail":{"kind":"threefold_repetition","move":"O-O-O"}}),
                TrainingFeedback::Draw {
                    detail: Some(TrainingDrawDetail {
                        kind: TrainingDrawKind::ThreefoldRepetition,
                        san: san("O-O-O"),
                    }),
                },
                json!({"code":"draw","detail":{"kind":"threefoldRepetition","san":"O-O-O"}}),
            ),
            (
                json!({"code":"draw","params":{}}),
                TrainingFeedback::Draw { detail: None },
                json!({"code":"draw","detail":null}),
            ),
            (
                json!({"code":"line_too_short","params":{"context":"final"}}),
                TrainingFeedback::LineTooShort,
                json!({"code":"lineTooShort"}),
            ),
            (
                json!({"code":"misclassified","params":{}}),
                TrainingFeedback::Misclassified,
                json!({"code":"misclassified"}),
            ),
            (
                json!({"code":"player_mated","params":{}}),
                TrainingFeedback::PlayerMated,
                json!({"code":"playerMated"}),
            ),
            (
                json!({"code":"opponent_response_missing","params":{}}),
                TrainingFeedback::OpponentResponseMissing,
                json!({"code":"opponentResponseMissing"}),
            ),
            (
                json!({"code":"no_mistakes","params":{}}),
                TrainingFeedback::NoMistakes,
                json!({"code":"noMistakes"}),
            ),
        ] {
            assert_eq!(
                read(false, descriptor.clone()),
                (expected, wire),
                "{descriptor}"
            );
        }
        for (kind, expected) in [
            ("stalemate", TrainingDrawKind::Stalemate),
            (
                "insufficient_material",
                TrainingDrawKind::InsufficientMaterial,
            ),
            (
                "threefold_repetition",
                TrainingDrawKind::ThreefoldRepetition,
            ),
            ("fifty_moves", TrainingDrawKind::FiftyMoves),
        ] {
            let descriptor = json!({"code":"draw","params":{},"detail":{"kind":kind,"move":"Qg6"}});
            assert_eq!(
                read(false, descriptor).0,
                TrainingFeedback::Draw {
                    detail: Some(TrainingDrawDetail {
                        kind: expected,
                        san: san("Qg6"),
                    }),
                },
                "{kind}"
            );
        }
        // Codes Studio does not word, and malformed parameters, keep the plain verdict.
        for descriptor in [
            json!({"code":"hard_cap_exceeded","params":{}}),
            json!({"code":"wrong_position","params":{"actual":3,"selected":4,"move":"e4"}}),
            json!({"code":"opponent_defense_weak","params":{"moves":[]}}),
            json!({"code":"opponent_defense_weak","params":{"moves":["Qc7","<b>"]}}),
            json!({"code":"opponent_defense_weak","params":{"moves":vec!["e5"; 11]}}),
            json!({"code":"player_move_not_best","params":{"move":"N@f3"}}),
            json!({"code":"player_move_not_best","params":{"move":"--"}}),
            json!({"code":"player_move_not_best","params":{}}),
            json!({"code":"draw","params":{},"detail":{"kind":"agreement","move":"e4"}}),
            json!({"code":7}),
            json!("player_mated"),
            Value::Null,
        ] {
            assert_eq!(
                read(false, descriptor.clone()).0,
                TrainingFeedback::Incorrect,
                "{descriptor}"
            );
            assert_eq!(
                read(true, descriptor.clone()).0,
                TrainingFeedback::Correct,
                "{descriptor}"
            );
        }
    }

    #[test]
    fn hint_body_replays_legal_moves_and_computes_the_position_natively() {
        let decision = puzzle(
            PUZZLE.as_bytes(),
            TrainingSource::Tactics,
            TrainingMode::Tactic,
        )
        .unwrap()
        .unwrap()
        .decision_fen;
        let request = |moves: &[&str]| TrainingHintRequest {
            puzzle_id: 7,
            decision_fen: decision.clone(),
            moves: moves.iter().map(|token| token.to_string()).collect(),
        };
        let empty = hint_body(&request(&[])).unwrap();
        assert_eq!(empty.fen, decision);
        assert!(empty.moves.is_empty());
        let line = hint_body(&request(&["e7e5", "g1f3"])).unwrap();
        let mut pos = position(&decision).unwrap();
        play(&mut pos, "e7e5").unwrap();
        play(&mut pos, "g1f3").unwrap();
        assert_eq!(
            line.fen,
            Fen::from_position(pos, EnPassantMode::Legal).to_string()
        );
        assert_eq!(line.moves, ["e7e5", "g1f3"]);
        for refused in [
            request(&["e7e4"]),
            request(&["e7e5", "e7e5"]),
            request(&["Nf3"]),
            request(&["e7e5"; MAX_TRAINING_SUBMISSION_PLIES + 1]),
            TrainingHintRequest {
                puzzle_id: 0,
                ..request(&[])
            },
            TrainingHintRequest {
                decision_fen: "not a fen".into(),
                ..request(&[])
            },
        ] {
            assert!(matches!(
                hint_body(&refused),
                Err(AccountError::InvalidRequest)
            ));
        }
    }

    #[test]
    fn hint_square_accepts_one_board_square_or_none() {
        assert_eq!(
            hint_square(br#"{"from_square":"e2"}"#).unwrap().as_deref(),
            Some("e2")
        );
        assert_eq!(hint_square(br#"{"from_square":null}"#).unwrap(), None);
        assert_eq!(hint_square(br#"{}"#).unwrap(), None);
        for body in [
            &br#"{"from_square":"e9"}"#[..],
            br#"{"from_square":"e2e4"}"#,
            br#"{"from_square":7}"#,
            br#"not json"#,
        ] {
            assert!(matches!(hint_square(body), Err(AccountError::Server)));
        }
    }

    #[test]
    fn feedback_san_accepts_standard_moves_only() {
        for valid in [
            "e4", "exd5", "Nf3", "Nbd7", "R1e2", "Qh4xe1+", "Kxg2", "O-O", "O-O-O#", "e8=Q",
            "fxg1=N+", "Bxf7#",
        ] {
            assert_eq!(
                feedback_san(&json!(valid)).as_deref(),
                Some(valid),
                "{valid}"
            );
        }
        for invalid in [
            "",
            "e9",
            "i4",
            "N@f3",
            "@e4",
            "--",
            "Nf3++",
            "0-0",
            "e4 ",
            "<b>e4</b>",
            "abcdefghijklmnopqrstuvwxyzabcdefg",
        ] {
            assert_eq!(feedback_san(&json!(invalid)), None, "{invalid}");
        }
        assert_eq!(feedback_san(&json!(4)), None);
    }

    #[test]
    fn submit_refuses_invalid_decision_fen_before_building_wire_body() {
        for fen in ["not a fen", "8/8/8/8/8/8/8/8 w - - 0 1"] {
            let mut request = request();
            request.decision_fen = fen.into();
            assert!(matches!(
                submit_body(&request),
                Err(AccountError::InvalidRequest)
            ));
        }
    }

    #[test]
    fn stored_verdict_defaults_missing_too_short_to_false() {
        let mut wire: Value = serde_json::from_str(VERDICT).unwrap();
        wire.as_object_mut().unwrap().remove("is_on_path_too_short");
        let dto = verdict(
            &serde_json::to_vec(&wire).unwrap(),
            &request().decision_fen,
            false,
        )
        .unwrap();
        assert!(!dto.too_short);
        assert!(dto.is_correct);
        assert_eq!(dto.rating_change, 8.0);
    }

    #[test]
    fn stored_verdict_defaults_missing_rating_pending_to_false() {
        let mut wire: Value = serde_json::from_str(VERDICT).unwrap();
        wire.as_object_mut().unwrap().remove("rating_pending");
        let dto = verdict(
            &serde_json::to_vec(&wire).unwrap(),
            &request().decision_fen,
            false,
        )
        .unwrap();
        assert!(!dto.rating_pending);
        assert!(dto.is_correct);
        assert_eq!(dto.rating_change, 8.0);
    }

    #[test]
    fn stored_verdict_maps_null_rated_to_false() {
        let mut wire: Value = serde_json::from_str(VERDICT).unwrap();
        wire["rated"] = Value::Null;
        let dto = verdict(
            &serde_json::to_vec(&wire).unwrap(),
            &request().decision_fen,
            false,
        )
        .unwrap();
        assert!(!dto.rated);
        assert!(dto.is_correct);
        assert_eq!(dto.rating_change, 8.0);
    }

    #[test]
    fn stored_verdict_discards_the_whole_variation_on_a_non_uci_token() {
        let mut wire: Value = serde_json::from_str(VERDICT).unwrap();
        wire["correct_variation"] = json!("e7e5 Nf3");
        let dto = verdict(
            &serde_json::to_vec(&wire).unwrap(),
            &request().decision_fen,
            false,
        )
        .unwrap();
        assert!(dto.correct_variation.is_empty());
        assert!(dto.is_correct);
        assert_eq!(dto.rating_change, 8.0);
    }

    #[test]
    fn stored_verdict_discards_the_whole_variation_on_an_illegal_move() {
        let mut wire: Value = serde_json::from_str(VERDICT).unwrap();
        wire["correct_variation"] = json!("e7e5 e2e5");
        let dto = verdict(
            &serde_json::to_vec(&wire).unwrap(),
            &request().decision_fen,
            false,
        )
        .unwrap();
        assert!(dto.correct_variation.is_empty());
        assert!(dto.is_correct);
        assert_eq!(dto.rating_change, 8.0);
    }

    #[test]
    fn stored_verdict_omits_non_uci_incorrect_and_correct_moves() {
        for field in ["incorrect_move_uci", "correct_move_uci"] {
            let mut wire: Value = serde_json::from_str(VERDICT).unwrap();
            wire["incorrect_move_uci"] = json!("e7e5");
            wire["correct_move_uci"] = json!("d7d5");
            wire[field] = json!("server prose");
            let dto = verdict(
                &serde_json::to_vec(&wire).unwrap(),
                &request().decision_fen,
                false,
            )
            .unwrap();
            if field == "incorrect_move_uci" {
                assert!(dto.incorrect_move.is_none());
                assert_eq!(dto.correct_move.as_deref(), Some("d7d5"));
            } else {
                assert!(dto.correct_move.is_none());
                assert_eq!(dto.incorrect_move.as_deref(), Some("e7e5"));
            }
            assert!(dto.is_correct);
            assert_eq!(dto.rating_change, 8.0);
        }
    }

    #[test]
    fn golden_null_and_count() {
        assert!(puzzle(
            include_str!("chessriddle_training_samples/mistake_null.json").as_bytes(),
            TrainingSource::Mistakes,
            TrainingMode::Tactic
        )
        .unwrap()
        .is_none());
        assert_eq!(
            mistake_count(
                include_str!("chessriddle_training_samples/mistake_count.json").as_bytes()
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn each_server_error_shape_is_closed() {
        for (status, body, expected) in [
            (
                403,
                json!({"error":{"code":"DAILY_LIMIT_REACHED","message":"Daily limit reached","details":{"limit":10}}}),
                AccountError::DailyLimit,
            ),
            (
                403,
                json!({"error":{"code":"FORBIDDEN","message":"Desktop route forbidden","details":{"reason":"desktop_route_forbidden"}}}),
                AccountError::UpdateRequired,
            ),
            // A server that does not yet accept a setting Studio saves.
            (
                403,
                json!({"error":{"code":"FORBIDDEN","message":"Forbidden","details":{"reason":"desktop_settings_field_forbidden"}}}),
                AccountError::UpdateRequired,
            ),
            (
                409,
                json!({"error":{"code":"CLIENT_UPDATE_REQUIRED","message":"Client update required","details":null}}),
                AccountError::UpdateRequired,
            ),
            (
                409,
                json!({"error":{"code":"CONFLICT","message":"Submission in progress","details":{"reason":"submission_in_progress","retry_after_ms":1000}}}),
                AccountError::SubmissionInProgress,
            ),
            // Refused for good, so nobody sends the same request again by itself.
            (
                409,
                json!({"error":{"code":"CONFLICT","message":"Conflict","details":{"reason":"idempotency_key_request_mismatch"}}}),
                AccountError::InvalidRequest,
            ),
            (
                409,
                json!({"error":{"code":"CONFLICT","message":"Conflict","details":{"reason":"training_result_sequence_mismatch"}}}),
                AccountError::Server,
            ),
            (
                403,
                json!({"error":{"code":"FORBIDDEN","message":"Forbidden","details":{"reason":"tier_required"}}}),
                AccountError::GoldRequired,
            ),
            (429, json!({"message":"secret"}), AccountError::RateLimited),
            (
                504,
                json!({"error":{"code":"ENGINE_TIMEOUT","message":"Engine timed out","details":null}}),
                AccountError::EngineTimeout,
            ),
            (
                503,
                json!({"error":{"code":"ENGINE_TIMEOUT","message":"Engine timed out","details":{"reason":"evaluation_pending","retry_after_seconds":15,"retry_after":15}}}),
                AccountError::EvaluationPending,
            ),
            (
                503,
                json!({"error":{"code":"ENGINE_TIMEOUT","message":"Engine timed out","details":{"reason":"evaluation_unverifiable"}}}),
                AccountError::EvaluationUnverifiable,
            ),
            (
                503,
                json!({"error":{"code":"ENGINE_TIMEOUT","message":"Engine timed out","details":{"reason":"a_later_reason"}}}),
                AccountError::EngineTimeout,
            ),
            (
                503,
                json!({"error":{"code":"ENGINE_BUSY","message":"Engine busy","details":null}}),
                AccountError::EngineBusy,
            ),
            (
                503,
                json!({"error":{"code":"ENGINE_UNAVAILABLE","message":"Engine unavailable","details":null}}),
                AccountError::EngineUnavailable,
            ),
            (500, json!({"message":"secret"}), AccountError::Server),
        ] {
            assert_eq!(
                server_error(status, &serde_json::to_vec(&body).unwrap()),
                expected
            );
        }
    }
}
