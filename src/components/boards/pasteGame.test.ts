import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { Token } from "@/bindings";
import { gameStateFamily, pendingGameStartFamily } from "@/state/atoms";
import { isGameInProgress, readPastedGame } from "./pasteGame";

const readClipboardGame = vi.hoisted(() => vi.fn());
vi.mock("@/platform/tauri", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/platform/tauri")>();
    return { ...actual, tauri: { ...actual.tauri, readClipboardGame } };
});

const t = ((key: string, options?: { count?: number }) =>
    options?.count === undefined ? key : `${key}:${options.count}`) as never;

const KINGS_ONLY = "4k3/8/8/8/8/8/8/4K3 w - - 0 1";

function san(value: string): Token {
    return { type: "San", value };
}

beforeEach(() => {
    readClipboardGame.mockReset();
});

describe("readPastedGame", () => {
    test.each([
        ["empty", "Board.Paste.Empty"],
        ["tooLarge", "Board.Paste.TooLarge"],
        ["unavailable", "Board.Paste.Unavailable"],
        ["notChess", "Board.Paste.NotChess"],
    ] as const)("a %s clipboard is refused with its own message", async (kind, message) => {
        readClipboardGame.mockResolvedValue({ kind });
        await expect(readPastedGame(t)).resolves.toEqual({ kind: "refused", message });
    });

    test("a legal FEN becomes a game at that position", async () => {
        readClipboardGame.mockResolvedValue({ kind: "fen", fen: KINGS_ONLY });
        const read = await readPastedGame(t);
        expect(read.kind).toBe("game");
        if (read.kind !== "game") return;
        expect(read.game.tree.root.fen).toBe(KINGS_ONLY);
        expect(read.game.tree.root.children).toHaveLength(0);
        expect(read.game.name).toBe("Home.Card.AnalysisBoard.Title");
        expect(read.game.gameCount).toBe(1);
    });

    test("an illegal FEN is refused even when the native side let it through", async () => {
        readClipboardGame.mockResolvedValue({ kind: "fen", fen: "8/8/8/8/8/8/8/8 w - - 0 1" });
        await expect(readPastedGame(t)).resolves.toEqual({
            kind: "refused",
            message: "Board.Paste.NotChess",
        });
    });

    test("a game keeps its moves, its players as the name and the clipboard's game count", async () => {
        readClipboardGame.mockResolvedValue({
            kind: "pgn",
            gameCount: 3,
            tokens: [
                { type: "Header", value: { tag: "White", value: "Carlsen" } },
                { type: "Header", value: { tag: "Black", value: "Nakamura" } },
                san("e4"),
                san("e5"),
                san("Nf3"),
                { type: "Outcome", value: "1-0" },
            ],
        });
        const read = await readPastedGame(t);
        expect(read.kind).toBe("game");
        if (read.kind !== "game") return;
        expect(read.game.name).toBe("Carlsen - Nakamura");
        expect(read.game.gameCount).toBe(3);
        expect(read.game.tree.root.children[0]?.san).toBe("e4");
        expect(read.game.tree.root.children[0]?.children[0]?.children[0]?.san).toBe("Nf3");
    });

    test("an illegal move in the main line is refused", async () => {
        readClipboardGame.mockResolvedValue({
            kind: "pgn",
            gameCount: 1,
            tokens: [san("e4"), san("e5"), san("Nf9")],
        });
        await expect(readPastedGame(t)).resolves.toEqual({
            kind: "refused",
            message: "Board.Paste.IllegalMove",
        });
    });

    test("a null move in the main line is refused", async () => {
        readClipboardGame.mockResolvedValue({
            kind: "pgn",
            gameCount: 1,
            tokens: [san("e4"), san("e5"), san("--"), san("Nc6")],
        });
        await expect(readPastedGame(t)).resolves.toEqual({
            kind: "refused",
            message: "Board.Paste.IllegalMove",
        });
    });

    test("a null move in a sideline ends only that sideline and is reported", async () => {
        const line = (...sideline: Token[]) => ({
            kind: "pgn",
            gameCount: 1,
            tokens: [
                san("e4"),
                san("e5"),
                san("Nf3"),
                san("Nc6"),
                { type: "ParenOpen" },
                san("Nf6"),
                ...sideline,
                { type: "ParenClose" },
                san("Bb5"),
            ],
        });
        readClipboardGame.mockResolvedValue(line(san("--"), san("Nxe4")));
        const read = await readPastedGame(t);
        if (read.kind !== "game") throw new Error(read.message);
        expect(read.game.shortened).toBe(true);
        const knight = read.game.tree.root.children[0]!.children[0]!.children[0]!;
        expect(knight.children.map((node) => node.san)).toEqual(["Nc6", "Nf6"]);
        expect(knight.children[0]!.children[0]?.san).toBe("Bb5");
        expect(knight.children[1]!.children).toEqual([]);

        readClipboardGame.mockResolvedValue(line(san("Nxe5")));
        const whole = await readPastedGame(t);
        if (whole.kind !== "game") throw new Error(whole.message);
        expect(whole.game.shortened).toBe(false);
    });

    test("an illegal start position is refused", async () => {
        readClipboardGame.mockResolvedValue({
            kind: "pgn",
            gameCount: 1,
            tokens: [{ type: "Header", value: { tag: "FEN", value: "8/8/8/8/8/8/8/8 w - - 0 1" } }],
        });
        await expect(readPastedGame(t)).resolves.toEqual({
            kind: "refused",
            message: "Board.Paste.IllegalMove",
        });
    });

    test("a game too long to store is refused before anything else happens", async () => {
        // Knights out and back: always legal, 2,400 half-moves deep (the limit is 2,048).
        const shuffle = ["Nf3", "Nf6", "Ng1", "Ng8"];
        const tokens = Array.from({ length: 2400 }, (_, index) => san(shuffle[index % 4]!));
        readClipboardGame.mockResolvedValue({ kind: "pgn", gameCount: 1, tokens });
        const read = await readPastedGame(t);
        expect(read.kind).toBe("refused");
    });

    test("a failed native call rejects", async () => {
        readClipboardGame.mockRejectedValue(new Error("boundary"));
        await expect(readPastedGame(t)).rejects.toThrow("boundary");
    });
});

describe("isGameInProgress", () => {
    test("only a play tab with a running or starting game counts", () => {
        const store = createStore();
        const play = { type: "play" as const, value: "play-tab" };
        expect(isGameInProgress(play, store)).toBe(false);

        store.set(gameStateFamily("play-tab"), "playing");
        expect(isGameInProgress(play, store)).toBe(true);

        store.set(gameStateFamily("play-tab"), "gameOver");
        expect(isGameInProgress(play, store)).toBe(false);

        store.set(pendingGameStartFamily("play-tab"), Promise.resolve());
        expect(isGameInProgress(play, store)).toBe(true);

        store.set(gameStateFamily("analysis-tab"), "playing");
        expect(isGameInProgress({ type: "analysis", value: "analysis-tab" }, store)).toBe(false);
    });
});
