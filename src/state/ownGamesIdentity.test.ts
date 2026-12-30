import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ChessComStats } from "@/utils/chess.com/api";
import type { LichessAccount } from "@/utils/lichess/api";
import type { Session } from "@/utils/session";

const mocks = vi.hoisted(() => ({
    warn: vi.fn(),
    reportPersistError: vi.fn(),
}));

vi.mock("@/platform/native", () => ({
    error: vi.fn(),
    warn: mocks.warn,
    info: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
}));
vi.mock("@/state/persistError", () => ({
    reportPersistError: mocks.reportPersistError,
}));
vi.mock("@/i18n", () => ({
    default: {
        t: (key: string, options?: { cause?: string }) =>
            options?.cause === undefined ? key : `${key}: ${options.cause}`,
    },
}));

import { effectiveOwnNamesAtom, ownGamesIdentityAtom, sessionsAtom } from "./atoms";
import {
    addOwnName,
    classifyOwnSides,
    EMPTY_OWN_GAMES_IDENTITY,
    effectiveOwnNames,
    excludeGameSource,
    includeGameSource,
    isExcludedGameSource,
    isMarkedGameSource,
    MAX_MARKED_COLLECTION_ID_BYTES,
    MAX_MARKED_DATABASE_FILE_NAME_BYTES,
    MAX_MARKED_SOURCES,
    MAX_OWN_NAME_LENGTH,
    MAX_OWN_NAMES,
    MAX_SOURCE_ID_BYTES,
    type MarkedGameSource,
    markedGameSourceKey,
    markGameSource,
    matchUserSide,
    seedOwnOrientation,
    normalizeOwnName,
    OWN_GAMES_IDENTITY_STORAGE_KEY,
    ownGamesIdentitySchema,
    removeOwnName,
    unmarkGameSource,
    utf8ByteLength,
} from "./ownGamesIdentity";

function makeLichessSession(username: string, alias?: string): Session {
    return {
        updatedAt: 1,
        alias,
        lichess: { username, account: {} as LichessAccount },
    };
}

function makeChessComSession(username: string, alias?: string): Session {
    return {
        updatedAt: 1,
        alias,
        chessCom: { username, stats: {} as ChessComStats },
    };
}

beforeEach(() => {
    localStorage.clear();
    mocks.warn.mockClear();
    mocks.reportPersistError.mockClear();
    vi.restoreAllMocks();
});

describe("normalizeOwnName and matching", () => {
    test("folds Unicode case and compatibility forms and trims surrounding whitespace", () => {
        expect(normalizeOwnName("  Müller  ")).toBe("müller");
        expect(normalizeOwnName("MÜLLER")).toBe("müller");
        // Decomposed e + combining acute vs precomposed é
        expect(normalizeOwnName("Jose\u0301")).toBe(normalizeOwnName("JOSÉ"));
        // Cyrillic and Greek
        expect(normalizeOwnName("  ИВАН  ")).toBe("иван");
        expect(normalizeOwnName("ΑΛΕΞ")).toBe("αλεξ");
        // Fullwidth compatibility characters
        expect(normalizeOwnName("Ａｌｉｃｅ")).toBe("alice");
    });

    test('reads the database form "Last, First" and "First Last" as the same player', () => {
        expect(normalizeOwnName("Beck, Felix")).toBe("felix beck");
        expect(normalizeOwnName("Felix Beck")).toBe("felix beck");
        expect(normalizeOwnName("  BECK ,Felix  ")).toBe("felix beck");
        expect(normalizeOwnName("Felix   Beck")).toBe("felix beck");
        expect(normalizeOwnName("van der Berg, Anna Maria")).toBe("anna maria van der berg");
        // One part only, or more than one comma: nothing is reordered.
        expect(normalizeOwnName("Beck,")).toBe("beck");
        expect(normalizeOwnName("Beck, Felix, Dr.")).toBe("beck, felix, dr.");
        expect(normalizeOwnName(" , ")).toBeNull();
        expect(normalizeOwnName("Unknown, ")).toBeNull();

        // The name typed on the Coach page matches the games of a database either way round.
        const typed = effectiveOwnNames(["Felix Beck"], []);
        expect(matchUserSide("Beck, Felix", "Linseisen, Stefan", typed)).toBe("white");
        expect(matchUserSide("Linseisen, Stefan", "Beck, Felix", typed)).toBe("black");
        const stored = effectiveOwnNames(["Beck, Felix"], []);
        expect(matchUserSide("Felix Beck", "Stefan Linseisen", stored)).toBe("white");
        expect(matchUserSide("Beck, Franz", "Linseisen, Stefan", typed)).toBeNull();

        // Both spellings are one entry in the list of own names.
        const once = addOwnName(EMPTY_OWN_GAMES_IDENTITY, "Felix Beck");
        expect(addOwnName(once, "Beck, Felix")).toBe(once);
        expect(removeOwnName(once, "Beck, Felix").names).toEqual([]);
    });

    test("classifies a game as White's, Black's, both players' or neither's", () => {
        const ownNames = effectiveOwnNames(["Felix Beck"], []);
        expect(classifyOwnSides("Beck, Felix", "Linseisen, Stefan", ownNames)).toBe("white");
        expect(classifyOwnSides("Linseisen, Stefan", "Felix Beck", ownNames)).toBe("black");
        expect(classifyOwnSides("Beck, Felix", "Felix Beck", ownNames)).toBe("both");
        expect(classifyOwnSides("Linseisen, Stefan", "Unknown", ownNames)).toBe("none");
        expect(classifyOwnSides(null, undefined, ownNames)).toBe("none");

        // Only a game with exactly one own side has a side to review.
        expect(matchUserSide("Beck, Felix", "Felix Beck", ownNames)).toBeNull();
        expect(matchUserSide("Linseisen, Stefan", "Unknown", ownNames)).toBeNull();
        expect(matchUserSide("Beck, Felix", "Linseisen, Stefan", ownNames)).toBe("white");
        expect(matchUserSide("Linseisen, Stefan", "Felix Beck", ownNames)).toBe("black");
    });

    test.each(["", "   ", "?", " ? ", "Unknown", "UNKNOWN", "unknown", "  Unknown  "])(
        "excludes placeholder name %j",
        (placeholder) => {
            expect(normalizeOwnName(placeholder)).toBeNull();
        },
    );

    test("effectiveOwnNames combines stored names with Lichess, Chess.com, and alias names", () => {
        const names = effectiveOwnNames(
            ["  Müller  ", "?", "Unknown", ""],
            [
                makeLichessSession("LichessUser"),
                makeChessComSession("ChessComUser", "  My Alias  "),
            ],
        );
        expect(names).toEqual(new Set(["müller", "lichessuser", "chesscomuser", "my alias"]));
    });

    test("matchUserSide returns the side only when exactly one player matches", () => {
        const ownNames = effectiveOwnNames(["Müller", "Jose\u0301"], [makeLichessSession("Иван")]);

        expect(matchUserSide("MÜLLER", "Opponent", ownNames)).toBe("white");
        expect(matchUserSide("Opponent", "JOSÉ", ownNames)).toBe("black");
        expect(matchUserSide("  иван ", "Opponent", ownNames)).toBe("white");

        // Both match -> null
        expect(matchUserSide("müller", "иван", ownNames)).toBeNull();
        // Neither matches -> null
        expect(matchUserSide("Alice", "Bob", ownNames)).toBeNull();
        // Placeholders never match even if forced into the set
        const polluted = new Set(["", "?", "unknown", "alice"]);
        expect(matchUserSide("Unknown", "Bob", polluted)).toBeNull();
        expect(matchUserSide("?", "Bob", polluted)).toBeNull();
        expect(matchUserSide("", "Bob", polluted)).toBeNull();
    });

    test.each([
        ["the user as Black", { white: "Bob", black: "Me" }, "black"],
        ["the user as White", { white: "Me", black: "Bob" }, undefined],
        ["another player's game", { white: "Bob", black: "Alice" }, undefined],
        ["both players the user's", { white: "Me", black: "Alt" }, undefined],
        ["a side already set", { white: "Bob", black: "Me", orientation: "white" }, "white"],
    ] as const)("seedOwnOrientation: %s", (_case, game, expected) => {
        const headers: Parameters<typeof seedOwnOrientation>[0] = { ...game };

        seedOwnOrientation(headers, effectiveOwnNames(["Me", "Alt"], []));

        expect(headers.orientation).toBe(expected);
    });
});

describe("ownGamesIdentity pure helpers and bounds", () => {
    test("adds and removes own names while enforcing length, placeholder, duplicate, and count limits", () => {
        let state = EMPTY_OWN_GAMES_IDENTITY;
        state = addOwnName(state, "  Müller  ");
        expect(state.names).toEqual(["Müller"]);

        // Case/Unicode duplicate ignored
        expect(addOwnName(state, "MÜLLER")).toBe(state);
        // Placeholders and empty ignored
        expect(addOwnName(state, "")).toBe(state);
        expect(addOwnName(state, "   ")).toBe(state);
        expect(addOwnName(state, "?")).toBe(state);
        expect(addOwnName(state, "Unknown")).toBe(state);
        // Over 128 chars ignored; exact 128 chars accepted
        expect(addOwnName(state, "a".repeat(MAX_OWN_NAME_LENGTH + 1))).toBe(state);
        const exactMax = "b".repeat(MAX_OWN_NAME_LENGTH);
        state = addOwnName(state, exactMax);
        expect(state.names).toContain(exactMax);

        // Fill up to 16 names; 17th is ignored
        for (let i = state.names.length; i < MAX_OWN_NAMES; i++) {
            state = addOwnName(state, `Player ${i}`);
        }
        expect(state.names).toHaveLength(MAX_OWN_NAMES);
        expect(addOwnName(state, "Overflow Player")).toBe(state);

        // Remove by Unicode case-folded match
        state = removeOwnName(state, "müller");
        expect(state.names).not.toContain("Müller");
        expect(state.names).toHaveLength(MAX_OWN_NAMES - 1);
    });

    test("switches an account's source off and on again, keeping marked sources apart", () => {
        const account: MarkedGameSource = { kind: "collection", id: "account-col" };
        const marked: MarkedGameSource = { kind: "database", fileName: "mine.db3" };
        let state = markGameSource(EMPTY_OWN_GAMES_IDENTITY, marked);

        state = excludeGameSource(state, account);
        expect(isExcludedGameSource(state, account)).toBe(true);
        expect(isExcludedGameSource(state, { kind: "collection", id: "  account-col  " })).toBe(
            true,
        );
        expect(isExcludedGameSource(state, marked)).toBe(false);
        expect(state.sources).toEqual([marked]);
        // Excluding twice and an invalid source change nothing.
        expect(excludeGameSource(state, account)).toBe(state);
        expect(excludeGameSource(state, { kind: "collection", id: "   " })).toBe(state);

        const restored = includeGameSource(state, account);
        expect(isExcludedGameSource(restored, account)).toBe(false);
        expect(restored.excluded).toEqual([]);
        expect(includeGameSource(restored, account)).toBe(restored);
    });

    test("the newest exclusion always takes effect at the 64-source bound", () => {
        let state = EMPTY_OWN_GAMES_IDENTITY;
        for (let i = 0; i < MAX_MARKED_SOURCES; i++) {
            state = excludeGameSource(state, { kind: "collection", id: `col-${i}` });
        }
        expect(state.excluded).toHaveLength(MAX_MARKED_SOURCES);

        const newest: MarkedGameSource = { kind: "collection", id: "newest" };
        state = excludeGameSource(state, newest);
        expect(state.excluded).toHaveLength(MAX_MARKED_SOURCES);
        expect(isExcludedGameSource(state, newest)).toBe(true);
        expect(isExcludedGameSource(state, { kind: "collection", id: "col-0" })).toBe(false);
        expect(isExcludedGameSource(state, { kind: "collection", id: "col-1" })).toBe(true);
    });

    test("marks and unmarks collection and database sources within the 64-source bound", () => {
        let state = EMPTY_OWN_GAMES_IDENTITY;
        const col: MarkedGameSource = { kind: "collection", id: "col-1" };
        const db: MarkedGameSource = { kind: "database", fileName: "my-games.db3" };

        state = markGameSource(state, col);
        state = markGameSource(state, db);
        expect(isMarkedGameSource(state, col)).toBe(true);
        expect(isMarkedGameSource(state, db)).toBe(true);
        // Untrimmed inputs match the stored trimmed entries consistently.
        expect(isMarkedGameSource(state, { kind: "collection", id: "  col-1  " })).toBe(true);
        expect(isMarkedGameSource(state, { kind: "database", fileName: "  my-games.db3  " })).toBe(
            true,
        );
        // Duplicate ignored (including untrimmed form)
        expect(markGameSource(state, col)).toBe(state);
        expect(markGameSource(state, { kind: "collection", id: "  col-1  " })).toBe(state);
        // Empty id / fileName ignored
        expect(markGameSource(state, { kind: "collection", id: "   " })).toBe(state);
        expect(markGameSource(state, { kind: "database", fileName: "" })).toBe(state);

        // Cap at 64 sources
        for (let i = state.sources.length; i < MAX_MARKED_SOURCES; i++) {
            state = markGameSource(state, { kind: "database", fileName: `db-${i}.db3` });
        }
        expect(state.sources).toHaveLength(MAX_MARKED_SOURCES);
        expect(markGameSource(state, { kind: "database", fileName: "overflow.db3" })).toBe(state);

        // Unmark works with untrimmed input too
        state = unmarkGameSource(state, { kind: "collection", id: " col-1 " });
        expect(isMarkedGameSource(state, col)).toBe(false);
        expect(state.sources).toHaveLength(MAX_MARKED_SOURCES - 1);
    });

    test("enforces the shared 512-byte UTF-8 source-id limit including prefix for both kinds", () => {
        const exactAsciiDb: MarkedGameSource = {
            kind: "database",
            fileName: "a".repeat(MAX_MARKED_DATABASE_FILE_NAME_BYTES),
        };
        expect(utf8ByteLength(markedGameSourceKey(exactAsciiDb))).toBe(MAX_SOURCE_ID_BYTES);
        expect(markGameSource(EMPTY_OWN_GAMES_IDENTITY, exactAsciiDb).sources).toEqual([
            exactAsciiDb,
        ]);

        const overAsciiDb: MarkedGameSource = {
            kind: "database",
            fileName: "a".repeat(MAX_MARKED_DATABASE_FILE_NAME_BYTES + 1),
        };
        expect(utf8ByteLength(markedGameSourceKey(overAsciiDb))).toBe(MAX_SOURCE_ID_BYTES + 1);
        expect(markGameSource(EMPTY_OWN_GAMES_IDENTITY, overAsciiDb)).toBe(
            EMPTY_OWN_GAMES_IDENTITY,
        );

        // Multi-byte UTF-8: "棋" is 3 UTF-8 bytes; 167 * 3 + 2 = 503 bytes fits (total 512 bytes),
        // while 168 * 3 = 504 bytes (only 168 UTF-16 code units) exceeds the 512-byte native limit.
        const exactMultibyteDb: MarkedGameSource = {
            kind: "database",
            fileName: `${"棋".repeat(167)}ab`,
        };
        expect(utf8ByteLength(markedGameSourceKey(exactMultibyteDb))).toBe(MAX_SOURCE_ID_BYTES);
        expect(markGameSource(EMPTY_OWN_GAMES_IDENTITY, exactMultibyteDb).sources).toEqual([
            exactMultibyteDb,
        ]);

        const overMultibyteDb: MarkedGameSource = {
            kind: "database",
            fileName: "棋".repeat(168),
        };
        expect(utf8ByteLength(markedGameSourceKey(overMultibyteDb))).toBe(MAX_SOURCE_ID_BYTES + 1);
        expect(markGameSource(EMPTY_OWN_GAMES_IDENTITY, overMultibyteDb)).toBe(
            EMPTY_OWN_GAMES_IDENTITY,
        );

        const exactAsciiCol: MarkedGameSource = {
            kind: "collection",
            id: "c".repeat(MAX_MARKED_COLLECTION_ID_BYTES),
        };
        expect(utf8ByteLength(markedGameSourceKey(exactAsciiCol))).toBe(MAX_SOURCE_ID_BYTES);
        expect(markGameSource(EMPTY_OWN_GAMES_IDENTITY, exactAsciiCol).sources).toEqual([
            exactAsciiCol,
        ]);

        const overAsciiCol: MarkedGameSource = {
            kind: "collection",
            id: "c".repeat(MAX_MARKED_COLLECTION_ID_BYTES + 1),
        };
        expect(markGameSource(EMPTY_OWN_GAMES_IDENTITY, overAsciiCol)).toBe(
            EMPTY_OWN_GAMES_IDENTITY,
        );

        // Over-long stored entries are dropped on read like other invalid entries.
        const parsed = ownGamesIdentitySchema.parse({
            names: [],
            sources: [
                exactAsciiDb,
                overAsciiDb,
                overMultibyteDb,
                exactAsciiCol,
                overAsciiCol,
                { kind: "database", fileName: "ok.db3" },
            ],
        });
        expect(parsed.sources).toEqual([
            exactAsciiDb,
            exactAsciiCol,
            { kind: "database", fileName: "ok.db3" },
        ]);
    });
});

describe("ownGamesIdentitySchema and hydrated atom persistence", () => {
    test("rejects non-object corrupt values so storage resets to empty", () => {
        for (const raw of ["{broken", "null", "[]", "42", '"hello"']) {
            localStorage.setItem(OWN_GAMES_IDENTITY_STORAGE_KEY, raw);
            const store = createStore();
            store.sub(ownGamesIdentityAtom, () => {});
            expect(store.get(ownGamesIdentityAtom)).toEqual(EMPTY_OWN_GAMES_IDENTITY);
            expect(JSON.parse(localStorage.getItem(OWN_GAMES_IDENTITY_STORAGE_KEY)!)).toEqual(
                EMPTY_OWN_GAMES_IDENTITY,
            );
        }
    });

    test("repairs outdated shapes, invalid entries, duplicates, and over-limit arrays", () => {
        const overLimitNames = [
            "Alice",
            "alice",
            "?",
            "Unknown",
            "",
            "x".repeat(MAX_OWN_NAME_LENGTH + 1),
            42,
            ...Array.from({ length: 20 }, (_, i) => `User ${i}`),
        ];
        const overLimitSources = [
            { kind: "collection", id: "col-1" },
            { kind: "collection", id: "col-1" },
            { kind: "legacy", id: "old" },
            { kind: "database", fileName: "" },
            ...Array.from({ length: 70 }, (_, i) => ({
                kind: "database",
                fileName: `games-${i}.db3`,
            })),
        ];
        localStorage.setItem(
            OWN_GAMES_IDENTITY_STORAGE_KEY,
            JSON.stringify({
                version: 1,
                legacyField: true,
                names: overLimitNames,
                sources: overLimitSources,
            }),
        );

        const store = createStore();
        store.sub(ownGamesIdentityAtom, () => {});
        const value = store.get(ownGamesIdentityAtom);

        expect(value.names).toHaveLength(MAX_OWN_NAMES);
        expect(value.names[0]).toBe("Alice");
        expect(value.names[1]).toBe("User 0");
        expect(value.sources).toHaveLength(MAX_MARKED_SOURCES);
        expect(value.sources[0]).toEqual({ kind: "collection", id: "col-1" });
        expect(value.sources[1]).toEqual({ kind: "database", fileName: "games-0.db3" });

        // Outdated extra fields are stripped and repaired in storage
        const repaired = JSON.parse(localStorage.getItem(OWN_GAMES_IDENTITY_STORAGE_KEY)!);
        expect(repaired).toEqual(value);
        expect(repaired).not.toHaveProperty("version");
        expect(repaired).not.toHaveProperty("legacyField");
    });

    test("a value stored before exclusions existed reads with none, and stored exclusions are repaired", () => {
        expect(
            ownGamesIdentitySchema.parse({
                names: ["Felix"],
                sources: [{ kind: "database", fileName: "mine.db3" }],
            }),
        ).toEqual({
            names: ["Felix"],
            sources: [{ kind: "database", fileName: "mine.db3" }],
            excluded: [],
        });

        const parsed = ownGamesIdentitySchema.parse({
            names: [],
            sources: [],
            excluded: [
                { kind: "collection", id: "col-1" },
                { kind: "collection", id: " col-1 " },
                { kind: "legacy", id: "old" },
                "nonsense",
                ...Array.from({ length: 70 }, (_, i) => ({
                    kind: "database",
                    fileName: `account-${i}.db3`,
                })),
            ],
        });
        expect(parsed.excluded).toHaveLength(MAX_MARKED_SOURCES);
        expect(parsed.excluded[0]).toEqual({ kind: "collection", id: "col-1" });
        expect(parsed.excluded[1]).toEqual({ kind: "database", fileName: "account-0.db3" });
        expect(
            ownGamesIdentitySchema.parse({ names: [], sources: [], excluded: "x" }).excluded,
        ).toEqual([]);
    });

    test("outdated object without names/sources keys reads as empty", () => {
        expect(ownGamesIdentitySchema.parse({ version: 0, players: ["Alice"] })).toEqual(
            EMPTY_OWN_GAMES_IDENTITY,
        );
    });

    test("updating ownGamesIdentityAtom persists changes and updates effectiveOwnNamesAtom", () => {
        const store = createStore();
        store.sub(ownGamesIdentityAtom, () => {});
        store.set(sessionsAtom, [makeLichessSession("LichessMe")]);

        store.set(ownGamesIdentityAtom, (current) =>
            markGameSource(addOwnName(current, "Hand Name"), { kind: "collection", id: "c-42" }),
        );

        expect(store.get(ownGamesIdentityAtom)).toEqual({
            names: ["Hand Name"],
            sources: [{ kind: "collection", id: "c-42" }],
            excluded: [],
        });
        expect(store.get(effectiveOwnNamesAtom)).toEqual(new Set(["hand name", "lichessme"]));

        store.set(ownGamesIdentityAtom, (current) =>
            unmarkGameSource(removeOwnName(current, "hand name"), {
                kind: "collection",
                id: "c-42",
            }),
        );
        expect(store.get(ownGamesIdentityAtom)).toEqual(EMPTY_OWN_GAMES_IDENTITY);
    });

    test("reports write failures through the existing preference-error notice", () => {
        const quota = new DOMException("Storage quota exceeded", "QuotaExceededError");
        const originalSetItem = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(
            function (this: Storage, key, value) {
                if (key === OWN_GAMES_IDENTITY_STORAGE_KEY) throw quota;
                return Reflect.apply(originalSetItem, this, [key, value]);
            },
        );

        const store = createStore();
        store.sub(ownGamesIdentityAtom, () => {});
        store.set(ownGamesIdentityAtom, (current) => addOwnName(current, "Alice"));

        expect(mocks.reportPersistError).toHaveBeenCalledWith(
            expect.objectContaining({
                message: "Common.PreferenceSaveFailed: Common.StorageQuotaExceeded",
                cause: quota,
            }),
        );
    });
});
