import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { BookInfo, BookPage, PdfBookHandle } from "@/bindings";

const mocks = vi.hoisted(() => ({ bookRenderPage: vi.fn(), bookRenderSharpPage: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: mocks }));

import { disposeTabAtoms } from "@/state/atoms";
import {
    keepSharpBookPages,
    requestSharpBookPage,
    sharpBookPicture,
    abortBookPageLoads,
    abortDistantBookPages,
    bookPageEntry,
    clearBookPagesForTests,
    disposeBookPages,
    forgetGoneBookPagesOutside,
    MAX_CACHED_PAGES,
    rememberBookInfo,
    rememberedBookInfo,
    requestBookPage,
} from "./bookPages";

const handle = (id: string): PdfBookHandle => ({ id: { id }, kind: "pdfBook" });
const rendered = (page: number): BookPage => ({
    picture: `data:image/jpeg;base64,${page}`,
    diagrams: [],
});

type Pending = {
    page: number;
    signal: AbortSignal;
    resolve: (value: BookPage) => void;
    reject: (error: unknown) => void;
};
let pending: Pending[] = [];

beforeEach(() => {
    pending = [];
    mocks.bookRenderPage.mockReset().mockImplementation(
        (_handle: PdfBookHandle, page: number, options: { signal: AbortSignal }) =>
            new Promise<BookPage>((resolve, reject) => {
                pending.push({ page, signal: options.signal, resolve, reject });
            }),
    );
});

afterEach(() => clearBookPagesForTests());

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("book pages", () => {
    test("a page loads once and its answer is kept", async () => {
        requestBookPage("tab", handle("a"), 3);
        requestBookPage("tab", handle("a"), 3);
        expect(mocks.bookRenderPage).toHaveBeenCalledTimes(1);
        expect(bookPageEntry("tab", handle("a"), 3)?.status).toBe("loading");
        pending[0]!.resolve(rendered(3));
        await flush();
        expect(bookPageEntry("tab", handle("a"), 3)).toEqual({
            status: "ready",
            page: rendered(3),
        });
    });

    test("an answer for a book the tab no longer shows is dropped", async () => {
        requestBookPage("tab", handle("a"), 1);
        const first = pending[0]!;
        requestBookPage("tab", handle("b"), 1);
        expect(first.signal.aborted).toBe(true);
        first.resolve(rendered(1));
        await flush();
        expect(bookPageEntry("tab", handle("a"), 1)).toBeUndefined();
        expect(bookPageEntry("tab", handle("b"), 1)?.status).toBe("loading");
    });

    test("a failed page is retried only when asked", async () => {
        requestBookPage("tab", handle("a"), 2);
        pending[0]!.reject(new Error("damaged"));
        await flush();
        expect(bookPageEntry("tab", handle("a"), 2)?.status).toBe("failed");
        requestBookPage("tab", handle("a"), 2);
        expect(mocks.bookRenderPage).toHaveBeenCalledTimes(1);
        requestBookPage("tab", handle("a"), 2, { force: true });
        expect(mocks.bookRenderPage).toHaveBeenCalledTimes(2);
    });

    test("loads far from the pages in view stop, those in view and near them keep loading", () => {
        for (const page of [7, 8, 11, 16, 19, 20]) requestBookPage("tab", handle("a"), page);
        abortDistantBookPages("tab", 11, 16);
        const stopped = pending.filter((entry) => entry.signal.aborted);
        expect(stopped.map((entry) => entry.page)).toEqual([7, 20]);
        expect(bookPageEntry("tab", handle("a"), 20)).toBeUndefined();
        expect(bookPageEntry("tab", handle("a"), 19)?.status).toBe("loading");
    });

    test("only a page out of view that failed because the file was away is forgotten", async () => {
        const missing = { tag: "backend-error", category: "missing-resource", message: "gone" };
        const replaced = { tag: "backend-error", category: "conflict", message: "changed" };
        const errors = [missing, missing, replaced, new Error("damaged")];
        for (const [index, error] of errors.entries()) {
            requestBookPage("tab", handle("a"), index + 1);
            pending.at(-1)!.reject(error);
        }
        requestBookPage("tab", handle("a"), 5);
        await flush();
        forgetGoneBookPagesOutside("tab", 2, 2);
        const statuses = [1, 2, 3, 4, 5].map(
            (page) => bookPageEntry("tab", handle("a"), page)?.status,
        );
        expect(statuses).toEqual([undefined, "failed", undefined, "failed", "loading"]);
        expect(pending.at(-1)!.signal.aborted).toBe(false);
    });

    test(`at most ${MAX_CACHED_PAGES} rendered pages are kept, the furthest dropped first`, async () => {
        for (let page = 1; page <= MAX_CACHED_PAGES + 4; page++) {
            requestBookPage("tab", handle("a"), page);
            pending.at(-1)!.resolve(rendered(page));
            await flush();
        }
        const kept = Array.from({ length: MAX_CACHED_PAGES + 4 }, (_, index) => index + 1).filter(
            (page) => bookPageEntry("tab", handle("a"), page) !== undefined,
        );
        expect(kept).toHaveLength(MAX_CACHED_PAGES);
        expect(kept).not.toContain(1);
        expect(kept).toContain(MAX_CACHED_PAGES + 4);
    });

    test("the panel going away stops loads but keeps rendered pages; closing the tab drops all", async () => {
        requestBookPage("tab", handle("a"), 1);
        pending[0]!.resolve(rendered(1));
        await flush();
        requestBookPage("tab", handle("a"), 2);
        abortBookPageLoads("tab");
        expect(pending[1]!.signal.aborted).toBe(true);
        expect(bookPageEntry("tab", handle("a"), 1)?.status).toBe("ready");
        requestBookPage("tab", handle("a"), 3);
        disposeTabAtoms("tab");
        expect(pending[2]!.signal.aborted).toBe(true);
        expect(bookPageEntry("tab", handle("a"), 1)).toBeUndefined();
        disposeBookPages("missing");
    });

    test("sharp pictures are kept only near the view and go with the panel, the book and the tab", async () => {
        const asked: {
            page: number;
            signal: AbortSignal;
            resolve: (picture: string) => void;
        }[] = [];
        mocks.bookRenderSharpPage
            .mockReset()
            .mockImplementation(
                (_handle: unknown, page: number, { signal }: { signal: AbortSignal }) =>
                    new Promise((resolve) => asked.push({ page, signal, resolve })),
            );
        for (const page of [1, 2, 3]) requestSharpBookPage("tab", handle("a"), page);
        requestSharpBookPage("tab", handle("a"), 2);
        expect(asked).toHaveLength(3);
        asked[1]!.resolve("two");
        await flush();
        expect(sharpBookPicture("tab", handle("a"), 2)).toBe("two");
        expect(sharpBookPicture("tab", handle("b"), 2)).toBeUndefined();

        keepSharpBookPages("tab", 2, 3);
        expect(asked[0]!.signal.aborted).toBe(true);
        expect(asked[2]!.signal.aborted).toBe(false);
        // An answer that was already on its way is dropped with its page.
        asked[0]!.resolve("one");
        await flush();
        expect(sharpBookPicture("tab", handle("a"), 1)).toBeUndefined();

        abortBookPageLoads("tab");
        expect(asked[2]!.signal.aborted).toBe(true);
        expect(sharpBookPicture("tab", handle("a"), 2)).toBeUndefined();

        requestSharpBookPage("tab", handle("a"), 4);
        disposeTabAtoms("tab");
        expect(asked[3]!.signal.aborted).toBe(true);
    });

    test("book descriptions are remembered, newest kept within the bound", () => {
        const info = (id: string): BookInfo => ({
            handle: handle(id),
            title: id,
            pageRatios: [0.7],
        });
        for (let index = 0; index < 20; index++) rememberBookInfo(info(`b${index}`));
        expect(rememberedBookInfo(handle("b19"))?.title).toBe("b19");
        expect(rememberedBookInfo(handle("b0"))).toBeUndefined();
    });
});
