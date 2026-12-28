import type { TFunction } from "i18next";
import type { RemoteHttpRejection } from "@/bindings";
import i18n from "@/i18n";
import type { AppError } from "@/platform/errors";

/**
 * The translated sentence for a request to an online service that was refused or never answered.
 * Undefined for every other failure, and where a folder or a failed cleanup is what to act on.
 */
export function remoteFailureMessage(visible: AppError, t: TFunction = i18n.t): string | undefined {
    if (visible.rootFailure != null || visible.backendCategory === "operation-and-cleanup")
        return undefined;
    if (visible.remoteHttpRejection) return remoteHttpGuidance(visible.remoteHttpRejection, t);
    // The account's sign-in is missing here, so no request was made.
    if (visible.backendCategory === "authentication")
        return t("Common.RemoteRequest.AuthorizationRejected");
    // Not `category`, which is guessed from the words of an error that is no answer to a request.
    return visible.backendCategory === "network" ? t("Common.RemoteRequest.NoAnswer") : undefined;
}

export function remoteHttpGuidance(
    { status, authorizationSent }: RemoteHttpRejection,
    t: TFunction = i18n.t,
): string {
    switch (status) {
        case 401:
            return authorizationSent
                ? t("Common.RemoteRequest.AuthorizationRejected", {
                      defaultValue:
                          "The service rejected this account's authorization. Reconnect the account, then try again.",
                  })
                : t("Common.RemoteRequest.Unauthorized", {
                      defaultValue: "The service rejected the request as unauthorized.",
                  });
        case 403:
            return t("Common.RemoteRequest.AccessDenied", {
                defaultValue: "The service denied access to this request.",
            });
        case 404:
            return t("Common.RemoteRequest.NotFound", {
                defaultValue: "The remote resource is not available.",
            });
        case 429:
            return t("Common.RemoteRequest.RateLimited", {
                defaultValue: "The service is limiting requests. Wait, then try again.",
            });
        default:
            return status >= 500 && status <= 599
                ? t("Common.RemoteRequest.ServerFailed", {
                      defaultValue: "The service failed temporarily. Try again later.",
                  })
                : t("Common.RemoteRequest.Rejected", {
                      defaultValue: "The service rejected the request.",
                  });
    }
}
