import { afterAll, afterEach } from "vitest";
import type { TabStorageRepository } from "@/state/store/tabStorage";
import { registerFileTimerFence } from "@/utils/tests/fileTimerFence";
import { createTabStorageCleanup } from "@/utils/tests/tabStorageCleanup";

// Setup's afterAll runs after file hooks, stopping timers before jsdom removes window.
registerFileTimerFence(globalThis, afterAll);

// jsdom lays nothing out and has no text boxes. The comment editor asks for them one frame after a
// click, which a test reaches only on a busy machine. The scripts' tests have no document.
if (typeof Range !== "undefined") {
    Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect();
}

// Register only scheduled repositories. Do not preload tabStorage or its platform
// imports here, so each suite's hoisted mocks still apply to the first import.
const cleanup = createTabStorageCleanup();
(
    globalThis as typeof globalThis & {
        __chessfableTrackTabStorage?: (repository: TabStorageRepository) => void;
    }
).__chessfableTrackTabStorage = cleanup.track;

afterEach(() => cleanup.drain());
