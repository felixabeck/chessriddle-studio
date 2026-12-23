import type { TFunction } from "i18next";
import type { RootFailure } from "@/bindings";
import i18n from "@/i18n";
import { errorUnlessCancelled } from "@/platform/errors";

export type ListingFailure =
    | "silent"
    | "retry"
    | "changed"
    | "missing"
    | "unusable"
    | "permission"
    | "tooLarge"
    | "interruptedMove";

export type RootFailureDomain = "database" | "puzzle" | "engine" | "files" | "tableSet";

/** A missing domain label leaves the caller's existing error presentation intact. */
export function rootFailureMessage(
    domain: RootFailureDomain,
    error: unknown,
    t: TFunction = i18n.t,
): string | undefined {
    if (error == null) return undefined;
    const label = errorUnlessCancelled(error)?.rootFailure;
    if (!label) return undefined;
    let messages: Partial<Record<RootFailure, string>>;
    switch (domain) {
        case "database":
            messages = {
                changed: t("Databases.LoadError.Changed"),
                missing: t("Databases.LoadError.RootMissing"),
                unusable: t("Databases.LoadError.Unusable"),
                permission: t("Databases.LoadError.RootPermission"),
                "too-large": t("Databases.LoadError.TooLarge"),
                "interrupted-move": t("Databases.LoadError.InterruptedMove"),
            };
            break;
        case "puzzle":
            messages = {
                changed: t("Puzzle.LoadError.Changed"),
                missing: t("Puzzle.LoadError.RootMissing"),
                unusable: t("Puzzle.LoadError.Unusable"),
                permission: t("Puzzle.LoadError.RootPermission"),
                "interrupted-move": t("Puzzle.LoadError.InterruptedMove"),
            };
            break;
        case "engine":
            messages = {
                changed: t("Engines.LoadError.Changed"),
                missing: t("Engines.LoadError.RootMissing"),
                unusable: t("Engines.LoadError.Unusable"),
                permission: t("Engines.LoadError.RootPermission"),
                "interrupted-move": t("Engines.LoadError.InterruptedMove"),
            };
            break;
        case "tableSet":
            // The endgame tables live in an app-owned folder: there is no other folder to choose.
            messages = {
                changed: t("Endgames.TableSet.LoadError.Changed"),
                missing: t("Endgames.TableSet.LoadError.Missing"),
                unusable: t("Endgames.TableSet.LoadError.Unusable"),
                permission: t("Endgames.TableSet.LoadError.Permission"),
            };
            break;
        case "files":
            messages = {
                changed: t("Files.LoadFailed.Changed"),
                missing: t("Files.LoadFailed.Missing"),
                unusable: t("Files.LoadFailed.Unusable"),
                permission: t("Files.LoadFailed.Permission"),
                "too-large": t("Files.LoadFailed.TooLarge"),
            };
    }
    return messages[label];
}

/** Only the backend root label establishes that a listing needs another root. */
export function listingFailure(error: unknown): ListingFailure {
    if (error == null) return "silent";
    const visible = errorUnlessCancelled(error);
    if (!visible) return "silent";
    if (visible.rootFailure === "too-large") return "tooLarge";
    if (visible.rootFailure === "interrupted-move") return "interruptedMove";
    return visible.rootFailure ?? "retry";
}
