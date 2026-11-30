import type { PgnLineMove } from "@/bindings";
import { attachPointerDrag, type PointerDrag } from "@/components/common/pointerDrag";
import {
    databaseDropAt,
    setDropHighlight,
    type DatabaseDropTarget,
} from "@/components/library/dropTargets";
import type { GameSelectorRow } from "./GameSelector";
import classes from "./GameSelector.module.css";

type ListSnapshot = {
    rows: ReadonlyMap<number, GameSelectorRow>;
    total: number;
    available: boolean;
};

export function allowedLineDrop(movement: PgnLineMove, { rows, total }: ListSnapshot): boolean {
    const { kind, source, before, belowHeading } = movement;
    if (source < 0 || source >= total || before < 0 || before > total) return false;
    if (!rows.get(source)?.identity) return false;
    const destination = rows.get(before);
    if (before < total && !destination?.identity) return false;
    if (belowHeading && destination?.section === undefined) return false;
    if (kind === "section") {
        return (
            rows.get(source)?.section !== undefined &&
            !belowHeading &&
            before !== source &&
            (before === total || destination?.section !== undefined)
        );
    }
    return true;
}

/** The row of a list a game was dragged from, as it was loaded when the drag began. */
export type DraggedLine = { index: number; stamp: string; revision: string };

/**
 * Line dragging in a game list: `reorder` moves lines and sections inside the list, `copy` takes one
 * line to a database row elsewhere on the page. A release does at most one of the two.
 */
export function attachLineDragController({
    list,
    viewport,
    snapshot,
    reorder,
    copy,
}: {
    list: HTMLElement;
    viewport: HTMLElement;
    snapshot: () => ListSnapshot;
    reorder?: (movement: PgnLineMove, revision: string) => void;
    copy?: (line: DraggedLine, database: DatabaseDropTarget) => void;
}): () => void {
    const start = (event: PointerEvent, target: Element): PointerDrag | null => {
        const part = target.closest<HTMLElement>("[data-line-part]");
        const slot = part?.closest<HTMLElement>("[data-line-index]");
        const state = snapshot();
        if (!part || !slot || !list.contains(slot) || !state.available) return null;
        const source = Number(slot.dataset.lineIndex);
        const identity = state.rows.get(source)?.identity;
        if (!identity) return null;
        const kind = part.dataset.linePart === "section" ? "section" : "line";
        // A section heading carries no game, so only reordering can move it.
        const copies = !!copy && kind === "line";
        if (!reorder && !copies) return null;

        const bounds = part.getBoundingClientRect();
        const rowBounds = slot
            .querySelector<HTMLElement>('[data-line-part="line"]')!
            .getBoundingClientRect();
        const preview = part.cloneNode(true) as HTMLElement;
        preview.classList.add(classes.dragPreview);
        preview.dataset.lineDragPreview = "";
        preview.removeAttribute("role");
        preview.removeAttribute("tabindex");
        Object.assign(preview.style, {
            width: `${rowBounds.width}px`,
            height: `${rowBounds.height}px`,
        });
        const marker = document.createElement("div");
        marker.className = classes.dropMarker;
        marker.dataset.lineDropMarker = "";
        marker.setAttribute("aria-hidden", "true");
        marker.hidden = true;

        const movement: PgnLineMove = { kind, source, before: source, belowHeading: false };
        let x = event.clientX;
        let y = event.clientY;
        let destination: PgnLineMove | undefined;
        let database: ReturnType<typeof databaseDropAt> = null;

        const reorderAt = (): PgnLineMove | undefined => {
            const viewportBounds = viewport.getBoundingClientRect();
            if (
                x < viewportBounds.left ||
                x >= viewportBounds.right ||
                y < viewportBounds.top ||
                y >= viewportBounds.bottom
            )
                return;
            const hit = document.elementFromPoint(x, y);
            if (!hit || !viewport.contains(hit)) return;
            const hovered = hit.closest<HTMLElement>("[data-line-index]");
            const current = snapshot();
            if (!current.available) return;
            let before: number;
            let belowHeading = false;
            let top: number;
            if (hovered && list.contains(hovered)) {
                const index = Number(hovered.dataset.lineIndex);
                if (!current.rows.get(index)?.identity) return;
                const hoveredLine = hovered
                    .querySelector<HTMLElement>('[data-line-part="line"]')!
                    .getBoundingClientRect();
                const hoveredBounds = hovered.getBoundingClientRect();
                if (y < hoveredLine.top) {
                    before = index;
                    belowHeading = y >= (hoveredBounds.top + hoveredLine.top) / 2;
                    top = belowHeading ? hoveredLine.top : hoveredBounds.top;
                } else if (y < hoveredLine.top + hoveredLine.height / 2) {
                    before = index;
                    belowHeading = current.rows.get(index)?.section !== undefined;
                    top = hoveredLine.top;
                } else {
                    before = index + 1;
                    top = hoveredLine.bottom;
                }
            } else {
                const last = list.querySelector<HTMLElement>(
                    `[data-line-index="${current.total - 1}"]`,
                );
                if (!last || y < last.getBoundingClientRect().bottom) return;
                before = current.total;
                top = last.getBoundingClientRect().bottom;
            }
            const candidate = { ...movement, before, belowHeading };
            if (!allowedLineDrop(candidate, current)) return;
            Object.assign(marker.style, {
                left: `${viewportBounds.left}px`,
                top: `${top - 1}px`,
                width: `${viewportBounds.width}px`,
            });
            marker.dataset.before = String(before);
            marker.dataset.belowHeading = String(belowHeading);
            return candidate;
        };
        const update = (nextX: number, nextY: number) => {
            x = nextX;
            y = nextY;
            destination = reorder ? reorderAt() : undefined;
            marker.hidden = !destination;
            database = !destination && copies ? databaseDropAt({ kind: "game" }, x, y) : null;
            setDropHighlight(database?.element ?? null);
        };

        return {
            preview,
            offsetX: event.clientX - bounds.left,
            offsetY: event.clientY - bounds.top,
            // Only a list that can reorder has a reason to scroll to places inside it.
            scrollContainer: reorder ? viewport : undefined,
            begin: () => {
                if (reorder) document.body.append(marker);
            },
            move: update,
            drop: (nextX, nextY) => {
                update(nextX, nextY);
                if (destination) reorder?.(destination, identity.revision);
                else if (database) copy?.({ index: source, ...identity }, database.target);
            },
            end: () => {
                marker.remove();
                setDropHighlight(null);
            },
        };
    };
    return attachPointerDrag(list, start);
}
