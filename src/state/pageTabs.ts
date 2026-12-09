import { atom, type Getter, type Setter } from "jotai";
import { z } from "zod";
import type { DatabaseHandle } from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { databaseHandleSchema } from "@/utils/pathCapabilities";
import { reportPersistError } from "./persistError";
import { storageErrorCause } from "./storageError";
import { decodeCompressedOrJson, serializeStorageValue } from "./store/debouncedStorage";
import { reportPreferenceStorageFailure } from "./utils";

/** App pages that open as closable tabs at the front of the navigation row. */
export const PAGE_TABS = ["accounts", "engines", "settings", "guide"] as const;
export type PageTab = (typeof PAGE_TABS)[number];

/**
 * Its own sessionStorage key, so page tabs and database tabs share the board tabs' storage and
 * lifetime; the workspace session mirrors it to the native `page-tabs` leaf (d-20261125-14).
 */
export const PAGE_TABS_STORAGE_KEY = "pageTabs";

/**
 * At most this many database tabs are open. A record holds a bounded view (search strings capped
 * at 200 characters), so the whole value stays a few tens of KB.
 */
export const MAX_DATABASE_TABS = 20;

/**
 * One open database tab: its id, the database it shows and its stored view. The view is opaque
 * here; `createDatabaseViewStore` validates it on hydration.
 */
export type DatabaseTabRecord = { id: string; database: DatabaseHandle; view?: unknown };

/** Everything stored under `pageTabs`: open pages, then open database tabs, in opening order. */
export type PageTabsValue = { pages: PageTab[]; databases: DatabaseTabRecord[] };

const EMPTY_VALUE: PageTabsValue = { pages: [], databases: [] };

// At most one entry per page, so the list is bounded by PAGE_TABS.length.
const pagesSchema = z
    .array(z.enum(PAGE_TABS))
    .max(PAGE_TABS.length)
    .refine((pages) => new Set(pages).size === pages.length);

const recordSchema = z.object({
    id: z.string().uuid(),
    database: databaseHandleSchema,
    view: z.unknown().optional(),
});

function parseRecords(value: unknown): DatabaseTabRecord[] {
    if (!Array.isArray(value)) return [];
    const records: DatabaseTabRecord[] = [];
    const ids = new Set<string>();
    let dropped = 0;
    for (const candidate of value) {
        const parsed = recordSchema.safeParse(candidate);
        if (!parsed.success || ids.has(parsed.data.id) || records.length >= MAX_DATABASE_TABS) {
            dropped += 1;
            continue;
        }
        ids.add(parsed.data.id);
        records.push(parsed.data);
    }
    if (dropped > 0) warnSafely(`Dropped ${dropped} unreadable or surplus stored database tab(s)`);
    return records;
}

/**
 * Reads a stored value: an older list of page ids, or `{ pages, databases }`. Each part falls back
 * on its own, and each unreadable, duplicate or surplus database tab is dropped (logged), so a
 * restored value never exceeds `MAX_DATABASE_TABS`.
 */
export function parsePageTabsValue(stored: unknown): PageTabsValue {
    if (Array.isArray(stored)) {
        const pages = pagesSchema.safeParse(stored);
        return { pages: pages.success ? pages.data : [], databases: [] };
    }
    if (!stored || typeof stored !== "object") return EMPTY_VALUE;
    const value = stored as Record<string, unknown>;
    const pages = pagesSchema.safeParse(value.pages);
    return { pages: pages.success ? pages.data : [], databases: parseRecords(value.databases) };
}

/** Absent, corrupt or older-shape values fall back to no open page or database tabs. */
export function readPageTabsValue(storage: Pick<Storage, "getItem">): PageTabsValue {
    let stored: string | null;
    try {
        stored = storage.getItem(PAGE_TABS_STORAGE_KEY);
    } catch (error) {
        reportPreferenceStorageFailure("read", error);
        return EMPTY_VALUE;
    }
    return parsePageTabsValue(decodeCompressedOrJson(stored));
}

/** The open page ids of the stored value. */
export function readPageTabs(storage: Pick<Storage, "getItem">): PageTab[] {
    return readPageTabsValue(storage).pages;
}

const publishedValueAtom = atom<PageTabsValue | null>(null);

/**
 * The whole stored value. The only owner of the `pageTabs` key: every change is a read-modify-write
 * of this value through `commitPageTabs`, so the workspace-session mirror (which subscribes here)
 * sees page, database-tab and view changes alike.
 */
export const pageTabsValueAtom = atom(
    (get) => get(publishedValueAtom) ?? readPageTabsValue(sessionStorage),
);

/**
 * How a refused write behaves. `refuse`: nothing is published and the commit returns false (a
 * database tab's view or its opening, d-20261028-01). `failOpen`: the change is published for this
 * session and the failure reported (page tabs, closes, retargets, d-20261121-02); the next
 * successful write stores the whole value, so nothing is lost by it.
 */
export type CommitMode = "refuse" | "failOpen";

/** Applies `update` to the stored value; returns whether the change was published. */
export function commitPageTabs(
    get: Getter,
    set: Setter,
    update: (value: PageTabsValue) => PageTabsValue,
    mode: CommitMode,
): boolean {
    const previous = get(pageTabsValueAtom);
    const next = update(previous);
    if (next === previous) return true;
    try {
        sessionStorage.setItem(PAGE_TABS_STORAGE_KEY, serializeStorageValue(next));
    } catch (cause) {
        if (mode === "refuse") {
            reportPersistError(new Error(storageErrorCause(cause), { cause }));
            return false;
        }
        reportPreferenceStorageFailure("save", cause);
    }
    set(publishedValueAtom, next);
    return true;
}

/** A write of the stored value, for callers outside React. */
export const commitPageTabsAtom = atom(
    null,
    (get, set, update: (value: PageTabsValue) => PageTabsValue, mode: CommitMode): boolean =>
        commitPageTabs(get, set, update, mode),
);

/** Open page tabs in the order they were opened. */
export const pageTabsAtom = atom(
    (get) => get(pageTabsValueAtom).pages,
    (get, set, update: (pages: PageTab[]) => PageTab[]) => {
        commitPageTabs(
            get,
            set,
            (value) => {
                const pages = update(value.pages);
                return pages === value.pages ? value : { ...value, pages };
            },
            "failOpen",
        );
    },
);

/** Open database tab records in the order they were opened. */
export const databaseTabsAtom = atom((get) => get(pageTabsValueAtom).databases);
