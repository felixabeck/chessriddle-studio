import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { type createStore, useSetAtom, useStore } from "jotai";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type ScopedMutator, useSWRConfig } from "swr";
import type { FileWorkspaceDescriptor, PgnFileDrag, PgnFileDragPosition } from "@/bindings";
import { addGamesToDatabase } from "@/components/databases/databaseMutation";
import { notifyListenerError, notifyUnlessCancelled } from "@/components/files/notifyError";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import { tauriSubscriptions } from "@/platform/tauri";
import { useTauriListener } from "@/platform/useTauriListener";
import {
    databaseConversionRefreshFailedAtom,
    databaseConversionStateAtom,
    tabsAtom,
} from "@/state/atoms";
import { pgnFileMetadata, pgnFileName } from "@/utils/files";
import { formatSkippedAndFailed } from "@/utils/format";
import { openFile } from "@/utils/openFile";
import type { SetTabs } from "@/utils/tabs";
import { type DatabaseDropHit, databaseRowAt, setDropHighlight } from "./dropTargets";

/** What the router acts through. It is passed per event, so a drop uses the current language. */
type OsPgnDropContext = {
    t: TFunction;
    store: ReturnType<typeof createStore>;
    mutate: ScopedMutator;
    setTabs: SetTabs;
    showBoard: () => void | Promise<unknown>;
};

type PgnDrop = Extract<PgnFileDrag, { kind: "drop" }>;

/** Opens one board tab per file; a file that fails does not stop the others. */
async function openAsTabs(files: FileWorkspaceDescriptor[], context: OsPgnDropContext) {
    let opened = false;
    for (const descriptor of files) {
        try {
            const file = await pgnFileMetadata(descriptor);
            if ((await openFile(file, context.setTabs)) !== null) opened = true;
        } catch (cause) {
            notifyUnlessCancelled(
                context.t("Library.DragDrop.OpenFailed", {
                    defaultValue: "Opening {{file}} failed",
                    file: descriptor.displayName,
                }),
                cause,
            );
        }
    }
    if (opened) await context.showBoard();
}

/** Adds all files of a drop in one import, which has its own progress row and Cancel. */
function importIntoDatabase(
    [first, ...further]: FileWorkspaceDescriptor[],
    target: DatabaseDropHit,
    context: OsPgnDropContext,
) {
    const { t, store, mutate } = context;
    return addGamesToDatabase({
        database: { file: target.database, title: target.title },
        pgnSource: async () => ({
            handle: first.handle,
            furtherHandles: further.map((file) => file.handle),
            name: pgnFileName(first),
        }),
        // The user may have left the Library, or never opened it.
        refresh: () => publishDatabaseList(mutate),
        setConversionState: (update) => store.set(databaseConversionStateAtom, update),
        setRefreshFailed: (failed) => store.set(databaseConversionRefreshFailedAtom, failed),
        errorTitle: t("Common.Error"),
    });
}

/**
 * Routes the operating system's PGN drags. A drag highlights the database row under it that can
 * take games; the rows come from the drop target registry, which is empty without the Library.
 */
function createOsPgnDropRouter() {
    // Set from the `enter` of a drag that carries PGN until it leaves or is released.
    let carriesPgn = false;
    let frame: number | null = null;
    let position: PgnFileDragPosition = { x: 0, y: 0 };
    // What each released drop landed on, by drop id; `null` is the board. An entry lives from the
    // drop's `dropping` until its `drop`.
    const released = new Map<number, DatabaseDropHit | null>();
    // Board drops open their tabs one drop after another, so two drops never interleave.
    let boardDrops: Promise<void> = Promise.resolve();

    function highlight() {
        const row = databaseRowAt(position.x, position.y);
        setDropHighlight(row?.eligible ? row.element : null);
    }

    function endDrag() {
        carriesPgn = false;
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        setDropHighlight(null);
    }

    /** Sends the granted files of a drop to what it was released on. */
    function route(drop: PgnDrop, target: DatabaseDropHit | null, context: OsPgnDropContext) {
        const { t } = context;
        const counts = formatSkippedAndFailed(drop, {
            skipped: (count) => t("Library.DragDrop.FilesSkipped", { count }),
            failed: (count) => t("Library.DragDrop.FilesUnreadable", { count }),
        });
        if (counts) notifications.show({ color: "warning", message: counts });
        if (drop.files.length === 0) return;
        if (!target) {
            boardDrops = boardDrops
                .then(() => openAsTabs(drop.files, context))
                .catch((cause: unknown) => notifyUnlessCancelled(t("Common.Error"), cause));
            return boardDrops;
        }
        if (!target.eligible) {
            notifications.show({
                color: "danger",
                message: t("Library.DragDrop.DatabaseUnavailable", {
                    defaultValue: "{{database}} cannot take games right now.",
                    database: target.title,
                }),
            });
            return;
        }
        // Not queued: an import may run for minutes and holds back no other drop.
        return importIntoDatabase(drop.files, target, context);
    }

    return {
        endDrag,
        handle(event: PgnFileDrag, context: OsPgnDropContext): Promise<void> | void {
            switch (event.kind) {
                case "enter":
                    endDrag();
                    carriesPgn = event.carriesPgn;
                    position = event.position;
                    if (carriesPgn) highlight();
                    return;
                case "over":
                    if (!carriesPgn) return;
                    position = event.position;
                    frame ??= requestAnimationFrame(() => {
                        frame = null;
                        highlight();
                    });
                    return;
                case "leave":
                    endDrag();
                    return;
                case "dropping":
                    endDrag();
                    // The files arrive only after they are granted, and the window may have
                    // scrolled or changed page by then, so the target is taken now.
                    released.set(event.drop, databaseRowAt(event.position.x, event.position.y));
                    return;
                case "drop": {
                    // Any highlight or pending frame that exists now belongs to a newer drag, so leave it alone.
                    // A listener registered after the release has only the position to go by.
                    const stored = released.get(event.drop);
                    released.delete(event.drop);
                    const target =
                        stored !== undefined
                            ? stored
                            : databaseRowAt(event.position.x, event.position.y);
                    return route(event, target, context);
                }
            }
        },
    };
}

/**
 * The one listener for PGN files dragged in from the operating system. Mounted by the root route,
 * so a drop is routed on every page.
 */
export function useOsPgnDrop() {
    const { t } = useTranslation();
    const navigate = useNavigate();
    const store = useStore();
    const { mutate } = useSWRConfig();
    const setTabs = useSetAtom(tabsAtom);
    const [router] = useState(createOsPgnDropRouter);

    useEffect(() => router.endDrag, [router]);

    useTauriListener(
        tauriSubscriptions.pgnFileDrag,
        ({ payload }) =>
            router.handle(payload, {
                t,
                store,
                mutate,
                setTabs,
                showBoard: () => navigate({ to: "/" }),
            }),
        { onError: notifyListenerError },
    );
}
