/**
 * The open editors of an import's review (notes and annotated games), by the proposal they
 * belong to. They live with the run, so a save sees text the player has not taken with "Done".
 */
export type ReviewEdits<Edit> = ReadonlyMap<number, Edit>;

/** `edits` with the editor of `id` set to `edit`. */
export function withEdit<Edit>(
    edits: ReviewEdits<Edit>,
    id: number,
    edit: Edit,
): ReviewEdits<Edit> {
    return new Map(edits).set(id, edit);
}

/** `edits` with the editor of `id` closed. */
export function withoutEdit<Edit>(edits: ReviewEdits<Edit>, id: number): ReviewEdits<Edit> {
    const next = new Map(edits);
    next.delete(id);
    return next;
}

/** The run with every open editor taken, or the first proposal whose editor breaks a bound. */
export type TakenEdits<Run> = { run: Run } | { refused: number };

/**
 * The one rule of both reviews for a save beside open editors: each editor of `saved` (the
 * proposals switched on) is taken as its "Done" takes it, and one that breaks a bound holds the
 * save. `finish` is that "Done"; it answers `null` for such an editor.
 */
export function takeOpenEdits<Run extends { edits: ReviewEdits<unknown> }>(
    run: Run,
    saved: readonly number[],
    finish: (run: Run, id: number) => Run | null,
): TakenEdits<Run> {
    let current = run;
    for (const id of saved) {
        if (!current.edits.has(id)) continue;
        const next = finish(current, id);
        if (!next) return { refused: id };
        current = next;
    }
    return { run: current };
}
