import { afterEach, expect, test, vi } from "vitest";
import type { BookInfo } from "@/bindings";

const mocks = vi.hoisted(() => ({ bookOpen: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: { bookOpen: mocks.bookOpen } }));

// The atoms first: the page store registers with them when it loads.
import "@/state/atoms";
import { clearBookPagesForTests, rememberedBookInfo } from "@/state/bookPages";
import { pickBook } from "./openBook";

const info: BookInfo = {
    handle: { id: { id: "book-1" }, kind: "pdfBook" },
    title: "Manual",
    pageRatios: [0.7, 0.7],
};

afterEach(() => clearBookPagesForTests());

test("picking a book always runs under a signal, so the window owns its read ticket", async () => {
    mocks.bookOpen.mockResolvedValue(info);
    expect(await pickBook()).toEqual({ info, book: { handle: info.handle, page: 1 } });
    expect(mocks.bookOpen.mock.calls[0]![0].signal).toBeInstanceOf(AbortSignal);
    expect(rememberedBookInfo(info.handle)).toEqual(info);
    const controller = new AbortController();
    await pickBook(controller.signal);
    expect(mocks.bookOpen.mock.calls[1]![0].signal).toBe(controller.signal);
});
