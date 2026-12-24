import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ExplorerBook, OpeningBookPosition } from "@/bindings";
import { explorerBooksAtom } from "@/state/atoms";

const mocks = vi.hoisted(() => ({ readOpeningBook: vi.fn(), warn: vi.fn() }));

vi.mock("@/platform/tauri", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/platform/tauri")>();
    return { ...actual, tauri: { ...actual.tauri, readOpeningBook: mocks.readOpeningBook } };
});
vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    warnSafely: mocks.warn,
}));

const { answerPersonalTool } = await import("./personalToolHandlers");

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const book = (id: string, name: string) =>
    ({ handle: { id: { id }, kind: "openingBook" }, name }) as unknown as ExplorerBook;
const power = book("power", "Power Book");
const club = book("club", "Club");

/** What native code reads from the fixture book (`answers_a_position_of_an_added_book`). */
const fixtureStart: OpeningBookPosition = {
    figures: { white: 60, draw: 20, black: 30, averageRating: 2400 },
    moves: [
        {
            san: "e4",
            figures: { white: 40, draw: 12, black: 18, averageRating: 2405 },
            annotation: 1,
            mark: "main",
        },
        {
            san: "d4",
            figures: { white: 19, draw: 8, black: 10, averageRating: null },
            annotation: null,
            mark: null,
        },
        {
            san: "g4",
            figures: { white: 1, draw: 0, black: 2, averageRating: null },
            annotation: 4,
            mark: "avoid",
        },
    ],
};
const absent: OpeningBookPosition = {
    figures: { white: 0, draw: 0, black: 0, averageRating: null },
    moves: [],
};

let store: ReturnType<typeof createStore>;
const ask = (name?: string, signal = new AbortController().signal) =>
    answerPersonalTool(store, { kind: "openingBooks", fen: START, book: name }, signal);
const text = async (name?: string) => {
    const answer = await ask(name);
    if (answer.kind !== "ok") throw new Error(JSON.stringify(answer));
    return answer.text;
};

beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    store = createStore();
    store.set(explorerBooksAtom, [power, club]);
    mocks.readOpeningBook.mockImplementation(async (handle: ExplorerBook["handle"]) =>
        handle === power.handle ? fixtureStart : absent,
    );
});

describe("opening_books", () => {
    test("tells each book's games, moves, annotations and marks at the position", async () => {
        expect(await text()).toBe(
            [
                'Opening books read: "Power Book", "Club"',
                "",
                '"Power Book": 110 games (White won 60, drawn 20, Black won 30), average rating 2400',
                "- e4: 70 games (White won 40, drawn 12, Black won 18), average rating 2405; annotated ! (Good); marked as a main move",
                "- d4: 37 games (White won 19, drawn 8, Black won 10)",
                "- g4: 3 games (White won 1, drawn 0, Black won 2); annotated ?? (Blunder); marked as not to be played",
                "",
                '"Club": this position is not in the book.',
            ].join("\n"),
        );
        expect(mocks.readOpeningBook.mock.calls).toEqual([
            [power.handle, START],
            [club.handle, START],
        ]);
    });

    test("reads only the books of the asked name, in any case", async () => {
        expect(await text("power book")).toContain('Opening books read: "Power Book"\n');
        expect(mocks.readOpeningBook.mock.calls).toEqual([[power.handle, START]]);

        // Two files of one name from different folders both answer.
        const other = book("other-power", "Power Book");
        store.set(explorerBooksAtom, [power, club, other]);
        mocks.readOpeningBook.mockClear();
        await text("Power Book");
        expect(mocks.readOpeningBook.mock.calls).toEqual([
            [power.handle, START],
            [other.handle, START],
        ]);
    });

    test("refuses a book that is not in the player's list and reads nothing", async () => {
        store.set(explorerBooksAtom, [club]);
        expect(await ask("Power Book")).toEqual({ kind: "error", code: "unknownOpeningBook" });
        store.set(explorerBooksAtom, []);
        expect(await ask()).toEqual({ kind: "error", code: "noOpeningBooks" });
        expect(await ask("Power Book")).toEqual({ kind: "error", code: "noOpeningBooks" });
        expect(mocks.readOpeningBook).not.toHaveBeenCalled();
    });

    test("a book that cannot be read says so and the others still answer", async () => {
        const failure = (category: string, message: string, openingBook?: string) => ({
            tag: "backend-error",
            message,
            category,
            openingBook,
        });
        mocks.readOpeningBook.mockRejectedValueOnce(failure("missing-resource", "/books/p.ctg"));
        const moved = await text();
        expect(moved).toContain('"Power Book": could not be read: its file was moved');
        expect(moved).toContain('"Club": this position is not in the book.');
        // What is wrong with the book's own files is told, so that the player can repair it.
        for (const [reason, told] of [
            ["missingFile", "a file is missing. Its .ctg, .cto and .ctb files"],
            ["indexMismatch", "its .cto and .ctb files do not belong to its .ctg file."],
            ["unreadable", "its files are damaged or incomplete."],
        ]) {
            mocks.readOpeningBook.mockRejectedValueOnce(failure("invalid-input", "/b", reason));
            expect(await text()).toContain(`"Power Book": could not be read: ${told}`);
        }
        expect(mocks.warn).not.toHaveBeenCalled();

        mocks.readOpeningBook.mockRejectedValueOnce(failure("io", "/books/p.ctg is damaged"));
        const damaged = await text();
        expect(damaged).toContain('"Power Book": could not be read.');
        // The diagnostic stays in the log.
        expect(moved + damaged).not.toContain("/books");
        expect(mocks.warn).toHaveBeenCalledTimes(1);
    });

    test("stops with the turn before it reads the next book", async () => {
        const turn = new AbortController();
        mocks.readOpeningBook.mockImplementationOnce(async () => {
            turn.abort();
            return fixtureStart;
        });
        expect(await ask(undefined, turn.signal)).toEqual({ kind: "error", code: "tooSlow" });
        expect(mocks.readOpeningBook).toHaveBeenCalledTimes(1);

        // A read that fails because the turn ended is no failure to report.
        const second = new AbortController();
        mocks.readOpeningBook.mockImplementationOnce(async () => {
            second.abort();
            throw new Error("stopped");
        });
        expect(await ask(undefined, second.signal)).toEqual({ kind: "error", code: "tooSlow" });
        expect(mocks.warn).not.toHaveBeenCalled();
    });
});
