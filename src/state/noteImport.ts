import { atom } from "jotai";
import type {
    BoardOrientation,
    CoachError,
    ComparedProposal,
    DocumentPicture,
    ImportComparison,
    ImportEntryKind,
    ImportPartProposals,
    NotebookError,
    PersonalPlanProposal,
    PositionReading,
} from "@/bindings";
import { batchFailure, itemErrors } from "@/utils/coach/batchRuns";
import type { ImportPart } from "@/utils/coach/importParts";
import {
    NOTEBOOK_MAX_SOURCE_CHARS,
    utf8ByteLength,
    validateLessonPosition,
} from "@/utils/coach/notebook";

/**
 * Whether this window's notes import dialog is open (Coach step 5a). In memory only: the import
 * lives as long as the dialog, and a reload or a restart loses it. The Notebook's menu opens it;
 * the Coach page mounts the dialog, so switching the Coach's section keeps an import open.
 */
export const noteImportOpenAtom = atom(false);

/** An import holds at most this many proposals; the parts from the one that would pass it are not read. */
export const MAX_IMPORT_PROPOSALS = 600;

/**
 * What the import reads: a picked file's text or pasted text. A Word document also carries the
 * pictures of its markers `[picture N]` (entry `N - 1`) as re-encoded copies in memory (plan 5c,
 * V1); they live and end with the import, and nothing of them is stored.
 */
export type ImportSource =
    | {
          kind: "file";
          name: string;
          text: string;
          cut: boolean;
          pictures: DocumentPicture[];
          /** Pictures not taken because of the bound of 200 or of their total size. */
          picturesLeftOut: number;
      }
    | { kind: "pasted"; text: string };

/** The picture of marker `[picture number]`, or `null` when the import has no entry for it. */
export function importPicture(source: ImportSource, number: number | null): DocumentPicture | null {
    if (number === null || source.kind !== "file" || !Number.isInteger(number) || number < 1) {
        return null;
    }
    return source.pictures[number - 1] ?? null;
}

/** Proposals asked of the notebook in one query. */
export const IMPORT_CHECK_PAGE = 50;
/**
 * The text match (with the notebook, natively, and among the proposals) counts a body only when it
 * holds at least this many characters after normalising; the native side names it
 * `MIN_IMPORT_COMPARED_BODY_CHARS`.
 */
export const MIN_MATCHED_BODY_CHARS = 20;
/** Characters of a title the comparison call sees at most; fewer when the list would pass its byte bound. */
export const COMPARED_TITLE_CHARS = 100;
/** Characters of a body that call sees at most; fewer when the list would pass its byte bound. */
export const COMPARED_BODY_CHARS = 120;
/** How many characters of the excerpts are dropped at a time while the list passes its byte bound. */
const COMPARED_EXCERPT_STEP = 10;
/** Bytes of that call's list of proposals, as the native side counts them. */
export const MAX_COMPARED_TEXT_BYTES = 192 * 1024;
/** The newline that ends each proposal's line in that list. */
const COMPARED_LINE_END_BYTES = 1;

/** The kinds an import proposes. */
export type ImportKind = ImportEntryKind;

/** One proposal of the review, in the document's order. */
export type ImportProposal = {
    /** Its place in the document's order, from 0. */
    id: number;
    /** The part it came from, from 0. */
    part: number;
    kind: ImportKind;
    title: string;
    body: string;
    group: string | null;
    /** The model's body was cut at the notebook's bound. */
    shortened: boolean;
    /**
     * The number of the document's picture the proposal speaks about (plan 5c, V2); only a number
     * the import has a picture entry for, else `null`.
     */
    picture: number | null;
    /** The reading of its picture, while one is shown (plan 5c, V3). */
    read: PictureRead | null;
    /** The position the player confirmed: the proposal is saved as a lesson with it (V3, V4). */
    position: ImportPosition | null;
    /** The switch "import". */
    include: boolean;
    /** It equals an entry of the notebook that is not archived. */
    inNotebook: boolean;
    /** The earlier proposal it equals, when it is a double of one. */
    doubleOf: number | null;
    /** Proposals the model called the same, with its reason. */
    same: ImportPairMark[];
    /** Proposals the model called contradictory, with its reason. */
    contradicts: ImportPairMark[];
    /**
     * Entries already in the notebook the model called the same by meaning (step 8, R1.5), with
     * the entry's full title and the model's reason. Shown only when `inNotebook` is false.
     */
    known: ImportKnownMark[];
};

/** Another proposal a mark points to, and the model's reason. */
export type ImportPairMark = { other: number; reason: string };

/** A notebook entry a proposal says the same as, by its title, and the model's reason. */
export type ImportKnownMark = { title: string; reason: string };

/**
 * `reading` → (`failed` ↔ `reading`) → `checking` (the notebook query) → (`checkFailed` ↔
 * `checking`) → `comparing` (the comparison call) → `review`.
 */
export type ImportStage =
    | "reading"
    | "failed"
    | "checking"
    | "checkFailed"
    | "comparing"
    | "review";

/** How the comparison call ended; `null` when it was not asked (no proposals). */
export type ImportComparisonOutcome = "done" | "skipped" | "failed" | null;

/**
 * One import from the button that names the provider to the save (I3 to I5). The renderer drives
 * the parts, the notebook query and the comparison in order, one native call at a time; this record
 * is the whole state between the calls.
 */
export type ImportRun = {
    source: ImportSource;
    parts: ImportPart[];
    /**
     * How many parts of the text come before `parts[0]`: 0 for an import, the parts already read
     * for a continuation over the rest of the text (step 8, R1.3). Every part number shown and
     * sent is `partOffset + index + 1` out of `partOffset + parts.length`.
     */
    partOffset: number;
    /** The part read next (or that failed), from 0. */
    next: number;
    stage: ImportStage;
    failure: { part: number; error: CoachError } | null;
    proposals: ImportProposal[];
    plans: PersonalPlanProposal[];
    /** A plan text of some part was cut at its bound. */
    planShortened: boolean;
    /** The left-out lines by part. */
    leftOut: { part: number; lines: string[] }[];
    /** Parts skipped after a failure: listed as not read, never offered again. */
    notRead: number[];
    /**
     * Parts not read because the one whose answer would pass 600 proposals and every later one
     * were left (step 8, R1.3): a tail of `parts`, offered for a continuation after the review.
     */
    leftByBound: number[];
    /** Entries the model proposed that could not be used (another kind, no title, a bound passed). */
    unusable: number;
    /** Usable entries beyond the limit of one part, left out (step 8, R1.2). */
    beyondLimit: number;
    /** Why the notebook query failed, while the stage is `checkFailed`. */
    checkError: NotebookError | null;
    /** How many entries the notebook can still take, from the query. */
    free: number | null;
    comparison: ImportComparisonOutcome;
};

export function startImportRun(
    source: ImportSource,
    parts: ImportPart[],
    partOffset = 0,
): ImportRun {
    return {
        source,
        parts,
        partOffset,
        next: 0,
        stage: parts.length === 0 ? "review" : "reading",
        failure: null,
        proposals: [],
        plans: [],
        planShortened: false,
        leftOut: [],
        notRead: [],
        leftByBound: [],
        unusable: 0,
        beyondLimit: 0,
        checkError: null,
        free: null,
        comparison: null,
    };
}

/** After the last part: the notebook query when there are proposals, else the review. */
function afterReading(run: ImportRun): ImportStage {
    return run.proposals.length > 0 ? "checking" : "review";
}

function advance(run: ImportRun): ImportRun {
    const next = run.next + 1;
    const done = next >= run.parts.length;
    return { ...run, next, stage: done ? afterReading(run) : "reading", failure: null };
}

/** The answer for `part`; an answer for any other part than the one being read changes nothing. */
export function importPartAnswered(
    run: ImportRun,
    part: number,
    result: ImportPartProposals,
): ImportRun {
    if (run.stage !== "reading" || part !== run.next) return run;
    const { entries } = result;
    if (run.proposals.length + entries.length > MAX_IMPORT_PROPOSALS) {
        const rest = run.parts.map((_, index) => index).filter((index) => index >= part);
        return {
            ...run,
            next: run.parts.length,
            stage: afterReading(run),
            failure: null,
            leftByBound: rest,
        };
    }
    const start = run.proposals.length;
    const proposals = entries.map(
        (entry, index): ImportProposal => ({
            id: start + index,
            part,
            kind: entry.kind,
            title: entry.title,
            body: entry.body,
            group: entry.group,
            shortened: entry.shortened,
            picture:
                entry.picture !== null && importPicture(run.source, entry.picture)
                    ? entry.picture
                    : null,
            read: null,
            position: null,
            include: true,
            inNotebook: false,
            doubleOf: null,
            same: [],
            contradicts: [],
            known: [],
        }),
    );
    return advance({
        ...run,
        proposals: [...run.proposals, ...proposals],
        plans: result.plan ? [...run.plans, result.plan.proposal] : run.plans,
        planShortened: run.planShortened || Boolean(result.plan?.shortened),
        leftOut:
            result.leftOut.length > 0
                ? [...run.leftOut, { part, lines: result.leftOut }]
                : run.leftOut,
        unusable: run.unusable + result.unusable,
        beyondLimit: run.beyondLimit + result.beyondLimit,
    });
}

/** `part` failed with `error`: the run stops there with its two choices. */
export function importPartFailed(run: ImportRun, part: number, error: CoachError): ImportRun {
    if (run.stage !== "reading" || part !== run.next) return run;
    return { ...run, stage: "failed", failure: { part, error } };
}

/** Try the failed part again. */
export function retryImportPart(run: ImportRun): ImportRun {
    if (run.stage !== "failed") return run;
    return { ...run, stage: "reading", failure: null };
}

/**
 * "Keep importing" after Cancel or closing: a part that the cancel ended is read again; any other
 * stage (a part that failed on its own, the notebook query, the comparison) stays as it is.
 */
export function keepImporting(run: ImportRun): ImportRun {
    return run.stage === "failed" && run.failure?.error === "cancelled"
        ? retryImportPart(run)
        : run;
}

/** Go on without the failed part: the review names it as not read. */
export function skipImportPart(run: ImportRun): ImportRun {
    if (run.stage !== "failed") return run;
    return advance({ ...run, notRead: [...run.notRead, run.next] });
}

/** Changes one proposal (the review's editor or its switch). */
export function updateImportProposal(
    run: ImportRun,
    id: number,
    patch: Partial<Pick<ImportProposal, "kind" | "title" | "body" | "group" | "include">>,
): ImportRun {
    return {
        ...run,
        proposals: run.proposals.map((proposal) =>
            proposal.id === id ? { ...proposal, ...patch } : proposal,
        ),
    };
}

/** Lowercase with every run of white space made one space, trimmed: the import's comparison. */
export function importComparisonText(text: string): string {
    return text.split(/\s+/u).filter(Boolean).join(" ").toLowerCase();
}

/** The proposals in pages for the notebook query. */
export function importCheckPages(run: ImportRun): { title: string; body: string }[][] {
    const pages: { title: string; body: string }[][] = [];
    for (let start = 0; start < run.proposals.length; start += IMPORT_CHECK_PAGE) {
        pages.push(
            run.proposals
                .slice(start, start + IMPORT_CHECK_PAGE)
                .map(({ title, body }) => ({ title, body })),
        );
    }
    return pages;
}

/**
 * The notebook's answer for every proposal (`inNotebook` in the proposals' order) and its free
 * capacity: marks what is already in the notebook and the doubles among the proposals (the first
 * of equal proposals is the original and stays on; the later ones are doubles) and switches the
 * known ones and the doubles off. The stage moves on to the comparison call, which also compares
 * one proposal with the notebook (step 8, A3).
 */
export function importChecked(run: ImportRun, inNotebook: boolean[], free: number): ImportRun {
    if (run.stage !== "checking" || inNotebook.length !== run.proposals.length) return run;
    const originals = new Map<string, number>();
    const proposals = run.proposals.map((proposal, index) => {
        const keys = [`t:${importComparisonText(proposal.title)}`];
        const body = importComparisonText(proposal.body);
        if (Array.from(body).length >= MIN_MATCHED_BODY_CHARS) keys.push(`b:${body}`);
        const doubleOf = keys
            .map((key) => originals.get(key))
            .find((original) => original !== undefined);
        for (const key of keys) if (!originals.has(key)) originals.set(key, proposal.id);
        const marked = {
            ...proposal,
            inNotebook: inNotebook[index],
            doubleOf: doubleOf ?? null,
        };
        return { ...marked, include: !marked.inNotebook && marked.doubleOf === null };
    });
    return {
        ...run,
        proposals,
        free,
        checkError: null,
        stage: proposals.length >= 1 ? "comparing" : "review",
    };
}

/** The notebook query failed: the review does not open, the dialog offers to try again. */
export function importCheckFailed(run: ImportRun, error: NotebookError): ImportRun {
    if (run.stage !== "checking") return run;
    return { ...run, stage: "checkFailed", checkError: error };
}

/** Ask the notebook again. */
export function retryImportCheck(run: ImportRun): ImportRun {
    if (run.stage !== "checkFailed") return run;
    return { ...run, stage: "checking", checkError: null };
}

/** The proposals as the comparison call sees them, within its byte bound. */
export function comparedProposals(run: ImportRun): ComparedProposal[] {
    const cut = (text: string, chars: number) => Array.from(text).slice(0, chars).join("");
    // Two-byte (or wider) scripts can pass the byte bound with whole excerpts: first the bodies
    // get shorter, ten characters at a time, then the titles, until the list fits.
    const sizes: [number, number][] = [];
    for (let body = COMPARED_BODY_CHARS; body >= 0; body -= COMPARED_EXCERPT_STEP) {
        sizes.push([COMPARED_TITLE_CHARS, body]);
    }
    for (
        let title = COMPARED_TITLE_CHARS - COMPARED_EXCERPT_STEP;
        title > 0;
        title -= COMPARED_EXCERPT_STEP
    ) {
        sizes.push([title, 0]);
    }
    for (const [titleChars, bodyChars] of sizes) {
        const proposals = run.proposals.map(
            (proposal): ComparedProposal => ({
                number: proposal.id,
                kind: proposal.kind,
                title: cut(proposal.title, titleChars),
                body: cut(proposal.body, bodyChars),
            }),
        );
        const bytes = proposals.reduce(
            (sum, proposal) =>
                sum + utf8ByteLength(JSON.stringify(proposal)) + COMPARED_LINE_END_BYTES,
            0,
        );
        if (bytes <= MAX_COMPARED_TEXT_BYTES) return proposals;
    }
    // Ten characters of each title always fit 600 proposals; this is only a guard.
    return [];
}

/**
 * The pairs the model named, as marks on both proposals of each pair, and the notebook entries a
 * proposal says the same as; then the review. A known mark leaves the proposal's switch as it is.
 */
export function importCompared(run: ImportRun, comparison: ImportComparison): ImportRun {
    if (run.stage !== "comparing") return run;
    const marks = (pairs: ImportComparison["same"], id: number): ImportPairMark[] =>
        pairs.flatMap(({ a, b, reason }) =>
            a === id ? [{ other: b, reason }] : b === id ? [{ other: a, reason }] : [],
        );
    return {
        ...run,
        stage: "review",
        comparison: "done",
        proposals: run.proposals.map((proposal) => ({
            ...proposal,
            same: marks(comparison.same, proposal.id),
            contradicts: marks(comparison.contradict, proposal.id),
            known: comparison.known
                .filter(({ a }) => a === proposal.id)
                .map(({ title, reason }) => ({ title, reason })),
        })),
    };
}

/** The comparison call was skipped or failed: the review opens without its marks. */
export function importCompareEnded(run: ImportRun, outcome: "skipped" | "failed"): ImportRun {
    if (run.stage !== "comparing") return run;
    return { ...run, stage: "review", comparison: outcome };
}

/** A part's number as shown and sent, from 1, counted over the whole text. */
export function importPartNumber(run: ImportRun, part: number): number {
    return run.partOffset + part + 1;
}

/** How many parts the whole text has. */
export function importPartTotal(run: ImportRun): number {
    return run.partOffset + run.parts.length;
}

/**
 * The run over the parts the 600 bound left (step 8, R1.3): the same text and pictures, those
 * parts only, numbered on from where the run stopped; `null` when the bound left none.
 */
export function continueImportRun(run: ImportRun): ImportRun | null {
    if (run.leftByBound.length === 0) return null;
    const first = run.leftByBound[0];
    return startImportRun(run.source, run.parts.slice(first), run.partOffset + first);
}

/**
 * The source every saved entry gets: "Import, <name>, <date>" in the interface's words, with the
 * name cut so that the whole fits the notebook's bound.
 */
export function importSourceText(template: (name: string) => string, name: string): string {
    const whole = template(name);
    const over = Array.from(whole).length - NOTEBOOK_MAX_SOURCE_CHARS;
    if (over <= 0) return whole;
    const chars = Array.from(name);
    const kept = chars.slice(0, Math.max(0, chars.length - over - 1)).join("");
    return Array.from(template(`${kept}…`))
        .slice(0, NOTEBOOK_MAX_SOURCE_CHARS)
        .join("");
}

/**
 * The proposals switched on, as the save takes them. A lesson carries its confirmed position and
 * orientation (V4); a proposal whose kind changed away from lesson saves none.
 */
export function entriesToSave(run: ImportRun) {
    return run.proposals
        .filter((proposal) => proposal.include)
        .map(({ kind, title, body, group, position }) =>
            kind === "lesson" && position
                ? {
                      kind,
                      title,
                      body,
                      group,
                      positionFen: position.fen,
                      orientation: position.orientation,
                  }
                : { kind, title, body, group },
        );
}

/** A position confirmed for a proposal: it makes the proposal a lesson with that position. */
export type ImportPosition = { fen: string; orientation: BoardOrientation };

/**
 * The reading of a proposal's picture (plan 5c, V3): no board, a failed read, or a read position
 * in its field (`fen` is the field's text, which the player may change) with the side at the
 * bottom of the board.
 */
export type PictureRead =
    | { status: "noBoard" }
    | { status: "failed"; error: CoachError }
    | { status: "read"; fen: string; orientation: BoardOrientation };

/** The codes that belong to one picture: "Read all" goes on after them (three in a row stop it). */
export const PICTURE_READ_ITEM_CODES: ReadonlySet<CoachError> = itemErrors("positionUnreadable");

/** A proposal's readable picture, or `null` when it has none or the picture is not readable. */
export function readablePicture(run: ImportRun, proposal: ImportProposal): string | null {
    const picture = importPicture(run.source, proposal.picture);
    return picture?.status === "readable" ? picture.dataUrl : null;
}

function patchProposal(
    run: ImportRun,
    id: number,
    patch: (proposal: ImportProposal) => ImportProposal,
): ImportRun {
    return {
        ...run,
        proposals: run.proposals.map((proposal) =>
            proposal.id === id ? patch(proposal) : proposal,
        ),
    };
}

/** The answer of a read for proposal `id`. */
export function pictureReadAnswered(
    run: ImportRun,
    id: number,
    reading: PositionReading,
): ImportRun {
    return patchProposal(run, id, (proposal) => ({
        ...proposal,
        read:
            reading.status === "noBoard"
                ? { status: "noBoard" }
                : { status: "read", fen: reading.fen, orientation: reading.orientation },
    }));
}

/** A read for proposal `id` failed; a read the player stopped leaves the proposal as it was. */
export function pictureReadFailed(run: ImportRun, id: number, error: CoachError): ImportRun {
    if (error === "cancelled") return run;
    return patchProposal(run, id, (proposal) => ({
        ...proposal,
        read: { status: "failed", error },
    }));
}

/** The player changed the read position's field or its orientation. */
export function editPictureRead(
    run: ImportRun,
    id: number,
    patch: Partial<Pick<ImportPosition, "fen" | "orientation">>,
): ImportRun {
    return patchProposal(run, id, (proposal) =>
        proposal.read?.status === "read"
            ? { ...proposal, read: { ...proposal.read, ...patch } }
            : proposal,
    );
}

/** "No position": the read result goes; the proposal stays as it was. */
export function dismissPictureRead(run: ImportRun, id: number): ImportRun {
    return patchProposal(run, id, (proposal) => ({ ...proposal, read: null }));
}

/** The read position as it stands in its field, when the board's setup validation accepts it. */
export function acceptedPictureRead(proposal: ImportProposal): ImportPosition | null {
    if (proposal.read?.status !== "read") return null;
    const validation = validateLessonPosition(proposal.read.fen);
    return validation.status === "ok"
        ? { fen: validation.fen, orientation: proposal.read.orientation }
        : null;
}

/**
 * "Use this position": the proposal becomes a lesson with the position as it stands in its field,
 * in normalised form; a refused field changes nothing.
 */
export function confirmPictureRead(run: ImportRun, id: number): ImportRun {
    return patchProposal(run, id, (proposal) => {
        const position = acceptedPictureRead(proposal);
        return position ? { ...proposal, kind: "lesson", position, read: null } : proposal;
    });
}

/** "Use all positions shown": every read position accepted as it stands; the others stay. */
export function confirmAllPictureReads(run: ImportRun): ImportRun {
    return run.proposals.reduce(
        (current, proposal) => confirmPictureRead(current, proposal.id),
        run,
    );
}

/** The confirmed position goes again; the proposal keeps its kind. */
export function removeImportPosition(run: ImportRun, id: number): ImportRun {
    return patchProposal(run, id, (proposal) => ({ ...proposal, position: null }));
}

/**
 * The proposals "Read all" reads, in the document's order: a readable picture, no confirmed
 * position, and no read position shown or "no board" answered yet (a failed read is read again).
 */
export function picturesToRead(run: ImportRun): number[] {
    return run.proposals
        .filter(
            (proposal) =>
                readablePicture(run, proposal) !== null &&
                proposal.position === null &&
                (proposal.read === null || proposal.read.status === "failed"),
        )
        .map((proposal) => proposal.id);
}

/** How "Read all" ended early. */
export type ReadAllStop =
    | { reason: "stopped" }
    | { reason: "failures"; error: CoachError }
    | { reason: "error"; error: CoachError };

/** "Read all" while it runs: the proposals it has read, out of how many, and failures in a row. */
export type ReadAll = {
    total: number;
    attempted: number[];
    failuresInARow: number;
};

export function startReadAll(run: ImportRun): ReadAll {
    return { total: picturesToRead(run).length, attempted: [], failuresInARow: 0 };
}

/** The next proposal "Read all" reads, or `null` when every one was read once. */
export function nextReadAllTarget(run: ImportRun, readAll: ReadAll): number | null {
    return picturesToRead(run).find((id) => !readAll.attempted.includes(id)) ?? null;
}

/**
 * One read of "Read all" ended with `error` (`null`: an answer, a position or "no board"). A
 * failure of the one picture goes on, three in a row stop; any other code stops at once.
 */
export function readAllStep(
    readAll: ReadAll,
    id: number,
    error: CoachError | null,
): { readAll: ReadAll; stop: ReadAllStop | null } {
    const attempted = [...readAll.attempted, id];
    if (error === null)
        return { readAll: { ...readAll, attempted, failuresInARow: 0 }, stop: null };
    if (error === "cancelled") {
        return { readAll: { ...readAll, attempted }, stop: { reason: "stopped" } };
    }
    const failure = batchFailure(error, PICTURE_READ_ITEM_CODES, readAll.failuresInARow);
    const next = { ...readAll, attempted, failuresInARow: failure.failuresInARow };
    if (failure.outcome === "error") return { readAll: next, stop: { reason: "error", error } };
    return {
        readAll: next,
        stop: failure.outcome === "failuresInARow" ? { reason: "failures", error } : null,
    };
}
