import { z } from "zod";
import { validSourceId } from "./ownGamesIdentity";

export const REVIEW_REQUESTS_STORAGE_KEY = "review-requests";
/** Most games waiting for a requested review. */
export const MAX_REVIEW_REQUESTS = 100;
/** A request that could not be served for this long is dropped. */
const REVIEW_REQUEST_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** One game the player asked the Coach to have reviewed, waiting for the background reviewer. */
export type ReviewRequest = {
    sourceId: string;
    /** The game's content identifier (`computeGameContentId`). */
    contentId: string;
    requestedAt: number;
    /**
     * What finds the game again after an edit, which gives it a new content identifier. Missing in
     * a request stored by an older version, and for a game whose moves could not be read.
     */
    identity?: ReviewRequestIdentity;
};

export type ReviewRequestIdentity = {
    rowNumber: number;
    /** `computeReviewDateKey` of the game's date. */
    dateKey: string | null;
    /** `computeStoredAnalysisKey` of the game: the moves that were played. */
    storedAnalysisKey: string;
};

export function reviewRequestKey(request: Pick<ReviewRequest, "sourceId" | "contentId">): string {
    return `${request.sourceId}::${request.contentId}`;
}

const sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

const reviewRequestSchema = z.object({
    sourceId: z.string().refine(validSourceId),
    contentId: sha256HexSchema,
    requestedAt: z.number().finite(),
    identity: z
        .object({
            rowNumber: z.number().int().positive(),
            dateKey: z
                .string()
                .regex(/^\d{8}$/)
                .nullable(),
            storedAnalysisKey: sha256HexSchema,
        })
        .optional(),
});

/** Adds `added` behind the waiting requests: known ones are skipped, and none past the bound. */
export function withReviewRequests(
    waiting: readonly ReviewRequest[],
    added: readonly ReviewRequest[],
): ReviewRequest[] {
    const next = [...waiting];
    const known = new Set(waiting.map(reviewRequestKey));
    for (const request of added) {
        if (next.length >= MAX_REVIEW_REQUESTS) break;
        const key = reviewRequestKey(request);
        if (known.has(key)) continue;
        known.add(key);
        next.push(request);
    }
    return next;
}

/**
 * Puts `moved` in the place of the request with the key `from`. When the queue already holds a
 * request for that game, the one with the key `from` only goes.
 */
export function withMovedReviewRequest(
    waiting: readonly ReviewRequest[],
    from: string,
    moved: ReviewRequest,
): ReviewRequest[] {
    const to = reviewRequestKey(moved);
    if (waiting.some((request) => reviewRequestKey(request) === to)) {
        return waiting.filter((request) => reviewRequestKey(request) !== from);
    }
    return waiting.map((request) => (reviewRequestKey(request) === from ? moved : request));
}

/**
 * Validates the persisted queue entry by entry: a malformed, repeated or excess entry is dropped
 * on its own. A value that is no list fails, and `createZodStorage` resets it to empty.
 */
export const reviewRequestsSchema: z.ZodType<ReviewRequest[], z.ZodTypeDef, unknown> = z
    .array(z.unknown())
    .transform((items) =>
        withReviewRequests(
            [],
            items.flatMap((item) => {
                const parsed = reviewRequestSchema.safeParse(item);
                return parsed.success ? [parsed.data] : [];
            }),
        ),
    );

export function isExpiredReviewRequest(request: ReviewRequest, now: Date): boolean {
    return now.getTime() - request.requestedAt > REVIEW_REQUEST_LIFETIME_MS;
}
