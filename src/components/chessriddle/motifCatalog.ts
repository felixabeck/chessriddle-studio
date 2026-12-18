/**
 * Copied snapshot from ChessRiddle frontend/web/src/lib/constants/motifs.ts and
 * frontend/shared/icon-catalog.json (2026-11-11). Server availability owns the list.
 */
export const CATEGORY_ORDER = [
    "tactics",
    "mates",
    "endgames",
    "phases",
    "position",
    "other",
] as const;
export type MotifCategory = (typeof CATEGORY_ORDER)[number];

const MOTIF_METADATA: Record<string, { category: MotifCategory; icon: string }> = {
    fork: {
        category: "tactics",
        icon: "🔱",
    },
    pin: {
        category: "tactics",
        icon: "📌",
    },
    skewer: {
        category: "tactics",
        icon: "🗡️",
    },
    sacrifice: {
        category: "tactics",
        icon: "🪦",
    },
    discoveredAttack: {
        category: "tactics",
        icon: "🎭",
    },
    deflection: {
        category: "tactics",
        icon: "↪",
    },
    interference: {
        category: "tactics",
        icon: "🚧",
    },
    attraction: {
        category: "tactics",
        icon: "🧲",
    },
    hangingPiece: {
        category: "tactics",
        icon: "🎣",
    },
    quietMove: {
        category: "tactics",
        icon: "🤫",
    },
    doubleBishopMate: {
        category: "tactics",
        icon: "♗♗",
    },
    doubleCheck: {
        category: "tactics",
        icon: "++",
    },
    xRayAttack: {
        category: "tactics",
        icon: "📡",
    },
    zugzwang: {
        category: "tactics",
        icon: "⛓️",
    },
    trappedPiece: {
        category: "tactics",
        icon: "🪤",
    },
    clearance: {
        category: "tactics",
        icon: "🧹",
    },
    defensiveMove: {
        category: "tactics",
        icon: "🛡",
    },
    intermezzo: {
        category: "tactics",
        icon: "⏸️",
    },
    capturingDefender: {
        category: "tactics",
        icon: "✂️",
    },
    attackingF2F7: {
        category: "tactics",
        icon: "f7",
    },
    mate: {
        category: "mates",
        icon: "#",
    },
    mateIn1: {
        category: "mates",
        icon: "#1",
    },
    mateIn2: {
        category: "mates",
        icon: "#2",
    },
    mateIn3: {
        category: "mates",
        icon: "#3",
    },
    mateIn4: {
        category: "mates",
        icon: "#4",
    },
    mateIn5: {
        category: "mates",
        icon: "#5",
    },
    smotheredMate: {
        category: "mates",
        icon: "#♞",
    },
    backRankMate: {
        category: "mates",
        icon: "#♜",
    },
    bodenMate: {
        category: "mates",
        icon: "♗×♗",
    },
    hookMate: {
        category: "mates",
        icon: "🪝",
    },
    anastasiaMate: {
        category: "mates",
        icon: "👸",
    },
    arabianMate: {
        category: "mates",
        icon: "🐎",
    },
    dovetailMate: {
        category: "mates",
        icon: "◆♚",
    },
    killBoxMate: {
        category: "mates",
        icon: "▢♚",
    },
    vukovicMate: {
        category: "mates",
        icon: "♜♞",
    },
    bishopEndgame: {
        category: "endgames",
        icon: "♗",
    },
    knightEndgame: {
        category: "endgames",
        icon: "♘",
    },
    pawnEndgame: {
        category: "endgames",
        icon: "♙",
    },
    rookEndgame: {
        category: "endgames",
        icon: "♖",
    },
    queenEndgame: {
        category: "endgames",
        icon: "♕",
    },
    queenRookEndgame: {
        category: "endgames",
        icon: "♕♖",
    },
    opening: {
        category: "phases",
        icon: "🏁",
    },
    middlegame: {
        category: "phases",
        icon: "🌗",
    },
    endgame: {
        category: "phases",
        icon: "⏳",
    },
    kingsideAttack: {
        category: "position",
        icon: "→♚",
    },
    queensideAttack: {
        category: "position",
        icon: "♛←",
    },
    exposedKing: {
        category: "position",
        icon: "♚⚠️",
    },
    advancedPawn: {
        category: "position",
        icon: "⬆♙",
    },
    promotion: {
        category: "position",
        icon: "♙→♕",
    },
    underPromotion: {
        category: "position",
        icon: "♙→♘",
    },
    castling: {
        category: "position",
        icon: "0-0",
    },
    enPassant: {
        category: "position",
        icon: "↗♙",
    },
    short: {
        category: "other",
        icon: "🏃",
    },
    long: {
        category: "other",
        icon: "📏",
    },
    veryLong: {
        category: "other",
        icon: "🔢",
    },
    oneMove: {
        category: "other",
        icon: "1️⃣",
    },
    master: {
        category: "other",
        icon: "🎓",
    },
    masterVsMaster: {
        category: "other",
        icon: "🎓🎓",
    },
    superGM: {
        category: "other",
        icon: "★",
    },
    crushing: {
        category: "other",
        icon: "👊",
    },
    advantage: {
        category: "other",
        icon: "➕",
    },
    equality: {
        category: "other",
        icon: "⚖",
    },
};

export function motifMeta(name: string): { category: MotifCategory; icon: string } {
    return Object.hasOwn(MOTIF_METADATA, name)
        ? MOTIF_METADATA[name]
        : { category: "other", icon: "•" };
}

export const ALL_MOTIFS_ICON = "🗂️";
export const DIFFICULTY_GLYPHS = ["♙", "♘", "♗", "♖", "♕"] as const;
