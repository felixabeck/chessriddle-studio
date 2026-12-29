import { z } from "zod";

export const SOUND_COLLECTIONS = [
    "futuristic",
    "lisp",
    "nes",
    "piano",
    "robot",
    "sfx",
    "standard",
    "woodland",
] as const;

export const soundCollectionSchema = z.enum(SOUND_COLLECTIONS);
export const soundVolumeSchema = z.number().min(0).max(1);
/** When the Coach reads its answers aloud by itself: never, after a question asked by voice, always. */
export const COACH_READ_ALOUD = ["never", "voice", "always"] as const;
export type CoachReadAloud = (typeof COACH_READ_ALOUD)[number];
export const coachReadAloudSchema = z.enum(COACH_READ_ALOUD);
/** The Coach voice's speed in percent of the voice's own rate (the native side takes 0.5 to 3.0). */
export const COACH_VOICE_SPEED = {
    min: 50,
    max: 300,
    step: 5,
    default: 100,
    /** What the bar shown while the Coach reads offers. */
    offered: [50, 75, 100, 125, 150, 175, 200, 250, 300],
} as const;
export const coachVoiceSpeedSchema = z
    .number()
    .int()
    .min(COACH_VOICE_SPEED.min)
    .max(COACH_VOICE_SPEED.max);
/** The voice the player chose per language (ISO 639-1), by its catalog id. */
export const coachVoicesSchema = z.record(z.string().max(8), z.string().max(64));
export const openingBookMaxPlySchema = z.number().int().min(1).safe();
export const coverageMinGamesSchema = z.number().int().min(1).safe();

export const PUZZLE_RATING_MIN = 0;
// Native getPuzzle accepts ratings up to the u16 bound.
export const PUZZLE_RATING_MAX = 65_535;

/** The ratings the offline puzzles' range is chosen from; an older stored range may go beyond. */
export const PUZZLE_RATING_CHOICE = { min: 600, max: 2800 } as const;

const puzzleRatingSchema = z.number().int().min(PUZZLE_RATING_MIN).max(PUZZLE_RATING_MAX);
export const puzzleRatingRangeSchema = z
    .tuple([puzzleRatingSchema, puzzleRatingSchema])
    .refine(([min, max]) => min <= max);
