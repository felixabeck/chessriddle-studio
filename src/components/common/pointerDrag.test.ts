import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { pointer } from "@/tests/pointer";
import { openSecondDocument } from "@/tests/secondDocument";
import { attachPointerDrag, type PointerDrag } from "./pointerDrag";

let root: HTMLDivElement;
let row: HTMLDivElement;
let detach: () => void;
let captured: number | undefined;
const calls = { activate: vi.fn(), move: vi.fn(), drop: vi.fn(), end: vi.fn() };
const start = vi.fn((_event: PointerEvent, source: Element): PointerDrag | null => {
    const preview = source.cloneNode(true) as HTMLElement;
    preview.dataset.preview = "";
    return { preview, ...calls };
});

const preview = () => document.querySelector<HTMLElement>("[data-preview]");

function begin() {
    pointer(row, "pointerdown", 10, 10);
    pointer(window, "pointermove", 20, 10);
}

function click(target: Element, type = "click", detail = 1) {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail });
    target.dispatchEvent(event);
    return event;
}

beforeEach(() => {
    vi.clearAllMocks();
    root = document.createElement("div");
    row = document.createElement("div");
    row.textContent = "Row";
    root.append(row);
    document.body.append(root);
    captured = undefined;
    root.setPointerCapture = (id) => {
        captured = id;
    };
    root.hasPointerCapture = (id) => captured === id;
    root.releasePointerCapture = () => {
        captured = undefined;
    };
    detach = attachPointerDrag(root, start);
});

afterEach(() => {
    detach();
    document.body.replaceChildren();
});

test("a pointer that stays below the activation distance is a click", () => {
    pointer(row, "pointerdown", 10, 10);
    pointer(window, "pointermove", 14, 13);
    expect(preview()).toBeNull();
    expect(captured).toBeUndefined();
    pointer(window, "pointerup", 14, 13);
    expect(calls.activate).not.toHaveBeenCalled();
    expect(calls.drop).not.toHaveBeenCalled();
    expect(calls.end).toHaveBeenCalledOnce();
    expect(click(row).defaultPrevented).toBe(false);
});

test("a drag shows an inert preview below and right of the pointer and drops once at the release", () => {
    begin();
    expect(captured).toBe(1);
    expect(preview()?.getAttribute("aria-hidden")).toBe("true");
    expect(preview()?.hasAttribute("inert")).toBe(true);
    // From the pointer at (20, 10), so the row under the pointer stays visible.
    expect(preview()?.style.left).toBe("32px");
    expect(preview()?.style.top).toBe("22px");
    // The grabbing cursor and the text-selection block hold for the whole drag.
    expect(document.body.className).not.toBe("");
    // The webview's own drag of the row's text or image would end the pointer drag.
    const native = new Event("dragstart", { bubbles: true, cancelable: true });
    row.dispatchEvent(native);
    expect(native.defaultPrevented).toBe(true);
    // The payload and preview do not depend on the source staying in the page.
    row.remove();
    pointer(window, "pointermove", 50, 60);
    expect(preview()?.style.left).toBe("62px");
    expect(preview()?.style.top).toBe("72px");
    expect(calls.move).toHaveBeenLastCalledWith(50, 60);
    pointer(window, "pointerup", 70, 80);
    expect(calls.drop).toHaveBeenCalledExactlyOnceWith(70, 80);
    expect(calls.end).toHaveBeenCalledOnce();
    expect(preview()).toBeNull();
    expect(captured).toBeUndefined();
    expect(document.body.className).toBe("");
    const idle = new Event("dragstart", { bubbles: true, cancelable: true });
    root.dispatchEvent(idle);
    expect(idle.defaultPrevented).toBe(false);
});

describe("click suppression", () => {
    test.each(["click", "dblclick"])("the %s that follows a drag reaches nobody", (type) => {
        const listener = vi.fn();
        row.addEventListener(type, listener);
        begin();
        pointer(window, "pointerup", 20, 10);
        expect(click(row, type).defaultPrevented).toBe(true);
        expect(listener).not.toHaveBeenCalled();
    });

    test("a keyboard activation and the next gesture's click pass", () => {
        begin();
        pointer(window, "pointerup", 20, 10);
        expect(click(row, "click", 0).defaultPrevented).toBe(false);
        pointer(row, "pointerdown", 10, 10);
        pointer(window, "pointerup", 10, 10);
        expect(click(row).defaultPrevented).toBe(false);
    });
});

test.each(["Escape", "pointercancel", "lostpointercapture", "blur", "detach"])(
    "%s ends the drag without a drop",
    (reason) => {
        begin();
        if (reason === "Escape")
            window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
        else if (reason === "blur") window.dispatchEvent(new Event("blur"));
        else if (reason === "detach") detach();
        else pointer(reason === "lostpointercapture" ? root : window, reason, 20, 10);
        expect(preview()).toBeNull();
        expect(captured).toBeUndefined();
        expect(calls.end).toHaveBeenCalledOnce();
        pointer(window, "pointermove", 50, 60);
        pointer(window, "pointerup", 50, 60);
        expect(calls.drop).not.toHaveBeenCalled();
        expect(calls.move).toHaveBeenCalledOnce();
    },
);

test("Escape reaches the drag past a focused element that stops its own key events", () => {
    row.addEventListener("keydown", (event) => event.stopPropagation());
    begin();
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(preview()).toBeNull();
});

test("a refused capture starts no drag", () => {
    root.setPointerCapture = () => {
        throw new DOMException("inactive", "NotFoundError");
    };
    begin();
    expect(preview()).toBeNull();
    expect(calls.activate).not.toHaveBeenCalled();
    expect(calls.end).toHaveBeenCalledOnce();
});

describe("edge scrolling", () => {
    let container: HTMLDivElement;
    let frames: Map<number, FrameRequestCallback>;
    let time: number;

    /** Runs the one pending frame, 16 ms after the last. */
    function frame() {
        const [[id, callback]] = [...frames];
        frames.delete(id);
        time += 16;
        callback(time);
    }

    beforeEach(() => {
        frames = new Map();
        time = 0;
        let next = 0;
        vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
            next += 1;
            frames.set(next, callback);
            return next;
        });
        vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
        container = document.createElement("div");
        // 400 px high from y = 500, in jsdom's 768 px window: only 500 to 768 can be reached.
        container.getBoundingClientRect = () =>
            DOMRect.fromRect({ x: 0, y: 500, width: 300, height: 400 });
        container.scrollTop = 100;
        detach();
        detach = attachPointerDrag(root, (event, source) => {
            const described = start(event, source);
            return described && { ...described, scrollContainer: container };
        });
        begin();
    });

    afterEach(() => vi.unstubAllGlobals());

    test.each([
        ["near the top edge", 20, 505, -1],
        ["near the bottom edge the window shows", 20, 760, 1],
        ["in the middle", 20, 630, 0],
        ["above the container", 20, 400, 0],
        ["beside it", 350, 505, 0],
    ])("a pointer resting %s scrolls every frame accordingly", (_label, x, y, direction) => {
        pointer(window, "pointermove", x, y);
        calls.move.mockClear();
        frame();
        const first = container.scrollTop;
        expect(Math.sign(first - 100)).toBe(direction);
        frame();
        expect(Math.sign(container.scrollTop - first)).toBe(direction);
        // The content moved under a still pointer, so the drag reads it again.
        expect(calls.move.mock.calls).toEqual([
            [x, y],
            [x, y],
        ]);
    });

    test("the frames end with the drag", () => {
        expect(frames.size).toBe(1);
        pointer(window, "pointerup", 20, 505);
        expect(frames.size).toBe(0);
    });
});

test.each([
    ["a secondary button", { button: 2 }],
    ["a non-primary pointer", { isPrimary: false }],
])("%s starts nothing", (_label, extra) => {
    pointer(row, "pointerdown", 10, 10, extra);
    expect(start).not.toHaveBeenCalled();
});

test("a press inside a button starts nothing", () => {
    const button = document.createElement("button");
    const icon = document.createElement("span");
    button.append(icon);
    row.append(button);
    pointer(icon, "pointerdown", 10, 10);
    expect(start).not.toHaveBeenCalled();
});

test("a button that is the row's drag surface starts the drag, a control inside it does not", () => {
    const card = document.createElement("button");
    card.dataset.dragSurface = "";
    const name = document.createElement("span");
    const control = document.createElement("button");
    card.append(name);
    row.append(card, control);
    pointer(control, "pointerdown", 10, 10);
    expect(start).not.toHaveBeenCalled();
    pointer(name, "pointerdown", 10, 10);
    expect(start).toHaveBeenCalledOnce();
});

test("a list in the second window drags its preview there", () => {
    const second = openSecondDocument();
    const list = second.page.createElement("div");
    const item = second.page.createElement("div");
    list.append(item);
    second.page.body.append(list);
    let held: number | undefined;
    list.setPointerCapture = (id) => {
        held = id;
    };
    list.hasPointerCapture = (id) => held === id;
    list.releasePointerCapture = () => undefined;
    const end = attachPointerDrag(list, start);
    try {
        pointer(item, "pointerdown", 10, 10);
        pointer(window, "pointermove", 20, 10);
        expect(second.page.querySelector("body > [data-preview]")).not.toBeNull();
        expect(preview()).toBeNull();
        pointer(window, "pointerup", 20, 10);
        expect(second.page.querySelector("[data-preview]")).toBeNull();
        expect(second.page.body.classList).toHaveLength(0);
    } finally {
        end();
        second.close();
    }
});
