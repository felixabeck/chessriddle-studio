import { type RefObject, useEffect, useRef } from "react";
import type { PgnFileDragPosition, ScoresheetPhotosDropped } from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { tauriSubscriptions } from "@/platform/tauri";
import { useTauriListener } from "@/platform/useTauriListener";
import { dropDocument } from "@/secondWindow/realm";

/** Takes one drop by its id; `signal` ends when the router's subscription ends. */
export type PhotoDropHandler = (drop: string, signal: AbortSignal) => void | Promise<void>;

type Consumer = {
    kind: "import" | "zone";
    /** The element a drop must land in (zone consumers only). */
    zone: () => Element | null;
    take: () => PhotoDropHandler;
};

// Consumers in mount order. A drop's grants are single-use, so exactly one consumer takes it.
const consumers = new Set<Consumer>();

type ElementAt = (position: PgnFileDragPosition) => Element | null;
const elementFromPoint: ElementAt = ({ window, x, y }) =>
    dropDocument(window)?.elementFromPoint(x, y) ?? null;

/**
 * The one consumer of a photo drop: the scoresheet import while it is mounted (it takes every
 * drop on the main window, as it always has), otherwise the registered drop zone that holds the element under the
 * drop point, otherwise none.
 */
function consumerAt(position: PgnFileDragPosition, elementAt: ElementAt): Consumer | null {
    const all = [...consumers];
    const importer = all.findLast((consumer) => consumer.kind === "import");
    if (importer && position.window === "main") return importer;
    const target = elementAt(position);
    if (!target) return null;
    const zone = all.findLast((consumer) => {
        if (consumer.kind !== "zone") return false;
        const element = consumer.zone();
        return element !== null && element.contains(target);
    });
    return zone ?? null;
}

/** What takes a photo drop. Exported for tests. */
export function photoDropConsumer(
    event: ScoresheetPhotosDropped,
    elementAt: ElementAt = elementFromPoint,
): PhotoDropHandler | null {
    return consumerAt(event.position, elementAt)?.take() ?? null;
}

/** The drop zone a photo released at `position` would go to; `null` when no zone would take it. */
export function photoDropZoneAt(
    position: PgnFileDragPosition,
    elementAt: ElementAt = elementFromPoint,
): Element | null {
    return consumerAt(position, elementAt)?.zone() ?? null;
}

/** Mounted once at the root: hands every photo drop to its one consumer. */
export function usePhotoDropRouter() {
    useTauriListener(
        tauriSubscriptions.scoresheetPhotosDropped,
        async (event, signal) => {
            await photoDropConsumer(event.payload)?.(event.payload.drop, signal);
        },
        {
            onError: (error) => warnSafely(`Photo drop listener failed: ${error.message}`),
        },
    );
}

/**
 * Registers a photo drop consumer for the component's lifetime. `zone` makes it take only drops
 * released over that element; without it, the consumer takes every
 * drop on the main window (the scoresheet import).
 * `enabled` false leaves it unregistered.
 */
export function usePhotoDropConsumer(
    onDrop: PhotoDropHandler,
    options: { zone?: RefObject<Element | null>; enabled?: boolean } = {},
) {
    const onDropRef = useRef(onDrop);
    onDropRef.current = onDrop;
    const { zone, enabled = true } = options;
    useEffect(() => {
        if (!enabled) return;
        const consumer: Consumer = {
            kind: zone ? "zone" : "import",
            zone: () => zone?.current ?? null,
            take: () => onDropRef.current,
        };
        consumers.add(consumer);
        return () => {
            consumers.delete(consumer);
        };
    }, [zone, enabled]);
}

/** Test seam: forgets every registered consumer. */
export function resetPhotoDropConsumersForTests() {
    consumers.clear();
}
