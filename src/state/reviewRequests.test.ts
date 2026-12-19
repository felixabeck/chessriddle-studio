import { describe, expect, test } from "vitest";
import {
    isExpiredReviewRequest,
    MAX_REVIEW_REQUESTS,
    reviewRequestsSchema,
    withReviewRequests,
} from "./reviewRequests";

const request = (n: number, over: object = {}) => ({
    sourceId: "database:mine.db3",
    contentId: n.toString(16).padStart(64, "0"),
    requestedAt: 1_000,
    ...over,
});

describe("review requests", () => {
    test("new requests go behind the waiting ones, once each, up to the bound", () => {
        const waiting = [request(1)];
        expect(withReviewRequests(waiting, [request(1, { requestedAt: 9 }), request(2)])).toEqual([
            request(1),
            request(2),
        ]);
        const many = Array.from({ length: MAX_REVIEW_REQUESTS + 5 }, (_, n) => request(n));
        expect(withReviewRequests([], many)).toEqual(many.slice(0, MAX_REVIEW_REQUESTS));
    });

    test("a stored queue drops only its bad entries", () => {
        const stored = [
            request(1),
            request(2, { contentId: "ABC" }),
            request(3, { sourceId: "" }),
            request(4, { sourceId: "x".repeat(513) }),
            request(5, { requestedAt: null }),
            "text",
            request(1),
            request(6, { extra: true }),
        ];
        expect(reviewRequestsSchema.parse(stored)).toEqual([request(1), request(6)]);
        expect(reviewRequestsSchema.safeParse({ queue: [] }).success).toBe(false);
    });

    test("a request expires after 30 days", () => {
        const day = 24 * 60 * 60 * 1000;
        expect(isExpiredReviewRequest(request(1), new Date(1_000 + 30 * day))).toBe(false);
        expect(isExpiredReviewRequest(request(1), new Date(1_001 + 30 * day))).toBe(true);
    });
});
