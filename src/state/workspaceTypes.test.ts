import { expect, test, vi } from "vitest";
import { playersComparisonOf } from "./explorerPlayers";
import {
    canonicalTabExplorerOptions,
    newWorkspaceId,
    storedTabSchema,
    tabSchema,
} from "./workspaceTypes";

test.each([
    [{ type: "chessriddleTraining" }, { type: "puzzles", puzzleSource: "chessriddle" }],
    [{ type: "puzzles" }, { type: "puzzles" }],
    [
        { type: "puzzles", puzzleSource: "future" },
        { type: "puzzles", puzzleSource: undefined },
    ],
    [
        { type: "puzzles", puzzleSource: "offline" },
        { type: "puzzles", puzzleSource: "offline" },
    ],
    [
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: "Endgames" },
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: "Endgames" },
    ],
    [
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: null },
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: null },
    ],
    // A group the notebook accepts: 64 characters, here astral ones (128 UTF-16 units).
    [
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: "𝄞".repeat(64) },
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: "𝄞".repeat(64) },
    ],
    // Corrupt groups fall back to all groups and keep the tab.
    [
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: "" },
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: undefined },
    ],
    [
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: "x".repeat(65) },
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: undefined },
    ],
    [
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: 7 },
        { type: "puzzles", puzzleSource: "lessons", lessonGroup: undefined },
    ],
])("hydrates puzzle metadata %j", (input, expected) => {
    expect(
        tabSchema.parse({ name: "Puzzles", value: "tab", gameOrigin: { kind: "none" }, ...input }),
    ).toEqual({ name: "Puzzles", value: "tab", gameOrigin: { kind: "none" }, ...expected });
});

test("retries a UUID collision against known tabs and stored tree keys", () => {
    sessionStorage.clear();
    const known = "00000000-0000-4000-8000-000000000001";
    const stored = "00000000-0000-4000-8000-000000000002";
    const fresh = "00000000-0000-4000-8000-000000000003";
    sessionStorage.setItem(stored, "tree");
    const randomUUID = vi.spyOn(crypto, "randomUUID");
    randomUUID.mockReturnValueOnce(known).mockReturnValueOnce(stored).mockReturnValueOnce(fresh);

    expect(newWorkspaceId([known])).toBe(fresh);
    randomUUID.mockRestore();
});

test("fileDraft origins round-trip through the tab schema", () => {
    const tab = {
        name: "Caro",
        value: "tab",
        type: "analysis" as const,
        gameOrigin: {
            kind: "fileDraft" as const,
            file: {
                type: "file" as const,
                handle: { kind: "fileWorkspace" as const, id: { id: "repertoire" } },
                name: "Weiß_Caro Kann.pgn",
                numGames: 0,
                metadata: { type: "repertoire" as const, tags: [] },
                lastModified: 1,
            },
        },
    };
    expect(tabSchema.parse(tab)).toEqual(tab);
});

test("file tabs require an opaque capability instead of a renderer path", () => {
    expect(
        tabSchema.safeParse({
            name: "Legacy path",
            value: "tab",
            type: "analysis",
            gameOrigin: {
                kind: "file",
                file: { type: "file", path: "/tmp-sibling/game.pgn", name: "game", numGames: 1 },
                gameNumber: 0,
            },
        }).success,
    ).toBe(false);
});

test("valid tab explorer state round-trips unchanged and invalid explorer fails strict parse", () => {
    const tab = {
        name: "Prep",
        value: "tab",
        type: "analysis" as const,
        gameOrigin: { kind: "none" as const },
        explorer: {
            firstSource: "lch_all" as const,
            pinned: { kind: "database" as const, id: { id: "db-a" } },
            comparison: playersComparisonOf({
                database: { kind: "database" as const, id: { id: "db-b" } },
                player: 42,
                color: "black",
                result: "any",
            }),
            further: ["reference" as const, "lch_master" as const],
            options: {
                player: 7,
                player_database: "db-a",
                color: "black" as const,
                start_date: "2024.01.01",
                result: "draw" as const,
                elo: [2000, 2600] as [number, number],
                time_classes: ["blitz" as const, "rapid" as const],
            },
        },
    };
    expect(tabSchema.parse(tab)).toEqual(tab);
    expect(storedTabSchema.parse(tab)).toEqual(tab);
    // A tab saved with the replaced fast-events switch still parses to itself, so the startup
    // path-owner snapshot trusts it; `localOptionsFamily` reads the switch as time classes.
    const { time_classes: _classes, ...withoutClasses } = tab.explorer.options;
    const legacy = {
        ...tab,
        explorer: {
            ...tab.explorer,
            options: { ...withoutClasses, exclude_fast_events: true as const },
        },
    };
    expect(tabSchema.parse(legacy)).toEqual(legacy);
    expect(storedTabSchema.parse(legacy)).toEqual(legacy);

    const invalidCases = [
        {},
        { firstSource: "local" },
        { further: [] },
        { further: ["reference", "reference"] },
        { options: { player: null, color: "white", result: "any", exclude_fast_events: false } },
        { options: { player: null, color: "white", result: "any", time_classes: [] } },
        { unknownKey: true },
    ];
    for (const explorer of invalidCases) {
        const input = { ...tab, explorer };
        expect(tabSchema.safeParse(input).success).toBe(false);
        const restored = storedTabSchema.parse(input);
        expect(restored).toEqual({
            name: "Prep",
            value: "tab",
            type: "analysis",
            gameOrigin: { kind: "none" },
        });
        expect("explorer" in restored).toBe(false);
    }
});

test("canonicalTabExplorerOptions omits player_database when player is null or player_database is empty", () => {
    const withoutPlayer = canonicalTabExplorerOptions({
        player: null,
        player_database: "db-a",
        color: "black",
        result: "draw",
    });
    expect(withoutPlayer).toEqual({
        player: null,
        color: "white",
        result: "draw",
    });
    expect("player_database" in withoutPlayer!).toBe(false);

    const emptyDatabase = canonicalTabExplorerOptions({
        player: 42,
        player_database: "",
        color: "black",
        result: "draw",
    });
    expect(emptyDatabase).toEqual({
        player: 42,
        color: "black",
        result: "draw",
    });
    expect("player_database" in emptyDatabase!).toBe(false);
});

test("a database origin's list parses to itself and an invalid list fails only the strict schema", () => {
    const list = {
        query: {
            options: { skipCount: false, sort: "id" as const, direction: "asc" as const },
            player1: 3,
            range1: [1800, 2400] as [number, number],
            sides: "Any" as const,
        },
        position: 0,
        count: 1,
    };
    const tab = {
        name: "Puzzle",
        value: "tab",
        type: "analysis" as const,
        gameOrigin: {
            kind: "database" as const,
            database: { kind: "database" as const, id: { id: "db" } },
            gameId: 1,
            list,
        },
    };
    expect(tabSchema.parse(tab)).toEqual(tab);
    expect(storedTabSchema.parse(tab)).toEqual(tab);
    const unpositioned = { ...tab, gameOrigin: { ...tab.gameOrigin, list: { query: list.query } } };
    expect(tabSchema.parse(unpositioned)).toEqual(unpositioned);

    const invalid = { ...tab, gameOrigin: { ...tab.gameOrigin, list: { ...list, position: -1 } } };
    expect(tabSchema.safeParse(invalid).success).toBe(false);
    const { list: _dropped, ...origin } = tab.gameOrigin;
    expect(storedTabSchema.parse(invalid)).toEqual({ ...tab, gameOrigin: origin });
});

test("a tab's book parses to itself; a corrupt book fails the strict schema and is dropped on restore", () => {
    const book = { handle: { id: { id: "book-cap" }, kind: "pdfBook" as const }, page: 12 };
    const tab = {
        name: "Endgame manual",
        value: "tab",
        type: "analysis" as const,
        gameOrigin: { kind: "none" as const },
        book,
    };
    expect(tabSchema.parse(tab)).toEqual(tab);
    expect(storedTabSchema.parse(tab)).toEqual(tab);
    const viewed = { ...tab, book: { ...book, view: { fit: "page" as const, zoom: 1.25 } } };
    expect(tabSchema.parse(viewed)).toEqual(viewed);
    expect(storedTabSchema.parse(viewed)).toEqual(viewed);
    for (const corrupt of [
        { ...book, view: { fit: "page", zoom: 0.4 } },
        { ...book, view: { fit: "page", zoom: 4.1 } },
        { ...book, view: { fit: "height", zoom: 1 } },
        { ...book, view: { fit: "page", zoom: 1, extra: true } },
        { ...book, page: 0 },
        { ...book, page: 1.5 },
        { ...book, handle: { id: { id: "" }, kind: "pdfBook" } },
        { ...book, handle: { id: { id: "x" }, kind: "openingBook" } },
        { ...book, extra: true },
    ]) {
        const stored = { ...tab, book: corrupt };
        expect(tabSchema.safeParse(stored).success).toBe(false);
        const restored = storedTabSchema.parse(stored);
        expect(restored).not.toHaveProperty("book");
        expect(restored.name).toBe("Endgame manual");
    }
});

test("restoring a pinned tab converts its one-player comparison and keeps the rest of the explorer", () => {
    const online = { kind: "database" as const, id: { id: "db-online" } };
    const base = {
        name: "Prep",
        value: "tab",
        type: "analysis" as const,
        gameOrigin: { kind: "none" as const },
    };
    const legacy = (options?: Record<string, unknown>) => ({
        ...base,
        explorer: {
            pinned: { kind: "database" as const, id: { id: "db-main" } },
            comparison: { database: online, player: 11 },
            ...(options ? { options } : {}),
        },
    });
    // The strict schema accepts the old shape as it is, for the startup owner snapshot.
    expect(tabSchema.parse(legacy())).toEqual(legacy());
    const black = { player: 42, player_database: "db-main", color: "black", result: "any" };
    expect(storedTabSchema.parse(legacy(black)).explorer?.comparison).toEqual(
        playersComparisonOf({ database: online, player: 11, color: "black", result: "any" }),
    );
    // Without options the tab is White (CR-2), not dropped.
    expect(storedTabSchema.parse(legacy()).explorer?.comparison).toEqual(
        playersComparisonOf({ database: online, player: 11, color: "white", result: "any" }),
    );
});

test("restoring player tabs drops a bad tab alone, and a wholly bad comparison alone", () => {
    const online = { kind: "database" as const, id: { id: "db-online" } };
    const good = { database: online, player: 3, color: "white" as const, result: "won" as const };
    const tab = (comparison: unknown) => ({
        name: "Prep",
        value: "tab",
        type: "analysis" as const,
        gameOrigin: { kind: "none" as const },
        explorer: { pinned: { kind: "database" as const, id: { id: "db-main" } }, comparison },
    });
    const restored = storedTabSchema.parse(
        tab({
            kind: "players",
            entries: [{ ...good, player: "x" }, good],
            selected: { database: "db-online", player: 99, color: "white" },
        }),
    );
    expect(restored.explorer?.comparison).toEqual({
        kind: "players",
        entries: [good],
        selected: { database: "db-online", player: 99, color: "white" },
    });
    const dropped = storedTabSchema.parse(tab({ kind: "players", entries: [{ player: "x" }] }));
    expect(dropped.explorer).toEqual({ pinned: { kind: "database", id: { id: "db-main" } } });
});
