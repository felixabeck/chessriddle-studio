import type { TFunction } from "i18next";
import type { AppError } from "@/platform/errors";

/**
 * The translated sentence for a file that keeps an engine from starting: its program, or a file or
 * folder attached to one of its options. Undefined for every other failure.
 */
export function engineFileFailureMessage(
    t: TFunction,
    failure: Pick<AppError, "engineResource" | "engineProgramUnavailable">,
): string | undefined {
    if (failure.engineProgramUnavailable) return t("Engines.Program.Unavailable");
    if (!failure.engineResource) return undefined;
    return t("Engines.Attachment.Failure", {
        name: failure.engineResource.displayName,
        option: failure.engineResource.option,
    });
}
