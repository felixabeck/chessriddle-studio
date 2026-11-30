import { describe, expect, test } from "vitest";
import type { ImportPartProposals, ProposedEntry } from "@/bindings";
import {
    importPartFailed,
    importPartAnswered,
    MAX_IMPORT_PROPOSALS,
    retryImportPart,
    skipImportPart,
    startImportRun,
    updateImportProposal,
} from "./noteImport";

const SOURCE = { kind: "pasted", text: "x" } as const;
const PARTS = [
    { text: "one", heading: null },
    { text: "two", heading: "H" },
    { text: "three", heading: "H" },
];

function entry(title: string, fields: Partial<ProposedEntry> = {}): ProposedEntry {
    return { kind: "note", title, body: "", group: null, shortened: false, ...fields };
}

function result(fields: Partial<ImportPartProposals> = {}): ImportPartProposals {
    return { entries: [], plan: null, leftOut: [], dropped: 0, ...fields };
}

describe("an import run", () => {
    test("reads its parts in order and opens the review after the last", () => {
        let run = startImportRun(SOURCE, PARTS);
        expect(run.stage).toBe("reading");
        run = importPartAnswered(
            run,
            0,
            result({ entries: [entry("A")], leftOut: ["Hello"], dropped: 2 }),
        );
        run = importPartAnswered(
            run,
            1,
            result({
                entries: [entry("B", { kind: "principle", shortened: true })],
                plan: {
                    proposal: {
                        goal: "g",
                        note: "",
                        areas: [],
                        weeklyQuestions: [],
                        monthlyQuestions: [],
                    },
                    shortened: true,
                },
            }),
        );
        expect(run.next).toBe(2);
        expect(run.stage).toBe("reading");
        run = importPartAnswered(run, 2, result());
        expect(run.stage).toBe("review");
        expect(run.proposals.map((p) => [p.id, p.part, p.title, p.kind, p.include])).toEqual([
            [0, 0, "A", "note", true],
            [1, 1, "B", "principle", true],
        ]);
        expect(run.proposals[1].shortened).toBe(true);
        expect(run.leftOut).toEqual([{ part: 0, lines: ["Hello"] }]);
        expect(run.plans).toHaveLength(1);
        expect(run.planShortened).toBe(true);
        expect(run.dropped).toBe(2);
        expect(run.notRead).toEqual([]);
    });

    test("an answer for another part than the one being read changes nothing", () => {
        const run = startImportRun(SOURCE, PARTS);
        expect(importPartAnswered(run, 1, result({ entries: [entry("late")] }))).toBe(run);
        expect(importPartFailed(run, 2, "network")).toBe(run);
    });

    test("a failed part stops the run; try again reads it once more, go on names it as not read", () => {
        let run = startImportRun(SOURCE, PARTS);
        run = importPartFailed(run, 0, "rateLimited");
        expect(run.stage).toBe("failed");
        expect(run.failure).toEqual({ part: 0, error: "rateLimited" });
        // While stopped, a late answer changes nothing.
        expect(importPartAnswered(run, 0, result({ entries: [entry("late")] }))).toBe(run);

        const retried = retryImportPart(run);
        expect(retried.stage).toBe("reading");
        expect(retried.next).toBe(0);
        expect(retried.failure).toBeNull();

        run = skipImportPart(run);
        expect(run.stage).toBe("reading");
        expect(run.next).toBe(1);
        expect(run.notRead).toEqual([0]);
        run = importPartFailed(run, 1, "proposalsUnreadable");
        run = skipImportPart(run);
        run = importPartFailed(run, 2, "network");
        run = skipImportPart(run);
        expect(run.stage).toBe("review");
        expect(run.notRead).toEqual([0, 1, 2]);
    });

    test("the part that would pass 600 proposals and every later one are not read", () => {
        const many = (count: number, from: number) =>
            Array.from({ length: count }, (_, i) => entry(`E${from + i}`));
        let run = startImportRun(SOURCE, PARTS);
        run = importPartAnswered(run, 0, result({ entries: many(590, 0) }));
        run = importPartAnswered(run, 1, result({ entries: many(11, 590), leftOut: ["kept out"] }));
        expect(run.stage).toBe("review");
        expect(run.proposals).toHaveLength(590);
        expect(run.notRead).toEqual([1, 2]);
        expect(run.leftOut).toEqual([]);
        expect(run.proposals.length).toBeLessThanOrEqual(MAX_IMPORT_PROPOSALS);

        // Exactly 600 is within the bound.
        let full = startImportRun(SOURCE, PARTS.slice(0, 2));
        full = importPartAnswered(full, 0, result({ entries: many(590, 0) }));
        full = importPartAnswered(full, 1, result({ entries: many(10, 590) }));
        expect(full.proposals).toHaveLength(MAX_IMPORT_PROPOSALS);
        expect(full.notRead).toEqual([]);
    });

    test("the editor and the switch change one proposal", () => {
        let run = startImportRun(SOURCE, PARTS.slice(0, 1));
        run = importPartAnswered(run, 0, result({ entries: [entry("A"), entry("B")] }));
        run = updateImportProposal(run, 1, { include: false, kind: "lesson", title: "B2" });
        expect(run.proposals[0]).toMatchObject({ title: "A", include: true, kind: "note" });
        expect(run.proposals[1]).toMatchObject({ title: "B2", include: false, kind: "lesson" });
    });

    test("a text without parts goes straight to the review", () => {
        expect(startImportRun(SOURCE, []).stage).toBe("review");
    });
});
