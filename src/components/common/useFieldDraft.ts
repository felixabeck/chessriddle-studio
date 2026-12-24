import { useState } from "react";

/**
 * The text of a field while it is being edited, kept apart from the stored value it shows, so an
 * unfinished entry is neither rewritten nor lost under the player's hands. `stored` is the stored
 * value as the field shows it. The draft ends when the field is left (`end`), when another
 * document is shown, and when the stored value changes from elsewhere (undo, a suggestion).
 */
export function useFieldDraft(stored: string, documentId: number | string) {
    const [draft, setDraft] = useState<{
        text: string;
        stored: string;
        documentId: number | string;
    } | null>(null);
    const current =
        draft !== null && draft.stored === stored && draft.documentId === documentId ? draft : null;
    if (draft !== current) setDraft(null);

    return {
        text: current?.text ?? stored,
        /** The typed text, or `null` while nothing is being edited. */
        draft: current?.text ?? null,
        /** Keeps `text`; `nextStored` is what the field would show for the value stored with it. */
        type: (text: string, nextStored: string = stored) =>
            setDraft({ text, stored: nextStored, documentId }),
        end: () => setDraft(null),
    };
}
