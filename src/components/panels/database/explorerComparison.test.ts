import { expect, test } from "vitest";
import type { DatabaseHandle, ExplorerBook } from "@/bindings";
import type { ComparisonSource, ExplorerOnlineSource } from "@/state/atoms";
import type { ManagedDatabaseInfo as DatabaseInfo } from "@/utils/db";
import { playersComparisonOf } from "@/state/explorerPlayers";
import { type PlayerEntry, playerIdentity, type PlayersComparison } from "@/utils/pathCapabilities";
import {
    addFurtherColumn,
    comparisonState,
    furtherColumnChoices,
    pinnedReferenceState,
    shownFirstSource,
    shownFurtherColumns,
} from "./explorerComparison";

const handle = (id: string): DatabaseHandle => ({ id: { id }, kind: "database" });
const readable = (id: string, title = id): DatabaseInfo => ({
    type: "success",
    file: handle(id),
    title,
    filename: `${id}.db3`,
    description: "",
    indexed: true,
    player_count: 1,
    event_count: 1,
    game_count: 1,
    storage_size: "1",
});
const unreadable = (id: string): DatabaseInfo => ({
    type: "error",
    file: handle(id),
    filename: `${id}.db3`,
    indexed: false,
    error: "unreadable",
});
const LOCAL = { kind: "local" } as const;
const online = (source: ExplorerOnlineSource) => ({ kind: "online", source }) as const;
const book = (id: string): ExplorerBook => ({
    handle: { id: { id }, kind: "openingBook" },
    name: `${id} book`,
});
const shown = {
    first: LOCAL,
    pinned: false,
    primary: handle("mega"),
    stored: handle("corr") as ComparisonSource,
    pinnedComparison: null as PlayersComparison | null,
    databases: [readable("mega"), readable("corr", "Correspondence")],
    books: [book("power"), book("shop")],
};
const onlinePlayer: PlayerEntry = {
    database: handle("online"),
    player: 7,
    color: "white",
    result: "any",
};
/** A tab pinned to the primary with its own player tabs; the app-wide choice is another one. */
const pinnedPair = {
    ...shown,
    pinned: true,
    pinnedComparison: playersComparisonOf(onlinePlayer) as PlayersComparison | null,
    databases: [...shown.databases, readable("online", "Online games")],
};
const playersOf = (
    value: PlayersComparison,
    shownEntries: PlayerEntry[],
    selected: PlayerEntry,
) => ({
    kind: "players",
    value,
    shown: shownEntries,
    selected,
});

test("a readable stored database beside another primary is the second source", () => {
    expect(comparisonState(shown)).toEqual({
        kind: "database",
        database: handle("corr"),
        title: "Correspondence",
    });
});

test("a source without a title is named by its file", () => {
    expect(
        comparisonState({ ...shown, databases: [readable("mega"), readable("corr", "")] }),
    ).toEqual({
        kind: "database",
        database: handle("corr"),
        title: "corr.db3",
    });
});

test("the list's own handle is used, not the stored copy", () => {
    const listed = readable("corr");
    const state = comparisonState({ ...shown, databases: [readable("mega"), listed] });
    expect(state.kind === "database" && state.database).toBe(listed.file);
});

test("a listed but unreadable stored database is reported as unreadable", () => {
    expect(
        comparisonState({ ...shown, databases: [readable("mega"), unreadable("corr")] }),
    ).toEqual({ kind: "unreadable", name: "corr.db3" });
});

test.each<[string, Partial<typeof shown> & { databases?: DatabaseInfo[] | undefined }]>([
    ["a pinned tab", { pinned: true }],
    ["no primary database", { primary: null as unknown as DatabaseHandle }],
    ["no stored choice", { stored: null }],
    ["a pending or failed list", { databases: undefined }],
    ["a stored database missing from the list", { databases: [readable("mega")] }],
    ["the primary database itself", { stored: handle("mega") }],
])("%s shows no comparison", (_name, change) => {
    expect(comparisonState({ ...shown, ...change })).toEqual({ kind: "none" });
});

test.each<[string, Partial<typeof shown>]>([
    ["a pinned tab", { pinned: true }],
    ["no primary database", { primary: null as unknown as DatabaseHandle }],
    ["the primary database itself", { stored: handle("mega"), primary: handle("mega") }],
])("an unreadable stored database stays silent for %s", (_name, change) => {
    const databases = [unreadable("mega"), unreadable("corr")];
    expect(comparisonState({ ...shown, databases, ...change })).toEqual({ kind: "none" });
});

test("a pinned tab compares against its own player tabs, not the app-wide choice", () => {
    const value = pinnedPair.pinnedComparison!;
    for (const stored of [handle("corr"), null, "lch_all"] as ComparisonSource[]) {
        expect(comparisonState({ ...pinnedPair, stored })).toEqual(
            playersOf(value, [onlinePlayer], onlinePlayer),
        );
    }
});

test("a pinned tab's player tab of an unreadable database is hidden, so no column shows", () => {
    expect(
        comparisonState({
            ...pinnedPair,
            databases: [...shown.databases, unreadable("online")],
        }),
    ).toEqual({ kind: "none" });
});

test("a player tab may use the first column's own database", () => {
    const own: PlayerEntry = { ...onlinePlayer, database: handle("mega") };
    const value = playersComparisonOf(own);
    expect(comparisonState({ ...pinnedPair, pinnedComparison: value })).toEqual(
        playersOf(value, [own], own),
    );
    expect(comparisonState({ ...shown, stored: value })).toEqual(playersOf(value, [own], own));
});

test("only readable tabs show, at most eight, and a hidden selection searches the first shown tab", () => {
    const entries: PlayerEntry[] = Array.from({ length: 10 }, (_, index) => ({
        ...onlinePlayer,
        database: handle(index === 0 ? "locked" : "online"),
        player: index,
    }));
    const value: PlayersComparison = {
        kind: "players",
        entries,
        selected: playerIdentity(entries[0]),
    };
    const state = comparisonState({
        ...shown,
        stored: value,
        databases: [...shown.databases, readable("online"), unreadable("locked")],
    });
    expect(state).toEqual(playersOf(value, entries.slice(1, 9), entries[1]));
});

test.each<[string, Partial<typeof pinnedPair>]>([
    ["a player tab missing from the list", { databases: shown.databases }],
    ["no player tabs of its own", { pinnedComparison: null }],
    ["a pending or failed list", { databases: undefined }],
])("a pinned tab with %s shows no comparison", (_name, change) => {
    expect(comparisonState({ ...pinnedPair, ...change })).toEqual({ kind: "none" });
});

test("a pinned tab with a Lichess first source shows no comparison", () => {
    expect(comparisonState({ ...pinnedPair, first: online("lch_all") })).toEqual({ kind: "none" });
});

test("an unpinned tab ignores a pinned second database", () => {
    expect(comparisonState({ ...pinnedPair, pinned: false })).toEqual({
        kind: "database",
        database: handle("corr"),
        title: "Correspondence",
    });
    expect(comparisonState({ ...pinnedPair, pinned: false, stored: null })).toEqual({
        kind: "none",
    });
});

test.each(["lch_all", "lch_master"] as const)(
    "a stored %s source is the second column beside a local first source",
    (stored) => {
        expect(comparisonState({ ...shown, stored })).toEqual({ kind: "online", source: stored });
        expect(comparisonState({ ...shown, stored, databases: undefined })).toEqual({
            kind: "online",
            source: stored,
        });
    },
);

test("no second column while the first source is unset, even with a Lichess choice stored", () => {
    expect(
        comparisonState({
            ...shown,
            primary: null,
            stored: "lch_all",
            databases: undefined,
        }),
    ).toEqual({ kind: "none" });
    expect(comparisonState({ ...shown, primary: null, stored: "lch_master" })).toEqual({
        kind: "none",
    });
});

test("a stored choice equal to a Lichess first source shows no second column", () => {
    expect(
        comparisonState({
            ...shown,
            first: online("lch_all"),
            primary: null,
            stored: "lch_all",
            databases: undefined,
        }),
    ).toEqual({ kind: "none" });
});

test("Lichess beside Lichess is shown while the database list is pending", () => {
    expect(
        comparisonState({
            ...shown,
            first: online("lch_all"),
            primary: null,
            stored: "lch_master",
            databases: undefined,
        }),
    ).toEqual({ kind: "online", source: "lch_master" });
    expect(
        comparisonState({
            ...shown,
            first: online("lch_master"),
            primary: null,
            stored: "lch_all",
            databases: [readable("mega")],
        }),
    ).toEqual({ kind: "online", source: "lch_all" });
});

test("a local second source beside a Lichess first source needs the list", () => {
    expect(
        comparisonState({
            ...shown,
            first: online("lch_all"),
            primary: null,
            stored: handle("corr"),
            databases: undefined,
        }),
    ).toEqual({ kind: "none" });
    expect(
        comparisonState({
            ...shown,
            first: online("lch_all"),
            primary: null,
            stored: handle("corr"),
        }),
    ).toEqual({
        kind: "database",
        database: handle("corr"),
        title: "Correspondence",
    });
});

test("a Lichess first source beside a local first-column database does not hide that local comparison", () => {
    expect(
        comparisonState({
            ...shown,
            first: online("lch_master"),
            stored: handle("mega"),
        }),
    ).toEqual({
        kind: "database",
        database: handle("mega"),
        title: "mega",
    });
});

const pinnedRef = {
    pinned: true,
    primary: handle("mega"),
    reference: handle("ref"),
    databases: [readable("mega", "Mega"), readable("ref", "Reference")],
};

test("a pinned tab shows a readable reference database", () => {
    expect(pinnedReferenceState(pinnedRef)).toEqual({
        kind: "database",
        database: handle("ref"),
        title: "Reference",
    });
});

test("a pinned tab accepts the same database as the pinned one for its reference source", () => {
    expect(pinnedReferenceState({ ...pinnedRef, reference: handle("mega") })).toEqual({
        kind: "database",
        database: handle("mega"),
        title: "Mega",
    });
});

test.each<[string, Partial<typeof pinnedRef> & { databases?: DatabaseInfo[] | undefined }]>([
    ["an unpinned tab", { pinned: false }],
    ["no primary database", { primary: null as unknown as DatabaseHandle }],
    ["no reference database selected", { reference: null as unknown as DatabaseHandle }],
    ["a missing reference database", { databases: [readable("mega")] }],
    ["an unreadable reference database", { databases: [readable("mega"), unreadable("ref")] }],
    ["a pending or failed list", { databases: undefined }],
])("pinnedReferenceState stays absent without error for %s", (_name, change) => {
    expect(pinnedReferenceState({ ...pinnedRef, ...change })).toEqual({ kind: "none" });
});

const furtherContext = {
    pinned: true,
    primary: handle("mega"),
    comparisonShown: true,
    reference: handle("ref"),
    databases: [readable("mega", "Mega"), readable("ref", "Reference")],
};

test("the further-column list shows the reference over the pinned database itself", () => {
    expect(
        shownFurtherColumns({
            ...furtherContext,
            comparisonShown: false,
            columns: ["reference"],
            reference: handle("mega"),
            databases: [readable("mega", "Mega")],
        }),
    ).toEqual([{ id: "reference", database: handle("mega"), title: "Mega" }]);
});

test("the further-column list keeps order, offers what is not yet shown, and stops at three columns", () => {
    expect(
        shownFurtherColumns({
            ...furtherContext,
            comparisonShown: false,
            columns: ["lch_master", "reference"],
        }),
    ).toEqual([
        { id: "lch_master" },
        { id: "reference", database: handle("ref"), title: "Reference" },
    ]);
    expect(
        furtherColumnChoices(["reference"], { ...furtherContext, comparisonShown: false }),
    ).toEqual(["lch_all", "lch_master"]);
    expect(furtherColumnChoices(["reference"], furtherContext)).toEqual([]);
    expect(furtherColumnChoices(["reference", "lch_all"], furtherContext)).toEqual([]);
    expect(addFurtherColumn(["reference"], "lch_all", furtherContext)).toEqual(["reference"]);
    expect(
        shownFurtherColumns({ ...furtherContext, columns: ["lch_master", "reference"] }),
    ).toEqual([{ id: "lch_master" }]);
});

test("adding a further column drops an unreadable reference so it cannot return as a fourth column", () => {
    const unreadableRef = {
        ...furtherContext,
        databases: [readable("mega", "Mega"), unreadable("ref")],
    };
    expect(shownFurtherColumns({ ...unreadableRef, columns: ["reference"] })).toEqual([]);
    expect(furtherColumnChoices(["reference"], unreadableRef)).toEqual(["lch_all", "lch_master"]);
    const afterAdd = addFurtherColumn(["reference"], "lch_all", unreadableRef);
    expect(afterAdd).toEqual(["lch_all"]);
    expect(shownFurtherColumns({ ...furtherContext, columns: afterAdd })).toEqual([
        { id: "lch_all" },
    ]);
    expect(furtherColumnChoices(afterAdd, furtherContext)).toEqual([]);
});

test("a stored book is the first source only while it is listed and the tab is not pinned", () => {
    const books = [book("power")];
    const stored = book("power").handle;
    expect(shownFirstSource({ stored, books, pinned: false })).toEqual({
        kind: "book",
        book: books[0],
    });
    expect(shownFirstSource({ stored, books, pinned: true })).toEqual(LOCAL);
    expect(shownFirstSource({ stored, books: [], pinned: false })).toEqual(LOCAL);
    expect(shownFirstSource({ stored: "lch_all", books, pinned: false })).toEqual(
        online("lch_all"),
    );
    expect(shownFirstSource({ stored: "local", books, pinned: false })).toEqual(LOCAL);
});

test("a book is the second source beside a database, Lichess or another book", () => {
    const stored = book("power").handle;
    const state = { kind: "book", book: book("power") };
    for (const first of [LOCAL, online("lch_all"), { kind: "book", book: book("shop") } as const]) {
        expect(comparisonState({ ...shown, stored, first })).toEqual(state);
    }
    // It needs no database list, but a first source.
    expect(
        comparisonState({ ...shown, stored, first: online("lch_all"), databases: undefined }),
    ).toEqual(state);
    expect(comparisonState({ ...shown, stored, primary: null })).toEqual({ kind: "none" });
    // Never beside itself, unlisted, or on a pinned tab.
    expect(
        comparisonState({ ...shown, stored, first: { kind: "book", book: book("power") } }),
    ).toEqual({ kind: "none" });
    expect(comparisonState({ ...shown, stored, books: [book("shop")] })).toEqual({ kind: "none" });
    expect(comparisonState({ ...shown, stored, pinned: true, pinnedComparison: null })).toEqual({
        kind: "none",
    });
});

test("a database is compared with a book as the first source", () => {
    expect(
        comparisonState({
            ...shown,
            first: { kind: "book", book: book("power") },
            primary: null,
        }),
    ).toEqual({ kind: "database", database: handle("corr"), title: "Correspondence" });
});
