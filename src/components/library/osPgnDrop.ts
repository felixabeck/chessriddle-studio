import { useNavigate } from "@tanstack/react-router";
import { useSetAtom, useStore } from "jotai";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import type { PgnFileDrag, PgnFileDragPosition } from "@/bindings";
import { notifyListenerError } from "@/components/files/notifyError";
import { tauriSubscriptions } from "@/platform/tauri";
import { useTauriListener } from "@/platform/useTauriListener";
import { tabsAtom } from "@/state/atoms";
import { createLazyModuleLoader } from "@/utils/lazyModule";
import { type DatabaseDropHit, databaseRowAt, setDropHighlight } from "./dropTargets";
import type { OsPgnDropContext } from "./osPgnDropRouting";

// What a drop does is rarely needed, so it is not part of the entry chunk: it loads with the first
// drop. A failed load is forgotten, so the next drop tries again.
const loadRouting = createLazyModuleLoader(() => import("./osPgnDropRouting"));

// Drops released but not yet granted. A person cannot release this many before the first arrives.
const MAX_PENDING_DROPS = 16;

/**
 * Routes the operating system's PGN drags. Only drags over the main window carry PGN. A drag highlights the database row under it that can
 * take games; the rows come from the drop target registry, which is empty without the Library.
 */
function createOsPgnDropRouter() {
    // Set from the `enter` of a drag that carries PGN until it leaves or is released.
    let carriesPgn = false;
    let frame: number | null = null;
    let position: PgnFileDragPosition = { window: "main", x: 0, y: 0 };
    // What each released drop landed on, by drop id; `null` is the board. An entry lives from the
    // drop's `dropping` until its `drop`, or until more than MAX_PENDING_DROPS newer releases
    // push it out, so a `drop` that never arrives cannot keep its entry forever.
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

    function openInTurn(open: () => Promise<void>, onError: (cause: unknown) => void) {
        boardDrops = boardDrops.then(open).catch(onError);
        return boardDrops;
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
                    for (const id of released.keys()) {
                        if (released.size <= MAX_PENDING_DROPS) break;
                        released.delete(id);
                    }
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
                    // Drops waiting for the load go on in the order they arrived.
                    return loadRouting().then(({ routeDrop }) =>
                        routeDrop(event, target, context, openInTurn),
                    );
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
    const { cache, mutate } = useSWRConfig();
    const setTabs = useSetAtom(tabsAtom);
    const [router] = useState(createOsPgnDropRouter);

    useEffect(() => router.endDrag, [router]);

    useTauriListener(
        tauriSubscriptions.pgnFileDrag,
        ({ payload }) =>
            router.handle(payload, {
                t,
                store,
                cache,
                mutate,
                setTabs,
                showBoard: () => navigate({ to: "/" }),
            }),
        { onError: notifyListenerError },
    );
}
