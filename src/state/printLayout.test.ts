import { createStore } from "jotai";
import { afterEach, expect, test, vi } from "vitest";
import { PRINT_LAYOUT_DEFAULT, printLayoutSchema } from "./printLayout";

// Loading the preferences module touches the native side; the test has none.
vi.mock("@/platform/native", () => ({ warn: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: {} }));

afterEach(() => {
    localStorage.removeItem("print-layout");
    localStorage.removeItem("print-include-evaluations");
});

/** The atoms as a freshly started app defines them: they read storage when the document starts. */
async function freshAtoms() {
    vi.resetModules();
    return await import("./atoms/preferences");
}
const freshAtom = async () => (await freshAtoms()).printLayoutAtom;

test("a stored layout is read on the first get, before anything subscribes", async () => {
    const stored = { ...PRINT_LAYOUT_DEFAULT, columns: 1, textSize: "large" };
    localStorage.setItem("print-layout", JSON.stringify(stored));
    expect(createStore().get(await freshAtom())).toEqual(stored);
});

test("a written layout round-trips through storage", async () => {
    const changed = { ...PRINT_LAYOUT_DEFAULT, pageNumbers: false, boardSize: "small" as const };
    createStore().set(await freshAtom(), changed);
    expect(JSON.parse(localStorage.getItem("print-layout")!)).toEqual(changed);
    expect(createStore().get(await freshAtom())).toEqual(changed);
});

test("each unreadable or missing field falls back alone, keeping every valid option", () => {
    expect(printLayoutSchema.parse({ columns: 3, variations: false, textSize: "huge" })).toEqual({
        ...PRINT_LAYOUT_DEFAULT,
        variations: false,
    });
});

test("a stored value that is not an object reads as the defaults and is repaired", async () => {
    localStorage.setItem("print-layout", JSON.stringify("two columns"));
    expect(createStore().get(await freshAtom())).toEqual(PRINT_LAYOUT_DEFAULT);
    expect(JSON.parse(localStorage.getItem("print-layout")!)).toEqual(PRINT_LAYOUT_DEFAULT);
});

test("the evaluations choice is read on the first get too, so the first preview shows it", async () => {
    localStorage.setItem("print-include-evaluations", "true");
    const { printIncludeEvaluationsAtom } = await freshAtoms();
    expect(createStore().get(printIncludeEvaluationsAtom)).toBe(true);
});
