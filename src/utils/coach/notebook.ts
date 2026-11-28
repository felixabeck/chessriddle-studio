import type { NotebookEntry } from "@/bindings";

export const NOTEBOOK_MAX_TITLE_CHARS = 200;
export const NOTEBOOK_MAX_BODY_BYTES = 16 * 1024;
export const NOTEBOOK_MAX_GROUP_CHARS = 64;
export const NOTEBOOK_MAX_SOURCE_CHARS = 200;
export const NOTEBOOK_MAX_FOCUS_PRINCIPLES = 5;
export const NOTEBOOK_RECOMMENDED_FOCUS_PRINCIPLES = 3;
export const NOTEBOOK_PAGE_SIZE = 200;
/** Mirrors `MAX_SEARCH_CHARS` in `src-tauri/src/coach/notebook.rs`. */
export const NOTEBOOK_MAX_SEARCH_CHARS = 200;

export type NotebookSearchError = "searchTooLong" | "searchInvalid";

/**
 * Validates a notebook search query against native bounds (`MAX_SEARCH_CHARS` and no NUL) before
 * sending it to `notebook_list_entries`.
 */
export function validateNotebookSearch(value: string): NotebookSearchError | null {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    if (charCount(trimmed) > NOTEBOOK_MAX_SEARCH_CHARS) return "searchTooLong";
    if (trimmed.includes("\0")) return "searchInvalid";
    return null;
}

export type NotebookDraft = {
    title: string;
    body: string;
    group: string;
    source: string;
};

export type NotebookFieldError =
    | "titleRequired"
    | "titleTooLong"
    | "titleControlChars"
    | "bodyTooLarge"
    | "bodyControlChars"
    | "groupTooLong"
    | "groupControlChars"
    | "sourceTooLong"
    | "sourceControlChars";

export type NotebookDraftErrors = {
    title?: NotebookFieldError;
    body?: NotebookFieldError;
    group?: NotebookFieldError;
    source?: NotebookFieldError;
};

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
    return utf8Encoder.encode(value).length;
}

export function charCount(value: string): number {
    let count = 0;
    for (const _ of value) {
        count += 1;
    }
    return count;
}

function hasControlChars(value: string): boolean {
    for (const ch of value) {
        const code = ch.codePointAt(0) ?? 0;
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
            return true;
        }
    }
    return false;
}

/**
 * Validates a notebook entry draft against all N1 bounds before sending it to the native store.
 */
export function validateNotebookDraft(draft: NotebookDraft): NotebookDraftErrors {
    const errors: NotebookDraftErrors = {};

    const trimmedTitle = draft.title.trim();
    if (trimmedTitle.length === 0) {
        errors.title = "titleRequired";
    } else if (charCount(trimmedTitle) > NOTEBOOK_MAX_TITLE_CHARS) {
        errors.title = "titleTooLong";
    } else if (hasControlChars(trimmedTitle)) {
        errors.title = "titleControlChars";
    }

    if (utf8ByteLength(draft.body) > NOTEBOOK_MAX_BODY_BYTES) {
        errors.body = "bodyTooLarge";
    } else if (draft.body.includes("\0")) {
        errors.body = "bodyControlChars";
    }

    const trimmedGroup = draft.group.trim();
    if (trimmedGroup.length > 0) {
        if (charCount(trimmedGroup) > NOTEBOOK_MAX_GROUP_CHARS) {
            errors.group = "groupTooLong";
        } else if (hasControlChars(trimmedGroup)) {
            errors.group = "groupControlChars";
        }
    }

    const trimmedSource = draft.source.trim();
    if (trimmedSource.length > 0) {
        if (charCount(trimmedSource) > NOTEBOOK_MAX_SOURCE_CHARS) {
            errors.source = "sourceTooLong";
        } else if (hasControlChars(trimmedSource)) {
            errors.source = "sourceControlChars";
        }
    }

    return errors;
}

export function hasNotebookDraftErrors(errors: NotebookDraftErrors): boolean {
    return Boolean(errors.title || errors.body || errors.group || errors.source);
}

export type NotebookEntryGroup = {
    label: string | null;
    entries: NotebookEntry[];
};

export type GroupedNotebookEntries = {
    focused: NotebookEntry[];
    groups: NotebookEntryGroup[];
};

/**
 * Splits entries into focused principles (shown first under their own heading) and grouped cards
 * with ungrouped entries (`label === null`) first, preserving the native store's order within each
 * bucket.
 */
export function groupNotebookEntries(entries: readonly NotebookEntry[]): GroupedNotebookEntries {
    const focused: NotebookEntry[] = [];
    const ungrouped: NotebookEntry[] = [];
    const namedGroups = new Map<string, NotebookEntry[]>();

    for (const entry of entries) {
        if (entry.kind === "principle" && entry.inFocus && !entry.archived) {
            focused.push(entry);
            continue;
        }
        const label = entry.group?.trim() || null;
        if (label === null) {
            ungrouped.push(entry);
        } else {
            const bucket = namedGroups.get(label);
            if (bucket) {
                bucket.push(entry);
            } else {
                namedGroups.set(label, [entry]);
            }
        }
    }

    const groups: NotebookEntryGroup[] = [];
    if (ungrouped.length > 0) {
        groups.push({ label: null, entries: ungrouped });
    }
    for (const [label, bucket] of namedGroups) {
        groups.push({ label, entries: bucket });
    }

    return { focused, groups };
}
