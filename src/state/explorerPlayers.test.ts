import { describe, expect, test } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import {
    isDatabaseComparisonSource,
    isPlayersComparisonSource,
    MAX_SHOWN_PLAYERS,
    MAX_STORED_PLAYERS,
    type PlayerEntry,
    playerIdentity,
    type PlayersComparison,
    playersComparisonSchema,
    readPlayersComparison,
} from "@/utils/pathCapabilities";
import {
    type PlayerDatabaseStatus,
    playerResultFilter,
    playersComparisonOf,
    selectedPlayer,
    shownPlayers,
    withoutPlayer,
    withPlayerSelected,
    withoutPlayerDatabase,
    withPlayerAdded,
    withSelectedPlayerChanged,
} from "./explorerPlayers";

const handle = (id: string): DatabaseHandle => ({ id: { id }, kind: "database" });
const entry = (
    player: number,
    database = "mega",
    color: "white" | "black" = "white",
): PlayerEntry => ({
    database: handle(database),
    player,
    color,
    result: "any",
});
const value = (entries: PlayerEntry[], selected = entries[0]): PlayersComparison => ({
    kind: "players",
    entries,
    selected: playerIdentity(selected),
});
const statusOf =
    (unreadable: string[] = [], unlisted: string[] = []) =>
    (candidate: PlayerEntry): PlayerDatabaseStatus => {
        const id = (candidate.database.id as { id: string }).id;
        if (unlisted.includes(id)) return "unlisted";
        return unreadable.includes(id) ? "unreadable" : "readable";
    };

describe("shown tabs and selection", () => {
    test("only readable tabs show, in stored order, at most eight", () => {
        const entries = [entry(0, "locked"), ...Array.from({ length: 10 }, (_, i) => entry(i + 1))];
        expect(shownPlayers(value(entries), statusOf(["locked"]))).toEqual(entries.slice(1, 9));
    });

    test("a database that becomes readable while eight are shown stays hidden (CR-1)", () => {
        const entries = [...Array.from({ length: 8 }, (_, i) => entry(i)), entry(99, "locked")];
        const shown = shownPlayers(value(entries), statusOf());
        expect(shown).toHaveLength(MAX_SHOWN_PLAYERS);
        expect(shown.map((tab) => tab.player)).not.toContain(99);
    });

    test("a hidden or unknown selection searches the first shown tab", () => {
        const shown = [entry(1), entry(2)];
        expect(selectedPlayer(shown, playerIdentity(entry(2)))).toEqual(entry(2));
        expect(selectedPlayer(shown, playerIdentity(entry(9, "locked")))).toEqual(entry(1));
        expect(selectedPlayer([], playerIdentity(entry(1)))).toBeUndefined();
    });
});

describe("writes", () => {
    test("adding selects the new tab, and adding an existing tab only selects it", () => {
        const added = withPlayerAdded(value([entry(1)]), entry(2), statusOf());
        expect(added).toEqual(value([entry(1), entry(2)], entry(2)));
        expect(withPlayerAdded(added, entry(1), statusOf())).toEqual(
            value([entry(1), entry(2)], entry(1)),
        );
        expect(withPlayerAdded(null, entry(5), statusOf())).toEqual(playersComparisonOf(entry(5)));
    });

    test("a write keeps a listed-unreadable tab and drops an unlisted one", () => {
        const stored = value([entry(1, "locked"), entry(2, "gone"), entry(3)], entry(3));
        expect(withPlayerAdded(stored, entry(4), statusOf(["locked"], ["gone"]))?.entries).toEqual([
            entry(1, "locked"),
            entry(3),
            entry(4),
        ]);
        expect(
            withSelectedPlayerChanged(
                stored,
                playerIdentity(entry(3)),
                { result: "won" },
                statusOf(["locked"], ["gone"]),
            )?.entries,
        ).toEqual([entry(1, "locked"), { ...entry(3), result: "won" }]);
    });

    test("only a full stored list drops its oldest hidden tab to make room", () => {
        const full = [
            entry(0, "locked"),
            entry(1, "locked"),
            ...Array.from({ length: MAX_STORED_PLAYERS - 2 }, (_, i) => entry(i + 10)),
        ];
        const next = withPlayerAdded(value(full), entry(99), statusOf(["locked"]));
        expect(next?.entries).toHaveLength(MAX_STORED_PLAYERS);
        expect(next?.entries[0]).toEqual(entry(1, "locked"));
        expect(next?.entries.at(-1)).toEqual(entry(99));
        // Seven shown plus one hidden: the hidden tab stays.
        const roomy = value([
            entry(0, "locked"),
            ...Array.from({ length: 7 }, (_, i) => entry(i + 1)),
        ]);
        expect(withPlayerAdded(roomy, entry(50), statusOf(["locked"]))?.entries).toContainEqual(
            entry(0, "locked"),
        );
        // A full list of readable tabs adds nothing.
        const readable = value(Array.from({ length: MAX_STORED_PLAYERS }, (_, i) => entry(i)));
        expect(withPlayerAdded(readable, entry(99), statusOf())?.entries).toEqual(readable.entries);
    });

    test("selecting a tab drops the tabs of databases that are gone", () => {
        const stored = value([entry(1), entry(2, "gone"), entry(3)], entry(1));
        expect(
            withPlayerSelected(stored, playerIdentity(entry(3)), statusOf([], ["gone"])),
        ).toEqual(value([entry(1), entry(3)], entry(3)));
    });

    test("a colour change moves the selection with the tab, or selects the existing tab", () => {
        const stored = value([entry(1), entry(2)], entry(2));
        expect(
            withSelectedPlayerChanged(
                stored,
                playerIdentity(entry(2)),
                { color: "black" },
                statusOf(),
            ),
        ).toEqual(value([entry(1), entry(2, "mega", "black")], entry(2, "mega", "black")));
        const both = value([entry(2), entry(2, "mega", "black")], entry(2));
        expect(
            withSelectedPlayerChanged(
                both,
                playerIdentity(entry(2)),
                { color: "black" },
                statusOf(),
            ),
        ).toEqual(value([entry(2), entry(2, "mega", "black")], entry(2, "mega", "black")));
    });

    test("a change writes the stored entry, and a tab no longer stored changes nothing", () => {
        // The shown tab may carry the list's own handle; the stored copy is what is written.
        const storedHandle = {
            ...entry(2),
            database: { ...handle("mega"), stored: true } as never,
        };
        const stored = value([entry(1), storedHandle], entry(2));
        expect(
            withSelectedPlayerChanged(
                stored,
                playerIdentity(entry(2)),
                { result: "won" },
                statusOf(),
            )?.entries[1],
        ).toEqual({ ...storedHandle, result: "won" });
        expect(
            withSelectedPlayerChanged(
                stored,
                playerIdentity(entry(9)),
                { result: "won" },
                statusOf(),
            ),
        ).toEqual(stored);
    });

    test("closing tabs moves the selection, and the last tab leaves none", () => {
        const stored = value([entry(1), entry(2)], entry(1));
        expect(withoutPlayer(stored, playerIdentity(entry(1)), statusOf())).toEqual(
            playersComparisonOf(entry(2)),
        );
        expect(
            withoutPlayer(playersComparisonOf(entry(1)), playerIdentity(entry(1)), statusOf()),
        ).toBeNull();
        // Closing a tab also drops the tabs of databases that are gone.
        const withGone = value([entry(1), entry(2, "gone"), entry(3)], entry(3));
        expect(withoutPlayer(withGone, playerIdentity(entry(1)), statusOf([], ["gone"]))).toEqual(
            playersComparisonOf(entry(3)),
        );
    });

    test("a replaced or removed database drops its tabs", () => {
        const stored = value([entry(1, "old"), entry(2)], entry(1, "old"));
        expect(withoutPlayerDatabase(stored, "old")).toEqual(playersComparisonOf(entry(2)));
        expect(withoutPlayerDatabase(stored, "other")).toBe(stored);
        expect(withoutPlayerDatabase(playersComparisonOf(entry(1, "old")), "old")).toBeNull();
    });
});

test.each<[PlayerEntry["color"], PlayerEntry["result"], string]>([
    ["white", "any", "any"],
    ["white", "won", "whitewon"],
    ["white", "lost", "blackwon"],
    ["black", "won", "blackwon"],
    ["black", "lost", "whitewon"],
    ["black", "draw", "draw"],
])("%s with %s searches %s", (color, result, expected) => {
    expect(playerResultFilter({ color, result })).toBe(expected);
});

describe("stored values", () => {
    test("a bad tab or repeated identity drops alone, and a bad selection names the first tab", () => {
        expect(
            readPlayersComparison({
                kind: "players",
                entries: [{ player: "x" }, entry(1), entry(1), entry(2)],
                selected: "nope",
            }),
        ).toEqual(value([entry(1), entry(2)], entry(1)));
        expect(readPlayersComparison({ kind: "players", entries: [{ player: "x" }] })).toBeNull();
    });

    test("a selection naming a dropped tab keeps the rest", () => {
        expect(
            readPlayersComparison({
                kind: "players",
                entries: [{ player: "x" }, entry(2)],
                selected: playerIdentity(entry(7)),
            }),
        ).toEqual({ kind: "players", entries: [entry(2)], selected: playerIdentity(entry(7)) });
    });

    test("the strict schema holds at most sixteen tabs, each identity once", () => {
        const sixteen = value(Array.from({ length: MAX_STORED_PLAYERS }, (_, i) => entry(i)));
        expect(playersComparisonSchema.parse(sixteen)).toEqual(sixteen);
        const seventeen = value([...sixteen.entries, entry(MAX_STORED_PLAYERS)]);
        expect(playersComparisonSchema.safeParse(seventeen).success).toBe(false);
        expect(playersComparisonSchema.safeParse(value([entry(1), entry(1)])).success).toBe(false);
        // The same player with the other colour is another tab.
        const both = value([entry(1), entry(1, "mega", "black")]);
        expect(playersComparisonSchema.safeParse(both).success).toBe(true);
    });

    test("the lenient reader keeps the first sixteen tabs", () => {
        const many = Array.from({ length: MAX_STORED_PLAYERS + 2 }, (_, i) => entry(i));
        expect(readPlayersComparison(value(many))?.entries).toEqual(
            many.slice(0, MAX_STORED_PLAYERS),
        );
    });

    test("a players value is no database handle", () => {
        const players = playersComparisonOf(entry(1));
        expect(isDatabaseComparisonSource(players)).toBe(false);
        expect(isPlayersComparisonSource(players)).toBe(true);
        expect(isDatabaseComparisonSource(handle("mega"))).toBe(true);
    });
});
