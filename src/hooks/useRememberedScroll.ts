import { type RefObject, useLayoutEffect, useRef } from "react";
import type { ScrollMemory } from "@/state/scrollMemory";

export function scrollViewportTo(viewport: HTMLElement | null, top: number) {
    if (!viewport) return;
    if (typeof viewport.scrollTo === "function") {
        viewport.scrollTo({ top, behavior: "auto" });
    }
    viewport.scrollTop = top;
}

/**
 * Restores the remembered offset of the view named by `scrollKey` when that view appears, and
 * records its offset while it is shown. `null` means that no view is on screen yet.
 * `skipRestore` leaves the offset to whoever is about to scroll the new view.
 */
export function useRememberedScroll({
    memory,
    scrollKey,
    viewportRef,
    skipRestore = false,
}: {
    memory: ScrollMemory;
    scrollKey: string | null;
    viewportRef: RefObject<HTMLElement | null>;
    skipRestore?: boolean;
}) {
    const generationRef = useRef(memory.generation());
    const restoredKeyRef = useRef<string | null>(null);

    useLayoutEffect(() => {
        if (restoredKeyRef.current === scrollKey) return;
        restoredKeyRef.current = scrollKey;
        if (scrollKey === null || skipRestore) return;
        scrollViewportTo(viewportRef.current, memory.read(scrollKey) ?? 0);
    }, [memory, scrollKey, skipRestore, viewportRef]);

    // A layout effect, so that no scroll event of the new view reaches the old view's listener.
    useLayoutEffect(() => {
        const viewport = viewportRef.current;
        if (scrollKey === null || !viewport) return;
        const onScroll = () => memory.record(scrollKey, viewport.scrollTop, generationRef.current);
        viewport.addEventListener("scroll", onScroll, { passive: true });
        return () => viewport.removeEventListener("scroll", onScroll);
    }, [memory, scrollKey, viewportRef]);
}
