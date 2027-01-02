import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import i18n from "@/i18n";
import type { DatabaseImportFailure } from "@/bindings";
import { engineFileFailureMessage } from "@/components/engines/engineFileFailure";
import { openingBookFailureMessage } from "./openingBookFailure";
import {
    type AppError,
    errorUnlessCancelled,
    isErrorReported,
    warnSafely,
} from "@/platform/errors";
import { rootFailureMessage, type RootFailureDomain } from "./listingFailure";
import { workspaceErrorMessage } from "./workspaceError";
import { remoteFailureMessage } from "./remoteHttpGuidance";
import { folderSwitchFailureMessage } from "@/components/settings/folderSwitch";

/** The translated sentence for a database import that could not run. */
export function databaseImportMessage(
    failure: DatabaseImportFailure,
    t: TFunction = i18n.t,
): string {
    switch (failure) {
        case "unreadable":
            return t("DatabaseImport.Unreadable");
        case "missingFile":
            return t("DatabaseImport.MissingFile");
        case "passwordRequired":
            return t("DatabaseImport.PasswordRequired");
        case "wrongPassword":
            return t("DatabaseImport.WrongPassword");
        case "noDatabase":
            return t("DatabaseImport.NoDatabase");
        case "severalDatabases":
            return t("DatabaseImport.SeveralDatabases");
        case "memberTooLarge":
            return t("DatabaseImport.MemberTooLarge");
        case "noGames":
            return t("DatabaseImport.NoGames");
    }
}

/**
 * What a failure without more specific guidance says about its cause. Undefined where the native
 * text is only an internal label ("I/O failure") and nothing else is known.
 */
function knownCause(visible: AppError, t: TFunction): string | undefined {
    if (visible.missingEntry === true) return t("Files.Refusal.Unavailable");
    switch (visible.backendCategory) {
        case "durability":
            return t("Common.DurabilityUncertain");
        case "permission":
            return t("Files.Refusal.Permission");
        case "io":
        case "database":
        case "platform":
        case "network":
            return undefined;
        default:
            return visible.message;
    }
}

function sentenceWithoutGuidance(visible: AppError, t: TFunction): string {
    return knownCause(visible, t) ?? t("Common.ConfirmationError.unexpected");
}

export function failureMessage(
    visible: AppError,
    domain: RootFailureDomain | undefined,
    fallback: string,
    t: TFunction = i18n.t,
): { message: string; remoteGuidance: boolean } {
    if (visible.translated === true) return { message: visible.message, remoteGuidance: false };
    if (visible.folderSwitch) {
        return {
            message: folderSwitchFailureMessage(visible.folderSwitch, t),
            remoteGuidance: false,
        };
    }
    const rootMessage = (domain ? rootFailureMessage(domain, visible, t) : undefined) ?? fallback;
    const remoteMessage = remoteFailureMessage(visible, t);
    if (remoteMessage !== undefined) return { message: remoteMessage, remoteGuidance: true };
    const message =
        domain === "files"
            ? workspaceErrorMessage(visible, rootMessage, t)
            : visible.nameTaken === true
              ? t("Common.NameAlreadyUsed")
              : visible.databaseDiskFull === true
                ? t("Common.DiskFull")
                : visible.playersFacedEachOther === true
                  ? t("Databases.Settings.MergePlayers.FacedEachOther")
                  : visible.foreignEngineFolder !== undefined
                    ? t("Engines.Install.ForeignFolder", { folder: visible.foreignEngineFolder })
                    : visible.databaseImport
                      ? databaseImportMessage(visible.databaseImport, t)
                      : visible.openingBook
                        ? openingBookFailureMessage(t, visible.openingBook)
                        : (engineFileFailureMessage(t, visible) ?? rootMessage);
    return { message, remoteGuidance: false };
}

/** Inline failures use translated fallback copy and never notify. */
export function inlineFailureMessage(
    error: unknown,
    domain: RootFailureDomain | undefined,
    fallback: string,
): string | undefined {
    if (error == null) return undefined;
    const visible = errorUnlessCancelled(error);
    return visible ? failureMessage(visible, domain, fallback).message : undefined;
}

/**
 * The sentence a notification of this error would show, for a place that shows it inline and has no
 * fallback copy of its own. Undefined for a cancellation.
 */
export function failureSentence(
    error: unknown,
    t: TFunction = i18n.t,
    domain?: RootFailureDomain,
): string | undefined {
    const visible = errorUnlessCancelled(error);
    return visible
        ? failureMessage(visible, domain, sentenceWithoutGuidance(visible, t), t).message
        : undefined;
}

/**
 * The failure as finished copy: the translated `lead`, then the cause when one is known. No later
 * guidance replaces it. The general sentence ("Please try again") is left out: it would contradict
 * a lead that says the change may have been made.
 */
export function withLead(error: AppError, lead: string): AppError {
    const cause = inlineFailureMessage(error, undefined, knownCause(error, i18n.t) ?? "");
    return { ...error, message: cause ? `${lead} ${cause}` : lead, translated: true };
}

/**
 * `fallback` is shown when no more specific guidance applies (a root failure, a cleanup failure, a
 * taken name). Without it the failure's own text is shown, or a general sentence for a text that is
 * only a label; the log then keeps the label.
 */
export function notifyUnlessCancelled(
    title: string,
    error: unknown,
    domain?: RootFailureDomain,
    fallback?: string,
): void {
    if (isErrorReported(error)) return;
    const visible = errorUnlessCancelled(error);
    if (visible) {
        const own = sentenceWithoutGuidance(visible, i18n.t);
        // An empty fallback (a cancelled creation) never empties the notification.
        const { message, remoteGuidance } = failureMessage(visible, domain, fallback || own);
        if (!fallback && message === own && own !== visible.message) {
            warnSafely(`${visible.backendCategory}: ${visible.message}`);
        }
        notifications.show({
            color: "danger",
            title,
            message,
            ...(remoteGuidance
                ? {
                      // The default 200px cap clips guidance at the supported 200% font scale.
                      style: {
                          maxHeight: "calc(100dvh - 2 * var(--mantine-spacing-md))",
                          alignItems: "flex-start",
                          overflowY: "auto",
                      } as const,
                      styles: {
                          body: { minWidth: 0, overflow: "visible" },
                          title: {
                              overflow: "visible",
                              paddingInlineEnd: "2.5rem",
                          },
                          description: { overflow: "visible" },
                          closeButton: {
                              position: "absolute",
                              top: "var(--mantine-spacing-xs)",
                              insetInlineEnd: "var(--mantine-spacing-xs)",
                          },
                      } as const,
                  }
                : {}),
        });
    }
}

export async function runUnlessCancelled<T>(
    title: string,
    run: () => Promise<T>,
    domain?: RootFailureDomain,
): Promise<T | undefined> {
    try {
        return await run();
    } catch (error) {
        notifyUnlessCancelled(title, error, domain);
        return undefined;
    }
}

export function notifyListenerError(error: unknown): void {
    notifyUnlessCancelled(i18n.t("Common.Error"), error);
}
