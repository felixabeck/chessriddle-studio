import type { WritableAtom } from "jotai";
import type { StudioSettingKey } from "@/bindings";
import {
    BOARD_ANIMATION_SPEEDS,
    DEFAULT_PANEL_TABS,
    ENGINE_START_MODES,
    MATERIAL_DISPLAY_MODES,
    MOVE_METHODS,
    PRACTICE_GRADINGS,
    PRACTICE_NEW_PER_SESSION,
    PRACTICE_TRAIN_MINUTES,
    PRESET_MIN_GAMES,
    THEME_VARIANTS,
    askPuzzleNoteAtom,
    autoPromoteAtom,
    coachReadAloudAtom,
    coachVoiceSpeedAtom,
    autoSaveAtom,
    backgroundReviewStrengthAtom,
    boardAnimationSpeedAtom,
    boardBorderAtom,
    boardImageAtom,
    boardWoodTextureAtom,
    chooseVariationAtom,
    coverageMinGamesAtom,
    defaultPanelTabAtom,
    enableBoardScrollAtom,
    engineStartModeAtom,
    eraseDrawablesOnClickAtom,
    flipBoardAfterMoveAtom,
    fontSizeAtom,
    hidePreviewMovesAtom,
    hidePuzzleRatingAtom,
    jumpToNextPuzzleAtom,
    materialDisplayAtom,
    moveHighlightAtom,
    moveInputAtom,
    moveMethodAtom,
    moveNotationTypeAtom,
    pieceSetAtom,
    pieceSizeAtom,
    practiceGradingAtom,
    practiceNewPerSessionAtom,
    practiceTrainMinutesAtom,
    previewBoardOnHoverAtom,
    progressivePuzzlesAtom,
    reportLinesAtom,
    showArrowsAtom,
    showConsecutiveArrowsAtom,
    showCoordinatesAtom,
    showDestsAtom,
    showVariationArrowsAtom,
    snapArrowsAtom,
    soundCollectionAtom,
    soundVolumeAtom,
    themeVariantAtom,
    trackPuzzleTimeAtom,
} from "@/state/atoms";
import { BOARD_IMAGES, PIECE_SET_VALUES } from "@/state/artworkCatalog";
import { BACKGROUND_REVIEW_STRENGTHS } from "@/state/backgroundReviewSettings";
import { COORDINATE_MODES } from "@/state/boardSurround";
import { FONT_SCALE_MAX, FONT_SCALE_MIN, FONT_SCALE_STEP } from "@/state/fontScale";
import { PIECE_SCALE_MAX, PIECE_SCALE_MIN, PIECE_SCALE_STEP } from "@/state/pieceScale";
import { COACH_READ_ALOUD, COACH_VOICE_SPEED, SOUND_COLLECTIONS } from "@/state/preferenceSchemas";
import { MOVE_NOTATION_TYPES } from "@/utils/moveNotation";

/** A stored setting's atom, as the store sets it. */
type Settable<T> = WritableAtom<T, [T], unknown>;

/** One setting the Coach may read and change: its atom, its allowed values in words, and how a
 * value given as text becomes one of them (`undefined` when it is not allowed). */
export type StudioSetting = {
    atom: Settable<unknown>;
    allowed: string;
    parse: (text: string) => unknown;
};

function entry<T>(atom: Settable<T>, allowed: string, parse: (text: string) => T | undefined) {
    // A writable atom's value type is invariant, so settings of different types share one list
    // only with their type erased here; `parse` gives each atom a value of its own type.
    return { atom, allowed, parse } as unknown as StudioSetting;
}

function choice<T extends string | number>(atom: Settable<T>, values: readonly T[]) {
    return entry(atom, `one of ${values.join(", ")}`, (text) =>
        values.find((value) => String(value) === text),
    );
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

/**
 * The settings the Coach reads and changes (d-20261220-20), the same closed list as native code's
 * `StudioSettingKey`. Not among them: connections, keys, the Coach's own switches (whether practice
 * sends its feedback to the Coach by itself included), folders, accounts, engines, telemetry, and
 * the puzzle theme (it depends on the database).
 */
export const STUDIO_SETTINGS: Record<StudioSettingKey, StudioSetting> = {
    fontSize: whole(fontSizeAtom, FONT_SCALE_MIN, FONT_SCALE_MAX, FONT_SCALE_STEP),
    pieceSize: whole(pieceSizeAtom, PIECE_SCALE_MIN, PIECE_SCALE_MAX, PIECE_SCALE_STEP),
    pieceSet: choice(pieceSetAtom, PIECE_SET_VALUES),
    boardImage: choice(boardImageAtom, BOARD_IMAGES),
    boardWoodTexture: flag(boardWoodTextureAtom),
    boardBorder: flag(boardBorderAtom),
    showCoordinates: choice(showCoordinatesAtom, COORDINATE_MODES),
    boardAnimationSpeed: choice(boardAnimationSpeedAtom, BOARD_ANIMATION_SPEEDS),
    themeVariant: choice(themeVariantAtom, THEME_VARIANTS),
    moveMethod: choice(moveMethodAtom, MOVE_METHODS),
    moveInput: flag(moveInputAtom),
    autoPromote: flag(autoPromoteAtom),
    flipBoardAfterMove: flag(flipBoardAfterMoveAtom),
    showDests: flag(showDestsAtom),
    moveHighlight: flag(moveHighlightAtom),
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
    practiceTrainMinutes: choice(practiceTrainMinutesAtom, PRACTICE_TRAIN_MINUTES),
    // The stored schema bounds it below only; a safe integer is its own upper bound.
    // The fewest games a move needs to count: fewer means a deeper repertoire.
    repertoireDepth: {
        ...whole(coverageMinGamesAtom, 1, Number.MAX_SAFE_INTEGER),
        allowed: `the fewest games a move needs to count, a whole number from 1; fewer is deeper (Essential ${PRESET_MIN_GAMES.essential}, Standard ${PRESET_MIN_GAMES.standard}, Deep ${PRESET_MIN_GAMES.deep})`,
    },
    hidePuzzleRating: flag(hidePuzzleRatingAtom),
    progressivePuzzles: flag(progressivePuzzlesAtom),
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
    automaticReviewStrength: choice(backgroundReviewStrengthAtom, BACKGROUND_REVIEW_STRENGTHS),
    betterLines: flag(reportLinesAtom),
};
