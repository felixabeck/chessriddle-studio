import { capturePointer, releasePointerCaptureSafely } from "@/utils/pointerCapture";
import classes from "./pointerDrag.module.css";

const DRAG_ACTIVATION_DISTANCE_PX = 6;
// The preview hangs below and right of the pointer, so the row under it and its highlight stay visible.
const PREVIEW_POINTER_GAP_PX = 12;
const MAX_AUTOSCROLL_FRAME_MS = 32;
const INITIAL_AUTOSCROLL_FRAME_MS = 16;
const AUTOSCROLL_EDGE_PX = 40;
const AUTOSCROLL_EDGE_VIEWPORT_FRACTION = 0.25;
const MAX_AUTOSCROLL_SPEED_PX_PER_MS = 0.6;

/**
 * One drag, described at pointerdown. It holds its own payload and preview, so the source node may
 * unmount while the pointer moves.
 */
export type PointerDrag = {
    /** A positioned (`position: fixed`) copy of the source; the core places and removes it. */
    preview: HTMLElement;
    /**
     * Scrolls while the pointer of an active drag rests near its top or bottom edge. `move` then
     * runs every frame, because the content moves under a still pointer.
     */
    scrollContainer?: HTMLElement;
    /** The pointer crossed the activation distance; `start` only prepared the drag. */
    activate?: () => void;
    move: (x: number, y: number) => void;
    /** Release of an active drag. */
    drop: (x: number, y: number) => void;
    /** Runs once on every exit path, after `drop` when there was one. */
    end?: () => void;
};

/** One frame of edge scrolling, faster the closer the pointer is to the edge. */
function scrollAtEdge(container: HTMLElement, x: number, y: number, elapsed: number) {
    const bounds = container.getBoundingClientRect();
    // The edges the pointer can reach: a container may extend past the window.
    const top = Math.max(bounds.top, 0);
    const bottom = Math.min(
        bounds.bottom,
        container.ownerDocument.defaultView?.innerHeight ?? window.innerHeight,
    );
    const edge = Math.min(AUTOSCROLL_EDGE_PX, (bottom - top) * AUTOSCROLL_EDGE_VIEWPORT_FRACTION);
    if (x < bounds.left || x >= bounds.right || y < top || y >= bottom || edge <= 0) return;
    const velocity =
        y < top + edge
            ? -Math.min(1, (top + edge - y) / edge)
            : y > bottom - edge
              ? Math.min(1, (y - bottom + edge) / edge)
              : 0;
    container.scrollTop += velocity * elapsed * MAX_AUTOSCROLL_SPEED_PX_PER_MS;
}

/**
 * The pointer lifecycle of a drag that starts inside `root`: activation distance, capture, preview,
 * edge scrolling, cancellation by Escape, blur or a lost pointer, and no click or double click after
 * a drag.
 * Pointer events, because Tauri's native file drop blocks HTML5 drag and drop on Windows.
 */
export function attachPointerDrag(
    root: HTMLElement,
    start: (event: PointerEvent, target: Element) => PointerDrag | null,
): () => void {
    type Session = {
        pointerId: number;
        drag: PointerDrag;
        startX: number;
        startY: number;
        x: number;
        y: number;
        frame: number | undefined;
        lastFrame: number | undefined;
        active: boolean;
        listeners: AbortController;
    };
    // The second window's document when the list is shown there.
    const page = root.ownerDocument;
    let session: Session | undefined;
    let suppressClick = false;

    const finish = (release?: { x: number; y: number }) => {
        const previous = session;
        session = undefined;
        if (!previous) return;
        previous.listeners.abort();
        if (previous.frame !== undefined) cancelAnimationFrame(previous.frame);
        previous.drag.preview.remove();
        if (previous.active) page.body.classList.remove(classes.dragging);
        releasePointerCaptureSafely(root, previous.pointerId);
        try {
            if (release && previous.active) previous.drag.drop(release.x, release.y);
        } finally {
            previous.drag.end?.();
        }
    };
    const cancel = () => finish();

    const place = ({ drag, x, y }: Session) => {
        drag.preview.style.left = `${x + PREVIEW_POINTER_GAP_PX}px`;
        drag.preview.style.top = `${y + PREVIEW_POINTER_GAP_PX}px`;
    };

    const tick = (current: Session, container: HTMLElement, now: number) => {
        if (session !== current) return;
        const elapsed = Math.min(
            MAX_AUTOSCROLL_FRAME_MS,
            current.lastFrame === undefined ? INITIAL_AUTOSCROLL_FRAME_MS : now - current.lastFrame,
        );
        current.lastFrame = now;
        scrollAtEdge(container, current.x, current.y, elapsed);
        current.drag.move(current.x, current.y);
        current.frame = requestAnimationFrame((time) => tick(current, container, time));
    };

    const down = (event: PointerEvent) => {
        if (session || event.button !== 0 || !event.isPrimary) return;
        suppressClick = false;
        const target = event.target;
        if (!(target instanceof Element)) return;
        // A control's press is its own; only a button that is the row itself (a card that
        // selects the row) may start a drag, and it says so with `data-drag-surface`.
        const control = target.closest("button");
        if (control && !control.hasAttribute("data-drag-surface")) return;
        const drag = start(event, target);
        if (!drag) return;
        drag.preview.setAttribute("aria-hidden", "true");
        drag.preview.setAttribute("inert", "");
        const current: Session = {
            pointerId: event.pointerId,
            drag,
            startX: event.clientX,
            startY: event.clientY,
            x: event.clientX,
            y: event.clientY,
            frame: undefined,
            lastFrame: undefined,
            active: false,
            listeners: new AbortController(),
        };
        session = current;
        const options = { signal: current.listeners.signal };
        window.addEventListener(
            "pointermove",
            (next) => {
                if (next.pointerId !== current.pointerId) return;
                const { clientX: x, clientY: y } = next;
                current.x = x;
                current.y = y;
                if (!current.active) {
                    if (
                        Math.hypot(x - current.startX, y - current.startY) <
                        DRAG_ACTIVATION_DISTANCE_PX
                    )
                        return;
                    if (!capturePointer(root, current.pointerId)) {
                        cancel();
                        return;
                    }
                    current.active = true;
                    suppressClick = true;
                    page.body.classList.add(classes.dragging);
                    page.getSelection()?.removeAllRanges();
                    page.body.append(drag.preview);
                    drag.activate?.();
                    const container = drag.scrollContainer;
                    if (container)
                        current.frame = requestAnimationFrame((time) =>
                            tick(current, container, time),
                        );
                }
                next.preventDefault();
                place(current);
                drag.move(x, y);
            },
            { ...options, passive: false },
        );
        window.addEventListener(
            "pointerup",
            (next) => {
                if (next.pointerId === current.pointerId)
                    finish({ x: next.clientX, y: next.clientY });
            },
            options,
        );
        window.addEventListener(
            "pointercancel",
            (next) => {
                if (next.pointerId === current.pointerId) cancel();
            },
            options,
        );
        root.addEventListener(
            "lostpointercapture",
            (next) => {
                if (next.pointerId === current.pointerId) cancel();
            },
            options,
        );
        window.addEventListener("blur", cancel, options);
        // Capture phase: a focused row may stop its own key events from reaching the window.
        window.addEventListener(
            "keydown",
            (next) => {
                if (next.key === "Escape") {
                    next.preventDefault();
                    cancel();
                }
            },
            { ...options, capture: true },
        );
    };
    const click = (event: MouseEvent) => {
        if (!suppressClick || event.detail === 0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
    };
    const nativeDrag = (event: DragEvent) => {
        if (session) event.preventDefault();
    };
    root.addEventListener("pointerdown", down);
    root.addEventListener("click", click, true);
    root.addEventListener("dblclick", click, true);
    root.addEventListener("dragstart", nativeDrag);
    return () => {
        cancel();
        root.removeEventListener("pointerdown", down);
        root.removeEventListener("click", click, true);
        root.removeEventListener("dblclick", click, true);
        root.removeEventListener("dragstart", nativeDrag);
    };
}
