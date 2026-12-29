import { useAtomValue, useStore } from "jotai";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { TrainingTask } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { isCommentTooLong } from "@/utils/coach/calendar";
import {
    coachNotebookRevisionAtom,
    coachTaskCommentEditsAtom,
    type TaskCommentEdit,
    withTaskCommentEdit,
} from "./coachPageState";
import { isEditConflict } from "./editBase";
import { saveUnsavedText } from "./unsavedText";

/**
 * Nothing of the player's would be lost: the text is the stored one, or the one the field opened with
 * and no save of it was refused.
 */
function hasNothingToSave(edit: TaskCommentEdit, stored: string): boolean {
    return edit.text === stored || (edit.text === edit.openedText && !edit.conflict);
}

/**
 * The comment field of one task. It is open while the window holds an edit of the task
 * (`coachTaskCommentEditsAtom`), so leaving the day or the section keeps text the store does not
 * have (f-20261229-54), and an answer that arrives after that still updates it. A save carries the
 * stamp the text started from (f-20261211-10): a Coach addition stored after that is refused, not
 * replaced, and the next save after a refusal replaces it on purpose.
 */
export function useTaskCommentEdit({
    task,
    onStored,
    onChanged,
    onError,
}: {
    task: TrainingTask;
    onStored: (task: TrainingTask) => void;
    onChanged: () => void;
    onError: (cause: unknown) => void;
}): {
    /** The open field's edit, `null` while the comment is only shown. */
    edit: TaskCommentEdit | null;
    /** The edit was left unsaved on an earlier visit. */
    restored: boolean;
    open: () => void;
    change: (text: string) => void;
    discard: () => void;
    save: () => Promise<void>;
} {
    const { id, comment, updatedAt } = task;
    const atoms = useStore();
    const edit = useAtomValue(coachTaskCommentEditsAtom)[id] ?? null;
    const [restored, setRestored] = useState(edit !== null);
    const mountedRef = useRef(true);
    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const currentEdit = useCallback(
        () => atoms.get(coachTaskCommentEditsAtom)[id] ?? null,
        [atoms, id],
    );
    const setEdit = useCallback(
        (next: TaskCommentEdit | null) =>
            atoms.set(coachTaskCommentEditsAtom, (edits) => withTaskCommentEdit(edits, id, next)),
        [atoms, id],
    );

    // Coming back finds the field closed when nothing in it was the player's. Only then: a field
    // just opened holds the stored text too.
    const commentOnReturnRef = useRef(comment);
    useLayoutEffect(() => {
        const left = currentEdit();
        if (left && left.saving === null && hasNothingToSave(left, commentOnReturnRef.current)) {
            setEdit(null);
        }
    }, [currentEdit, setEdit]);

    const open = () => {
        setRestored(false);
        setEdit({
            text: comment,
            openedText: comment,
            base: updatedAt,
            conflict: false,
            error: null,
            saving: null,
        });
    };

    const change = (text: string) => {
        const current = currentEdit();
        if (current) setEdit({ ...current, text });
    };

    const save = async () => {
        const sent = currentEdit();
        if (!sent || sent.saving) return;
        if (hasNothingToSave(sent, comment)) {
            setEdit(null);
            return;
        }
        // Over the limit nothing is sent: the text stays and the field says why.
        if (isCommentTooLong(sent.text)) return;
        /** A calendar opened since then may have read the task, or the store, before this answer. */
        const readAgainIfLeft = () => {
            if (!mountedRef.current) atoms.set(coachNotebookRevisionAtom, (n) => n + 1);
        };
        await saveUnsavedText({
            edit: sent,
            text: sent.text,
            current: currentEdit,
            set: setEdit,
            send: (text, base) => tauri.notebookSetTaskComment(id, text, base),
            onStored: (stored, own) => {
                // Also when the row is gone: the days read ahead keep the comment for coming back.
                onStored(stored);
                if (own) setEdit(null);
                readAgainIfLeft();
            },
            onFailed: (cause) => {
                onError(cause);
                // Reload, so the row (and Escape) shows the comment as stored now.
                if (isEditConflict(notebookErrorCode(cause))) onChanged();
                readAgainIfLeft();
            },
        });
    };

    return { edit, restored, open, change, discard: () => setEdit(null), save };
}
