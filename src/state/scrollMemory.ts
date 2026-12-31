const MAX_SCROLL_ENTRIES = 64;

/**
 * Scroll offsets of one page's views, kept in process memory while the page's tab is open.
 * `clear` ends a lifetime: a page still mounted then holds the old generation, and its late
 * scroll events are ignored.
 */
export interface ScrollMemory {
    generation(): number;
    read(key: string): number | undefined;
    record(key: string, y: number, generation: number): void;
    forget(key: string): void;
    clear(): void;
}

export function createScrollMemory(): ScrollMemory {
    let generation = 0;
    const offsets = new Map<string, number>();
    return {
        generation: () => generation,
        read: (key) => offsets.get(key),
        record(key, y, writeGeneration) {
            if (writeGeneration !== generation) return;
            if (!Number.isFinite(y) || y < 0) return;
            offsets.delete(key);
            offsets.set(key, y);
            if (offsets.size > MAX_SCROLL_ENTRIES) {
                const oldest = offsets.keys().next().value;
                if (oldest !== undefined) offsets.delete(oldest);
            }
        },
        forget: (key) => void offsets.delete(key),
        clear() {
            offsets.clear();
            generation += 1;
        },
    };
}

/** The Guide's offsets, one per topic id. Cleared when the Guide tab closes. */
export const guideScroll = createScrollMemory();
