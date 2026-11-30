import { atom } from "jotai";
import type {
    CoachError,
    ImportEntryKind,
    ImportPartProposals,
    PersonalPlanProposal,
} from "@/bindings";
import type { ImportPart } from "@/utils/coach/importParts";

/**
 * Whether this window's notes import dialog is open (Coach step 5a). In memory only: the import
 * lives as long as the dialog, and a reload or a restart loses it. The Notebook's menu opens it;
 * the Coach page mounts the dialog, so switching the Coach's section keeps an import open.
 */
export const noteImportOpenAtom = atom(false);

/** An import holds at most this many proposals; the parts from the one that would pass it are not read. */
export const MAX_IMPORT_PROPOSALS = 600;

/** What the import reads: a picked file's text or pasted text. */
export type ImportSource =
    | { kind: "file"; name: string; text: string; cut: boolean }
    | { kind: "pasted"; text: string };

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
    /** The switch "import". */
    include: boolean;
};

export type ImportStage = "reading" | "failed" | "review";

/**
 * One import from the button that names the provider to the review (I3). The renderer drives the
 * parts in order, one native call each; this record is the whole state between the calls.
 */
export type ImportRun = {
    source: ImportSource;
    parts: ImportPart[];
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
    /** Parts that were not read: skipped after a failure, or from the one that would pass 600. */
    notRead: number[];
    /** Entries the model proposed that did not fit the notebook's bounds. */
    dropped: number;
};

export function startImportRun(source: ImportSource, parts: ImportPart[]): ImportRun {
    return {
        source,
        parts,
        next: 0,
        stage: parts.length === 0 ? "review" : "reading",
        failure: null,
        proposals: [],
        plans: [],
        planShortened: false,
        leftOut: [],
        notRead: [],
        dropped: 0,
    };
}

function advance(run: ImportRun): ImportRun {
    const next = run.next + 1;
    return { ...run, next, stage: next >= run.parts.length ? "review" : "reading", failure: null };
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
            stage: "review",
            failure: null,
            notRead: [...run.notRead, ...rest],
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
            include: true,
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
        dropped: run.dropped + result.dropped,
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
