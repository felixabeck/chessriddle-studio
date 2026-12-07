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
                changed: t("Databases.LoadError.Changed", {
                    defaultValue: "This database folder changed. Choose another.",
                }),
                missing: t("Databases.LoadError.RootMissing", {
                    defaultValue: "This database folder is no longer available. Choose another.",
                }),
                unusable: t("Databases.LoadError.Unusable", {
                    defaultValue: "This database folder cannot be opened. Choose another.",
                }),
                permission: t("Databases.LoadError.RootPermission", {
                    defaultValue:
                        "ChessRiddle Studio is not allowed to read this database folder. Choose another.",
                }),
                "too-large": t("Databases.LoadError.TooLarge", {
                    defaultValue: "This database folder is too large to list. Choose another.",
                }),
                "interrupted-move": t("Databases.LoadError.InterruptedMove", {
                    defaultValue:
                        "A database folder move was interrupted. ChessRiddle Studio will finish it on the next start.",
                }),
            };
            break;
        case "puzzle":
            messages = {
                changed: t("Puzzle.LoadError.Changed", {
                    defaultValue: "This puzzle folder changed. Choose another in Settings.",
                }),
                missing: t("Puzzle.LoadError.RootMissing", {
                    defaultValue:
                        "This puzzle folder is no longer available. Choose another in Settings.",
                }),
                unusable: t("Puzzle.LoadError.Unusable", {
                    defaultValue:
                        "This puzzle folder cannot be opened. Choose another in Settings.",
                }),
                permission: t("Puzzle.LoadError.RootPermission", {
                    defaultValue:
                        "ChessRiddle Studio is not allowed to read this puzzle folder. Choose another in Settings.",
                }),
                "interrupted-move": t("Puzzle.LoadError.InterruptedMove", {
                    defaultValue:
                        "A puzzle folder move was interrupted. ChessRiddle Studio will finish it on the next start.",
                }),
            };
            break;
        case "engine":
            messages = {
                changed: t("Engines.LoadError.Changed", {
                    defaultValue: "This engine folder changed. Choose another in Settings.",
                }),
                missing: t("Engines.LoadError.RootMissing", {
                    defaultValue:
                        "This engine folder is no longer available. Choose another in Settings.",
                }),
                unusable: t("Engines.LoadError.Unusable", {
                    defaultValue:
                        "This engine folder cannot be opened. Choose another in Settings.",
                }),
                permission: t("Engines.LoadError.RootPermission", {
                    defaultValue:
                        "ChessRiddle Studio is not allowed to read this engine folder. Choose another in Settings.",
                }),
                "interrupted-move": t("Engines.LoadError.InterruptedMove", {
                    defaultValue:
                        "An engine folder move was interrupted. ChessRiddle Studio will finish it on the next start.",
                }),
            };
            break;
        case "tableSet":
            // The endgame tables live in an app-owned folder: there is no other folder to choose.
            messages = {
                changed: t("Endgames.TableSet.LoadError.Changed", {
                    defaultValue:
                        "The endgame tables folder changed during the download. Try again.",
                }),
                missing: t("Endgames.TableSet.LoadError.Missing", {
                    defaultValue: "The endgame tables folder is no longer available. Try again.",
                }),
                unusable: t("Endgames.TableSet.LoadError.Unusable", {
                    defaultValue: "The endgame tables folder cannot be opened. Try again.",
                }),
                permission: t("Endgames.TableSet.LoadError.Permission", {
                    defaultValue:
                        "ChessRiddle Studio is not allowed to write the endgame tables folder.",
                }),
            };
            break;
        case "files":
            messages = {
                changed: t("Files.LoadFailed.Changed", {
                    defaultValue: "This collection changed. Choose another.",
                }),
                missing: t("Files.LoadFailed.Missing", {
                    defaultValue: "This collection is no longer available. Choose another.",
                }),
                unusable: t("Files.LoadFailed.Unusable", {
                    defaultValue: "This collection cannot be opened. Choose another.",
                }),
                permission: t("Files.LoadFailed.Permission", {
                    defaultValue:
                        "ChessRiddle Studio is not allowed to read this collection. Choose another.",
                }),
                "too-large": t("Files.LoadFailed.TooLarge", {
                    defaultValue: "This collection is too large to list. Choose another.",
                }),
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
