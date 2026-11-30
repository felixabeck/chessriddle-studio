import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    logError: vi.fn(),
    getPublicLichessJson: vi.fn(),
}));

vi.mock("@/platform/native", () => ({
    error: mocks.logError,
}));

vi.mock("@/platform/tauri", async () => {
    const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
    return {
        ...actual,
        tauri: { ...actual.tauri, getPublicLichessJson: mocks.getPublicLichessJson },
    };
});

import {
    decodeFideRatings,
    getFidePlayerById,
    getFideRatingHistory,
    MAX_FIDE_CANDIDATES,
    searchFidePlayers,
} from "./fide";

describe("FIDE player responses", () => {
    // The search answers a list, the ID lookup one record; both validate every record.
    function lookup(query: string) {
        return /^[0-9]+$/.test(query) ? getFidePlayerById(query) : searchFidePlayers(query);
    }

    const player = {
        id: 1503014,
        name: "Ding Liren 丁立人",
        federation: "CHN",
        title: "GM",
        year: 1992,
        standard: 2780,
        rapid: 2776,
        blitz: 2787,
        photo: { small: "https://example.com/player.jpg", credit: "FIDE" },
        inactive: false,
    };
    const malformedPlayer = { id: 42, name: { unexpected: "object" }, standard: 2300 };

    beforeEach(() => {
        mocks.logError.mockReset().mockResolvedValue(undefined);
        mocks.getPublicLichessJson.mockReset();
    });

    test("accepts an ID lookup with a Unicode name, photo and extra fields", async () => {
        mocks.getPublicLichessJson.mockResolvedValue(JSON.stringify(player));

        await expect(getFidePlayerById("1503014")).resolves.toEqual(player);

        expect(mocks.getPublicLichessJson).toHaveBeenCalledExactlyOnceWith({
            kind: "fide",
            query: "1503014",
        });
        expect(mocks.logError).not.toHaveBeenCalled();
    });

    test("accepts a sparse profile with a null year", async () => {
        const sparsePlayer = {
            id: 42,
            name: "Test Player",
            federation: "NOR",
            year: null,
            standard: 2300,
            blitz: 2200,
        };
        mocks.getPublicLichessJson.mockResolvedValue(JSON.stringify(sparsePlayer));

        await expect(getFidePlayerById("42")).resolves.toEqual(sparsePlayer);
    });

    test("accepts null for every nullable profile field", async () => {
        const nullFieldsPlayer = {
            ...player,
            federation: null,
            title: null,
            year: null,
            standard: null,
            rapid: null,
            blitz: null,
            photo: null,
        };
        mocks.getPublicLichessJson.mockResolvedValue(JSON.stringify(nullFieldsPlayer));

        await expect(getFidePlayerById("1503014")).resolves.toEqual(nullFieldsPlayer);
    });

    test("accepts a photo with a null small image", async () => {
        const nullSmallPhotoPlayer = { ...player, photo: { small: null } };
        mocks.getPublicLichessJson.mockResolvedValue(JSON.stringify(nullSmallPhotoPlayer));

        await expect(getFidePlayerById("1503014")).resolves.toEqual(nullSmallPhotoPlayer);
    });

    test("returns every search result and forwards the Unicode query unchanged", async () => {
        mocks.getPublicLichessJson.mockResolvedValue(
            JSON.stringify([player, { id: 42, name: "Another Player" }]),
        );

        await expect(searchFidePlayers("Ding Liren 丁立人")).resolves.toEqual([
            player,
            { id: 42, name: "Another Player" },
        ]);

        expect(mocks.getPublicLichessJson).toHaveBeenCalledExactlyOnceWith({
            kind: "fide",
            query: "Ding Liren 丁立人",
        });
    });

    test("returns no candidates when the search finds nobody, without logging", async () => {
        mocks.getPublicLichessJson.mockResolvedValue("[]");

        await expect(searchFidePlayers("Unknown Player")).resolves.toEqual([]);

        expect(mocks.logError).not.toHaveBeenCalled();
    });

    test.each([
        {
            label: "search entry with an object name",
            query: "Test Player",
            payload: [malformedPlayer],
        },
        { label: "ID lookup with an object name", query: "42", payload: malformedPlayer },
        { label: "ID lookup returning an array", query: "1503014", payload: [player] },
        { label: "search returning an object", query: "Test Player", payload: player },
        { label: "numeric title", query: "1503014", payload: { ...player, title: 5 } },
        {
            label: "standard rating object",
            query: "1503014",
            payload: { ...player, standard: { unexpected: "object" } },
        },
        {
            label: "rapid rating object",
            query: "1503014",
            payload: { ...player, rapid: { unexpected: "object" } },
        },
        {
            label: "blitz rating object",
            query: "1503014",
            payload: { ...player, blitz: { unexpected: "object" } },
        },
        {
            label: "photo with a numeric small image",
            query: "1503014",
            payload: { ...player, photo: { small: 5 } },
        },
        { label: "numeric federation", query: "1503014", payload: { ...player, federation: 7 } },
        { label: "string ID", query: "1503014", payload: { ...player, id: "1503014" } },
    ])("rejects $label and logs once", async ({ query, payload }) => {
        mocks.getPublicLichessJson.mockResolvedValue(JSON.stringify(payload));

        await expect(lookup(query)).rejects.toThrow(/invalid response/);

        expect(mocks.logError).toHaveBeenCalledExactlyOnceWith("FIDE player response was rejected");
    });

    test.each(["1e3", " 42", "1.5", "0x10"])(
        "parses %j as a search and forwards it unchanged",
        async (query) => {
            mocks.getPublicLichessJson.mockResolvedValue(JSON.stringify([player]));

            await expect(searchFidePlayers(query)).resolves.toEqual([player]);

            expect(mocks.getPublicLichessJson).toHaveBeenCalledExactlyOnceWith({
                kind: "fide",
                query,
            });
        },
    );
});

describe("FIDE rating system requests", () => {
    beforeEach(() => {
        mocks.logError.mockReset().mockResolvedValue(undefined);
        mocks.getPublicLichessJson.mockReset();
    });

    test("search returns every candidate up to the bound, in Lichess order", async () => {
        const candidates = Array.from({ length: MAX_FIDE_CANDIDATES + 1 }, (_, index) => ({
            id: index + 1,
            name: `Mueller, Player ${index + 1}`,
        }));
        mocks.getPublicLichessJson.mockResolvedValue(JSON.stringify(candidates));

        const found = await searchFidePlayers("Mueller");

        expect(found).toHaveLength(MAX_FIDE_CANDIDATES);
        expect(found.map((player) => player.id)).toEqual(
            candidates.slice(0, MAX_FIDE_CANDIDATES).map((player) => player.id),
        );
        expect(mocks.getPublicLichessJson).toHaveBeenCalledExactlyOnceWith({
            kind: "fide",
            query: "Mueller",
        });
    });

    test("lookup by ID returns that player and rejects a malformed record", async () => {
        mocks.getPublicLichessJson.mockResolvedValueOnce(
            JSON.stringify({ id: 1503014, name: "Carlsen, Magnus", standard: 2823 }),
        );
        await expect(getFidePlayerById("1503014")).resolves.toMatchObject({
            id: 1503014,
            name: "Carlsen, Magnus",
        });
        expect(mocks.getPublicLichessJson).toHaveBeenLastCalledWith({
            kind: "fide",
            query: "1503014",
        });

        mocks.getPublicLichessJson.mockResolvedValueOnce("[]");
        await expect(getFidePlayerById("1503014")).rejects.toThrow(/invalid response/);
    });

    test("decodes packed monthly ratings, drops implausible entries and sorts by month", () => {
        expect(
            decodeFideRatings([
                2002012127, 2001042064, 2001132000, 1969122000, 2001070000, 2001073501, 2001072084,
                -5, 2001072090,
            ]),
        ).toEqual([
            { month: "2001-04", rating: 2064 },
            { month: "2001-07", rating: 2090 },
            { month: "2002-01", rating: 2127 },
        ]);
    });

    test("history requests the ratings endpoint and decodes each kind", async () => {
        mocks.getPublicLichessJson.mockResolvedValue(
            JSON.stringify({ standard: [2001042064], blitz: [2010012810, 2009122800] }),
        );

        await expect(getFideRatingHistory("1503014")).resolves.toEqual({
            standard: [{ month: "2001-04", rating: 2064 }],
            rapid: [],
            blitz: [
                { month: "2009-12", rating: 2800 },
                { month: "2010-01", rating: 2810 },
            ],
        });
        expect(mocks.getPublicLichessJson).toHaveBeenCalledExactlyOnceWith({
            kind: "fide_ratings",
            player_id: "1503014",
        });
    });

    test("a history response failing the schema rejects and is logged", async () => {
        mocks.getPublicLichessJson.mockResolvedValue(JSON.stringify({ standard: ["2001042064"] }));

        await expect(getFideRatingHistory("1503014")).rejects.toThrow(/invalid response/);
        expect(mocks.logError).toHaveBeenCalled();
    });
});
