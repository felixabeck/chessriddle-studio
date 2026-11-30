import { describe, expect, test, vi } from "vitest";
import { createZodStorage } from "@/state/utils";
import {
    findPlayerRatingLink,
    linkedRatingId,
    MAX_IDS_PER_PLAYER,
    MAX_PLAYER_RATING_LINKS,
    PLAYER_RATING_LINKS_STORAGE_KEY,
    type PlayerRatingLink,
    playerRatingLinksSchema,
    withoutRatingId,
    withRatingId,
} from "./playerRatingLinks";

vi.mock("@/platform/native", () => ({ warn: vi.fn(), error: vi.fn() }));

const carlsen: PlayerRatingLink = {
    playerName: "Carlsen, Magnus",
    ids: [{ system: "fide", id: "1503014" }],
};

function linked(links: PlayerRatingLink[], name: string, system: string, id: string) {
    const change = withRatingId(links, name, system, id);
    if (!change.ok) throw new Error(`refused: ${change.reason}`);
    return change.links;
}

function memoryStorage() {
    const backing = new Map<string, string>();
    return {
        backing,
        storage: {
            getItem: (k: string) => backing.get(k) ?? null,
            setItem: (k: string, v: string) => backing.set(k, v),
            removeItem: (k: string) => backing.delete(k),
            clear: () => backing.clear(),
            key: () => null,
            length: 0,
        } satisfies Storage,
    };
}

describe("playerRatingLinksSchema", () => {
    test("a valid stored value parses to itself", () => {
        const stored = [
            carlsen,
            { playerName: "Mueller, Ralf", ids: [{ system: "fide", id: "4606612" }] },
        ];
        expect(playerRatingLinksSchema.parse(stored)).toEqual(stored);
    });

    test("a corrupt entry drops alone", () => {
        expect(playerRatingLinksSchema.parse([{ playerName: 5, ids: [] }, carlsen, "x"])).toEqual([
            carlsen,
        ]);
    });

    test("an invalid FIDE ID drops while a valid sibling ID stays", () => {
        const parsed = playerRatingLinksSchema.parse([
            {
                playerName: "Carlsen, Magnus",
                ids: [
                    { system: "fide", id: "abc" },
                    { system: "dwz", id: "10001-123" },
                    { system: "Bad System", id: "1" },
                    { system: "fide", id: "1503014" },
                ],
            },
        ]);
        expect(parsed).toEqual([
            {
                playerName: "Carlsen, Magnus",
                ids: [
                    { system: "dwz", id: "10001-123" },
                    { system: "fide", id: "1503014" },
                ],
            },
        ]);
    });

    test("an entry without a valid ID, a placeholder name or a repeated name is removed", () => {
        expect(
            playerRatingLinksSchema.parse([
                { playerName: "Nobody", ids: [{ system: "fide", id: "x" }] },
                { playerName: "?", ids: [{ system: "fide", id: "1" }] },
                carlsen,
                { playerName: " carlsen, MAGNUS ", ids: [{ system: "fide", id: "2" }] },
            ]),
        ).toEqual([carlsen]);
    });

    test("an unknown system within the bounds is kept", () => {
        const stored = [{ playerName: "Smith, John", ids: [{ system: "ecf", id: "123456A" }] }];
        expect(playerRatingLinksSchema.parse(stored)).toEqual(stored);
    });

    test("only the last entries within the bound are kept", () => {
        const stored = Array.from({ length: MAX_PLAYER_RATING_LINKS + 1 }, (_, index) => ({
            playerName: `Player ${index}`,
            ids: [{ system: "fide", id: String(index + 1) }],
        }));
        const parsed = playerRatingLinksSchema.parse(stored);
        expect(parsed).toHaveLength(MAX_PLAYER_RATING_LINKS);
        expect(parsed[0].playerName).toBe("Player 1");
    });

    test("anything but a list reads as no links", () => {
        expect(playerRatingLinksSchema.parse({ playerName: "x" })).toEqual([]);
    });
});

describe("rating link changes", () => {
    test("linking adds a player and finds them by normalised name", () => {
        const links = linked([], "  Carlsen, Magnus ", "fide", "1503014");
        expect(links).toEqual([carlsen]);
        expect(findPlayerRatingLink(links, "CARLSEN, magnus")).toEqual(carlsen);
        expect(linkedRatingId(links, "carlsen, magnus", "fide")).toBe("1503014");
        expect(linkedRatingId(links, "carlsen, magnus", "dwz")).toBeUndefined();
    });

    test("a second FIDE ID replaces the first and makes the link the most recent", () => {
        const links = linked(
            linked([carlsen], "Other", "fide", "7"),
            "Carlsen, Magnus",
            "fide",
            "42",
        );
        expect(links).toEqual([
            { playerName: "Other", ids: [{ system: "fide", id: "7" }] },
            { playerName: "Carlsen, Magnus", ids: [{ system: "fide", id: "42" }] },
        ]);
    });

    test("linking a 501st player evicts the least recently changed", () => {
        let links: PlayerRatingLink[] = [];
        for (let index = 0; index <= MAX_PLAYER_RATING_LINKS; index++) {
            links = linked(links, `Player ${index}`, "fide", String(index + 1));
        }
        expect(links).toHaveLength(MAX_PLAYER_RATING_LINKS);
        expect(findPlayerRatingLink(links, "Player 0")).toBeUndefined();
        expect(findPlayerRatingLink(links, `Player ${MAX_PLAYER_RATING_LINKS}`)).toBeDefined();
    });

    test("names and IDs the store would not read back are refused", () => {
        for (const name of ["", "   ", "?", "x".repeat(201)]) {
            expect(withRatingId([], name, "fide", "1")).toEqual({
                ok: false,
                reason: "playerName",
            });
        }
        expect(withRatingId([], "Carlsen", "fide", "abc")).toEqual({ ok: false, reason: "id" });
        expect(withRatingId([], "Carlsen", "fide", "1234567890123")).toEqual({
            ok: false,
            reason: "id",
        });
        expect(withRatingId([], "Carlsen", "Not A System", "1")).toEqual({
            ok: false,
            reason: "id",
        });
    });

    test("a player with the most IDs cannot gain another system", () => {
        let links: PlayerRatingLink[] = [];
        for (let index = 0; index < MAX_IDS_PER_PLAYER; index++) {
            links = linked(links, "Busy", `system-${index}`, "1");
        }
        expect(withRatingId(links, "Busy", "fide", "1")).toEqual({ ok: false, reason: "full" });
        expect(withRatingId(links, "Busy", "system-0", "2").ok).toBe(true);
    });

    test("unlinking removes one system and the link once it has none", () => {
        const both = linked([carlsen], "Carlsen, Magnus", "dwz", "10001-1");
        expect(withoutRatingId(both, "carlsen, magnus", "fide")).toEqual([
            { playerName: "Carlsen, Magnus", ids: [{ system: "dwz", id: "10001-1" }] },
        ]);
        expect(withoutRatingId([carlsen], "Carlsen, Magnus", "fide")).toEqual([]);
        expect(withoutRatingId([carlsen], "Somebody", "fide")).toEqual([carlsen]);
    });
});

describe("stored rating links", () => {
    test("the storage reads back what it wrote and treats non-JSON text as no links", () => {
        const { backing, storage } = memoryStorage();
        const zodStorage = createZodStorage(playerRatingLinksSchema, storage);

        expect(zodStorage.getItem(PLAYER_RATING_LINKS_STORAGE_KEY, [])).toEqual([]);
        zodStorage.setItem(PLAYER_RATING_LINKS_STORAGE_KEY, [carlsen]);
        expect(zodStorage.getItem(PLAYER_RATING_LINKS_STORAGE_KEY, [])).toEqual([carlsen]);

        backing.set(PLAYER_RATING_LINKS_STORAGE_KEY, "{not json");
        expect(zodStorage.getItem(PLAYER_RATING_LINKS_STORAGE_KEY, [])).toEqual([]);
    });
});
