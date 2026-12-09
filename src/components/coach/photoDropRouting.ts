import { type RefObject, useEffect, useRef } from "react";
import type { ScoresheetPhotosDropped } from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { tauriSubscriptions } from "@/platform/tauri";
import { useTauriListener } from "@/platform/useTauriListener";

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

/**
 * The one consumer of a photo drop: the scoresheet import while it is mounted (it takes every
 * drop, as it always has), otherwise the registered drop zone that holds the element under the
 * drop point, otherwise none. Exported for tests.
 */
export function photoDropConsumer(
    event: ScoresheetPhotosDropped,
    elementAt: (x: number, y: number) => Element | null = (x, y) => document.elementFromPoint(x, y),
): PhotoDropHandler | null {
    const all = [...consumers];
    const importer = all.findLast((consumer) => consumer.kind === "import");
    if (importer) return importer.take();
    const target = elementAt(event.position.x, event.position.y);
    if (!target) return null;
    const zone = all.findLast((consumer) => {
        if (consumer.kind !== "zone") return false;
        const element = consumer.zone();
        return element !== null && element.contains(target);
    });
    return zone ? zone.take() : null;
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
 * released over that element; without it, the consumer takes every drop (the scoresheet import).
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
