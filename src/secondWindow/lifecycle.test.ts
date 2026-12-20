import { createStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const native = vi.hoisted(() => ({
    closeSecondWindow: vi.fn(async () => undefined),
    focusSecondWindow: vi.fn(async () => undefined),
    secondWindowScreenConnected: vi.fn(async () => true),
}));
vi.mock("@/platform/tauri", () => ({ tauri: native }));
vi.mock("@/platform/native", () => ({ warn: vi.fn() }));
vi.mock("@/platform/errors", () => ({
    normalizeError: (error: unknown) => error,
    warnSafely: vi.fn(),
}));

import {
    secondWindowAreasAtom,
    secondWindowStateAtom,
    secondWindowViewAtom,
    type WindowLayout,
} from "@/state/secondWindow";
import {
    moveToSecondWindow,
    restoreSecondWindow,
    returnFromSecondWindow,
    secondWindowClosedByUser,
} from "./lifecycle";
import { revealInSecondWindow } from "./reveal";

let frame: HTMLIFrameElement;
let closed: boolean;
let store: ReturnType<typeof createStore>;
const open = vi.fn<() => Window | null>();

const layout = () => store.get(secondWindowStateAtom).layout;
const areas = () => [...store.get(secondWindowAreasAtom)];
const keep = (kept: WindowLayout) =>
    store.set(secondWindowStateAtom, (state) => ({ ...state, layout: kept }));

beforeEach(() => {
    localStorage.clear();
    frame = document.createElement("iframe");
    document.body.append(frame);
    closed = false;
    const view = new Proxy(frame.contentWindow!, {
        get: (target, key) => {
            if (key === "closed") return closed;
            const value: unknown = Reflect.get(target, key);
            // The frame's methods need the frame as `this`; its classes stay classes.
            return typeof value === "function" && !Object.hasOwn(value, "prototype")
                ? (value as () => void).bind(target)
                : value;
        },
    });
    open.mockReset().mockReturnValue(view);
    vi.stubGlobal("open", open);
    vi.clearAllMocks();
    open.mockReturnValue(view);
    store = createStore();
    store.set(secondWindowStateAtom, { version: 1, layout: null, screen: null });
});

afterEach(() => {
    secondWindowClosedByUser(store);
    frame.remove();
    vi.unstubAllGlobals();
});

test("the first panel opens the window, the next one shares it", async () => {
    expect(await moveToSecondWindow(store, "database")).toBe(true);
    expect(areas()).toEqual(["database"]);
    expect(await moveToSecondWindow(store, "coach")).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(layout()).toEqual({ direction: "row", first: "database", second: "coach" });
    const view = store.get(secondWindowViewAtom)!;
    expect(view.slot("coach")).toBe(view.slot("coach"));
    expect(view.slot("coach").ownerDocument).toBe(frame.contentDocument);
    expect(frame.contentDocument!.compatMode).toBe("CSS1Compat");
});

test("two quick moves open one window with both panels", async () => {
    await Promise.all([moveToSecondWindow(store, "database"), moveToSecondWindow(store, "coach")]);
    expect(open).toHaveBeenCalledTimes(1);
    expect(areas().toSorted()).toEqual(["coach", "database"]);
});

test("without a window nothing moves", async () => {
    open.mockReturnValue(null);
    expect(await moveToSecondWindow(store, "database")).toBe(false);
    expect(layout()).toBeNull();
    expect(areas()).toEqual([]);
});

test("the last returned panel takes the window with it", async () => {
    await moveToSecondWindow(store, "database");
    await moveToSecondWindow(store, "coach");
    returnFromSecondWindow(store, "database");
    expect(areas()).toEqual(["coach"]);
    expect(native.closeSecondWindow).not.toHaveBeenCalled();
    returnFromSecondWindow(store, "coach");
    expect(areas()).toEqual([]);
    expect(layout()).toBeNull();
    expect(native.closeSecondWindow).toHaveBeenCalledTimes(1);
});

test("the user's close returns every panel for good", async () => {
    await moveToSecondWindow(store, "database");
    secondWindowClosedByUser(store);
    expect(areas()).toEqual([]);
    expect(layout()).toBeNull();
});

test("a window that ends unreported returns the panels and keeps the layout", async () => {
    await moveToSecondWindow(store, "database");
    closed = true;
    await vi.waitFor(() => expect(areas()).toEqual([]));
    expect(layout()).toBe("database");
});

test("a start reopens the kept layout", async () => {
    keep("database");
    expect(areas()).toEqual([]);
    await restoreSecondWindow(store);
    expect(areas()).toEqual(["database"]);
});

test.each([
    ["its screen is gone", () => native.secondWindowScreenConnected.mockResolvedValueOnce(false)],
    [
        "its screen is unknown to the system",
        () => native.secondWindowScreenConnected.mockRejectedValueOnce(new Error("no screens")),
    ],
    ["no window opens", () => open.mockReturnValue(null)],
])("a start leaves the panels in the main window when %s", async (_why, arrange) => {
    store.set(secondWindowStateAtom, {
        version: 1,
        layout: "database",
        screen: { name: "Dell", count: 1 },
    });
    arrange();
    await restoreSecondWindow(store);
    expect(areas()).toEqual([]);
    expect(layout()).toBe("database");
});

test("a panel moved after a start without the window opens it with the kept ones", async () => {
    keep("database");
    await moveToSecondWindow(store, "coach");
    expect(areas()).toEqual(["database", "coach"]);
});

test("only a panel that is there brings the window to the front", async () => {
    keep("database");
    expect(revealInSecondWindow(store, "database")).toBe(false);
    await restoreSecondWindow(store);
    expect(revealInSecondWindow(store, "coach")).toBe(false);
    expect(native.focusSecondWindow).not.toHaveBeenCalled();
    expect(revealInSecondWindow(store, "database")).toBe(true);
    expect(native.focusSecondWindow).toHaveBeenCalledTimes(1);
});

test("a window that closes while its styles load moves nothing, for either of two moves", async () => {
    const sheet = document.createElement("link");
    sheet.rel = "stylesheet";
    sheet.href = "/never-answers.css";
    document.head.append(sheet);
    try {
        const first = moveToSecondWindow(store, "database");
        await vi.waitFor(() => expect(frame.contentDocument!.querySelector("link")).not.toBeNull());
        const next = moveToSecondWindow(store, "coach");
        closed = true;
        frame.contentDocument!.querySelector("link")!.dispatchEvent(new Event("load"));
        secondWindowClosedByUser(store);
        expect(await Promise.all([first, next])).toEqual([false, false]);
        expect(layout()).toBeNull();
    } finally {
        sheet.remove();
    }
});

test("a window closed before its document settles is no window", async () => {
    closed = true;
    expect(await moveToSecondWindow(store, "database")).toBe(false);
    expect(native.closeSecondWindow).toHaveBeenCalledTimes(1);
    expect(layout()).toBeNull();
});

test.each([
    ["no JSON", "{"],
    ["an unknown area", JSON.stringify({ version: 1, layout: "left", screen: null })],
    ["another version", JSON.stringify({ version: 2, layout: "database", screen: null })],
    [
        "an area twice",
        JSON.stringify({
            version: 1,
            layout: { direction: "row", first: "coach", second: "coach" },
            screen: null,
        }),
    ],
])("a stored value with %s reads as no second window", async (_what, stored) => {
    localStorage.setItem("second-window", stored);
    vi.resetModules();
    const { secondWindowStateAtom: fresh } = await import("@/state/secondWindow");
    expect(createStore().get(fresh).layout).toBeNull();
});
