import { createStore } from "jotai";
import { beforeEach, expect, test } from "vitest";
import type { ExplorerBook } from "@/bindings";
import { comparisonSourceReadSchema, comparisonSourceSchema } from "@/utils/pathCapabilities";
import { comparisonDbAtom, explorerBooksAtom, removeExplorerBookAtom } from "./atoms";
import {
    EXPLORER_BOOKS_KEY,
    explorerBooksSchema,
    findExplorerBook,
    MAX_EXPLORER_BOOKS,
    withExplorerBook,
} from "./explorerBooks";
import { collectOriginalPathOwners } from "./pathOwners";
import { tabSchema } from "./workspaceTypes";

const book = (id: string): ExplorerBook => ({
    handle: { id: { id }, kind: "openingBook" },
    name: `${id} book`,
});
const many = (count: number) => Array.from({ length: count }, (_, index) => book(`b${index}`));

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
});

test("a book is listed once and the full list takes no other", () => {
    const one = withExplorerBook([], book("a"));
    expect(one).toEqual([book("a")]);
    expect(withExplorerBook(one, { ...book("a"), name: "again" })).toBe(one);
    const full = many(MAX_EXPLORER_BOOKS);
    expect(withExplorerBook(full, book("new"))).toBe(full);
    expect(explorerBooksSchema.safeParse(full).success).toBe(true);
    expect(findExplorerBook(full, book("b3").handle)).toEqual(book("b3"));
});

test("the stored list parses to itself and refuses what would not", () => {
    expect(explorerBooksSchema.parse([book("a")])).toEqual([book("a")]);
    for (const value of [
        many(MAX_EXPLORER_BOOKS + 1),
        [book("a"), book("a")],
        [{ ...book("a"), path: "/home" }],
        [{ ...book("a"), handle: { id: { id: "a" }, kind: "database" } }],
    ]) {
        expect(explorerBooksSchema.safeParse(value).success).toBe(false);
    }
});

test("a book is a valid second source and a tab's first source", () => {
    const { handle } = book("a");
    expect(comparisonSourceSchema.parse(handle)).toEqual(handle);
    expect(comparisonSourceReadSchema.parse(handle)).toEqual(handle);
    const tab = {
        name: "Board",
        value: "tab",
        type: "analysis",
        gameOrigin: { kind: "none" },
        explorer: { firstSource: handle },
    };
    expect(tabSchema.parse(tab)).toEqual(tab);
});

test("removing a book ends its comparison and leaves another one alone", () => {
    const store = createStore();
    store.set(explorerBooksAtom, [book("a"), book("b")]);
    store.set(comparisonDbAtom, book("b").handle);
    store.set(removeExplorerBookAtom, book("a").handle);
    expect(store.get(explorerBooksAtom)).toEqual([book("b")]);
    expect(store.get(comparisonDbAtom)).toEqual(book("b").handle);
    store.set(removeExplorerBookAtom, book("b").handle);
    expect(store.get(explorerBooksAtom)).toEqual([]);
    expect(store.get(comparisonDbAtom)).toBeNull();
});

test("startup keeps the files of listed books and of Play's book", () => {
    localStorage.setItem(EXPLORER_BOOKS_KEY, JSON.stringify([book("a"), book("b")]));
    localStorage.setItem("game-opening-book-handle", JSON.stringify(book("play").handle));
    const owners = collectOriginalPathOwners();
    expect(owners.trustedFamilies).toContain("openingBook");
    expect(owners.retainedIds.map(({ id }) => id)).toEqual(["a", "b", "play"]);
});

test.each([EXPLORER_BOOKS_KEY, "game-opening-book-handle"])(
    "an unreadable %s keeps every opening book's file",
    (key) => {
        localStorage.setItem(EXPLORER_BOOKS_KEY, JSON.stringify([book("a")]));
        localStorage.setItem("game-opening-book-handle", "null");
        localStorage.setItem(key, "{damaged");
        expect(collectOriginalPathOwners().trustedFamilies).not.toContain("openingBook");
    },
);
