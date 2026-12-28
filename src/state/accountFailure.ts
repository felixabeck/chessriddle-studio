import type { TFunction } from "i18next";
import type { ErrorCategory, RemoteHttpRejection } from "@/bindings";

/** Why Lichess or Chess.com did not give out an account's games. */
export type AccountFailure = "notFound" | "rateLimited" | "signIn" | "other";

/** Reads the failure from what the native side says about it, never from its words. */
export function accountFailure({
    category,
    remoteHttpRejection: rejection,
}: {
    category?: ErrorCategory;
    remoteHttpRejection?: RemoteHttpRejection | null;
}): AccountFailure {
    if (rejection?.status === 404) return "notFound";
    if (rejection?.status === 429) return "rateLimited";
    // Any other status answered a request with a token too, so the flag alone proves nothing.
    if (rejection?.authorizationSent && (rejection.status === 401 || rejection.status === 403)) {
        return "signIn";
    }
    return !rejection && category === "authentication" ? "signIn" : "other";
}

/** The sentence for a failure whose cause is known; each caller words the others itself. */
export function accountFailureMessage(
    t: TFunction,
    failure: Exclude<AccountFailure, "other">,
    { site, username }: { site: string; username: string },
): string {
    switch (failure) {
        case "notFound":
            return t("Databases.Opponent.Failure.NotFound", {
                defaultValue: "{{site}} has no account named {{username}}.",
                site,
                username,
            });
        case "rateLimited":
            return t("Databases.Opponent.Failure.RateLimited", {
                defaultValue: "{{site}} is limiting requests. Try again in a minute.",
                site,
            });
        case "signIn":
            return t("Databases.Opponent.Failure.SignIn", {
                defaultValue: "Lichess rejected your sign-in. Sign in again on the Accounts page.",
            });
    }
}
