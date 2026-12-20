import { notifications } from "@mantine/notifications";
import { useAtomValue } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileWorkspaceHandle, WriteStamp } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { normalizeError } from "@/platform/errors";
import { tabsAtom } from "@/state/atoms";
import { firstBlockingTabOfFileGame } from "@/utils/fileGameWrite";

/** What a write answers when it found the game changed since the list read it. */
export const STALE_LINE = Symbol("stale line");
/** What a write answers when it wrote but could not read the file back: the list reads it again. */
export const UNREAD_LINE = Symbol("unread line");

/**
 * One tag write (a section, a chapter's names, a chapter's training pause) to a game a list shows, with the refusals every
 * such write shares: an open tab holding unsaved changes to the game, and a game that changed since
 * the list read it. The editor closes when the write ends, whatever its outcome.
 */
export function useLineTagWrite(
    file: FileWorkspaceHandle,
    index: number,
    { onClose, onRefresh }: { onClose: () => void; onRefresh: () => void },
) {
    const { t } = useTranslation();
    const tabs = useAtomValue(tabsAtom);
    const [pending, setPending] = useState(false);

    /** Tells the user the file changed, and has the list read it again. */
    function showStale() {
        notifications.show({
            color: "danger",
            title: t("Common.Error"),
            message: t("Files.LineSection.Stale", {
                defaultValue: "The file changed. Check the list and try again.",
            }),
        });
        onRefresh();
    }

    async function write(
        perform: () => Promise<WriteStamp | typeof STALE_LINE | typeof UNREAD_LINE>,
        onWritten: (written: WriteStamp) => void,
    ) {
        // The game's own tab, or the file's tree tab, holding unsaved work (f-20261212-08).
        const blocking = firstBlockingTabOfFileGame(tabs, file, index);
        if (blocking) {
            notifications.show({
                color: "danger",
                title: t("Common.Error"),
                message: t("Files.LineSection.UnsavedTabNamed", {
                    defaultValue:
                        "Save or close {{tab}} first: it holds unsaved changes to these games.",
                    tab: blocking.name,
                }),
            });
            onClose();
            return;
        }

        setPending(true);
        try {
            const written = await perform();
            if (written === STALE_LINE) showStale();
            else if (written === UNREAD_LINE) onRefresh();
            else onWritten(written);
        } catch (error) {
            const details = normalizeError(error);
            if (details.backendCategory === "stale-game") {
                showStale();
            } else {
                if (details.category === "applied-despite-error") onRefresh();
                notifyUnlessCancelled(t("Common.Error"), error);
            }
        } finally {
            setPending(false);
            onClose();
        }
    }

    return { pending, write, showStale };
}
