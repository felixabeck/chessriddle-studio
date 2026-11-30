import type { DatabaseHandle } from "@/bindings";

const DATABASE_DROP_SELECTOR = "[data-database-drop]";
const HIGHLIGHT_ATTRIBUTE = "data-drop-highlight";

/** A database row of the Library, or the progress row of a database being converted. */
export type DatabaseDropTarget = {
    /** The value of the row's `data-database-drop` attribute. */
    key: string;
    database: DatabaseHandle;
    title: string;
    /** Whether the database can take games now. */
    eligible: boolean;
};

export type DatabaseDropHit = DatabaseDropTarget & { element: HTMLElement };

// Owned by the Library page: it registers its rows and removes them again, so the registry is empty
// while the page is not shown and holds at most one entry per listed database.
const targets = new Map<string, DatabaseDropTarget>();

export function registerDatabaseDropTargets(entries: readonly DatabaseDropTarget[]): () => void {
    for (const entry of entries) targets.set(entry.key, entry);
    return () => {
        for (const entry of entries)
            if (targets.get(entry.key) === entry) targets.delete(entry.key);
    };
}

/**
 * The registered database row under a point in CSS pixels of the viewport, whether or not it can
 * take games now.
 */
export function databaseRowAt(x: number, y: number): DatabaseDropHit | null {
    const element = document.elementFromPoint(x, y)?.closest<HTMLElement>(DATABASE_DROP_SELECTOR);
    const target = element && targets.get(element.dataset.databaseDrop!);
    return target ? { ...target, element } : null;
}

/** The database row under a point that takes `payload`. */
export function databaseDropAt(
    payload: LibraryDragPayload,
    x: number,
    y: number,
): { element: HTMLElement; target: DatabaseDropTarget } | null {
    const hit = databaseRowAt(x, y);
    if (!hit) return null;
    const { element, ...target } = hit;
    return libraryDropAction(payload, { kind: "database", eligible: target.eligible })
        ? { element, target }
        : null;
}

let highlighted: Element | null = null;

/** Marks the one row a drag would drop onto, or none. */
export function setDropHighlight(element: Element | null): void {
    if (highlighted !== element) highlighted?.removeAttribute(HIGHLIGHT_ATTRIBUTE);
    element?.setAttribute(HIGHLIGHT_ATTRIBUTE, "");
    highlighted = element;
}

export type LibraryDragPayload =
    | { kind: "directory"; key: string }
    /** `canCopyToDatabase` is false for a linked collection source, which cannot be imported. */
    | { kind: "file"; key: string; canCopyToDatabase: boolean }
    /** One line row of a PGN file. Section headings carry no game. */
    | { kind: "game" };

export type LibraryDropPlace =
    | { kind: "folder"; key: string }
    | { kind: "database"; eligible: boolean };

export type LibraryDropAction = "move" | "copyFile" | "copyGame";

/** What releasing `payload` over `place` does. Only a place with an action is highlighted. */
export function libraryDropAction(
    payload: LibraryDragPayload,
    place: LibraryDropPlace | null,
): LibraryDropAction | null {
    if (!place) return null;
    if (place.kind === "folder")
        return payload.kind !== "game" && payload.key !== place.key ? "move" : null;
    if (!place.eligible) return null;
    if (payload.kind === "game") return "copyGame";
    return payload.kind === "file" && payload.canCopyToDatabase ? "copyFile" : null;
}
