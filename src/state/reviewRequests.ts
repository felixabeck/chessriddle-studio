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
};

export function reviewRequestKey(request: Pick<ReviewRequest, "sourceId" | "contentId">): string {
    return `${request.sourceId}::${request.contentId}`;
}

const reviewRequestSchema = z.object({
    sourceId: z.string().refine(validSourceId),
    contentId: z.string().regex(/^[0-9a-f]{64}$/),
    requestedAt: z.number().finite(),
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
