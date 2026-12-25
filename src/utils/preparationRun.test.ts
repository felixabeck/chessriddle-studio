import { createStore } from "jotai";
import { createEmptyCard } from "ts-fsrs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import { cardTargetsByGame } from "@/components/panels/practice/fileDeckSources";
import type { TrainingTarget } from "@/components/panels/practice/runPlanner";
import { deckAtomFamily } from "@/state/atoms";
import {
    fileDeckKey,
    type PracticeDeckValue,
    resetPracticeMigrationForTests,
} from "@/state/practiceStorage";
import { buildDocument } from "@/state/repertoireDocument";
import type { IndexedRepertoireChapter, IndexedRepertoireFile } from "@/state/repertoireIndex";
import {
    boardAfter,
    buildChapter,
    line,
    makeFile,
    type MoveSpec,
    statsOfGames,
} from "@/tests/preparationFixtures";
import {
    computePreparationView,
    type PreparationModel,
    preparationSelection,
} from "@/utils/opponentPreparation";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { Position } from "@/utils/practicePosition";
import { NO_TICKS } from "@/utils/preparationGraph";
import { defaultTree } from "@/utils/treeReducer";
import {
    buildPreparationRunCandidates,
    type PreparationScope,
    type PreparationTarget,
    preparationTargets,
    readPreparationDecks,
    sessionSize,
} from "./preparationRun";

const tauriMocks = vi.hoisted(() => ({
    listPracticeDecks: vi.fn(),
    readPracticeEpoch: vi.fn(),
    loadPracticeDeck: vi.fn(),
    syncPracticePositions: vi.fn(),
    recordPracticeReview: vi.fn(),
    resetPracticeDeck: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: tauriMocks,
}));

const fileA: FileMetadata = {
    type: "file",
    name: "White.pgn",
    handle: { id: { id: "file-a" }, kind: "fileWorkspace" },
    numGames: 2,
    metadata: { type: "repertoire", tags: [] },
    lastModified: 1,
};

const fileB: FileMetadata = {
    type: "file",
    name: "White2.pgn",
    handle: { id: { id: "file-b" }, kind: "fileWorkspace" },
    numGames: 1,
    metadata: { type: "repertoire", tags: [] },
    lastModified: 1,
};

const keyA = fileWorkspaceKey(fileA.handle);
const keyB = fileWorkspaceKey(fileB.handle);

function readyDeck(positions: Position[] = []): PracticeDeckValue {
    return {
        positions,
        revision: 1,
        generation: 0,
        unappliedReviews: 0,
        orphansAcknowledged: true,
        status: "ready",
    };
}

function failedDeck(status: "read-failed" | "write-blocked"): PracticeDeckValue {
    return {
        positions: [],
        revision: 0,
        generation: 0,
        unappliedReviews: 0,
        orphansAcknowledged: true,
        status,
    };
}

function makeCardPosition(
    boardState: string,
    options: { reps?: number; due?: Date; weight?: number } = {},
): Position {
    const base = createEmptyCard(options.due ?? new Date("2026-11-20T00:00:00Z"));
    return {
        fen: `${boardState} 0 1`,
        answer: "Nf3",
        card: {
            ...base,
            reps: options.reps ?? 0,
            due: options.due ?? base.due,
        },
        weight: options.weight,
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

beforeEach(() => {
    vi.clearAllMocks();
    resetPracticeMigrationForTests();
    deckAtomFamily.remove(fileDeckKey(keyA));
    deckAtomFamily.remove(fileDeckKey(keyB));
    tauriMocks.listPracticeDecks.mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
    tauriMocks.readPracticeEpoch.mockResolvedValue({ epoch: "epoch-1" });
});

afterEach(() => {
    deckAtomFamily.remove(fileDeckKey(keyA));
    deckAtomFamily.remove(fileDeckKey(keyB));
});

describe("preparationTargets and buildPreparationRunCandidates", () => {
    const now = new Date("2026-12-20T00:00:00Z");
    const black = (chapter: number, moves: MoveSpec[], start?: number[]) =>
        buildChapter({ chapter, headers: { orientation: "black", start }, moves }).chapter;
    const named = (
        key: string,
        metadata: FileMetadata,
        ...chapters: IndexedRepertoireChapter[]
    ) => ({ ...makeFile(metadata.name, chapters), workspaceKey: key, file: metadata });

    /** Every chapter of the files trains its positions in its own tab. */
    function games(files: readonly IndexedRepertoireFile[]) {
        return new Map(
            files.map((file) => {
                const found = new Map<string, Map<number, TrainingTarget>>();
                for (const { chapter, nodes } of file.chapters) {
                    for (const { boardState } of nodes) {
                        const targets = found.get(boardState) ?? new Map();
                        found.set(boardState, targets.set(chapter, chapter));
                    }
                }
                return [file.workspaceKey, found];
            }),
        );
    }

    function plan(
        files: readonly IndexedRepertoireFile[],
        stats: ReturnType<typeof statsOfGames>,
        scope: PreparationScope = "fill",
        model?: PreparationModel,
    ) {
        const view = computePreparationView(files, "white", stats, 1, model);
        return preparationTargets(view, preparationSelection(view, NO_TICKS), scope);
    }
    const titled = (targets: readonly PreparationTarget[], lines: string[]) => {
        const names = new Map(lines.map((moves) => [boardAfter(moves.split(" ")), moves]));
        return targets.map(({ boardState, tier }) => [names.get(boardState) ?? boardState, tier]);
    };

    const caro = black(0, [
        { san: "e4", children: [{ san: "c6", children: [...line("d4", "d5", "Nc3", "dxe4")] }] },
    ]);
    const dutch = black(1, line("Nf3", "f5", "g3", "Nf6"));

    test("his lines and the next answer come first, the replies his games lack after them", () => {
        const files = [named(keyA, fileA, caro, dutch)];
        const stats = statsOfGames([
            { moves: "e4 e5 d4", year: 2020, count: 5 },
            { moves: "Nf3 f5 g3 d6", year: 2020, count: 9 },
        ]);
        const lines = ["e4", "e4 c6 d4", "e4 c6 d4 d5 Nc3", "Nf3", "Nf3 f5 g3"];
        expect(titled(plan(files, stats), lines)).toEqual([
            ["Nf3", 0],
            ["Nf3 f5 g3", 0],
            ["e4", 0],
            ["e4 c6 d4", 1],
            ["e4 c6 d4 d5 Nc3", 1],
        ]);
        expect(titled(plan(files, stats, "strict"), lines)).toEqual([
            ["Nf3", 0],
            ["Nf3 f5 g3", 0],
            ["e4", 0],
        ]);
        expect(plan(files, stats, "all").every((target) => target.tier === 0)).toBe(true);
        expect(plan(files, stats, "all")).toHaveLength(5);

        // In one ranking a likely reply stands before a rare line of his.
        const rare = statsOfGames([
            { moves: "e4 e5 d4", year: 2020, count: 2 },
            { moves: "Nf3 d5", year: 2020, count: 60 },
        ]);
        expect(titled(plan(files, rare, "all"), lines).slice(0, 3)).toEqual([
            ["Nf3", 0],
            ["Nf3 f5 g3", 0],
            ["e4", 0],
        ]);
        expect(titled(plan(files, rare), lines).slice(0, 3)).toEqual([
            ["Nf3", 0],
            ["e4", 0],
            ["Nf3 f5 g3", 1],
        ]);
    });

    test("a first move he gave up years ago trains nothing", () => {
        const files = [named(keyA, fileA, caro, dutch)];
        const stats = statsOfGames([
            { moves: "e4 e5 d4", year: 2006, count: 5 },
            { moves: "Nf3 d5", year: 2020, count: 9 },
        ]);
        const trained = plan(files, stats).map((target) => target.boardState);
        expect(trained).toContain(boardAfter(["Nf3"]));
        for (const moves of ["e4", "e4 c6 d4", "e4 c6 d4 d5 Nc3"]) {
            expect(trained).not.toContain(boardAfter(moves.split(" ")));
        }
    });

    test("positions before a chapter's Start are not trained", () => {
        const scoped = black(0, line("Nf3", "f5", "g3", "Nf6"), [0, 0]);
        const stats = statsOfGames([{ moves: "Nf3 f5 g3", year: 2020 }]);
        expect(titled(plan([named(keyA, fileA, scoped)], stats), ["Nf3 f5 g3"])).toEqual([
            ["Nf3 f5 g3", 0],
        ]);
    });

    test("a fresh card falls behind a less likely new one of the same tier, never into the next tier", () => {
        const files = [named(keyA, fileA, dutch, caro)];
        const stats = statsOfGames([
            { moves: "Nf3 d5", year: 2020, count: 9 },
            { moves: "e4 e5", year: 2020, count: 5 },
        ]);
        const order = (card?: Partial<Position["card"]>) => {
            const position = makeCardPosition(boardAfter(["Nf3"]), { reps: card ? 3 : 0 });
            const deck = readyDeck(
                card ? [{ ...position, card: { ...position.card, ...card } }] : [],
            );
            const { candidates } = buildPreparationRunCandidates(
                plan(files, stats),
                new Map([[keyA, deck]]),
                games(files),
                now,
            );
            return candidates.map((candidate) => [candidate.positionKey, candidate.tier]);
        };
        const nf3 = [boardAfter(["Nf3"]), 0];
        const e4 = [boardAfter(["e4"]), 0];
        expect(order().slice(0, 2)).toEqual([nf3, e4]);
        // Reviewed yesterday and stable: likely remembered.
        const fresh = { stability: 100, last_review: new Date("2026-12-19T00:00:00Z") };
        expect(order(fresh).slice(0, 2)).toEqual([e4, nf3]);
        // Reviewed long ago with little stability: likely forgotten.
        const faded = { stability: 1, last_review: new Date("2025-12-19T00:00:00Z") };
        expect(order(faded).slice(0, 2)).toEqual([nf3, e4]);
    });

    test("a position two files answer alike is asked once, by the first file that can", () => {
        const files = [named(keyA, fileA, dutch), named(keyB, fileB, { ...dutch, chapter: 0 })];
        const targets = plan(files, statsOfGames([{ moves: "Nf3 f5 g3", year: 2020 }]), "strict");
        const run = (deckA: PracticeDeckValue) =>
            buildPreparationRunCandidates(
                targets,
                new Map([
                    [keyA, deckA],
                    [keyB, readyDeck()],
                ]),
                games(files),
                now,
            );
        const both = run(readyDeck());
        expect(both.candidates.map((candidate) => candidate.file)).toEqual([keyA, keyA]);
        expect(both.skippedChapters).toBe(0);
        const second = run(failedDeck("read-failed"));
        expect(second.candidates.map((candidate) => candidate.file)).toEqual([keyB, keyB]);
        expect(second.skippedChapters).toBe(1);
        expect(second.chapters).toEqual([{ file: keyB, game: 0, metadata: fileB }]);
    });

    test("files with different answers are both asked", () => {
        const files = [
            named(keyA, fileA, black(0, line("e4", "c6"))),
            named(keyB, fileB, black(0, line("e4", "c5"))),
        ];
        const decks = new Map([
            [keyA, readyDeck()],
            [keyB, readyDeck()],
        ]);
        const stats = statsOfGames([{ moves: "e4 e5", year: 2020 }]);
        const filesAsked = (model?: PreparationModel) =>
            buildPreparationRunCandidates(
                plan(files, stats, "strict", model),
                decks,
                games(files),
                now,
            ).candidates.map((candidate) => candidate.file);
        expect(filesAsked()).toEqual([keyA, keyB]);
        // The chosen defence leaves the other file out.
        expect(filesAsked({ choices: { [boardAfter(["e4"])]: "c5" } })).toEqual([keyB]);
    });

    test("the chosen defence is asked where a chapter that holds it is trained, and is the answer", () => {
        const files = [named(keyA, fileA, black(0, line("e4", "c5")), black(1, line("e4", "e5")))];
        const stats = statsOfGames([{ moves: "e4 e6", year: 2020 }]);
        const e4 = boardAfter(["e4"]);
        const asked = (byChapter: [number, TrainingTarget][], choice?: string) =>
            buildPreparationRunCandidates(
                plan(files, stats, "strict", choice ? { choices: { [e4]: choice } } : undefined),
                new Map([[keyA, readyDeck()]]),
                new Map([[keyA, new Map([[e4, new Map(byChapter)]])]]),
                now,
            ).candidates.map(({ game, answers }) => [game, answers]);
        const tabs: [number, TrainingTarget][] = [
            [0, 0],
            [1, 1],
        ];
        expect(asked(tabs, "e5")).toEqual([[1, ["e5"]]]);
        expect(asked(tabs)).toEqual([[0, ["c5", "e5"]]]);
        const tree: [number, TrainingTarget][] = [
            [0, "tree"],
            [1, "tree"],
        ];
        expect(asked(tree, "e5")).toEqual([["tree", ["e5"]]]);
        // Without a choice the tree tab goes before a chapter's own, and a paused chapter is left out.
        const mixed: [number, TrainingTarget][] = [
            [0, 0],
            [1, "tree"],
        ];
        expect(asked(mixed)).toEqual([["tree", ["c5", "e5"]]]);
        expect(asked([[1, 1]])).toEqual([[1, ["c5", "e5"]]]);
        // The only chapter that holds it trains nothing: no other one asks a move not chosen.
        expect(asked([[0, 0]], "e5")).toEqual([]);
    });

    test("with a chapter of the file paused the chosen defence is asked in its own chapter", () => {
        const chapters = [
            buildChapter({ headers: { orientation: "black" }, moves: line("e4", "c5") }),
            buildChapter({
                chapter: 1,
                headers: { orientation: "black" },
                moves: line("e4", "e5"),
            }),
            buildChapter({
                chapter: 2,
                headers: { orientation: "black" },
                moves: line("d4", "d5"),
            }),
        ];
        const document = (paused: boolean) => {
            const read = buildDocument(
                "r1",
                chapters.map(({ root }, index) => {
                    const tree = defaultTree();
                    tree.root = root;
                    tree.headers = {
                        ...tree.headers,
                        orientation: "black",
                        ...(paused && index === 2 ? { other: { Training: "paused" } } : {}),
                    };
                    return { index, stamp: `s${index}`, parsed: { tree, losses: [] } };
                }),
                null,
            );
            if (read.status !== "ready") throw new Error("not ready");
            return read;
        };
        const e4 = boardAfter(["e4"]);
        const files = [named(keyA, fileA, chapters[0].chapter, chapters[1].chapter)];
        const targets = plan(files, statsOfGames([{ moves: "e4 e6", year: 2020 }]), "strict", {
            choices: { [e4]: "e5" },
        });
        const asked = (paused: boolean) =>
            buildPreparationRunCandidates(
                targets,
                new Map([[keyA, readyDeck()]]),
                new Map([[keyA, cardTargetsByGame(document(paused))]]),
                now,
            ).candidates.map(({ positionKey, game, answers }) => [positionKey, game, answers]);
        expect(asked(false)).toEqual([[e4, "tree", ["e5"]]]);
        expect(asked(true)).toEqual([[e4, 1, ["e5"]]]);
    });

    test("without a training game a position is not offered", () => {
        const files = [named(keyA, fileA, dutch)];
        const targets = plan(files, statsOfGames([{ moves: "Nf3 f5 g3", year: 2020 }]), "strict");
        const result = buildPreparationRunCandidates(
            targets,
            new Map([[keyA, readyDeck()]]),
            new Map([[keyA, new Map([[boardAfter(["Nf3"]), new Map([[1, 1]])]])]]),
            now,
        );
        expect(result.candidates.map((candidate) => candidate.positionKey)).toEqual([
            boardAfter(["Nf3"]),
        ]);
        expect(result.skippedChapters).toBe(0);
    });
});

describe("readPreparationDecks", () => {
    test("reads never-mounted stored decks through practiceStorage, waits while loading, and performs no deck writes", async () => {
        const store = createStore();
        const gate = deferred<{
            epoch: string;
            deck: {
                generation: number;
                revision: number;
                positionsDocument: string;
                unappliedReviews: number;
                orphansAcknowledged: boolean;
            } | null;
        }>();

        const storedPosition = makeCardPosition(boardAfter(["e4", "e5"]), {
            reps: 3,
            weight: 0.42,
        });
        tauriMocks.loadPracticeDeck.mockImplementation((fileId: string, deck: { kind: string }) => {
            if (fileId === keyA && deck.kind === "file") return gate.promise;
            return Promise.resolve({ epoch: "epoch-1", deck: null });
        });

        // Confirm atom is initially unmounted and loading.
        expect(store.get(deckAtomFamily(fileDeckKey(keyA))).status).toBe("loading");

        const controller = new AbortController();
        const readPromise = readPreparationDecks(store, [keyA, keyB], controller.signal);

        // Wait until keyA's file deck is loaded; the promise must not resolve while loading.
        await vi.waitFor(() => {
            expect(tauriMocks.loadPracticeDeck).toHaveBeenCalledWith(keyA, { kind: "file" });
        });

        let settled = false;
        void readPromise.then(() => {
            settled = true;
        });
        await Promise.resolve();
        expect(settled).toBe(false);

        // Now resolve keyA's stored file deck.
        gate.resolve({
            epoch: "epoch-1",
            deck: {
                generation: 0,
                revision: 2,
                positionsDocument: JSON.stringify({ positions: [storedPosition] }),
                unappliedReviews: 0,
                orphansAcknowledged: true,
            },
        });

        const decks = await readPromise;
        const deckA = decks.get(keyA);
        const deckB = decks.get(keyB);
        expect(deckA?.status).toBe("ready");
        expect(deckA?.positions).toHaveLength(1);
        expect(deckA?.positions[0].card.reps).toBe(3);
        expect(deckA?.positions[0].weight).toBe(0.42);
        expect(deckB?.status).toBe("ready");
        expect(deckB?.positions).toEqual([]);

        // No writes to practice storage.
        expect(tauriMocks.syncPracticePositions).not.toHaveBeenCalled();
        expect(tauriMocks.recordPracticeReview).not.toHaveBeenCalled();
        expect(tauriMocks.resetPracticeDeck).not.toHaveBeenCalled();
    });

    test("aborts cleanly while a deck is still loading", async () => {
        const store = createStore();
        const neverResolving = new Promise<never>(() => {});
        tauriMocks.loadPracticeDeck.mockReturnValue(neverResolving);

        const controller = new AbortController();
        const promise = readPreparationDecks(store, [keyA], controller.signal);

        await vi.waitFor(() => {
            expect(tauriMocks.loadPracticeDeck).toHaveBeenCalledWith(keyA, { kind: "file" });
        });

        controller.abort();
        await expect(promise).rejects.toMatchObject({ name: "AbortError" });
    });

    test("decks still waiting for a place when the run is aborted are never read", async () => {
        const store = createStore();
        tauriMocks.loadPracticeDeck.mockReturnValue(new Promise<never>(() => {}));
        const keys = Array.from({ length: 7 }, (_, index) => `file-${index}`);
        const controller = new AbortController();
        const promise = readPreparationDecks(store, keys, controller.signal);
        await vi.waitFor(() => {
            expect(tauriMocks.loadPracticeDeck).toHaveBeenCalledTimes(4);
        });
        controller.abort();
        await expect(promise).rejects.toMatchObject({ name: "AbortError" });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(tauriMocks.loadPracticeDeck).toHaveBeenCalledTimes(4);
    });

    test("never has more than the concurrency bound of decks pending at once", async () => {
        const store = createStore();
        const gates = new Map<number, ReturnType<typeof deferred<{ epoch: string; deck: null }>>>();
        let inFlight = 0;
        let maxInFlight = 0;

        tauriMocks.loadPracticeDeck.mockImplementation((fileId: string) => {
            const game = Number(fileId.slice("file-".length));
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            const gate = deferred<{ epoch: string; deck: null }>();
            gates.set(game, gate);
            return gate.promise.finally(() => {
                inFlight -= 1;
            });
        });

        const keys = Array.from({ length: 7 }, (_, index) => `file-${index}`);
        const controller = new AbortController();
        const readPromise = readPreparationDecks(store, keys, controller.signal);

        // First wave fills the concurrency bound (4) and does not start the 5th yet.
        await vi.waitFor(() => {
            expect(gates.size).toBe(4);
        });
        await Promise.resolve();
        expect(inFlight).toBe(4);
        expect(maxInFlight).toBe(4);

        // Release each pending deck as it arrives; total in-flight must never exceed 4.
        for (let released = 0; released < 7; released++) {
            await vi.waitFor(() => {
                expect(gates.has(released)).toBe(true);
            });
            expect(maxInFlight).toBeLessThanOrEqual(4);
            gates.get(released)!.resolve({ epoch: "epoch-1", deck: null });
        }

        const decks = await readPromise;
        expect(decks.size).toBe(7);
        expect(maxInFlight).toBe(4);
    });
});

test("a session holds what fits the minutes and says how much of it is not from his games", () => {
    const target = (tier: number): PreparationTarget => ({
        boardState: "",
        tier,
        his: tier === 0,
        reach: 1,
        sources: [],
    });
    const targets = [
        ...Array.from({ length: 30 }, () => target(0)),
        ...Array.from({ length: 30 }, () => target(1)),
    ];
    expect(sessionSize(targets, 10)).toEqual({ positions: 40, replies: 10, minutes: 10 });
    expect(sessionSize(targets, 60)).toEqual({ positions: 60, replies: 30, minutes: 15 });
    expect(sessionSize(targets.slice(0, 1), 10)).toEqual({ positions: 1, replies: 0, minutes: 1 });
    expect(sessionSize([], 10).positions).toBe(0);
});
