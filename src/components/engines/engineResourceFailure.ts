import type { TFunction } from "i18next";
import type { EngineResourceFailure } from "@/bindings";

/** The translated sentence for an attached file or folder that keeps the engine from starting. */
export function engineResourceFailureMessage(t: TFunction, failure: EngineResourceFailure): string {
    return t("Engines.Attachment.Failure", {
        name: failure.displayName,
        option: failure.option,
    });
}
