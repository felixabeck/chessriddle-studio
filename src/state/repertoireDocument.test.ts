import { beforeEach, describe, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle, StampedGame } from "@/bindings";
import { buildFromTree } from "@/components/files/opening";
import { parsePGNWithLossReport } from "@/utils/chess";
import { getBoardState, type TreeNode } from "@/utils/treeReducer";
import { lex } from "./tests/lexPgn";

const file = vi.hoisted(() => ({
    revision: "r1",
    games: [] as string[],
    /** Revisions the next `fileRevision` calls return, before falling back to `revision`. */
    revisions: [] as string[],
    countOverride: null as number | null,
    /** The repertoire byte bound a test runs against; null keeps the real one (f-20261214-04). */
    bytesBound: null as number | null,
}));
const native = vi.hoisted(() => ({
    lexPgn: vi.fn(),
    fileRevision: vi.fn(),
    countPgnGames: vi.fn(),
    readGames: vi.fn(),
}));

vi.mock("@/platform/tauri", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/platform/tauri")>();
    return {
        ...actual,
        tauri: {
            ...actual.tauri,
            lexPgn: native.lexPgn,
            fileRevision: native.fileRevision,
            countPgnGames: native.countPgnGames,
            readGames: native.readGames,
        },
    };
});

vi.mock("@/state/repertoireIndex", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/state/repertoireIndex")>();
    return {
        ...actual,
        REPERTOIRE_BOUNDS: {
            ...actual.REPERTOIRE_BOUNDS,
            get bytes() {
                return file.bytesBound ?? actual.REPERTOIRE_BOUNDS.bytes;
            },
        },
    };
});

import {
    acquireRepertoireDocument,
    buildDocument,
    DOCUMENT_READ_ATTEMPTS,
    documentStamp,
    gamesWithPosition,
    lineGameComments,
    practiceColorOf,
    prospectiveDocument,
    writtenGamesFacts,
    readRepertoireDocument,
    repertoireDocumentEntriesForTests,
    type RepertoireDocument,
} from "./repertoireDocument";

const HANDLE = { id: { id: "repertoire" }, kind: "file" } as unknown as FileWorkspaceHandle;
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const SICILIAN = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
const SICILIAN_LATER = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 6 30";
const FRENCH = "rnbqkbnr/pppp1ppp/4p3/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";

function game(movetext: string, headers: Record<string, string> = {}): string {
    const tags = Object.entries(headers)
        .map(([tag, value]) => `[${tag} "${value}"]`)
        .join("\n");
    return `${tags}\n\n${movetext} *`;
}

const white = (movetext: string, extra: Record<string, string> = {}) =>
    game(movetext, { Orientation: "white", ...extra });
const black = (movetext: string, extra: Record<string, string> = {}) =>
    game(movetext, { Orientation: "black", ...extra });
const from = (fen: string) => ({ SetUp: "1", FEN: fen });

function stamped(pgn: string): StampedGame {
    return { pgn, stamp: `stamp:${pgn}`, revision: file.revision, present: true, omission: null };
}

function sans(node: TreeNode | undefined): string[] {
    if (!node) return [];
    const out: string[] = [];
    const walk = (current: TreeNode) => {
        for (const child of current.children) {
            out.push(child.san ?? "");
            walk(child);
        }
    };
    walk(node);
    return out;
}

async function read(): Promise<Extract<RepertoireDocument, { status: "ready" }>> {
    const document = await readRepertoireDocument(HANDLE);
    if (document.status !== "ready") throw new Error(`unavailable: ${document.error.message}`);
    return document;
}

beforeEach(() => {
    file.bytesBound = null;
    file.revision = "r1";
    file.games = [];
    file.revisions = [];
    file.countOverride = null;
    native.lexPgn.mockReset().mockImplementation(async (pgn: string) => lex(pgn));
    native.fileRevision
        .mockReset()
        .mockImplementation(async () => file.revisions.shift() ?? file.revision);
    native.countPgnGames
        .mockReset()
        .mockImplementation(async () => file.countOverride ?? file.games.length);
    native.readGames
        .mockReset()
        .mockImplementation(async (_handle: unknown, start: number, end: number) =>
            file.games.slice(start, end + 1).map((pgn) => stamped(pgn)),
        );
});

describe("the tree of a repertoire file", () => {
    test("games of the other colour, from another start or unreadable add no move, each with its reason", async () => {
        file.games = [
            white("1. e4 e5 2. Nf3"),
            black("1. d4 d5"),
            white("2. Nf3 d6", from(SICILIAN)),
            white("1. e4 e4"),
        ];
        const document = await read();
        expect(document.color).toBe("white");
        expect(sans(document.tree?.root)).toEqual(["e4", "e5", "Nf3"]);
        expect(document.games.map((entry) => [entry.inTree, entry.outside, entry.reason])).toEqual([
            [true, undefined, undefined],
            [false, "color", undefined],
            [false, "start", undefined],
            [false, undefined, "lossy"],
        ]);
    });

    test("a start position differing only in its move counters is the same start", async () => {
        file.games = [white("2. Nf3", from(SICILIAN)), white("2. Nc3", from(SICILIAN_LATER))];
        const document = await read();
        expect(getBoardState(document.tree!.root.fen)).toBe(getBoardState(SICILIAN));
        expect(sans(document.tree?.root).sort()).toEqual(["Nc3", "Nf3"]);
    });

    test("a game's Training tag reading paused marks it paused; it stays in the tree", async () => {
        file.games = [
            '[Training "paused"]\n\n1. e4 c5 *',
            '[Training " Paused "]\n\n1. d4 Nf6 *',
            '[Training "later"]\n\n1. c4 e5 *',
            "1. Nf3 d5 *",
        ];
        const document = await read();
        expect(document.games.map((game) => game.trainingPaused)).toEqual([
            true,
            true,
            false,
            false,
        ]);
        expect(document.games.every((game) => game.inTree)).toBe(true);
    });

    test("a game without a colour joins a black file's tree as black", async () => {
        file.games = [black("1. e4 c5"), game("1. e4 e6")];
        const document = await read();
        expect(document.color).toBe("black");
        expect(document.games[1]).toMatchObject({
            ownColor: undefined,
            color: "black",
            inTree: true,
        });
        expect(sans(document.tree?.root)).toEqual(["e4", "c5", "e6"]);
    });

    test("three black games and one white game give a black tree whose cards are black's moves", async () => {
        file.games = [
            black("1. e4 c5"),
            black("1. d4 Nf6"),
            white("1. e4 e5 2. Nf3"),
            black("1. c4 e5"),
        ];
        const document = await read();
        expect(document.color).toBe("black");
        expect(document.games[2]).toMatchObject({ inTree: false, outside: "color" });
        const cards = buildFromTree(document.tree!.root, "black", []);
        expect(cards.map((card) => card.answer).sort()).toEqual(["Nf6", "c5", "e5"]);
        expect(cards.every((card) => card.fen.split(" ")[1] === "b")).toBe(true);
    });

    test("one white and one black game give a white tree", async () => {
        file.games = [black("1. e4 c5"), white("1. d4 d5 2. c4")];
        expect((await read()).color).toBe("white");
    });

    test("games without a colour give a white tree", async () => {
        file.games = [game("1. e4 e5"), game("1. d4 d5")];
        const document = await read();
        expect(document.color).toBe("white");
        expect(document.games.every((entry) => entry.inTree)).toBe(true);
    });

    test("a file without games gives an empty tree at the standard position", async () => {
        const document = await read();
        expect(document.games).toEqual([]);
        expect(document.tree?.root.fen).toBe(START);
        expect(document.tree?.root.children).toEqual([]);
        expect(document.noTree).toBeUndefined();
    });

    test("two white games from the same non-standard position give a tree there", async () => {
        file.games = [white("2. Nf3", from(SICILIAN)), white("2. c3", from(SICILIAN))];
        const document = await read();
        expect(getBoardState(document.tree!.root.fen)).toBe(getBoardState(SICILIAN));
        expect(sans(document.tree?.root).sort()).toEqual(["Nf3", "c3"]);
    });

    test("two from different non-standard positions give no tree", async () => {
        file.games = [white("2. Nf3", from(SICILIAN)), white("2. d4", from(FRENCH))];
        const document = await read();
        expect(document.tree).toBeNull();
        expect(document.noTree).toEqual({ reason: "starts" });
    });

    test("games with an illegal move or content a rewrite would lose decide neither colour nor start", async () => {
        file.games = [white("2. Nf3", from(SICILIAN)), white("1. e4 e4"), white("1. d4 ) d5")];
        const document = await read();
        expect(getBoardState(document.tree!.root.fen)).toBe(getBoardState(SICILIAN));
        expect(document.games.map((entry) => entry.reason)).toEqual([undefined, "lossy", "lossy"]);

        file.games = [white("1. e4"), black("1. e4 e4"), black("1. d4 ) d5")];
        expect((await read()).color).toBe("white");
    });

    test("a file whose games are all unusable gives an empty tree, not the no-tree state", async () => {
        file.games = [black("1. e4 e4"), white("1. d4 ) d5")];
        const document = await read();
        expect(document.tree?.root.children).toEqual([]);
        expect(document.noTree).toBeUndefined();
    });

    test("a move-less game from an illegal setup is not usable", async () => {
        file.games = [game("", { Orientation: "black", ...from("8/8/8/8/8/8/8/8 w - - 0 1") })];
        const document = await read();
        expect(document.games[0]).toMatchObject({ usable: false, reason: "invalid-start" });
        expect(document.color).toBe("white");
    });

    test("a merge over the tab bounds gives no tree and keeps every game's own tree", async () => {
        const deep = [];
        for (let move = 1; move <= 1030; move += 1) {
            deep.push(move % 2 === 1 ? `${move}. Nf3 Nf6` : `${move}. Ng1 Ng8`);
        }
        file.games = [white("1. e4 e5"), white(deep.join(" ")), white("2. Nf3", from(SICILIAN))];
        const document = await read();
        // Membership by start is decided before the merge, so a refused merge still names it.
        expect(document.games[2].outside).toBe("start");
        expect(document.tree).toBeNull();
        expect(document.noTree).toEqual({ reason: "bound", bound: "max-depth" });
        expect(document.games.map((entry) => entry.inTree)).toEqual([false, false, false]);
        expect(document.games[1].tree?.root.children).toHaveLength(1);
    });

    test("a missing, an omitted and an unlexable game are unusable; the others still form the tree", async () => {
        file.games = [white("1. e4 e5"), white("1. d4"), white("1. c4"), white("1. Nf3 {")];
        native.readGames.mockImplementation(async (_handle: unknown, start: number, end: number) =>
            file.games.slice(start, end + 1).map((pgn, offset) => {
                const index = start + offset;
                if (index === 1) return { ...stamped(""), stamp: "gone", present: false };
                if (index === 2) return { ...stamped(""), stamp: "big", omission: "tooLarge" };
                return stamped(pgn);
            }),
        );
        native.lexPgn.mockImplementation(async (pgn: string) => {
            if (pgn.includes("{")) {
                throw { tag: "backend-error", category: "invalid-input", message: "unclosed" };
            }
            return lex(pgn);
        });
        const document = await read();
        expect(document.games.map((entry) => [entry.usable, entry.reason])).toEqual([
            [true, undefined],
            [false, "missing"],
            [false, "omitted"],
            [false, "unreadable"],
        ]);
        expect(sans(document.tree?.root)).toEqual(["e4", "e5"]);
    });
});

describe("reading at one revision within the bounds", () => {
    test("2,001 games stop the read before any game is read", async () => {
        file.countOverride = 2001;
        const document = await read();
        expect(document).toMatchObject({ complete: false, tree: null, games: [] });
        // The file's own count stays known, though no game was read.
        expect(document).toMatchObject({ gameCount: 2001 });
        expect(document.noTree).toEqual({ reason: "bound", bound: "games" });
        expect(native.readGames).not.toHaveBeenCalled();
    });

    test("game text one byte over the bound stops the read", async () => {
        // A small bound keeps the work in milliseconds; the real 32 MiB bound made this test build
        // a 32 MiB string (f-20261214-04). "*" and "{…} *" are 1 + (bound - 4) + 4 bytes.
        file.bytesBound = 2_000;
        file.games = ["*", `{${"x".repeat(2_000 - 4)}} *`];
        const document = await read();
        expect(document.noTree).toEqual({ reason: "bound", bound: "bytes" });
        expect(document.games).toHaveLength(1);
        expect(document).toMatchObject({ gameCount: 2 });
        // The game over the bound was never parsed.
        expect(native.lexPgn).toHaveBeenCalledOnce();
    });

    test("an empty file is a ready document without games", async () => {
        expect((await readRepertoireDocument(HANDLE)).status).toBe("ready");
    });

    test("a change between the count and the last page restarts the read", async () => {
        file.games = [white("1. e4")];
        file.revisions = ["r1", "r2"];
        const document = await read();
        expect(document.revision).toBe("r1");
        expect(native.countPgnGames).toHaveBeenCalledTimes(2);
    });

    test("a file that keeps changing is unavailable after the last attempt", async () => {
        file.games = [white("1. e4")];
        native.fileRevision.mockImplementation(async () => `r${Math.random()}`);
        const document = await readRepertoireDocument(HANDLE);
        expect(document.status).toBe("unavailable");
        expect(native.countPgnGames).toHaveBeenCalledTimes(DOCUMENT_READ_ATTEMPTS);
    });

    test("a lexer failure that is not about the game's content makes the file unavailable", async () => {
        file.games = [white("1. e4")];
        native.lexPgn.mockRejectedValue({ tag: "backend-error", category: "io", message: "gone" });
        expect((await readRepertoireDocument(HANDLE)).status).toBe("unavailable");
    });

    test("a file that shrank after the count is read again", async () => {
        file.games = [white("1. e4"), white("1. d4")];
        native.readGames.mockImplementationOnce(async () => {
            file.games = [white("1. e4")];
            file.revision = "r2";
            throw { tag: "backend-error", category: "invalid-input", message: "out of bounds" };
        });
        const document = await read();
        expect(document.revision).toBe("r2");
        expect(document.games).toHaveLength(1);
    });

    test("an aborted read rejects instead of reporting the file unavailable", async () => {
        file.games = [white("1. e4")];
        const controller = new AbortController();
        controller.abort();
        await expect(
            readRepertoireDocument(HANDLE, new Map(), controller.signal),
        ).rejects.toMatchObject({ message: "Cancellation" });
    });

    test("an abort while the revision is re-checked after a failed page rejects, never restarts", async () => {
        file.games = [white("1. e4")];
        const controller = new AbortController();
        native.readGames.mockRejectedValueOnce({
            tag: "backend-error",
            category: "invalid-input",
            message: "out of bounds",
        });
        native.fileRevision
            .mockImplementationOnce(async () => "r1")
            .mockImplementationOnce(async () => {
                controller.abort();
                return "r2";
            });
        await expect(
            readRepertoireDocument(HANDLE, new Map(), controller.signal),
        ).rejects.toMatchObject({ message: "out of bounds" });
        expect(native.countPgnGames).toHaveBeenCalledOnce();
    });

    test("a read that fails is unavailable", async () => {
        native.countPgnGames.mockRejectedValue({
            tag: "backend-error",
            category: "io",
            message: "gone",
        });
        expect((await readRepertoireDocument(HANDLE)).status).toBe("unavailable");
    });
});

describe("one document per file while something uses it", () => {
    test("a rebuild after one game changed parses only that game", async () => {
        file.games = [white("1. e4 e5"), white("1. d4 d5"), white("1. c4 e5")];
        const lease = acquireRepertoireDocument(HANDLE);
        await lease.document();
        expect(native.lexPgn).toHaveBeenCalledTimes(3);
        file.games[1] = white("1. d4 Nf6");
        file.revision = "r2";
        const rebuilt = await lease.refresh();
        expect(native.lexPgn).toHaveBeenCalledTimes(4);
        expect(rebuilt.status === "ready" && sans(rebuilt.tree?.root)).toContain("Nf6");
        lease.release();
    });

    test("games of an older revision are not kept", async () => {
        file.games = [white("1. e4 e5")];
        const lease = acquireRepertoireDocument(HANDLE);
        await lease.document();
        file.games = [white("1. d4 d5")];
        file.revision = "r2";
        await lease.refresh();
        file.games = [white("1. e4 e5")];
        file.revision = "r3";
        await lease.refresh();
        // The first game was dropped with revision r1, so it is parsed again.
        expect(native.lexPgn).toHaveBeenCalledTimes(3);
        lease.release();
    });

    test("a refresh that cannot read the revision reads the file again", async () => {
        file.games = [white("1. e4 e5")];
        const lease = acquireRepertoireDocument(HANDLE);
        await lease.document();
        native.fileRevision.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "x",
        });
        expect((await lease.refresh()).status).toBe("ready");
        expect(native.countPgnGames).toHaveBeenCalledTimes(2);
        lease.release();
    });

    test("an unchanged file is not read again", async () => {
        file.games = [white("1. e4 e5")];
        const lease = acquireRepertoireDocument(HANDLE);
        const first = await lease.document();
        expect(await lease.refresh()).toBe(first);
        expect(native.countPgnGames).toHaveBeenCalledOnce();
        lease.release();
    });

    test("users share one read; the last release drops the document", async () => {
        file.games = [white("1. e4 e5")];
        const a = acquireRepertoireDocument(HANDLE);
        const b = acquireRepertoireDocument(HANDLE);
        const [first, second] = await Promise.all([a.document(), b.document()]);
        expect(first).toBe(second);
        expect(native.countPgnGames).toHaveBeenCalledOnce();
        a.release();
        // A second release of one share does not count twice.
        a.release();
        expect(repertoireDocumentEntriesForTests()).toBe(1);
        b.release();
        expect(repertoireDocumentEntriesForTests()).toBe(0);
        const c = acquireRepertoireDocument(HANDLE);
        await c.document();
        expect(native.countPgnGames).toHaveBeenCalledTimes(2);
        c.release();
    });

    test("a failed read is not kept", async () => {
        native.countPgnGames.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "x",
        });
        const lease = acquireRepertoireDocument(HANDLE);
        expect((await lease.document()).status).toBe("unavailable");
        expect((await lease.document()).status).toBe("ready");
        lease.release();
    });
});

describe("a game's practice colour", () => {
    test("is its own, else the repertoire's, else white without a ready document", async () => {
        file.games = [black("1. e4 c5")];
        const document = await read();
        expect(practiceColorOf("white", document)).toBe("white");
        expect(practiceColorOf(undefined, document)).toBe("black");
        expect(practiceColorOf(undefined, null)).toBe("white");
    });
});

describe("which games hold each node (f-20261212-08, C1)", () => {
    function holders(
        document: Extract<RepertoireDocument, { status: "ready" }>,
        ...moves: string[]
    ): readonly number[] | undefined {
        let node = document.tree!.root;
        for (const san of moves) {
            const next = node.children.find((child) => child.san === san);
            if (!next) return undefined;
            node = next;
        }
        return document.membership?.get(node);
    }

    test("a shared prefix lists both games, each own line one game, a game outside none", async () => {
        file.games = [white("1. e4 e5 2. Nf3"), black("1. e4 c5"), white("1. e4 e5 2. Bc4")];
        const document = await read();
        expect(holders(document)).toEqual([0, 2]);
        expect(holders(document, "e4", "e5")).toEqual([0, 2]);
        expect(holders(document, "e4", "e5", "Nf3")).toEqual([0]);
        expect(holders(document, "e4", "e5", "Bc4")).toEqual([2]);
        const listed = [...document.membership!.values()].flat();
        expect(listed).not.toContain(1);
    });

    test("a castling move written king-to-square is the same node as king-to-rook", async () => {
        file.games = [
            white("1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O"),
            white("1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. O-O Nf6"),
        ];
        const parsed = [];
        for (const [index, pgn] of file.games.entries()) {
            parsed.push({ index, stamp: `s${index}`, parsed: await parsePGNWithLossReport(pgn) });
        }
        // The parser stores castling as the king taking its rook (e1h1); the second game stores it
        // as the king's square (e1g1), so only the position-normalised match can join them.
        let castle = parsed[1].parsed.tree.root;
        for (let ply = 0; ply < 7; ply++) castle = castle.children[0];
        expect(castle.move).toEqual({ from: 4, to: 7 });
        castle.move = { from: 4, to: 6 };
        const document = buildDocument("r1", parsed, null);
        expect(holders(document, "e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O")).toEqual([0, 1]);
        expect(holders(document, "e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O", "Nf6")).toEqual([
            1,
        ]);
    });

    test("the stamp covers every game in file order and is null after a bound", async () => {
        file.games = [white("1. e4"), black("1. d4 d5"), white("1. c4")];
        const first = await documentStamp(await read());
        expect(first).toMatch(/^[0-9a-f]{64}$/);
        expect(await documentStamp(await read())).toBe(first);

        file.games = [white("1. e4"), black("1. d4 d6"), white("1. c4")];
        const outsideChanged = await documentStamp(await read());
        expect(outsideChanged).not.toBe(first);

        file.games = [white("1. c4"), black("1. d4 d5"), white("1. e4")];
        expect(await documentStamp(await read())).not.toBe(first);

        file.countOverride = 2_001;
        expect(await documentStamp(await read())).toBeNull();
    });
});

describe("prospectiveDocument (f-20261212-07)", () => {
    const parsed = async (pgn: string) => (await parsePGNWithLossReport(pgn)).tree;

    test("the read records the bytes of the file's games", async () => {
        file.games = [white("1. e4 e5"), black("1. d4 d5")];
        const document = await read();
        expect(document.bytes).toBe(
            file.games.reduce((sum, pgn) => sum + new TextEncoder().encode(pgn).length, 0),
        );
    });

    test("two black games added to a file of one white game turn its tree black", async () => {
        file.games = [white("1. e4 e5")];
        const document = await read();
        const after = prospectiveDocument(document, [
            await parsed(black("1. d4 d5")),
            await parsed(black("1. c4 e5")),
        ]);
        expect(after.color).toBe("black");
        expect(after.games.map((game) => [game.index, game.inTree, game.outside])).toEqual([
            [0, false, "color"],
            [1, true, undefined],
            [2, true, undefined],
        ]);
        expect(sans(after.tree?.root)).toEqual(["d4", "d5", "c4", "e5"]);
        // The games read are not parsed again.
        expect(after.games[0].tree).toBe(document.games[0].tree);
    });

    test("a standard-start game makes the tree of a file whose games start elsewhere", async () => {
        file.games = [white("2. Nf3", from(SICILIAN))];
        const document = await read();
        expect(getBoardState(document.tree!.root.fen)).toBe(getBoardState(SICILIAN));
        const after = prospectiveDocument(document, [await parsed(white("1. d4 d5"))]);
        expect(getBoardState(after.tree!.root.fen)).toBe(getBoardState(START));
        expect(after.games.map((game) => [game.inTree, game.outside])).toEqual([
            [false, "start"],
            [true, undefined],
        ]);
    });

    test("a lossy game stays out of the tree, as on disk", async () => {
        file.games = [white("1. e4 e5"), white("1. d4 Qxd7")];
        const document = await read();
        expect(document.games[1].reason).toBe("lossy");
        const after = prospectiveDocument(document, [await parsed(white("1. c4"))]);
        expect(after.games.map((game) => [game.usable, game.reason ?? null, game.inTree])).toEqual([
            [true, null, true],
            [false, "lossy", false],
            [true, null, true],
        ]);
    });
});

describe("the facts of games written to a new file (f-20261224-31)", () => {
    const factsOf = async (...pgns: string[]) => {
        const games = [];
        for (const pgn of pgns) games.push((await parsePGNWithLossReport(pgn)).tree);
        return writtenGamesFacts(prospectiveDocument(null, games), 0);
    };

    test("games outside the tree are counted by reason, the first game included", async () => {
        expect(
            await factsOf(
                white("2. Nf3", from(SICILIAN)),
                white("1. e4"),
                black("1. d4"),
                white("1. c4"),
            ),
        ).toEqual({ outside: { color: 1, start: 1, unusable: 0 }, noTree: null });
    });

    test("a file without a tree says whether its starts or its size are the reason", async () => {
        expect(
            await factsOf(
                white("2. Nf3", from(SICILIAN)),
                white(
                    "1... e5",
                    from("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"),
                ),
            ),
        ).toMatchObject({ noTree: "starts" });
        // Each comment fits on a line, both merged onto 1. e4 do not.
        const long = (letter: string) => white(`1. e4 {${letter.repeat(600 * 1024)}}`);
        expect(await factsOf(long("a"), long("b"))).toMatchObject({ noTree: "bound" });
    });
});

describe("lineGameComments (f-20261212-07, G4)", () => {
    async function documentOf(...pgns: string[]) {
        const parsed = [];
        for (const [index, pgn] of pgns.entries()) {
            parsed.push({ index, stamp: `s${index}`, parsed: await parsePGNWithLossReport(pgn) });
        }
        return buildDocument("r1", parsed, null);
    }

    /** The board states of `sans` played from the start, through the document's tree. */
    function statesOf(
        document: Extract<RepertoireDocument, { status: "ready" }>,
        ...sans: string[]
    ): string[] {
        const states: string[] = [];
        let node = document.tree!.root;
        for (const san of sans) {
            node = node.children.find((child) => child.san === san)!;
            states.push(getBoardState(node.fen));
        }
        return states;
    }

    test("the first game in file order holding the last move gives the line's comments", async () => {
        const document = await documentOf(
            white("1. Nf3 {first Nf3} d5 2. g3 {first g3}"),
            white("1. Nf3 {second Nf3} d5 2. c4 {second c4}"),
        );
        const second = document.games[1].tree!.root.children[0].children[0].children[0];
        second.startingComment = "Before c4";
        expect(lineGameComments(document, statesOf(document, "Nf3", "d5", "c4"))).toEqual([
            { comment: "second Nf3" },
            { comment: "" },
            { comment: "second c4", startingComment: "Before c4" },
        ]);
        expect(lineGameComments(document, statesOf(document, "Nf3", "d5", "g3"))).toEqual([
            { comment: "first Nf3" },
            { comment: "" },
            { comment: "first g3" },
        ]);
        // A move both games hold: the first game's.
        expect(lineGameComments(document, statesOf(document, "Nf3"))).toEqual([
            { comment: "first Nf3" },
        ]);
    });

    test("moves the line's game does not hold are left out, so they keep the merged comments", async () => {
        const document = await documentOf(
            white("1. Nf3 {first Nf3} d5"),
            white("1. Nf3 {second Nf3} d5 2. c4 {second c4}"),
        );
        const states = statesOf(document, "Nf3", "d5", "c4");
        let c4 = document.tree!.root;
        for (const san of ["Nf3", "d5", "c4"]) c4 = c4.children.find((child) => child.san === san)!;
        // The first game named as a holder of a move it does not have.
        const membership = new Map(document.membership);
        membership.set(c4, [0, 1]);
        expect(lineGameComments({ ...document, membership }, states)).toEqual([
            { comment: "first Nf3" },
            { comment: "" },
        ]);
    });

    test("a game holding one move twice below a node is searched through both", async () => {
        const plain = await parsePGNWithLossReport(white("1. e4 {plain e4} e5"));
        const second = await parsePGNWithLossReport(white("1. e4 {second e4} c5 {the Sicilian}"));
        // The parser joins a repeated move; a game written by another program can hold it twice.
        plain.tree.root.children.push(second.tree.root.children[0]);
        expect(plain.tree.root.children.map((child) => child.san)).toEqual(["e4", "e4"]);
        const document = buildDocument("r1", [{ index: 0, stamp: "s0", parsed: plain }], null);
        const states = statesOf(document, "e4", "c5");
        expect(lineGameComments(document, states)).toEqual([
            { comment: "second e4" },
            { comment: "the Sicilian" },
        ]);
    });

    test("a line that is not a line of the tree, or a document without a tree, has none", async () => {
        const document = await documentOf(white("1. e4 e5"), white("1. d4 d5"));
        expect(lineGameComments(document, [getBoardState(SICILIAN)])).toBeNull();
        expect(lineGameComments(document, [])).toBeNull();
        expect(
            lineGameComments(
                { ...document, tree: null, membership: undefined },
                statesOf(document, "e4"),
            ),
        ).toBeNull();
    });
});

describe("gamesWithPosition", () => {
    test("finds a position in the main line, a variation, another move order and outside games", async () => {
        file.games = [
            game("1. d4 d5 2. c4", { Orientation: "white" }),
            game("1. c4 (1. d4 Nf6 2. c4) 1... d5 2. d4", { Orientation: "white" }),
            game("1. d4 d5 2. c4 e6", { Orientation: "black" }),
            game("1. d4 Nf6 2. Nf3", { Orientation: "white" }),
        ];
        const document = await read();
        expect(document.games.map(({ inTree }) => inTree)).toEqual([true, true, false, true]);
        const queensGambit = "rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq - 0 2";
        const indian = "rnbqkb1r/pppppppp/5n2/8/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 1 2";

        expect(gamesWithPosition(document, queensGambit)).toEqual([0, 1, 2]);
        expect(gamesWithPosition(document, indian)).toEqual([1, 3]);
        expect(gamesWithPosition(document, START)).toEqual([0, 1, 2, 3]);
        // The move counters are not part of the position; the castling rights are.
        expect(gamesWithPosition(document, queensGambit.replace("0 2", "7 30"))).toBe(
            gamesWithPosition(document, queensGambit),
        );
        expect(gamesWithPosition(document, queensGambit.replace("KQkq", "Qkq"))).toEqual([]);
        expect(gamesWithPosition(document, FRENCH)).toEqual([]);
    });

    test("names a game once when it reaches the position twice", async () => {
        file.games = [game("1. Nf3 Nf6 2. Ng1 Ng8"), game("1. d4 (1. c4 d5 2. d4) 1... d5 2. c4")];
        const document = await read();
        expect(gamesWithPosition(document, START)).toEqual([0, 1]);
        const queensGambit = "rnbqkbnr/ppp1pppp/8/3p4/2PP4/8/PP2PPPP/RNBQKBNR b KQkq - 0 2";
        expect(gamesWithPosition(document, queensGambit)).toEqual([1]);
    });
});
