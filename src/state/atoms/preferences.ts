/** App-wide display, board, sound and session preferences. */
import type { MantineColorScheme } from "@mantine/core";
import type { SetStateAction } from "react";
import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import {
    getSessionPersistenceSnapshot,
    savePublicSessions,
    subscribeSessionPersistence,
    type Session,
    type SessionPersistenceSnapshot,
} from "../../utils/session";
import { createPreferenceStorage, createZodStorage } from "../utils";
import { FONT_SCALE_DEFAULT, fontScaleSchema } from "../fontScale";
import {
    COACH_VOICE_SPEED,
    coachReadAloudSchema,
    coachVoiceSpeedSchema,
    coachVoicesSchema,
    soundCollectionSchema,
    soundVolumeSchema,
    type CoachReadAloud,
} from "../preferenceSchemas";
import { PIECE_SCALE_DEFAULT, pieceScaleSchema } from "../pieceScale";
import { MOVE_NOTATION_TYPES, type MoveNotationType } from "@/utils/moveNotation";
import {
    BOARD_BORDER_COLOR_DEFAULT,
    COORDINATE_MODES,
    type CoordinateMode,
} from "../boardSurround";
import { hexColorSchema } from "../hexColor";
import {
    LAST_MOVE_HIGHLIGHT_COLOR_DEFAULT,
    LAST_MOVE_HIGHLIGHT_OPACITY_DEFAULT,
    lastMoveHighlightOpacitySchema,
} from "../lastMoveHighlight";
import {
    DEFAULT_BOARD_IMAGE,
    DEFAULT_PIECE_SET,
    boardImageSchema,
    pieceSetSchema,
    type BoardImage,
    type PieceSet,
} from "../artworkCatalog";
import { documentPreferences } from "./rendererState";
import { RESTORE_OPEN_TABS_KEY } from "../restoreOpenTabs";
import { confirmedRepliesSchema } from "../repertoireConfirmations";
import { PRINT_LAYOUT_DEFAULT, printLayoutSchema, type PrintLayout } from "../printLayout";

export const tableViewAtom = atomWithStorage<boolean>(
    "table-view",
    false,
    createPreferenceStorage(false),
);

/**
 * A repertoire in Read shows only the current move's comment; earlier moves of the line show a
 * comment marker instead (View menu, sheet row 74). On unless switched off. Has no effect outside
 * Read or with comments off. An unreadable stored value reads as on.
 */
export const readCurrentCommentOnlyAtom = atomWithStorage<boolean>(
    "read-current-comment-only",
    true,
    createPreferenceStorage(true),
);

/** Recorded clock times after each move in the notation (View menu); on unless switched off. */
export const showClockTimesAtom = atomWithStorage<boolean>(
    "notation-clock-times",
    true,
    createPreferenceStorage(true),
);

/**
 * Engine evaluations after each move in the notation (View menu, table view); on unless switched
 * off. Independent of Show comments. An unreadable stored value reads as on.
 */
export const showEvaluationsAtom = atomWithStorage<boolean>(
    "notation-evaluations",
    true,
    createPreferenceStorage(true),
);

/**
 * Move-quality marks a game report wrote (`getReportOwnedMark`), in the notation and on the board
 * (View menu); on unless switched off. The player's own marks always show.
 */
export const showEngineMarksAtom = atomWithStorage<boolean>(
    "notation-engine-marks",
    true,
    createPreferenceStorage(true),
);

/**
 * Better lines a game report added (`TreeNode.reportLine`), in the notation and on the board (View
 * menu); on unless switched off. The player's own variations always show.
 */
export const showEngineLinesAtom = atomWithStorage<boolean>(
    "notation-engine-lines",
    true,
    createPreferenceStorage(true),
);

/**
 * Whether the Repertoire panel's table shows the reference database's moves the repertoire does not
 * hold at the position ("Other moves from the database"); closed unless opened. An unreadable stored
 * value reads as closed.
 */
export const repertoireOtherMovesOpenAtom = atomWithStorage<boolean>(
    "repertoire-other-moves-open",
    false,
    createPreferenceStorage(false),
);

/**
 * Positions with several own replies the user confirmed in the Repertoire panel's list
 * (`confirmationKey`s, bounded): only that list reads them, to hide confirmed entries.
 */
export const confirmedRepliesAtom = documentPreferences.atomWithStorage<string[]>(
    "repertoire-confirmed-replies",
    [],
    createZodStorage(confirmedRepliesSchema, localStorage),
);

/** Whether a printed game shows its saved engine evaluations (Print dialog); off unless ticked. */
export const printIncludeEvaluationsAtom = documentPreferences.atomWithStorage<boolean>(
    "print-include-evaluations",
    false,
    // Read when the document initializes, like the layout, so the first preview is already right.
    createPreferenceStorage(false),
);

/** The printed game's layout (Print dialog options), remembered between prints. */
export const printLayoutAtom = documentPreferences.atomWithStorage<PrintLayout>(
    "print-layout",
    PRINT_LAYOUT_DEFAULT,
    // Read when the document initializes, so the first preview already uses the stored layout.
    createZodStorage(printLayoutSchema, localStorage),
);

/**
 * Whether the game review's Key moments list shows moves that are key moments only through an
 * inaccuracy (`?!`): the Inaccuracies switch in the list's head, on unless switched off. An
 * unreadable stored value reads as on.
 */
export const showKeyMomentInaccuraciesAtom = atomWithStorage<boolean>(
    "key-moments-inaccuracies",
    true,
    createPreferenceStorage(true),
);

export const fontSizeAtom = atomWithStorage(
    "font-size",
    FONT_SCALE_DEFAULT,
    createZodStorage(fontScaleSchema, localStorage),
);

export const THEME_VARIANTS = ["default", "dim"] as const;
export type ThemeVariant = (typeof THEME_VARIANTS)[number];

export function isDimActive(colorScheme: MantineColorScheme, variant: ThemeVariant) {
    return colorScheme === "dark" && variant === "dim";
}

// Hydrated with the document's eager preferences, so a stored Dim applies on the first render
// instead of painting Dark first.
export const themeVariantAtom = documentPreferences.atomWithStorage<ThemeVariant>(
    "theme-variant",
    "default",
    createZodStorage(z.enum(THEME_VARIANTS), localStorage),
);

export const pieceSizeAtom = atomWithStorage(
    "piece-size",
    PIECE_SCALE_DEFAULT,
    createZodStorage(pieceScaleSchema, localStorage),
);

// The storage key is "letters" for historic reasons; its value is the notation type.
export const moveNotationTypeAtom = atomWithStorage<MoveNotationType>(
    "letters",
    "symbols",
    createZodStorage(z.enum(MOVE_NOTATION_TYPES), localStorage),
);
export const MOVE_METHODS = ["drag", "select", "both"] as const;
export const moveMethodAtom = atomWithStorage<(typeof MOVE_METHODS)[number]>(
    "move-method",
    "both",
    createZodStorage(z.enum(MOVE_METHODS), localStorage),
);
export const spellCheckAtom = atomWithStorage<boolean>(
    "spell-check",
    false,
    createPreferenceStorage(false),
);
/** Spell checking is on, but this system has no dictionary for the player's languages. */
export const spellCheckDictionaryMissingAtom = atom(false);
export const moveInputAtom = atomWithStorage<boolean>(
    "move-input",
    false,
    createPreferenceStorage(false),
);
export const showDestsAtom = atomWithStorage<boolean>(
    "show-dests",
    true,
    createPreferenceStorage(true),
);
export const moveHighlightAtom = atomWithStorage<boolean>(
    "move-highlight",
    true,
    createPreferenceStorage(true),
);
export const lastMoveHighlightColorAtom = atomWithStorage<string>(
    "last-move-highlight-color",
    LAST_MOVE_HIGHLIGHT_COLOR_DEFAULT,
    createZodStorage(hexColorSchema, localStorage),
);
export const lastMoveHighlightOpacityAtom = atomWithStorage<number>(
    "last-move-highlight-opacity",
    LAST_MOVE_HIGHLIGHT_OPACITY_DEFAULT,
    createZodStorage(lastMoveHighlightOpacitySchema, localStorage),
);
export const snapArrowsAtom = atomWithStorage<boolean>(
    "snap-dests",
    true,
    createPreferenceStorage(true),
);
export const showArrowsAtom = atomWithStorage<boolean>(
    "show-arrows",
    true,
    createPreferenceStorage(true),
);
export const showConsecutiveArrowsAtom = atomWithStorage<boolean>(
    "show-consecutive-arrows",
    false,
    createPreferenceStorage(false),
);
export const showVariationArrowsAtom = atomWithStorage<boolean>(
    "show-variation-arrows",
    false,
    createPreferenceStorage(false),
);
export const eraseDrawablesOnClickAtom = atomWithStorage<boolean>(
    "erase-drawables-on-click",
    true,
    createPreferenceStorage(true),
);
export const autoPromoteAtom = atomWithStorage<boolean>(
    "auto-promote",
    true,
    createPreferenceStorage(true),
);
// Read before first use: a board's first render after a reload must not autosave a restored
// unsaved tab on the default while the stored choice is off.
export const autoSaveAtom = documentPreferences.atomWithStorage<boolean>(
    "auto-save",
    true,
    createPreferenceStorage(true),
);
export const previewBoardOnHoverAtom = atomWithStorage<boolean>(
    "preview-board-on-hover",
    true,
    createPreferenceStorage(true),
);
export const flipBoardAfterMoveAtom = atomWithStorage<boolean>(
    "flip-board-after-move",
    true,
    createPreferenceStorage(true),
);
export const enableBoardScrollAtom = atomWithStorage<boolean>(
    "board-scroll",
    true,
    createPreferenceStorage(true),
);
/** Next move at a branch point opens a list of every continuation instead of following the main line. */
export const chooseVariationAtom = atomWithStorage<boolean>(
    "choose-variation",
    true,
    createPreferenceStorage(true),
);
/** How captured material shows beside the players: surplus only, every capture, or not at all. */
export const MATERIAL_DISPLAY_MODES = ["diff", "all", "none"] as const;
export type MaterialDisplay = (typeof MATERIAL_DISPLAY_MODES)[number];
export const materialDisplayAtom = atomWithStorage<MaterialDisplay>(
    "material-display",
    "diff",
    createZodStorage(z.enum(MATERIAL_DISPLAY_MODES), localStorage),
);
/** Hide notation in game previews, and in games opened from those previews. */
// Hydrated with the document's eager preferences, so opening a game from a preview
// sees the stored choice even when no preview or settings page has mounted it.
export const hidePreviewMovesAtom = documentPreferences.atomWithStorage<boolean>(
    "hide-preview-moves",
    false,
    createPreferenceStorage(false),
);
export const BOARD_ANIMATION_SPEEDS = ["off", "fast", "normal", "slow"] as const;
export type BoardAnimationSpeed = (typeof BOARD_ANIMATION_SPEEDS)[number];
/** Piece movement animation length in milliseconds; "off" disables animation. */
export const BOARD_ANIMATION_DURATION_MS: Record<Exclude<BoardAnimationSpeed, "off">, number> = {
    fast: 150,
    normal: 250,
    slow: 450,
};
export const boardAnimationSpeedAtom = atomWithStorage<BoardAnimationSpeed>(
    "board-animation-speed",
    "normal",
    createZodStorage(z.enum(BOARD_ANIMATION_SPEEDS), localStorage),
);
/**
 * Side-panel tab a board opens on; a repertoire's board follows `DEFAULT_REPERTOIRE_PANEL_TABS`.
 * Practice is in neither list: repertoires open it only on request.
 */
export const DEFAULT_PANEL_TABS = [
    "info",
    "analysis",
    "report",
    "database",
    "annotate",
    "coach",
] as const;
export type DefaultPanelTab = (typeof DEFAULT_PANEL_TABS)[number];
// Hydrated with the document's eager preferences, so `tabFamily` sees the stored choice even when
// no settings page has mounted it.
export const defaultPanelTabAtom = documentPreferences.atomWithStorage<DefaultPanelTab>(
    "default-panel-tab",
    "info",
    createZodStorage(z.enum(DEFAULT_PANEL_TABS), localStorage),
);
/** Side-panel tab a repertoire's board opens on. */
export const DEFAULT_REPERTOIRE_PANEL_TABS = ["repertoire", ...DEFAULT_PANEL_TABS] as const;
export type DefaultRepertoirePanelTab = (typeof DEFAULT_REPERTOIRE_PANEL_TABS)[number];
// Hydrated eagerly for `tabFamily`, like `defaultPanelTabAtom`.
export const defaultRepertoirePanelTabAtom =
    documentPreferences.atomWithStorage<DefaultRepertoirePanelTab>(
        "default-repertoire-panel-tab",
        "repertoire",
        createZodStorage(z.enum(DEFAULT_REPERTOIRE_PANEL_TABS), localStorage),
    );
/** The default panels to offer: the Coach only where it is available. */
export function offeredPanelTabs(coachEnabled: boolean): readonly DefaultPanelTab[] {
    return DEFAULT_PANEL_TABS.filter((panel) => panel !== "coach" || coachEnabled);
}
/** The panel shown for a stored one: Info stands in for the Coach while it is not available. */
export function effectivePanelTab<Panel extends string>(
    panel: Panel,
    coachEnabled: boolean,
): Panel | "info" {
    return panel === "coach" && !coachEnabled ? "info" : panel;
}
export const showCoordinatesAtom = documentPreferences.atomWithStorage<CoordinateMode>(
    "show-coordinates-v2",
    "no",
    createZodStorage(z.enum(COORDINATE_MODES), localStorage),
);
export const soundCollectionAtom = documentPreferences.atomWithStorage<string>(
    "sound-collection",
    "standard",
    createZodStorage<string>(soundCollectionSchema, localStorage),
);

export const soundVolumeAtom = documentPreferences.atomWithStorage<number>(
    "sound-volume",
    0.8,
    createZodStorage(soundVolumeSchema, localStorage),
);

/**
 * When the Coach reads an answer aloud by itself (coach voice, Q3): after a question asked by voice
 * unless changed. The speaker button on every answer reads it whatever this says.
 */
export const coachReadAloudAtom = documentPreferences.atomWithStorage<CoachReadAloud>(
    "coach-read-aloud",
    "voice",
    createZodStorage(coachReadAloudSchema, localStorage),
);

/** Who reads aloud in a language with several voices; a language not named here has its default. */
export const coachVoicesAtom = documentPreferences.atomWithStorage<Record<string, string>>(
    "coach-voices",
    {},
    createZodStorage(coachVoicesSchema, localStorage),
);

/**
 * The Coach voice's speed in percent (Q6): its own setting, apart from the training voice's speed,
 * which belongs to the ChessRiddle account.
 */
export const coachVoiceSpeedAtom = documentPreferences.atomWithStorage<number>(
    "coach-voice-speed",
    COACH_VOICE_SPEED.default,
    createZodStorage(coachVoiceSpeedSchema, localStorage),
);

export const pieceSetAtom = atomWithStorage<PieceSet>(
    "piece-set",
    DEFAULT_PIECE_SET,
    createZodStorage(pieceSetSchema, localStorage),
);
export const boardImageAtom = atomWithStorage<BoardImage>(
    "board-image",
    DEFAULT_BOARD_IMAGE,
    createZodStorage(boardImageSchema, localStorage),
);
export const boardWoodTextureAtom = atomWithStorage<boolean>(
    "board-wood-texture",
    true,
    createPreferenceStorage(true),
);
// Read before first use, like the coordinates: the border takes room from the board, so a board
// painted on the default would change its size as soon as the stored choice arrives.
export const boardBorderAtom = documentPreferences.atomWithStorage<boolean>(
    "board-border",
    false,
    createPreferenceStorage(false),
);
export const boardBorderColorAtom = documentPreferences.atomWithStorage<string>(
    "board-border-color",
    BOARD_BORDER_COLOR_DEFAULT,
    createZodStorage(hexColorSchema, localStorage),
);
// Mount and remount synchronize with the document owner, never with an absent or stale key.
const sessionStateAtom = atom<SessionPersistenceSnapshot | null>(null);
sessionStateAtom.onMount = (setSnapshot) => {
    const synchronize = () => setSnapshot(getSessionPersistenceSnapshot());
    const unsubscribe = subscribeSessionPersistence(synchronize);
    synchronize();
    return unsubscribe;
};
export const sessionsAtom = atom(
    (get) => (get(sessionStateAtom) ?? getSessionPersistenceSnapshot()).sessions,
    (_get, set, update: SetStateAction<Session[]>) => {
        const current = getSessionPersistenceSnapshot().sessions;
        const snapshot = savePublicSessions(
            typeof update === "function" ? update(current) : update,
        );
        set(sessionStateAtom, snapshot);
    },
);
/** Whether the build's platform lets the player choose between the system's title bar and Studio's. */
export function offersTitleBarChoice(platform: string | undefined): boolean {
    return platform === "win32" || platform === "linux";
}
export const nativeBarAtom = atomWithStorage<boolean>(
    "native-bar",
    false,
    createPreferenceStorage(false),
);

export const restoreOpenTabsAtom = atomWithStorage<boolean>(
    RESTORE_OPEN_TABS_KEY,
    true,
    createPreferenceStorage(true),
);
