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
    hasNotebookDraftErrors,
    NOTEBOOK_MAX_GROUP_CHARS,
    NOTEBOOK_MAX_SOURCE_CHARS,
    prepareNotebookDraft,
    utf8ByteLength,
    validateLessonPosition,
} from "@/utils/coach/notebook";
import {
    type ReviewEdits,
    type TakenEdits,
    takeOpenEdits,
    withEdit,
    withoutEdit,
} from "@/utils/coach/reviewEdits";

/**
 * Whether this window's notes import dialog is open (Coach step 5a). In memory only: the import
 * lives as long as the dialog, and a reload or a restart loses it. The Notebook's menu opens it;
 * the Coach page mounts the dialog, so switching the Coach's section keeps an import open.
 */
export const noteImportOpenAtom = atom(false);

/** An import holds at most this many proposals; the parts from the one that would pass it are not read. */
export const MAX_IMPORT_PROPOSALS = 600;

/**
 * Parts of one import read at the same time (step 11a, R5); the native pool admits as many part
 * calls of one window (`MAX_PARTS_AT_ONCE`).
 */
export const MAX_PARTS_AT_ONCE = 3;

/**
 * The codes after which the run reads one part at a time (step 11a, R5): the provider refuses more
 * calls at a time or limits the rate, or the window's native pool is full. Account limits
 * (`usageLimitReached`, `creditsExhausted`) are not lifted by fewer calls and fail the part.
 */
const ONE_AT_A_TIME_CODES: ReadonlySet<CoachError> = new Set(["rateLimited", "busy"]);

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

/** The fields of a proposal's open editor as typed; an empty group is none. */
export type ImportEdit = { kind: ImportKind; title: string; body: string; group: string };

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
 * Where one part of a run stands (step 11a, R5): not sent yet (also a refused part waiting for its
 * one retry), its call in flight (`alone`: sent while the run reads one part at a time), its answer
 * kept until every earlier part is settled, a failure kept (`cancelled` after Cancel or closing),
 * or settled (committed, skipped, or left by the 600 bound).
 */
export type ImportPartRead =
    | { status: "waiting" }
    | { status: "reading"; alone: boolean }
    | { status: "answered"; result: ImportPartProposals }
    | { status: "failed"; error: CoachError }
    | { status: "done" };

/** Which run and which of its parts a call belongs to. */
export type ImportPartCall = { run: number; part: number };

/**
 * One import from the button that names the provider to the save (I3 to I5). The renderer drives
 * the parts (up to three at a time, committed in the document's order), the notebook query and the
 * comparison; this record is the whole state between the calls.
 */
export type ImportRun = {
    /** The run's identity: an answer or failure of another run changes nothing. */
    id: number;
    source: ImportSource;
    parts: ImportPart[];
    /**
     * How many parts of the text come before `parts[0]`: 0 for an import, the parts already read
     * for a continuation over the rest of the text (step 8, R1.3). Every part number shown and
     * sent is `partOffset + index + 1` out of `partOffset + parts.length`.
     */
    partOffset: number;
    /** The first part not settled yet (or the one whose failure is shown), from 0. */
    next: number;
    /** Each part's state, by index. */
    reads: ImportPartRead[];
    /** After a refusal (`ONE_AT_A_TIME_CODES`) the rest of the run reads one part at a time. */
    oneAtATime: boolean;
    stage: ImportStage;
    failure: { part: number; error: CoachError } | null;
    proposals: ImportProposal[];
    /** The open editors of the review, by proposal. */
    edits: ReviewEdits<ImportEdit>;
    plans: PersonalPlanProposal[];
    /** Some part's plan was cut or lost an item at a bound. */
    planShortened: boolean;
    /** The player opened the proposed plan for review: from then on closing loses nothing of it. */
    planOpened: boolean;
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
    /** Proposals left out as exact repeats of an earlier one (step 11a, R3). */
    repeats: number;
    /** Why the notebook query failed, while the stage is `checkFailed`. */
    checkError: NotebookError | null;
    /** How many entries the notebook can still take, from the query. */
    free: number | null;
    comparison: ImportComparisonOutcome;
};

/** The identity the next run gets. */
let lastRunId = 0;

export function startImportRun(
    source: ImportSource,
    parts: ImportPart[],
    partOffset = 0,
): ImportRun {
    lastRunId += 1;
    return {
        id: lastRunId,
        source,
        parts,
        partOffset,
        next: 0,
        reads: parts.map(() => ({ status: "waiting" })),
        oneAtATime: false,
        stage: parts.length === 0 ? "review" : "reading",
        failure: null,
        proposals: [],
        edits: new Map(),
        plans: [],
        planShortened: false,
        planOpened: false,
        leftOut: [],
        notRead: [],
        leftByBound: [],
        unusable: 0,
        beyondLimit: 0,
        repeats: 0,
        checkError: null,
        free: null,
        comparison: null,
    };
}

/** After the last part: the notebook query when there are proposals, else the review. */
function afterReading(run: ImportRun): ImportStage {
    return run.proposals.length > 0 ? "checking" : "review";
}

/** Whether a part's state is a kept failure (a cancel included). */
function keptFailure(read: ImportPartRead): boolean {
    return read.status === "failed";
}

/** The parts whose call is in flight, in the document's order. */
export function importPartsInFlight(run: ImportRun): number[] {
    return run.reads.flatMap((read, index) => (read.status === "reading" ? [index] : []));
}

/**
 * The parts to send now, in the document's order: none outside the reading, and never a part after
 * a kept failure; the first parts not sent yet, up to three in flight, or one once the run reads
 * one part at a time (so nothing is sent until every call in flight has settled).
 */
export function importPartsToSend(run: ImportRun): number[] {
    if (run.stage !== "reading") return [];
    const blocked = run.reads.findIndex(keptFailure);
    const sendable = (index: number) => blocked === -1 || index < blocked;
    const limit = run.oneAtATime ? 1 : MAX_PARTS_AT_ONCE;
    return run.reads
        .flatMap((read, index) => (read.status === "waiting" && sendable(index) ? [index] : []))
        .slice(0, Math.max(0, limit - importPartsInFlight(run).length));
}

/** `parts` were sent: their calls are in flight. Only parts not sent yet change. */
export function importPartsSent(run: ImportRun, parts: number[]): ImportRun {
    const reads = run.reads.map(
        (read, index): ImportPartRead =>
            parts.includes(index) && read.status === "waiting"
                ? { status: "reading", alone: run.oneAtATime }
                : read,
    );
    return { ...run, reads };
}

/** The identity of an exact repeat: kind, normalised title and body, and the picture's number. */
function repeatKey(kind: ImportKind, title: string, body: string, picture: number | null): string {
    return JSON.stringify([kind, importComparisonText(title), importComparisonText(body), picture]);
}

/**
 * Commits the answer of part `part`, the first one not settled: its proposals without exact
 * repeats (of the run's proposals or of an earlier one of the same answer), numbered on from the
 * run's. `null` when the proposals it adds would pass the 600 bound; then nothing of it counts.
 */
function commitPart(run: ImportRun, part: number, result: ImportPartProposals): ImportRun | null {
    const seen = new Set(
        run.proposals.map((proposal) =>
            repeatKey(proposal.kind, proposal.title, proposal.body, proposal.picture),
        ),
    );
    const start = run.proposals.length;
    const proposals: ImportProposal[] = [];
    let repeats = 0;
    for (const entry of result.entries) {
        const picture =
            entry.picture !== null && importPicture(run.source, entry.picture)
                ? entry.picture
                : null;
        const key = repeatKey(entry.kind, entry.title, entry.body, picture);
        if (seen.has(key)) {
            repeats += 1;
            continue;
        }
        seen.add(key);
        proposals.push({
            id: start + proposals.length,
            part,
            kind: entry.kind,
            title: entry.title,
            body: entry.body,
            group: entry.group,
            shortened: entry.shortened,
            picture,
            read: null,
            position: null,
            include: true,
            inNotebook: false,
            doubleOf: null,
            same: [],
            contradicts: [],
            known: [],
        });
    }
    if (start + proposals.length > MAX_IMPORT_PROPOSALS) return null;
    return {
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
        repeats: run.repeats + repeats,
    };
}

/**
 * Commits every kept answer from `next` on, strictly in the document's order, and sets the stage:
 * the failure of the first part not settled is shown; after the last part the notebook query (or
 * the review) follows. The part whose answer would pass the 600 bound and every later one are
 * left (`leftByBound`): calls still in flight end, answers kept for them are dropped.
 */
function settle(run: ImportRun): ImportRun {
    if (run.stage !== "reading" && run.stage !== "failed") return run;
    let current: ImportRun = { ...run, reads: [...run.reads] };
    while (current.next < current.parts.length) {
        const index = current.next;
        const read = current.reads[index];
        if (read.status === "answered") {
            const committed = commitPart(current, index, read.result);
            if (!committed) {
                const reads = current.reads.map(
                    (each, at): ImportPartRead => (at >= index ? { status: "done" } : each),
                );
                const rest = current.parts.map((_, at) => at).filter((at) => at >= index);
                return {
                    ...current,
                    reads,
                    next: current.parts.length,
                    stage: afterReading(current),
                    failure: null,
                    leftByBound: rest,
                };
            }
            committed.reads[index] = { status: "done" };
            current = { ...committed, next: index + 1 };
            continue;
        }
        if (read.status === "done") {
            current = { ...current, next: index + 1 };
            continue;
        }
        if (read.status === "failed") {
            return { ...current, stage: "failed", failure: { part: index, error: read.error } };
        }
        return { ...current, stage: "reading", failure: null };
    }
    return { ...current, stage: afterReading(current), failure: null };
}

/** Whether `call` belongs to this run and a part of it that is in flight. */
function inFlight(run: ImportRun, call: ImportPartCall): boolean {
    return (
        (run.stage === "reading" || run.stage === "failed") &&
        call.run === run.id &&
        run.reads[call.part]?.status === "reading"
    );
}

/** The answer of `call`; one of another run, or of a part not in flight, changes nothing. */
export function importPartAnswered(
    run: ImportRun,
    call: ImportPartCall,
    result: ImportPartProposals,
): ImportRun {
    if (!inFlight(run, call)) return run;
    const reads = [...run.reads];
    reads[call.part] = { status: "answered", result };
    return settle({ ...run, reads });
}

/**
 * `call` failed with `error`. A refusal (`ONE_AT_A_TIME_CODES`) of a part sent while the run read
 * in parallel makes the part wait for its one retry and the run read one part at a time from now
 * on; any other
 * failure, or a refusal of a part sent alone, is kept and shown once every earlier part is
 * settled, with its two choices.
 */
export function importPartFailed(
    run: ImportRun,
    call: ImportPartCall,
    error: CoachError,
): ImportRun {
    if (!inFlight(run, call)) return run;
    const read = run.reads[call.part];
    const retry = ONE_AT_A_TIME_CODES.has(error) && read.status === "reading" && !read.alone;
    const reads = [...run.reads];
    reads[call.part] = retry ? { status: "waiting" } : { status: "failed", error };
    return settle({ ...run, reads, oneAtATime: run.oneAtATime || retry });
}

/** Try the failed part again: only that part is read once more. */
export function retryImportPart(run: ImportRun): ImportRun {
    if (run.stage !== "failed") return run;
    const reads = [...run.reads];
    reads[run.next] = { status: "waiting" };
    return settle({ ...run, reads, stage: "reading", failure: null });
}

/**
 * Cancel or closing while parts are read: every call in flight is ended (the dialog aborts every
 * call whose part is no longer in flight), and every part not sent yet (a refused one included) is
 * held the same way, so nothing is sent while the question is open. Answers already received stay
 * kept.
 */
export function cancelImportParts(run: ImportRun): ImportRun {
    if (run.stage !== "reading" && run.stage !== "failed") return run;
    const reads = run.reads.map(
        (read): ImportPartRead =>
            read.status === "reading" || read.status === "waiting"
                ? { status: "failed", error: "cancelled" }
                : read,
    );
    return settle({ ...run, reads });
}

/**
 * "Keep importing" after Cancel or closing: every part the cancel ended or held is read again, in
 * the document's order (one at a time once the run reads one at a time); a part that failed on its
 * own keeps its failure, and any other stage (the notebook query, the comparison) stays as it is.
 */
export function keepImporting(run: ImportRun): ImportRun {
    if (run.stage !== "reading" && run.stage !== "failed") return run;
    const reads = run.reads.map(
        (read): ImportPartRead =>
            read.status === "failed" && read.error === "cancelled" ? { status: "waiting" } : read,
    );
    return settle({ ...run, reads, stage: "reading", failure: null });
}

/** Go on without the failed part: the review names it as not read; kept answers after it follow. */
export function skipImportPart(run: ImportRun): ImportRun {
    if (run.stage !== "failed") return run;
    const reads = [...run.reads];
    reads[run.next] = { status: "done" };
    return settle({ ...run, reads, notRead: [...run.notRead, run.next], failure: null });
}

/** Opens the editor of proposal `id` on the proposal's own fields. */
export function openImportEdit(run: ImportRun, id: number): ImportRun {
    const proposal = run.proposals.find((candidate) => candidate.id === id);
    if (!proposal) return run;
    const { kind, title, body, group } = proposal;
    return { ...run, edits: withEdit(run.edits, id, { kind, title, body, group: group ?? "" }) };
}

/** The player typed in the open editor of proposal `id`. */
export function changeImportEdit(
    run: ImportRun,
    id: number,
    patch: Partial<ImportEdit>,
): ImportRun {
    const edit = run.edits.get(id);
    return edit ? { ...run, edits: withEdit(run.edits, id, { ...edit, ...patch }) } : run;
}

/** "Cancel" in the editor: what was typed goes, the proposal stays as it was. */
export function cancelImportEdit(run: ImportRun, id: number): ImportRun {
    return { ...run, edits: withoutEdit(run.edits, id) };
}

/** The notebook's reasons against the fields of an open editor. */
export function importEditErrors({ title, body, group }: ImportEdit) {
    return prepareNotebookDraft({ title, body, group, source: "" }).errors;
}

/** "Done" in the editor: the proposal takes its fields; `null` when one breaks a bound. */
export function finishImportEdit(run: ImportRun, id: number): ImportRun | null {
    const edit = run.edits.get(id);
    if (!edit) return run;
    if (hasNotebookDraftErrors(importEditErrors(edit))) return null;
    return updateImportProposal(cancelImportEdit(run, id), id, {
        kind: edit.kind,
        title: edit.title.trim(),
        body: edit.body,
        group: edit.group.trim() || null,
    });
}

/** The run a save stores: every open editor of a proposal switched on is taken first. */
export function takeImportEdits(run: ImportRun): TakenEdits<ImportRun> {
    const saved = run.proposals.filter(({ include }) => include).map(({ id }) => id);
    return takeOpenEdits(run, saved, finishImportEdit);
}

/** The proposed plan was opened for review. */
export function importPlanOpened(run: ImportRun): ImportRun {
    return { ...run, planOpened: true };
}

/** Whether the run holds a proposed plan the player has not opened: closing would lose it. */
export function holdsUnopenedPlan(run: ImportRun): boolean {
    return run.plans.length > 0 && !run.planOpened;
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

/**
 * The proposals as the comparison call sees them, within its byte bound. Each carries its group
 * (step 11a, R4), left out when it has none.
 */
export function comparedProposals(run: ImportRun): ComparedProposal[] {
    const cut = (text: string, chars: number) => Array.from(text).slice(0, chars).join("");
    // Two-byte (or wider) scripts can pass the byte bound with whole excerpts: first the bodies
    // get shorter, ten characters at a time, then the titles, then the groups, until the list fits.
    const sizes: [number, number, number][] = [];
    for (let body = COMPARED_BODY_CHARS; body >= 0; body -= COMPARED_EXCERPT_STEP) {
        sizes.push([COMPARED_TITLE_CHARS, body, NOTEBOOK_MAX_GROUP_CHARS]);
    }
    let title = COMPARED_TITLE_CHARS - COMPARED_EXCERPT_STEP;
    for (; title > 0; title -= COMPARED_EXCERPT_STEP) {
        sizes.push([title, 0, NOTEBOOK_MAX_GROUP_CHARS]);
    }
    const shortestTitle = title + COMPARED_EXCERPT_STEP;
    for (
        let group = NOTEBOOK_MAX_GROUP_CHARS - COMPARED_EXCERPT_STEP;
        group > -COMPARED_EXCERPT_STEP;
        group -= COMPARED_EXCERPT_STEP
    ) {
        sizes.push([shortestTitle, 0, Math.max(0, group)]);
    }
    for (const [titleChars, bodyChars, groupChars] of sizes) {
        const proposals = run.proposals.map((proposal): ComparedProposal => {
            const compared: ComparedProposal = {
                number: proposal.id,
                kind: proposal.kind,
                title: cut(proposal.title, titleChars),
                body: cut(proposal.body, bodyChars),
            };
            const group = cut(proposal.group ?? "", groupChars);
            return group === "" ? compared : { ...compared, group };
        });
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
 * in normalised form; a refused field changes nothing. An open editor becomes a lesson with it, or
 * taking the editor would drop the position again.
 */
export function confirmPictureRead(run: ImportRun, id: number): ImportRun {
    const confirmed = run.proposals.find((proposal) => proposal.id === id);
    const position = confirmed ? acceptedPictureRead(confirmed) : null;
    if (!position) return run;
    return patchProposal(changeImportEdit(run, id, { kind: "lesson" }), id, (proposal) => ({
        ...proposal,
        kind: "lesson",
        position,
        read: null,
    }));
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
