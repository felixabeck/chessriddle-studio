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

// Filled by whoever shows database rows a drag can reach (the Library page, a database page's drop
// panel): each registers its rows and removes them again on unmount, so the registry holds at most
// one entry per shown database row.
const targets = new Map<string, DatabaseDropTarget>();

export function registerDatabaseDropTargets(entries: readonly DatabaseDropTarget[]): () => void {
    for (const entry of entries) targets.set(entry.key, entry);
    return () => {
        for (const entry of entries)
            if (targets.get(entry.key) === entry) targets.delete(entry.key);
    };
}

/**
 * The registered database row under a point in CSS pixels of `page`'s viewport, whether or not it
 * can take games now.
 */
export function databaseRowAt(
    x: number,
    y: number,
    page: Document = document,
): DatabaseDropHit | null {
    const element = page.elementFromPoint(x, y)?.closest<HTMLElement>(DATABASE_DROP_SELECTOR);
    const target = element && targets.get(element.dataset.databaseDrop!);
    return target ? { ...target, element } : null;
}

/** The database row under a point that takes `payload`. */
export function databaseDropAt(
    payload: LibraryDragPayload,
    x: number,
    y: number,
    page: Document = document,
): { element: HTMLElement; target: DatabaseDropTarget } | null {
    const hit = databaseRowAt(x, y, page);
    if (!hit) return null;
    const { element, ...target } = hit;
    return libraryDropAction(payload, {
        kind: "database",
        key: target.key,
        eligible: target.eligible,
    })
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
    | { kind: "game" }
    /** Games selected in a database's game list; never dropped onto the database they came from. */
    | { kind: "databaseGames"; sourceKey: string }
    /** A database of the Databases tree; `parentKey` is its folder, `null` in the root. */
    | { kind: "database"; key: string; parentKey: string | null }
    /** A folder of the Databases tree; `blockedKeys` are its own key and those of its subfolders. */
    | {
          kind: "databaseFolder";
          key: string;
          parentKey: string | null;
          blockedKeys: readonly string[];
      };

export type LibraryDropPlace =
    | { kind: "folder"; key: string }
    /** `key` is the database's `data-database-drop` key. */
    | { kind: "database"; key: string; eligible: boolean }
    /** A folder of the Databases tree. */
    | { kind: "databaseFolder"; key: string }
    /** The Databases root, reached through the Databases section heading. */
    | { kind: "databaseRoot" };

export type LibraryDropAction = "move" | "copyFile" | "copyGame" | "copyGames";

/** What releasing `payload` over `place` does. Only a place with an action is highlighted. */
export function libraryDropAction(
    payload: LibraryDragPayload,
    place: LibraryDropPlace | null,
): LibraryDropAction | null {
    if (!place) return null;
    const fromDatabaseTree = payload.kind === "database" || payload.kind === "databaseFolder";
    // Databases and PGN files live in different folders on disk: neither drops into the other.
    if (payload.kind === "databaseGames")
        return place.kind === "database" && place.eligible && place.key !== payload.sourceKey
            ? "copyGames"
            : null;
    if (place.kind === "folder")
        return payload.kind !== "game" && !fromDatabaseTree && payload.key !== place.key
            ? "move"
            : null;
    if (place.kind === "databaseFolder" || place.kind === "databaseRoot") {
        if (!fromDatabaseTree) return null;
        const target = place.kind === "databaseFolder" ? place.key : null;
        if (payload.parentKey === target) return null;
        if (
            payload.kind === "databaseFolder" &&
            target !== null &&
            payload.blockedKeys.includes(target)
        )
            return null;
        return "move";
    }
    if (fromDatabaseTree || !place.eligible) return null;
    if (payload.kind === "game") return "copyGame";
    return payload.kind === "file" && payload.canCopyToDatabase ? "copyFile" : null;
}
