//! Chess patterns a game passes through, for the game list's pattern filters (issue #10).
//!
//! A [`GamePattern`] is the free search the user sets: pawns that must stand on squares, squares
//! that must hold no pawn of a colour, each side's material, the bishops' square colours, pawns on
//! both wings, and how long all of that must hold. The presets of [`GamePatternPreset`] (pawn
//! structures, endgames, game events, castling) are built from such patterns, or from facts about
//! the moves and the final position that no single position shows.
//!
//! One replay of a game's mainline evaluates every preset and an optional custom pattern
//! ([`evaluate_game`]). The game list stores the preset result per game as a [`stored value`]
//! (preset bits plus the catalogue version), and computes it on the fly with the same function
//! where no current stored value exists, so a stored and a computed result never disagree.
//!
//! [`stored value`]: encode_stored_value

use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use shakmaty::{
    attacks, Bitboard, Board, CastlingSide, Chess, Color, File, Move, Piece, Position, Rank, Role,
    Square,
};
use specta::Type;

use tauri::Manager;

use crate::error::Error;

/// Changes whenever a preset's definition, a preset's bit or the evaluator's meaning changes. A
/// stored value written under another version counts as not computed. At most
/// [`MAX_CATALOGUE_VERSION`], so it fits the stored value's version bits.
pub(crate) const PATTERN_CATALOGUE_VERSION: i64 = 1;
const MAX_CATALOGUE_VERSION: i64 = 63;
const _: () =
    assert!(PATTERN_CATALOGUE_VERSION >= 1 && PATTERN_CATALOGUE_VERSION <= MAX_CATALOGUE_VERSION);
/// The stored value keeps the preset bits below this bit and the catalogue version from it on.
const VERSION_SHIFT: u32 = 56;
const PRESET_BITS: i64 = (1 << VERSION_SHIFT) - 1;

/// Plies a pawn structure must hold (five moves), unless its run reaches the game's end.
const STRUCTURE_PLIES: u16 = 10;
/// Plies an endgame must hold (three moves), unless its run reaches the game's end.
const ENDGAME_PLIES: u16 = 6;
/// The longest duration a custom pattern may ask for.
pub(crate) const MAX_PATTERN_PLIES: u16 = 200;
/// The most squares one square list of a custom pattern may name.
const MAX_PATTERN_SQUARES: usize = 64;

/// Squares that may hold no pawn of one colour, or that must hold one.
#[derive(Debug, Clone, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PawnConstraint {
    /// Square names ("e4") on which a pawn of this colour stands.
    #[serde(default)]
    pub required: Vec<String>,
    /// Square names on which no pawn of this colour stands.
    #[serde(default)]
    pub forbidden: Vec<String>,
}

/// An inclusive range of piece counts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CountRange {
    pub min: u8,
    pub max: u8,
}

impl CountRange {
    const fn exactly(count: u8) -> Self {
        Self {
            min: count,
            max: count,
        }
    }
}

/// One side's material; an absent count means any number.
#[derive(Debug, Clone, Default, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SideMaterial {
    #[serde(default)]
    #[specta(optional)]
    pub queens: Option<CountRange>,
    #[serde(default)]
    #[specta(optional)]
    pub rooks: Option<CountRange>,
    #[serde(default)]
    #[specta(optional)]
    pub bishops: Option<CountRange>,
    #[serde(default)]
    #[specta(optional)]
    pub knights: Option<CountRange>,
    #[serde(default)]
    #[specta(optional)]
    pub pawns: Option<CountRange>,
}

/// How the two sides' bishops relate; holds only when each side has exactly one bishop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum BishopRelation {
    OppositeColoured,
    SameColoured,
}

/// A pattern of pawns and material that must hold on enough consecutive mainline positions.
///
/// It holds for a game when some run of consecutive positions (the start position included) on
/// which all its conditions hold is at least `min_plies` long, or that run ends at the game's
/// final position.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GamePattern {
    #[serde(default)]
    pub white_pawns: PawnConstraint,
    #[serde(default)]
    pub black_pawns: PawnConstraint,
    #[serde(default)]
    pub white: SideMaterial,
    #[serde(default)]
    pub black: SideMaterial,
    #[serde(default)]
    #[specta(optional)]
    pub bishops: Option<BishopRelation>,
    /// At least one pawn (either colour) on files a–c and one on files f–h.
    #[serde(default)]
    pub pawns_on_both_wings: bool,
    pub min_plies: u16,
}

/// The preset filters of the game list. The order is the stored bit order: append only, and
/// bump [`PATTERN_CATALOGUE_VERSION`] whenever an entry's meaning or position changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GamePatternPreset {
    WhiteIqp,
    BlackIqp,
    IqpVsIqp,
    WhiteIqpBreakVsE6,
    WhiteIqpBreakVsC6,
    BlackIqpBreakVsE3,
    BlackIqpBreakVsC3,
    Carlsbad,
    ReversedCarlsbad,
    WhiteMaroczyBind,
    BlackMaroczyBind,
    WhiteHangingPawns,
    BlackHangingPawns,
    WhiteIsolatedPawnCouple,
    BlackIsolatedPawnCouple,
    PawnEnding,
    RookEnding,
    RookEndingBothWings,
    QueenEnding,
    OppositeColouredBishops,
    SameColouredBishops,
    RookVsMinorPiece,
    KnightVsBishop,
    Checkmate,
    Stalemate,
    Promotion,
    Underpromotion,
    SmotheredMate,
    BackRankMate,
    OppositeSideCastling,
    SameSideCastling,
    WhiteNeverCastled,
    BlackNeverCastled,
}

impl GamePatternPreset {
    /// Every preset in stored bit order.
    pub(crate) const ALL: [GamePatternPreset; 33] = [
        Self::WhiteIqp,
        Self::BlackIqp,
        Self::IqpVsIqp,
        Self::WhiteIqpBreakVsE6,
        Self::WhiteIqpBreakVsC6,
        Self::BlackIqpBreakVsE3,
        Self::BlackIqpBreakVsC3,
        Self::Carlsbad,
        Self::ReversedCarlsbad,
        Self::WhiteMaroczyBind,
        Self::BlackMaroczyBind,
        Self::WhiteHangingPawns,
        Self::BlackHangingPawns,
        Self::WhiteIsolatedPawnCouple,
        Self::BlackIsolatedPawnCouple,
        Self::PawnEnding,
        Self::RookEnding,
        Self::RookEndingBothWings,
        Self::QueenEnding,
        Self::OppositeColouredBishops,
        Self::SameColouredBishops,
        Self::RookVsMinorPiece,
        Self::KnightVsBishop,
        Self::Checkmate,
        Self::Stalemate,
        Self::Promotion,
        Self::Underpromotion,
        Self::SmotheredMate,
        Self::BackRankMate,
        Self::OppositeSideCastling,
        Self::SameSideCastling,
        Self::WhiteNeverCastled,
        Self::BlackNeverCastled,
    ];

    /// The preset's bit in a stored value.
    pub(crate) fn bit(self) -> i64 {
        1 << (self as u32)
    }
}

/// The menu group a preset is listed in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GamePatternCategory {
    PawnStructure,
    Endgame,
    GameEvent,
    Castling,
}

/// One preset as the renderer lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GamePatternPresetInfo {
    pub id: GamePatternPreset,
    pub category: GamePatternCategory,
    /// The custom pattern this preset is, when it is exactly one; such a preset can be loaded
    /// into the custom pattern editor.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub pattern: Option<GamePattern>,
}

// ---------------------------------------------------------------------------------------------
// Validation: a wire pattern becomes a compiled one, or is refused.
// ---------------------------------------------------------------------------------------------

/// A pattern checked and reduced to bitboards and count bounds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CompiledPattern {
    /// Indexed by `Color as usize` (Black = 0, White = 1).
    required: [Bitboard; 2],
    forbidden: [Bitboard; 2],
    /// Per colour, per role in [`MATERIAL_ROLES`] order: inclusive (min, max).
    material: [[(u8, u8); 5]; 2],
    bishops: Option<BishopRelation>,
    both_wings: bool,
    min_plies: u16,
}

const MATERIAL_ROLES: [Role; 5] = [
    Role::Queen,
    Role::Rook,
    Role::Bishop,
    Role::Knight,
    Role::Pawn,
];
const ANY_COUNT: (u8, u8) = (0, u8::MAX);
const QUEENSIDE_FILES: Bitboard = Bitboard(
    Bitboard::from_file(File::A).0
        | Bitboard::from_file(File::B).0
        | Bitboard::from_file(File::C).0,
);
const KINGSIDE_FILES: Bitboard = Bitboard(
    Bitboard::from_file(File::F).0
        | Bitboard::from_file(File::G).0
        | Bitboard::from_file(File::H).0,
);
const BACK_RANKS: Bitboard =
    Bitboard(Bitboard::from_rank(Rank::First).0 | Bitboard::from_rank(Rank::Eighth).0);

fn invalid(message: impl Into<String>) -> Error {
    Error::InvalidInput(message.into())
}

fn parse_squares(names: &[String], what: &str) -> Result<Bitboard, Error> {
    if names.len() > MAX_PATTERN_SQUARES {
        return Err(invalid(format!(
            "a pattern names at most {MAX_PATTERN_SQUARES} squares for {what}"
        )));
    }
    let mut squares = Bitboard::EMPTY;
    for name in names {
        let square: Square = name
            .parse()
            .map_err(|_| invalid(format!("{what}: {name:?} is not a square")))?;
        squares.add(square);
    }
    Ok(squares)
}

fn compile_material(material: &SideMaterial, side: &str) -> Result<[(u8, u8); 5], Error> {
    let ranges = [
        material.queens,
        material.rooks,
        material.bishops,
        material.knights,
        material.pawns,
    ];
    let mut compiled = [ANY_COUNT; 5];
    for (index, range) in ranges.into_iter().enumerate() {
        let Some(range) = range else { continue };
        let limit = if MATERIAL_ROLES[index] == Role::Pawn {
            8
        } else {
            10
        };
        if range.min > range.max || range.max > limit {
            return Err(invalid(format!(
                "{side} {:?} count must be a range within 0..={limit}",
                MATERIAL_ROLES[index]
            )));
        }
        compiled[index] = (range.min, range.max);
    }
    Ok(compiled)
}

impl GamePattern {
    /// Checks the pattern and compiles it, or refuses it with an `InvalidInput` naming why.
    pub(crate) fn compile(&self) -> Result<CompiledPattern, Error> {
        if self.min_plies == 0 || self.min_plies > MAX_PATTERN_PLIES {
            return Err(invalid(format!(
                "a pattern must hold for 1..={MAX_PATTERN_PLIES} plies"
            )));
        }
        let mut required = [Bitboard::EMPTY; 2];
        let mut forbidden = [Bitboard::EMPTY; 2];
        for (color, constraint) in [
            (Color::White, &self.white_pawns),
            (Color::Black, &self.black_pawns),
        ] {
            let name = if color == Color::White {
                "white pawns"
            } else {
                "black pawns"
            };
            let needed = parse_squares(&constraint.required, name)?;
            let excluded = parse_squares(&constraint.forbidden, name)?;
            if (needed & BACK_RANKS).any() {
                return Err(invalid(format!(
                    "{name}: a pawn cannot stand on a back rank"
                )));
            }
            if (needed & excluded).any() {
                return Err(invalid(format!(
                    "{name}: a square cannot both require and forbid a pawn"
                )));
            }
            required[color as usize] = needed;
            forbidden[color as usize] = excluded;
        }
        if (required[0] & required[1]).any() {
            return Err(invalid(
                "a square cannot require both a white and a black pawn",
            ));
        }
        let material = [
            compile_material(&self.black, "black")?,
            compile_material(&self.white, "white")?,
        ];
        Ok(CompiledPattern {
            required,
            forbidden,
            material,
            bishops: self.bishops,
            both_wings: self.pawns_on_both_wings,
            min_plies: self.min_plies,
        })
    }
}

impl CompiledPattern {
    fn holds(&self, board: &Board) -> bool {
        for color in [Color::White, Color::Black] {
            let pawns = board.by_piece(Piece {
                color,
                role: Role::Pawn,
            });
            let side = color as usize;
            if !(pawns & self.required[side] == self.required[side])
                || (pawns & self.forbidden[side]).any()
            {
                return false;
            }
            for (index, role) in MATERIAL_ROLES.into_iter().enumerate() {
                let (min, max) = self.material[side][index];
                if (min, max) == ANY_COUNT {
                    continue;
                }
                let count = board.by_piece(Piece { color, role }).count();
                if count < usize::from(min) || count > usize::from(max) {
                    return false;
                }
            }
        }
        if let Some(relation) = self.bishops {
            let white = board.by_piece(Piece {
                color: Color::White,
                role: Role::Bishop,
            });
            let black = board.by_piece(Piece {
                color: Color::Black,
                role: Role::Bishop,
            });
            let (Some(white), Some(black)) = (white.single_square(), black.single_square()) else {
                return false;
            };
            let same = white.is_light() == black.is_light();
            if same != (relation == BishopRelation::SameColoured) {
                return false;
            }
        }
        if self.both_wings {
            let pawns = board.pawns();
            if (pawns & QUEENSIDE_FILES).is_empty() || (pawns & KINGSIDE_FILES).is_empty() {
                return false;
            }
        }
        true
    }
}

// ---------------------------------------------------------------------------------------------
// The preset catalogue.
// ---------------------------------------------------------------------------------------------

/// How one preset is decided over a game.
#[derive(Debug)]
enum PresetRule {
    /// Any of these patterns (sharing the first one's duration) holds for the game.
    Positions(Vec<CompiledPattern>),
    /// The pattern holds on the position before `color` plays its pawn from `from` to `to`.
    PawnBreak {
        before: CompiledPattern,
        color: Color,
        from: Square,
        to: Square,
    },
    Checkmate,
    Stalemate,
    Promotion,
    Underpromotion,
    SmotheredMate,
    BackRankMate,
    OppositeSideCastling,
    SameSideCastling,
    NeverCastled(Color),
}

struct Preset {
    id: GamePatternPreset,
    category: GamePatternCategory,
    rule: PresetRule,
    /// The wire pattern of a `Positions` rule with exactly one pattern.
    pattern: Option<GamePattern>,
}

fn file_squares(files: &str) -> Vec<String> {
    files
        .chars()
        .flat_map(|file| (2..=7).map(move |rank| format!("{file}{rank}")))
        .collect()
}

fn pawns(required: &[&str], forbidden_files: &str) -> PawnConstraint {
    PawnConstraint {
        required: required.iter().map(|square| (*square).to_owned()).collect(),
        forbidden: file_squares(forbidden_files),
    }
}

/// `pawns` plus single squares that may hold no pawn of that colour.
fn pawns_except(required: &[&str], forbidden_files: &str, forbidden: &[&str]) -> PawnConstraint {
    let mut constraint = pawns(required, forbidden_files);
    constraint
        .forbidden
        .extend(forbidden.iter().map(|square| (*square).to_owned()));
    constraint
}

fn structure(white: PawnConstraint, black: PawnConstraint) -> GamePattern {
    GamePattern {
        white_pawns: white,
        black_pawns: black,
        white: SideMaterial::default(),
        black: SideMaterial::default(),
        bishops: None,
        pawns_on_both_wings: false,
        min_plies: STRUCTURE_PLIES,
    }
}

/// Only the named pieces besides king and pawns: (queens, rooks, bishops, knights).
fn pieces_only(queens: u8, rooks: u8, bishops: u8, knights: u8) -> SideMaterial {
    SideMaterial {
        queens: Some(CountRange::exactly(queens)),
        rooks: Some(CountRange::exactly(rooks)),
        bishops: Some(CountRange::exactly(bishops)),
        knights: Some(CountRange::exactly(knights)),
        pawns: None,
    }
}

fn ending(white: SideMaterial, black: SideMaterial) -> GamePattern {
    GamePattern {
        white_pawns: PawnConstraint::default(),
        black_pawns: PawnConstraint::default(),
        white,
        black,
        bishops: None,
        pawns_on_both_wings: false,
        min_plies: ENDGAME_PLIES,
    }
}

fn compiled(pattern: &GamePattern) -> CompiledPattern {
    // Every catalogue pattern is a constant this module's tests compile; a refusal is a bug in
    // the catalogue, and an empty pattern that never matches is the safe stand-in.
    pattern.compile().unwrap_or(CompiledPattern {
        required: [Bitboard::FULL; 2],
        forbidden: [Bitboard::FULL; 2],
        material: [[ANY_COUNT; 5]; 2],
        bishops: None,
        both_wings: false,
        min_plies: 1,
    })
}

fn square(name: &str) -> Square {
    // The catalogue names only valid squares; see `compiled`.
    name.parse().unwrap_or(Square::A1)
}

fn build_catalogue() -> Vec<Preset> {
    use GamePatternCategory::*;
    use GamePatternPreset as P;
    let position = |id, category, pattern: GamePattern| Preset {
        id,
        category,
        rule: PresetRule::Positions(vec![compiled(&pattern)]),
        pattern: Some(pattern),
    };
    let either = |id, category, patterns: Vec<GamePattern>| Preset {
        id,
        category,
        rule: PresetRule::Positions(patterns.iter().map(compiled).collect()),
        pattern: None,
    };
    let fact = |id, category, rule| Preset {
        id,
        category,
        rule,
        pattern: None,
    };
    let pawn_break = |id, before: GamePattern, color, from: &str, to: &str| Preset {
        id,
        category: PawnStructure,
        rule: PresetRule::PawnBreak {
            before: compiled(&before),
            color,
            from: square(from),
            to: square(to),
        },
        pattern: None,
    };
    let with_bishops = |relation| GamePattern {
        bishops: Some(relation),
        ..ending(pieces_only(0, 0, 1, 0), pieces_only(0, 0, 1, 0))
    };

    let mut catalogue = vec![
        position(
            P::WhiteIqp,
            PawnStructure,
            structure(pawns(&["d4"], "ce"), pawns(&[], "cd")),
        ),
        position(
            P::BlackIqp,
            PawnStructure,
            structure(pawns(&[], "cd"), pawns(&["d5"], "ce")),
        ),
        position(
            P::IqpVsIqp,
            PawnStructure,
            structure(pawns(&["d4"], "ce"), pawns(&["d5"], "ce")),
        ),
        pawn_break(
            P::WhiteIqpBreakVsE6,
            structure(pawns(&["d4"], "ce"), pawns_except(&["e6"], "d", &["c6"])),
            Color::White,
            "d4",
            "d5",
        ),
        pawn_break(
            P::WhiteIqpBreakVsC6,
            structure(pawns(&["d4"], "ce"), pawns_except(&["c6"], "d", &["e6"])),
            Color::White,
            "d4",
            "d5",
        ),
        pawn_break(
            P::BlackIqpBreakVsE3,
            structure(pawns_except(&["e3"], "d", &["c3"]), pawns(&["d5"], "ce")),
            Color::Black,
            "d5",
            "d4",
        ),
        pawn_break(
            P::BlackIqpBreakVsC3,
            structure(pawns_except(&["c3"], "d", &["e3"]), pawns(&["d5"], "ce")),
            Color::Black,
            "d5",
            "d4",
        ),
        position(
            P::Carlsbad,
            PawnStructure,
            structure(pawns(&["d4", "e3"], "c"), pawns(&["c6", "d5"], "e")),
        ),
        position(
            P::ReversedCarlsbad,
            PawnStructure,
            structure(pawns(&["c3", "d4"], "e"), pawns(&["d5", "e6"], "c")),
        ),
        position(
            P::WhiteMaroczyBind,
            PawnStructure,
            structure(pawns(&["c4", "e4"], "d"), pawns(&[], "c")),
        ),
        position(
            P::BlackMaroczyBind,
            PawnStructure,
            structure(pawns(&[], "c"), pawns(&["c5", "e5"], "d")),
        ),
        position(
            P::WhiteHangingPawns,
            PawnStructure,
            structure(pawns(&["c4", "d4"], "be"), pawns(&[], "cd")),
        ),
        position(
            P::BlackHangingPawns,
            PawnStructure,
            structure(pawns(&[], "cd"), pawns(&["c5", "d5"], "be")),
        ),
        position(
            P::WhiteIsolatedPawnCouple,
            PawnStructure,
            structure(pawns(&["c3", "d4"], "be"), pawns(&[], "cd")),
        ),
        position(
            P::BlackIsolatedPawnCouple,
            PawnStructure,
            structure(pawns(&[], "cd"), pawns(&["c6", "d5"], "be")),
        ),
        position(
            P::PawnEnding,
            Endgame,
            ending(pieces_only(0, 0, 0, 0), pieces_only(0, 0, 0, 0)),
        ),
        position(
            P::RookEnding,
            Endgame,
            ending(pieces_only(0, 1, 0, 0), pieces_only(0, 1, 0, 0)),
        ),
        position(
            P::RookEndingBothWings,
            Endgame,
            GamePattern {
                pawns_on_both_wings: true,
                ..ending(pieces_only(0, 1, 0, 0), pieces_only(0, 1, 0, 0))
            },
        ),
        position(
            P::QueenEnding,
            Endgame,
            ending(pieces_only(1, 0, 0, 0), pieces_only(1, 0, 0, 0)),
        ),
        position(
            P::OppositeColouredBishops,
            Endgame,
            with_bishops(BishopRelation::OppositeColoured),
        ),
        position(
            P::SameColouredBishops,
            Endgame,
            with_bishops(BishopRelation::SameColoured),
        ),
        either(
            P::RookVsMinorPiece,
            Endgame,
            vec![
                ending(pieces_only(0, 1, 0, 0), pieces_only(0, 0, 1, 0)),
                ending(pieces_only(0, 1, 0, 0), pieces_only(0, 0, 0, 1)),
                ending(pieces_only(0, 0, 1, 0), pieces_only(0, 1, 0, 0)),
                ending(pieces_only(0, 0, 0, 1), pieces_only(0, 1, 0, 0)),
            ],
        ),
        either(
            P::KnightVsBishop,
            Endgame,
            vec![
                ending(pieces_only(0, 0, 0, 1), pieces_only(0, 0, 1, 0)),
                ending(pieces_only(0, 0, 1, 0), pieces_only(0, 0, 0, 1)),
            ],
        ),
        fact(P::Checkmate, GameEvent, PresetRule::Checkmate),
        fact(P::Stalemate, GameEvent, PresetRule::Stalemate),
        fact(P::Promotion, GameEvent, PresetRule::Promotion),
        fact(P::Underpromotion, GameEvent, PresetRule::Underpromotion),
        fact(P::SmotheredMate, GameEvent, PresetRule::SmotheredMate),
        fact(P::BackRankMate, GameEvent, PresetRule::BackRankMate),
        fact(
            P::OppositeSideCastling,
            Castling,
            PresetRule::OppositeSideCastling,
        ),
        fact(P::SameSideCastling, Castling, PresetRule::SameSideCastling),
        fact(
            P::WhiteNeverCastled,
            Castling,
            PresetRule::NeverCastled(Color::White),
        ),
        fact(
            P::BlackNeverCastled,
            Castling,
            PresetRule::NeverCastled(Color::Black),
        ),
    ];
    // Bit order is the enum order; the list above is written in it.
    catalogue.sort_by_key(|preset| preset.id as u32);
    catalogue
}

fn catalogue() -> &'static [Preset] {
    static CATALOGUE: OnceLock<Vec<Preset>> = OnceLock::new();
    CATALOGUE.get_or_init(build_catalogue)
}

/// The presets the renderer lists, in bit order.
pub(crate) fn preset_infos() -> Vec<GamePatternPresetInfo> {
    catalogue()
        .iter()
        .map(|preset| GamePatternPresetInfo {
            id: preset.id,
            category: preset.category,
            pattern: preset.pattern.clone(),
        })
        .collect()
}

/// The bits a game must carry to match every preset in `presets`.
pub(crate) fn preset_mask(presets: &[GamePatternPreset]) -> i64 {
    presets.iter().fold(0, |mask, preset| mask | preset.bit())
}

// ---------------------------------------------------------------------------------------------
// Stored values.
// ---------------------------------------------------------------------------------------------

/// The stored form of a game's preset bits: the bits and the current catalogue version.
pub(crate) fn encode_stored_value(presets: i64) -> i64 {
    (presets & PRESET_BITS) | (PATTERN_CATALOGUE_VERSION << VERSION_SHIFT)
}

#[cfg(test)]
/// The preset bits of a stored value written under the current catalogue, or `None` for a value
/// that is absent or was written under another catalogue version.
pub(crate) fn current_stored_presets(value: Option<i64>) -> Option<i64> {
    let value = value?;
    (value >> VERSION_SHIFT == PATTERN_CATALOGUE_VERSION).then_some(value & PRESET_BITS)
}

// ---------------------------------------------------------------------------------------------
// The evaluator.
// ---------------------------------------------------------------------------------------------

/// A run of consecutive positions on which a predicate holds.
#[derive(Clone, Copy)]
struct Run {
    min_plies: u16,
    length: u16,
    satisfied: bool,
}

impl Run {
    fn new(min_plies: u16) -> Self {
        Self {
            min_plies,
            length: 0,
            satisfied: false,
        }
    }

    fn step(&mut self, holds: bool) {
        if holds {
            self.length = self.length.saturating_add(1);
            if self.length >= self.min_plies {
                self.satisfied = true;
            }
        } else {
            self.length = 0;
        }
    }

    /// The game ended: a run still open reached its final position.
    fn finish(&mut self) {
        if self.length > 0 {
            self.satisfied = true;
        }
    }
}

/// What one replay of a game found.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(crate) struct GameEvaluation {
    /// Preset bits (not yet a stored value).
    pub(crate) presets: i64,
    /// Whether the custom pattern held, when one was given.
    pub(crate) custom: bool,
}

fn run_of(rule: &PresetRule) -> Option<Run> {
    match rule {
        PresetRule::Positions(patterns) => patterns.first().map(|first| Run::new(first.min_plies)),
        _ => None,
    }
}

/// The squares around a king that its own pieces must fill for a smothered or back-rank mate.
fn all_occupied_by_own(board: &Board, squares: Bitboard, color: Color) -> bool {
    squares & board.by_color(color) == squares
}

fn is_smothered_mate(position: &Chess) -> bool {
    let board = position.board();
    let mated = position.turn();
    let (Some(king), Some(checker)) = (board.king_of(mated), position.checkers().single_square())
    else {
        return false;
    };
    board.role_at(checker) == Some(Role::Knight)
        && all_occupied_by_own(board, attacks::king_attacks(king), mated)
}

fn is_back_rank_mate(position: &Chess) -> bool {
    let board = position.board();
    let mated = position.turn();
    let (Some(king), Some(checker)) = (board.king_of(mated), position.checkers().single_square())
    else {
        return false;
    };
    let back_rank = mated.backrank();
    if king.rank() != back_rank
        || checker.rank() != back_rank
        || !matches!(board.role_at(checker), Some(Role::Rook | Role::Queen))
    {
        return false;
    }
    let next_rank = Bitboard::from_rank(mated.relative_rank(Rank::Second));
    all_occupied_by_own(board, attacks::king_attacks(king) & next_rank, mated)
}

/// Replays a game's mainline once and evaluates every preset and the optional custom pattern.
///
/// Decode policy: an invalid start position, a structurally invalid move blob or a move byte that
/// does not decode makes the whole game evaluate to no preset and no custom match. Game-end facts
/// therefore always describe a completely decoded game.
pub(crate) fn evaluate_game(
    fen: Option<&str>,
    moves: &[u8],
    custom: Option<&CompiledPattern>,
) -> GameEvaluation {
    evaluate_game_inner(fen, moves, custom).unwrap_or_default()
}

fn evaluate_game_inner(
    fen: Option<&str>,
    moves: &[u8],
    custom: Option<&CompiledPattern>,
) -> Option<GameEvaluation> {
    let mut position = super::encoding::database_start_position(0, fen).ok()?;
    let mainline = super::encoding::try_iter_mainline_move_bytes(moves).ok()?;
    let presets = catalogue();

    let had_castling_right = [
        position.castles().has_color(Color::Black),
        position.castles().has_color(Color::White),
    ];
    let mut castled: [Option<CastlingSide>; 2] = [None, None];
    let mut promoted = false;
    let mut underpromoted = false;
    let mut breaks = 0_i64;
    let mut runs: Vec<Option<Run>> = presets.iter().map(|preset| run_of(&preset.rule)).collect();
    let mut custom_run = custom.map(|pattern| Run::new(pattern.min_plies));

    let observe = |board: &Board, runs: &mut Vec<Option<Run>>, custom_run: &mut Option<Run>| {
        for (preset, run) in presets.iter().zip(runs.iter_mut()) {
            if let (PresetRule::Positions(patterns), Some(run)) = (&preset.rule, run) {
                run.step(patterns.iter().any(|pattern| pattern.holds(board)));
            }
        }
        if let (Some(pattern), Some(run)) = (custom, custom_run.as_mut()) {
            run.step(pattern.holds(board));
        }
    };

    observe(position.board(), &mut runs, &mut custom_run);
    for byte in mainline {
        let played = super::encoding::decode_move(byte, &position)?;
        let mover = position.turn();
        for preset in presets {
            if let PresetRule::PawnBreak {
                before,
                color,
                from,
                to,
            } = &preset.rule
            {
                if *color == mover
                    && played.role() == Role::Pawn
                    && played.from() == Some(*from)
                    && played.to() == *to
                    && before.holds(position.board())
                {
                    breaks |= preset.id.bit();
                }
            }
        }
        if let Some(role) = played.promotion() {
            promoted = true;
            underpromoted |= role != Role::Queen;
        }
        if let Move::Castle { .. } = played {
            castled[mover as usize] = played.castling_side();
        }
        position.play_unchecked(&played);
        observe(position.board(), &mut runs, &mut custom_run);
    }

    let mut bits = breaks;
    for (preset, run) in presets.iter().zip(runs.iter_mut()) {
        let matched = match &preset.rule {
            PresetRule::Positions(_) => run.as_mut().is_some_and(|run| {
                run.finish();
                run.satisfied
            }),
            PresetRule::PawnBreak { .. } => false,
            PresetRule::Checkmate => position.is_checkmate(),
            PresetRule::Stalemate => position.is_stalemate(),
            PresetRule::Promotion => promoted,
            PresetRule::Underpromotion => underpromoted,
            PresetRule::SmotheredMate => position.is_checkmate() && is_smothered_mate(&position),
            PresetRule::BackRankMate => position.is_checkmate() && is_back_rank_mate(&position),
            PresetRule::OppositeSideCastling => {
                matches!(castled, [Some(black), Some(white)] if black != white)
            }
            PresetRule::SameSideCastling => {
                matches!(castled, [Some(black), Some(white)] if black == white)
            }
            PresetRule::NeverCastled(color) => {
                had_castling_right[*color as usize] && castled[*color as usize].is_none()
            }
        };
        if matched {
            bits |= preset.id.bit();
        }
    }
    let custom = custom_run.is_some_and(|mut run| {
        run.finish();
        run.satisfied
    });
    Some(GameEvaluation {
        presets: bits,
        custom,
    })
}

// ---------------------------------------------------------------------------------------------
// Storing values: the games a mutation wrote, and the backfill of older games.
// ---------------------------------------------------------------------------------------------

/// Games evaluated and written per batch, at most.
pub(crate) const FILL_BATCH: i64 = 2_000;

/// The encoded moves (comments included) one batch holds in memory, at most: a batch ends early
/// at the game that would pass it, but always holds at least one game.
pub(crate) const FILL_BATCH_BYTES: i64 = 8 * 1024 * 1024;

/// The stored values of the current catalogue lie in `[CURRENT_LOW, CURRENT_HIGH)`.
const CURRENT_LOW: i64 = PATTERN_CATALOGUE_VERSION << VERSION_SHIFT;
const CURRENT_HIGH: i64 = (PATTERN_CATALOGUE_VERSION + 1) << VERSION_SHIFT;

/// Rows without a current stored value: NULL or written under another catalogue version. Every
/// branch is a range of `games_patterns_idx`, so neither a count nor a batch scans the table.
const PENDING_SQL: &str = "Patterns IS NULL OR Patterns < ? OR Patterns >= ?";

#[derive(diesel::QueryableByName)]
struct PatternSource {
    #[diesel(sql_type = diesel::sql_types::Integer, column_name = ID)]
    id: i32,
    #[diesel(sql_type = diesel::sql_types::Nullable<diesel::sql_types::Text>, column_name = FEN)]
    fen: Option<String>,
    #[diesel(sql_type = diesel::sql_types::Nullable<diesel::sql_types::Binary>, column_name = Moves)]
    moves: Option<Vec<u8>>,
}

/// A candidate game and the size of its encoded moves, read without the moves themselves.
#[derive(diesel::QueryableByName)]
struct SizedGame {
    #[diesel(sql_type = diesel::sql_types::Integer, column_name = ID)]
    id: i32,
    #[diesel(sql_type = diesel::sql_types::BigInt)]
    size: i64,
}

/// The leading candidates whose moves fit in [`FILL_BATCH_BYTES`] (at least one).
fn within_batch_bytes(candidates: &[SizedGame]) -> &[SizedGame] {
    let mut total = 0_i64;
    let fitting = candidates
        .iter()
        .take_while(|game| {
            total = total.saturating_add(game.size);
            total <= FILL_BATCH_BYTES
        })
        .count();
    &candidates[..fitting.max(candidates.len().min(1))]
}

/// Loads the start position and moves of `games`.
fn load_sources(
    db: &mut diesel::SqliteConnection,
    games: &[SizedGame],
) -> Result<Vec<PatternSource>, Error> {
    use diesel::prelude::*;

    let ids = games
        .iter()
        .map(|game| game.id.to_string())
        .collect::<Vec<_>>()
        .join(",");
    Ok(diesel::sql_query(format!(
        "SELECT ID, FEN, Moves FROM Games WHERE ID IN ({ids})"
    ))
    .load(db)?)
}

#[derive(diesel::QueryableByName)]
struct PendingCount {
    #[diesel(sql_type = diesel::sql_types::BigInt)]
    count: i64,
}

/// Evaluates `rows` in parallel and writes their stored values. Returns how many were written.
fn store_values(
    db: &mut diesel::SqliteConnection,
    rows: &[PatternSource],
    cancellation: &tokio_util::sync::CancellationToken,
) -> Result<u32, Error> {
    use diesel::prelude::*;
    use rayon::prelude::*;

    use super::schema::games;

    let values: Vec<(i32, i64)> = rows
        .par_iter()
        .map(|row| {
            let moves = row.moves.as_deref().unwrap_or_default();
            let presets = evaluate_game(row.fen.as_deref(), moves, None).presets;
            (row.id, encode_stored_value(presets))
        })
        .collect();
    let mut written = 0_u32;
    for (id, value) in values {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        diesel::update(games::table.find(id))
            .set(games::patterns.eq(value))
            .execute(db)?;
        written = written.saturating_add(1);
    }
    Ok(written)
}

/// Stores the patterns of the games this transaction inserted or whose moves it changed (the
/// `PatternDirty` rows the triggers keep), in batches bounded by [`FILL_BATCH`] games and
/// [`FILL_BATCH_BYTES`], and empties the table.
/// Runs inside the caller's transaction; a cancellation rolls the caller back.
pub(crate) fn fill_dirty_game_patterns(
    db: &mut diesel::SqliteConnection,
    cancellation: &tokio_util::sync::CancellationToken,
) -> Result<(), Error> {
    use diesel::prelude::*;
    use diesel::sql_query;
    use diesel::sql_types::{BigInt, Integer};

    let mut after = i32::MIN;
    loop {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let candidates: Vec<SizedGame> = sql_query(
            "SELECT g.ID, COALESCE(length(g.Moves), 0) AS size
             FROM PatternDirty d JOIN Games g ON g.ID = d.GameID
             WHERE d.GameID > ? ORDER BY d.GameID LIMIT ?",
        )
        .bind::<Integer, _>(after)
        .bind::<BigInt, _>(FILL_BATCH)
        .load(db)?;
        let batch = within_batch_bytes(&candidates);
        let Some(last) = batch.last().map(|game| game.id) else {
            break;
        };
        let rows = load_sources(db, batch)?;
        store_values(db, &rows, cancellation)?;
        after = last;
    }
    // Every listed game is stored now; what is left names deleted games.
    sql_query("DELETE FROM PatternDirty").execute(db)?;
    Ok(())
}

/// How many games have no current stored value.
pub(crate) fn pending_game_patterns(db: &mut diesel::SqliteConnection) -> Result<i64, Error> {
    use diesel::prelude::*;
    use diesel::sql_types::BigInt;

    Ok(diesel::sql_query(format!(
        "SELECT COUNT(*) AS count FROM Games WHERE {PENDING_SQL}"
    ))
    .bind::<BigInt, _>(CURRENT_LOW)
    .bind::<BigInt, _>(CURRENT_HIGH)
    .get_result::<PendingCount>(db)?
    .count)
}

/// Stores up to [`FILL_BATCH`] games (and [`FILL_BATCH_BYTES`]) without a current value, in one
/// transaction: their rows are read, evaluated and written with no other write in between. Returns
/// how many were written; 0 means none is pending.
pub(crate) fn backfill_game_patterns_batch(
    db: &mut diesel::SqliteConnection,
    cancellation: &tokio_util::sync::CancellationToken,
) -> Result<u32, Error> {
    use diesel::prelude::*;
    use diesel::sql_types::BigInt;

    super::write_transaction::write_transaction(db, |db| {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let candidates: Vec<SizedGame> = diesel::sql_query(format!(
            "SELECT ID, COALESCE(length(Moves), 0) AS size FROM Games WHERE ID IN (
                 SELECT ID FROM Games WHERE {PENDING_SQL} LIMIT ?)"
        ))
        .bind::<BigInt, _>(CURRENT_LOW)
        .bind::<BigInt, _>(CURRENT_HIGH)
        .bind::<BigInt, _>(FILL_BATCH)
        .load(db)?;
        let batch = within_batch_bytes(&candidates);
        if batch.is_empty() {
            return Ok(0);
        }
        let rows = load_sources(db, batch)?;
        let written = store_values(db, &rows, cancellation)?;
        // A backfilled game no longer needs its dirty entry.
        for row in &rows {
            diesel::sql_query("DELETE FROM PatternDirty WHERE GameID = ?")
                .bind::<diesel::sql_types::Integer, _>(row.id)
                .execute(db)?;
        }
        Ok(written)
    })
}

// ---------------------------------------------------------------------------------------------
// SQL functions for the game list.
// ---------------------------------------------------------------------------------------------

diesel::sql_function! {
    /// A game's stored value computed from its start position and moves.
    fn game_patterns(
        fen: diesel::sql_types::Nullable<diesel::sql_types::Text>,
        moves: diesel::sql_types::Nullable<diesel::sql_types::Binary>
    ) -> diesel::sql_types::BigInt;
}

diesel::sql_function! {
    /// Whether a game holds the custom pattern given as JSON.
    fn game_matches_pattern(
        fen: diesel::sql_types::Nullable<diesel::sql_types::Text>,
        moves: diesel::sql_types::Nullable<diesel::sql_types::Binary>,
        spec: diesel::sql_types::Text
    ) -> diesel::sql_types::Bool;
}

/// `game_matches_pattern`'s result: a spec that does not parse raises an SQL error, so a broken
/// filter fails the query instead of silently matching nothing.
#[derive(Debug)]
struct PatternMatch(Result<bool, String>);

impl diesel::serialize::ToSql<diesel::sql_types::Bool, diesel::sqlite::Sqlite> for PatternMatch {
    fn to_sql<'b>(
        &'b self,
        out: &mut diesel::serialize::Output<'b, '_, diesel::sqlite::Sqlite>,
    ) -> diesel::serialize::Result {
        use diesel::sql_types::Integer;
        match &self.0 {
            Ok(true) => {
                <i32 as diesel::serialize::ToSql<Integer, diesel::sqlite::Sqlite>>::to_sql(&1, out)
            }
            Ok(false) => {
                <i32 as diesel::serialize::ToSql<Integer, diesel::sqlite::Sqlite>>::to_sql(&0, out)
            }
            Err(message) => Err(message.clone().into()),
        }
    }
}

thread_local! {
    /// The last custom pattern this thread compiled: one query binds one spec for every row.
    static COMPILED_SPEC: std::cell::RefCell<Option<(String, Result<CompiledPattern, String>)>> =
        const { std::cell::RefCell::new(None) };
}

fn compile_spec(spec: &str) -> Result<CompiledPattern, String> {
    let pattern: GamePattern =
        serde_json::from_str(spec).map_err(|error| format!("invalid game pattern: {error}"))?;
    pattern.compile().map_err(|error| error.to_string())
}

fn matches_spec(fen: Option<&str>, moves: Option<&[u8]>, spec: &str) -> Result<bool, String> {
    COMPILED_SPEC.with(|cache| {
        let mut cache = cache.borrow_mut();
        if cache.as_ref().is_none_or(|(cached, _)| cached != spec) {
            *cache = Some((spec.to_owned(), compile_spec(spec)));
        }
        let Some((_, compiled)) = cache.as_ref() else {
            return Err("game pattern cache is empty".to_owned());
        };
        let compiled = compiled.as_ref().map_err(Clone::clone)?;
        Ok(evaluate_game(fen, moves.unwrap_or_default(), Some(compiled)).custom)
    })
}

/// Registers the game list's pattern functions on a connection.
pub(crate) fn register_sql_functions(
    conn: &mut diesel::SqliteConnection,
) -> diesel::QueryResult<()> {
    game_patterns::register_impl(conn, |fen: Option<String>, moves: Option<Vec<u8>>| {
        let moves = moves.unwrap_or_default();
        encode_stored_value(evaluate_game(fen.as_deref(), &moves, None).presets)
    })?;
    game_matches_pattern::register_impl(
        conn,
        |fen: Option<String>, moves: Option<Vec<u8>>, spec: String| {
            PatternMatch(matches_spec(fen.as_deref(), moves.as_deref(), &spec))
        },
    )
}

/// The SQL condition that a game carries every preset in `mask`: its stored value when that is
/// current, else the value computed on the fly, so the result never depends on the backfill.
pub(crate) fn presets_condition(mask: i64) -> String {
    // Every number is a constant of this module or a mask built from preset bits; nothing here
    // comes from the renderer as text.
    format!(
        "((CASE WHEN Games.Patterns >= {CURRENT_LOW} AND Games.Patterns < {CURRENT_HIGH} \
         THEN Games.Patterns ELSE game_patterns(Games.FEN, Games.Moves) END) & {mask}) = {mask}"
    )
}

// ---------------------------------------------------------------------------------------------
// Commands.
// ---------------------------------------------------------------------------------------------

/// The presets the game list offers, in bit order.
#[tauri::command]
#[specta::specta]
pub fn list_game_patterns() -> Vec<GamePatternPresetInfo> {
    preset_infos()
}

/// What a pattern backfill did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PatternIndexStatus {
    /// Every game without a current value was stored.
    Done,
    /// Every game already had a current value; no progress was started.
    Nothing,
    /// The database can be read but not written (a read-only file, a read-only grant, a
    /// linked collection); the game list computes the patterns on the fly instead.
    NotWritable,
    /// Another backfill of this database is running in this process.
    AlreadyRunning,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PatternIndexOutcome {
    pub indexed: u32,
    pub status: PatternIndexStatus,
}

/// The databases being backfilled in this process. An entry lives exactly as long as its
/// [`RunningBackfill`] guard, so every exit path (done, error, cancellation, panic) removes it.
fn running_backfills() -> &'static std::sync::Mutex<std::collections::HashSet<std::path::PathBuf>> {
    static RUNNING: OnceLock<std::sync::Mutex<std::collections::HashSet<std::path::PathBuf>>> =
        OnceLock::new();
    RUNNING.get_or_init(Default::default)
}

struct RunningBackfill(std::path::PathBuf);

impl RunningBackfill {
    fn claim(path: &std::path::Path) -> Option<Self> {
        let mut running = running_backfills()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        running
            .insert(path.to_path_buf())
            .then(|| Self(path.to_path_buf()))
    }
}

#[cfg(test)]
pub(crate) fn claim_backfill_for_test(path: &std::path::Path) -> Option<impl Drop> {
    RunningBackfill::claim(path)
}

impl Drop for RunningBackfill {
    fn drop(&mut self) {
        running_backfills()
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .remove(&self.0);
    }
}

/// The path authority refusing to mutate a database whose read it just allowed: the handle was
/// granted for reading only (`InvalidInput`), it is a linked collection's index or retired copy,
/// or the file is read-only ([`is_read_only_refusal`]). Every other resolution failure is an
/// error.
fn is_mutation_refusal(error: &Error) -> bool {
    match error {
        Error::InvalidInput(_) => true,
        Error::Conflict(message) => message == super::linked_collections::INDEX_DATABASE_REFUSAL,
        _ => is_read_only_refusal(error),
    }
}

/// SQLite refusing a write because the file or its directory is read-only.
fn is_read_only_refusal(error: &Error) -> bool {
    error.category() == crate::error::ErrorCategory::Permission || error.is_database_read_only()
}

fn not_writable() -> PatternIndexOutcome {
    PatternIndexOutcome {
        indexed: 0,
        status: PatternIndexStatus::NotWritable,
    }
}

/// Stores the patterns of every game of `file` that has no current value, in batches, with
/// progress under the renderer's `progress_id`. Cancellable through `ticket`; committed batches
/// stay (they are valid), the rest stays pending.
#[tauri::command]
#[specta::specta]
pub async fn index_game_patterns(
    progress_id: String,
    file: super::DatabaseHandle,
    ticket: Option<String>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, crate::AppState>,
) -> Result<PatternIndexOutcome, Error> {
    let owner = window.label();
    crate::wait_for_reserved_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        owner,
        crate::infra::operations::ReservationKind::Conversion,
    )
    .await?;
    let operation = match ticket.as_deref() {
        Some(ticket) => state.operations.claim_conversion(ticket, owner)?,
        None => state.operations.accept("index_game_patterns")?,
    };
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = std::sync::Arc::clone(&state.database_repository);
    let search_cache = std::sync::Arc::clone(&state.search_cache);
    crate::infra::operations::run_native_operation(operation, "index_game_patterns", async move {
        crate::infra::blocking::DATABASE_SCAN_BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                index_game_patterns_blocking(
                    &authority,
                    &repository,
                    &search_cache,
                    file,
                    app,
                    progress_id,
                    token,
                )
            })
            .await
    })
    .await
}

#[allow(clippy::too_many_arguments)] // The shared stores, the request and the operation's context.
pub(crate) fn index_game_patterns_blocking<R: tauri::Runtime>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &std::sync::Arc<super::DatabaseRepository>,
    search_cache: &std::sync::Arc<crate::SearchCache>,
    file: super::DatabaseHandle,
    app: tauri::AppHandle<R>,
    progress_id: String,
    cancellation: &tokio_util::sync::CancellationToken,
) -> Result<PatternIndexOutcome, Error> {
    use crate::infra::path_authority::PathOperation;

    // A database that cannot be read is an error; one that can be read but not written is not.
    let read = super::resolve_database(authority, &file, PathOperation::DatabaseRead)?;
    let target = match super::resolve_database(authority, &file, PathOperation::DatabaseMutate) {
        Ok(target) => target,
        Err(error) if is_mutation_refusal(&error) => return Ok(not_writable()),
        Err(error) => return Err(error),
    };
    if read.path() != target.path() {
        return Err(Error::Conflict(
            "the database changed while it was opened".into(),
        ));
    }
    let Some(_running) = RunningBackfill::claim(target.path()) else {
        return Ok(PatternIndexOutcome {
            indexed: 0,
            status: PatternIndexStatus::AlreadyRunning,
        });
    };
    match repository.ensure_schema_current(&target, Some(cancellation)) {
        Err(error) if is_read_only_refusal(&error) => return Ok(not_writable()),
        result => result?,
    }
    let pending = {
        let mut db = repository.connection(&target, Some(cancellation))?;
        super::sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
            pending_game_patterns(&mut db)
        })?
    };
    if pending == 0 {
        return Ok(PatternIndexOutcome {
            indexed: 0,
            status: PatternIndexStatus::Nothing,
        });
    }
    let progress =
        crate::progress::JobProgress::best_effort(app.clone(), progress_id, "index_game_patterns");
    let diagnosed = std::sync::atomic::AtomicBool::new(false);
    let result = (|| {
        let mut indexed = 0_u32;
        loop {
            let batch = repository.with_write_lock_cancellable(&target, cancellation, || {
                let mut connection =
                    repository.initialization_connection(&target, Some(cancellation))?;
                // Stored values change no game: the revision and the search index stay.
                super::derived_writes::store_batch(
                    repository,
                    search_cache,
                    &target,
                    &mut connection,
                    cancellation,
                    |db| backfill_game_patterns_batch(db, cancellation),
                )
            });
            let written = match batch {
                Err(error) if indexed == 0 && is_read_only_refusal(&error) => {
                    return Ok(not_writable());
                }
                result => result?,
            };
            if written == 0 {
                return Ok(PatternIndexOutcome {
                    indexed,
                    status: PatternIndexStatus::Done,
                });
            }
            indexed = indexed.saturating_add(written);
            if let Some(progress) = &progress {
                let done = f64::from(indexed) / pending as f64;
                crate::progress::report_running_progress(
                    &app.state::<crate::AppState>().progress_state,
                    &app,
                    &progress.lease(),
                    crate::progress::RunningProgressUpdate {
                        progress: (done.min(1.0) * 100.0) as f32,
                        count: Some(indexed),
                    },
                    "index_game_patterns",
                    &diagnosed,
                    cancellation,
                )?;
            }
        }
    })();
    super::derived_writes::finish_batches(authority, repository, search_cache, &file, &target);
    match &progress {
        Some(progress) => {
            crate::progress::complete_preserving_result(result, |state| progress.complete(state))
        }
        None => result,
    }
}

#[cfg(test)]
mod tests;
