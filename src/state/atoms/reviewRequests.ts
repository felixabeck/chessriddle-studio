/** Hydrated queue of the reviews the player asked the Coach for. */
import {
    REVIEW_REQUESTS_STORAGE_KEY,
    type ReviewRequest,
    reviewRequestsSchema,
} from "../reviewRequests";
import { createZodStorage } from "../utils";
import { documentPreferences } from "./rendererState";

/**
 * The games waiting for a requested review, oldest first. The Coach's tool adds and the background
 * reviewer removes; it is kept over a restart, because the Coach said that the review will happen.
 */
export const reviewRequestsAtom = documentPreferences.atomWithStorage<ReviewRequest[]>(
    REVIEW_REQUESTS_STORAGE_KEY,
    [],
    createZodStorage(reviewRequestsSchema, localStorage),
);
