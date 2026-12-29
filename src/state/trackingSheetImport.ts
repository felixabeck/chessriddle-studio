import type {
    CoachError,
    GameNotesImportResult,
    NotebookError,
    SaveGameNoteInput,
    TrackingSheetEntry,
    TrackingSheetPart,
} from "@/bindings";
import { batchFailure, itemErrors } from "@/utils/coach/batchRuns";
import { mergeNotes, resolveProposal } from "@/utils/coach/gameNoteProposal";
import type { ImportPart } from "@/utils/coach/importParts";
import {
    type GameNoteMainlineMoveOption,
    type GameNoteTakeawayDraft,
    validateGameNoteDraft,
} from "@/utils/coach/notebook";
import type {
    SheetChoice,
    SheetGame,
    SheetItemMatch,
    StoredNote,
} from "@/utils/coach/trackingSheet";

/** Notes one save call stores at most (`MAX_GAME_NOTES_PER_SAVE` natively). */
const MAX_SHEET_NOTES_PER_SAVE = 200;

/**
 * Failures that belong to one part: the part is listed as not read and the run goes on until
 * three follow each other. Every other code stops the reading at once.
 */
export const PER_PART_ERRORS: ReadonlySet<CoachError> = itemErrors("proposalsUnreadable");

/** One takeaway as the review shows and edits it. */
export type SheetTakeaway = {
    localId: string;
    /** Its place among the entry's takeaways. */
    source: number;
    /** The main-line move it belongs to, or `null` for the whole game. */
    move: GameNoteMainlineMoveOption | null;
    text: string;
};

/** One entry of the sheet in the review: its match, and the note it proposes. */
export type SheetItem = {
    /** The entry's place in `run.entries`. */
    entry: number;
    match: Exclude<SheetItemMatch, { kind: "choose" }> | { kind: "choose" };
    /**
     * The games offered when several fit, kept after a pick so that it can be changed until the
     * item is saved, and the id of the picked row; `null` when the player had nothing to choose.
     */
    choice: (SheetChoice & { pickedRow: number | null }) | null;
    /** The takeaways (`source`) the player left when they changed the pick; `null` for all. */
    keptTakeaways: ReadonlySet<number> | null;
    /** The switch "import"; only a matched game can be switched on. */
    include: boolean;
    conclusion: string;
    takeaways: SheetTakeaway[];
    /** Stored by an earlier save call of this review. */
    saved: boolean;
    /**
     * A chosen candidate is being loaded, its game could not be opened, or the notebook could not
     * say whether it has a note (with the notebook's code).
     */
    choosing:
        | { status: "loading" }
        | { status: "failed" }
        | { status: "notesFailed"; error: NotebookError }
        | null;
};

export type SheetRunStop =
    | { kind: "stopped" }
    | { kind: "failuresInARow"; error: CoachError }
    | { kind: "error"; error: CoachError };

/**
 * One run from the button that names the provider to the save. Parts are read one after another;
 * the entries they answer are then matched to the player's games and become the review.
 */
export type SheetRun = {
    parts: ImportPart[];
    /** The parts still to read, in the document's order; the first is read now. */
    queue: number[];
    stage: "reading" | "matching" | "review";
    /**
     * Every entry read so far, in the order the answers came. An item names its entry by its
     * place here, so entries are only ever appended; the review orders items by part instead.
     */
    entries: { part: number; entry: TrackingSheetEntry }[];
    /** Entries beyond a part's bound, which the model's answers dropped. */
    dropped: number;
    /** Entries left out because they name no opponent or could not be used. */
    unusable: number;
    notRead: { part: number; error: CoachError }[];
    failuresInARow: number;
    stop: SheetRunStop | null;
    items: SheetItem[];
};

export function startSheetRun(parts: ImportPart[]): SheetRun {
    return {
        parts,
        queue: parts.map((_, index) => index),
        stage: parts.length === 0 ? "review" : "reading",
        entries: [],
        dropped: 0,
        unusable: 0,
        notRead: [],
        failuresInARow: 0,
        stop: null,
        items: [],
    };
}

function afterPart(run: SheetRun): SheetRun {
    const queue = run.queue.slice(1);
    return { ...run, queue, stage: queue.length === 0 ? "matching" : "reading" };
}

/** Part `part`'s answer; an answer for any other part than the one read changes nothing. */
export function sheetPartAnswered(
    run: SheetRun,
    part: number,
    answer: TrackingSheetPart,
): SheetRun {
    if (run.stage !== "reading" || run.queue[0] !== part) return run;
    const entries = [...run.entries, ...answer.entries.map((entry) => ({ part, entry }))];
    return afterPart({
        ...run,
        entries,
        dropped: run.dropped + answer.dropped,
        unusable: run.unusable + answer.unusable,
        failuresInARow: 0,
    });
}

/**
 * Part `part` failed with `error`: a failure of that part lists it as not read and the run goes
 * on, until three follow each other; any other code stops the reading at once. Either stop goes
 * on to the matching of what was read.
 */
export function sheetPartFailed(run: SheetRun, part: number, error: CoachError): SheetRun {
    if (run.stage !== "reading" || run.queue[0] !== part) return run;
    const failure = batchFailure(error, PER_PART_ERRORS, run.failuresInARow);
    if (failure.outcome === "error") {
        return { ...run, stage: "matching", stop: { kind: "error", error } };
    }
    const failed = {
        ...run,
        notRead: [...run.notRead, { part, error }],
        failuresInARow: failure.failuresInARow,
    };
    if (failure.outcome === "failuresInARow") {
        return {
            ...failed,
            queue: run.queue.slice(1),
            stage: "matching",
            stop: { kind: "failuresInARow", error },
        };
    }
    return afterPart(failed);
}

/** "Stop": no further part is asked for; what was read is matched. */
export function stopSheetRun(run: SheetRun): SheetRun {
    if (run.stage !== "reading") return run;
    return { ...run, stage: "matching", stop: { kind: "stopped" } };
}

/** The parts the review can read again: those that failed and those a stop left unread. */
export function partsToReadAgain(run: SheetRun): number[] {
    if (run.stage !== "review") return [];
    return [...new Set([...run.notRead.map((item) => item.part), ...run.queue])].sort(
        (a, b) => a - b,
    );
}

/** "Read these parts again": exactly the parts not read so far are read; the review is kept. */
export function readPartsAgain(run: SheetRun): SheetRun {
    const queue = partsToReadAgain(run);
    if (queue.length === 0) return run;
    return { ...run, queue, notRead: [], failuresInARow: 0, stop: null, stage: "reading" };
}

/** The entries the matching has not made review items of yet. */
export function unmatchedEntries(run: SheetRun): number[] {
    const done = new Set(run.items.map((item) => item.entry));
    return run.entries.flatMap((_, index) => (done.has(index) ? [] : [index]));
}

let takeawayIds = 0;
function newTakeawayId(): string {
    takeawayIds += 1;
    return `sheet-import-takeaway-${takeawayIds}`;
}

/** An entry's words laid onto its game's main line (a move the line lacks: the whole game). */
function draftFor(
    entry: TrackingSheetEntry,
    game: SheetGame,
): Pick<SheetItem, "conclusion" | "takeaways"> {
    const resolved = resolveProposal(entry, game.snapshot.startFen, game.snapshot.mainlineMoves);
    return {
        conclusion: resolved.conclusion,
        takeaways: resolved.takeaways.map((takeaway, source) => ({
            localId: newTakeawayId(),
            source,
            move: takeaway.move,
            text: takeaway.text,
        })),
    };
}

function itemFor(run: SheetRun, entry: number, match: SheetItemMatch): SheetItem {
    const sheetEntry = run.entries[entry].entry;
    const draft =
        match.kind === "matched"
            ? draftFor(sheetEntry, match.game)
            : { conclusion: sheetEntry.conclusion, takeaways: [] };
    return {
        entry,
        match: match.kind === "choose" ? { kind: "choose" } : match,
        choice:
            match.kind === "choose"
                ? { candidates: match.candidates, more: match.more, pickedRow: null }
                : null,
        keptTakeaways: null,
        include: match.kind === "matched",
        ...draft,
        saved: false,
        choosing: null,
    };
}

/** The matching's answer for `entries` (in that order): they become review items. */
export function sheetMatched(
    run: SheetRun,
    entries: number[],
    matches: SheetItemMatch[],
): SheetRun {
    if (run.stage !== "matching" || entries.length !== matches.length) return run;
    const items = [
        ...run.items,
        ...entries.map((entry, index) => itemFor(run, entry, matches[index])),
    ];
    // The sheet's order: by part, then by the entry's place within its part.
    items.sort(
        (a, b) => run.entries[a.entry].part - run.entries[b.entry].part || a.entry - b.entry,
    );
    return { ...run, items, stage: "review" };
}

/**
 * The player picked the game in row `row` for entry `entry`; it is loading. An earlier pick is
 * given up at once, so nothing is saved to it; what the player changed in the text stays.
 */
export function sheetCandidateChosen(run: SheetRun, entry: number, row: number): SheetRun {
    return {
        ...run,
        items: run.items.map((item): SheetItem => {
            if (item.entry !== entry || !item.choice || item.saved) return item;
            if (item.choosing?.status === "loading") return item;
            return {
                ...item,
                match: { kind: "choose" },
                choice: { ...item.choice, pickedRow: row },
                keptTakeaways:
                    item.match.kind === "matched"
                        ? new Set(item.takeaways.map((takeaway) => takeaway.source))
                        : item.keptTakeaways,
                takeaways: [],
                include: false,
                choosing: { status: "loading" },
            };
        }),
    };
}

/**
 * The game in row `row` loaded (or failed to): the item becomes a matched game or keeps its choice.
 * An answer for any other row than the picked one changes nothing.
 */
export function sheetCandidateLoaded(
    run: SheetRun,
    entry: number,
    row: number,
    loaded:
        | { game: SheetGame; existing: StoredNote | null }
        | { notesFailed: NotebookError }
        | null,
): SheetRun {
    return {
        ...run,
        items: run.items.map((item): SheetItem => {
            if (item.entry !== entry || item.choosing?.status !== "loading") return item;
            if (item.choice?.pickedRow !== row) return item;
            if (!loaded || "notesFailed" in loaded) {
                return {
                    ...item,
                    // The same game can be picked again.
                    choice: { ...item.choice, pickedRow: null },
                    choosing: loaded
                        ? { status: "notesFailed", error: loaded.notesFailed }
                        : { status: "failed" },
                };
            }
            const takeaways = draftFor(run.entries[entry].entry, loaded.game).takeaways.filter(
                (takeaway) => item.keptTakeaways?.has(takeaway.source) ?? true,
            );
            return {
                ...item,
                match: { kind: "matched", ...loaded },
                takeaways,
                include: item.conclusion.trim() !== "" || takeaways.length > 0,
                choosing: null,
            };
        }),
    };
}

/** Changes one item (the review's editor or its switch); an emptied item is switched off. */
export function updateSheetItem(
    run: SheetRun,
    entry: number,
    patch: Partial<Pick<SheetItem, "include" | "conclusion" | "takeaways">>,
): SheetRun {
    return {
        ...run,
        items: run.items.map((item) => {
            if (item.entry !== entry || item.match.kind !== "matched" || item.saved) return item;
            const next = { ...item, ...patch };
            const empty = next.conclusion.trim() === "" && next.takeaways.length === 0;
            return empty ? { ...next, include: false } : next;
        }),
    };
}

/** What a merge reads and writes of a takeaway (`mergeNotes`). */
type MergeTakeaway = {
    text: string;
    categoryId: string | null;
    movesBefore: number | null;
    move: GameNoteMainlineMoveOption | null;
};

/** `takeaways` as the merge sees them, the item's own taking no kind of mistake. */
function asMerge(takeaways: readonly SheetTakeaway[]): MergeTakeaway[] {
    return takeaways.map((takeaway) => ({
        text: takeaway.text,
        categoryId: null,
        movesBefore: takeaway.move?.movesBefore ?? null,
        move: takeaway.move,
    }));
}

/** `draft` laid under a stored note, as the notebook merges it. */
function underStored(
    stored: StoredNote,
    draft: { conclusion: string; takeaways: MergeTakeaway[] },
) {
    return mergeNotes<MergeTakeaway>(
        {
            conclusion: stored.conclusion,
            takeaways: stored.takeaways.map((takeaway) => ({
                text: takeaway.text,
                categoryId: takeaway.categoryId,
                movesBefore: takeaway.movesBefore,
                move: null,
            })),
        },
        draft,
    );
}

/**
 * How the note of a matched item will read once saved (display only): its content laid under
 * the stored note, or the item's own content for a game without one.
 */
export function previewOf(item: SheetItem) {
    if (item.match.kind !== "matched" || !item.match.existing) return null;
    return underStored(item.match.existing, {
        conclusion: item.conclusion,
        takeaways: asMerge(item.takeaways),
    });
}

/** The items of one game that a save stores together, joined in the sheet's order. */
type JoinedItems = {
    entries: number[];
    game: SheetGame;
    existing: StoredNote | null;
    conclusion: string;
    takeaways: MergeTakeaway[];
    /** Some of the later items' text did not fit below the first's. */
    cut: boolean;
};

/** Those of `items` switched on and not yet saved, joined per game (the same analysis key). */
function joinedByGame(items: readonly SheetItem[]): JoinedItems[] {
    const groups = new Map<string, JoinedItems>();
    for (const item of items) {
        if (!item.include || item.saved || item.match.kind !== "matched") continue;
        const { game, existing } = item.match;
        const key = game.snapshot.analysisKey;
        const own = { conclusion: item.conclusion, takeaways: asMerge(item.takeaways) };
        const group = groups.get(key);
        if (!group) {
            groups.set(key, { entries: [item.entry], game, existing, cut: false, ...own });
            continue;
        }
        const joined = mergeNotes(group, own);
        groups.set(key, {
            ...group,
            entries: [...group.entries, item.entry],
            conclusion: joined.conclusion,
            takeaways: joined.takeaways,
            cut: group.cut || joined.cut,
        });
    }
    return [...groups.values()];
}

/**
 * The entries whose game's note cannot hold all of their text once saved: a note has bounds, and
 * what goes beyond them is left out.
 */
export function entriesCutOnSave(run: SheetRun): ReadonlySet<number> {
    const cut = joinedByGame(run.items).filter(
        (group) => group.cut || (group.existing !== null && underStored(group.existing, group).cut),
    );
    return new Set(cut.flatMap((group) => group.entries));
}

/** One note a save sends, with the items it holds. */
export type SheetSaveGroup = { entries: number[]; payload: SaveGameNoteInput };

/**
 * The items switched on and not yet saved, joined per game (the same analysis key, in the
 * sheet's order) into one note each, checked as the board checks a note; `null` when one of them
 * does not pass. Only the reviewed content of the sheet is sent, never the stored note: the
 * notebook merges it into the note as stored at that moment.
 */
export function sheetNotesToSave(run: SheetRun): SheetSaveGroup[] | null {
    const out: SheetSaveGroup[] = [];
    for (const group of joinedByGame(run.items)) {
        const { mainlineMoves: _moves, ...snapshot } = group.game.snapshot;
        const takeaways: GameNoteTakeawayDraft[] = group.takeaways.map((takeaway, index) => ({
            localId: `sheet-save-${index}`,
            movesBefore: takeaway.move?.movesBefore ?? null,
            positionFen: takeaway.move?.positionFen ?? null,
            moveSan: takeaway.move?.moveSan ?? null,
            moveLabel: takeaway.move?.moveLabel ?? null,
            categoryId: null,
            text: takeaway.text,
        }));
        const { payload } = validateGameNoteDraft({
            snapshot,
            conclusion: group.conclusion,
            principleMarks: [],
            takeaways,
            validCategoryIds: new Set(),
        });
        if (!payload) return null;
        out.push({ entries: group.entries, payload });
    }
    return out;
}

/**
 * The items of a successful save call are stored: switched off and marked saved. The other items
 * of their games, also one matched while the call ran, now meet the note as this call left it.
 */
export function sheetItemsSaved(run: SheetRun, entries: readonly number[]): SheetRun {
    const saved = new Set(entries);
    const notes = new Map<string, StoredNote>();
    for (const group of joinedByGame(run.items.filter((item) => saved.has(item.entry)))) {
        const note = group.existing ? underStored(group.existing, group) : group;
        notes.set(group.game.snapshot.analysisKey, {
            conclusion: note.conclusion,
            takeaways: note.takeaways,
        });
    }
    return {
        ...run,
        items: run.items.map((item) => {
            if (saved.has(item.entry)) return { ...item, include: false, saved: true };
            if (item.saved || item.match.kind !== "matched") return item;
            const existing = notes.get(item.match.game.snapshot.analysisKey);
            return existing ? { ...item, match: { ...item.match, existing } } : item;
        }),
    };
}

/** How many notes a save stores: one per game among the items switched on and not yet saved. */
export function sheetNotesToSaveCount(run: SheetRun): number {
    const keys = new Set<string>();
    for (const item of run.items) {
        if (item.include && !item.saved && item.match.kind === "matched") {
            keys.add(item.match.game.snapshot.analysisKey);
        }
    }
    return keys.size;
}

export type SheetSaveOutcome =
    | { status: "done" }
    /** A call failed; the calls before it are stored and were reported. */
    | { status: "failed"; error: unknown };

/**
 * Stores `groups` in calls of at most `perCall` notes, each one transaction: after a successful
 * call `onCall` reports the entries it stored, for `sheetItemsSaved` on the run as it is then, and
 * the counts so far; the first failing call ends the save with what was stored before it. A retry
 * then sends only the items still switched on.
 */
export async function saveSheetGroups(
    groups: readonly SheetSaveGroup[],
    total: GameNotesImportResult,
    save: (notes: SaveGameNoteInput[]) => Promise<GameNotesImportResult>,
    onCall: (entries: number[], total: GameNotesImportResult) => void,
    perCall = MAX_SHEET_NOTES_PER_SAVE,
): Promise<SheetSaveOutcome> {
    let sum = total;
    for (let start = 0; start < groups.length; start += perCall) {
        const chunk = groups.slice(start, start + perCall);
        try {
            const result = await save(chunk.map((group) => group.payload));
            sum = {
                created: sum.created + result.created,
                merged: sum.merged + result.merged,
                unchanged: sum.unchanged + result.unchanged,
            };
        } catch (error) {
            return { status: "failed", error };
        }
        onCall(
            chunk.flatMap((group) => group.entries),
            sum,
        );
    }
    return { status: "done" };
}

/** Whether closing the review loses something: notes to save, a game to choose, parts to read. */
export function sheetReviewUnfinished(run: SheetRun): boolean {
    return (
        partsToReadAgain(run).length > 0 ||
        run.items.some((item) => item.match.kind === "choose" || (item.include && !item.saved))
    );
}
