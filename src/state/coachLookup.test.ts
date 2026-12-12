import { describe, expect, test, vi } from "vitest";
import type { CollectionDescriptor, DatabaseHandle } from "@/bindings";
import { databaseHandleKey, type ManagedDatabaseInfo } from "@/utils/db";
import { createCoachLookupStorage } from "./atoms/coachLookup";
import {
    buildLookupInput,
    carryLookupToCollection,
    type CoachLookupPreference,
    coachLookupSchema,
    coachReferenceDb,
    DEFAULT_COACH_LOOKUP,
    isLookupOn,
    lookupSourceOf,
    MAX_LOOKUP_DATABASES,
    MAX_LOOKUP_OFF,
    missingLookupSources,
    withLookup,
} from "./coachLookup";

const handle = (id: string): DatabaseHandle => ({ id: { id }, kind: "database" });
const OPPONENT_ID = "11111111-2222-3333-4444-555555555555";
const OPPONENT_FILE = `opponent-${OPPONENT_ID}-0a1b2c3d.db3`;

function database(
    filename: string,
    title: string,
    extra: Partial<{ collection: CollectionDescriptor; games: number; failed: boolean }> = {},
): ManagedDatabaseInfo {
    return {
        type: extra.failed ? "error" : "success",
        filename,
        title,
        game_count: extra.games ?? 10,
        file: extra.collection?.database ?? handle(filename),
        collection: extra.collection,
    } as unknown as ManagedDatabaseInfo;
}

const collection = (id: string, name: string) =>
    ({ id, name, database: handle(`index-${id}`) }) as unknown as CollectionDescriptor;

const off = (...sources: CoachLookupPreference["off"]): CoachLookupPreference => ({ off: sources });

describe("the stored preference", () => {
    test("reads a valid value, drops duplicates, and fails closed on anything else", () => {
        expect(
            coachLookupSchema.parse({
                off: [
                    { kind: "database", fileName: "mega.db3" },
                    { kind: "database", fileName: " mega.db3 " },
                    { kind: "opponent", linkId: OPPONENT_ID },
                ],
            }),
        ).toEqual(
            off(
                { kind: "database", fileName: "mega.db3" },
                { kind: "opponent", linkId: OPPONENT_ID },
            ),
        );
        for (const corrupt of [
            null,
            "off",
            [],
            { off: "mega.db3" },
            { off: [{ kind: "file", fileName: "mega.db3" }] },
            { off: [{ kind: "database", fileName: "" }] },
            { off: [], extra: true },
            {
                off: Array.from({ length: MAX_LOOKUP_OFF + 1 }, (_, i) => ({
                    kind: "collection",
                    id: `c${i}`,
                })),
            },
        ]) {
            const read = coachLookupSchema.parse(corrupt);
            expect({ corrupt, unreadable: read.unreadable }).toEqual({ corrupt, unreadable: true });
            expect(isLookupOn(read, { kind: "database", fileName: "mega.db3" })).toBe(false);
        }
        // What the repair writes back reads as unreadable again, never as "nothing off".
        expect(coachLookupSchema.parse({ off: [], unreadable: true }).unreadable).toBe(true);
    });
});

describe("the stored bytes", () => {
    const storageOf = (value: string | null | (() => never)) => {
        const written: string[] = [];
        return {
            written,
            storage: {
                getItem: () => (typeof value === "function" ? value() : value),
                setItem: (_key: string, next: string) => {
                    written.push(next);
                },
                removeItem: () => {},
            },
        };
    };

    test("an absent value reads as nothing switched off", () => {
        const { storage } = storageOf(null);
        expect(createCoachLookupStorage(storage).getItem("k", DEFAULT_COACH_LOOKUP)).toEqual(
            DEFAULT_COACH_LOOKUP,
        );
    });

    test("bytes that cannot be read, parsed or validated switch every look-up off and stay as they are", () => {
        const failures: (string | (() => never))[] = [
            "{",
            "",
            '{"off":"x"}',
            () => {
                throw new Error("storage unavailable");
            },
        ];
        for (const value of failures) {
            const { storage, written } = storageOf(value);
            const read = createCoachLookupStorage(storage).getItem("k", DEFAULT_COACH_LOOKUP);
            expect(read).toEqual({ off: [], unreadable: true });
            expect(written).toEqual([]);
        }
        const { storage } = storageOf('{"off":[{"kind":"database","fileName":"mega.db3"}]}');
        expect(createCoachLookupStorage(storage).getItem("k", DEFAULT_COACH_LOOKUP)).toEqual(
            off({ kind: "database", fileName: "mega.db3" }),
        );
    });

    test("the unreadable sentinel is never written over the stored bytes; a readable value is", () => {
        const { storage, written } = storageOf("{");
        const lookups = createCoachLookupStorage(storage);
        lookups.setItem("k", { off: [], unreadable: true });
        expect(written).toEqual([]);
        lookups.setItem("k", off({ kind: "database", fileName: "mega.db3" }));
        expect(written).toHaveLength(1);
    });
});

describe("the switch", () => {
    const mega = { kind: "database", fileName: "mega.db3" } as const;

    test("switches off and on, refuses a source past the bound, and nothing while unreadable", () => {
        const switchedOff = withLookup(DEFAULT_COACH_LOOKUP, mega, false);
        expect(switchedOff).toEqual(off(mega));
        expect(isLookupOn(switchedOff as CoachLookupPreference, mega)).toBe(false);
        expect(withLookup(switchedOff as CoachLookupPreference, mega, false)).toBe(switchedOff);
        expect(withLookup(switchedOff as CoachLookupPreference, mega, true)).toEqual(off());
        expect(withLookup(DEFAULT_COACH_LOOKUP, mega, true)).toBe(DEFAULT_COACH_LOOKUP);

        const full = off(
            ...Array.from({ length: MAX_LOOKUP_OFF }, (_, i) => ({
                kind: "collection" as const,
                id: `c${i}`,
            })),
        );
        expect(withLookup(full, mega, false)).toBe("full");
        // The full list keeps every entry; switching one back on still works.
        expect(
            (withLookup(full, { kind: "collection", id: "c0" }, true) as CoachLookupPreference).off,
        ).toHaveLength(MAX_LOOKUP_OFF - 1);
        expect(withLookup({ off: [], unreadable: true }, mega, true)).toBe("unreadable");
    });

    test("a converted database's switch moves to its collection", () => {
        const converted = carryLookupToCollection(off(mega), "mega.db3", "col-1");
        expect(converted).toEqual(off({ kind: "collection", id: "col-1" }));
        const untouched = off({ kind: "database", fileName: "other.db3" });
        expect(carryLookupToCollection(untouched, "mega.db3", "col-1")).toBe(untouched);
    });

    test("names a database by its collection, its opponent link, or its file name", () => {
        expect(
            lookupSourceOf(database("x.db3", "X", { collection: collection("col-1", "Club") })),
        ).toEqual({
            kind: "collection",
            id: "col-1",
        });
        expect(lookupSourceOf(database(OPPONENT_FILE, "Opponent"))).toEqual({
            kind: "opponent",
            linkId: OPPONENT_ID,
        });
        expect(lookupSourceOf(database("mega.db3", "Mega"))).toEqual(mega);
        // A refreshed opponent download keeps the link's switch.
        const refreshed = `opponent-${OPPONENT_ID}-ffffffff.db3`;
        expect(
            isLookupOn(
                off({ kind: "opponent", linkId: OPPONENT_ID }),
                lookupSourceOf(database(refreshed, "O")),
            ),
        ).toBe(false);
        expect(
            missingLookupSources(off(mega, { kind: "collection", id: "gone" }), [
                database("mega.db3", "Mega"),
            ]),
        ).toEqual([{ kind: "collection", id: "gone" }]);
        // A database the listing could not read is not missing.
        expect(
            missingLookupSources(
                off(
                    { kind: "database", fileName: "broken.db3" },
                    { kind: "opponent", linkId: OPPONENT_ID },
                ),
                [],
                ["broken.db3", OPPONENT_FILE],
            ),
        ).toEqual([]);
    });
});

describe("the turn's list", () => {
    test("lists every readable database not switched off, marks reference and own games, caps the count", () => {
        const club = collection("col-1", "Club games");
        const input = buildLookupInput(
            [
                database("mega.db3", "Mega 2024", { games: 9_000_000 }),
                database("off.db3", "Switched off"),
                database("broken.db3", "Broken", { failed: true }),
                database("x.db3", "untitled", { collection: club }),
                database("blank.db3", "   "),
            ],
            off({ kind: "database", fileName: "off.db3" }),
            handle("mega.db3"),
            new Set([databaseHandleKey(handle("index-col-1"))]),
        );
        expect(input.kind).toBe("list");
        if (input.kind !== "list") return;
        expect(
            input.databases.map((db) => [db.title, db.games, db.reference, db.ownGames]),
        ).toEqual([
            ["Mega 2024", 9_000_000, true, false],
            ["Club games", 10, false, true],
            ["blank.db3", 10, false, false],
        ]);

        const many = Array.from({ length: MAX_LOOKUP_DATABASES + 5 }, (_, i) =>
            database(`d${i}.db3`, `D${i}`),
        );
        const capped = buildLookupInput(many, DEFAULT_COACH_LOOKUP, null, new Set());
        expect(capped.kind === "list" && capped.databases.length).toBe(MAX_LOOKUP_DATABASES);
        const none = buildLookupInput(many, { off: [], unreadable: true }, null, new Set());
        expect(none).toEqual({ kind: "list", databases: [] });
    });

    test("omits a sourceKey past the native byte bound and still lists the database", () => {
        const long = `${"l".repeat(510)}.db3`;
        const input = buildLookupInput(
            [database(long, "Long")],
            DEFAULT_COACH_LOOKUP,
            null,
            new Set(),
        );
        expect(input.kind).toBe("list");
        if (input.kind !== "list") return;
        expect(input.databases).toHaveLength(1);
        expect(input.databases[0].title).toBe("Long");
        expect(input.databases[0].sourceKey).toBeUndefined();
        const short = buildLookupInput(
            [database("club.db3", "Club")],
            DEFAULT_COACH_LOOKUP,
            null,
            new Set(),
        );
        expect(short.kind === "list" && short.databases[0].sourceKey).toBe("database:club.db3");
    });

    test("omits sourceKey when two listed files share a name", () => {
        const first = database("games.db3", "Club A");
        first.file = handle("folder-a");
        const second = database("games.db3", "Club B");
        second.file = handle("folder-b");
        const unique = database("mega.db3", "Mega");
        const input = buildLookupInput(
            [first, second, unique],
            DEFAULT_COACH_LOOKUP,
            null,
            new Set(),
        );
        expect(input.kind).toBe("list");
        if (input.kind !== "list") return;
        expect(input.databases).toHaveLength(3);
        expect(input.databases[0].sourceKey).toBeUndefined();
        expect(input.databases[1].sourceKey).toBeUndefined();
        expect(input.databases[2].sourceKey).toBe("database:mega.db3");
        expect(input.databases.map((db) => db.title)).toEqual(["Club A", "Club B", "Mega"]);
    });

    test("the reference database follows the switch, and the listing is read only when needed", async () => {
        const reference = handle("mega.db3");
        const listing = vi.fn(async () => [database("mega.db3", "Mega")]);
        expect(await coachReferenceDb(reference, DEFAULT_COACH_LOOKUP, listing)).toBe(reference);
        expect(listing).not.toHaveBeenCalled();
        expect(
            await coachReferenceDb(
                reference,
                off({ kind: "database", fileName: "mega.db3" }),
                listing,
            ),
        ).toBeNull();
        expect(
            await coachReferenceDb(
                reference,
                off({ kind: "database", fileName: "other.db3" }),
                listing,
            ),
        ).toBe(reference);
        // A reference database the listing does not hold cannot be told apart: it is not sent.
        expect(
            await coachReferenceDb(
                handle("retired.db3"),
                off({ kind: "database", fileName: "other.db3" }),
                listing,
            ),
        ).toBeNull();
        expect(
            await coachReferenceDb(reference, { off: [], unreadable: true }, listing),
        ).toBeNull();
        const failing = vi.fn(async () => {
            throw new Error("no listing");
        });
        expect(
            await coachReferenceDb(reference, off({ kind: "database", fileName: "x" }), failing),
        ).toBeNull();
        expect(await coachReferenceDb(null, DEFAULT_COACH_LOOKUP, listing)).toBeNull();
    });
});
