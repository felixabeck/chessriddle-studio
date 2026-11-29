import { useEffect, useRef } from "react";
import { warnSafely } from "@/platform/errors";
import type { PageKind } from "@/utils/coach/pageKind";

/** Maximum UTF-8 byte length of open-page text accepted by the native personal turn (6 KiB, C3b). */
export const MAX_PAGE_CONTEXT_BYTES = 6 * 1024;

export type PageContextProvider = () => string | null | undefined;

export type PageContextHandle = {
    readonly kind: PageKind;
    readonly id: symbol;
};

type RegistryEntry = {
    readonly id: symbol;
    readonly provider: PageContextProvider;
};

const providers = new Map<PageKind, RegistryEntry>();
const utf8Encoder = new TextEncoder();
const OPEN_PAGE_CLOSING_FENCE = "</open_page>";

/**
 * UTF-8 byte length after native `</open_page>` fence-defusing (`</open_page>` -> `<\/open_page>`),
 * matching Rust `personal_briefing::defused_len("open_page", text)` byte-for-byte (C3b).
 */
export function defusedPageContextByteLength(text: string): number {
    let closingCount = 0;
    let from = 0;
    while (true) {
        const idx = text.indexOf(OPEN_PAGE_CLOSING_FENCE, from);
        if (idx === -1) break;
        closingCount += 1;
        from = idx + OPEN_PAGE_CLOSING_FENCE.length;
    }
    return utf8Encoder.encode(text).length + closingCount;
}

/**
 * Replaces every Unicode control character (`Cc`) other than line feed (`\n`) with a space,
 * matching the native `char::is_control() && c != '\n'` rule (C3b, S12).
 */
export function sanitizePageContextText(raw: string): string {
    let out = "";
    for (let i = 0; i < raw.length; i++) {
        const code = raw.charCodeAt(i);
        const isDisallowedControl =
            (code <= 0x1f && code !== 0x0a) || (code >= 0x7f && code <= 0x9f);
        out += isDisallowedControl ? " " : raw[i];
    }
    return out;
}

/**
 * Registers the single page-context provider for `kind`. Replaces any previous provider for that
 * kind and returns a handle that only removes this registration when it is still current (C3b).
 */
export function registerPageContextProvider(
    kind: PageKind,
    provider: PageContextProvider,
): PageContextHandle {
    const id = Symbol(kind);
    providers.set(kind, { id, provider });
    return { kind, id };
}

/**
 * Removes the provider registered under `handle` if and only if that registration is still current.
 */
export function unregisterPageContextProvider(handle: PageContextHandle): void {
    const current = providers.get(handle.kind);
    if (current && current.id === handle.id) {
        providers.delete(handle.kind);
    }
}

/**
 * Reads and sanitizes the current page context for `kind`. Returns `undefined` when no provider is
 * registered, when the provider returns empty text, or when the provider throws or exceeds
 * `MAX_PAGE_CONTEXT_BYTES` (logging one warning in those failure cases).
 */
export function readPageContext(kind: PageKind): string | undefined {
    const entry = providers.get(kind);
    if (!entry) return undefined;

    let raw: string | null | undefined;
    try {
        raw = entry.provider();
    } catch (cause) {
        warnSafely(`pageContext: provider for "${kind}" threw: ${String(cause)}`);
        return undefined;
    }

    if (raw === null || raw === undefined) return undefined;
    const sanitized = sanitizePageContextText(raw);
    if (sanitized.trim() === "") return undefined;

    const bytes = defusedPageContextByteLength(sanitized);
    if (bytes > MAX_PAGE_CONTEXT_BYTES) {
        warnSafely(
            `pageContext: provider for "${kind}" exceeded ${MAX_PAGE_CONTEXT_BYTES} bytes (${bytes} bytes)`,
        );
        return undefined;
    }

    return sanitized;
}

/**
 * Registers a page-context provider for `kind` while the component is mounted.
 * Uses a ref for `provider` so state updates do not re-register on every render.
 */
export function usePageContextProvider(kind: PageKind, provider: PageContextProvider): void {
    const providerRef = useRef(provider);
    providerRef.current = provider;

    useEffect(() => {
        const handle = registerPageContextProvider(kind, () => providerRef.current());
        return () => {
            unregisterPageContextProvider(handle);
        };
    }, [kind]);
}

/** Test seam: clears all registered page-context providers between unit tests. */
export function clearPageContextRegistryForTests(): void {
    providers.clear();
}
