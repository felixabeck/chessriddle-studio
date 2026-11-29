import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
    warnSafely: vi.fn(),
}));

vi.mock("@/platform/errors", () => ({
    warnSafely: mocks.warnSafely,
}));

const {
    clearPageContextRegistryForTests,
    defusedPageContextByteLength,
    MAX_PAGE_CONTEXT_BYTES,
    readPageContext,
    registerPageContextProvider,
    sanitizePageContextText,
    unregisterPageContextProvider,
    usePageContextProvider,
} = await import("./pageContext");

beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.resetAllMocks();
    clearPageContextRegistryForTests();
});

describe("pageContext registry (C3b)", () => {
    test("returns undefined when no provider is registered for a page kind", () => {
        expect(readPageContext("library")).toBeUndefined();
        expect(mocks.warnSafely).not.toHaveBeenCalled();
    });

    test("holds at most one provider per kind and ignores stale-handle unregistration", () => {
        const h1 = registerPageContextProvider("coach", () => "first");
        expect(readPageContext("coach")).toBe("first");

        const h2 = registerPageContextProvider("coach", () => "second");
        expect(readPageContext("coach")).toBe("second");

        // Late unmount of the earlier instance must not remove the newer provider.
        unregisterPageContextProvider(h1);
        expect(readPageContext("coach")).toBe("second");

        // Removing with the current handle clears it.
        unregisterPageContextProvider(h2);
        expect(readPageContext("coach")).toBeUndefined();
    });

    test("replaces tab, carriage return, and other control chars with spaces while keeping line feeds", () => {
        expect(sanitizePageContextText("a\tb\rc\nd\x00e\x7ff\u0085g")).toBe("a b c\nd e f g");

        registerPageContextProvider("coach", () => "Section: Notebook\r\nSearch:\tSicilian");
        expect(readPageContext("coach")).toBe("Section: Notebook \nSearch: Sicilian");
        expect(mocks.warnSafely).not.toHaveBeenCalled();
    });

    test("accepts text at exact 6 KiB bound and treats over-bound text as no text with one warning", () => {
        const atBound = "a".repeat(MAX_PAGE_CONTEXT_BYTES);
        registerPageContextProvider("coach", () => atBound);
        expect(readPageContext("coach")).toBe(atBound);
        expect(mocks.warnSafely).not.toHaveBeenCalled();

        registerPageContextProvider("coach", () => "a".repeat(MAX_PAGE_CONTEXT_BYTES + 1));
        expect(readPageContext("coach")).toBeUndefined();
        expect(mocks.warnSafely).toHaveBeenCalledTimes(1);
    });

    test("measures the 6 KiB bound in UTF-8 bytes rather than UTF-16 code units", () => {
        // "ü" is 1 UTF-16 code unit but 2 UTF-8 bytes.
        // 3,072 * 2 = 6,144 UTF-8 bytes (exact bound, accepted).
        const exactUtf8 = "ü".repeat(MAX_PAGE_CONTEXT_BYTES / 2);
        expect(exactUtf8.length).toBe(MAX_PAGE_CONTEXT_BYTES / 2);
        registerPageContextProvider("coach", () => exactUtf8);
        expect(readPageContext("coach")).toBe(exactUtf8);
        expect(mocks.warnSafely).not.toHaveBeenCalled();

        // 3,073 * 2 = 6,146 UTF-8 bytes (> 6,144 bytes, even though UTF-16 length is only 3,073).
        const overUtf8 = "ü".repeat(MAX_PAGE_CONTEXT_BYTES / 2 + 1);
        expect(overUtf8.length).toBeLessThan(MAX_PAGE_CONTEXT_BYTES);
        registerPageContextProvider("coach", () => overUtf8);
        expect(readPageContext("coach")).toBeUndefined();
        expect(mocks.warnSafely).toHaveBeenCalledTimes(1);
    });

    test("accounts for native </open_page> fence-defusing expansion at the 6 KiB boundary", () => {
        const closingTag = "</open_page>";
        // 6,143 raw bytes + 1 escape byte = 6,144 defused bytes (exact bound, accepted).
        const exactDefused = `${"a".repeat(MAX_PAGE_CONTEXT_BYTES - closingTag.length - 1)}${closingTag}`;
        expect(exactDefused.length).toBe(MAX_PAGE_CONTEXT_BYTES - 1);
        expect(defusedPageContextByteLength(exactDefused)).toBe(MAX_PAGE_CONTEXT_BYTES);
        registerPageContextProvider("coach", () => exactDefused);
        expect(readPageContext("coach")).toBe(exactDefused);
        expect(mocks.warnSafely).not.toHaveBeenCalled();

        // 6,144 raw bytes + 1 escape byte = 6,145 defused bytes (over native bound, dropped with warning).
        const overDefused = `${"a".repeat(MAX_PAGE_CONTEXT_BYTES - closingTag.length)}${closingTag}`;
        expect(overDefused.length).toBe(MAX_PAGE_CONTEXT_BYTES);
        expect(defusedPageContextByteLength(overDefused)).toBe(MAX_PAGE_CONTEXT_BYTES + 1);
        registerPageContextProvider("coach", () => overDefused);
        expect(readPageContext("coach")).toBeUndefined();
        expect(mocks.warnSafely).toHaveBeenCalledTimes(1);

        // Multiple occurrences: 4 ASCII chars + 3 * 12-byte tags = 40 raw bytes -> 43 defused bytes.
        expect(defusedPageContextByteLength("a</open_page>b</open_page>c</open_page>d")).toBe(43);

        // readPageContext boundary with three closing tags:
        // 6,141 raw bytes + 3 escape bytes = 6,144 defused bytes (accepted).
        const multiTagExact = `${"a".repeat(MAX_PAGE_CONTEXT_BYTES - closingTag.length * 3 - 3)}${closingTag.repeat(3)}`;
        expect(multiTagExact.length).toBe(MAX_PAGE_CONTEXT_BYTES - 3);
        registerPageContextProvider("coach", () => multiTagExact);
        expect(readPageContext("coach")).toBe(multiTagExact);

        // 6,142 raw bytes + 3 escape bytes = 6,145 defused bytes (over bound; a single-hit counter would wrongly get 6,143).
        const multiTagOver = `${"a".repeat(MAX_PAGE_CONTEXT_BYTES - closingTag.length * 3 - 2)}${closingTag.repeat(3)}`;
        expect(multiTagOver.length).toBe(MAX_PAGE_CONTEXT_BYTES - 2);
        registerPageContextProvider("coach", () => multiTagOver);
        expect(readPageContext("coach")).toBeUndefined();
        expect(mocks.warnSafely).toHaveBeenCalledTimes(2);
    });

    test("usePageContextProvider registers on mount, uses latest provider on re-render, and unregisters on unmount", () => {
        function Host({ label }: { label: string }) {
            usePageContextProvider("coach", () => `Open: ${label}`);
            return null;
        }

        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);

        act(() => {
            root.render(createElement(Host, { label: "My games" }));
        });
        expect(readPageContext("coach")).toBe("Open: My games");

        act(() => {
            root.render(createElement(Host, { label: "Notebook" }));
        });
        expect(readPageContext("coach")).toBe("Open: Notebook");

        act(() => {
            root.unmount();
        });
        expect(readPageContext("coach")).toBeUndefined();
        container.remove();
    });

    test("treats a throwing provider as no text with one warning", () => {
        registerPageContextProvider("coach", () => {
            throw new Error("provider boom");
        });
        expect(readPageContext("coach")).toBeUndefined();
        expect(mocks.warnSafely).toHaveBeenCalledTimes(1);
    });

    test("treats null, undefined, and whitespace-only provider output as no text without warning", () => {
        registerPageContextProvider("coach", () => null);
        expect(readPageContext("coach")).toBeUndefined();

        registerPageContextProvider("coach", () => undefined);
        expect(readPageContext("coach")).toBeUndefined();

        registerPageContextProvider("coach", () => "  \n\t  ");
        expect(readPageContext("coach")).toBeUndefined();
        expect(mocks.warnSafely).not.toHaveBeenCalled();
    });
});
