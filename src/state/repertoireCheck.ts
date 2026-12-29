import { z } from "zod";

export const REPERTOIRE_CHECK_STORAGE_KEY = "repertoire-check";
export const CHESSDB_NOTICE_STORAGE_KEY = "chessdb-check-notice-accepted";

/** Must match what `check_repertoire` takes (`MAX_CHECK_CHAPTERS` in `repertoire_check_tools.rs`). */
const MAX_CHECK_CHAPTERS = 200;
const MAX_CHECK_FILES = 64;
/** A path in the Library, folders included. */
const MAX_PATH_CHARS = 4096;

/** What part of the repertoire a check covers. */
export type RepertoireCheckScope = {
    /**
     * The files by their Library path (`IndexedRepertoireFile.path`), as stored links name them:
     * path capabilities do not outlive a restart for a file nothing else refers to. `null` for every
     * repertoire file.
     */
    files: string[] | null;
    /** Chapter numbers from 1, with one file only; `null` for all of them. */
    chapters: number[] | null;
    /** Only the chapters played with this colour. */
    color: "white" | "black" | null;
};

/**
 * The check the Coach started after the player accepted the notice. What is left to ask is not
 * stored: it follows from the repertoire and the answers kept natively, so a check goes on after a
 * restart and takes in an edited repertoire.
 */
export type RepertoireCheck = {
    version: 1;
    id: string;
    /** The Library folder it belongs to (`fileWorkspaceKey`). */
    workspace: string;
    scope: RepertoireCheckScope;
    startedAt: number;
    /** An answer ChessDB gave before this is asked again. */
    reuseSince: number;
    status: "running" | "paused" | "finished";
    /** Of a finished check: the positions ChessDB gave no usable answer for. */
    failed: number;
    /** Of a finished check: a part of the repertoire could not be read. */
    partial: boolean;
};

const scopeSchema: z.ZodType<RepertoireCheckScope> = z.object({
    files: z.array(z.string().min(1).max(MAX_PATH_CHARS)).min(1).max(MAX_CHECK_FILES).nullable(),
    chapters: z.array(z.number().int().positive()).min(1).max(MAX_CHECK_CHAPTERS).nullable(),
    color: z.enum(["white", "black"]).nullable(),
});

const checkSchema: z.ZodType<RepertoireCheck> = z.object({
    version: z.literal(1),
    id: z.string().min(1).max(64),
    workspace: z.string().min(1),
    scope: scopeSchema,
    startedAt: z.number().finite(),
    reuseSince: z.number().finite(),
    status: z.enum(["running", "paused", "finished"]),
    failed: z.number().int().nonnegative(),
    partial: z.boolean(),
});

/** Anything but a valid check reads as none: nothing is asked for a check that cannot be told. */
export const repertoireCheckSchema: z.ZodType<RepertoireCheck | null, z.ZodTypeDef, unknown> = z
    .unknown()
    .transform((raw) => {
        const parsed = checkSchema.safeParse(raw);
        return parsed.success ? parsed.data : null;
    });

/** Why a running check does not ask at the moment. The first three go on by themselves. */
export type RepertoireCheckPhase =
    | "asking"
    /** ChessDB said that this address asks too often. */
    | "limited"
    | "offline"
    | "serverError"
    /** Stopped until Resume. */
    | "unreadableAnswers"
    | "storeFailed"
    | "repertoireUnavailable"
    | "startFailed"
    /** The store of answers is closed until Studio starts again. */
    | "storeClosed";

/** What a running check does now; memory only. */
export type RepertoireCheckProgress = {
    /** The check it belongs to. */
    id: string;
    phase: RepertoireCheckPhase;
    /** Positions with an answer or given up, of `total`; `null` before the repertoire was read. */
    done: number | null;
    total: number | null;
};

const STOPPED_PHASES: ReadonlySet<RepertoireCheckPhase> = new Set([
    "unreadableAnswers",
    "storeFailed",
    "repertoireUnavailable",
    "startFailed",
    "storeClosed",
]);

/** Whether the check waits for the player's Resume. */
export function isStoppedPhase(phase: RepertoireCheckPhase): boolean {
    return STOPPED_PHASES.has(phase);
}

/** Whether two checks cover the same part of the same Library. */
export function sameCheckScope(
    a: Pick<RepertoireCheck, "workspace" | "scope">,
    b: Pick<RepertoireCheck, "workspace" | "scope">,
): boolean {
    const text = ({ workspace, scope }: typeof a) =>
        JSON.stringify([
            workspace,
            scope.files && [...scope.files].sort(),
            scope.chapters && [...scope.chapters].sort((x, y) => x - y),
            scope.color,
        ]);
    return text(a) === text(b);
}
