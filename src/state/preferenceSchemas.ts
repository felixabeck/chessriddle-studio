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
/** The Coach voice's speed in percent of the voice's own rate (the native side takes 0.5 to 2.0). */
export const COACH_VOICE_SPEED = { min: 50, max: 200, step: 10, default: 100 } as const;
export const coachVoiceSpeedSchema = z
    .number()
    .int()
    .min(COACH_VOICE_SPEED.min)
    .max(COACH_VOICE_SPEED.max);
export const openingBookMaxPlySchema = z.number().int().min(1).safe();
export const coverageMinGamesSchema = z.number().int().min(1).safe();

export const PUZZLE_RATING_MIN = 0;
// Native getPuzzle accepts ratings up to the u16 bound.
export const PUZZLE_RATING_MAX = 65_535;

const puzzleRatingSchema = z.number().int().min(PUZZLE_RATING_MIN).max(PUZZLE_RATING_MAX);
export const puzzleRatingRangeSchema = z
    .tuple([puzzleRatingSchema, puzzleRatingSchema])
    .refine(([min, max]) => min <= max);
