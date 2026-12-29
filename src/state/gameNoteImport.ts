import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import type {
    CoachError,
    MistakeCategory,
    PersonalGameNoteProposal,
    SaveGameNoteInput,
} from "@/bindings";
import { batchFailure, itemErrors } from "@/utils/coach/batchRuns";
import {
    type HistoryCounts,
    type HistoryGame,
    type HistoryReadError,
    readGameKey,
} from "@/utils/coach/gameHistory";
import { resolveProposal } from "@/utils/coach/gameNoteProposal";
import {
    type ReviewEdits,
    type TakenEdits,
    takeOpenEdits,
    withEdit,
    withoutEdit,
} from "@/utils/coach/reviewEdits";
import { digestListSchema, withDigests } from "./digestList";
import { createZodStorage } from "./utils";
import {
    type GameNoteMainlineMoveOption,
    type GameNoteTakeawayDraft,
    validateGameNoteDraft,
} from "@/utils/coach/notebook";

/**
 * Storage key of the source of games the player last read from (step 8, R2.4): annotated games,
 * or the games a tracking sheet was matched against.
 */
export const GAME_IMPORT_LAST_SOURCE_KEY = "coach-game-import-last-source";
/** A source's identifier is a prefix and a database file name or a collection id. */
const MAX_GAME_IMPORT_SOURCE_ID_CHARS = 512;

/**
 * The source the player last read annotated games from or matched a tracking sheet against, by
 * its identifier, or `null`. The dialog
 * opens on it while it is still listed; an unknown or no longer listed value means none, and the
 * dialog falls back to the first source without rewriting the stored value.
 */
export const gameImportLastSourceAtom = atomWithStorage<string | null>(
    GAME_IMPORT_LAST_SOURCE_KEY,
    null,
    createZodStorage(z.string().max(MAX_GAME_IMPORT_SOURCE_ID_CHARS).nullable(), localStorage),
    { getOnInit: true },
);

/** The source the dialog opens on: the remembered one while listed, else the first, else none. */
export function initialGameImportSource(
    listed: readonly string[],
    remembered: string | null,
): string | null {
    if (remembered !== null && listed.includes(remembered)) return remembered;
    return listed[0] ?? null;
}

/** Storage key of the games read without a stored note; another form of `readGameKey` takes another. */
export const GAME_IMPORT_READ_GAMES_KEY = "coach-game-import-read-games-v1";
/** At most this many games are kept (about 95 KB); beyond it the oldest qualify again. */
export const MAX_READ_GAMES = 5_000;

/**
 * The games earlier runs read without storing a note (`readGameKey`s, newest last), on this
 * computer only: the model found nothing in them, or the player switched their note off. The
 * next listing leaves them out, so they are not sent and paid for again unasked.
 */
export const gameImportReadGamesAtom = atomWithStorage<string[]>(
    GAME_IMPORT_READ_GAMES_KEY,
    [],
    createZodStorage(digestListSchema(MAX_READ_GAMES), localStorage),
    { getOnInit: true },
);

/**
 * Failures that belong to one game (H2): the game is listed as not read and the run goes on.
 * Every other code says no further call can work now and stops the run at once.
 */
export const PER_GAME_ERRORS: ReadonlySet<CoachError> = itemErrors("proposalsUnreadable");

/** One takeaway of a proposal as the review shows and edits it. */
export type ReviewTakeaway = {
    localId: string;
    /** The main-line move it belongs to, or `null` for the whole game. */
    move: GameNoteMainlineMoveOption | null;
    categoryId: string | null;
    text: string;
};

/** The proposed note of one game. */
export type GameNoteProposalDraft = {
    /** The game's place in the run (newest first), from 0. */
    game: number;
    /** The switch "import". */
    include: boolean;
    conclusion: string;
    takeaways: ReviewTakeaway[];
    /** Some of the answered text is missing: it goes beyond a note's bounds. */
    shortened: boolean;
};

/** The fields of a proposal's open editor as typed. */
export type GameNoteEdit = Pick<GameNoteProposalDraft, "conclusion" | "takeaways">;

/** Why a run ended before its last game. */
export type GameRunStop =
    | { kind: "stopped" }
    | { kind: "failuresInARow"; error: CoachError }
    | { kind: "error"; error: CoachError };

/**
 * One run from the button that names the provider to the save (H2, H3). The renderer asks for
 * one game at a time; this record is the whole state between the calls.
 */
export type GameNoteRun = {
    games: HistoryGame[];
    /** What the listing looked at and left out (H1), shown below the review. */
    counts: HistoryCounts;
    lastReadError: HistoryReadError | null;
    /** The game read next, from 0. */
    next: number;
    stage: "reading" | "review";
    proposals: GameNoteProposalDraft[];
    /** The open editors of the review, by game. */
    edits: ReviewEdits<GameNoteEdit>;
    /** Games the model could not read, with the code. */
    notRead: { game: number; error: CoachError }[];
    /** Games whose comments held nothing to note. */
    nothingToNote: number[];
    failuresInARow: number;
    stop: GameRunStop | null;
};

export function startGameNoteRun(
    games: HistoryGame[],
    counts: HistoryCounts,
    lastReadError: HistoryReadError | null,
): GameNoteRun {
    return {
        games,
        counts,
        lastReadError,
        next: 0,
        stage: games.length === 0 ? "review" : "reading",
        proposals: [],
        edits: new Map(),
        notRead: [],
        nothingToNote: [],
        failuresInARow: 0,
        stop: null,
    };
}

function advance(run: GameNoteRun): GameNoteRun {
    const next = run.next + 1;
    return { ...run, next, stage: next >= run.games.length ? "review" : "reading" };
}

let takeawayIds = 0;
function newTakeawayId(): string {
    takeawayIds += 1;
    return `game-import-takeaway-${takeawayIds}`;
}

/**
 * A proposal laid onto its game with step 4's mapping: a takeaway's move number and side onto the
 * main line (a move the main line does not have makes a takeaway for the whole game), a kind of
 * mistake onto the player's categories by name without regard to case (otherwise none).
 */
export function draftFromProposal(
    game: HistoryGame,
    index: number,
    proposal: PersonalGameNoteProposal,
    categories: readonly { id: string; name: string }[],
): GameNoteProposalDraft {
    const resolved = resolveProposal(proposal, game.snapshot.startFen, game.snapshot.mainlineMoves);
    const byName = new Map(
        categories.map((category) => [category.name.toLowerCase(), category.id]),
    );
    return {
        game: index,
        include: true,
        conclusion: resolved.conclusion,
        takeaways: resolved.takeaways.map((takeaway) => ({
            localId: newTakeawayId(),
            move: takeaway.move,
            categoryId: takeaway.categoryName
                ? (byName.get(takeaway.categoryName.toLowerCase()) ?? null)
                : null,
            text: takeaway.text,
        })),
        shortened: proposal.shortened,
    };
}

/** A note with neither conclusion nor takeaway is no note. */
export function isEmptyDraft(draft: Pick<GameNoteProposalDraft, "conclusion" | "takeaways">) {
    return draft.conclusion.trim() === "" && draft.takeaways.length === 0;
}

/** The answer for game `index`; an answer for any other game than the one read changes nothing. */
export function gameNoteAnswered(
    run: GameNoteRun,
    index: number,
    proposal: PersonalGameNoteProposal,
    categories: readonly { id: string; name: string }[],
): GameNoteRun {
    if (run.stage !== "reading" || index !== run.next) return run;
    const draft = draftFromProposal(run.games[index], index, proposal, categories);
    const read = { ...run, failuresInARow: 0 };
    if (isEmptyDraft(draft)) {
        return advance({ ...read, nothingToNote: [...run.nothingToNote, index] });
    }
    return advance({ ...read, proposals: [...run.proposals, draft] });
}

/**
 * Game `index` failed with `error`: a failure of that game lists it as not read and the run goes
 * on, until three follow each other; any other code stops the run at once. A stopped run opens
 * the review with what it has.
 */
export function gameNoteFailed(run: GameNoteRun, index: number, error: CoachError): GameNoteRun {
    if (run.stage !== "reading" || index !== run.next) return run;
    const failure = batchFailure(error, PER_GAME_ERRORS, run.failuresInARow);
    if (failure.outcome === "error") {
        return { ...run, stage: "review", stop: { kind: "error", error } };
    }
    const failed = {
        ...run,
        notRead: [...run.notRead, { game: index, error }],
        failuresInARow: failure.failuresInARow,
    };
    if (failure.outcome === "failuresInARow") {
        // The failed game was read and is listed as not read; only the games after it are unread.
        return {
            ...failed,
            next: run.next + 1,
            stage: "review",
            stop: { kind: "failuresInARow", error },
        };
    }
    return advance(failed);
}

/** "Stop": no further game is asked for, and the review opens with the games read so far. */
export function stopGameNoteRun(run: GameNoteRun): GameNoteRun {
    if (run.stage !== "reading") return run;
    return { ...run, stage: "review", stop: { kind: "stopped" } };
}

/**
 * Changes one proposal (the review's editor or its switch). A proposal edited down to no
 * conclusion and no takeaway is switched off and stays off.
 */
export function updateGameNoteProposal(
    run: GameNoteRun,
    game: number,
    patch: Partial<Pick<GameNoteProposalDraft, "include" | "conclusion" | "takeaways">>,
): GameNoteRun {
    return {
        ...run,
        proposals: run.proposals.map((draft) => {
            if (draft.game !== game) return draft;
            const next = { ...draft, ...patch };
            return isEmptyDraft(next) ? { ...next, include: false } : next;
        }),
    };
}

/**
 * Whether closing the review loses something: a note still switched on, or an open editor. With
 * every note switched off the player has decided about each game.
 */
export function gameReviewUnfinished(run: GameNoteRun): boolean {
    return run.edits.size > 0 || run.proposals.some(({ include }) => include);
}

/**
 * The list of read games after a review the player finished: with the games that held nothing to
 * note and those whose note was switched off, without those whose note was saved. Games that
 * failed or were not read are in neither and qualify again.
 */
export function withReadGames(list: readonly string[], run: GameNoteRun): string[] {
    const keys = (games: readonly number[]) => games.map((game) => readGameKey(run.games[game]));
    const switched = (on: boolean) =>
        run.proposals.filter(({ include }) => include === on).map(({ game }) => game);
    const saved = new Set(keys(switched(true)));
    return withDigests(
        list.filter((key) => !saved.has(key)),
        keys([...run.nothingToNote, ...switched(false)]),
        MAX_READ_GAMES,
    );
}

/** The games the review has not read yet: those after a stop. */
export function unreadGames(run: GameNoteRun): number {
    return run.stage === "review" ? Math.max(0, run.games.length - run.next) : 0;
}

function toDraftTakeaway(takeaway: ReviewTakeaway): GameNoteTakeawayDraft {
    return {
        localId: takeaway.localId,
        movesBefore: takeaway.move?.movesBefore ?? null,
        positionFen: takeaway.move?.positionFen ?? null,
        moveSan: takeaway.move?.moveSan ?? null,
        moveLabel: takeaway.move?.moveLabel ?? null,
        categoryId: takeaway.categoryId,
        text: takeaway.text,
    };
}

/**
 * A proposal checked against the game note's bounds (step 2b) as the board checks a note: with
 * the game's analysis key, what is shown about it, its main line and its takeaways, and no
 * principle marks (D2).
 */
export function validateGameNoteProposal(
    game: HistoryGame,
    draft: Pick<GameNoteProposalDraft, "conclusion" | "takeaways">,
    categories: readonly MistakeCategory[],
) {
    const { mainlineMoves: _moves, ...snapshot } = game.snapshot;
    return validateGameNoteDraft({
        snapshot,
        conclusion: draft.conclusion,
        principleMarks: [],
        takeaways: draft.takeaways.map(toDraftTakeaway),
        validCategoryIds: new Set(categories.map((category) => category.id)),
    });
}

/** Opens the editor of `game`'s proposal on the proposal's own fields. */
export function openGameNoteEdit(run: GameNoteRun, game: number): GameNoteRun {
    const draft = run.proposals.find((candidate) => candidate.game === game);
    if (!draft) return run;
    const { conclusion, takeaways } = draft;
    return { ...run, edits: withEdit(run.edits, game, { conclusion, takeaways }) };
}

/** The player changed the open editor of `game`'s proposal. */
export function changeGameNoteEdit(
    run: GameNoteRun,
    game: number,
    change: (edit: GameNoteEdit) => GameNoteEdit,
): GameNoteRun {
    const edit = run.edits.get(game);
    return edit ? { ...run, edits: withEdit(run.edits, game, change(edit)) } : run;
}

/** "Cancel" in the editor: what was typed goes, the proposal stays as it was. */
export function cancelGameNoteEdit(run: GameNoteRun, game: number): GameNoteRun {
    return { ...run, edits: withoutEdit(run.edits, game) };
}

/** Whether a checked proposal breaks a bound. An empty one breaks none; it is switched off. */
export function breaksGameNoteBound(
    validation: ReturnType<typeof validateGameNoteProposal>,
): boolean {
    return (
        Boolean(validation.conclusionError || validation.takeawaysError || validation.formError) ||
        Object.keys(validation.takeawayErrors).length > 0
    );
}

/** "Done" in the editor: the proposal takes its fields; `null` when one breaks a bound. */
export function finishGameNoteEdit(
    run: GameNoteRun,
    game: number,
    categories: readonly MistakeCategory[],
): GameNoteRun | null {
    const edit = run.edits.get(game);
    if (!edit) return run;
    if (breaksGameNoteBound(validateGameNoteProposal(run.games[game], edit, categories))) {
        return null;
    }
    return updateGameNoteProposal(cancelGameNoteEdit(run, game), game, edit);
}

/** The run a save stores: every open editor of a proposal switched on is taken first. */
export function takeGameNoteEdits(
    run: GameNoteRun,
    categories: readonly MistakeCategory[],
): TakenEdits<GameNoteRun> {
    const saved = run.proposals.filter(({ include }) => include).map(({ game }) => game);
    return takeOpenEdits(run, saved, (current, game) =>
        finishGameNoteEdit(current, game, categories),
    );
}

/** The proposals switched on, as the save takes them; `null` when one of them does not pass. */
export function gameNotesToSave(
    run: GameNoteRun,
    categories: readonly MistakeCategory[],
): SaveGameNoteInput[] | null {
    const payloads: SaveGameNoteInput[] = [];
    for (const draft of run.proposals) {
        if (!draft.include) continue;
        const { payload } = validateGameNoteProposal(run.games[draft.game], draft, categories);
        if (!payload) return null;
        payloads.push(payload);
    }
    return payloads;
}
