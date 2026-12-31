import type { WritableAtom } from "jotai";
import type { StudioSettingKey } from "@/bindings";
import { changeLocale, currentLocale, storedLocale, supportedLocales } from "@/i18n";
import { normalizeError, warnSafely } from "@/platform/errors";
import type { Atoms } from "@/state/aiTurnController";
import {
    BOARD_ANIMATION_SPEEDS,
    DEFAULT_PANEL_TABS,
    DEFAULT_REPERTOIRE_PANEL_TABS,
    ENGINE_START_MODES,
    MATERIAL_DISPLAY_MODES,
    MOVE_METHODS,
    PRACTICE_GRADINGS,
    PRACTICE_NEW_PER_SESSION,
    PRACTICE_TRAIN_MINUTES,
    PRESET_MIN_GAMES,
    askPuzzleNoteAtom,
    autoPromoteAtom,
    coachReadAloudAtom,
    coachVoiceSpeedAtom,
    autoSaveAtom,
    backgroundReviewEnabledAtom,
    backgroundReviewIncludeOlderAtom,
    backgroundReviewStrengthAtom,
    boardAnimationSpeedAtom,
    boardBorderAtom,
    boardBorderColorAtom,
    boardImageAtom,
    boardWoodTextureAtom,
    chooseVariationAtom,
    coverageMinGamesAtom,
    defaultPanelTabAtom,
    defaultRepertoirePanelTabAtom,
    enableBoardScrollAtom,
    engineStartModeAtom,
    eraseDrawablesOnClickAtom,
    flipBoardAfterMoveAtom,
    fontSizeAtom,
    hidePreviewMovesAtom,
    hidePuzzleRatingAtom,
    jumpToNextPuzzleAtom,
    lastMoveHighlightColorAtom,
    lastMoveHighlightOpacityAtom,
    materialDisplayAtom,
    moveHighlightAtom,
    moveInputAtom,
    moveMethodAtom,
    moveNotationTypeAtom,
    nativeBarAtom,
    offersTitleBarChoice,
    pieceSetAtom,
    pieceSizeAtom,
    practiceCoachFeedbackAlwaysAtom,
    practiceGradingAtom,
    practiceNewPerSessionAtom,
    practiceTrainMinutesAtom,
    previewBoardOnHoverAtom,
    progressivePuzzlesAtom,
    puzzleRatingRangeAtom,
    reportLinesAtom,
    reportMarksAtom,
    restoreOpenTabsAtom,
    showArrowsAtom,
    showConsecutiveArrowsAtom,
    showCoordinatesAtom,
    showDestsAtom,
    showVariationArrowsAtom,
    snapArrowsAtom,
    soundCollectionAtom,
    soundVolumeAtom,
    spellCheckAtom,
    themeVariantAtom,
    trackPuzzleTimeAtom,
} from "@/state/atoms";
import { BOARD_IMAGES, PIECE_SET_VALUES } from "@/state/artworkCatalog";
import { applySpellCheck } from "@/utils/spellCheck";
import { BACKGROUND_REVIEW_STRENGTHS } from "@/state/backgroundReviewSettings";
import { COORDINATE_MODES } from "@/state/boardSurround";
import { coachColorSchemeAtom } from "@/state/coachToolHost";
import { FONT_SCALE_MAX, FONT_SCALE_MIN, FONT_SCALE_STEP } from "@/state/fontScale";
import { parseHexColor } from "@/state/hexColor";
import {
    LAST_MOVE_HIGHLIGHT_OPACITY_MAX,
    LAST_MOVE_HIGHLIGHT_OPACITY_MIN,
    LAST_MOVE_HIGHLIGHT_OPACITY_STEP,
} from "@/state/lastMoveHighlight";
import { PIECE_SCALE_MAX, PIECE_SCALE_MIN, PIECE_SCALE_STEP } from "@/state/pieceScale";
import {
    COACH_READ_ALOUD,
    COACH_VOICE_SPEED,
    PUZZLE_RATING_CHOICE,
    SOUND_COLLECTIONS,
} from "@/state/preferenceSchemas";
import { REPLY_PACES, replyPaceAtom } from "@/state/replyPace";
import { REPORT_MARKS_MODES } from "@/state/reportSettings";
import { THEME_CHOICES, themeChoiceOf, themeChoiceParts } from "@/state/themeChoice";
import { readStored, storePreference, type StoredChange } from "@/utils/coach/storedPreference";
import { MOVE_NOTATION_TYPES } from "@/utils/moveNotation";

/** A stored setting's atom, as the store sets it. */
type Settable<T> = WritableAtom<T, [T], unknown>;

/** One setting the Coach may read and change. */
export type StudioSetting<T = unknown> = {
    /** Its allowed values in words. */
    allowed: string;
    /** A value given as text, or `undefined` when it is not allowed. */
    parse: (text: string) => T | undefined;
    /** Its stored value. */
    read: (atoms: Atoms) => T;
    /** Stores a parsed value; `null` when it was not stored and the setting is as it was. */
    store: (
        atoms: Atoms,
        value: T,
        signal: AbortSignal,
    ) => StoredChange<T> | null | Promise<StoredChange<T> | null>;
    /** The value in words, where its stored form is not what `parse` takes. */
    show?: (value: T) => string;
    /** Whether this window offers the setting; absent means always. */
    available?: (atoms: Atoms) => boolean;
    /**
     * Applies the value just stored to the window where storing alone does not show whether it
     * works; says what the player must know about it, or `null`.
     */
    applyStored?: (value: T) => Promise<string | null>;
};

function setting<T>(typed: StudioSetting<T>) {
    // Settings of different types share one list only with their type erased here; `parse` gives
    // each `store` a value of its own type.
    return typed as unknown as StudioSetting;
}

function entry<T>(
    atom: Settable<T>,
    allowed: string,
    parse: (text: string) => T | undefined,
    more: Pick<StudioSetting<T>, "show"> = {},
) {
    return setting<T>({
        allowed,
        parse,
        read: (atoms) => readStored(atoms, atom),
        store: (atoms, value) => storePreference(atoms, atom, value),
        ...more,
    });
}

function oneOf<T extends string | number>(values: readonly T[]) {
    return {
        allowed: `one of ${values.join(", ")}`,
        parse: (text: string) => values.find((value) => String(value) === text),
    };
}

function choice<T extends string | number>(atom: Settable<T>, values: readonly T[]) {
    const { allowed, parse } = oneOf(values);
    return entry(atom, allowed, parse);
}

function flag(atom: Settable<boolean>) {
    return entry(atom, "true or false", (text) =>
        text === "true" ? true : text === "false" ? false : undefined,
    );
}

function whole(atom: Settable<number>, min: number, max: number, step = 1) {
    const steps = step === 1 ? "" : ` in steps of ${step}`;
    return entry(atom, `a whole number from ${min} to ${max}${steps}`, (text) => {
        if (!/^-?\d+$/.test(text)) return undefined;
        const value = Number(text);
        return value >= min && value <= max && (value - min) % step === 0 ? value : undefined;
    });
}

function fraction(atom: Settable<number>, min: number, max: number) {
    return entry(atom, `a number from ${min} to ${max}`, (text) => {
        if (!/^\d+(\.\d+)?$/.test(text)) return undefined;
        const value = Number(text);
        return value >= min && value <= max ? value : undefined;
    });
}

function hexColor(atom: Settable<string>) {
    return entry(atom, "a colour as #rrggbb", (text) => parseHexColor(text) ?? undefined);
}

/** The offline puzzles' lowest and highest rating, written `1000-1500`. */
function ratingRange(atom: Settable<[number, number]>) {
    const { min, max } = PUZZLE_RATING_CHOICE;
    return entry<[number, number]>(
        atom,
        `lowest-highest, from ${min}-${max}; not used while progressivePuzzles is true`,
        (text) => {
            const parts = /^(\d+)\s*-\s*(\d+)$/.exec(text);
            if (!parts) return undefined;
            const [low, high] = [Number(parts[1]), Number(parts[2])];
            return low >= min && low <= high && high <= max ? [low, high] : undefined;
        },
        { show: ([low, high]) => `${low}-${high}` },
    );
}

function schemeControl(atoms: Atoms) {
    const control = atoms.get(coachColorSchemeAtom);
    if (!control) throw new Error("The window's colour scheme is not available.");
    return control;
}

/**
 * The one theme choice of Settings: Mantine's colour scheme and the Dim variant together. Mantine
 * keeps a failed write of the scheme to itself, so the stored scheme is read back.
 */
const theme = setting({
    ...oneOf(THEME_CHOICES),
    available: (atoms) => atoms.get(coachColorSchemeAtom) !== null,
    read: (atoms) =>
        themeChoiceOf(schemeControl(atoms).stored(), readStored(atoms, themeVariantAtom)),
    store: (atoms, value) => {
        const control = schemeControl(atoms);
        const schemeBefore = control.stored();
        const variantBefore = readStored(atoms, themeVariantAtom);
        const { scheme, variant } = themeChoiceParts(value);
        if (variant && !storePreference(atoms, themeVariantAtom, variant)) return null;
        control.set(scheme);
        if (control.stored() !== scheme) {
            control.set(schemeBefore);
            if (variant) atoms.set(themeVariantAtom, variantBefore);
            return null;
        }
        return {
            before: themeChoiceOf(schemeBefore, variantBefore),
            after: themeChoiceOf(scheme, readStored(atoms, themeVariantAtom)),
        };
    },
});

/** Linux underlines nothing without a dictionary, so the Coach must not call that done. */
const spellCheck: StudioSetting = {
    ...flag(spellCheckAtom),
    applyStored: async (enabled) => {
        if (enabled !== true) return null;
        try {
            if ((await applySpellCheck(true)) === "applied") return null;
            return "this system has no dictionary for the player's languages, so nothing is underlined until one is installed and Studio is restarted";
        } catch (cause) {
            warnSafely(
                `personal Coach: spell checking was not applied: ${normalizeError(cause).message}`,
            );
            return "stored, but spell checking could not be switched on in this window";
        }
    },
};

/** The app's language, kept by i18next and no atom. */
const language = setting({
    ...oneOf(supportedLocales),
    read: () => currentLocale(),
    store: async (_atoms, value, signal) => {
        const before = currentLocale();
        try {
            await changeLocale(value, signal);
            if (storedLocale() === value) return { before, after: currentLocale() };
        } catch (cause) {
            // Stopped before the change: nothing to take back.
            if (signal.aborted) throw cause;
            warnSafely(
                `personal Coach: the language was not changed to ${value}: ${normalizeError(cause).message}`,
            );
        }
        try {
            await changeLocale(before);
        } catch (cause) {
            warnSafely(
                `personal Coach: the language was not set back to ${before}: ${normalizeError(cause).message}`,
            );
        }
        return null;
    },
});

/**
 * The settings the Coach reads and changes (d-20261220-20), the same closed list as native code's
 * `StudioSettingKey`. Every other setting has its line in docs/coach.md, "What the Coach cannot do
 * yet", or is on the closed list there.
 */
export const STUDIO_SETTINGS: Record<StudioSettingKey, StudioSetting> = {
    fontSize: whole(fontSizeAtom, FONT_SCALE_MIN, FONT_SCALE_MAX, FONT_SCALE_STEP),
    pieceSize: whole(pieceSizeAtom, PIECE_SCALE_MIN, PIECE_SCALE_MAX, PIECE_SCALE_STEP),
    pieceSet: choice(pieceSetAtom, PIECE_SET_VALUES),
    boardImage: choice(boardImageAtom, BOARD_IMAGES),
    boardWoodTexture: flag(boardWoodTextureAtom),
    boardBorder: flag(boardBorderAtom),
    boardBorderColor: hexColor(boardBorderColorAtom),
    showCoordinates: choice(showCoordinatesAtom, COORDINATE_MODES),
    boardAnimationSpeed: choice(boardAnimationSpeedAtom, BOARD_ANIMATION_SPEEDS),
    theme,
    language,
    // The system's own title bar instead of Studio's.
    nativeTitleBar: {
        ...flag(nativeBarAtom),
        available: () => offersTitleBarChoice(import.meta.env.VITE_PLATFORM),
    },
    restoreOpenTabs: flag(restoreOpenTabsAtom),
    spellCheck,
    moveMethod: choice(moveMethodAtom, MOVE_METHODS),
    moveInput: flag(moveInputAtom),
    autoPromote: flag(autoPromoteAtom),
    flipBoardAfterMove: flag(flipBoardAfterMoveAtom),
    showDests: flag(showDestsAtom),
    moveHighlight: flag(moveHighlightAtom),
    lastMoveHighlightColor: hexColor(lastMoveHighlightColorAtom),
    // In percent.
    lastMoveHighlightOpacity: whole(
        lastMoveHighlightOpacityAtom,
        LAST_MOVE_HIGHLIGHT_OPACITY_MIN,
        LAST_MOVE_HIGHLIGHT_OPACITY_MAX,
        LAST_MOVE_HIGHLIGHT_OPACITY_STEP,
    ),
    showArrows: flag(showArrowsAtom),
    showVariationArrows: flag(showVariationArrowsAtom),
    snapArrows: flag(snapArrowsAtom),
    showConsecutiveArrows: flag(showConsecutiveArrowsAtom),
    eraseDrawablesOnClick: flag(eraseDrawablesOnClickAtom),
    enableBoardScroll: flag(enableBoardScrollAtom),
    chooseVariation: flag(chooseVariationAtom),
    previewBoardOnHover: flag(previewBoardOnHoverAtom),
    hidePreviewMoves: flag(hidePreviewMovesAtom),
    autoSave: flag(autoSaveAtom),
    materialDisplay: choice(materialDisplayAtom, MATERIAL_DISPLAY_MODES),
    defaultPanelTab: choice(defaultPanelTabAtom, DEFAULT_PANEL_TABS),
    // Which side panel a repertoire's board opens on; other boards follow defaultPanelTab.
    defaultRepertoirePanelTab: choice(defaultRepertoirePanelTabAtom, DEFAULT_REPERTOIRE_PANEL_TABS),
    // Which engines a board starts by itself the first time it is shown.
    engineStart: choice(engineStartModeAtom, ENGINE_START_MODES),
    soundVolume: fraction(soundVolumeAtom, 0, 1),
    soundCollection: choice(soundCollectionAtom, SOUND_COLLECTIONS),
    moveNotation: choice(moveNotationTypeAtom, MOVE_NOTATION_TYPES),
    practiceGrading: choice(practiceGradingAtom, PRACTICE_GRADINGS),
    practiceNewPerSession: whole(
        practiceNewPerSessionAtom,
        PRACTICE_NEW_PER_SESSION.min,
        PRACTICE_NEW_PER_SESSION.max,
    ),
    practiceCoachFeedback: flag(practiceCoachFeedbackAlwaysAtom),
    practiceTrainMinutes: choice(practiceTrainMinutesAtom, PRACTICE_TRAIN_MINUTES),
    // The stored schema bounds it below only; a safe integer is its own upper bound.
    // The fewest games a move needs to count: fewer means a deeper repertoire.
    repertoireDepth: {
        ...whole(coverageMinGamesAtom, 1, Number.MAX_SAFE_INTEGER),
        allowed: `the fewest games a move needs to count, a whole number from 1; fewer is deeper (Essential ${PRESET_MIN_GAMES.essential}, Standard ${PRESET_MIN_GAMES.standard}, Deep ${PRESET_MIN_GAMES.deep})`,
    },
    hidePuzzleRating: flag(hidePuzzleRatingAtom),
    progressivePuzzles: flag(progressivePuzzlesAtom),
    puzzleRatingRange: ratingRange(puzzleRatingRangeAtom),
    // The pause before the opponent's reply in the offline puzzles and the endgames.
    replyPace: choice(replyPaceAtom, REPLY_PACES),
    jumpToNextPuzzle: flag(jumpToNextPuzzleAtom),
    trackPuzzleTime: flag(trackPuzzleTimeAtom),
    // Whether Next opens the note after a wrong ChessRiddle puzzle that has none.
    askPuzzleNote: flag(askPuzzleNoteAtom),
    // When the Coach reads its answers aloud by itself: never, after a question asked by voice, always.
    coachReadAloud: choice(coachReadAloudAtom, COACH_READ_ALOUD),
    // The Coach voice's speed in percent of the voice's own rate.
    coachVoiceSpeed: whole(
        coachVoiceSpeedAtom,
        COACH_VOICE_SPEED.min,
        COACH_VOICE_SPEED.max,
        COACH_VOICE_SPEED.step,
    ),
    automaticReview: flag(backgroundReviewEnabledAtom),
    // Whether automatic review also takes games older than 12 months.
    automaticReviewOlderGames: flag(backgroundReviewIncludeOlderAtom),
    automaticReviewStrength: choice(backgroundReviewStrengthAtom, BACKGROUND_REVIEW_STRENGTHS),
    betterLines: flag(reportLinesAtom),
    // Which moves a report marks.
    reportMarks: choice(reportMarksAtom, REPORT_MARKS_MODES),
};
