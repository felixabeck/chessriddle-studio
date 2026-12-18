import { afterEach, expect, test, vi } from "vitest";
import type { BookInfo } from "@/bindings";

const mocks = vi.hoisted(() => ({ bookOpen: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: { bookOpen: mocks.bookOpen } }));

// The atoms first: the page store registers with them when it loads.
import { createStore } from "jotai";
import { bookViewAtom, recordRecentBookAtom } from "@/state/atoms";
import { clearBookPagesForTests, rememberedBookInfo } from "@/state/bookPages";
import { bookForTab, pickBook } from "./openBook";

const info: BookInfo = {
    handle: { id: { id: "book-1" }, kind: "pdfBook" },
    title: "Manual",
    pageRatios: [0.7, 0.7],
};

afterEach(() => clearBookPagesForTests());

test("picking a book always runs under a signal, so the window owns its read ticket", async () => {
    mocks.bookOpen.mockResolvedValue(info);
    expect(await pickBook()).toEqual(info);
    expect(mocks.bookOpen.mock.calls[0]![0].signal).toBeInstanceOf(AbortSignal);
    expect(rememberedBookInfo(info.handle)).toEqual(info);
    const controller = new AbortController();
    await pickBook(controller.signal);
    expect(mocks.bookOpen.mock.calls[1]![0].signal).toBe(controller.signal);
});

test("a book opens where it was left; a new one on its first page in the view used last", () => {
    localStorage.clear();
    const store = createStore();
    store.set(bookViewAtom, { fit: "width", zoom: 1.5 });
    expect(bookForTab(store, info.handle)).toEqual({
        handle: info.handle,
        page: 1,
        view: { fit: "width", zoom: 1.5 },
    });
    store.set(recordRecentBookAtom, {
        handle: info.handle,
        title: "Manual",
        page: 2,
        pageCount: 2,
        view: { fit: "page", zoom: 2 },
    });
    expect(bookForTab(store, info.handle)).toEqual({
        handle: info.handle,
        page: 2,
        view: { fit: "page", zoom: 2 },
    });
});
