import { createEmptyCard } from "ts-fsrs";
import { describe, expect, it } from "vitest";
import type { Position } from "@/utils/practicePosition";
import { buildFromTree } from "@/components/files/opening";
import { buildDocument } from "@/state/repertoireDocument";
import { createTreeStore } from "@/state/store/tree";
import { defaultTree, getBoardState, type TreeState } from "@/utils/treeReducer";
import {
    cardTargetsByGame,
    cardTrainingGames,
    dueTrainingTarget,
    trainablePositions,
} from "./fileDeckSources";
import {
    collectRunCandidates,
    trainingGameChapters,
    planNextSegment,
    removeChapterCandidates,
    removeSegmentCandidates,
    reweighRunCandidates,
    timedRunPaceSeconds,
    TIMED_RUN_INITIAL_PACE_SECONDS,
    type TimedRunCandidate,
} from "./runPlanner";

const NOW = new Date("2026-11-24T12:00:00Z");

function card(options: {
    fen: string;
    reps: number;
    due?: Date;
    weight?: number;
    outOfScope?: true;
}): Position {
    return {
        fen: options.fen,
        answer: "Nf3",
        card: { ...createEmptyCard(options.due ?? NOW), reps: options.reps },
        weight: options.weight,
        ...(options.outOfScope ? { outOfScope: true as const } : {}),
    };
}

function candidate(
    partial: Partial<TimedRunCandidate> & Pick<TimedRunCandidate, "positionKey">,
): TimedRunCandidate {
    return {
        file: "a",
        game: 0,
        kind: "due",
        dueAt: NOW.getTime(),
        treeIndex: 0,
        ...partial,
    };
}

describe("a run over a picked part", () => {
    const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000);
    const chapter = {
        file: "a",
        game: 0,
        positions: [
            card({ fen: "8/8/8/8/8/8/8/K6k w - - 0 1", reps: 2, due: later(9) }),
            card({ fen: "8/8/8/8/8/8/K7/7k w - - 0 1", reps: 2, due: later(2) }),
            card({ fen: "8/8/8/8/8/K7/8/7k w - - 0 1", reps: 2, due: later(-1) }),
            card({ fen: "8/8/8/8/K7/8/8/7k w - - 0 1", reps: 0 }),
            card({ fen: "8/8/8/K7/8/8/8/7k w - - 0 1", reps: 0 }),
        ],
    };
    const order = (entries: readonly TimedRunCandidate[]) =>
        entries.map((entry) => entry.treeIndex);

    /** The cards in the order a run hands them out, one segment after the other. */
    const segments = (candidates: TimedRunCandidate[]) => {
        const order: number[][] = [];
        for (;;) {
            const segment = planNextSegment(candidates, 600, 0, 0);
            if (!segment) return order;
            order.push(
                segment.positionKeys.map((key) =>
                    chapter.positions.findIndex(({ fen }) => getBoardState(fen) === key),
                ),
            );
            candidates = removeSegmentCandidates(candidates, segment);
        }
    };

    it("asks due and new cards, then the practised ones, the soonest due first", () => {
        const pool = collectRunCandidates([chapter], NOW, true, true);
        expect(segments(pool)).toEqual([[2], [3, 4], [0, 1]]);
        // Of the practised ones the soonest due come first when the time runs short.
        expect(order(pool)).toEqual([2, 3, 4, 1, 0]);
    });

    it("comes to the new cards last for a player who only reviews", () => {
        const pool = collectRunCandidates([chapter], NOW, false, true);
        expect(segments(pool)).toEqual([[2], [0, 1], [3, 4]]);
    });

    it("is the only run that goes on", () => {
        expect(segments(collectRunCandidates([chapter], NOW, true))).toEqual([[2], [3, 4]]);
        expect(segments(collectRunCandidates([chapter], NOW, false))).toEqual([[2]]);
    });

    it("keeps its order of tiers when weights are counted later", () => {
        const pool = collectRunCandidates([chapter], NOW, true, true);
        const weights = new Map([
            [
                "a",
                new Map([
                    [getBoardState(chapter.positions[0].fen), 0.5],
                    [getBoardState(chapter.positions[4].fen), 0.9],
                ]),
            ],
        ]);
        expect(order(reweighRunCandidates(pool, weights))).toEqual([2, 4, 3, 0, 1]);
    });
});

describe("collectRunCandidates", () => {
    it("orders weighted due first, then unweighted due by earliest date, then unseen by weight", () => {
        const collected = collectRunCandidates(
            [
                {
                    file: "a",
                    game: 0,
                    positions: [
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
                            reps: 1,
                            due: new Date(NOW.getTime() - 1000),
                            weight: 0.2,
                        }),
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 1",
                            reps: 1,
                            due: new Date(NOW.getTime() - 5000),
                        }),
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq c3 0 1",
                            reps: 0,
                            weight: 0.9,
                        }),
                    ],
                },
                {
                    file: "b",
                    game: 0,
                    positions: [
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/8/4P3/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
                            reps: 1,
                            due: new Date(NOW.getTime() - 2000),
                            weight: 0.8,
                        }),
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/8/3P4/PPP1PPPP/RNBQKBNR b KQkq - 0 1",
                            reps: 1,
                            due: new Date(NOW.getTime() - 9000),
                        }),
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/8/2P5/PP1PPPPP/RNBQKBNR b KQkq - 0 1",
                            reps: 0,
                            weight: 0.4,
                        }),
                    ],
                },
            ],
            NOW,
            true,
        );
        expect(
            collected.map((entry) => `${entry.file}:${entry.kind}:${entry.weight ?? "none"}`),
        ).toEqual([
            "b:due:0.8",
            "a:due:0.2",
            "b:due:none",
            "a:due:none",
            "a:unseen:0.9",
            "b:unseen:0.4",
        ]);
    });

    it("offers every unseen card and ranks missing weights after weighted ones", () => {
        const collected = collectRunCandidates(
            [
                {
                    file: "a",
                    game: 0,
                    positions: [
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
                            reps: 0,
                            weight: 0.1,
                        }),
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 1",
                            reps: 0,
                        }),
                    ],
                },
                {
                    file: "b",
                    game: 0,
                    positions: [
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq c3 0 1",
                            reps: 0,
                            weight: 0.5,
                        }),
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/1P6/8/P1PPPPPP/RNBQKBNR b KQkq b3 0 1",
                            reps: 0,
                            weight: 0.2,
                        }),
                    ],
                },
            ],
            NOW,
            true,
        );
        expect(collected.map((entry) => `${entry.file}:${entry.weight ?? "none"}`)).toEqual([
            "b:0.5",
            "b:0.2",
            "a:0.1",
            "a:none",
        ]);
    });

    it("takes a card of today in the morning, whatever time it was answered last", () => {
        const answered = new Date(2026, 10, 23, 18, 20);
        const positions = [1, 2].map((days) => {
            const due = new Date(answered.getTime() + days * 86_400_000);
            const position = card({ fen: `8/8/8/8/8/8/K7/${days}k5 w - - 0 1`, reps: 1, due });
            return {
                ...position,
                card: { ...position.card, scheduled_days: days, last_review: answered },
            };
        });
        const morning = new Date(2026, 10, 24, 9);
        const collected = collectRunCandidates([{ file: "a", game: 0, positions }], morning, false);
        expect(collected.map((entry) => entry.treeIndex)).toEqual([0]);
    });

    it("ignores out-of-scope cards and future due cards", () => {
        const collected = collectRunCandidates(
            [
                {
                    file: "a",
                    game: 0,
                    positions: [
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
                            reps: 1,
                            due: new Date(NOW.getTime() - 1),
                            weight: 1,
                            outOfScope: true,
                        }),
                        card({
                            fen: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 1",
                            reps: 1,
                            due: new Date(NOW.getTime() + 60_000),
                            weight: 1,
                        }),
                    ],
                },
            ],
            NOW,
            true,
        );
        expect(collected).toEqual([]);
    });
});

describe("reweighRunCandidates", () => {
    const unseen = (positionKey: string, treeIndex: number, weight?: number) =>
        candidate({ positionKey, kind: "unseen", treeIndex, weight });
    const keys = (entries: readonly TimedRunCandidate[]) =>
        entries.map((entry) => entry.positionKey);

    it("orders the due cards and the new ones each by the counted weights", () => {
        const next = reweighRunCandidates(
            [
                candidate({ positionKey: "due-rare", dueAt: 1 }),
                candidate({ positionKey: "due-common", dueAt: 2 }),
                unseen("n0", 0),
                unseen("n1", 1),
                unseen("n2", 2),
            ],
            new Map([
                [
                    "a",
                    new Map([
                        ["due-rare", 0.1],
                        ["due-common", 0.9],
                        ["n0", 0.2],
                        ["n1", 0.05],
                        ["n2", 0.95],
                    ]),
                ],
            ]),
        );
        expect(keys(next)).toEqual(["due-common", "due-rare", "n2", "n0", "n1"]);
    });

    it("keeps the weight of a card the count has none for", () => {
        const next = reweighRunCandidates(
            [unseen("n0", 0), unseen("n1", 1, 0.5)],
            new Map([["a", new Map([["n0", 0.6]])]]),
        );
        expect(next.map((entry) => entry.weight)).toEqual([0.6, 0.5]);
    });
});

describe("planNextSegment", () => {
    it("uses the fixed pace until five cards, then the observed pace", () => {
        expect(timedRunPaceSeconds(4, 100_000)).toBe(TIMED_RUN_INITIAL_PACE_SECONDS);
        expect(timedRunPaceSeconds(5, 100_000)).toBe(20);
        const due = [
            candidate({ positionKey: "a1", file: "a", treeIndex: 0, weight: 1 }),
            candidate({ positionKey: "a2", file: "a", treeIndex: 1, weight: 0.9 }),
            candidate({ positionKey: "b1", file: "b", treeIndex: 0, weight: 0.8 }),
        ];
        expect(planNextSegment(due, 20, 0, 0)?.positionKeys).toEqual(["a1"]);
        expect(planNextSegment(due, 40, 5, 100_000)?.positionKeys).toEqual(["a1", "a2"]);
    });

    it("considers due candidates only while one remains, even when a chapter also has unseen cards", () => {
        const mixed: TimedRunCandidate[] = [
            candidate({ positionKey: "a-due", file: "a", kind: "due", weight: 1, treeIndex: 0 }),
            candidate({ positionKey: "b-due", file: "b", kind: "due", weight: 0.5, treeIndex: 0 }),
            candidate({
                positionKey: "a-new-1",
                file: "a",
                kind: "unseen",
                weight: 0.9,
                treeIndex: 1,
            }),
            candidate({
                positionKey: "a-new-2",
                file: "a",
                kind: "unseen",
                weight: 0.8,
                treeIndex: 2,
            }),
        ];
        expect(planNextSegment(mixed, 10_000, 0, 0)).toEqual({
            file: "a",
            game: 0,
            positionKeys: ["a-due"],
        });
        const afterA = removeSegmentCandidates(mixed, {
            file: "a",
            game: 0,
            positionKeys: ["a-due"],
        });
        expect(planNextSegment(afterA, 10_000, 0, 0)).toEqual({
            file: "b",
            game: 0,
            positionKeys: ["b-due"],
        });
        const afterB = removeSegmentCandidates(afterA, {
            file: "b",
            game: 0,
            positionKeys: ["b-due"],
        });
        expect(planNextSegment(afterB, 10_000, 0, 0)?.positionKeys).toEqual(["a-new-1", "a-new-2"]);
    });

    it("hands out new cards in small segments, the most played first, and due cards uncut", () => {
        const many = (kind: TimedRunCandidate["kind"]) =>
            Array.from({ length: 20 }, (_, index) =>
                candidate({
                    positionKey: `${kind}-${index}`,
                    kind,
                    weight: 1 - index / 100,
                    treeIndex: 20 - index,
                }),
            );
        const first = planNextSegment(many("unseen"), 10_000, 0, 0)!;
        expect(first.positionKeys).toEqual(
            Array.from({ length: 8 }, (_, index) => `unseen-${7 - index}`),
        );
        // A preparation mixes both kinds in one tier: no less likely card overtakes a new one.
        const mixed = [...many("unseen"), ...many("due")].map((entry) => ({ ...entry, tier: 0 }));
        expect(planNextSegment(mixed, 10_000, 0, 0)?.positionKeys).toEqual(first.positionKeys);
        expect(planNextSegment(many("due"), 10_000, 0, 0)?.positionKeys).toHaveLength(20);
    });

    it("groups the first K considered cards and plays the highest-ranked chapter in tree order", () => {
        const due: TimedRunCandidate[] = [
            candidate({ positionKey: "b-late", file: "b", treeIndex: 1, weight: 1 }),
            candidate({ positionKey: "a1", file: "a", treeIndex: 0, weight: 0.9 }),
            candidate({ positionKey: "b-early", file: "b", treeIndex: 0, weight: 0.8 }),
            candidate({ positionKey: "c1", file: "c", treeIndex: 0, weight: 0.1 }),
        ];
        expect(planNextSegment(due, 45, 0, 0)).toEqual({
            file: "b",
            game: 0,
            positionKeys: ["b-early", "b-late"],
        });
    });

    it("returns a one-card segment when remaining time is positive but below pace", () => {
        const due = [
            candidate({ positionKey: "a1", file: "a", treeIndex: 0, weight: 1 }),
            candidate({ positionKey: "a2", file: "a", treeIndex: 1, weight: 0.9 }),
        ];
        const remaining = TIMED_RUN_INITIAL_PACE_SECONDS / 2;
        expect(remaining).toBeGreaterThan(0);
        expect(remaining).toBeLessThan(TIMED_RUN_INITIAL_PACE_SECONDS);
        expect(planNextSegment(due, remaining, 0, 0)).toEqual({
            file: "a",
            game: 0,
            positionKeys: ["a1"],
        });
    });

    it("returns null when none remain or the deadline has been reached", () => {
        expect(planNextSegment([], 30, 0, 0)).toBeNull();
        expect(planNextSegment([candidate({ positionKey: "a1", weight: 1 })], 0, 0, 0)).toBeNull();
    });
});

describe("candidate removal", () => {
    it("removes every card handed to a segment, including one the session never reached", () => {
        const remaining = removeSegmentCandidates(
            [
                candidate({ positionKey: "a1", file: "a", treeIndex: 0 }),
                candidate({ positionKey: "a2", file: "a", treeIndex: 1 }),
                candidate({ positionKey: "b1", file: "b", treeIndex: 0 }),
            ],
            { file: "a", game: 0, positionKeys: ["a1", "a2"] },
        );
        expect(remaining.map((entry) => entry.positionKey)).toEqual(["b1"]);
    });

    it("removes every candidate of a skipped chapter", () => {
        const remaining = removeChapterCandidates(
            [
                candidate({ positionKey: "a1", file: "a", kind: "due" }),
                candidate({ positionKey: "a2", file: "a", kind: "unseen" }),
                candidate({ positionKey: "b1", file: "b" }),
            ],
            "a",
            0,
        );
        expect(remaining.map((entry) => `${entry.file}:${entry.positionKey}`)).toEqual(["b:b1"]);
    });
});

describe("routing a file deck's cards to their training targets (A10, C6)", () => {
    const read = (trees: TreeState[]) => {
        const document = buildDocument(
            "r1",
            trees.map((tree, index) => ({
                index,
                stamp: `s${index}`,
                parsed: { tree, losses: [] },
            })),
            null,
        );
        if (document.status !== "ready") throw new Error("not ready");
        return document;
    };

    function game(moves: string[], orientation: "white" | "black", fen?: string): TreeState {
        const store = createTreeStore(undefined, defaultTree(fen));
        expect(store.getState().makeMoves({ payload: moves }).success).toBe(true);
        const state = store.getState();
        return { ...state, headers: { ...state.headers, orientation } };
    }

    it("a card of the merged tree trains in the tree tab; a black game's card in that game, though its position stands in the white tree", () => {
        const white = game(["e4", "e5", "Nf3"], "white");
        const black = game(["e4", "e5", "Nf3", "Nc6"], "black");
        const document = read([white, black]);
        const due = (cards: Position[]) =>
            cards.map((position) => ({
                ...position,
                card: { ...position.card, reps: 1, due: new Date(NOW.getTime() - 1000) },
            }));
        const deck = [
            ...due(buildFromTree(white.root, "white", [])),
            ...due(buildFromTree(black.root, "black", [])),
            // A card no game on disk asks (left from a deleted line) is not offered.
            ...due([{ ...buildFromTree(game(["d4", "d5"], "black").root, "black", [])[0] }]),
        ];
        const chapters = trainingGameChapters("file", deck, cardTrainingGames(document));
        const candidates = collectRunCandidates(chapters, NOW, true);
        const byGame = new Map(
            candidates.map((candidate) => [candidate.positionKey, candidate.game]),
        );
        // One white and one black game: the repertoire is White, the black game is outside it.
        for (const position of buildFromTree(white.root, "white", [])) {
            expect(byGame.get(getBoardState(position.fen))).toBe("tree");
        }
        for (const position of buildFromTree(black.root, "black", [])) {
            expect(byGame.get(getBoardState(position.fen))).toBe(1);
        }
        expect(candidates).toHaveLength(
            buildFromTree(white.root, "white", []).length +
                buildFromTree(black.root, "black", []).length,
        );
        // After 1. e4 the black card's position is in the white tree, yet not one of its cards.
        expect(byGame.get(getBoardState(buildFromTree(black.root, "black", [])[0].fen))).toBe(1);
        expect(chapters.map((chapter) => chapter.game)).toEqual(["tree", 1]);
    });

    it("a card both games of the tree ask trains in the tree tab, once", () => {
        const first = game(["e4", "e5", "Nf3"], "white");
        const second = game(["e4", "e5", "Nf3", "Nc6", "Bb5"], "white");
        const document = read([first, second]);
        const shared = buildFromTree(first.root, "white", [])[0];
        const games = cardTrainingGames(document);
        expect(games.get(getBoardState(shared.fen))).toBe("tree");
    });

    it("names for each game that asks a card the place it is trained: the tree, or its own tab", () => {
        const sicilian = game(["e4", "c5", "Nf3", "d6"], "black");
        const open = game(["e4", "c5", "Nf3", "e6"], "black");
        // The same position as a chapter of its own start, which the merged tree leaves out.
        const own = game(["Nf3", "Nc6"], "black", sicilian.root.children[0].children[0].fen);
        const paused = game(["d4", "d5"], "black");
        paused.headers = { ...paused.headers, other: { Training: "paused" } };
        const [, afterNf3] = buildFromTree(sicilian.root, "black", []);
        const key = getBoardState(afterNf3.fen);
        expect([...cardTargetsByGame(read([sicilian, open, own])).get(key)!]).toEqual([
            [0, "tree"],
            [1, "tree"],
            [2, 2],
        ]);
        const withPause = cardTargetsByGame(read([sicilian, open, paused]));
        expect([...withPause.get(key)!]).toEqual([
            [0, 0],
            [1, 1],
        ]);
        expect(withPause.has(getBoardState(paused.root.children[0].fen))).toBe(false);
    });

    it("with a chapter paused no card goes to the tree, a shared card trains in the unpaused chapter and the paused chapter's own cards in none", () => {
        const caroKann = game(["e4", "c6", "d4", "d5"], "black");
        const sicilian = game(["e4", "c5", "Nf3", "d6"], "black");
        const paused = {
            ...sicilian,
            headers: { ...sicilian.headers, other: { Training: "paused" } },
        };
        const [afterE4, afterD4] = buildFromTree(caroKann.root, "black", []);
        const [, afterNf3] = buildFromTree(sicilian.root, "black", []);
        const key = (position: Position) => getBoardState(position.fen);

        // Nothing paused: both chapters train in the tree tab.
        const active = cardTrainingGames(read([caroKann, sicilian]));
        expect([key(afterE4), key(afterD4), key(afterNf3)].map((k) => active.get(k))).toEqual([
            "tree",
            "tree",
            "tree",
        ]);

        const document = read([caroKann, paused]);
        const games = cardTrainingGames(document);
        expect(games.get(key(afterE4))).toBe(0);
        expect(games.get(key(afterD4))).toBe(0);
        expect(games.has(key(afterNf3))).toBe(false);
        expect([...games.values()]).not.toContain("tree");

        const deck = [afterE4, afterD4, afterNf3];
        expect(trainablePositions(document, deck)).toEqual([afterE4, afterD4]);
        // With no chapter paused every card of the file is offered.
        expect(trainablePositions(read([caroKann, sicilian]), deck)).toEqual(deck);
        // A document that cannot be read in full leaves the stored deck whole.
        expect(trainablePositions({ ...document, complete: false }, deck)).toBe(deck);
        expect(trainablePositions(null, deck)).toBe(deck);
        // A wholly paused file offers nothing.
        expect(trainablePositions(read([paused]), [afterNf3])).toEqual([]);
    });

    it("offers the cards the file asks now, with the deck's schedules, and loses none while a chapter is gone", () => {
        const caroKann = game(["e4", "c6", "d4", "d5"], "black");
        const dutch = game(["d4", "f5", "c4", "Nf6"], "black");
        const practised = (position: Position, index: number): Position => ({
            ...position,
            card: { ...position.card, reps: index + 1 },
            weight: 0.5,
        });
        const [caroCards, dutchCards] = [caroKann, dutch].map((tree) =>
            buildFromTree(tree.root, "black", []).map(practised),
        );
        const deck = [...caroCards, ...dutchCards];
        const both = read([caroKann, dutch]);
        expect(trainablePositions(both, deck)).toEqual(deck);
        expect(trainablePositions(read([caroKann]), deck)).toEqual(caroCards);
        expect(trainablePositions(read([caroKann, dutch]), deck)).toEqual(deck);

        // A line the deck does not hold yet is new; a card once out of scope is asked again.
        const added = trainablePositions(both, [{ ...caroCards[0], outOfScope: true }]);
        expect(added.map(({ card }) => card.reps)).toEqual([1, 0, 0, 0]);
        expect(added.some((position) => position.outOfScope)).toBe(false);
        // A game that lost moves when it was read is not trained, so its cards are not offered.
        const lossy = buildDocument(
            "r1",
            [caroKann, dutch].map((tree, index) => ({
                index,
                stamp: `s${index}`,
                parsed: { tree, losses: index === 1 ? ["variation"] : [] },
            })),
            null,
        );
        expect(trainablePositions(lossy, deck)).toEqual(caroCards);
        // The same document and deck give the same cards, so a list of files is merged once.
        expect(trainablePositions(both, deck)).toBe(trainablePositions(both, deck));
    });

    it('Home\'s "To train" row trains where its due cards are, the tree tab first, else where its new ones are', () => {
        const white = game(["e4", "e5", "Nf3"], "white");
        const whiteToo = game(["d4", "d5", "c4"], "white");
        const black = game(["c4", "e5", "Nc3", "Nf6"], "black");
        const document = read([white, whiteToo, black]);
        const dueNow = (position: Position): Position => ({
            ...position,
            card: { ...position.card, reps: 1, due: new Date(NOW.getTime() - 1000) },
        });
        const later = (position: Position): Position => ({
            ...position,
            card: { ...position.card, reps: 1, due: new Date(NOW.getTime() + 86_400_000) },
        });
        const treeCards = buildFromTree(white.root, "white", []);
        const blackCards = buildFromTree(black.root, "black", []);
        // Only a card of the outside black game is due: its game.
        expect(
            dueTrainingTarget(document, [...treeCards.map(later), ...blackCards.map(dueNow)], NOW),
        ).toBe(2);
        // A due card of the tree, even after it: the tree tab.
        expect(
            dueTrainingTarget(document, [...blackCards.map(dueNow), dueNow(treeCards[0])], NOW),
        ).toBe("tree");
        // Nothing due: the never trained cards decide the same way.
        expect(dueTrainingTarget(document, [...treeCards.map(later), ...blackCards], NOW)).toBe(2);
        expect(dueTrainingTarget(document, [...blackCards, treeCards[0]], NOW)).toBe("tree");
        // A due card wins over a new one of the tree.
        expect(dueTrainingTarget(document, [...treeCards, ...blackCards.map(dueNow)], NOW)).toBe(2);
        // Neither due nor new: no target.
        expect(dueTrainingTarget(document, treeCards.map(later), NOW)).toBeNull();
    });
});

it("a lower tier is planned alone, whatever is due or fits the time", () => {
    const candidate = (
        file: string,
        positionKey: string,
        tier: number,
        kind: TimedRunCandidate["kind"],
    ): TimedRunCandidate => ({
        file,
        game: 0,
        positionKey,
        kind,
        weight: 0.5,
        dueAt: 0,
        treeIndex: 0,
        tier,
    });
    const candidates = [
        candidate("a", "his-a", 0, "unseen"),
        candidate("b", "his-b", 0, "unseen"),
        candidate("a", "reply-a", 1, "due"),
    ];
    const segments: string[][] = [];
    let left: TimedRunCandidate[] = candidates;
    for (;;) {
        const segment = planNextSegment(left, 10_000, 0, 0);
        if (!segment) break;
        segments.push(segment.positionKeys);
        left = removeSegmentCandidates(left, segment);
    }
    expect(segments).toEqual([["his-a"], ["his-b"], ["reply-a"]]);
});
