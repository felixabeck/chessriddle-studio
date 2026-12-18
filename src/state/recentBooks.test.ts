import { beforeEach, describe, expect, test, vi } from "vitest";
import { createStore } from "jotai";
import { forgetRecentBookAtom, recentBooksAtom, recordRecentBookAtom } from "./atoms";
import { collectOriginalPathOwners } from "./pathOwners";
import { MAX_RECENT_BOOKS, RECENT_BOOKS_KEY, recentBooksSchema } from "./recentBooks";

const handle = (id: string) => ({ id: { id }, kind: "pdfBook" as const });
const book = (id: string, page = 1) => ({
    handle: handle(id),
    title: id,
    page,
    pageCount: 671,
    view: { fit: "page" as const, zoom: 1 },
});

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
});

describe("recent books", () => {
    test("one entry per file, the one read last in front, at most ten", () => {
        const store = createStore();
        for (let index = 0; index < MAX_RECENT_BOOKS + 2; index++) {
            store.set(recordRecentBookAtom, book(`b${index}`));
        }
        store.set(recordRecentBookAtom, book("b5", 214));
        const books = store.get(recentBooksAtom);
        expect(books).toHaveLength(MAX_RECENT_BOOKS);
        expect(books[0]).toMatchObject({ title: "b5", page: 214 });
        expect(books.filter(({ title }) => title === "b5")).toHaveLength(1);
        expect(books.some(({ title }) => title === "b0")).toBe(false);
        // What is stored reads back whole, which the startup snapshot relies on.
        const stored: unknown = JSON.parse(localStorage.getItem(RECENT_BOOKS_KEY)!);
        expect(recentBooksSchema.parse(stored)).toEqual(stored);
        store.set(forgetRecentBookAtom, handle("b5"));
        expect(store.get(recentBooksAtom).some(({ title }) => title === "b5")).toBe(false);
    });

    test("a closed book that is still listed keeps its file's capability at startup", () => {
        vi.spyOn(Date, "now").mockReturnValue(5);
        createStore().set(recordRecentBookAtom, book("closed"));
        const owners = collectOriginalPathOwners();
        expect(owners.retainedIds).toContainEqual({ id: "closed" });
        expect(owners.trustedFamilies).toContain("recentFiles");
    });

    test.each(["{broken", JSON.stringify([{ title: "no handle" }])])(
        "a list that cannot be read whole withholds the purge: %s",
        (raw) => {
            localStorage.setItem(RECENT_BOOKS_KEY, raw);
            expect(collectOriginalPathOwners().trustedFamilies).not.toContain("recentFiles");
        },
    );
});
