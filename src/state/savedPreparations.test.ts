import { describe, expect, test } from "vitest";
import { opponentDatabaseFilename } from "./opponentLinks";
import {
    boundedTicks,
    defaultPreparationSettings,
    findSavedPreparation,
    MAX_PROGRESS_POSITIONS,
    MAX_SAVED_PREPARATIONS,
    MAX_SAVED_TICKS,
    type SavedPreparation,
    savedPreparationsSchema,
    type StartedPreparation,
    withoutSavedPreparation,
    withSavedSettings,
    withStartedPreparation,
} from "./savedPreparations";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 20);
const id = (index: number) => `0123abcd-0000-4000-8000-${String(index).padStart(12, "0")}`;
const digest = (index: number) => index.toString(16).padStart(16, "0");

function started(overrides: Partial<StartedPreparation> = {}): StartedPreparation {
    return {
        playerName: "Pressler, Paul",
        database: "mega.db3",
        opponentColor: "white",
        period: "auto",
        source: "otb",
        minGames: 1,
        scope: "fill",
        minutes: 10,
        choices: {},
        ticks: { groups: {}, lines: {} },
        positions: [digest(1)],
        ...overrides,
    };
}

const one = (overrides?: Partial<StartedPreparation>, now = NOW) =>
    withStartedPreparation([], started(overrides), now, id(1));

describe("the stored list", () => {
    test("reads back what a start stored", () => {
        const entries = one({
            period: null,
            choices: { board: "c5" },
            ticks: { groups: { [digest(2)]: false }, lines: { [digest(3)]: true } },
        });
        expect(savedPreparationsSchema.parse(JSON.parse(JSON.stringify(entries)))).toEqual(entries);
    });

    test("drops broken and repeated elements and keeps the newest of one owner", () => {
        const [good] = one();
        const other = { ...good, id: id(2), opponentColor: "black" };
        const newer = { ...good, id: id(3), playerName: "PRESSLER, paul" };
        expect(
            savedPreparationsSchema.parse([
                null,
                { ...good, minutes: 7 },
                { ...good, database: "x".repeat(256) },
                good,
                { ...other, id: good.id },
                newer,
                other,
            ]),
        ).toEqual([newer, other]);
        expect(savedPreparationsSchema.parse("broken")).toEqual([]);
    });

    test("cuts ticks and positions that are too many or no digests", () => {
        const [good] = one();
        const [read] = savedPreparationsSchema.parse([
            {
                ...good,
                ticks: {
                    groups: { nonsense: true, [digest(1)]: "yes", [digest(2)]: true },
                    lines: 5,
                },
                positions: [
                    "nonsense",
                    ...Array.from({ length: MAX_PROGRESS_POSITIONS + 5 }, (_, index) =>
                        digest(index),
                    ),
                ],
            },
        ]);
        expect(read.ticks).toEqual({ groups: { [digest(2)]: true }, lines: {} });
        expect(read.positions).toHaveLength(MAX_PROGRESS_POSITIONS);
        const many = Object.fromEntries(
            Array.from({ length: MAX_SAVED_TICKS + 20 }, (_, index) => [digest(index), true]),
        );
        const { groups, lines } = boundedTicks({ groups: { [digest(999)]: false }, lines: many });
        expect(groups).toEqual({ [digest(999)]: false });
        expect(Object.keys(lines)).toHaveLength(MAX_SAVED_TICKS - 1);
        expect(lines).toHaveProperty(digest(MAX_SAVED_TICKS + 19));
    });
});

describe("an opponent known by online games only", () => {
    const LINK = "11111111-1111-4111-8111-111111111111";
    const OTHER_LINK = "22222222-2222-4222-8222-222222222222";
    const before = opponentDatabaseFilename(LINK, "aaaaaaaa");
    const after = opponentDatabaseFilename(LINK, "bbbbbbbb");

    test("keeps the preparation when an update replaced the file", () => {
        const entries = one({ database: before });
        const owner = started({ database: after });
        expect(findSavedPreparation(entries, owner)?.id).toBe(id(1));
        expect(withSavedSettings(entries, owner, { minGames: 5 })[0].minGames).toBe(5);
        const again = withStartedPreparation(entries, owner, NOW + DAY, id(2));
        expect(again).toHaveLength(1);
        expect(again[0]).toMatchObject({ id: id(1), startedAt: NOW, database: after });
        expect(
            findSavedPreparation(
                entries,
                started({ database: opponentDatabaseFilename(OTHER_LINK, "aaaaaaaa") }),
            ),
        ).toBeUndefined();
    });

    test("reads the newest of the entries earlier versions stored for each file", () => {
        const [old] = one({ database: before });
        const newest = { ...old, id: id(2), database: after, updatedAt: NOW + DAY };
        const other = {
            ...old,
            id: id(3),
            database: opponentDatabaseFilename(OTHER_LINK, "a1b2c3d4"),
        };
        expect(savedPreparationsSchema.parse([old, other, newest])).toEqual([other, newest]);
    });
});

describe("a started preparation", () => {
    test("belongs to one name, database and colour", () => {
        const entries = withStartedPreparation(
            one(),
            started({ opponentColor: "black" }),
            NOW,
            id(2),
        );
        expect(entries.map((entry) => entry.id)).toEqual([id(1), id(2)]);
        expect(
            findSavedPreparation(entries, {
                playerName: " pressler, PAUL",
                database: "mega.db3",
                opponentColor: "black",
            })?.id,
        ).toBe(id(2));
        expect(findSavedPreparation(entries, started({ database: "other.db3" }))).toBeUndefined();
    });

    test("goes on from its first start and becomes the newest", () => {
        const two = withStartedPreparation(one(), started({ playerName: "Doe" }), NOW + 1, id(2));
        const again = withStartedPreparation(two, started({ minutes: 20 }), NOW + 5 * DAY, id(3));
        expect(again.map((entry) => entry.id)).toEqual([id(2), id(1)]);
        expect(again[1]).toMatchObject({ startedAt: NOW, updatedAt: NOW + 5 * DAY, minutes: 20 });
    });

    test("begins anew after a month without a start", () => {
        const month = NOW + 30 * DAY;
        expect(withStartedPreparation(one(), started(), month, id(2))[0].startedAt).toBe(NOW);
        expect(withStartedPreparation(one(), started(), month + 1, id(2))[0].startedAt).toBe(
            month + 1,
        );
    });

    test("drops the least recent of too many and refuses a name that cannot be stored", () => {
        let entries: SavedPreparation[] = [];
        for (let index = 0; index <= MAX_SAVED_PREPARATIONS; index += 1) {
            entries = withStartedPreparation(
                entries,
                started({ playerName: `Player ${index}` }),
                NOW + index,
                id(index),
            );
        }
        expect(entries).toHaveLength(MAX_SAVED_PREPARATIONS);
        expect(entries[0].playerName).toBe("Player 1");
        expect(withStartedPreparation(entries, started({ playerName: " " }), NOW, id(99))).toEqual(
            entries,
        );
    });

    test("stores only what reads back: the newest choices and a trimmed name", () => {
        const choices = Object.fromEntries(
            Array.from({ length: 30 }, (_, index) => [`board ${index}`, "c5"]),
        );
        expect(Object.keys(defaultPreparationSettings(choices, 10).choices)).toHaveLength(20);
        const padded = `  ${"x".repeat(200)} `;
        const entries = one({ choices, playerName: padded });
        expect(savedPreparationsSchema.parse(JSON.parse(JSON.stringify(entries)))).toEqual(entries);
        expect(Object.keys(entries[0].choices)).toHaveLength(20);
        expect(entries[0].choices).toHaveProperty("board 29");
        const changed = withSavedSettings(
            entries,
            { ...started(), playerName: padded },
            { choices },
        );
        expect(Object.keys(changed[0].choices)).toHaveLength(20);
        expect(savedPreparationsSchema.parse([{ ...entries[0], playerName: "  " }])).toEqual([]);
    });

    test("changes settings of its own entry only, and can be removed", () => {
        const both = withStartedPreparation(one(), started({ opponentColor: "black" }), NOW, id(2));
        const changed = withSavedSettings(both, started(), { minGames: 5 });
        expect(changed.map((entry) => entry.minGames)).toEqual([5, 1]);
        expect(changed[0].updatedAt).toBe(NOW);
        expect(withoutSavedPreparation(changed, id(1)).map((entry) => entry.id)).toEqual([id(2)]);
    });
});
