import type { createStore } from "jotai";
import { createAreaTarget } from "@/components/tabs/areaTargets";
import { normalizeError, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
    addWindowArea,
    secondWindowStateAtom,
    secondWindowViewAtom,
    type SecondWindowView,
    type WindowAreaId,
    type WindowLayout,
} from "@/state/secondWindow";
import { removeLeaf } from "@/state/boardArrangement";
import { attachRealm } from "./attach";
import { focusSecondWindow } from "./reveal";
import { mirrorAppStyles } from "./styles";

type Store = ReturnType<typeof createStore>;

const WINDOW_NAME = "second-window";
const SETTLE_INTERVAL_MS = 50;
const SETTLE_ATTEMPTS = 100;
/** How often the window is checked for an end or a new document that nothing reported. */
const WATCH_INTERVAL_MS = 250;

type OpenWindow = { view: Window; end: () => void };

let current: OpenWindow | null = null;
let opening: Promise<boolean> | null = null;

const pause = (milliseconds: number) =>
    new Promise<void>((resolve) => window.setTimeout(resolve, milliseconds));

/** The first document of a new window can be replaced by the page it loads; waits for the last. */
async function settledDocument(view: Window): Promise<Document | null> {
    let seen: Document | null = null;
    for (let attempt = 0; attempt < SETTLE_ATTEMPTS; attempt += 1) {
        await pause(SETTLE_INTERVAL_MS);
        if (view.closed) return null;
        const found = view.document;
        if (found === seen && found.readyState === "complete" && found.body) return found;
        seen = found;
    }
    return null;
}

/**
 * A blank page has no doctype and would lay out in quirks mode, where for one a table does not
 * inherit the text size. Rewriting it in place keeps the window, its origin and its document.
 */
function ensureStandardsMode(page: Document): void {
    if (page.compatMode === "CSS1Compat") return;
    page.open();
    page.write("<!doctype html><html><head></head><body></body></html>");
    page.close();
}

type Connection = { ready: Promise<void>; end: () => void };

/** Connects the window's present document to the app; panels are drawn there once it is ready. */
function connect(store: Store, view: Window): Connection {
    const target = view.document;
    ensureStandardsMode(target);
    const styles = mirrorAppStyles(target);
    const endRealm = attachRealm(view);
    const root = target.createElement("div");
    root.dataset.secondWindowRoot = "";
    const portalRoot = target.createElement("div");
    target.body.replaceChildren(root, portalRoot);
    const slots = new Map<WindowAreaId, HTMLDivElement>();
    const published: SecondWindowView = {
        window: view,
        root,
        portalRoot,
        slot: (area) => {
            let slot = slots.get(area);
            if (!slot) {
                slot = createAreaTarget(area, target);
                slots.set(area, slot);
            }
            return slot;
        },
    };
    let ended = false;
    return {
        ready: styles.ready.then(() => {
            if (!ended) store.set(secondWindowViewAtom, published);
        }),
        end: () => {
            ended = true;
            store.set(secondWindowViewAtom, (shown) => (shown === published ? null : shown));
            endRealm();
            styles.end();
        },
    };
}

async function open(store: Store): Promise<boolean> {
    const view = window.open("about:blank", WINDOW_NAME, "popup");
    if (!view) return false;
    if (!(await settledDocument(view))) {
        await closeNativeWindow();
        return false;
    }
    let connected = view.document;
    let connection = connect(store, view);
    const watch = window.setInterval(() => {
        if (view.closed) {
            endCurrent();
        } else if (view.document !== connected && view.document.body) {
            connection.end();
            connected = view.document;
            connection = connect(store, view);
        }
    }, WATCH_INTERVAL_MS);
    const opened: OpenWindow = {
        view,
        end: () => {
            window.clearInterval(watch);
            connection.end();
        },
    };
    current = opened;
    await connection.ready;
    // The window can be closed while its styles load.
    return current === opened;
}

/** Takes the panels out of the window; the board shows them again at their places. */
function endCurrent(): void {
    const ended = current;
    current = null;
    ended?.end();
}

async function closeNativeWindow(): Promise<void> {
    try {
        await tauri.closeSecondWindow();
    } catch (error) {
        warnSafely(`The second window could not be closed: ${normalizeError(error).message}`);
    }
}

/** Opens the window unless it is open. False when the system gave none. */
function ensureOpen(store: Store): Promise<boolean> {
    // An opening in progress answers first: its window can still end before it is ready.
    if (current && !opening) return Promise.resolve(true);
    opening ??= open(store).finally(() => {
        opening = null;
    });
    return opening;
}

/** Shows `area` in the second window. False, with nothing changed, when no window opened. */
export async function moveToSecondWindow(store: Store, area: WindowAreaId): Promise<boolean> {
    const wasOpen = current !== null;
    if (!(await ensureOpen(store))) return false;
    store.set(secondWindowStateAtom, (state) => ({
        ...state,
        // A layout kept from a run whose window did not come back opens with it.
        layout: addWindowArea(state.layout, area),
    }));
    if (wasOpen) focusSecondWindow();
    return true;
}

/** Brings `area` back to its place in the main window; the last area takes the window with it. */
export function returnFromSecondWindow(store: Store, area: WindowAreaId): void {
    const { layout } = store.get(secondWindowStateAtom);
    replaceWindowLayout(store, layout && removeLeaf<WindowAreaId>(layout, area));
}

/** Shows `layout` in the window from now on; without one the window closes. */
export function replaceWindowLayout(store: Store, layout: WindowLayout | null): void {
    const closes = layout === null && current !== null;
    if (closes) endCurrent();
    store.set(secondWindowStateAtom, (state) => ({ ...state, layout }));
    if (closes) void closeNativeWindow();
}

/** The user closed the window: everything in it returns, and the next start has none. */
export function secondWindowClosedByUser(store: Store): void {
    endCurrent();
    store.set(secondWindowStateAtom, (state) => ({ ...state, layout: null }));
}

/**
 * Reopens the window of the last run. When its screen is gone, or no window opens, the panels stay
 * in the main window for this run, and the layout waits for the next one.
 */
export async function restoreSecondWindow(store: Store): Promise<void> {
    const { layout, screen } = store.get(secondWindowStateAtom);
    if (layout === null || current) return;
    try {
        if (screen && !(await tauri.secondWindowScreenConnected(screen))) return;
        if (!(await ensureOpen(store))) warnSafely("The second window could not be reopened");
    } catch (error) {
        warnSafely(`The second window was not reopened: ${normalizeError(error).message}`);
    }
}
