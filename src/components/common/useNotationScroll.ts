import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { useCallback, useEffect, useRef, useState } from "react";
import type { TreeStore } from "@/state/store/tree";
import type { TreeNode } from "@/utils/treeReducer";
import { movePathKey, notationRowFor, type NotationRow, type NotationRows } from "./notationRows";

// Bound the frames spent waiting for React to mount a row after its offset scroll.
const NOTATION_REVEAL_MAX_ATTEMPTS = 10;
const NOTATION_INDEX_SCROLL_MAX_ATTEMPTS = 10;
// Consecutive checks with an unchanged list height before a matching target counts as settled.
const NOTATION_INDEX_SCROLL_STABLE_CHECKS = 3;
// Sub-pixel differences come from fractional layout and need no further scroll.
const NOTATION_INDEX_SCROLL_TOLERANCE_PX = 1;
// Input in the list that ends any of its scroll loops (see endOnUserInput): the user is taking the
// list over. Keys are not among them: a key that moves the cursor runs the scroll effect again,
// and one that moves nothing must not leave a page turn or a centring part-way (sheet row 68).
const NOTATION_USER_INPUT_EVENTS = ["wheel", "pointerdown", "touchstart"] as const;
// The virtualizer's row estimate; the follow margin is expressed in these rows.
const NOTATION_ROW_ESTIMATE_PX = 32;
// Stepping through moves keeps the list still until the current move is about three rows from an
// edge, then turns the page so it sits that far from the other edge.
const NOTATION_FOLLOW_MARGIN_PX = 3 * NOTATION_ROW_ESTIMATE_PX;
// Each margin takes at most a quarter of a short panel, so at least half of it stays a still band.
const NOTATION_FOLLOW_MARGIN_PANEL_DIVISOR = 4;
const NOTATION_PAGE_TURN_MS = 150;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

type NotationStep = "forward" | "backward" | "jump";

function prefersReducedMotion(): boolean {
    return (
        typeof window.matchMedia === "function" && window.matchMedia(REDUCED_MOTION_QUERY).matches
    );
}

/** Whether bounds in scroll-content coordinates lie wholly inside a viewport at `top` and `height`. */
function wholeInView(
    bounds: { top: number; bottom: number },
    top: number,
    height: number,
): boolean {
    return bounds.top >= top && bounds.bottom <= top + height;
}

/** The current cell's bounds in scroll-content coordinates, or null when it is not rendered. */
function currentCellBounds(viewport: HTMLDivElement): { top: number; bottom: number } | null {
    const cell = viewport.querySelector<HTMLElement>('[data-notation-current="true"]');
    if (!cell) return null;
    const top = viewportTop(viewport);
    const bounds = cell.getBoundingClientRect();
    return {
        top: bounds.top - top + viewport.scrollTop,
        bottom: bounds.bottom - top + viewport.scrollTop,
    };
}

/**
 * Keeps the current move visible on a cursor move inside an unchanged list: a one-ply step turns
 * the page only when the move reaches the margin in its direction of travel, a jump to a visible
 * move or a click on one does not scroll. Returns undefined when the caller's centre/reveal path
 * should decide instead (row not mounted or taller than the viewport, current cell not rendered,
 * or a jump to a move outside the viewport); otherwise the effect cleanup.
 */
function followNotationMove({
    virtualizer,
    viewport,
    rowIndex,
    step,
    clicked,
    interruptedTarget,
    onInterrupt,
}: {
    virtualizer: Virtualizer<HTMLDivElement, Element>;
    viewport: HTMLDivElement;
    rowIndex: number;
    step: NotationStep;
    clicked: boolean;
    interruptedTarget: number | null;
    onInterrupt: (target: number) => void;
}): (() => void) | undefined {
    const height = viewport.clientHeight;
    const row = viewport.querySelector<HTMLElement>(`[data-index="${rowIndex}"]`);
    if (!row || row.getBoundingClientRect().height > height) return undefined;
    if (!viewport.querySelector('[data-notation-current="true"]')) return undefined;

    // Key repeat: finish the interrupted page turn first, so the board never runs ahead of the list.
    if (step !== "jump" && !clicked && interruptedTarget !== null) {
        virtualizer.scrollToOffset(interruptedTarget);
    }

    const top = viewport.scrollTop;
    const cell = currentCellBounds(viewport)!;
    const fullyVisible = wholeInView(cell, top, height);
    const noCleanup = () => {};

    if (clicked && fullyVisible) return noCleanup;
    if (step === "jump") return fullyVisible ? noCleanup : undefined;

    // A cell taller than the band shrinks the margin so the whole cell still fits.
    const marginFor = (viewportHeight: number, bounds: { top: number; bottom: number }) =>
        Math.max(
            0,
            Math.min(
                NOTATION_FOLLOW_MARGIN_PX,
                Math.floor(viewportHeight / NOTATION_FOLLOW_MARGIN_PANEL_DIVISOR),
                Math.floor((viewportHeight - (bounds.bottom - bounds.top)) / 2),
            ),
        );
    const margin = marginFor(height, cell);
    const turnsForward =
        step === "forward" && (cell.bottom > top + height - margin || cell.top < top);
    const turnsBackward =
        step === "backward" && (cell.top < top + margin || cell.bottom > top + height);
    if (!turnsForward && !turnsBackward) return noCleanup;

    // Rounding toward the cell keeps it inside the new band despite fractional text bounds. The
    // target is re-read from the cell on every frame: rows mounted by the turn are measured on the
    // way and move the cell, which a precomputed offset would overwrite. The height and its margin
    // are read again too: the header above the list can change the height during the turn.
    const targetFor = (bounds: { top: number; bottom: number }) => {
        const liveHeight = viewport.clientHeight;
        const liveMargin = marginFor(liveHeight, bounds);
        const target = turnsForward
            ? Math.floor(bounds.top - liveMargin)
            : Math.ceil(bounds.bottom - liveHeight + liveMargin);
        return Math.max(0, Math.min(target, viewport.scrollHeight - liveHeight));
    };
    let target = targetFor(cell);
    const distance = target - top;
    if (Math.abs(distance) < NOTATION_INDEX_SCROLL_TOLERANCE_PX) return noCleanup;
    const retarget = () => {
        const bounds = currentCellBounds(viewport);
        if (bounds) target = targetFor(bounds);
    };

    let cancelled = false;
    let finished = false;
    let frame: number;
    let settleChecks = 0;
    let stableChecks = 0;
    // The user's own input takes the list over: nothing continues, and no interrupted target is left
    // for the next step, which starts from where the user left the list.
    const stop = endOnUserInput(viewport, () => {
        cancelled = true;
        finished = true;
        cancelAnimationFrame(frame);
    });
    // After the turn, follow late measurements until the target has held still for a few frames.
    const settle = () => {
        if (cancelled) return;
        retarget();
        if (Math.abs(target - viewport.scrollTop) >= NOTATION_INDEX_SCROLL_TOLERANCE_PX) {
            virtualizer.scrollToOffset(target);
            stableChecks = 0;
        } else {
            stableChecks++;
        }
        if (
            ++settleChecks < NOTATION_INDEX_SCROLL_MAX_ATTEMPTS &&
            stableChecks < NOTATION_INDEX_SCROLL_STABLE_CHECKS
        ) {
            frame = requestAnimationFrame(settle);
        } else {
            stop();
        }
    };
    const finish = () => {
        finished = true;
        virtualizer.scrollToOffset(target);
        frame = requestAnimationFrame(settle);
    };

    if (prefersReducedMotion()) {
        finish();
    } else {
        let startTime: number | undefined;
        frame = requestAnimationFrame(function turnPage() {
            if (cancelled) return;
            const now = performance.now();
            startTime ??= now;
            const progress = Math.min(1, (now - startTime) / NOTATION_PAGE_TURN_MS);
            retarget();
            if (progress >= 1) {
                finish();
                return;
            }
            const eased = 1 - (1 - progress) ** 3;
            virtualizer.scrollToOffset(target - distance * (1 - eased));
            frame = requestAnimationFrame(turnPage);
        });
    }
    return () => {
        const interrupted = !finished;
        stop();
        if (interrupted) onInterrupt(target);
    };
}

export type ToggleAnchor = {
    type: "fold" | "line";
    /** The fold row's node, or the side line's first move. */
    node: TreeNode;
    /** The model the toggle was clicked in. */
    model: NotationRows;
    /** The row's top relative to the viewport's top edge. */
    top: number;
};

function toggleRowNode(row: NotationRow, type: ToggleAnchor["type"]): TreeNode | undefined {
    if (type === "fold") return row.type === "fold" ? row.node : undefined;
    return row.type === "moves" ? row.lineHead?.node : undefined;
}

function viewportTop(viewport: HTMLDivElement): number {
    return viewport.getBoundingClientRect().top + viewport.clientTop;
}

/**
 * Scrolls the list by the least amount that shows the whole cell, rounding the browser's fractional
 * text bounds toward visibility.
 */
function revealCell(
    virtualizer: Virtualizer<HTMLDivElement, Element>,
    viewport: HTMLDivElement,
    cell: Element,
): void {
    const bounds = cell.getBoundingClientRect();
    const top = viewportTop(viewport);
    const bottom = top + viewport.clientHeight;
    const delta =
        bounds.top < top ? bounds.top - top : bounds.bottom > bottom ? bounds.bottom - bottom : 0;
    if (!delta) return;
    const offset = viewport.scrollTop + delta;
    virtualizer.scrollToOffset(delta > 0 ? Math.ceil(offset) : Math.floor(offset));
}

/**
 * The list's scroll loops (a page turn and its settling, a toggled row's hold, a centring and its
 * verification, a tall row's reveal) move it for a few frames; the user's own scroll, click or
 * touch in the list ends such a loop, so it never pulls the list back from under the pointer. The listeners
 * sit on the scroll area that holds the viewport, so its scrollbars count too, and in the capture
 * phase, so a descendant that stops propagation still counts. Returns the function that ends it
 * and removes the listeners.
 */
function endOnUserInput(viewport: Element | null, end: () => void): () => void {
    // Mantine's ScrollArea root: the viewport and its scrollbars are its children.
    const area = viewport?.parentElement ?? viewport;
    const stop = () => {
        for (const type of NOTATION_USER_INPUT_EVENTS)
            area?.removeEventListener(type, stop, { capture: true });
        end();
    };
    for (const type of NOTATION_USER_INPUT_EVENTS)
        area?.addEventListener(type, stop, { capture: true, passive: true });
    return stop;
}

/**
 * Keeps the toggled row's top at `top` inside the viewport while the rows around it are measured:
 * rows above it did not change, so normally nothing scrolls; a row above that is measured anew
 * moves it, and the scroll offset takes the difference.
 */
export function holdToggledRow(
    virtualizer: Virtualizer<HTMLDivElement, Element>,
    viewport: HTMLDivElement,
    rowIndex: number,
    top: number,
): () => void {
    let cancelled = false;
    let frame = 0;
    let checks = 0;
    let stableChecks = 0;
    const stop = endOnUserInput(viewport, () => {
        cancelled = true;
        cancelAnimationFrame(frame);
    });
    const hold = () => {
        if (cancelled) return;
        const element = viewport.querySelector<HTMLElement>(`[data-index="${rowIndex}"]`);
        const current = element
            ? element.getBoundingClientRect().top - viewportTop(viewport)
            : (virtualizer.getOffsetForIndex(rowIndex, "start")?.[0] ?? viewport.scrollTop + top) -
              viewport.scrollTop;
        const delta = current - top;
        if (Math.abs(delta) >= NOTATION_INDEX_SCROLL_TOLERANCE_PX) {
            virtualizer.scrollToOffset(Math.max(0, viewport.scrollTop + delta));
            stableChecks = 0;
        } else {
            stableChecks += 1;
        }
        if (
            ++checks < NOTATION_INDEX_SCROLL_MAX_ATTEMPTS &&
            stableChecks < NOTATION_INDEX_SCROLL_STABLE_CHECKS
        ) {
            frame = requestAnimationFrame(hold);
        } else {
            stop();
        }
    };
    hold();
    return stop;
}

export function scrollNotationToIndex(
    virtualizer: Virtualizer<HTMLDivElement, Element>,
    index: number,
    align: "center" | "start",
): () => void {
    const offsetInfo = virtualizer.getOffsetForIndex(index, align);
    if (!offsetInfo) return () => {};
    const [offset, resolvedAlign] = offsetInfo;
    let cancelled = false;
    let frame: number;
    let attempts = 1;
    let measuredSize = virtualizer.getTotalSize();
    let stableChecks = 0;
    const stop = endOnUserInput(virtualizer.scrollElement, () => {
        cancelled = true;
        cancelAnimationFrame(frame);
    });

    const verify = () => {
        if (cancelled) return;
        if (attempts >= NOTATION_INDEX_SCROLL_MAX_ATTEMPTS) {
            stop();
            return;
        }
        // getTotalSize refreshes the virtualizer's measurements, which getOffsetForIndex reads as is.
        const totalSize = virtualizer.getTotalSize();
        const target = virtualizer.getOffsetForIndex(index, resolvedAlign);
        stableChecks = totalSize === measuredSize ? stableChecks + 1 : 0;
        measuredSize = totalSize;
        if (
            target &&
            Math.abs(target[0] - (virtualizer.scrollOffset ?? 0)) >=
                NOTATION_INDEX_SCROLL_TOLERANCE_PX
        ) {
            attempts++;
            virtualizer.scrollToOffset(target[0]);
            scheduleVerification();
        } else if (stableChecks < NOTATION_INDEX_SCROLL_STABLE_CHECKS) {
            // Rows can still be measured after the first check (a view switch makes them taller over
            // several frames on a slow machine), which moves a target that matches now. Keep checking
            // until the list's height has held still for a few checks.
            attempts++;
            scheduleVerification();
        } else {
            stop();
        }
    };
    const scheduleVerification = () => {
        frame = requestAnimationFrame(() => {
            if (cancelled) return;
            frame = requestAnimationFrame(verify);
        });
    };

    virtualizer.scrollToOffset(offset);
    scheduleVerification();
    return stop;
}

/**
 * The notation's row list: the virtualizer and everything that scrolls it.
 *
 * Returns plain values, never the virtualizer: it is one object for the life of the list, so in a
 * caller the React Compiler compiles, `getVirtualItems()` on it would be cached and the list would
 * stop following the scroll. The compiler skips this hook itself because of `useVirtualizer`.
 */
export function useNotationScroll({
    store,
    model,
    currentNode,
    positionKey,
    invisible,
    viewDeferred,
    view,
}: {
    store: TreeStore;
    model: NotationRows;
    currentNode: TreeNode;
    /** The cursor path's key (`movePathKey`), which a tree write that moves no cursor keeps equal. */
    positionKey: string;
    /** The moves are hidden: no rows are mounted. */
    invisible: boolean;
    /** A file install still shows the previous tree's rows. */
    viewDeferred: boolean;
    /**
     * Whatever else decides which rows are shown: a changed entry centres the current move. Always
     * the same number of entries, and none that a tree write or an engine score replaces.
     */
    view: readonly unknown[];
}) {
    const viewport = useRef<HTMLDivElement>(null);
    // Follow-scroll bookkeeping: the scroll effect reads and resets it on every run, and a model
    // rebuilt in between (a tree write that moved neither the cursor nor the view) refreshes it.
    const previousModel = useRef<NotationRows | null>(null);
    const previousNode = useRef<TreeNode | null>(null);
    // The cursor path when a click inside the notation began (set in the viewport's capture phase,
    // before the move cell navigates). The scroll effect consumes it for the navigation that click
    // caused. A click that navigated nowhere (the current move, a comment, a game reference that
    // stops propagation, empty space) is dropped by a task queued behind the click's dispatch: the
    // store updates synchronously inside the click, so an unchanged cursor path then proves the click
    // did not navigate, and the next key, button or wheel step never inherits it. The path, not the
    // node: an annotation written in between replaces the node without moving the cursor.
    const notationClickFrom = useRef<string | null>(null);
    const notationClickCheck = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const interruptedTarget = useRef<number | null>(null);
    // A heading or side-line toggle keeps its row where it was on screen: the toggled row and its
    // top inside the viewport, recorded before the toggle, consumed by the model change it causes.
    const toggleAnchor = useRef<ToggleAnchor | null>(null);
    // Each "Collapse all" click: the scroll effect puts the list at its top for it instead of
    // centring the current move's nearest visible row, and owns that scroll's cleanup.
    const [collapseAllRequest, setCollapseAllRequest] = useState(0);
    const handledCollapseAll = useRef(0);
    useEffect(() => () => clearTimeout(notationClickCheck.current), []);

    const rowVirtualizer = useVirtualizer({
        count: model.rows.length,
        estimateSize: () => NOTATION_ROW_ESTIMATE_PX,
        overscan: 8,
        getScrollElement: () => viewport.current,
    });

    const anchorToggledRow = useCallback(
        (type: ToggleAnchor["type"], node: TreeNode) => {
            const rowIndex = model.rows.findIndex((row) => toggleRowNode(row, type) === node);
            const scrollViewport = viewport.current;
            const element =
                rowIndex >= 0
                    ? scrollViewport?.querySelector<HTMLElement>(`[data-index="${rowIndex}"]`)
                    : null;
            if (!scrollViewport || !element) {
                toggleAnchor.current = null;
                return;
            }
            toggleAnchor.current = {
                type,
                node,
                model,
                top: element.getBoundingClientRect().top - viewportTop(scrollViewport),
            };
        },
        [model],
    );

    useEffect(() => {
        if (invisible || viewDeferred) {
            // No rows of this tree are mounted: the moves are hidden, or a file install shows the
            // previous tree's rows until it releases the view. Forget the last measured list so
            // revealing or the release centres the current move through the new-model path instead of
            // following from a position the list never showed.
            previousModel.current = null;
            previousNode.current = null;
            return undefined;
        }
        const lastModel = previousModel.current;
        const lastNode = previousNode.current;
        previousModel.current = model;
        previousNode.current = currentNode;
        const clicked = notationClickFrom.current !== null;
        notationClickFrom.current = null;
        const interrupted = interruptedTarget.current;
        interruptedTarget.current = null;
        const anchor = toggleAnchor.current;
        toggleAnchor.current = null;
        const collapsedAll = handledCollapseAll.current !== collapseAllRequest;
        handledCollapseAll.current = collapseAllRequest;

        // After "Collapse all" (a new model, or none when everything was folded already) the list
        // starts at its top; the cursor stays where it is.
        if (collapsedAll) return scrollNotationToIndex(rowVirtualizer, 0, "start");

        // The model a toggle built: the toggled row stays where it was, nothing centres or follows.
        if (
            anchor !== null &&
            anchor.model === lastModel &&
            lastModel !== model &&
            viewport.current
        ) {
            const rowIndex = model.rows.findIndex(
                (row) => toggleRowNode(row, anchor.type) === anchor.node,
            );
            if (rowIndex >= 0)
                return holdToggledRow(rowVirtualizer, viewport.current, rowIndex, anchor.top);
        }

        const listed = notationRowFor(model, currentNode);
        if (listed) {
            // `node` is the current move, or its nearest listed ancestor when a folded heading or a
            // folded side line hides the move itself (then `node !== currentNode` below).
            const { node, rowIndex } = listed;
            const scrollViewport = viewport.current;
            // Only a cursor move inside the list that was already measured follows; opening, restoring
            // and every view or filter change (a new model) centre below with settle verification.
            if (
                lastNode !== null &&
                lastModel === model &&
                node === currentNode &&
                scrollViewport &&
                scrollViewport.clientHeight > 0
            ) {
                const links = model.index.links;
                const step: NotationStep =
                    links.get(currentNode)?.parent === lastNode
                        ? "forward"
                        : links.get(lastNode)?.parent === currentNode
                          ? "backward"
                          : "jump";
                const cleanup = followNotationMove({
                    virtualizer: rowVirtualizer,
                    viewport: scrollViewport,
                    rowIndex,
                    step,
                    clicked,
                    interruptedTarget: interrupted,
                    onInterrupt: (target) => {
                        interruptedTarget.current = target;
                    },
                });
                if (cleanup) return cleanup;
            }
            if (node !== currentNode || !scrollViewport || scrollViewport.clientHeight === 0) {
                return scrollNotationToIndex(rowVirtualizer, rowIndex, "center");
            }

            const rowSelector = `[data-index="${rowIndex}"]`;
            const mountedRow = scrollViewport.querySelector<HTMLElement>(rowSelector);
            if (
                mountedRow &&
                mountedRow.getBoundingClientRect().height <= scrollViewport.clientHeight
            ) {
                return scrollNotationToIndex(rowVirtualizer, rowIndex, "center");
            }

            // The previous effect cleanup cancels the earlier selection's verification.
            // Mount the row without an index-scroll retry that could later recenter a tall row.
            if (!mountedRow) {
                const offset = rowVirtualizer.getOffsetForIndex(rowIndex, "start");
                if (!offset) return;
                rowVirtualizer.scrollToOffset(offset[0]);
            }

            let frame: number;
            let attempts = 0;
            let cancelled = false;
            let cancelIndexScroll: (() => void) | undefined;
            const stopReveal = endOnUserInput(scrollViewport, () => {
                cancelled = true;
                cancelAnimationFrame(frame);
            });
            const revealMove = () => {
                if (cancelled) return;
                const row = scrollViewport.querySelector<HTMLElement>(rowSelector);
                if (!row) {
                    if (++attempts < NOTATION_REVEAL_MAX_ATTEMPTS)
                        frame = requestAnimationFrame(revealMove);
                    else stopReveal();
                    return;
                }
                stopReveal();
                if (row.getBoundingClientRect().height <= scrollViewport.clientHeight) {
                    cancelIndexScroll = scrollNotationToIndex(rowVirtualizer, rowIndex, "center");
                    return;
                }
                const cell = row.querySelector<HTMLElement>('[data-notation-current="true"]');
                if (cell) revealCell(rowVirtualizer, scrollViewport, cell);
            };
            // Give the mounted row and ResizeObserver a frame to settle before reading geometry.
            frame = requestAnimationFrame(() => {
                if (cancelled) return;
                frame = requestAnimationFrame(revealMove);
            });
            return () => {
                stopReveal();
                cancelIndexScroll?.();
            };
        } else if (model.rows.length > 0) {
            return scrollNotationToIndex(rowVirtualizer, 0, "start");
        }
        return undefined;
        // Only a cursor move, a view change, hiding or revealing, "Collapse all", or a file install's
        // deferral and release run this effect. Any other tree write (a report's annotations, an
        // edit elsewhere) rebuilds the model with new node objects, but it
        // moves no list: a centring would pull the reader back from where they scrolled, and the
        // effect's cleanup would cut a page turn or centring short (row 71 of the feedback sheet).
        // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate, see above
    }, [positionKey, viewDeferred, rowVirtualizer, invisible, collapseAllRequest, ...view]);

    // The viewport's height changes after the scroll effect ran when the header above the list changes
    // (an opening name that loads, a name that wraps) or the panel is shown again. A current move that
    // was fully in view stays in view; one the player scrolled away from stays where they left it
    // (row 71). A viewport shown from a height of zero mounted at most a few rows around its offset,
    // usually not the current move's, so that move is centred by index, as the scroll effect does
    // for a zero height (sheet row 68).
    useEffect(() => {
        const element = viewport.current;
        if (!element || invisible || viewDeferred || typeof ResizeObserver === "undefined") {
            return undefined;
        }
        // Seeded now, so the observer's first record, at this height, changes nothing.
        let height = element.clientHeight;
        let cancelCentring: (() => void) | undefined;
        const observer = new ResizeObserver(() => {
            const previous = height;
            height = element.clientHeight;
            if (height === previous || height === 0) return;
            cancelCentring?.();
            cancelCentring = undefined;
            if (previous === 0) {
                const model = previousModel.current;
                const node = previousNode.current;
                const listed = model && node ? notationRowFor(model, node) : null;
                if (listed) {
                    cancelCentring = scrollNotationToIndex(
                        rowVirtualizer,
                        listed.rowIndex,
                        "center",
                    );
                }
                return;
            }
            const bounds = currentCellBounds(element);
            if (!bounds) return;
            const top = element.scrollTop;
            if (!wholeInView(bounds, top, previous) || wholeInView(bounds, top, height)) return;
            const cell = element.querySelector('[data-notation-current="true"]');
            if (cell) revealCell(rowVirtualizer, element, cell);
        });
        observer.observe(element);
        return () => {
            observer.disconnect();
            cancelCentring?.();
        };
    }, [invisible, viewDeferred, rowVirtualizer]);

    // A model rebuilt without a run of the scroll effect above replaces the node objects, so the
    // next cursor move compares against the current model and node, not stale ones. Hidden moves
    // and a deferred view keep the cleared bookkeeping, so revealing or the release still centres.
    useEffect(() => {
        if (invisible || viewDeferred || previousModel.current === null) return;
        previousModel.current = model;
        previousNode.current = currentNode;
    }, [model, currentNode, invisible, viewDeferred]);

    const onClickCapture = () => {
        const from = movePathKey(store.getState().position);
        notationClickFrom.current = from;
        clearTimeout(notationClickCheck.current);
        notationClickCheck.current = setTimeout(() => {
            if (
                notationClickFrom.current === from &&
                movePathKey(store.getState().position) === from
            ) {
                notationClickFrom.current = null;
            }
        });
    };

    /** Puts the list at its top once the rows of a "Collapse all" are built. */
    const requestCollapseAll = useCallback(
        () => setCollapseAllRequest((request) => request + 1),
        [],
    );

    return {
        viewport,
        virtualItems: rowVirtualizer.getVirtualItems(),
        totalSize: rowVirtualizer.getTotalSize(),
        measureElement: rowVirtualizer.measureElement,
        anchorToggledRow,
        requestCollapseAll,
        onClickCapture,
    };
}
