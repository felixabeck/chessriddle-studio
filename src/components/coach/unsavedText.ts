import type { EditBase, NotebookError } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { registerExitDrain } from "@/state/quitGate";
import { editBaseOf, isEditConflict } from "./editBase";

/**
 * Text the player typed into a field that saves by itself, as long as the store does not have it.
 * It lives in a window atom, so it survives leaving the field's section (f-20261229-17,
 * f-20261229-54).
 */
export type UnsavedText = {
    text: string;
    /** The stored `updatedAt` the text was typed on, `null` where nothing was stored. */
    base: number | null;
    /** The store refused the text over a newer change; the next save replaces that change. */
    conflict: boolean;
    /** Why the last save failed, other than over such a change. */
    error: NotebookError | null;
    /** The newest save on its way, with what it sent; only its own answer may change the edit. */
    saving: { readonly text: string } | null;
};

/** Saves of typed text whose answer is still out. */
const runningSaves = new Set<Promise<void>>();
// Studio waits for them before it ends: the process would otherwise stop with the save on its way.
registerExitDrain(() => Promise.all(runningSaves).then(() => undefined));

/** Lets the end of Studio wait for `save` (bounded by the quit gate), and hands it back. */
export function finishBeforeExit<T>(save: Promise<T>): Promise<T> {
    const settled = save.then(
        () => undefined,
        () => undefined,
    );
    runningSaves.add(settled);
    void settled.then(() => runningSaves.delete(settled));
    return save;
}

/** `edits` with `edit` as the newest under `key`, or without `key` for `null`. */
export function withUnsavedText<E extends UnsavedText>(
    edits: Readonly<Partial<Record<string, E>>>,
    key: string,
    edit: E | null,
): Partial<Record<string, E>> {
    const { [key]: _replaced, ...rest } = edits;
    return edit ? { ...rest, [key]: edit } : rest;
}

/**
 * Sends `text` of `edit` once and records in the edit how it went. `current` and `set` reach the
 * window's edit, not the field's: the answer may come after the player left. `onStored` and
 * `onFailed` get the edit the answer belongs to, `null` when a newer save or a deletion took it over.
 */
export async function saveUnsavedText<E extends UnsavedText, Stored>({
    edit,
    text,
    current,
    set,
    send,
    onStored,
    onFailed,
}: {
    edit: E;
    text: string;
    current: () => E | null;
    set: (edit: E) => void;
    send: (text: string, base: EditBase) => Promise<Stored>;
    onStored: (stored: Stored, own: E | null) => void;
    onFailed: (cause: unknown, own: E | null) => void;
}): Promise<void> {
    const saving = { text };
    set({ ...edit, error: null, saving });
    const ownEdit = () => {
        const now = current();
        return now?.saving === saving ? now : null;
    };
    let stored: Stored;
    try {
        stored = await finishBeforeExit(send(text, editBaseOf(edit.base, edit.conflict)));
    } catch (cause) {
        const code = notebookErrorCode(cause);
        const refused = isEditConflict(code);
        const own = ownEdit();
        if (own) {
            set({
                ...own,
                saving: null,
                conflict: own.conflict || refused,
                error: refused || code === "cancelled" ? null : code,
            });
        }
        onFailed(cause, own);
        return;
    }
    onStored(stored, ownEdit());
}
