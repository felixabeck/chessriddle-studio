import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    searchFidePlayers: vi.fn(),
    getFidePlayerById: vi.fn(),
    getFideRatingHistory: vi.fn(),
}));

vi.mock("@/platform/native", () => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock("@/utils/lichess/fide", async () => {
    const actual =
        await vi.importActual<typeof import("@/utils/lichess/fide")>("@/utils/lichess/fide");
    return { ...actual, ...mocks };
});

import { RATING_SYSTEMS } from "./index";
import { fideRatingSystem, searchableFideName } from "./fide";

beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
});

describe("FIDE rating system", () => {
    test("is a registered rating system with the standard, rapid and blitz kinds", () => {
        expect(RATING_SYSTEMS).toContain(fideRatingSystem);
        expect(fideRatingSystem.kinds.map((kind) => kind.id)).toEqual([
            "standard",
            "rapid",
            "blitz",
        ]);
    });

    test("search sends nothing for names the native search cannot take as names", async () => {
        const cjk40 = "丁".repeat(40);
        expect(new TextEncoder().encode(cjk40).length).toBe(120);
        for (const name of ["", "   ", "?", "12345", "a".repeat(101), cjk40]) {
            await expect(fideRatingSystem.search(name)).resolves.toEqual([]);
            expect(searchableFideName(name)).toBeNull();
        }
        expect(mocks.searchFidePlayers).not.toHaveBeenCalled();
    });

    test("search sends a trimmed name of exactly 100 bytes and maps every candidate", async () => {
        const name = "a".repeat(100);
        mocks.searchFidePlayers.mockResolvedValue([
            {
                id: 1,
                name: "Mueller, Ralf",
                federation: "GER",
                year: 1969,
                title: "FM",
                standard: 2309,
                rapid: null,
                blitz: 2242,
                photo: null,
            },
            { id: 2, name: "Mueller, Klaus", standard: 0 },
        ]);

        const found = await fideRatingSystem.search(`  ${name} `);

        expect(mocks.searchFidePlayers).toHaveBeenCalledExactlyOnceWith(name);
        expect(found).toEqual([
            {
                id: "1",
                name: "Mueller, Ralf",
                federation: "GER",
                title: "FM",
                birthYear: 1969,
                photo: undefined,
                ratings: { standard: 2309, rapid: null, blitz: 2242 },
            },
            {
                id: "2",
                name: "Mueller, Klaus",
                federation: undefined,
                title: undefined,
                birthYear: undefined,
                photo: undefined,
                ratings: { standard: null, rapid: null, blitz: null },
            },
        ]);
    });

    test("player and history go by ID, and the profile link names the ID", async () => {
        mocks.getFidePlayerById.mockResolvedValue({
            id: 1503014,
            name: "Carlsen, Magnus",
            standard: 2823,
            photo: { small: "https://image.lichess.org/x.webp" },
        });
        mocks.getFideRatingHistory.mockResolvedValue({ standard: [], rapid: [], blitz: [] });

        await expect(fideRatingSystem.player("1503014")).resolves.toMatchObject({
            id: "1503014",
            photo: "https://image.lichess.org/x.webp",
            ratings: { standard: 2823, rapid: null, blitz: null },
        });
        await expect(fideRatingSystem.history?.("1503014")).resolves.toEqual({
            standard: [],
            rapid: [],
            blitz: [],
        });
        expect(mocks.getFidePlayerById).toHaveBeenCalledWith("1503014");
        expect(mocks.getFideRatingHistory).toHaveBeenCalledWith("1503014");
        expect(fideRatingSystem.profileUrl("1503014")).toBe(
            "https://ratings.fide.com/profile/1503014",
        );
    });

    test("only digit IDs of up to 12 digits are valid", () => {
        expect(fideRatingSystem.isValidId("1503014")).toBe(true);
        expect(fideRatingSystem.isValidId("")).toBe(false);
        expect(fideRatingSystem.isValidId("abc")).toBe(false);
        expect(fideRatingSystem.isValidId("1234567890123")).toBe(false);
    });
});
