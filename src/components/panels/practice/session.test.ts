import { parseUci } from "chessops";
import { createEmptyCard } from "ts-fsrs";
import { describe, expect, it } from "vitest";
import { buildFromTree } from "@/components/files/opening";
import type { Position } from "@/utils/practicePosition";
import { emptyPracticeStats } from "@/state/practiceSessionStats";
import { createNode, defaultTree, getBoardState, getNodeAtPath } from "@/utils/treeReducer";
import {
    advancePracticeQueue,
    buildPracticeQueue,
    buildPracticeReplay,
    canSubmitPracticeMove,
    compareUnseenByWeight,
    getAutomaticPracticeGrade,
    idlePracticeSession,
    practiceSessionReducer,
    PRACTICE_REPLAY_STEP_MS,
    PRACTICE_SLOW_ANSWER_MS,
    type PracticeEvent,
    type PracticeQueue,
    type PracticeSession,
} from "./session";

function waitingSession(token: number, fen: string, positionKey: string): PracticeSession {
    const replay = practiceSessionReducer(idlePracticeSession(), {
        type: "replay",
        token,
        fen,
        positionKey,
    });
    return practiceSessionReducer(replay, { type: "replayed", token, learning: false });
}

describe("practiceSessionReducer", () => {
    describe("current-token phase/event specification", () => {
        const token = 5;
        const events = {
            replaySame: { type: "replay", token, fen: "new-fen", positionKey: "card-key" },
            replayOther: { type: "replay", token, fen: "other-fen", positionKey: "other-key" },
            replayedQuiz: { type: "replayed", token, learning: false },
            replayedLearning: { type: "replayed", token, learning: true },
            rebind: { type: "rebind", token, fen: "new-fen", answer: "Nf3" },
            learned: { type: "learned", token },
            correct: { type: "correct", token, answer: "Nf3", timeTaken: 100 },
            wrong: { type: "wrong", token, answer: "Nf3", timeTaken: 100 },
            reveal: { type: "reveal", token, answer: "Nf3" },
            advance: { type: "advance", token },
            end: { type: "end", token },
        } satisfies Record<string, PracticeEvent>;

        type Expected = PracticeSession["phase"] | "unchanged";
        // Plan O2/O3/O4/O7: replay arrival, answer/retry/reveal, learning completion,
        // and correct completion. Rebind refreshes the current presentation without
        // advancing it, and end clears any phase. "unchanged" requires the same object.
        const transitions = {
            idle: {
                replaySame: "unchanged",
                replayOther: "unchanged",
                replayedQuiz: "unchanged",
                replayedLearning: "unchanged",
                rebind: "unchanged",
                learned: "unchanged",
                correct: "unchanged",
                wrong: "unchanged",
                reveal: "unchanged",
                advance: "unchanged",
                end: "idle",
            },
            replaying: {
                replaySame: "replaying",
                replayOther: "unchanged",
                replayedQuiz: "waiting",
                replayedLearning: "learning",
                rebind: "unchanged",
                learned: "unchanged",
                correct: "unchanged",
                wrong: "unchanged",
                reveal: "unchanged",
                advance: "unchanged",
                end: "idle",
            },
            learning: {
                replaySame: "unchanged",
                replayOther: "unchanged",
                replayedQuiz: "unchanged",
                replayedLearning: "unchanged",
                rebind: "learning",
                learned: "advancing",
                correct: "unchanged",
                wrong: "unchanged",
                reveal: "unchanged",
                advance: "unchanged",
                end: "idle",
            },
            waiting: {
                replaySame: "unchanged",
                replayOther: "unchanged",
                replayedQuiz: "unchanged",
                replayedLearning: "unchanged",
                rebind: "waiting",
                learned: "unchanged",
                correct: "correct",
                wrong: "retry",
                reveal: "revealed",
                advance: "unchanged",
                end: "idle",
            },
            retry: {
                replaySame: "unchanged",
                replayOther: "unchanged",
                replayedQuiz: "unchanged",
                replayedLearning: "unchanged",
                rebind: "retry",
                learned: "unchanged",
                correct: "correct",
                wrong: "revealed",
                reveal: "revealed",
                advance: "unchanged",
                end: "idle",
            },
            revealed: {
                replaySame: "unchanged",
                replayOther: "unchanged",
                replayedQuiz: "unchanged",
                replayedLearning: "unchanged",
                rebind: "revealed",
                learned: "unchanged",
                correct: "correct",
                wrong: "unchanged",
                reveal: "unchanged",
                advance: "unchanged",
                end: "idle",
            },
            correct: {
                replaySame: "unchanged",
                replayOther: "unchanged",
                replayedQuiz: "unchanged",
                replayedLearning: "unchanged",
                rebind: "correct",
                learned: "unchanged",
                correct: "unchanged",
                wrong: "unchanged",
                reveal: "unchanged",
                advance: "advancing",
                end: "idle",
            },
            advancing: {
                replaySame: "unchanged",
                replayOther: "unchanged",
                replayedQuiz: "unchanged",
                replayedLearning: "unchanged",
                rebind: "advancing",
                learned: "unchanged",
                correct: "unchanged",
                wrong: "unchanged",
                reveal: "unchanged",
                advance: "unchanged",
                end: "idle",
            },
        } satisfies Record<PracticeSession["phase"], Record<keyof typeof events, Expected>>;

        const cases = Object.entries(transitions).flatMap(([phase, outcomes]) =>
            Object.entries(events).map(([eventName, event]) => ({
                phase: phase as PracticeSession["phase"],
                eventName,
                event,
                expected: outcomes[eventName as keyof typeof events],
            })),
        );

        it.each(cases)("$phase + $eventName → $expected", ({ phase, event, expected }) => {
            const state: PracticeSession = {
                phase,
                token,
                currentFen: "card-fen",
                positionKey: "card-key",
                answer: "e4",
                timeTaken: 42,
            };
            const before = structuredClone(state);
            const result = practiceSessionReducer(state, event);
            expect(result.phase).toBe(expected === "unchanged" ? phase : expected);
            expect(Object.is(result, state)).toBe(expected === "unchanged");
            expect(state).toEqual(before);
        });
    });

    it("advances only a correctly answered card, and only to advancing", () => {
        const waiting = waitingSession(3, "fen-a", "board-a");
        const correct = practiceSessionReducer(waiting, {
            type: "correct",
            token: 3,
            answer: "e4",
            timeTaken: 7,
        });

        expect(practiceSessionReducer(correct, { type: "advance", token: 3 })).toEqual({
            ...correct,
            phase: "advancing",
        });
        // A rating arriving while waiting or after a miss must not skip the card.
        expect(practiceSessionReducer(waiting, { type: "advance", token: 3 })).toBe(waiting);
        const retry = practiceSessionReducer(waiting, {
            type: "wrong",
            token: 3,
            answer: "e4",
            timeTaken: 9,
        });
        expect(practiceSessionReducer(retry, { type: "advance", token: 3 })).toBe(retry);
        expect(practiceSessionReducer(correct, { type: "advance", token: 4 })).toBe(correct);
    });

    it("allows one retry before revealing and ignores further wrong answers", () => {
        const waiting = waitingSession(1, "fen-a", "board-a");
        const retry = practiceSessionReducer(waiting, {
            type: "wrong",
            token: 1,
            answer: "e4",
            timeTaken: 42,
        });
        expect(retry.phase).toBe("retry");
        const revealed = practiceSessionReducer(retry, {
            type: "wrong",
            token: 1,
            answer: "e4",
            timeTaken: 43,
        });
        expect(revealed.phase).toBe("revealed");
        expect(
            practiceSessionReducer(revealed, {
                type: "wrong",
                token: 1,
                answer: "e4",
                timeTaken: 44,
            }),
        ).toBe(revealed);
    });

    it("keeps correct and retry outcomes semantically distinct", () => {
        const waiting = waitingSession(5, "fen-a", "board-a");

        expect(
            practiceSessionReducer(waiting, {
                type: "correct",
                token: 5,
                answer: "Nf3",
                timeTaken: 12,
            }),
        ).toEqual({
            phase: "correct",
            token: 5,
            currentFen: "fen-a",
            positionKey: "board-a",
            answer: "Nf3",
            timeTaken: 12,
        });
        expect(
            practiceSessionReducer(waiting, {
                type: "wrong",
                token: 5,
                answer: "Nf3",
                timeTaken: 12,
            }),
        ).toEqual({
            phase: "retry",
            token: 5,
            currentFen: "fen-a",
            positionKey: "board-a",
            answer: "Nf3",
            timeTaken: 12,
        });
    });

    it("rejects delayed callbacks from stopped or switched sessions", () => {
        const waiting = waitingSession(3, "fen-a", "board-a");
        const stopped = practiceSessionReducer(waiting, { type: "end", token: 3 });
        expect(
            practiceSessionReducer(stopped, {
                type: "correct",
                token: 3,
                answer: "e4",
                timeTaken: 20,
            }),
        ).toEqual(stopped);
        expect(
            practiceSessionReducer(waiting, {
                type: "correct",
                token: 4,
                answer: "e4",
                timeTaken: 20,
            }),
        ).toBe(waiting);
    });

    it("completion clears every active-card field before a later run starts", () => {
        const waiting = waitingSession(7, "history-card", "board-a");
        const completed = practiceSessionReducer(
            practiceSessionReducer(waiting, {
                type: "correct",
                token: 7,
                answer: "Nf3",
                timeTaken: 100,
            }),
            { type: "end", token: 7 },
        );
        expect(completed).toEqual({ phase: "idle", token: 7 });
    });

    it("only unlocks the board for the current waiting card", () => {
        const waiting = waitingSession(1, "fen-a", "board-a");
        expect(canSubmitPracticeMove(waiting, "fen-a")).toBe(true);
        expect(canSubmitPracticeMove(waiting, "fen-b")).toBe(false);
        expect(canSubmitPracticeMove({ ...waiting, phase: "correct" }, "fen-a")).toBe(false);
    });

    it.each(["KQkq e3", "HAha -"])(
        "keeps exact currentFen authority when %s cards share a position key",
        (rightsAndEp) => {
            const board = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b";
            const fen = `${board} ${rightsAndEp} 0 1`;
            const canonical = `${board} KQkq - 0 1`;
            expect(getBoardState(fen)).toBe(getBoardState(canonical));
            const waiting = waitingSession(7, fen, getBoardState(fen));
            expect(canSubmitPracticeMove(waiting, fen)).toBe(true);
            expect(canSubmitPracticeMove(waiting, canonical)).toBe(false);
            expect(waiting.currentFen).toBe(fen);
        },
    );

    it("creates empty statistics and identifies every non-idle practice phase", () => {
        expect(idlePracticeSession()).toEqual({ phase: "idle", token: 0 });
        expect(idlePracticeSession(23)).toEqual({ phase: "idle", token: 23 });
        expect(emptyPracticeStats()).toEqual({
            mode: "anki",
            remainingPositionKeys: [],
            reappendedPositionKeys: [],
            introducedPositionKeys: [],
            correct: 0,
            incorrect: 0,
            streak: 0,
            bestStreak: 0,
        });
    });
});

describe("practice queue", () => {
    const now = new Date("2026-11-10T12:00:00Z");
    const positions: Position[] = [
        { fen: "8/8/8/8/8/8/P7/K6k w - - 0 1", reps: 0, due: now },
        { fen: "8/8/8/8/8/8/1P6/K6k w - - 0 1", reps: 2, due: now },
        { fen: "8/8/8/8/8/8/2P5/K6k w - - 0 1", reps: 3, due: new Date(now.getTime() + 1) },
        { fen: "8/8/8/8/8/8/3P4/K6k w - - 0 1", reps: 0, due: new Date(now.getTime() + 1) },
        { fen: "8/8/8/8/8/8/4P3/K6k w - - 0 1", reps: 0, due: now },
        { fen: "8/8/8/8/8/8/5P2/K6k w - - 0 1", reps: 1, due: new Date(now.getTime() - 1) },
    ].map(({ fen, reps, due }) => ({
        fen,
        answer: "e4",
        card: { ...createEmptyCard(now), reps, due },
    }));
    const keys = positions.map(({ fen }) => getBoardState(fen));

    it.each([
        { limit: 0, indices: [1, 5] },
        { limit: 1, indices: [0, 1, 5] },
        { limit: 2, indices: [0, 1, 3, 5] },
        { limit: 100, indices: [0, 1, 3, 4, 5] },
    ])("selects due reviews and at most $limit new cards in deck order", ({ limit, indices }) => {
        const before = structuredClone(positions);
        expect(buildPracticeQueue(positions, "anki", limit, now)).toEqual({
            remainingPositionKeys: indices.map((index) => keys[index]),
            reappendedPositionKeys: [],
        });
        expect(positions).toEqual(before);
    });

    it("asks a card of today in the morning, whatever time it was answered last", () => {
        const answered = new Date(2026, 10, 9, 18, 20);
        const interval = (days: number) => ({
            scheduled_days: days,
            last_review: answered,
            due: new Date(answered.getTime() + days * 86_400_000),
        });
        const deck = [1, 2].map((days, index) => ({
            ...positions[index],
            card: { ...positions[index].card, reps: 1, ...interval(days) },
        }));
        const morning = new Date(2026, 10, 10, 9);
        expect(buildPracticeQueue(deck, "anki", 0, morning).remainingPositionKeys).toEqual([
            keys[0],
        ]);
    });

    it("includes every card in full mode, including future reviews and unlimited new cards", () => {
        expect(buildPracticeQueue(positions, "full", 0, now).remainingPositionKeys).toEqual(keys);
        expect(buildPracticeQueue([], "anki", 10, now).remainingPositionKeys).toEqual([]);
    });

    it("consumes the head and re-appends failed or introduced cards only once per session", () => {
        const queue = buildPracticeQueue(positions, "anki", 1, now);
        const before = structuredClone(queue);
        let next = advancePracticeQueue(queue, "anki", true);
        expect(next).toEqual({
            remainingPositionKeys: [keys[1], keys[5], keys[0]],
            reappendedPositionKeys: [keys[0]],
        });
        expect(queue).toEqual(before);
        next = advancePracticeQueue(next, "anki");
        next = advancePracticeQueue(next, "anki", true);
        expect(next.remainingPositionKeys).toEqual([keys[0], keys[5]]);
        next = advancePracticeQueue(next, "anki", true);
        expect(next.remainingPositionKeys).toEqual([keys[5]]);
        next = advancePracticeQueue(next, "anki", true);
        expect(next.remainingPositionKeys).toEqual([]);
        expect(next.reappendedPositionKeys).toEqual([keys[0], keys[5]]);
        expect(advancePracticeQueue(next, "anki", true)).toBe(next);
    });

    it("asks new cards in waves, each soon after it was shown", () => {
        const cards = Array.from({ length: 9 }, (_, index) => `c${index}`);
        let queue: PracticeQueue = { remainingPositionKeys: cards, reappendedPositionKeys: [] };
        const presented: string[] = [];
        while (queue.remainingPositionKeys.length > 0) {
            const [key] = queue.remainingPositionKeys;
            // Only a card shown for the first time is asked again.
            const shown = presented.includes(key);
            presented.push(key);
            queue = advancePracticeQueue(queue, "anki", !shown);
        }
        const wave = [cards.slice(0, 4), cards.slice(4, 8), cards.slice(8)];
        expect(presented).toEqual(wave.flatMap((keys) => [...keys, ...keys]));
    });

    it("never re-appends in full mode and resets the re-append record for a new session", () => {
        const queue = buildPracticeQueue(positions, "full", 10, now);
        expect(advancePracticeQueue(queue, "full", true)).toEqual({
            remainingPositionKeys: keys.slice(1),
            reappendedPositionKeys: [],
        });
        expect(buildPracticeQueue(positions, "anki", 1, now).reappendedPositionKeys).toEqual([]);
    });

    it("ignores out-of-scope cards and does not let them consume the new-card limit", () => {
        const withFlag: Position[] = [
            { ...positions[0], outOfScope: true },
            positions[1],
            { ...positions[3], outOfScope: true },
            positions[4],
        ];
        expect(buildPracticeQueue(withFlag, "anki", 1, now)).toEqual({
            remainingPositionKeys: [keys[1], keys[4]],
            reappendedPositionKeys: [],
        });
        expect(buildPracticeQueue(withFlag, "full", 0, now).remainingPositionKeys).toEqual([
            keys[1],
            keys[4],
        ]);
    });

    it("selects unseen cards by highest weight, presents them in tree order, and keeps ties in tree order", () => {
        const weighted: Position[] = positions.map((position, index) => {
            if (index === 0) return { ...position, weight: 0.01 };
            if (index === 3) return { ...position, weight: 0.1 };
            if (index === 4) return { ...position, weight: 0.1 };
            return position;
        });
        expect(buildPracticeQueue(weighted, "anki", 1, now).remainingPositionKeys).toEqual([
            keys[1],
            keys[3],
            keys[5],
        ]);
        expect(buildPracticeQueue(weighted, "anki", 2, now).remainingPositionKeys).toEqual([
            keys[1],
            keys[3],
            keys[4],
            keys[5],
        ]);
        expect(buildPracticeQueue(weighted, "full", 0, now).remainingPositionKeys).toEqual(keys);
    });

    it("ranks unseen cards without a weight after weighted ones", () => {
        const weighted: Position[] = positions.map((position, index) =>
            index === 4 ? { ...position, weight: 0.001 } : position,
        );
        expect(buildPracticeQueue(weighted, "anki", 1, now).remainingPositionKeys).toEqual([
            keys[1],
            keys[4],
            keys[5],
        ]);
        expect(buildPracticeQueue(weighted, "anki", 2, now).remainingPositionKeys).toEqual([
            keys[0],
            keys[1],
            keys[4],
            keys[5],
        ]);
    });

    it("treats an invalid stored weight as missing when choosing unseen cards", () => {
        const withZero: Position[] = positions.map((position, index) =>
            index === 3 ? { ...position, weight: 0 } : position,
        );
        const withNaN: Position[] = positions.map((position, index) =>
            index === 3 ? { ...position, weight: Number.NaN } : position,
        );
        expect(buildPracticeQueue(withZero, "anki", 1, now).remainingPositionKeys).toEqual([
            keys[0],
            keys[1],
            keys[5],
        ]);
        expect(buildPracticeQueue(withNaN, "anki", 1, now).remainingPositionKeys).toEqual([
            keys[0],
            keys[1],
            keys[5],
        ]);
    });
});

describe("practice replay", () => {
    it("includes every ply from the root to a first card at ply 14", () => {
        const path = Array<number>(14).fill(0);
        const replay = buildPracticeReplay(null, path, []);
        expect(PRACTICE_REPLAY_STEP_MS).toBe(450);
        expect(replay.startPath).toEqual([]);
        expect(replay.steps).toEqual([
            [0],
            [0, 0],
            [0, 0, 0],
            [0, 0, 0, 0],
            [0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
            [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
        ]);
        expect(path).toEqual(Array<number>(14).fill(0));
    });

    it.each([
        {
            cursor: [0, 1, 0, 0],
            target: [0, 1, 2, 0],
            start: [0, 1],
            steps: [
                [0, 1, 2],
                [0, 1, 2, 0],
            ],
        },
        { cursor: [0], target: [1, 0], start: [], steps: [[1], [1, 0]] },
    ])(
        "starts a later card at the deepest common ancestor ($cursor → $target)",
        ({ cursor, target, start, steps }) => {
            const before = structuredClone({ cursor, target });
            expect(buildPracticeReplay(cursor, target, [])).toEqual({ startPath: start, steps });
            expect({ cursor, target }).toEqual(before);
        },
    );

    it("stays at the card with no replay steps when the current path equals the card path", () => {
        expect(buildPracticeReplay([0, 1], [0, 1], [])).toEqual({
            startPath: [0, 1],
            steps: [],
        });
    });

    it("returns to the card without replay steps when the cursor is deeper on the same line", () => {
        expect(buildPracticeReplay([0, 1, 0], [0, 1], [])).toEqual({
            startPath: [0, 1],
            steps: [],
        });
    });

    it("replays only the remaining plies when the current path is a strict prefix of the card", () => {
        expect(buildPracticeReplay([0], [0, 1, 2], [])).toEqual({
            startPath: [0],
            steps: [
                [0, 1],
                [0, 1, 2],
            ],
        });
    });

    it("starts the first card at headers.start, including when it is the card position", () => {
        expect(buildPracticeReplay(null, [1, 0, 2, 0], [1, 0])).toEqual({
            startPath: [1, 0],
            steps: [
                [1, 0, 2],
                [1, 0, 2, 0],
            ],
        });
        expect(buildPracticeReplay(null, [1, 0], [1, 0])).toEqual({ startPath: [1, 0], steps: [] });
        expect(buildPracticeReplay([1, 0, 2], [1, 0, 3], [1, 0])).toEqual({
            startPath: [1, 0],
            steps: [[1, 0, 3]],
        });
    });

    it("replays consecutive plies from a Black-to-move root at move 23", () => {
        const root = defaultTree(
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 23",
        ).root;
        const reply = createNode({
            fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 24",
            san: "e5",
            move: parseUci("e7e5")!,
            halfMoves: root.halfMoves + 1,
        });
        const answer = createNode({
            fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 24",
            san: "Nf3",
            move: parseUci("g1f3")!,
            halfMoves: reply.halfMoves + 1,
        });
        root.children.push(reply);
        reply.children.push(answer);
        const [card] = buildFromTree(root, "white", []);
        expect(card.answer).toBe("Nf3");
        const replay = buildPracticeReplay(null, [0], []);
        expect(replay).toEqual({ startPath: [], steps: [[0]] });
        expect(getNodeAtPath(root, replay.startPath).halfMoves).toBe(45);
        expect(replay.steps.map((path) => getNodeAtPath(root, path).halfMoves)).toEqual([46]);
    });
});

describe("automatic practice grading", () => {
    it.each([
        { time: 0, grade: 3 },
        { time: 9_999, grade: 3 },
        { time: 10_000, grade: 3 },
        { time: 10_001, grade: 2 },
        { time: 60_000, grade: 2 },
    ])("grades an answer in $time ms as $grade", ({ time, grade }) => {
        expect(PRACTICE_SLOW_ANSWER_MS).toBe(10_000);
        expect(getAutomaticPracticeGrade(time)).toBe(grade);
    });
});

describe("line-training reducer phases", () => {
    const replaying = (): PracticeSession =>
        practiceSessionReducer(idlePracticeSession(), {
            type: "replay",
            token: 5,
            fen: "card-fen",
            positionKey: "card-key",
        });
    const waiting = (): PracticeSession =>
        practiceSessionReducer(replaying(), {
            type: "replayed",
            token: 5,
            learning: false,
        });
    const wrong: PracticeEvent = {
        type: "wrong",
        token: 5,
        answer: "Nf3",
        timeTaken: 100,
    };

    it("locks replay, then unlocks an ordinary quiz without accepting early answers", () => {
        const replay = replaying();
        expect(replay).toEqual({
            phase: "replaying",
            token: 5,
            currentFen: "card-fen",
            positionKey: "card-key",
        });
        expect(canSubmitPracticeMove(replay, "card-fen")).toBe(false);
        expect(practiceSessionReducer(replay, wrong)).toBe(replay);
        expect(
            practiceSessionReducer(replay, {
                type: "correct",
                token: 5,
                answer: "Nf3",
                timeTaken: 10,
            }),
        ).toBe(replay);
        expect(waiting().phase).toBe("waiting");
        expect(canSubmitPracticeMove(waiting(), "card-fen")).toBe(true);
    });

    it.each(["learning", "waiting", "retry", "revealed", "correct", "advancing"] as const)(
        "rebinds the FEN and stored answer in %s and rejects stale tokens",
        (phase) => {
            const state: PracticeSession = {
                ...replaying(),
                phase,
                answer: "Nf3",
                timeTaken: 42,
            };
            expect(
                practiceSessionReducer(state, {
                    type: "rebind",
                    token: 5,
                    fen: "new-fen",
                    answer: "d5",
                }),
            ).toEqual({ ...state, currentFen: "new-fen", answer: "d5" });
            for (const token of [4, 6])
                expect(
                    practiceSessionReducer(state, {
                        type: "rebind",
                        token,
                        fen: "new-fen",
                        answer: "d5",
                    }),
                ).toBe(state);
        },
    );

    it("ignores rebind during idle and replaying", () => {
        for (const state of [idlePracticeSession(5), replaying()]) {
            expect(
                practiceSessionReducer(state, {
                    type: "rebind",
                    token: 5,
                    fen: "new-fen",
                    answer: "d5",
                }),
            ).toBe(state);
        }
    });

    it("does not add an answer to a presentation that has not stored one", () => {
        const state = waiting();
        expect(
            practiceSessionReducer(state, {
                type: "rebind",
                token: 5,
                fen: "new-fen",
                answer: "d5",
            }),
        ).toEqual({ ...state, currentFen: "new-fen" });
    });

    it("introduces unseen cards without a quiz result and finishes through learned", () => {
        const learning = practiceSessionReducer(replaying(), {
            type: "replayed",
            token: 5,
            learning: true,
        });
        expect(learning.phase).toBe("learning");
        expect(canSubmitPracticeMove(learning, "card-fen")).toBe(true);
        expect(practiceSessionReducer(learning, wrong)).toBe(learning);
        expect(
            practiceSessionReducer(learning, {
                type: "correct",
                token: 5,
                answer: "Nf3",
                timeTaken: 100,
            }),
        ).toBe(learning);
        expect(practiceSessionReducer(learning, { type: "learned", token: 5 })).toEqual({
            ...learning,
            phase: "advancing",
        });
        expect(practiceSessionReducer(waiting(), { type: "learned", token: 5 }).phase).toBe(
            "waiting",
        );
    });

    it("allows one retry, reveals on a second wrong answer and ignores further wrong answers", () => {
        const retry = practiceSessionReducer(waiting(), wrong);
        expect(retry).toMatchObject({ phase: "retry", timeTaken: 100 });
        expect(canSubmitPracticeMove(retry, "card-fen")).toBe(true);
        const revealed = practiceSessionReducer(retry, wrong);
        expect(revealed).toMatchObject({ phase: "revealed", answer: "Nf3" });
        expect(canSubmitPracticeMove(revealed, "card-fen")).toBe(true);
        expect(practiceSessionReducer(revealed, wrong)).toBe(revealed);
        const correct = practiceSessionReducer(revealed, {
            type: "correct",
            token: 5,
            answer: "Nf3",
            timeTaken: 200,
        });
        expect(correct.phase).toBe("correct");
        expect(practiceSessionReducer(correct, { type: "advance", token: 5 }).phase).toBe(
            "advancing",
        );
    });

    it("accepts the answer during retry and allows an immediate reveal from waiting or retry", () => {
        const retry = practiceSessionReducer(waiting(), wrong);
        expect(
            practiceSessionReducer(retry, {
                type: "correct",
                token: 5,
                answer: "Nf3",
                timeTaken: 200,
            }).phase,
        ).toBe("correct");
        for (const state of [waiting(), retry]) {
            expect(
                practiceSessionReducer(state, { type: "reveal", token: 5, answer: "Nf3" }),
            ).toEqual({ ...state, phase: "revealed", answer: "Nf3" });
            expect(practiceSessionReducer(state, { type: "advance", token: 5 })).toBe(state);
        }
    });

    it.each(["idle", "replaying", "learning", "revealed", "correct", "advancing"] as const)(
        "ignores reveal events during %s",
        (phase) => {
            const state: PracticeSession = { ...replaying(), phase };
            expect(practiceSessionReducer(state, { type: "reveal", token: 5, answer: "Nf3" })).toBe(
                state,
            );
        },
    );

    it.each(["idle", "learning", "waiting", "retry", "revealed", "correct", "advancing"] as const)(
        "ignores replay events with the current token during %s",
        (phase) => {
            const state: PracticeSession = { ...replaying(), phase };
            expect(
                practiceSessionReducer(state, {
                    type: "replay",
                    token: 5,
                    fen: "updated-fen",
                    positionKey: "card-key",
                }),
            ).toBe(state);
        },
    );

    it("restarts replay with the current token and the same position key", () => {
        const state = replaying();
        expect(
            practiceSessionReducer(state, {
                type: "replay",
                token: 5,
                fen: "updated-fen",
                positionKey: "card-key",
            }),
        ).toEqual({ ...state, currentFen: "updated-fen" });
    });

    it("ignores replay with the current token and a different position key", () => {
        const state = replaying();
        expect(
            practiceSessionReducer(state, {
                type: "replay",
                token: 5,
                fen: "other-fen",
                positionKey: "other-key",
            }),
        ).toBe(state);
    });

    it.each(["replaying", "learning", "retry", "revealed"] as const)(
        "guards every event by token in %s and clears it on end",
        (phase) => {
            const state: PracticeSession = { ...replaying(), phase };
            const events: PracticeEvent[] = [
                { type: "replay", token: 4, fen: "old", positionKey: "old" },
                { type: "replayed", token: 4, learning: false },
                { type: "learned", token: 4 },
                { type: "wrong", token: 4, answer: "old", timeTaken: 0 },
                { type: "correct", token: 4, answer: "old", timeTaken: 0 },
                { type: "reveal", token: 4, answer: "old" },
                { type: "advance", token: 4 },
                { type: "end", token: 4 },
            ];
            for (const event of events) expect(practiceSessionReducer(state, event)).toBe(state);
            expect(canSubmitPracticeMove(state, "other-fen")).toBe(false);
            const ended = practiceSessionReducer(state, { type: "end", token: 5 });
            expect(ended).toEqual(idlePracticeSession(5));
            expect(
                practiceSessionReducer(ended, { type: "replayed", token: 5, learning: false }),
            ).toBe(ended);
            expect(
                practiceSessionReducer(ended, {
                    type: "replay",
                    token: 5,
                    fen: "old",
                    positionKey: "old",
                }),
            ).toBe(ended);
        },
    );
});

describe("unseen-line ordering", () => {
    it("orders weighted lines by descending weight and unweighted lines last", () => {
        expect(compareUnseenByWeight({}, {})).toBe(0);
        expect(compareUnseenByWeight({}, { weight: 0.5 })).toBe(1);
        expect(compareUnseenByWeight({ weight: 0.5 }, {})).toBe(-1);
        expect(compareUnseenByWeight({ weight: 0.25 }, { weight: 0.75 })).toBe(0.5);
        expect(compareUnseenByWeight({ weight: 0.5 }, { weight: 0.5 })).toBe(0);
    });
});
