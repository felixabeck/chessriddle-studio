import { parseUci } from "chessops";
import { type Card, createEmptyCard } from "ts-fsrs";
import { expect, test } from "vitest";
import {
    buildFromTree,
    classifyPracticeAnswer,
    getCardStatus,
    getNextReviewTimes,
    getStats,
    inScopeCards,
    repeatCard,
    resolvePracticeCard,
    retentionForWeight,
    syncDeck,
    updateCardPerformance,
} from "./opening";
import { positionSchema } from "@/utils/practicePosition";
import { openingLine } from "@/utils/tests/openingLine";
import {
    createNode,
    defaultTree,
    getBoardState,
    treeIterator,
    type TreeNode,
} from "@/utils/treeReducer";

test.each([
    {
        name: "empty Start keeps the root skipped",
        start: [],
        moves: ["e4", "e5", "Nf3"],
        answers: ["Nf3"],
    },
    {
        name: "White-to-move Start includes its answer",
        start: [0, 0],
        moves: ["e4", "e5", "Nf3"],
        answers: ["Nf3"],
    },
    {
        name: "Black-to-move Start excludes earlier White answers",
        start: [0, 0, 0],
        moves: ["e4", "e5", "Nf3", "Nc6", "Bb5"],
        answers: ["Bb5"],
    },
])("practice $name", ({ start, moves, answers }) => {
    const root = openingLine(moves);

    expect(buildFromTree(root, "white", start).map(({ answer }) => answer)).toEqual(answers);
});

function transposedOpening() {
    const root = openingLine(["Nf3", "Nf6", "g3", "g6", "Bg2", "Bg7"]);
    root.children.push(...openingLine(["g3", "g6", "Nf3", "Nf6", "Bg2", "d5"]).children);
    return root;
}

test.each([
    {
        name: "transpositions",
        tree: transposedOpening,
        color: "black" as const,
        start: [],
        answers: ["Nf6", "g6", "Bg7", "g6", "Nf6"],
    },
    {
        name: "Black-to-move start FEN",
        tree: () =>
            openingLine(
                ["c5", "Nf3", "d6"],
                "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 12",
            ),
        color: "black" as const,
        start: [],
        answers: ["d6"],
    },
    {
        name: "headers.start excludes the earlier transposition",
        tree: transposedOpening,
        color: "black" as const,
        start: [1, 0, 0, 0, 0],
        answers: ["d5"],
    },
    {
        name: "node without children",
        tree: () => openingLine(["e4"]),
        color: "black" as const,
        start: [],
        answers: [],
    },
])("live resolver matches deck construction for $name", ({ tree, color, start, answers }) => {
    const root = tree();
    const cards = buildFromTree(root, color, start);
    expect(cards.map(({ answer }) => answer)).toEqual(answers);
    for (const frame of treeIterator(root)) {
        const key = getBoardState(frame.node.fen);
        const expected = cards.find(({ fen }) => getBoardState(fen) === key);
        const resolved = resolvePracticeCard(root, key, color, start);
        expect(resolved && { fen: resolved.fen, answer: resolved.answer }).toEqual(
            expected && { fen: expected.fen, answer: expected.answer },
        );
        expect(resolved?.frame.node.fen).toBe(expected?.fen);
        expect(resolved?.frame.node.children[0].san).toBe(expected?.answer);
    }
});

test("the live resolver answers an empty key without walking the tree", () => {
    // A session without a card passes an empty key on every render; no position has one.
    const root = openingLine(["e4", "e5"]);
    Object.defineProperty(root, "children", {
        get() {
            throw new Error("the tree was walked");
        },
    });
    expect(resolvePracticeCard(root, "", "white", [])).toBeUndefined();
});

test("deck synchronization creates and retains the White-to-move Start card", () => {
    const root = openingLine(["e4", "e5", "Nf3"]);
    const created = syncDeck([], [{ root: root, color: "white", start: [0, 0] }]);
    expect(created.positions.map(({ answer }) => answer)).toEqual(["Nf3"]);
    expect(created.added).toBe(1);

    const [existing] = buildFromTree(root, "white", []);
    existing.card.reps = 4;
    const retained = syncDeck([existing], [{ root: root, color: "white", start: [0, 0] }]);
    expect(retained.positions).toEqual([existing]);
    expect(retained.positions[0].card).toBe(existing.card);
    expect(retained).toMatchObject({ added: 0, removed: 0, updated: 0 });
});

test("non-empty Start excludes sibling branches from practice", () => {
    const root = openingLine(["e4", "e5", "Nf3"]);
    root.children.push(...openingLine(["d4", "d5", "c4"]).children);

    expect(buildFromTree(root, "white", []).map(({ answer }) => answer)).toEqual(["Nf3", "c4"]);
    expect(buildFromTree(root, "white", [0, 0]).map(({ answer }) => answer)).toEqual(["Nf3"]);
});

test("setting Start flags a sibling-branch card during deck synchronization", () => {
    const root = openingLine(["e4", "e5", "Nf3"]);
    root.children.push(...openingLine(["d4", "d5", "c4"]).children);
    const existing = buildFromTree(root, "white", []);
    existing[0].card.reps = 4;

    const result = syncDeck(existing, [{ root: root, color: "white", start: [0, 0] }]);

    expect(result.positions.map(({ answer }) => answer)).toEqual(["Nf3", "c4"]);
    expect(result.positions[0].card).toBe(existing[0].card);
    expect(result.positions[1]).toEqual({ ...existing[1], outOfScope: true });
    expect(result).toMatchObject({ added: 0, removed: 0, updated: 1 });

    const widened = syncDeck(result.positions, [{ root: root, color: "white", start: [] }]);
    expect(widened).toMatchObject({ added: 0, removed: 0, updated: 1, reordered: false });
    expect(widened.positions[1]).toEqual(existing[1]);
    expect(widened.positions[1].card).toBe(existing[1].card);
    expect(widened.positions[1]).not.toHaveProperty("outOfScope");
});

test("deck synchronization retains a rated Bb5 card the retained set holds", () => {
    const treeA = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    const treeB = openingLine(["e4", "e5", "Nf3", "Nc6"]);
    const deck = buildFromTree(treeA, "white", []);
    const index = deck.findIndex((position) => position.answer === "Bb5");
    const rated = updateCardPerformance(deck, index, deck[index].card, 3)!.positions;
    const bb5 = rated[index];
    expect(bb5.card.reps).toBeGreaterThan(0);
    const retained = new Set([getBoardState(bb5.fen)]);

    const result = syncDeck(rated, [{ root: treeB, color: "white", start: [] }], retained);

    expect(result).toMatchObject({ removed: 0, added: 0, reordered: false });
    expect(result.positions[index]).toBe(bb5);
    expect(result.positions[index].card.reps).toBeGreaterThan(0);
    expect(result.positions[index].card.due).toEqual(bb5.card.due);
    expect(syncDeck(rated, [{ root: treeB, color: "white", start: [] }]).removed).toBe(1);
    expect(syncDeck(rated, [{ root: treeA, color: "white", start: [] }], retained).removed).toBe(0);
});

test("a retained card a readable source holds only off scope stays as it is, not out of scope", () => {
    // Bb5 is a White card of the unread game; the readable source (Black) holds its position.
    const unread = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    const readable = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"]);
    const deck = buildFromTree(unread, "white", []);
    const bb5 = deck.find((position) => position.answer === "Bb5")!;

    const flagged = syncDeck(deck, [{ root: readable, color: "black", start: [] }]);
    expect(flagged.positions.find((position) => position.fen === bb5.fen)?.outOfScope).toBe(true);

    const retained = new Set(deck.map((position) => getBoardState(position.fen)));
    const kept = syncDeck(deck, [{ root: readable, color: "black", start: [] }], retained);
    expect(kept.positions.find((position) => position.fen === bb5.fen)).toBe(bb5);
    expect(kept.removed).toBe(0);
});

test("retained cards follow tree cards in existing order with deduplication and reordering", () => {
    const tree = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4"]);
    const cards = buildFromTree(tree, "white", []);
    const existing = [cards[1], cards[2], cards[0], cards[1]];
    const retained = new Set(cards.map((position) => getBoardState(position.fen)));

    const result = syncDeck(
        existing,
        [{ root: openingLine(["e4", "e5", "Nf3"]), color: "white", start: [] }],
        retained,
    );

    expect(result.positions).toEqual([cards[0], cards[1], cards[2]]);
    expect(result).toMatchObject({ added: 0, removed: 1, reordered: false });
    const reordered = syncDeck(
        existing.slice(0, 3),
        [{ root: openingLine(["e4", "e5", "Nf3"]), color: "white", start: [] }],
        retained,
    );
    expect(reordered).toMatchObject({ removed: 0, reordered: true });
    expect(reordered.positions).toEqual([cards[0], cards[1], cards[2]]);
});

const statusNow = new Date("2026-11-08T12:00:00.000Z");
test.each([
    { name: "past ISO due", due: "2026-11-08T11:59:59.000Z", reps: 1, status: "due" },
    { name: "future ISO due", due: "2026-11-08T12:00:01.000Z", reps: 1, status: "practiced" },
    { name: "past Date due", due: new Date("2026-11-08T11:59:59.000Z"), reps: 1, status: "due" },
    {
        name: "future Date due",
        due: new Date("2026-11-08T12:00:01.000Z"),
        reps: 1,
        status: "practiced",
    },
    { name: "exact ISO due instant", due: statusNow.toISOString(), reps: 1, status: "due" },
    { name: "exact Date due instant", due: statusNow, reps: 1, status: "due" },
    { name: "unseen past due", due: "2026-11-08T11:59:59.000Z", reps: 0, status: "unseen" },
    { name: "unseen future due", due: "2026-11-08T12:00:01.000Z", reps: 0, status: "unseen" },
])("classifies a card with $name", ({ due, reps, status }) => {
    const card = { ...createEmptyCard(), due, reps } as Card;

    expect(getCardStatus(card, statusNow)).toBe(status);
});

function practiceNode(fen: string, answer: string): TreeNode {
    const position = createNode({
        fen,
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves: 2,
    });
    position.children.push(
        createNode({
            fen: `${answer} b - - 0 1`,
            move: parseUci("e7e5")!,
            san: answer,
            halfMoves: 3,
        }),
    );
    return position;
}

test("practice collapses clock-only transpositions but retains distinct positions", () => {
    const root = defaultTree().root;
    root.children.push(
        practiceNode("8/8/8/8/8/8/4P3/K6k w - - 0 12", "e5"),
        practiceNode("8/8/8/8/8/8/4P3/K6k w - - 47 99", "e6"),
        practiceNode("8/8/8/8/8/8/3P4/K6k w - - 0 12", "d5"),
    );

    const cards = buildFromTree(root, "white", []);

    expect(cards.map((card) => card.answer)).toEqual(["e5", "d5"]);
});

test("practice builds 8,000 distinct cards in walk order in under one second", () => {
    const root = defaultTree().root;
    const answers: string[] = [];
    for (let index = 0; index < 8_000; index++) {
        const pawnRanks = index
            .toString(8)
            .padStart(5, "0")
            .split("")
            .map((digit) => {
                const file = Number(digit);
                if (file === 0) return "P7";
                if (file === 7) return "7P";
                return `${file}P${7 - file}`;
            });
        const fen = `k7/${pawnRanks.join("/")}/8/K7 w - - 0 1`;
        const answer = `move-${index}`;
        root.children.push(practiceNode(fen, answer));
        answers.push(answer);
    }

    const startedAt = performance.now();
    const cards = buildFromTree(root, "white", []);
    const elapsedMs = performance.now() - startedAt;

    expect(cards).toHaveLength(8_000);
    expect(cards.map((card) => card.answer)).toEqual(answers);
    expect(elapsedMs).toBeLessThan(1_000);
});

test("deck synchronization preserves a card across clock-only FEN changes", () => {
    const originalTree = defaultTree().root;
    originalTree.children.push(practiceNode("8/8/8/8/8/8/4P3/K6k w - - 0 12", "e5"));
    const [existing] = buildFromTree(originalTree, "white", []);
    existing.card.reps = 4;

    const refreshedTree = defaultTree().root;
    refreshedTree.children.push(practiceNode("8/8/8/8/8/8/4P3/K6k w - - 30 44", "e6"));
    const result = syncDeck([existing], [{ root: refreshedTree, color: "white", start: [] }]);

    expect(result).toMatchObject({ added: 0, removed: 0, updated: 1 });
    expect(result.positions[0].card.reps).toBe(4);
    expect(result.positions[0].answer).toBe("e6");
    expect(result.positions[0].fen).toBe("8/8/8/8/8/8/4P3/K6k w - - 30 44");
});

test("deck synchronization reports a clock-only FEN change as an update", () => {
    const originalTree = defaultTree().root;
    originalTree.children.push(practiceNode("8/8/8/8/8/8/4P3/K6k w - - 0 12", "e5"));
    const [existing] = buildFromTree(originalTree, "white", []);

    const refreshedTree = defaultTree().root;
    refreshedTree.children.push(practiceNode("8/8/8/8/8/8/4P3/K6k w - - 30 44", "e5"));
    const result = syncDeck([existing], [{ root: refreshedTree, color: "white", start: [] }]);

    expect(result).toMatchObject({ added: 0, removed: 0, updated: 1 });
    expect(result.positions[0].fen).toBe("8/8/8/8/8/8/4P3/K6k w - - 30 44");
});

test("deck synchronization reports a reordering of the same cards", () => {
    const originalTree = defaultTree().root;
    originalTree.children.push(
        practiceNode("8/8/8/8/8/8/4P3/K6k w - - 0 12", "e5"),
        practiceNode("8/8/8/8/8/8/3P4/K6k w - - 0 12", "d5"),
    );
    const existing = buildFromTree(originalTree, "white", []);

    const reorderedTree = defaultTree().root;
    reorderedTree.children.push(
        practiceNode("8/8/8/8/8/8/3P4/K6k w - - 0 12", "d5"),
        practiceNode("8/8/8/8/8/8/4P3/K6k w - - 0 12", "e5"),
    );
    const result = syncDeck(existing, [{ root: reorderedTree, color: "white", start: [] }]);

    expect(result).toMatchObject({ added: 0, removed: 0, updated: 0, reordered: true });
    expect(result.positions.map((card) => card.answer)).toEqual(["d5", "e5"]);
    expect(syncDeck(existing, [{ root: originalTree, color: "white", start: [] }]).reordered).toBe(
        false,
    );
});

test.each([
    { name: "addition", existing: [], fresh: [0], added: 1, removed: 0 },
    { name: "removal", existing: [0, 1], fresh: [1], added: 0, removed: 1 },
    { name: "replacement", existing: [0], fresh: [1], added: 1, removed: 1 },
    { name: "empty tree", existing: [0, 1], fresh: [], added: 0, removed: 2 },
    { name: "empty deck and tree", existing: [], fresh: [], added: 0, removed: 0 },
    { name: "unchanged deck", existing: [0, 1], fresh: [0, 1], added: 0, removed: 0 },
    { name: "duplicate and absent card", existing: [0, 0, 1], fresh: [0], added: 0, removed: 2 },
])("deck synchronization counts $name", ({ existing, fresh, added, removed }) => {
    const nodes = [
        practiceNode("8/8/8/8/8/8/4P3/K6k w - - 0 12", "e5"),
        practiceNode("8/8/8/8/8/8/3P4/K6k w - - 0 12", "d5"),
    ];
    const original = defaultTree().root;
    original.children.push(...nodes);
    const cards = buildFromTree(original, "white", []);
    const refreshed = defaultTree().root;
    refreshed.children.push(...fresh.map((index) => nodes[index]));

    const result = syncDeck(
        existing.map((index) => cards[index]),
        [{ root: refreshed, color: "white", start: [] }],
    );

    expect(result).toMatchObject({ added, removed, updated: 0, reordered: false });
    expect(result.positions.map(({ fen }) => fen)).toEqual(fresh.map((index) => cards[index].fen));
});

const identityRefreshes = [
    {
        name: "EP",
        raw: "4k3/8/8/3p4/8/8/4P3/4K3 w - d6 0 2",
        canonical: "4k3/8/8/3p4/8/8/4P3/4K3 w - - 12 8",
    },
    {
        name: "castling",
        raw: "4k3/8/8/3p4/8/8/4P3/R3K2R w HA - 0 2",
        canonical: "4k3/8/8/3p4/8/8/4P3/R3K2R w KQ - 12 8",
    },
];

test.each(
    identityRefreshes.flatMap((identity) =>
        [false, true].map((duplicate) => ({ ...identity, duplicate })),
    ),
)(
    "$name-equivalent deck refresh retains scheduling with an admissible duplicate=$duplicate",
    ({ raw, canonical, duplicate }) => {
        const original = defaultTree().root;
        original.children.push(practiceNode(raw, "e4"));
        const [first] = buildFromTree(original, "white", []);
        first.card.reps = 4;
        const last = { ...first, fen: canonical, card: { ...first.card, reps: 9 } };
        const existing = duplicate ? [first, last] : [first];
        const refreshed = defaultTree().root;
        refreshed.children.push(practiceNode(canonical, "Kf2"), practiceNode(raw, "e4"));
        expect(
            buildFromTree(refreshed, "white", []).map(({ fen, answer }) => ({ fen, answer })),
        ).toEqual([{ fen: canonical, answer: "Kf2" }]);

        const result = syncDeck(existing, [{ root: refreshed, color: "white", start: [] }]);
        expect(result).toMatchObject({
            added: 0,
            removed: duplicate ? 1 : 0,
            updated: 1,
            reordered: false,
        });
        expect(result.positions).toHaveLength(1);
        expect(result.positions[0]).toEqual({
            ...first,
            fen: canonical,
            answer: "Kf2",
            card: duplicate ? last.card : first.card,
        });
        expect(existing[0].fen).toBe(raw);
        const review = updateCardPerformance([first], 0, first.card, 3)!;
        expect(review.entry.fen).toBe(raw);
        expect(review.entryId).toMatch(/^[0-9a-f-]{36}$/);
        expect(review.positions[0].fen).toBe(raw);
    },
);

test.each(identityRefreshes)(
    "deck synchronization signals an unchanged-answer $name duplicate removal",
    ({ raw, canonical }) => {
        const original = defaultTree().root;
        original.children.push(practiceNode(raw, "e4"));
        const [first] = buildFromTree(original, "white", []);
        first.card.reps = 4;
        const last = { ...first, fen: canonical, card: { ...first.card, reps: 9 } };
        const existing = [first, last];
        const review = updateCardPerformance([first], 0, first.card, 3)!;
        const inputBefore = structuredClone(existing);
        const reviewBefore = structuredClone(review);
        const refreshed = defaultTree().root;
        refreshed.children.push(practiceNode(canonical, "e4"));

        const result = syncDeck(existing, [{ root: refreshed, color: "white", start: [] }]);

        expect(result.positions).toEqual([last]);
        expect(result.positions[0].card).toBe(last.card);
        expect(existing).toEqual(inputBefore);
        expect(review).toEqual(reviewBefore);
        expect(review.entry.fen).toBe(raw);
        expect(review.entryId).toMatch(/^[0-9a-f-]{36}$/);
        expect(result).toMatchObject({ added: 0, removed: 1, updated: 0, reordered: false });
        expect(
            syncDeck(result.positions, [{ root: refreshed, color: "white", start: [] }]),
        ).toEqual({
            positions: result.positions,
            added: 0,
            removed: 0,
            updated: 0,
            reordered: false,
            dropped: [],
        });
    },
);

const ruyLopez = ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4"] as const;
const dueInTwentyDays = new Date(statusNow.getTime() + 20 * 24 * 60 * 60 * 1000);

function scheduleWhiteCards(root: TreeNode) {
    const white = buildFromTree(root, "white", []);
    for (const position of white) {
        position.card = { ...position.card, reps: 5, stability: 30, due: dueInTwentyDays };
    }
    return white;
}

test("flipping orientation keeps the other side's cards out of scope with their schedule", () => {
    const root = openingLine([...ruyLopez]);
    const white = scheduleWhiteCards(root);
    const blackAnswers = buildFromTree(root, "black", []).map(({ answer }) => answer);

    const flipped = syncDeck(white, [{ root: root, color: "black", start: [] }]);

    expect(flipped).toMatchObject({ added: 3, removed: 0 });
    const flagged = flipped.positions.filter((position) => position.outOfScope);
    expect(flagged.map(({ answer }) => answer)).toEqual(white.map(({ answer }) => answer));
    for (const position of flagged) {
        expect(position.card.reps).toBe(5);
        expect(position.card.stability).toBe(30);
        expect(position.card.due).toEqual(dueInTwentyDays);
    }
    expect(inScopeCards(flipped.positions).map(({ answer }) => answer)).toEqual(blackAnswers);

    const restored = syncDeck(flipped.positions, [{ root: root, color: "white", start: [] }]);
    expect(restored).toMatchObject({ added: 0, removed: 0 });
    const inScope = inScopeCards(restored.positions);
    expect(inScope.map(({ answer, card, outOfScope }) => ({ answer, card, outOfScope }))).toEqual(
        white.map(({ answer, card }) => ({ answer, card, outOfScope: undefined })),
    );
    for (const position of inScope) {
        expect(position).not.toHaveProperty("outOfScope");
        expect(position.card.reps).toBe(5);
        expect(position.card.due).toEqual(dueInTwentyDays);
    }
    expect(
        restored.positions.filter((position) => position.outOfScope).map(({ answer }) => answer),
    ).toEqual(blackAnswers);
});

test("narrowing Start flags earlier cards and widening restores their schedule", () => {
    const root = openingLine([...ruyLopez]);
    const all = scheduleWhiteCards(root);

    const narrowed = syncDeck(all, [{ root: root, color: "white", start: [0, 0, 0, 0] }]);
    expect(narrowed).toMatchObject({ removed: 0 });
    expect(inScopeCards(narrowed.positions).map(({ answer }) => answer)).toEqual(
        buildFromTree(root, "white", [0, 0, 0, 0]).map(({ answer }) => answer),
    );
    const nf3Card = narrowed.positions.find((position) => position.answer === "Nf3");
    expect(nf3Card?.outOfScope).toBe(true);
    expect(nf3Card?.card.reps).toBe(5);
    expect(nf3Card?.card.due).toEqual(dueInTwentyDays);

    const widened = syncDeck(narrowed.positions, [{ root: root, color: "white", start: [] }]);
    const restoredNf3Card = widened.positions.find((position) => position.answer === "Nf3");
    expect(widened).toMatchObject({ added: 0, removed: 0, updated: 1 });
    expect(restoredNf3Card).not.toHaveProperty("outOfScope");
    expect(restoredNf3Card?.card.reps).toBe(5);
    expect(restoredNf3Card?.card.due).toEqual(dueInTwentyDays);
});

test("cards below a move marked as a mistake wait out of scope and return when the mark goes", () => {
    const root = openingLine([...ruyLopez]);
    const cards = scheduleWhiteCards(root);
    expect(cards.map(({ answer }) => answer)).toEqual(["Nf3", "Bb5", "Ba4"]);
    const bb5 = root.children[0].children[0].children[0].children[0].children[0];
    expect(bb5.san).toBe("Bb5");

    // 3. Bb5 marked: its own position has no other reply, and nothing below it is asked.
    bb5.nags = [2];
    const marked = syncDeck(cards, [{ root, color: "white", start: [] }]);
    expect(marked).toMatchObject({ added: 0, removed: 0 });
    expect(inScopeCards(marked.positions).map(({ answer }) => answer)).toEqual(["Nf3"]);
    expect(marked.positions).toEqual([
        cards[0],
        { ...cards[1], outOfScope: true },
        { ...cards[2], outOfScope: true },
    ]);

    bb5.nags = [];
    const unmarked = syncDeck(marked.positions, [{ root, color: "white", start: [] }]);
    expect(unmarked).toMatchObject({ added: 0, removed: 0 });
    expect(unmarked.positions).toEqual(cards);
});

test("removing a line from the tree still drops its card", () => {
    const root = openingLine([...ruyLopez]);
    const existing = scheduleWhiteCards(root);
    const shorter = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]);

    const result = syncDeck(existing, [{ root: shorter, color: "white", start: [] }]);

    expect(result.removed).toBeGreaterThan(0);
    expect(result.positions.map(({ answer }) => answer)).toEqual(
        buildFromTree(shorter, "white", []).map(({ answer }) => answer),
    );
    expect(result.positions.some((position) => position.answer === "Ba4")).toBe(false);
});

test("a remembered card returns with its schedule only when its position is in a tree again", () => {
    const root = openingLine([...ruyLopez]);
    const existing = scheduleWhiteCards(root);
    const shorter = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    const removed = syncDeck(existing, [{ root: shorter, color: "white", start: [] }]);
    expect(removed.dropped.map(({ answer }) => answer)).toEqual(["Ba4"]);

    const stillGone = syncDeck(
        removed.positions,
        [{ root: shorter, color: "white", start: [] }],
        new Set(),
        removed.dropped,
    );
    expect(stillGone).toMatchObject({ added: 0, removed: 0, updated: 0, reordered: false });
    expect(stillGone.dropped).toEqual([]);
    expect(stillGone.positions).toEqual(removed.positions);

    const undone = syncDeck(
        removed.positions,
        [{ root, color: "white", start: [] }],
        new Set(),
        removed.dropped,
    );
    expect(undone).toMatchObject({ added: 1, removed: 0 });
    expect(undone.positions).toEqual(existing);

    // The history belongs to the position: another answer or move number keeps it, as in a deck.
    const [ba4Position] = removed.dropped;
    const changed = syncDeck(removed.positions, [{ root, color: "white", start: [] }], new Set(), [
        { ...ba4Position, answer: "Bxc6", fen: ba4Position.fen.replace(/ \d+$/, " 40") },
    ]);
    expect(changed.positions).toEqual(existing);

    // Undone while the board is flipped: the card is kept for the other side.
    const flipped = syncDeck(
        removed.positions,
        [{ root, color: "black", start: [] }],
        new Set(),
        removed.dropped,
    );
    const ba4 = flipped.positions.find(({ answer }) => answer === "Ba4");
    expect(ba4).toEqual({ ...existing.at(-1), outOfScope: true });
});

test("a card the deck holds wins over the remembered one", () => {
    const root = openingLine([...ruyLopez]);
    const existing = scheduleWhiteCards(root);
    const older = existing.map((position) => ({
        ...position,
        card: { ...position.card, reps: 1 },
    }));
    const result = syncDeck(existing, [{ root, color: "white", start: [] }], new Set(), older);
    expect(result).toMatchObject({ added: 0, removed: 0, updated: 0 });
    expect(result.positions).toEqual(existing);
});

test("positionSchema keeps the outOfScope flag", () => {
    const card = createEmptyCard();
    expect(
        positionSchema.parse({
            fen: "8/8/8/8/8/8/8/8 w - - 0 1",
            answer: "e4",
            card,
            outOfScope: true,
        }).outOfScope,
    ).toBe(true);
    expect(
        positionSchema.parse({
            fen: "8/8/8/8/8/8/8/8 w - - 0 1",
            answer: "e4",
            card,
        }),
    ).not.toHaveProperty("outOfScope");
});

test("positionSchema keeps a valid weight through a round trip", () => {
    const card = createEmptyCard();
    expect(
        positionSchema.parse({
            fen: "8/8/8/8/8/8/8/8 w - - 0 1",
            answer: "e4",
            card,
            weight: 0.125,
        }).weight,
    ).toBe(0.125);
});

test.each([0, -0.1, 1.1, Number.NaN, Number.POSITIVE_INFINITY, "0.5", null])(
    "positionSchema reads invalid stored weight %j as absent without failing the deck",
    (weight) => {
        const card = createEmptyCard();
        const parsed = positionSchema.parse({
            fen: "8/8/8/8/8/8/8/8 w - - 0 1",
            answer: "e4",
            card,
            weight,
        });
        expect(parsed.weight).toBeUndefined();
    },
);

test("sync and rating keep a stored weight", () => {
    const root = openingLine(["e4", "e5", "Nf3"]);
    const [position] = buildFromTree(root, "white", []);
    const weighted = { ...position, weight: 0.8 };
    const synced = syncDeck([weighted], [{ root: root, color: "white", start: [] }]);
    expect(synced.positions[0].weight).toBe(0.8);
    const rated = updateCardPerformance(synced.positions, 0, synced.positions[0].card, 3)!;
    expect(rated.positions[0].weight).toBe(0.8);
});

test.each([
    { weight: 0.1, retention: 0.95 },
    { weight: 0.01, retention: 0.9 },
    { weight: 0.001, retention: 0.85 },
    { weight: 1, retention: 0.95 },
    { weight: 0.0001, retention: 0.85 },
    { weight: undefined, retention: 0.9 },
    { weight: 0, retention: 0.9 },
    { weight: Number.NaN, retention: 0.9 },
    { weight: 1.1, retention: 0.9 },
])("retentionForWeight maps $weight to $retention", ({ weight, retention }) => {
    expect(retentionForWeight(weight)).toBe(retention);
});

test("a high-weight rating is due sooner than the same rating with a low weight when fuzz is on", () => {
    const now = new Date("2026-11-24T12:00:00Z");
    const [position] = buildFromTree(openingLine(["e4", "e5", "Nf3"]), "white", []);
    const learned = {
        ...position,
        card: {
            ...position.card,
            reps: 5,
            state: 2,
            stability: 100,
            difficulty: 5,
            elapsed_days: 30,
            scheduled_days: 100,
            last_review: new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000),
            due: now,
        },
    };
    const high = { ...learned, weight: 0.1 };
    const low = { ...learned, weight: 0.001 };
    const schedule = { now, enableFuzz: true } as const;
    const highDue = updateCardPerformance([high], 0, high.card, 3, schedule)!.positions[0].card.due;
    const lowDue = updateCardPerformance([low], 0, low.card, 3, schedule)!.positions[0].card.due;
    const highInterval = new Date(highDue).getTime() - now.getTime();
    const lowInterval = new Date(lowDue).getTime() - now.getTime();
    // 0.95 vs 0.85 targets give about 3.4x via 9*(1/R-1), fuzz moves an interval by a few percent.
    const MIN_INTERVAL_RATIO = 2;
    expect(highInterval).toBeLessThan(lowInterval);
    expect(lowInterval).toBeGreaterThan(highInterval * MIN_INTERVAL_RATIO);
});

test("a high-weight rating is due sooner than the same rating with a low weight with fuzz off", () => {
    const now = new Date("2026-11-24T12:00:00Z");
    const [position] = buildFromTree(openingLine(["e4", "e5", "Nf3"]), "white", []);
    const learned = {
        ...position,
        card: {
            ...position.card,
            reps: 5,
            state: 2,
            stability: 30,
            difficulty: 5,
            elapsed_days: 10,
            scheduled_days: 30,
            last_review: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000),
            due: now,
        },
    };
    const high = { ...learned, weight: 0.1 };
    const low = { ...learned, weight: 0.001 };
    const schedule = { now, enableFuzz: false } as const;
    const highDue = updateCardPerformance([high], 0, high.card, 3, schedule)!.positions[0].card.due;
    const lowDue = updateCardPerformance([low], 0, low.card, 3, schedule)!.positions[0].card.due;
    expect(new Date(highDue).getTime()).toBeLessThan(new Date(lowDue).getTime());
});

test("grade-button times match the rating for the same weight", () => {
    const now = new Date("2026-11-24T12:00:00Z");
    const [position] = buildFromTree(openingLine(["e4", "e5", "Nf3"]), "white", []);
    const weighted = { ...position, weight: 0.1 };
    const schedule = { now, enableFuzz: false } as const;
    const reviewTimes = getNextReviewTimes(weighted.card, weighted.weight, schedule);
    for (const grade of [1, 2, 3, 4] as const) {
        const rated = updateCardPerformance([weighted], 0, weighted.card, grade, schedule)!;
        expect(rated.positions[0].card.due).toEqual(reviewTimes[grade]);
    }
});

test("getStats ignores out-of-scope cards", () => {
    const positions = buildFromTree(openingLine([...ruyLopez]), "white", []);
    positions[0].card = { ...positions[0].card, reps: 2, due: statusNow };
    positions[1].card = {
        ...positions[1].card,
        reps: 3,
        due: new Date(statusNow.getTime() + 60_000),
    };
    positions[1].outOfScope = true;
    positions[2].outOfScope = true;
    const before = structuredClone(positions);

    expect(getStats(positions, statusNow)).toEqual({
        unseen: 0,
        due: 1,
        learned: 1,
        total: 1,
        nextDue: null,
    });
    expect(inScopeCards(positions)).toEqual([positions[0]]);
    expect(positions).toEqual(before);
});

test("learned statistics include due reviews and keep the existing status counts", () => {
    const positions = buildFromTree(
        openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4"]),
        "white",
        [],
    );
    positions[0].card = { ...positions[0].card, reps: 2, due: statusNow };
    const nextDue = new Date(statusNow.getTime() + 60_000);
    positions[1].card = { ...positions[1].card, reps: 3, due: nextDue };
    const before = structuredClone(positions);

    expect(getStats(positions, statusNow)).toEqual({
        unseen: 1,
        due: 1,
        learned: 2,
        total: 3,
        nextDue,
    });
    expect(getStats(positions, new Date(nextDue.getTime() + 1))).toMatchObject({
        unseen: 1,
        due: 2,
        learned: 2,
        nextDue: null,
    });
    expect(getStats([], statusNow)).toEqual({
        unseen: 0,
        due: 0,
        learned: 0,
        total: 0,
        nextDue: null,
    });
    expect(positions).toEqual(before);
});

test("every own reply at the card's node counts, a reply marked as a mistake does not", () => {
    const root = openingLine(["e4", "e5", "Nf3"]);
    const frame = root.children[0].children[0];
    frame.children.push(...openingLine(["e4", "e5", "Bc4"]).children[0].children[0].children);
    frame.children.push(...openingLine(["e4", "e5", "d4"]).children[0].children[0].children);
    frame.children[2].nags = [6];
    const built = buildFromTree(root, "white", []).find(({ answer }) => answer === "Nf3")!;
    const card = { ...built, node: frame };
    const before = structuredClone(root);

    expect(classifyPracticeAnswer(card, "Nf3", root, [])).toBe("answer");
    expect(classifyPracticeAnswer(card, "Bc4", root, [])).toBe("own");
    expect(classifyPracticeAnswer(card, "d4", root, [])).toBe("mistake");
    expect(classifyPracticeAnswer(card, "c3", root, [])).toBe("wrong");
    expect(root).toEqual(before);
});

test("a first reply marked as a mistake is never the card's answer; all mistakes ask nothing", () => {
    const root = openingLine(["e4", "e5", "Bc4"]);
    const frame = root.children[0].children[0];
    frame.children[0].nags = [2];
    frame.children.push(...openingLine(["e4", "e5", "Nf3"]).children[0].children[0].children);
    const answers = buildFromTree(root, "white", []).map(({ answer }) => answer);
    expect(answers).toContain("Nf3");
    expect(answers).not.toContain("Bc4");
    const card = resolvePracticeCard(root, getBoardState(frame.fen), "white", [])!;
    expect(card.answer).toBe("Nf3");
    expect(classifyPracticeAnswer({ ...card, node: card.frame.node }, "Bc4", root, [])).toBe(
        "mistake",
    );

    frame.children[1].nags = [4];
    expect(resolvePracticeCard(root, getBoardState(frame.fen), "white", [])).toBeUndefined();
    expect(buildFromTree(root, "white", [])).toEqual([]);
});

test("a move held elsewhere only as a mistake is a mistake, not the alternative hint", () => {
    const root = openingLine(["Nf3", "Nf6", "g3", "g6", "Bg2"]);
    root.children.push(...openingLine(["g3", "g6", "Nf3", "Nf6", "d4"]).children);
    const transposed = root.children[1].children[0].children[0].children[0];
    transposed.children[0].nags = [2];
    const built = buildFromTree(root, "white", []).find(({ answer }) => answer === "Bg2")!;
    const card = {
        ...built,
        node: resolvePracticeCard(root, getBoardState(built.fen), "white", [])!.frame.node,
    };
    expect(classifyPracticeAnswer(card, "d4", root, [])).toBe("mistake");
});

test("accepts alternative moves from in-scope transposed branches with different clocks", () => {
    const root = openingLine(["Nf3", "Nf6", "g3", "g6", "Bg2"]);
    root.children.push(...openingLine(["g3", "g6", "Nf3", "Nf6", "d4"]).children);
    const built = buildFromTree(root, "white", []).find(({ answer }) => answer === "Bg2")!;
    const card = {
        ...built,
        node: resolvePracticeCard(root, getBoardState(built.fen), "white", [])!.frame.node,
    };

    expect(classifyPracticeAnswer(card, "d4", root, [])).toBe("alternative");
    expect(classifyPracticeAnswer(card, "d4", root, [0])).toBe("wrong");
    expect(classifyPracticeAnswer(card, "d4", root, [1])).toBe("alternative");
    expect(classifyPracticeAnswer(card, "Nf3", root, [])).toBe("wrong");
    // An identical SAN at the root is outside the empty-Start practice scope.
    const rootPosition = defaultTree().root;
    expect(
        classifyPracticeAnswer(
            { fen: root.fen, answer: "e4", node: rootPosition },
            "Nf3",
            root,
            [],
        ),
    ).toBe("wrong");
});

test.each(identityRefreshes)(
    "classifies alternatives using the canonical $name board identity",
    ({ raw, canonical }) => {
        const root = defaultTree().root;
        root.children.push(practiceNode(raw, "e4"), practiceNode(canonical, "Kf2"));
        const card = { fen: raw, answer: "e4", node: root.children[0] };
        expect(classifyPracticeAnswer(card, "Kf2", root, [])).toBe("alternative");
    },
);

test("a Black-to-move root anchors card colour to its move number", () => {
    const root = openingLine(
        ["e5", "Nf3", "Nc6", "Bb5", "a6"],
        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 23",
    );
    expect(root.halfMoves).toBe(45);
    expect(buildFromTree(root, "black", []).map(({ answer }) => answer)).toEqual(["Nc6", "a6"]);
    expect(buildFromTree(root, "white", []).map(({ answer }) => answer)).toEqual(["Nf3", "Bb5"]);
});

test("a reply this tree does not hold is looked up in the file's other games, each under its colour and Start", () => {
    const root = openingLine(["e4", "e5", "Nf3"]);
    const frame = root.children[0].children[0];
    const card = { fen: frame.fen, answer: "Nf3", node: frame };
    const holding = (move: string, nags: number[] = []) => {
        const other = openingLine(["e4", "e5", move]);
        other.children[0].children[0].children[0].nags = nags;
        return { root: other, color: "white" as const, start: [] as number[] };
    };
    const classify = (san: string, others: Parameters<typeof classifyPracticeAnswer>[4]) =>
        classifyPracticeAnswer(card, san, root, [], others);

    expect(classify("Bc4", [holding("d4"), holding("Bc4")])).toBe("alternative");
    expect(classify("Bc4", [holding("Bc4", [2])])).toBe("mistake");
    expect(classify("Bc4", [holding("Bc4", [2]), holding("Bc4")])).toBe("alternative");
    expect(classify("Bc4", [holding("d4")])).toBe("wrong");
    expect(classify("Bc4", [{ ...holding("Bc4"), color: "black" }])).toBe("wrong");
    expect(classify("Bc4", [{ ...holding("Bc4"), start: [0, 0, 0] }])).toBe("wrong");
    // A mark at the card's own node decides; one in another branch of this tree does not outweigh a
    // plain reply in another game.
    frame.children.push(...holding("d4", [2]).root.children[0].children[0].children);
    expect(classify("d4", [holding("d4")])).toBe("mistake");
    const branch = openingLine(["e4", "e5", "Bc4"]).children[0];
    branch.children[0].children[0].nags = [2];
    root.children.push(branch);
    expect(classify("Bc4", [])).toBe("mistake");
    expect(classify("Bc4", [holding("Bc4")])).toBe("alternative");
});

/**
 * 1. e4 e5 2. Nf3 Nc6 3. Bc4 and 1. Nf3 Nc6 2. e4 e5 3. Bb5: the position after four half-moves
 * occurs twice, first under 1. e4 (the card's own node, answer Bc4).
 */
function transposed() {
    const root = openingLine(["e4", "e5", "Nf3", "Nc6", "Bc4"]);
    root.children.push(...openingLine(["Nf3", "Nc6", "e4", "e5", "Bb5"]).children);
    const first = root.children[0].children[0].children[0].children[0];
    const second = root.children[1].children[0].children[0].children[0];
    const built = buildFromTree(root, "white", []).find(({ answer }) => answer === "Bc4")!;
    return { root, first, second, card: { ...built, node: first } };
}

test("another reply at the card's own node counts as the player's own, with no mark", () => {
    const { root, first, card } = transposed();
    first.children.push(
        ...openingLine(["e4", "e5", "Nf3", "Nc6", "d4"]).children[0].children[0].children[0]
            .children[0].children,
    );
    expect(classifyPracticeAnswer(card, "d4", root, [])).toBe("own");
    expect(classifyPracticeAnswer(card, "Bc4", root, [])).toBe("answer");
    expect(classifyPracticeAnswer(card, "h4", root, [])).toBe("wrong");
});

test("a reply the card's own node does not hold stays an alternative (d-20261201-16)", () => {
    const { root, card } = transposed();
    expect(classifyPracticeAnswer(card, "Bb5", root, [])).toBe("alternative");
});

test("a move held as a mistake in one branch and plainly in a later one is the alternative", () => {
    const { root, second, card } = transposed();
    second.children[0].nags = [2];
    // 1. Nf3 e5 2. e4 Nc6 reaches the same position after 1. Nf3 Nc6 2. e4 e5, later in tree order.
    root.children[1].children.push(
        ...openingLine(["Nf3", "e5", "e4", "Nc6", "Bb5"]).children[0].children,
    );
    expect(classifyPracticeAnswer(card, "Bb5", root, [])).toBe("alternative");
});

test.each([
    {
        color: "white" as const,
        line: ["e4", "e5", "Nf3", "Nc6", "Bb5"],
        // 1. Nf3 Nc6 2. e4 e5 reaches the card's position, too.
        other: ["Nf3", "Nc6", "e4", "e5", "Bc4"],
        reply: "Bc4",
    },
    {
        color: "black" as const,
        line: ["e4", "e6", "d4", "d5", "Nc3", "Nf6"],
        other: ["e4", "d5", "d4", "e6", "Nc3", "Bb4"],
        reply: "Bb4",
    },
])(
    "a reply held only below an own marked mistake is no alternative ($color)",
    ({ color, line, other, reply }) => {
        const root = openingLine(line);
        const branch = openingLine(other);
        const shared = root.children[0].san === branch.children[0].san;
        if (shared) root.children[0].children.push(...branch.children[0].children);
        else root.children.push(...branch.children);
        const marked = shared ? root.children[0].children[1] : root.children[1];
        const position = getBoardState(openingLineEnd(root, line.length - 1).fen);
        const card = resolvePracticeCard(root, position, color, [])!;
        const played = { ...card, node: card.frame.node };
        expect(classifyPracticeAnswer(played, reply, root, [])).toBe("alternative");
        marked.nags = [2];
        expect(classifyPracticeAnswer(played, reply, root, [])).toBe("wrong");
    },
);

test("a preparation's reply is the answer at the first place that holds it, any other reply there an alternative", () => {
    const root = openingLine(["e4", "c5", "Nf3"]);
    const afterE4 = root.children[0];
    afterE4.children.push(
        ...openingLine(["e4", "e5"]).children[0].children,
        ...openingLine(["e4", "e6"]).children[0].children,
        ...openingLine(["e4", "d5"]).children[0].children,
    );
    afterE4.children[3].nags = [2];
    const key = getBoardState(afterE4.fen);
    const resolve = (answers?: string[]) => resolvePracticeCard(root, key, "black", [], answers)!;
    expect(resolve().answer).toBe("c5");
    const card = resolve(["e6", "e5"]);
    expect(card.answer).toBe("e5");
    const judge = (san: string) =>
        classifyPracticeAnswer({ ...card, node: card.frame.node }, san, root, []);
    expect(["e5", "e6", "c5", "d5", "a6"].map(judge)).toEqual([
        "answer",
        "own",
        "alternative",
        "mistake",
        "wrong",
    ]);
    // A reply the tree does not hold, or only as a mistake, leaves the usual card.
    for (const answers of [["Nf6"], ["d5"]]) {
        expect(resolve(answers)).toMatchObject({ answer: "c5" });
        expect(resolve(answers).answers).toBeUndefined();
    }
    // Under the other colour the position asks nothing.
    expect(resolvePracticeCard(root, key, "white", [], ["e5"])).toBeUndefined();
});

test("a preparation's reply is looked for in every branch that reaches the position", () => {
    const root = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    root.children.push(...openingLine(["Nf3", "Nc6", "e4", "e5", "Bc4"]).children);
    const key = getBoardState(openingLineEnd(root, 4).fen);
    expect(resolvePracticeCard(root, key, "white", [])?.frame.position).toEqual([0, 0, 0, 0]);
    const card = resolvePracticeCard(root, key, "white", [], ["Bc4"])!;
    expect(card).toMatchObject({ answer: "Bc4", frame: { position: [1, 0, 0, 0] } });
    // A place outside the chapter's Start asks nothing.
    expect(resolvePracticeCard(root, key, "white", [0], ["Bc4"])?.answer).toBe("Bb5");
});

/** The node `plies` moves down the main line. */
function openingLineEnd(root: TreeNode, plies: number): TreeNode {
    let node = root;
    for (let ply = 0; ply < plies; ply++) node = node.children[0];
    return node;
}

/** 1. e4 c6 2. d4 d5 3. exd5 cxd5 4. c4 Nf6 5. Nc3, with the older 5... Nc6 paused before 5... e6. */
function pausedNc6() {
    const line = ["e4", "c6", "d4", "d5", "exd5", "cxd5", "c4", "Nf6", "Nc3"];
    const root = openingLine([...line, "Nc6", "Nf3", "Bg4", "cxd5", "Nxd5"]);
    let nc3 = root;
    for (const _ of line) nc3 = nc3.children[0];
    let other = openingLine([...line, "e6", "Nf3", "Bb4"]);
    for (const _ of line) other = other.children[0];
    nc3.children.push(...other.children);
    nc3.children[0].trainingPaused = true;
    return { root, nc3 };
}

test("a paused move and everything after it is not asked, and playing it is not wrong", () => {
    const { root, nc3 } = pausedNc6();
    const cards = buildFromTree(root, "black", []);
    expect(cards.map(({ answer }) => answer)).toEqual(["c6", "d5", "cxd5", "Nf6", "e6", "Bb4"]);

    const card = resolvePracticeCard(root, getBoardState(nc3.fen), "black", [])!;
    expect(card.answer).toBe("e6");
    const classify = (san: string) =>
        classifyPracticeAnswer({ ...card, node: card.frame.node }, san, root, []);
    expect(classify("Nc6")).toBe("paused");
    expect(classify("a6")).toBe("wrong");
    // A preparation that names the paused reply does not ask it either.
    expect(
        resolvePracticeCard(root, getBoardState(nc3.fen), "black", [], ["Nc6", "e6"])!.answer,
    ).toBe("e6");
    // Marked as a mistake too, it is one.
    nc3.children[0].nags = [6];
    expect(classify("Nc6")).toBe("mistake");
});

test("a paused move of the opponent takes the replies below it out", () => {
    const { root, nc3 } = pausedNc6();
    nc3.children[1].children[0].trainingPaused = true;
    expect(buildFromTree(root, "black", []).map(({ answer }) => answer)).not.toContain("Bb4");
});

test("cards of a paused line wait with their schedule, and a line that shares one still asks it", () => {
    const { root, nc3 } = pausedNc6();
    delete nc3.children[0].trainingPaused;
    const reviewed = buildFromTree(root, "black", []).map((position) => ({
        ...position,
        card: { ...position.card, reps: 3 },
    }));
    nc3.children[0].trainingPaused = true;
    const source = { root, color: "black" as const, start: [] };
    const paused = syncDeck(reviewed, [source]);
    expect(paused).toMatchObject({ removed: 0 });
    expect(paused.positions.filter((position) => position.outOfScope)).toHaveLength(2);
    delete nc3.children[0].trainingPaused;
    const resumed = syncDeck(paused.positions, [source]).positions;
    expect(inScopeCards(resumed).filter(({ card }) => card.reps === 3)).toHaveLength(
        reviewed.length,
    );

    // 5. Nf3 Nc6 6. Nc3 reaches the position after 5. Nc3 Nc6 6. Nf3, whose reply stays asked.
    nc3.children[0].trainingPaused = true;
    const shared = openingLine([
        "e4",
        "c6",
        "d4",
        "d5",
        "exd5",
        "cxd5",
        "c4",
        "Nf6",
        "Nf3",
        "Nc6",
        "Nc3",
        "Bg4",
    ]);
    const other = { root: shared, color: "black" as const, start: [] };
    const both = syncDeck(paused.positions, [source, other]);
    expect(inScopeCards(both.positions).map(({ answer }) => answer)).toContain("Bg4");
});

test("a reply held elsewhere is the alternative on a trained line, paused on a paused one", () => {
    // The card stands after 1. e4 e5 2. Nf3 Nc6; 1. Nf3 Nc6 2. e4 e5 reaches it with 3. d4.
    const root = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
    const branch = openingLine(["Nf3", "Nc6", "e4", "e5", "d4"]);
    root.children.push(...branch.children);
    let node = root;
    for (let depth = 0; depth < 4; depth++) node = node.children[0];
    const card = resolvePracticeCard(root, getBoardState(node.fen), "white", [])!;
    const classify = (others: Parameters<typeof classifyPracticeAnswer>[4] = []) =>
        classifyPracticeAnswer({ ...card, node: card.frame.node }, "d4", root, [], others);
    expect(classify()).toBe("alternative");
    root.children[1].trainingPaused = true;
    expect(classify()).toBe("paused");
    // Paused at the reply itself, and paused before a mistake elsewhere.
    delete root.children[1].trainingPaused;
    let reply = root.children[1];
    while (reply.children.length > 0) reply = reply.children[0];
    reply.trainingPaused = true;
    expect(classify()).toBe("paused");
    const marked = openingLine(["Nf3", "Nc6", "e4", "e5", "d4"]);
    let mistake = marked;
    while (mistake.children.length > 0) mistake = mistake.children[0];
    mistake.nags = [2];
    expect(classify([{ root: marked, color: "white", start: [] }])).toBe("paused");
    const chapter = openingLine(["Nf3", "Nc6", "e4", "e5", "d4"]);
    expect(classify([{ root: chapter, color: "white", start: [] }])).toBe("alternative");
});

/** A learned card with an interval of `days`, last answered at 18:20 on 20 December 2026. */
function learnedCard(days: number): Card {
    const lastReview = new Date(2026, 11, 20, 18, 20);
    return {
        ...createEmptyCard(lastReview),
        due: new Date(lastReview.getTime() + days * 86_400_000),
        stability: 1.2,
        difficulty: 5,
        scheduled_days: days,
        reps: 3,
        state: 2,
        last_review: lastReview,
    };
}

test("a card of today is due from the morning, one of tomorrow or in ten minutes is not", () => {
    const morning = new Date(2026, 11, 21, 9);
    const inTenMinutes = {
        ...learnedCard(0),
        due: new Date(2026, 11, 21, 9, 10),
        last_review: morning,
    };
    expect(getCardStatus(learnedCard(1), morning)).toBe("due");
    expect(getCardStatus(learnedCard(1), new Date(2026, 11, 21, 3, 59))).toBe("practiced");
    expect(getCardStatus(learnedCard(2), morning)).toBe("practiced");
    expect(getCardStatus(inTenMinutes, morning)).toBe("practiced");

    const [first, second] = buildFromTree(
        openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]),
        "white",
        [],
    );
    const positions = [
        { ...first, card: learnedCard(1) },
        { ...second, card: learnedCard(2) },
    ];
    expect(getStats(positions, morning)).toMatchObject({
        due: 1,
        nextDue: new Date(2026, 11, 22, 4),
    });
});

test("a card answered earlier in its day grows as strong as at its exact time", () => {
    const card = learnedCard(1);
    const good = (now: Date) => repeatCard(card, undefined, { now, enableFuzz: false })[3];
    const early = new Date(2026, 11, 21, 9);
    const onTime = good(card.due);
    expect(onTime.card.stability).toBeGreaterThan(card.stability * 2);
    expect(good(early).card.stability).toBe(onTime.card.stability);
    expect(good(early).card.scheduled_days).toBe(onTime.card.scheduled_days);
    // Within the training day of the last answer nothing has elapsed.
    expect(good(new Date(2026, 11, 21, 3, 59)).card.stability).toBe(card.stability);
    // The card and the log keep the real times.
    expect(good(early).card.last_review).toEqual(early);
    expect(good(early).log).toMatchObject({ review: early, due: card.last_review });
    expect(card).toEqual(learnedCard(1));
});
