import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { keepRowCentered, ROW_CENTERING_MS } from "./keepRowCentered";

let resize: (() => void) | undefined;
const disconnect = vi.fn();

beforeEach(() => {
    vi.useFakeTimers();
    resize = undefined;
    disconnect.mockClear();
    vi.stubGlobal(
        "ResizeObserver",
        class {
            constructor(callback: () => void) {
                resize = callback;
            }
            observe() {}
            disconnect = disconnect;
        },
    );
});
afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

function viewportWithRow() {
    const viewport = document.createElement("div");
    const table = document.createElement("table");
    const row = document.createElement("tr");
    row.scrollIntoView = vi.fn();
    table.append(row);
    viewport.append(table);
    return { viewport, row };
}

test("the row is centered now and again whenever the table changes size, until the time is up", () => {
    const { viewport, row } = viewportWithRow();
    keepRowCentered(viewport, () => row);
    expect(row.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "center" });
    resize!();
    expect(row.scrollIntoView).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(ROW_CENTERING_MS);
    expect(disconnect).toHaveBeenCalledOnce();
    resize!();
    expect(row.scrollIntoView).toHaveBeenCalledTimes(2);
});

test.each(["wheel", "pointerdown", "touchstart", "keydown"])(
    "the user's %s in the viewport ends the centering",
    (event) => {
        const { viewport, row } = viewportWithRow();
        keepRowCentered(viewport, () => row);
        viewport.dispatchEvent(new Event(event));
        expect(disconnect).toHaveBeenCalledOnce();
        resize!();
        expect(row.scrollIntoView).toHaveBeenCalledOnce();
    },
);

test("the release ends it and can be called twice", () => {
    const { viewport, row } = viewportWithRow();
    const release = keepRowCentered(viewport, () => row);
    release();
    release();
    expect(disconnect).toHaveBeenCalledOnce();
    resize!();
    expect(row.scrollIntoView).toHaveBeenCalledOnce();
});
