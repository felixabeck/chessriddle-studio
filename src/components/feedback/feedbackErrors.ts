import type { FeedbackOutcome } from "@/bindings";
import { normalizeError } from "@/platform/errors";

/** What the player reads when a message was not sent. */
export function outcomeMessage(
    outcome: Exclude<FeedbackOutcome, "sent">,
    t: (key: string) => string,
): string {
    switch (outcome) {
        case "inProgress":
            return t("Feedback.Error.InProgress");
        case "keyMismatch":
            return t("Feedback.Error.KeyMismatch");
        case "invalidInput":
            return t("Feedback.Error.InvalidInput");
        case "invalidImage":
            return t("Feedback.Error.InvalidImage");
        case "rateLimited":
            return t("Feedback.Error.RateLimited");
        case "deliveryFailed":
            return t("Feedback.Error.DeliveryFailed");
        case "serviceUnavailable":
            return t("Feedback.Error.ServiceUnavailable");
    }
}

/** What the player reads when the attempt itself failed; empty when it was cancelled. */
export function transportMessage(error: unknown, t: (key: string) => string): string {
    const normalized = normalizeError(error);
    if (normalized.category === "cancelled") return "";
    if (normalized.category === "validation") return t("Feedback.Error.InvalidInput");
    if (normalized.category === "network") return t("Feedback.Error.Network");
    return t("Feedback.Error.DeliveryFailed");
}
