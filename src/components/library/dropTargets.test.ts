import { afterEach, expect, test } from "vitest";
import { stubElementFromPoint } from "@/tests/pointer";
import {
    databaseDropAt,
    databaseRowAt,
    libraryDropAction,
    registerDatabaseDropTargets,
    setDropHighlight,
    type DatabaseDropTarget,
    type LibraryDragPayload,
    type LibraryDropPlace,
} from "./dropTargets";

const payloads = {
    directory: { kind: "directory", key: "directory:a" },
    file: { kind: "file", key: "file:a", canCopyToDatabase: true },
    "linked collection source": { kind: "file", key: "file:a", canCopyToDatabase: false },
    game: { kind: "game" },
} satisfies Record<string, LibraryDragPayload>;

const places = {
    "another folder": { kind: "folder", key: "directory:b" },
    "an eligible database": { kind: "database", eligible: true },
    "an ineligible database": { kind: "database", eligible: false },
    "anything else": null,
} satisfies Record<string, LibraryDropPlace | null>;

test.each([
    ["directory", "another folder", "move"],
    ["directory", "an eligible database", null],
    ["directory", "an ineligible database", null],
    ["directory", "anything else", null],
    ["file", "another folder", "move"],
    ["file", "an eligible database", "copyFile"],
    ["file", "an ineligible database", null],
    ["file", "anything else", null],
    ["linked collection source", "another folder", "move"],
    ["linked collection source", "an eligible database", null],
    ["game", "another folder", null],
    ["game", "an eligible database", "copyGame"],
    ["game", "an ineligible database", null],
    ["game", "anything else", null],
] as const)("a %s released on %s does %s", (payload, place, action) => {
    expect(libraryDropAction(payloads[payload], places[place])).toBe(action);
});

test("a folder is not dropped onto itself", () => {
    expect(
        libraryDropAction(payloads.directory, { kind: "folder", key: "directory:a" }),
    ).toBeNull();
});

let restore: (() => void) | undefined;
afterEach(() => {
    restore?.();
    setDropHighlight(null);
    document.body.replaceChildren();
});

const target: DatabaseDropTarget = {
    key: "db",
    database: { id: { id: "db" }, kind: "database" },
    title: "Games",
    eligible: true,
};

test("the hit test finds a registered row from any element inside it, until it is removed", () => {
    const row = document.createElement("div");
    row.dataset.databaseDrop = "db";
    const child = document.createElement("span");
    row.append(child);
    document.body.append(row);
    const points: [number, number][] = [];
    restore = stubElementFromPoint((x, y) => {
        points.push([x, y]);
        return child;
    });
    expect(databaseRowAt(12, 34)).toBeNull();
    const unregister = registerDatabaseDropTargets([target]);
    expect(databaseRowAt(12, 34)).toEqual({ ...target, element: row });
    expect(points.at(-1)).toEqual([12, 34]);
    // A newer registration of the same row outlives the older one's cleanup.
    const newer = { ...target, eligible: false };
    const unregisterNewer = registerDatabaseDropTargets([newer]);
    unregister();
    expect(databaseRowAt(12, 34)?.eligible).toBe(false);
    unregisterNewer();
    expect(databaseRowAt(12, 34)).toBeNull();
});

test("a drag finds only a database row that takes its payload", () => {
    const row = document.createElement("div");
    row.dataset.databaseDrop = "db";
    document.body.append(row);
    restore = stubElementFromPoint(() => row);
    let unregister = registerDatabaseDropTargets([target]);
    expect(databaseDropAt(payloads.game, 1, 2)).toEqual({ element: row, target });
    expect(databaseDropAt(payloads.directory, 1, 2)).toBeNull();
    unregister();
    unregister = registerDatabaseDropTargets([{ ...target, eligible: false }]);
    expect(databaseDropAt(payloads.game, 1, 2)).toBeNull();
    unregister();
});

test("only one row is highlighted at a time", () => {
    const [first, second] = [document.createElement("div"), document.createElement("div")];
    setDropHighlight(first);
    setDropHighlight(second);
    expect(first.hasAttribute("data-drop-highlight")).toBe(false);
    expect(second.hasAttribute("data-drop-highlight")).toBe(true);
    setDropHighlight(null);
    expect(second.hasAttribute("data-drop-highlight")).toBe(false);
});
