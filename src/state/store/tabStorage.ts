import type { Score } from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { ANNOTATION_INFO, BASIC_ANNOTATIONS, MAX_NAG } from "@/utils/annotation";
import { MAX_CLOCK_SECONDS } from "@/utils/clock";
import { reportPersistError } from "@/state/persistError";
import { puzzleSessionSchema } from "@/state/puzzleSession";
import {
    extractDiagramMarker,
    isValidCoachComment,
    isValidPositionName,
    isValidFolderMark,
    isValidPositionOrder,
    splitPgnComment,
} from "@/utils/pgnComment";
import { extractPgnDrawings, toDrawShape, type PgnDrawing } from "@/utils/drawings";
import type { DrawShape } from "@lichess-org/chessground/draw";
import {
    getResolvedPathLength,
    MAX_GAME_END_TERMINATION_LENGTH,
    normalizeFen,
    type ReportSummary,
    type ScoresheetReview,
    type TreeState,
} from "@/utils/treeReducer";
import { boundedGoModeSchema } from "@/utils/engines";
import { boundEngineScores, engineScoreKey, type EngineScores } from "@/utils/engineScores";
import {
    MAX_GENERATED_ANALYSIS_VARIATION_PLIES,
    MAX_REVIEW_FACT_SAN_LENGTH,
    MAX_REVIEW_FACTS,
    MISTAKE_KINDS,
} from "@/utils/gameReview";
import { i18nKey } from "@/utils/i18nKey";
import { translateOrEnglish } from "@/utils/translateOrEnglish";
import { currentLocale } from "@/i18n";
import { z } from "zod";
import { linkedGameLocatorSchema } from "@/utils/pathCapabilities";
import {
    formatScoresheetPhotosTag,
    MAX_SCORESHEET_LAYOUT_BLOCK_ROWS,
    MAX_SCORESHEET_LAYOUT_BLOCKS,
    MAX_SCORESHEET_MOVE_NUMBER,
    MAX_SCORESHEET_PHOTOS,
    SCORESHEET_LAYOUT_SCALE,
} from "@/utils/scoresheet";
import type { PersistStorage, StorageValue } from "zustand/middleware";
import {
    compressStorageJson,
    decodeCompressedOrJson,
    serializeStorageValue,
    storageJson,
} from "./debouncedStorage";
import {
    isStorageFullError,
    persistStorageWriteError,
    persistTreeSaveError,
} from "../storageWriteError";
import { storageCompressor } from "./storageCompressor";

export const TREE_STORAGE_VERSION = 1;
const DEBOUNCE_MS = 300;
/**
 * How long an edit may wait for storage while further changes keep restarting the debounce, and
 * how long a live engine score waits when nothing else is to be stored (f-20270102-04).
 */
export const MAX_FLUSH_WAIT_MS = 2_000;
const FAILED_ADMISSION_PREFIX = "chessfable:failed-tab-admission:";
const FAILED_ADMISSION_VALUE = "1";
// Legacy tabs could use arbitrary IDs, including keys now owned by other stores.
const NON_TREE_SESSION_KEYS = new Set([
    "workspace",
    "tabs",
    "activeTab",
    "database-view",
    "expanded-directories",
    "expanded-database-folders",
    "workspace-session-unavailable",
]);
export const MAX_TREE_NODES = 100_000;
// Plies from the root. 2,048 = 1,024 moves, about four times the longest tournament game
// (538 plies). The ceiling is the recursive PGN writer and native JSON serialization
// (measured: Chromium getPGN overflows between 4,096 and 5,000 plies), not this file,
// whose walks are iterative.
export const MAX_TREE_DEPTH = 2_048;
const MAX_TREE_MOVES = MAX_TREE_DEPTH / 2;
const MAX_NODE_NAGS = 1_024;
const MAX_SHAPE_BRUSH_LENGTH = 64;
const MAX_NODE_SHAPES = 10_000;
export const MAX_STORE_ATTEMPTS = 100;
const MAX_STORE_DESTINATION_LENGTH = 256;
// Tree text comes out of a lexed PGN, which the backend caps at 10 MiB (`validate_pgn_len`), and
// no parsed string — a header, a comment, its commands — is longer than its source. So any parsed
// tree rehydrates; a lower bound once made a tab with one long comment unreadable.
export const PGN_TEXT_MAX = 10 * 1024 * 1024;
/** A game stamp is the lowercase hex SHA-256 of the game's exact bytes (`read_game`). */
const STAMP_PATTERN = /^[a-f0-9]{64}$/;

export type TreeStorageLimit = "depth" | "nodes";

export class TreeStorageLimitError extends Error {
    readonly limit: TreeStorageLimit;

    constructor(limit: TreeStorageLimit, message: string) {
        super(message);
        this.name = "TreeStorageLimitError";
        this.limit = limit;
    }
}

function formatTreeLimitCount(value: number): string {
    return new Intl.NumberFormat(currentLocale()).format(value);
}

function depthLimitValues(): Record<string, string> {
    return {
        moves: formatTreeLimitCount(MAX_TREE_MOVES),
        halfMoves: formatTreeLimitCount(MAX_TREE_DEPTH),
    };
}

function nodeLimitValues(): Record<string, string> {
    return { positions: formatTreeLimitCount(MAX_TREE_NODES) };
}

function treeLimitAdmissionMessage(limit: TreeStorageLimit): string {
    return limit === "depth"
        ? translateOrEnglish(i18nKey("Tab.Storage.OpenTooLong"), depthLimitValues())
        : translateOrEnglish(i18nKey("Tab.Storage.OpenTooLarge"), nodeLimitValues());
}

function treeLimitFlushMessage(limit: TreeStorageLimit): string {
    return limit === "depth"
        ? translateOrEnglish(i18nKey("Tab.Storage.SaveTooLong"), depthLimitValues())
        : translateOrEnglish(i18nKey("Tab.Storage.SaveTooLarge"), nodeLimitValues());
}

export function createTabIdSchema() {
    return z.string().uuid();
}

function createLegacyAnnotationsSchema() {
    return z
        .array(
            z.enum([
                "",
                "!",
                "!!",
                "?",
                "??",
                "!?",
                "?!",
                "+-",
                "±",
                "⩲",
                "=",
                "∞",
                "⩱",
                "∓",
                "-+",
                "N",
                "↑↑",
                "↑",
                "→",
                "⇆",
                "=∞",
                "⊕",
                "∆",
                "□",
                "⨀",
                "⊗",
            ]),
        )
        .max(MAX_NODE_NAGS);
}

export const MAX_SCORESHEET_TOKENS = 600;
export const MAX_SCORESHEET_TOKEN_LENGTH = 12;

const scoresheetStopClocksSchema = z
    .array(z.union([z.number().int().min(0).max(MAX_CLOCK_SECONDS), z.null()]))
    .max(MAX_SCORESHEET_TOKENS);

const scoresheetLayoutCornerSchema = z.tuple([
    z.number().int().min(0).max(SCORESHEET_LAYOUT_SCALE),
    z.number().int().min(0).max(SCORESHEET_LAYOUT_SCALE),
]);

const scoresheetLayoutBlockSchema = z
    .object({
        page: z.number().int().min(0),
        firstMove: z.number().int().min(1).max(MAX_SCORESHEET_MOVE_NUMBER),
        rows: z.number().int().min(1).max(MAX_SCORESHEET_LAYOUT_BLOCK_ROWS),
        topLeft: scoresheetLayoutCornerSchema,
        topRight: scoresheetLayoutCornerSchema,
        bottomLeft: scoresheetLayoutCornerSchema,
        bottomRight: scoresheetLayoutCornerSchema,
    })
    .refine((block) => block.firstMove + block.rows - 1 <= MAX_SCORESHEET_MOVE_NUMBER);

/**
 * The native reading checked the block shapes and their disjoint move ranges when the layout was
 * read; a stored layout is re-checked for its bounds and for pages within its own photos.
 */
const scoresheetLayoutSchema = z
    .object({
        photoIds: z
            .array(z.string())
            .refine((ids) => formatScoresheetPhotosTag(ids) !== null)
            .nullable(),
        blocks: z.array(scoresheetLayoutBlockSchema).min(1).max(MAX_SCORESHEET_LAYOUT_BLOCKS),
    })
    .refine(({ photoIds, blocks }) =>
        blocks.every((block) => block.page < (photoIds?.length ?? MAX_SCORESHEET_PHOTOS)),
    );

const scoresheetReviewSchema = z
    .object({
        layout: scoresheetLayoutSchema.optional().catch(undefined),
        copyBlankTimes: z.literal(true).optional().catch(undefined),
        stopped: z
            .object({
                ply: z.number().int().nonnegative(),
                tokens: z
                    .array(z.string().min(1).max(MAX_SCORESHEET_TOKEN_LENGTH))
                    .max(MAX_SCORESHEET_TOKENS),
                clocks: scoresheetStopClocksSchema.optional().catch(undefined),
            })
            .transform(({ clocks, ...stopped }) =>
                clocks !== undefined && clocks.length <= stopped.tokens.length
                    ? { ...stopped, clocks }
                    : stopped,
            )
            .optional(),
    })
    // A malformed layout or switch is dropped on its own, leaving no key behind.
    .transform(({ layout, copyBlankTimes, ...review }) => ({
        ...review,
        ...(layout === undefined ? {} : { layout }),
        ...(copyBlankTimes === undefined ? {} : { copyBlankTimes }),
    }));

/**
 * A stored scoresheet review as it is read back. Anything that does not match the schema is
 * dropped rather than refused: a malformed review field must never make its tab's game unreadable.
 */
export function readStoredScoresheetReview(value: unknown): ScoresheetReview | undefined {
    const parsed = scoresheetReviewSchema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
}

export const reviewFactSchema = z.object({
    mainlineIndex: z.number().int().min(1).max(MAX_TREE_DEPTH),
    kind: z.enum(MISTAKE_KINDS).nullable(),
    betterLine: z
        .array(z.string().min(1).max(MAX_REVIEW_FACT_SAN_LENGTH))
        .max(MAX_GENERATED_ANALYSIS_VARIATION_PLIES),
});

const cpScoreValueSchema = z.object({ type: z.literal("cp"), value: z.number().finite() });
const mateScoreValueSchema = z.object({ type: z.literal("mate"), value: z.number().int() });
const wdlSchema = z
    .tuple([z.number().finite(), z.number().finite(), z.number().finite()])
    .nullable();

/** A score that belongs to the game: what native analysis and PGN import can produce. */
export const scoreSchema = z.object({
    value: z.discriminatedUnion("type", [cpScoreValueSchema, mateScoreValueSchema]),
    wdl: wdlSchema,
});

/** A view-only live score: every renderer `ScoreValue`, with ChessDB's tablebase scores. */
const engineScoreSchema = z.object({
    value: z.discriminatedUnion("type", [
        cpScoreValueSchema,
        mateScoreValueSchema,
        z.object({ type: z.literal("dtz"), value: z.number().finite() }),
    ]),
    wdl: wdlSchema,
});

/** View-only: a malformed entry is dropped, never a reason to refuse the game. */
const engineScoresSchema = z
    .record(engineScoreSchema.optional().catch(undefined))
    // The record leaves out an entry that parsed to undefined.
    .transform((scores) => boundEngineScores(scores as EngineScores));

const reviewJudgementEntrySchema = z.object({
    mainlineIndex: z.number().int().min(1).max(MAX_TREE_DEPTH),
    mark: z.enum(BASIC_ANNOTATIONS),
});

const reviewJudgementSchema = z
    .array(reviewJudgementEntrySchema)
    .max(MAX_TREE_DEPTH)
    .refine((entries) => {
        for (let i = 1; i < entries.length; i++) {
            if (entries[i].mainlineIndex <= entries[i - 1].mainlineIndex) return false;
        }
        return true;
    });

const reportSummarySchema = z
    .object({
        engine: z.string().max(PGN_TEXT_MAX),
        goMode: boundedGoModeSchema,
        createdAt: z.number().finite(),
        missingEvaluations: z.number().int().nonnegative(),
        novelty: z.enum(["notRequested", "found", "notFound", "unavailable"]),
        fingerprint: z.string().max(PGN_TEXT_MAX),
        // A malformed facts list is dropped without losing the rest of the summary.
        facts: z.array(reviewFactSchema).max(MAX_REVIEW_FACTS).optional().catch(undefined),
        // A malformed judgement list is dropped without losing the rest of the summary; `[]` is kept.
        judgement: reviewJudgementSchema.optional().catch(undefined),
        shownOnly: z.literal(true).optional().catch(undefined),
        lines: z.boolean().optional().catch(undefined),
    })
    .transform((summary) => {
        const { facts, judgement, shownOnly, lines, ...rest } = summary;
        return {
            ...rest,
            ...(facts !== undefined ? { facts } : {}),
            ...(judgement !== undefined ? { judgement } : {}),
            ...(shownOnly ? { shownOnly } : {}),
            ...(lines !== undefined ? { lines } : {}),
        };
    });

function createPersistedTreeSchema() {
    const boundedText = z.string().max(PGN_TEXT_MAX);
    const pathSchema = z.array(z.number().int().nonnegative()).max(MAX_TREE_DEPTH);
    const roleSchema = z.enum(["pawn", "knight", "bishop", "rook", "queen", "king"]);
    const boardSquareSchema = z
        .number()
        .int()
        .refine((square) => square >= 0 && square <= 63);
    const moveSchema = z.union([
        z.object({
            from: boardSquareSchema,
            to: boardSquareSchema,
            promotion: roleSchema.optional(),
        }),
        z.object({ role: roleSchema, to: boardSquareSchema }),
    ]);
    const shapeSchema = z.object({
        orig: z.string().regex(/^[a-h][1-8]$/),
        dest: z
            .string()
            .regex(/^[a-h][1-8]$/)
            .optional(),
        brush: z.string().max(MAX_SHAPE_BRUSH_LENGTH),
        modifiers: z
            .object({
                lineWidth: z.number().finite().optional(),
                opacity: z.number().finite().optional(),
            })
            .optional(),
    });
    const headersSchema = z.object({
        id: z.number().int(),
        fen: boundedText,
        event: boundedText,
        site: boundedText,
        date: boundedText.nullable().optional(),
        time: boundedText.nullable().optional(),
        round: boundedText.nullable().optional(),
        white: boundedText,
        white_elo: z.number().int().nullable().optional(),
        black: boundedText,
        black_elo: z.number().int().nullable().optional(),
        result: z.enum(["1-0", "0-1", "1/2-1/2", "*"]),
        time_control: boundedText.nullable().optional(),
        white_time_control: boundedText.nullable().optional(),
        black_time_control: boundedText.nullable().optional(),
        eco: boundedText.nullable().optional(),
        variant: boundedText.nullable().optional(),
        other: z.record(boundedText).optional(),
        fide_names: z
            .object({ white: boundedText.optional(), black: boundedText.optional() })
            .optional(),
        start: pathSchema.optional(),
        orientation: z
            .string()
            .refine((orientation) => orientation === "white" || orientation === "black")
            .optional(),
    });

    const treeNodeObjectSchema = z.object({
        fen: boundedText,
        move: moveSchema.nullable(),
        san: boundedText.nullable(),
        children: z.array(z.unknown()).max(MAX_TREE_NODES),
        score: scoreSchema.nullable(),
        depth: z.number().int().nonnegative().nullable(),
        // Where tabs stored before 2026-12-24 keep the live score; `validatePersistedTree` moves it
        // to `engineScores`. A malformed one is dropped, never a reason to refuse the game.
        engineScore: engineScoreSchema.optional().catch(undefined),
        halfMoves: z.number().int().nonnegative(),
        shapes: z.array(shapeSchema).max(MAX_NODE_SHAPES),
        nags: z.array(z.number().int().min(0).max(MAX_NAG)).max(MAX_NODE_NAGS),
        comment: boundedText,
        commands: boundedText.optional(),
        startingComment: boundedText.optional(),
        clock: z.number().finite().optional(),
        gameEnd: z
            .object({ termination: z.string().max(MAX_GAME_END_TERMINATION_LENGTH).optional() })
            .optional(),
        diagram: z.literal(true).optional(),
        // A wrong-typed marker is dropped, never a reason to refuse the node or the tree.
        reportLine: z.literal(true).optional().catch(undefined),
        shownLine: z.literal(true).optional().catch(undefined),
        reportMark: z.number().int().min(0).max(MAX_NAG).optional().catch(undefined),
        // Absent in tabs stored before 2026-11-29: no override, as before.
        reportMarkOverridden: z.literal(true).optional().catch(undefined),
        // Absent in tabs stored before 2026-12-21: every mark of unknown origin, as before.
        playerSetMark: z.number().int().min(0).max(MAX_NAG).optional().catch(undefined),
        shownReview: z
            .object({
                score: scoreSchema.nullable(),
                depth: z.number().int().nonnegative().nullable(),
                mark: z.literal(true).optional(),
            })
            .optional()
            .catch(undefined),
        unsure: z.literal(true).optional().catch(undefined),
        clockCopied: z.literal(true).optional().catch(undefined),
        // A missing, malformed or over-long name reads as absent; on the root it is dropped in
        // `validatePersistedTree`. The retired `reviewMark` and `keepBoth` fields of earlier
        // builds are not in the schema, so a stored one is stripped on read.
        positionName: z.string().refine(isValidPositionName).optional().catch(undefined),
        // Likewise an invalid rank reads as absent.
        positionOrder: z.number().refine(isValidPositionOrder).optional().catch(undefined),
        // A folder mark is a folder name or the Main mark ""; "Main" in any case reads as absent.
        folder: z.string().refine(isValidFolderMark).optional().catch(undefined),
        // Like the name, an invalid Coach comment or line mark reads as absent; root and first
        // children drop them in `validatePersistedTree`.
        coachComment: z.string().refine(isValidCoachComment).optional().catch(undefined),
        coachLine: z.literal(true).optional().catch(undefined),
        trainingPaused: z.literal(true).optional().catch(undefined),
    });

    return {
        treeNodeObjectSchema,
        stateSchema: z.object({
            root: z.unknown(),
            headers: headersSchema,
            position: pathSchema,
            dirty: z.boolean(),
            sourceStamp: z.string().regex(STAMP_PATTERN).nullable(),
            linkedSource: linkedGameLocatorSchema.nullable().optional(),
            appendAttempted: z.boolean(),
            storeAttempts: z
                .array(z.string().min(1).max(MAX_STORE_DESTINATION_LENGTH))
                .max(MAX_STORE_ATTEMPTS)
                .optional(),
            report: z.object({
                inProgress: z.boolean(),
                operationId: z.string().nullable().optional(),
                summary: reportSummarySchema.nullable().optional(),
            }),
            practicePath: pathSchema.nullable().optional(),
            puzzleSession: puzzleSessionSchema.optional(),
            scoresheetReview: scoresheetReviewSchema.optional(),
            engineScores: engineScoresSchema.optional().catch(undefined),
        }),
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

type TreeBoundInspection = "ok" | TreeStorageLimit | "invalid";

function inspectTreeBounds(value: unknown): TreeBoundInspection {
    if (!isRecord(value)) return "invalid";
    let nodes = 0;
    const stack: Array<{ node: unknown; depth: number }> = [{ node: value.root, depth: 0 }];
    while (stack.length > 0) {
        const { node, depth } = stack.pop()!;
        if (!isRecord(node)) return "invalid";
        if (depth > MAX_TREE_DEPTH) return "depth";
        if (++nodes > MAX_TREE_NODES) return "nodes";
        // Zod owns structural validation. This preflight only bounds walk work.
        if (Array.isArray(node.children)) {
            for (let index = node.children.length - 1; index >= 0; index--) {
                stack.push({ node: node.children[index], depth: depth + 1 });
            }
        }
    }
    return "ok";
}

/** Fast preflight for untrusted storage before the iterative Zod node parse. */
export function isBoundedTreeForStorage(value: unknown): boolean {
    return inspectTreeBounds(value) === "ok";
}

function migrateReport(report: unknown): {
    inProgress: boolean;
    operationId: string | null;
    summary?: ReportSummary;
} {
    if (!isRecord(report)) {
        return { inProgress: false, operationId: null };
    }
    const migrated = {
        inProgress: typeof report.inProgress === "boolean" ? report.inProgress : false,
        // Coerce a wrong-typed id to null: Zod would otherwise reject the whole tree.
        operationId: typeof report.operationId === "string" ? report.operationId : null,
    };
    // A malformed or absent summary is "no summary", never a reason to refuse the tree.
    const summary = reportSummarySchema.safeParse(report.summary);
    return summary.success ? { ...migrated, summary: summary.data } : migrated;
}

/**
 * Migrates legacy node fields in one bounded walk. Before commands were split out of comments
 * (c449fbb2), trees carried `[%…]` commands inside `comment` and no `commands` field.
 * Split those once. Current prose stays untouched, while opaque drawing commands can acquire
 * newly supported shapes. Consumed entries leave commands, making repeated reads idempotent.
 * The walk stops at MAX_TREE_DEPTH and returns deeper nodes unchanged; the bound
 * preflight then refuses the tree, so migration never does unbounded work.
 * Legacy glyph arrays become canonical NAG codes, preserving their order and multiplicity.
 * The empty glyph has lost its code already; invalid legacy glyphs remain unreadable.
 */
function migrateLegacyNode(
    root: unknown,
    legacyAnnotationsSchema: ReturnType<typeof createLegacyAnnotationsSchema>,
): unknown {
    if (!isRecord(root)) return root;

    type Frame = {
        node: Record<string, unknown>;
        migrated: Record<string, unknown>;
        depth: number;
        childInputs: unknown[] | null;
        childOutputs: unknown[] | null;
        nextChild: number;
        /** The node's index among its parent's children (0 for the root). */
        index: number;
    };

    const beginNode = (node: Record<string, unknown>): Record<string, unknown> => {
        const migrated: Record<string, unknown> = { ...node };
        if (
            !Object.prototype.hasOwnProperty.call(node, "nags") &&
            Array.isArray(node.annotations)
        ) {
            const legacy = legacyAnnotationsSchema.safeParse(node.annotations);
            if (legacy.success) {
                migrated.nags = legacy.data
                    .filter((glyph) => glyph !== "")
                    .map((glyph) => ANNOTATION_INFO[glyph].nag);
                delete migrated.annotations;
            }
        }
        return migrated;
    };

    // Node marks are modeled on moves only; a node that holds a valid name, rank, folder or Coach
    // comment keeps it, and any further `crname` or `crcoach` stays in its commands (a further rank
    // or readable folder is dropped). A line mark is lifted only
    // on a variation's first move.
    const nodeMarkOptions = (
        migrated: Record<string, unknown>,
        isRoot: boolean,
        variationStart: boolean,
    ) => ({
        modelNodeMarks: !isRoot,
        named: isValidPositionName(migrated.positionName),
        ordered: isValidPositionOrder(migrated.positionOrder),
        foldered: isValidFolderMark(migrated.folder),
        coached: isValidCoachComment(migrated.coachComment),
        variationStart,
    });
    // Coach marks and the training pause lifted out of a comment or of stored commands.
    const liftCoachMarksAndPause = (
        migrated: Record<string, unknown>,
        split: { coachComment?: string; coachLine?: true; trainingPaused?: true },
    ) => {
        if (split.coachComment !== undefined) migrated.coachComment = split.coachComment;
        if (split.coachLine) migrated.coachLine = true;
        if (split.trainingPaused) migrated.trainingPaused = true;
    };

    const finishNode = (
        node: Record<string, unknown>,
        migrated: Record<string, unknown>,
        isRoot: boolean,
        variationStart: boolean,
    ) => {
        // A rank stands only beside a name: an orphan one never decides what the split lifts, and
        // never reaches the validated tree (every read migrates first, with the schema's own test).
        if (!isValidPositionName(migrated.positionName)) delete migrated.positionOrder;
        if (
            !Object.prototype.hasOwnProperty.call(node, "commands") &&
            typeof node.comment === "string"
        ) {
            const split = splitPgnComment(
                node.comment,
                nodeMarkOptions(migrated, isRoot, variationStart),
            );
            const { text, commands, shapes, diagram, positionName, positionOrder, folder } = split;
            migrated.comment = text;
            if (positionName !== undefined) migrated.positionName = positionName;
            if (positionOrder !== undefined) migrated.positionOrder = positionOrder;
            if (folder !== undefined) migrated.folder = folder;
            liftCoachMarksAndPause(migrated, split);
            if (commands.length > 0) migrated.commands = commands;
            if (diagram) migrated.diagram = true;
            retainHydratedDrawings(migrated, shapes);
        } else if (typeof node.commands === "string") {
            const { text, shapes } = extractPgnDrawings(node.commands);
            let nextCommands = node.commands;
            if (shapes.length > 0) {
                nextCommands = text.trim();
                migrated.commands = nextCommands;
                retainHydratedDrawings(migrated, shapes);
            }
            const split = splitPgnComment(
                nextCommands,
                nodeMarkOptions(migrated, isRoot, variationStart),
            );
            // A retired or redundant mark is dropped from the stored commands, a name, rank,
            // folder, Coach mark or training pause lifted out.
            if (
                split.droppedMarks ||
                split.positionName !== undefined ||
                split.positionOrder !== undefined ||
                split.folder !== undefined ||
                split.coachComment !== undefined ||
                split.coachLine ||
                split.trainingPaused
            ) {
                if (split.positionName !== undefined) migrated.positionName = split.positionName;
                if (split.positionOrder !== undefined) migrated.positionOrder = split.positionOrder;
                if (split.folder !== undefined) migrated.folder = split.folder;
                liftCoachMarksAndPause(migrated, split);
                migrated.commands = split.commands;
            }
        }
        // Before the tree modeled diagrams, ChessBase's marker stayed in the comment text. A node
        // with the flag keeps its prose untouched, which makes repeated reads idempotent.
        if (migrated.diagram !== true && typeof migrated.comment === "string") {
            const { text, diagram } = extractDiagramMarker(migrated.comment);
            if (diagram) {
                migrated.comment = text;
                migrated.diagram = true;
            }
        }
    };

    const rootMigrated = beginNode(root);
    const rootChildren = Array.isArray(root.children) ? root.children : null;
    const stack: Frame[] = [
        {
            node: root,
            migrated: rootMigrated,
            depth: 0,
            childInputs: rootChildren,
            childOutputs: rootChildren ? [] : null,
            nextChild: 0,
            index: 0,
        },
    ];

    while (stack.length > 0) {
        const frame = stack[stack.length - 1];
        if (frame.childInputs && frame.nextChild < frame.childInputs.length) {
            const child = frame.childInputs[frame.nextChild];
            const childDepth = frame.depth + 1;
            frame.nextChild += 1;
            if (!isRecord(child) || childDepth > MAX_TREE_DEPTH) {
                frame.childOutputs!.push(child);
                continue;
            }
            const childMigrated = beginNode(child);
            const grandchildren = Array.isArray(child.children) ? child.children : null;
            frame.childOutputs!.push(childMigrated);
            stack.push({
                node: child,
                migrated: childMigrated,
                depth: childDepth,
                childInputs: grandchildren,
                childOutputs: grandchildren ? [] : null,
                nextChild: 0,
                index: frame.nextChild - 1,
            });
            continue;
        }
        if (frame.childOutputs) frame.migrated.children = frame.childOutputs;
        finishNode(frame.node, frame.migrated, frame.depth === 0, frame.index > 0);
        stack.pop();
    }

    return rootMigrated;
}

/** Consume existing matches as a multiset, preserving deliberate duplicates in either source. */
function retainHydratedDrawings(node: Record<string, unknown>, drawings: PgnDrawing[]): void {
    // Never repair an invalid shapes field. The storage schema must still refuse it.
    if (!Array.isArray(node.shapes)) return;
    const identity = (shape: DrawShape) =>
        `${shape.orig}:${shape.dest ?? shape.orig}:${shape.brush}`;
    const counts = new Map<string, number>();
    for (const shape of node.shapes) {
        if (!isRecord(shape)) continue;
        const key = identity(shape as unknown as DrawShape);
        counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const added: DrawShape[] = [];
    for (const drawing of drawings) {
        const shape = toDrawShape(drawing);
        const key = identity(shape);
        const remaining = counts.get(key) ?? 0;
        if (remaining > 0) counts.set(key, remaining - 1);
        else added.push(shape);
    }
    node.shapes = [...node.shapes, ...added];
}

/** Adds fields that were absent before TreeState persistence was versioned. */
export function migrateTreeForStorage(value: unknown): unknown {
    if (!isRecord(value)) return value;
    const legacyAnnotationsSchema = createLegacyAnnotationsSchema();
    const hasAppendAttempted = Object.prototype.hasOwnProperty.call(value, "appendAttempted");
    return {
        ...value,
        // An absent source remains a valid pre-collection tree. Present locators are validated
        // with the current schema before the tree is admitted.
        root: migrateLegacyNode(value.root, legacyAnnotationsSchema),
        position: Array.isArray(value.position) ? value.position : [],
        dirty: typeof value.dirty === "boolean" ? value.dirty : false,
        sourceStamp:
            typeof value.sourceStamp === "string" && STAMP_PATTERN.test(value.sourceStamp)
                ? value.sourceStamp
                : null,
        appendAttempted:
            typeof value.appendAttempted === "boolean" ? value.appendAttempted : hasAppendAttempted,
        report: migrateReport(value.report),
        scoresheetReview: readStoredScoresheetReview(value.scoresheetReview),
    };
}

type StoredTree = StorageValue<unknown>;
type PersistedTreeSchemas = ReturnType<typeof createPersistedTreeSchema>;
type ParsedTreeNode = z.infer<PersistedTreeSchemas["treeNodeObjectSchema"]>;
type PersistedTreeNode = Omit<ParsedTreeNode, "children" | "engineScore"> & {
    children: PersistedTreeNode[];
};
type PersistedTreeState = Omit<z.infer<PersistedTreeSchemas["stateSchema"]>, "root"> & {
    root: PersistedTreeNode;
};
type ValidatedStoredTree = StorageValue<PersistedTreeState>;

type ParseTreeResult = { value: ValidatedStoredTree } | { limit: TreeStorageLimit } | null;

function validatePersistedTree(
    root: unknown,
    treeNodeObjectSchema: PersistedTreeSchemas["treeNodeObjectSchema"],
    stripReviewMarks: boolean,
): { root: PersistedTreeNode; nodeScores: Record<string, Score> } | null {
    type Parent = { node: PersistedTreeNode; parent: Parent | null };
    type Frame = {
        input: unknown;
        parent: Parent | null;
    };
    let validatedRoot: PersistedTreeNode | null = null;
    const nodeScores: Record<string, Score> = {};
    const stack: Frame[] = [{ input: root, parent: null }];
    while (stack.length > 0) {
        const frame = stack.pop()!;
        const parsed = treeNodeObjectSchema.safeParse(frame.input);
        if (!parsed.success) return null;
        const { engineScore, ...fields } = parsed.data;
        const node: PersistedTreeNode = {
            ...fields,
            children: [],
        };
        const own: Parent = { node, parent: frame.parent };
        if (engineScore) {
            const line: PersistedTreeNode[] = [];
            for (let at: Parent | null = own; at; at = at.parent) line.unshift(at.node);
            // Loading the tab installs the root under its normalized FEN (`onRehydrateStorage`).
            const start = { ...line[0], fen: normalizeFen(line[0].fen) };
            nodeScores[engineScoreKey([start, ...line.slice(1)])] = engineScore;
        }
        if (stripReviewMarks || node.unsure !== true) delete node.unsure;
        if (stripReviewMarks || node.clockCopied !== true || node.clock === undefined) {
            delete node.clockCopied;
        }
        if (frame.parent) {
            // Only a variation's first move carries a Coach line mark.
            if (frame.parent.node.children.length === 0) delete node.coachLine;
            frame.parent.node.children.push(node);
        } else {
            // Node marks never belong to the root: a stored one reads as absent.
            delete node.positionName;
            delete node.positionOrder;
            delete node.folder;
            delete node.coachComment;
            delete node.coachLine;
            delete node.trainingPaused;
            validatedRoot = node;
        }
        for (let index = parsed.data.children.length - 1; index >= 0; index--) {
            stack.push({ input: parsed.data.children[index], parent: own });
        }
    }
    return validatedRoot && { root: validatedRoot, nodeScores };
}

export type TabTreeStorageStatus =
    | { kind: "not-read" }
    | { kind: "absent" }
    | { kind: "available" }
    | { kind: "unreadable"; rawValue: string }
    | { kind: "unavailable"; error: unknown };

export type TabTreeReadResult =
    | { kind: "absent" }
    | { kind: "available"; value: StoredTree }
    | { kind: "unreadable"; rawValue: string }
    | { kind: "unavailable"; error: unknown };

export type TabTreeCloneResult =
    | { kind: "copied" }
    | Exclude<TabTreeReadResult, { kind: "available" }>
    | { kind: "copy-failed"; error: unknown };

const NOT_READ_STATUS: TabTreeStorageStatus = { kind: "not-read" };

function parseTreeResult(value: unknown): ParseTreeResult {
    const candidate = migrateTreeForStorage(value);
    const bounds = inspectTreeBounds(candidate);
    if (bounds !== "ok") return bounds === "invalid" ? null : { limit: bounds };
    const { stateSchema, treeNodeObjectSchema } = createPersistedTreeSchema();
    const parsed = stateSchema.safeParse(candidate);
    if (!parsed.success) return null;
    // Marks exist only inside an active review; strip them on every direct write/read without one.
    const validated = validatePersistedTree(
        parsed.data.root,
        treeNodeObjectSchema,
        parsed.data.scoresheetReview === undefined,
    );
    if (!validated) return null;
    const { root, nodeScores } = validated;

    // A stored path is repaired against the tree it was stored with: the cursor and the drill path
    // clamp to their longest resolving prefix, and an unresolvable repertoire start is dropped.
    const state: PersistedTreeState = { ...parsed.data, root };
    if (Object.keys(nodeScores).length > 0) {
        state.engineScores = boundEngineScores({ ...nodeScores, ...state.engineScores });
    }
    state.position = state.position.slice(0, getResolvedPathLength(state.root, state.position));
    const { start } = state.headers;
    if (start !== undefined && getResolvedPathLength(state.root, start) !== start.length) {
        delete state.headers.start;
    }
    const { practicePath } = state;
    if (practicePath !== undefined && practicePath !== null) {
        state.practicePath = practicePath.slice(0, getResolvedPathLength(state.root, practicePath));
    }

    return { value: { version: TREE_STORAGE_VERSION, state } };
}

function parseTree(value: unknown): ValidatedStoredTree | null {
    const result = parseTreeResult(value);
    if (result === null || "limit" in result) return null;
    return result.value;
}

function refuseAdmission(limit: TreeStorageLimit | null): never {
    if (limit !== null) {
        throw new TreeStorageLimitError(limit, treeLimitAdmissionMessage(limit));
    }
    throw new Error("Cannot persist an invalid game tree.");
}

function refuseFlush(limit: TreeStorageLimit | null): never {
    if (limit !== null) {
        throw new TreeStorageLimitError(limit, treeLimitFlushMessage(limit));
    }
    throw new Error(translateOrEnglish(i18nKey("Tab.Storage.Unfit")));
}

/** The read gate as a predicate: whether this tree state would rehydrate if it were stored. */
export function canRehydrate(state: unknown): boolean {
    return parseTree(state) !== null;
}

/** Admission installs the same canonical paths and fields that a fresh reader will restore. */
export function prepareTreeForStorage(state: unknown): TreeState {
    const result = parseTreeResult(state);
    if (result === null) refuseAdmission(null);
    if ("limit" in result) refuseAdmission(result.limit);
    return result.value.state as TreeState;
}

function decodeLegacyOrCompressedResult(value: string): ParseTreeResult {
    const decoded = decodeCompressedOrJson(value);
    const envelope = z
        .object({ version: z.number().int().nonnegative(), state: z.unknown() })
        .safeParse(decoded);
    if (envelope.success) return parseTreeResult(envelope.data.state);

    // The earliest sessions stored TreeState itself as plain JSON, without the
    // zustand envelope or compression. Keep that recovery path deliberately
    // narrow so corrupt blobs are retained for explicit recovery rather than trusted.
    return parseTreeResult(decoded);
}

export function decodeLegacyOrCompressed(value: string): ValidatedStoredTree | null {
    const result = decodeLegacyOrCompressedResult(value);
    if (result === null || "limit" in result) return null;
    return result.value;
}

/**
 * Classifies a raw persisted tree string for startup restore filtering when "Restore open tabs at
 * start" is off: dirty, append-outstanding, clean, or undecodable.
 */
export function inspectRawTreeForRestore(
    raw: string,
): "dirty" | "append-outstanding" | "clean" | "undecodable" {
    const decoded = decodeLegacyOrCompressed(raw);
    if (decoded === null) return "undecodable";
    if (decoded.state.dirty === true) return "dirty";
    if (decoded.state.appendAttempted === true) return "append-outstanding";
    return "clean";
}

/** What a write changed since the tab's previous one; decides how soon it is stored. */
type TreeChange = "scores" | "position" | "edit";

/**
 * Compares two partialized store states by field identity. A live score or a step replaces only
 * its own field. Without a previous state, or when any other field differs, it is an edit.
 */
function treeChange(previous: unknown, next: unknown): TreeChange {
    if (!isRecord(previous) || !isRecord(next)) return "edit";
    let change: TreeChange = "scores";
    for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
        const before = previous[key] ?? null;
        const after = next[key] ?? null;
        // A state read back from storage has no store actions, and those are never stored.
        if (before === after || typeof after === "function") continue;
        if (key === "engineScores") continue;
        if (key !== "position") return "edit";
        // Stryker disable next-line StringLiteral: a step is every change that is neither "scores" nor "edit", so its name is never compared
        change = "position";
    }
    return change;
}

/** Tells two storage failures of a tab apart, so each is reported once. */
function failureKind(error: unknown): string {
    return String((error as { name?: unknown }).name);
}

/** A compression in flight for one tab. */
type Compression = {
    readonly value: StoredTree;
    /** The key was removed, replaced or flushed meanwhile: the result must not be written. */
    cancelled: boolean;
    /** A flush came due for a newer tree of the tab: it starts when this compression settles. */
    overdue: boolean;
};

/**
 * The sole owner of tab-tree storage. In particular, callers never read
 * sessionStorage directly: a clone or close observes not-yet-flushed edits.
 */
export class TabStorageRepository {
    private readonly pending = new Map<string, StoredTree>();
    /** The state of each tab's last write or hydration, to tell a step or a score from an edit. */
    private readonly lastStates = new Map<string, unknown>();
    private readonly failedWrites = new Map<string, unknown>();
    private readonly readStatuses = new Map<string, TabTreeStorageStatus>();
    private readonly statusListeners = new Map<string, Set<() => void>>();
    private readonly writeListeners = new Set<(tabId: string) => void>();
    /** The kind of failure last reported for a tab, until a write of that tab succeeds. */
    private readonly notifiedFailures = new Map<string, string>();
    /** Background compressions in flight, one per tab. */
    private readonly compressing = new Map<string, Compression>();
    /**
     * Roots that passed the flush validation. The store replaces `root` on every edit and never
     * changes one in place, so a step or a score needs no second walk over the nodes.
     */
    private readonly validatedRoots = new WeakSet<object>();
    private flushTimeout: ReturnType<typeof setTimeout> | null = null;
    /** The time no restart of the debounce may pass, set by the first edit not yet stored. */
    private flushDeadline = Infinity;
    private handlersBound = false;

    storageFor<S>(requireExisting = false): PersistStorage<S> {
        return {
            getItem: (name) => {
                const value = this.read<S>(name, requireExisting);
                if (value) this.lastStates.set(name, value.state);
                return value;
            },
            setItem: (name, value) => {
                this.write(name, value);
            },
            removeItem: (name) => this.remove(name),
        };
    }

    read<S>(tabId: string, requireExisting = false): StorageValue<S> | null {
        const result = this.readTree(tabId, requireExisting);
        return result.kind === "available" ? (result.value as StorageValue<S>) : null;
    }

    /** Read the exact tab key while keeping unreadable and refused reads distinct from absence. */
    readTree(tabId: string, requireExisting = false): TabTreeReadResult {
        return this.readTreeValue(tabId, { requireExisting, recordStatus: true });
    }

    /**
     * Tree inspection that leaves getStatus unchanged: pending frame first, then storage.
     * Unreadable and unavailable stay distinct from absent; requireExisting treats a missing key
     * as unavailable.
     */
    inspectTree(tabId: string, requireExisting: boolean): TabTreeReadResult {
        return this.readTreeValue(tabId, { requireExisting, recordStatus: false });
    }

    private readTreeValue(
        tabId: string,
        { requireExisting, recordStatus }: { requireExisting: boolean; recordStatus: boolean },
    ): TabTreeReadResult {
        const finish = (result: TabTreeReadResult): TabTreeReadResult => {
            if (recordStatus) {
                this.setReadStatus(
                    tabId,
                    result.kind === "available" ? { kind: "available" } : result,
                );
            }
            return result;
        };

        const pending = this.pending.get(tabId);
        if (pending) {
            return finish({ kind: "available", value: pending });
        }
        if (NON_TREE_SESSION_KEYS.has(tabId)) {
            return finish({ kind: "absent" });
        }

        let raw: string | null;
        try {
            raw = sessionStorage.getItem(tabId);
        } catch (error) {
            return finish({ kind: "unavailable", error });
        }
        if (raw === null) {
            return finish(
                requireExisting
                    ? {
                          kind: "unavailable",
                          error: new Error("The referenced game tree is missing."),
                      }
                    : { kind: "absent" },
            );
        }

        const decoded = decodeLegacyOrCompressed(raw);
        if (!decoded) {
            return finish({ kind: "unreadable", rawValue: raw });
        }

        // Older forms are migrated by every read and stay as stored until the next write.
        return finish({ kind: "available", value: decoded });
    }

    getStatus(tabId: string): TabTreeStorageStatus {
        return this.readStatuses.get(tabId) ?? NOT_READ_STATUS;
    }

    subscribeStatus(tabId: string, listener: () => void): () => void {
        const listeners = this.statusListeners.get(tabId) ?? new Set<() => void>();
        this.statusListeners.set(tabId, listeners);
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
            if (listeners.size === 0 && this.statusListeners.get(tabId) === listeners) {
                this.statusListeners.delete(tabId);
            }
        };
    }

    /** Returns the exact undecodable bytes captured during hydration for explicit recovery. */
    readRawValueForRecovery(tabId: string): string {
        const status = this.getStatus(tabId);
        if (status.kind !== "unreadable") {
            throw new Error("This tab has no readable undecodable tree value to copy.");
        }
        return status.rawValue;
    }

    /** Removes only a known undecodable value, clearing its write gate after verified removal. */
    discardUnreadable(tabId: string): boolean {
        const status = this.getStatus(tabId);
        if (status.kind !== "unreadable") return false;
        try {
            sessionStorage.removeItem(tabId);
            if (sessionStorage.getItem(tabId) !== null) {
                throw new Error("Session storage retained the unreadable tree after removal.");
            }
        } catch (error) {
            const reported = persistStorageWriteError(error);
            reportPersistError(reported);
            throw reported;
        }
        this.forgetWrites(tabId);
        this.setReadStatus(tabId, { kind: "absent" });
        // An unreadable tree always held a value, so its removal freed space.
        this.retryWritesRefusedForSpace();
        return true;
    }

    write<S>(tabId: string, value: StorageValue<S>) {
        if (this.writeBlocker(tabId)) return;
        this.pending.set(tabId, { version: TREE_STORAGE_VERSION, state: value.state });
        this.setReadStatus(tabId, { kind: "available" });
        const change = treeChange(this.lastStates.get(tabId), value.state);
        this.lastStates.set(tabId, value.state);
        this.scheduleChange(change);
    }

    seed(tabId: string, state: unknown) {
        const parsed = parseTreeResult(state);
        if (parsed === null) refuseAdmission(null);
        if ("limit" in parsed) refuseAdmission(parsed.limit);
        const value = parsed.value;
        const blocker = this.writeBlocker(tabId);
        if (blocker) {
            throw new Error(
                "Cannot replace a tab tree while its storage is unreadable or unavailable.",
                { cause: blocker.kind === "unavailable" ? blocker.error : blocker },
            );
        }
        try {
            sessionStorage.setItem(tabId, serializeStorageValue(value));
            // This complete durable frame supersedes every older debounced frame for this key.
            this.forgetWrites(tabId);
            this.setReadStatus(tabId, { kind: "available" });
            this.notifyCommittedWrite(tabId);
        } catch (error) {
            throw persistStorageWriteError(error);
        }
    }

    clone(sourceTabId: string, targetTabId: string, requireExisting = false): TabTreeCloneResult {
        const source = this.readTree(sourceTabId, requireExisting);
        if (source.kind !== "available") return source;
        const copy = this.validatedClone(source.value);
        if (copy instanceof TreeStorageLimitError) {
            return { kind: "copy-failed", error: copy };
        }
        if (copy === null) {
            return {
                kind: "copy-failed",
                error: new Error("Could not validate the source tree."),
            };
        }
        const blocker = this.writeBlocker(targetTabId);
        if (blocker) {
            return {
                kind: "copy-failed",
                error:
                    blocker.kind === "unavailable"
                        ? blocker.error
                        : new Error("The destination tree key cannot be replaced."),
            };
        }
        this.forgetWrites(targetTabId);
        this.pending.set(targetTabId, copy);
        this.setReadStatus(targetTabId, { kind: "available" });
        this.scheduleChange("edit");
        return { kind: "copied" };
    }

    /** Copies exact unreadable bytes to a fresh migration ID and verifies the durable target. */
    copyUnreadableForWorkspaceRepair(targetTabId: string, rawValue: string): void {
        if (NON_TREE_SESSION_KEYS.has(targetTabId)) {
            throw new Error("The destination key belongs to another session store.");
        }
        const target = this.readTree(targetTabId);
        if (target.kind !== "absent") {
            throw target.kind === "unavailable"
                ? target.error
                : new Error("The destination tree key is already in use.");
        }

        try {
            sessionStorage.setItem(targetTabId, rawValue);
            if (sessionStorage.getItem(targetTabId) !== rawValue) {
                throw new Error("Could not verify the copied unreadable tree value.");
            }
            this.setReadStatus(targetTabId, { kind: "unreadable", rawValue });
            this.notifyCommittedWrite(targetTabId);
        } catch (error) {
            // The target was verified absent immediately before this write. Remove only bytes
            // produced by this copy; the original source remains the workspace's owner.
            let failure = error;
            try {
                if (sessionStorage.getItem(targetTabId) === rawValue) {
                    sessionStorage.removeItem(targetTabId);
                }
            } catch (cleanupError) {
                failure = cleanupError;
            }
            this.setReadStatus(targetTabId, { kind: "unavailable", error: failure });
            throw failure;
        }
    }

    /** Validated independent candidate without flushing or recovering the source. */
    readForClone(sourceTabId: string, requireExisting = false): TreeState | null {
        // A duplication read cannot recover the original cached store. Only explicit hydration
        // may release its existing gate, even when the underlying storage has become readable.
        const status = this.getStatus(sourceTabId);
        const source =
            status.kind === "unreadable" || status.kind === "unavailable"
                ? status
                : this.readTree(sourceTabId, requireExisting);
        if (source.kind === "absent") return null;
        if (source.kind === "unavailable") {
            throw new Error("Could not read the source tree for duplication.", {
                cause: source.error,
            });
        }
        if (source.kind === "unreadable") {
            throw new Error("Cannot duplicate a tab whose saved tree is unreadable.");
        }
        const copy = this.validatedClone(source.value);
        if (copy instanceof TreeStorageLimitError) throw copy;
        if (copy === null) throw new Error("Could not validate the source tree for duplication.");
        return copy.state as TreeState;
    }

    /** Creates an immediately durable clone without flushing any unrelated pending tree. */
    cloneDurable(sourceTabId: string, targetTabId: string, requireExisting = false) {
        const copy = this.readForClone(sourceTabId, requireExisting);
        if (copy) this.seed(targetTabId, copy);
    }

    remove(tabId: string) {
        this.forgetWrites(tabId);
        const freedSpace = this.removeStoredItem(tabId);
        this.setReadStatus(tabId, NOT_READ_STATUS);
        if (freedSpace) this.retryWritesRefusedForSpace();
    }

    /** Drops everything known about the tab's writes; a compression in flight is not written. */
    private forgetWrites(tabId: string) {
        this.pending.delete(tabId);
        this.lastStates.delete(tabId);
        this.failedWrites.delete(tabId);
        this.notifiedFailures.delete(tabId);
        this.cancelCompression(tabId);
    }

    private cancelCompression(tabId: string) {
        const compression = this.compressing.get(tabId);
        if (compression) compression.cancelled = true;
    }

    /** Removes the key and tells whether it held a value. */
    private removeStoredItem(tabId: string): boolean {
        const before = sessionStorage.length;
        sessionStorage.removeItem(tabId);
        return sessionStorage.length < before;
    }

    /**
     * Another tab's tree that did not fit may fit once a stored one is gone (f-20270102-05). Any
     * other failure, such as a tree over the size limit, is not repaired by freed space.
     */
    private retryWritesRefusedForSpace() {
        for (const error of this.failedWrites.values()) {
            if (!isStorageFullError(error)) continue;
            this.scheduleChange("edit");
            return;
        }
    }

    /** Removes a known tree without letting cleanup failures abort its owning operation. */
    removeTreeSafely(tabId: string) {
        return !this.removeKnownTreesSafely([tabId]).has(tabId);
    }

    /** A refused admission records the exact tree to retry when rollback removal failed. */
    recordFailedAdmission(tabId: string) {
        try {
            sessionStorage.setItem(`${FAILED_ADMISSION_PREFIX}${tabId}`, FAILED_ADMISSION_VALUE);
        } catch (error) {
            reportPersistError(persistStorageWriteError(error));
        }
    }

    /** Replay only explicit refused-admission markers, independent of ownership snapshots. */
    replayFailedAdmissions(retainedIds: ReadonlySet<string>) {
        const tabIdSchema = createTabIdSchema();
        const markedIds = new Set<string>();
        const failedIds = new Set<string>();
        try {
            const markers = Array.from({ length: sessionStorage.length }, (_, index) =>
                sessionStorage.key(index),
            ).filter((key): key is string => key?.startsWith(FAILED_ADMISSION_PREFIX) ?? false);
            const validMarkers: Array<{ key: string; tabId: string }> = [];
            const invalidMarkers: string[] = [];
            const removable = new Set<string>();
            let storageReadError: unknown;
            for (const marker of markers) {
                const tabId = marker.slice(FAILED_ADMISSION_PREFIX.length);
                if (!tabIdSchema.safeParse(tabId).success) {
                    invalidMarkers.push(marker);
                    continue;
                }
                let value: string | null;
                try {
                    value = sessionStorage.getItem(marker);
                } catch (error) {
                    // Keep an unread marker's tree out of the sweep until its intent is known.
                    markedIds.add(tabId);
                    failedIds.add(tabId);
                    storageReadError ??= error;
                    continue;
                }
                if (value !== FAILED_ADMISSION_VALUE) {
                    invalidMarkers.push(marker);
                    continue;
                }
                validMarkers.push({ key: marker, tabId });
                if (!retainedIds.has(tabId)) {
                    markedIds.add(tabId);
                    try {
                        if (this.isStoredTree(tabId)) removable.add(tabId);
                    } catch (error) {
                        failedIds.add(tabId);
                        storageReadError ??= error;
                    }
                }
            }
            if (storageReadError !== undefined)
                reportPersistError(persistStorageWriteError(storageReadError));
            const failed = this.removeKnownTreesSafely(removable);
            for (const id of failed) failedIds.add(id);
            let markerError: unknown;
            let markerRemovalFailed = false;
            const markersToClear = [
                ...invalidMarkers,
                ...validMarkers.filter(({ tabId }) => !failedIds.has(tabId)).map(({ key }) => key),
            ];
            for (const key of markersToClear) {
                try {
                    sessionStorage.removeItem(key);
                } catch (error) {
                    markerRemovalFailed = true;
                    markerError ??= error;
                }
            }
            if (markerRemovalFailed) reportPersistError(persistStorageWriteError(markerError));
        } catch (error) {
            reportPersistError(persistStorageWriteError(error));
        }
        return { markedIds, failedIds };
    }

    /** Remove a known set and report one failure while retaining every refused ID for retry. */
    removeKnownTreesSafely(tabIds: Iterable<string>): Set<string> {
        const failed = new Set<string>();
        let firstError: unknown;
        let hadError = false;
        try {
            for (const tabId of tabIds) {
                try {
                    this.remove(tabId);
                } catch (error) {
                    failed.add(tabId);
                    hadError = true;
                    firstError ??= error;
                }
            }
        } catch (error) {
            hadError = true;
            firstError ??= error;
        }
        if (hadError) reportPersistError(persistStorageWriteError(firstError));
        return failed;
    }

    /** Check whether a session key still contains a decodable tree. */
    isStoredTree(tabId: string) {
        const raw = sessionStorage.getItem(tabId);
        // A null value also decodes to null; this guard keeps it out of the string-only API.
        // Stryker disable next-line ConditionalExpression: both branches return false for null.
        return raw !== null && this.isDecodableTreeValue(raw);
    }

    /**
     * A decodable tree is a target under any id. An absent value ends the intent (d-20261008-09).
     * Present but undecodable bytes are a target only under a UUID id, because only the tree
     * repository writes under a workspace tab id and the id came from crypto.randomUUID().
     * A legacy non-UUID id may name another store's session key.
     */
    hasPendingRemovalTarget(tabId: string): boolean {
        const raw = sessionStorage.getItem(tabId);
        if (raw === null) return false;
        if (this.isDecodableTreeValue(raw)) return true;
        return createTabIdSchema().safeParse(tabId).success;
    }

    private isDecodableTreeValue(raw: string): boolean {
        return decodeLegacyOrCompressed(raw) !== null;
    }

    /** Reclaim durable trees absent from the retained workspace; other session values stay untouched. */
    removeOrphanedTrees(retainedIds: ReadonlySet<string>) {
        this.removeKnownTreesSafely(this.storedTreeKeys(retainedIds));
    }

    /** Snapshot valid stored tree keys through the same bounded validator used by orphan cleanup. */
    snapshotStoredTreeKeys(
        maxTreeKeys: number,
        maxKeyLength: number,
        excludedKeys?: ReadonlySet<string>,
    ): string[] | null {
        const keys: string[] = [];
        try {
            for (const key of this.storedTreeKeys(excludedKeys)) {
                if (key.length > maxKeyLength || keys.length === maxTreeKeys) return null;
                keys.push(key);
            }
        } catch (error) {
            reportPersistError(persistStorageWriteError(error));
            return null;
        }
        return keys;
    }

    private *storedTreeKeys(excludedKeys?: ReadonlySet<string>): Generator<string> {
        const keys = Array.from({ length: sessionStorage.length }, (_, index) =>
            sessionStorage.key(index),
        );
        for (const key of keys) {
            if (
                !key ||
                NON_TREE_SESSION_KEYS.has(key) ||
                key.startsWith(FAILED_ADMISSION_PREFIX) ||
                excludedKeys?.has(key)
            )
                continue;
            if (!this.isStoredTree(key)) continue;
            yield key;
        }
    }

    flush({ notify = false }: { notify?: boolean } = {}): string[] {
        if (this.flushTimeout) {
            clearTimeout(this.flushTimeout);
            this.flushTimeout = null;
        }
        this.flushDeadline = Infinity;
        const failedTabIds: string[] = [];
        let notifyError: unknown;
        // Pending entries passed the write blocker before admission and stay authoritative until
        // flushed, so checking the same gate again here cannot add protection.
        for (const [tabId, value] of this.pending) {
            this.cancelCompression(tabId);
            const error = this.commit(tabId, value, () => {
                this.validateForFlush(value);
                return serializeStorageValue(value);
            });
            if (error === null) continue;
            failedTabIds.push(tabId);
            if (notify && notifyError === undefined && this.claimNotification(tabId, error)) {
                notifyError = error;
            }
        }
        if (notify && notifyError !== undefined) {
            reportPersistError(persistTreeSaveError(notifyError));
        }
        return failedTabIds;
    }

    /**
     * Starts the background flush in a new task instead of after the debounce. Not in the
     * caller's task: the dirty transition of an edit calls it, and the validation and the
     * serialization must not delay that edit's first frame. No later write postpones it.
     */
    flushSoon() {
        this.flushDeadline = performance.now();
        this.scheduleFlush(0);
    }

    /**
     * The debounced flush: each pending tree is validated and serialized here and compressed in
     * the storage compressor's worker, so an edit of a large tree does not block the main thread
     * for the compression (f-20261201-06). One compression per tab is in flight. Its result is
     * written although a newer tree of the tab is pending, so changes arriving faster than one
     * compression are still stored; a seed, a synchronous flush or a removal in between cancels
     * it. The newer tree keeps its own timer, and one whose timer fired meanwhile starts when the
     * compression settles. Without the worker this is the synchronous flush.
     */
    private flushInBackground(onlyTabId?: string) {
        if (!storageCompressor.ensureStarted()) {
            this.flush({ notify: true });
            return;
        }
        let notifyError: unknown;
        for (const [tabId, value] of this.pending) {
            if (onlyTabId !== undefined && tabId !== onlyTabId) continue;
            const running = this.compressing.get(tabId);
            if (running) {
                // Cancelled, or for an older tree: this one still has to be stored.
                if (running.cancelled || running.value !== value) running.overdue = true;
                continue;
            }
            let json: string;
            try {
                this.validateForFlush(value);
                json = storageJson(value);
            } catch (error) {
                this.recordFailedWrite(tabId, error);
                if (notifyError === undefined && this.claimNotification(tabId, error)) {
                    notifyError = error;
                }
                continue;
            }
            const compressed = storageCompressor.compress(json);
            if (!compressed) {
                // The worker failed during this loop: report what this loop claimed, then finish
                // on the main thread.
                if (notifyError !== undefined) {
                    reportPersistError(persistTreeSaveError(notifyError));
                }
                // One notice per flush: the fallback notifies only when this loop has not.
                this.flush({ notify: notifyError === undefined });
                return;
            }
            const compression: Compression = { value, cancelled: false, overdue: false };
            this.compressing.set(tabId, compression);
            const settle = (serialized: () => string) => {
                this.compressing.delete(tabId);
                if (!compression.cancelled) {
                    const error = this.commit(tabId, value, serialized);
                    if (error !== null && this.claimNotification(tabId, error)) {
                        reportPersistError(persistTreeSaveError(error));
                    }
                }
                if (compression.overdue) this.flushInBackground(tabId);
            };
            compressed.then(
                (result) => settle(() => result),
                // The tree was validated and serialized before it was posted; only the compression
                // is redone, on the main thread.
                () => settle(() => compressStorageJson(json)),
            );
        }
        // One notice per flush, as the synchronous flush gives.
        if (notifyError !== undefined) reportPersistError(persistTreeSaveError(notifyError));
    }

    private validateForFlush(value: StoredTree) {
        // The read gate, applied before the write: a tree that would not rehydrate is never
        // stored in place of the last one that does. A root that passed before is represented by
        // itself without its moves, so headers, report and scores are still checked.
        const root = (isRecord(value.state) ? value.state.root : null) as object;
        // A set of objects answers `false` for anything else, which the parse then refuses.
        const known = this.validatedRoots.has(root);
        const parsed = parseTreeResult(
            known
                ? { ...(value.state as Record<string, unknown>), root: { ...root, children: [] } }
                : value.state,
        );
        if (parsed === null) refuseFlush(null);
        if ("limit" in parsed) refuseFlush(parsed.limit);
        this.validatedRoots.add(root);
    }

    /**
     * Writes one tree of the tab; a newer pending one stays pending. Returns the failure, or null
     * once it is stored.
     */
    private commit(tabId: string, value: StoredTree, serialized: () => string): unknown {
        try {
            sessionStorage.setItem(tabId, serialized());
            if (this.pending.get(tabId) === value) this.pending.delete(tabId);
            this.failedWrites.delete(tabId);
            this.notifiedFailures.delete(tabId);
            this.setReadStatus(tabId, { kind: "available" });
            this.notifyCommittedWrite(tabId);
            return null;
        } catch (error) {
            this.recordFailedWrite(tabId, error);
            return error;
        }
    }

    private recordFailedWrite(tabId: string, error: unknown) {
        this.failedWrites.set(tabId, error);
        warnSafely(`Could not persist tree storage ${tabId}: ${String(error)}`);
    }

    /**
     * Whether a failure is to be reported, recording the report: a tab's failure is reported once
     * until a write of that tab succeeds or fails for another reason.
     */
    private claimNotification(tabId: string, error: unknown): boolean {
        const kind = failureKind(error);
        if (this.notifiedFailures.get(tabId) === kind) return false;
        this.notifiedFailures.set(tabId, kind);
        return true;
    }

    /**
     * Forgets every tree not written yet. A wipe of the storage calls it before its reload, or the
     * flush on `beforeunload` would write those trees back into the empty storage.
     */
    discardPending() {
        // A flush that is still scheduled then finds nothing to write.
        this.pending.clear();
        for (const compression of this.compressing.values()) compression.cancelled = true;
    }

    pendingCount() {
        return this.pending.size;
    }

    hasPendingOrFailedWrite(tabId: string): boolean {
        return this.pending.has(tabId) || this.failedWrites.has(tabId);
    }

    subscribeCommittedWrite(listener: (tabId: string) => void): () => void {
        this.writeListeners.add(listener);
        return () => {
            this.writeListeners.delete(listener);
        };
    }

    private notifyCommittedWrite(tabId: string) {
        for (const listener of this.writeListeners) listener(tabId);
    }

    /**
     * Storing walks and serializes the whole tree on the main thread, so it waits for a pause and
     * never falls between quick steps on its own. A score, which an engine sends several times a
     * second, starts a timer only when none runs. A step restarts the debounce. An edit does too,
     * but from the first edit not yet stored no restart waits longer than MAX_FLUSH_WAIT_MS.
     */
    private scheduleChange(change: TreeChange) {
        if (change === "scores") {
            if (!this.flushTimeout) this.scheduleFlush(MAX_FLUSH_WAIT_MS);
            return;
        }
        if (change === "edit") {
            this.flushDeadline = Math.min(
                this.flushDeadline,
                performance.now() + MAX_FLUSH_WAIT_MS,
            );
        }
        this.scheduleFlush(DEBOUNCE_MS);
    }

    private scheduleFlush(delay: number) {
        this.bindFlushHandlers();
        if (this.flushTimeout) clearTimeout(this.flushTimeout);
        this.flushTimeout = setTimeout(
            () => {
                this.flushTimeout = null;
                this.flushDeadline = Infinity;
                this.flushInBackground();
            },
            Math.min(delay, this.flushDeadline - performance.now()),
        );
        // The shared test fixture owns scheduled writes across module resets. This hook
        // neither imports test/platform modules nor changes production lifecycle handlers.
        if (import.meta.env.MODE === "test") {
            (
                globalThis as typeof globalThis & {
                    __chessfableTrackTabStorage?: (repository: TabStorageRepository) => void;
                }
            ).__chessfableTrackTabStorage?.(this);
        }
    }

    private writeBlocker(
        tabId: string,
        requireExisting = false,
    ): Extract<TabTreeStorageStatus, { kind: "unreadable" | "unavailable" }> | null {
        if (NON_TREE_SESSION_KEYS.has(tabId)) {
            return {
                kind: "unavailable",
                error: new Error("The key belongs to another session store."),
            };
        }
        let status = this.getStatus(tabId);
        if (status.kind === "not-read") {
            this.readTree(tabId, requireExisting);
            status = this.getStatus(tabId);
        }
        return status.kind === "unreadable" || status.kind === "unavailable" ? status : null;
    }

    private setReadStatus(tabId: string, next: TabTreeStorageStatus) {
        const current = this.getStatus(tabId);
        const currentDetail =
            current.kind === "unreadable"
                ? current.rawValue
                : (current as { error?: unknown }).error;
        const nextDetail =
            next.kind === "unreadable" ? next.rawValue : (next as { error?: unknown }).error;
        const unchanged = current.kind === next.kind && currentDetail === nextDetail;
        if (unchanged) return;
        if (next.kind === "not-read") this.readStatuses.delete(tabId);
        else this.readStatuses.set(tabId, next);
        for (const listener of this.statusListeners.get(tabId) ?? []) listener();
    }

    private validatedClone(
        source: StorageValue<unknown>,
    ): ValidatedStoredTree | TreeStorageLimitError | null {
        // Round-trip through serialize/parse so a pending partialized store
        // (which still carries action functions) cannot reach structuredClone.
        const decoded = decodeLegacyOrCompressedResult(serializeStorageValue(source));
        if (decoded === null) return null;
        if ("limit" in decoded) {
            return new TreeStorageLimitError(
                decoded.limit,
                treeLimitAdmissionMessage(decoded.limit),
            );
        }
        const copy = decoded.value;
        // A duplicate tab must not share a live analysis lease.
        copy.state.report = { ...copy.state.report, inProgress: false, operationId: null };
        return copy;
    }

    private bindFlushHandlers() {
        const addEventListener = globalThis.addEventListener;
        if (this.handlersBound || !addEventListener) return;
        const flush = () => this.flush();
        addEventListener.call(globalThis, "beforeunload", flush);
        addEventListener.call(globalThis, "pagehide", flush);
        this.handlersBound = true;
    }
}

export const tabStorage = new TabStorageRepository();
