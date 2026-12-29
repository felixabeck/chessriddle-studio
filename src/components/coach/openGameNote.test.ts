import { openedInBackgroundAtom } from "@/state/openedInBackground";
import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type {
    DatabaseHandle,
    GameNote,
    GameNoteTakeaway,
    LinkedGameLocator,
    NormalizedGame,
    PersonalGameLink,
} from "@/bindings";
import { formatSheetPlayers } from "@/utils/coach/gameSheet";
import { originFromLoadedGame } from "@/utils/coach/notebook";
import type { ManagedDatabaseInfo } from "@/utils/db";
import { computeAnalysisKeyFromRoot } from "@/utils/coach/reviewDocuments";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { lex } from "@/state/tests/lexPgn";
import type { GameOrigin } from "@/utils/tabs";
import {
    openGameNoteOnBoard,
    resolveNoteOriginFromTab,
    storedGameOfTab,
    type OpenGameNoteDeps,
} from "./openGameNote";
import type { OpenReviewedGameResult, ReviewedGameTarget } from "./openReviewedGame";

const mocks = vi.hoisted(() => ({
    lexPgn: vi.fn(),
    warnSafely: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: { lexPgn: mocks.lexPgn },
}));

vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/errors")>()),
    warnSafely: mocks.warnSafely,
}));

beforeEach(() => {
    mocks.lexPgn.mockReset().mockImplementation(async (pgn: string) => lex(pgn));
    mocks.warnSafely.mockReset();
});

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const KEY = "a".repeat(64);
const OTHER_KEY = "b".repeat(64);
const DATABASE = { id: { id: "db-1" }, kind: "database" } as DatabaseHandle;

function makeNote(overrides: Partial<GameNote> = {}): GameNote {
    return {
        writer: "user",
        coachChanged: false,
        analysisKey: KEY,
        white: "Felix",
        black: "Elena",
        date: "2026.12.01",
        dateKey: "20261201",
        result: "1-0",
        event: "Club",
        mainlinePlies: 2,
        startFen: START,
        orientation: "white",
        mainlineSan: ["e4", "e5"],
        conclusion: "Ok",
        principleMarks: [],
        takeaways: [],
        createdAt: 1,
        updatedAt: 2,
        sourceId: null,
        contentId: null,
        rowNumberHint: null,
        ...overrides,
    };
}

function link(overrides: Partial<PersonalGameLink> = {}): PersonalGameLink {
    return {
        sourceId: "database:mine.db3",
        contentId: KEY,
        rowNumberHint: 7,
        players: formatSheetPlayers("Felix", "Elena"),
        dateKey: "20261201",
        analysisKey: KEY,
        ...overrides,
    };
}

function takeaway(overrides: Partial<GameNoteTakeaway> = {}): GameNoteTakeaway {
    return {
        id: "tk-1",
        movesBefore: 0,
        positionFen: START,
        moveSan: "e4",
        moveLabel: "1. e4",
        categoryId: null,
        text: "Centre",
        ...overrides,
    };
}

function deps(overrides: Partial<OpenGameNoteDeps> = {}): OpenGameNoteDeps & {
    openReviewed: ReturnType<typeof vi.fn>;
    createAnalysisTab: ReturnType<typeof vi.fn>;
    lookupByAnalysisKey: ReturnType<typeof vi.fn>;
    notifyOpenFailed: ReturnType<typeof vi.fn>;
    navigateToBoard: ReturnType<typeof vi.fn>;
} {
    const openReviewed =
        overrides.openReviewed ??
        vi.fn(async () => ({ status: "opened", tabId: "t" }) as OpenReviewedGameResult);
    const createAnalysisTab = overrides.createAnalysisTab ?? vi.fn(async () => "tab-copy");
    const lookupByAnalysisKey =
        overrides.lookupByAnalysisKey ??
        vi.fn(async () => ({ rows: [] as PersonalGameLink[], cut: false }));
    const notifyOpenFailed = overrides.notifyOpenFailed ?? vi.fn();
    const navigateToBoard = overrides.navigateToBoard ?? vi.fn();
    return {
        resolveDatabase: async () => ({ database: DATABASE }),
        setTabs: vi.fn(),
        store: createStore(),
        requestReviewerPass: vi.fn(),
        addRecentFile: vi.fn(),
        getDbGame: vi.fn(),
        getGames: vi.fn(),
        openGame: vi.fn(),
        ...overrides,
        navigateToBoard,
        lookupByAnalysisKey,
        openReviewed,
        createAnalysisTab,
        notifyOpenFailed,
    } as OpenGameNoteDeps & {
        openReviewed: ReturnType<typeof vi.fn>;
        createAnalysisTab: ReturnType<typeof vi.fn>;
        lookupByAnalysisKey: ReturnType<typeof vi.fn>;
        notifyOpenFailed: ReturnType<typeof vi.fn>;
        navigateToBoard: ReturnType<typeof vi.fn>;
    };
}

function storedOrigin(note: GameNote = makeNote()): GameNote {
    return makeNote({
        ...note,
        sourceId: "database:mine.db3",
        contentId: KEY,
        rowNumberHint: 3,
    });
}

describe("openGameNoteOnBoard", () => {
    test("a background open of a note without its game copies it behind the shown page", async () => {
        const d = deps({ background: true });
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.createAnalysisTab).toHaveBeenCalledWith(
            expect.objectContaining({ background: true }),
        );
        expect(d.store.get(openedInBackgroundAtom).has("tab-copy")).toBe(true);
        expect(d.navigateToBoard).not.toHaveBeenCalled();
    });

    test("prefers a well-formed stored origin and does not copy", async () => {
        const d = deps();
        await openGameNoteOnBoard(storedOrigin(), undefined, d);
        expect(d.openReviewed).toHaveBeenCalledTimes(1);
        expect(d.openReviewed.mock.calls[0][0]).toMatchObject({
            sourceId: "database:mine.db3",
            contentId: KEY,
            rowNumberHint: 3,
            // Finds the game again after its comments were edited.
            identity: {
                kind: "players",
                players: formatSheetPlayers(storedOrigin().white, storedOrigin().black),
                dateKey: storedOrigin().dateKey,
                analysisKey: storedOrigin().analysisKey,
            },
        });
        expect(d.lookupByAnalysisKey).not.toHaveBeenCalled();
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
    });

    test("a unique cache hit opens the source when the note has no stored origin", async () => {
        const d = deps({
            lookupByAnalysisKey: vi.fn(async () => ({ rows: [link()], cut: false })),
        });
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.openReviewed).toHaveBeenCalledTimes(1);
        expect(d.openReviewed.mock.calls[0][0]).toMatchObject({
            sourceId: "database:mine.db3",
            contentId: KEY,
            rowNumberHint: 7,
        });
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
    });

    test("matching players with differing dates keep the dated row", async () => {
        const rows = [
            link({ contentId: KEY, rowNumberHint: 1, dateKey: "20260101" }),
            link({ contentId: OTHER_KEY, rowNumberHint: 2, dateKey: "20261201" }),
        ];
        const d = deps({
            lookupByAnalysisKey: vi.fn(async () => ({ rows, cut: false })),
        });
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.openReviewed.mock.calls[0][0]).toMatchObject({
            contentId: OTHER_KEY,
            rowNumberHint: 2,
        });
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
    });

    test("a note without a date matches only the undated row", async () => {
        const rows = [
            link({ contentId: KEY, rowNumberHint: 1, dateKey: "20261201" }),
            link({ contentId: OTHER_KEY, rowNumberHint: 2, dateKey: null }),
        ];
        const d = deps({
            lookupByAnalysisKey: vi.fn(async () => ({ rows, cut: false })),
        });
        await openGameNoteOnBoard(makeNote({ dateKey: null }), undefined, d);
        expect(d.openReviewed.mock.calls[0][0]).toMatchObject({
            contentId: OTHER_KEY,
            rowNumberHint: 2,
        });
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
    });

    test("header disambiguation keeps a single matching row", async () => {
        const rows = [
            link({
                contentId: OTHER_KEY,
                rowNumberHint: 1,
                players: formatSheetPlayers("Ann", "Bo"),
            }),
            link({ contentId: "c".repeat(64), rowNumberHint: 2 }),
        ];
        const d = deps({
            lookupByAnalysisKey: vi.fn(async () => ({ rows, cut: false })),
        });
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.openReviewed.mock.calls[0][0]).toMatchObject({
            contentId: "c".repeat(64),
            rowNumberHint: 2,
        });
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
    });

    test("twins with matching names and date copy instead of opening a source", async () => {
        const rows = [
            link({ contentId: KEY, rowNumberHint: 1 }),
            link({ contentId: OTHER_KEY, rowNumberHint: 2 }),
        ];
        const d = deps({
            lookupByAnalysisKey: vi.fn(async () => ({ rows, cut: false })),
        });
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.openReviewed).not.toHaveBeenCalled();
        expect(d.createAnalysisTab).toHaveBeenCalledTimes(1);
    });

    test("empty white or black does not match among several rows", async () => {
        const d = deps({
            lookupByAnalysisKey: vi.fn(async () => ({
                rows: [link(), link({ contentId: OTHER_KEY, rowNumberHint: 8 })],
                cut: false,
            })),
        });
        await openGameNoteOnBoard(makeNote({ white: "  ", black: "Elena" }), undefined, d);
        expect(d.openReviewed).not.toHaveBeenCalled();
        expect(d.createAnalysisTab).toHaveBeenCalledTimes(1);
    });

    test("swapped colours do not match", async () => {
        const d = deps({
            lookupByAnalysisKey: vi.fn(async () => ({
                rows: [
                    link({ players: formatSheetPlayers("Elena", "Felix") }),
                    link({
                        contentId: OTHER_KEY,
                        rowNumberHint: 9,
                        players: formatSheetPlayers("Ann", "Bo"),
                    }),
                ],
                cut: false,
            })),
        });
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.openReviewed).not.toHaveBeenCalled();
        expect(d.createAnalysisTab).toHaveBeenCalledTimes(1);
    });

    test("short Players 'Li – Wu' does not match longer note names Lin/Wuyang", async () => {
        const d = deps({
            lookupByAnalysisKey: vi.fn(async () => ({
                rows: [
                    link({ players: "Li – Wu" }),
                    link({
                        contentId: OTHER_KEY,
                        rowNumberHint: 4,
                        players: formatSheetPlayers("Ann", "Bo"),
                    }),
                ],
                cut: false,
            })),
        });
        await openGameNoteOnBoard(makeNote({ white: "Lin", black: "Wuyang" }), undefined, d);
        expect(d.openReviewed).not.toHaveBeenCalled();
        expect(d.createAnalysisTab).toHaveBeenCalledTimes(1);
    });

    test("cut cache results copy", async () => {
        const d = deps({
            lookupByAnalysisKey: vi.fn(async () => ({ rows: [link()], cut: true })),
        });
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.openReviewed).not.toHaveBeenCalled();
        expect(d.createAnalysisTab).toHaveBeenCalledTimes(1);
    });

    test("zero cache rows copy", async () => {
        const d = deps();
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.openReviewed).not.toHaveBeenCalled();
        expect(d.createAnalysisTab).toHaveBeenCalledTimes(1);
    });

    test("takeaway ply is movesBefore + 1", async () => {
        const d = deps();
        await openGameNoteOnBoard(storedOrigin(), takeaway({ movesBefore: 1 }), d);
        expect(d.openReviewed.mock.calls[0][0].ply).toBe(2);
    });

    test("a whole-game takeaway omits ply", async () => {
        const d = deps();
        await openGameNoteOnBoard(storedOrigin(), takeaway({ movesBefore: null }), d);
        expect(d.openReviewed.mock.calls[0][0].ply).toBeUndefined();
    });

    test("cancelled source open does not copy", async () => {
        const d = deps({
            openReviewed: vi.fn(async () => ({ status: "cancelled" }) as OpenReviewedGameResult),
        });
        await openGameNoteOnBoard(storedOrigin(), undefined, d);
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
        expect(d.notifyOpenFailed).not.toHaveBeenCalled();
    });

    test("declined source open does not copy", async () => {
        const d = deps({
            openReviewed: vi.fn(async () => ({ status: "declined" }) as OpenReviewedGameResult),
        });
        await openGameNoteOnBoard(storedOrigin(), undefined, d);
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
    });

    test("failed after a tab exists does not copy", async () => {
        const d = deps({
            openReviewed: vi.fn(
                async () =>
                    ({
                        status: "failed",
                        error: new Error("nav"),
                        tabOpened: true,
                    }) as OpenReviewedGameResult,
            ),
        });
        await openGameNoteOnBoard(storedOrigin(), undefined, d);
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
        expect(d.notifyOpenFailed).toHaveBeenCalledTimes(1);
        expect(d.notifyOpenFailed.mock.calls[0][0]).toEqual(expect.any(Error));
    });

    test("failed before a tab copies", async () => {
        const d = deps({
            openReviewed: vi.fn(
                async () =>
                    ({ status: "failed", error: new Error("missing") }) as OpenReviewedGameResult,
            ),
        });
        await openGameNoteOnBoard(storedOrigin(), undefined, d);
        expect(d.createAnalysisTab).toHaveBeenCalledTimes(1);
        expect(mocks.warnSafely).toHaveBeenCalled();
    });

    test("stored-origin changed then unique cache hit opens the updated source", async () => {
        const stored = storedOrigin();
        const updated = link({ contentId: OTHER_KEY, rowNumberHint: 11 });
        const openReviewed = vi.fn(async (target: ReviewedGameTarget) => {
            if (target.contentId === stored.contentId)
                return { status: "changed" } as OpenReviewedGameResult;
            return { status: "opened", tabId: "new" } as OpenReviewedGameResult;
        });
        const d = deps({
            openReviewed,
            lookupByAnalysisKey: vi.fn(async () => ({ rows: [updated], cut: false })),
        });
        await openGameNoteOnBoard(stored, undefined, d);
        expect(openReviewed).toHaveBeenCalledTimes(2);
        expect(openReviewed.mock.calls[1][0]).toMatchObject({
            contentId: OTHER_KEY,
            rowNumberHint: 11,
        });
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
    });

    test("stored-origin changed that is already the cache hit copies once", async () => {
        const stored = storedOrigin();
        const openReviewed = vi.fn(async () => ({ status: "changed" }) as OpenReviewedGameResult);
        const d = deps({
            openReviewed,
            lookupByAnalysisKey: vi.fn(async () => ({
                rows: [
                    link({
                        sourceId: stored.sourceId!,
                        contentId: stored.contentId!,
                        rowNumberHint: stored.rowNumberHint!,
                    }),
                ],
                cut: false,
            })),
        });
        await openGameNoteOnBoard(stored, undefined, d);
        expect(openReviewed).toHaveBeenCalledTimes(1);
        expect(d.createAnalysisTab).toHaveBeenCalledTimes(1);
    });

    test("cache storage error skips cache, warns, and copies", async () => {
        const d = deps({
            lookupByAnalysisKey: vi.fn(async () => {
                throw Object.assign(new Error("storage"), { code: "storage" });
            }),
        });
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.openReviewed).not.toHaveBeenCalled();
        expect(d.createAnalysisTab).toHaveBeenCalledTimes(1);
        expect(d.notifyOpenFailed).not.toHaveBeenCalled();
        expect(mocks.warnSafely).toHaveBeenCalled();
    });

    test("cancelled cache lookup does not copy", async () => {
        const controller = new AbortController();
        const d = deps({
            signal: controller.signal,
            lookupByAnalysisKey: vi.fn(async () => {
                controller.abort();
                throw new DOMException("aborted", "AbortError");
            }),
        });
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
    });

    test("a null reconstructed tree creates no tab", async () => {
        const d = deps();
        await openGameNoteOnBoard(makeNote({ mainlineSan: [] }), undefined, d);
        expect(d.createAnalysisTab).not.toHaveBeenCalled();
        expect(d.notifyOpenFailed).not.toHaveBeenCalled();
    });

    test("createTab rejection notifies OpenFailed", async () => {
        const error = new Error("boom");
        const d = deps({
            createAnalysisTab: vi.fn(async () => {
                throw error;
            }),
        });
        await openGameNoteOnBoard(makeNote(), undefined, d);
        expect(d.notifyOpenFailed).toHaveBeenCalledWith(error);
    });
});

function makeGame(id = 12): NormalizedGame {
    return {
        id,
        fen: START,
        event: "Club",
        event_id: 1,
        site: "Hall",
        site_id: 1,
        date: "2026.12.01",
        time: "",
        round: "1",
        white: "Felix",
        white_id: 1,
        white_elo: null,
        black: "Elena",
        black_id: 2,
        black_elo: null,
        result: "1-0",
        time_control: "",
        eco: "",
        ply_count: 2,
        moves: "1. e4 e5",
    };
}

function listed(
    filename: string,
    file: DatabaseHandle,
    extra: Partial<ManagedDatabaseInfo> = {},
): ManagedDatabaseInfo {
    return {
        type: "success",
        filename,
        title: filename,
        file,
        ...extra,
    } as ManagedDatabaseInfo;
}

describe("resolveNoteOriginFromTab", () => {
    test("attaches origin for a unique database tab whose stored main line matches", async () => {
        const game = makeGame(12);
        const tree = await databaseGameToTree(game);
        const analysisKey = await computeAnalysisKeyFromRoot(tree.root);
        const origin = await resolveNoteOriginFromTab({
            snapshot: { analysisKey },
            gameOrigin: { kind: "database", database: DATABASE, gameId: 12 },
            tree,
            deps: {
                databases: [listed("mine.db3", DATABASE)],
                getDbGame: async () => ({ kind: "found", game }),
            },
        });
        const expected = await originFromLoadedGame("database:mine.db3", game);
        expect(origin).toEqual(expected);
    });

    test("attaches origin for a linked-file tab with linkedSource", async () => {
        const game = makeGame(4);
        const tree = await databaseGameToTree(game);
        const locator: LinkedGameLocator = {
            collection: "col-1",
            generation: "g1",
            ordinal: 3,
            stamp: "s1",
        };
        const analysisKey = await computeAnalysisKeyFromRoot(tree.root);
        const origin = await resolveNoteOriginFromTab({
            snapshot: { analysisKey },
            gameOrigin: {
                kind: "file",
                gameNumber: 3,
                file: { type: "file", name: "Games.pgn" },
            } as GameOrigin,
            tree: { ...tree, linkedSource: locator },
            deps: {
                databases: [
                    listed("col-1.db3", DATABASE, {
                        collection: {
                            id: "col-1",
                            name: "Games",
                            status: "ready",
                        } as ManagedDatabaseInfo["collection"],
                    }),
                ],
                getDbGame: async (_db, gameId, linked) => {
                    expect(gameId).toBe(4);
                    expect(linked).toMatchObject({ locator });
                    return { kind: "found", game };
                },
            },
        });
        expect(origin).toEqual(await originFromLoadedGame("collection:col-1", game));
    });

    test("skips origin on analysis-key mismatch", async () => {
        const game = makeGame(12);
        const tree = await databaseGameToTree(game);
        const origin = await resolveNoteOriginFromTab({
            snapshot: { analysisKey: OTHER_KEY },
            gameOrigin: { kind: "database", database: DATABASE, gameId: 12 },
            tree,
            deps: {
                databases: [listed("mine.db3", DATABASE)],
                getDbGame: async () => ({ kind: "found", game }),
            },
        });
        expect(origin).toBeNull();
    });

    test("skips origin when two listing databases share the database handle", async () => {
        const game = makeGame(12);
        const tree = await databaseGameToTree(game);
        const origin = await resolveNoteOriginFromTab({
            snapshot: { analysisKey: await computeAnalysisKeyFromRoot(tree.root) },
            gameOrigin: { kind: "database", database: DATABASE, gameId: 12 },
            tree,
            deps: {
                databases: [listed("mine.db3", DATABASE), listed("also.db3", DATABASE)],
                getDbGame: async () => ({ kind: "found", game }),
            },
        });
        expect(origin).toBeNull();
    });

    test("skips origin when a file tab has no linkedSource", async () => {
        const game = makeGame(4);
        const tree = await databaseGameToTree(game);
        const origin = await resolveNoteOriginFromTab({
            snapshot: { analysisKey: await computeAnalysisKeyFromRoot(tree.root) },
            gameOrigin: {
                kind: "file",
                gameNumber: 3,
                file: { type: "file", name: "Games.pgn" },
            } as GameOrigin,
            tree,
            deps: {
                databases: [
                    listed("col-1.db3", DATABASE, {
                        collection: {
                            id: "col-1",
                            name: "Games",
                            status: "ready",
                        } as ManagedDatabaseInfo["collection"],
                    }),
                ],
                getDbGame: async () => ({ kind: "found", game }),
            },
        });
        expect(origin).toBeNull();
    });

    test("a cancelled load does not attach origin", async () => {
        const game = makeGame(12);
        const tree = await databaseGameToTree(game);
        const controller = new AbortController();
        controller.abort();
        const origin = await resolveNoteOriginFromTab({
            snapshot: { analysisKey: await computeAnalysisKeyFromRoot(tree.root) },
            gameOrigin: { kind: "database", database: DATABASE, gameId: 12 },
            tree,
            deps: {
                databases: [listed("mine.db3", DATABASE)],
                getDbGame: async () => {
                    throw new DOMException("aborted", "AbortError");
                },
                signal: controller.signal,
            },
        });
        expect(origin).toBeNull();
    });
});

describe("storedGameOfTab", () => {
    test("returns the unique listing match for a database tab", async () => {
        const game = makeGame(12);
        const stored = await storedGameOfTab({
            gameOrigin: { kind: "database", database: DATABASE, gameId: 12 },
            tree: { headers: { white: "Felix", black: "Elena" } as never },
            deps: {
                databases: [listed("mine.db3", DATABASE)],
                getDbGame: async () => ({ kind: "found", game }),
            },
        });
        expect(stored).toEqual({ status: "found", sourceId: "database:mine.db3", game });
    });

    test("skips a collection that is not ready", async () => {
        const game = makeGame(4);
        const stored = await storedGameOfTab({
            gameOrigin: {
                kind: "file",
                gameNumber: 3,
                file: { type: "file", name: "Games.pgn" },
            } as GameOrigin,
            tree: {
                headers: {
                    white: "Felix",
                    black: "Elena",
                    event: "Club",
                    site: "Hall",
                    date: "2026.12.01",
                    round: "1",
                } as never,
                linkedSource: {
                    collection: "col-1",
                    generation: "g1",
                    ordinal: 3,
                    stamp: "s1",
                },
            },
            deps: {
                databases: [
                    listed("col-1.db3", DATABASE, {
                        collection: {
                            id: "col-1",
                            name: "Games",
                            status: "stale",
                        } as ManagedDatabaseInfo["collection"],
                    }),
                ],
                getDbGame: async () => ({ kind: "found", game }),
            },
        });
        expect(stored).toEqual({ status: "miss", reason: "collection-not-ready" });
    });
});
