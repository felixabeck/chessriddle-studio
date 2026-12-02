import { describe, expect, test } from "vitest";
import type { ImportPartProposals, ProposedEntry } from "@/bindings";
import { NOTEBOOK_MAX_SOURCE_CHARS } from "@/utils/coach/notebook";
import {
    acceptedPictureRead,
    confirmAllPictureReads,
    confirmPictureRead,
    dismissPictureRead,
    editPictureRead,
    nextReadAllTarget,
    PICTURE_READ_ITEM_CODES,
    pictureReadAnswered,
    pictureReadFailed,
    picturesToRead,
    readablePicture,
    readAllStep,
    removeImportPosition,
    startReadAll,
    COMPARED_BODY_CHARS,
    COMPARED_TITLE_CHARS,
    comparedProposals,
    continueImportRun,
    type ImportRun,
    type ImportSource,
    importCheckFailed,
    importChecked,
    importCheckPages,
    importCompareEnded,
    importCompared,
    importComparisonText,
    entriesToSave,
    importPartFailed,
    importPartAnswered,
    importPartNumber,
    importPartTotal,
    importPicture,
    importSourceText,
    keepImporting,
    MAX_COMPARED_TEXT_BYTES,
    MAX_IMPORT_PROPOSALS,
    retryImportCheck,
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
    return {
        kind: "note",
        title,
        body: "",
        group: null,
        shortened: false,
        picture: null,
        ...fields,
    };
}

function result(fields: Partial<ImportPartProposals> = {}): ImportPartProposals {
    return { entries: [], plan: null, leftOut: [], unusable: 0, beyondLimit: 0, ...fields };
}

describe("an import run", () => {
    test("reads its parts in order and opens the review after the last", () => {
        let run = startImportRun(SOURCE, PARTS);
        expect(run.stage).toBe("reading");
        run = importPartAnswered(
            run,
            0,
            result({ entries: [entry("A")], leftOut: ["Hello"], unusable: 2, beyondLimit: 3 }),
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
        // After the last part the proposals are checked against the notebook first.
        expect(run.stage).toBe("checking");
        expect(run.proposals.map((p) => [p.id, p.part, p.title, p.kind, p.include])).toEqual([
            [0, 0, "A", "note", true],
            [1, 1, "B", "principle", true],
        ]);
        expect(run.proposals[1].shortened).toBe(true);
        expect(run.leftOut).toEqual([{ part: 0, lines: ["Hello"] }]);
        expect(run.plans).toHaveLength(1);
        expect(run.planShortened).toBe(true);
        // The two counters stay apart (step 8, R1.2).
        expect(run.unusable).toBe(2);
        expect(run.beyondLimit).toBe(3);
        expect(run.notRead).toEqual([]);
        expect(run.leftByBound).toEqual([]);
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
        // Nothing was proposed: there is nothing to check, the review opens at once.
        expect(run.stage).toBe("review");
        expect(run.notRead).toEqual([0, 1, 2]);
    });

    test("the part that would pass 600 proposals and every later one are not read", () => {
        const many = (count: number, from: number) =>
            Array.from({ length: count }, (_, i) => entry(`E${from + i}`));
        let run = startImportRun(SOURCE, PARTS);
        run = importPartAnswered(run, 0, result({ entries: many(590, 0) }));
        run = importPartAnswered(run, 1, result({ entries: many(11, 590), leftOut: ["kept out"] }));
        expect(run.stage).toBe("checking");
        expect(run.proposals).toHaveLength(590);
        // The parts the bound left are kept apart from parts skipped after a failure (A6).
        expect(run.leftByBound).toEqual([1, 2]);
        expect(run.notRead).toEqual([]);
        expect(run.leftOut).toEqual([]);
        expect(run.proposals.length).toBeLessThanOrEqual(MAX_IMPORT_PROPOSALS);

        // Exactly 600 is within the bound.
        let full = startImportRun(SOURCE, PARTS.slice(0, 2));
        full = importPartAnswered(full, 0, result({ entries: many(590, 0) }));
        full = importPartAnswered(full, 1, result({ entries: many(10, 590) }));
        expect(full.proposals).toHaveLength(MAX_IMPORT_PROPOSALS);
        expect(full.notRead).toEqual([]);
        expect(full.leftByBound).toEqual([]);
        expect(continueImportRun(full)).toBeNull();
    });

    test("a continuation reads only the parts the bound left, with the same text, numbered on (step 8, R1.3)", () => {
        const many = (count: number, from: number) =>
            Array.from({ length: count }, (_, i) => entry(`E${from + i}`));
        const parts = [...PARTS, { text: "four", heading: null }];
        let run = startImportRun(SOURCE, parts);
        // Part 2 fails and is skipped: listed as not read, never offered again.
        run = importPartAnswered(run, 0, result({ entries: many(300, 0) }));
        run = importPartFailed(run, 1, "network");
        run = skipImportPart(run);
        run = importPartAnswered(run, 2, result({ entries: many(301, 300) }));
        expect(run.notRead).toEqual([1]);
        expect(run.leftByBound).toEqual([2, 3]);

        const next = continueImportRun(run);
        expect(next).not.toBeNull();
        expect(next!.source).toBe(run.source);
        expect(next!.parts).toEqual(parts.slice(2));
        expect(next!.partOffset).toBe(2);
        expect(next!.stage).toBe("reading");
        expect(next!.proposals).toEqual([]);
        expect(next!.notRead).toEqual([]);
        expect(next!.leftByBound).toEqual([]);
        // Part numbers go on over the whole text: "Part 3 of 4", then "Part 4 of 4".
        expect(importPartNumber(next!, 0)).toBe(3);
        expect(importPartNumber(next!, 1)).toBe(4);
        expect(importPartTotal(next!)).toBe(4);
        expect(importPartNumber(run, 0)).toBe(1);
        expect(importPartTotal(run)).toBe(4);

        // A continuation that the bound stops again continues from where it stopped.
        let again = importPartAnswered(next!, 0, result({ entries: many(600, 0) }));
        again = importPartAnswered(again, 1, result({ entries: many(1, 600) }));
        expect(again.leftByBound).toEqual([1]);
        const third = continueImportRun(again)!;
        expect(third.parts).toEqual(parts.slice(3));
        expect(importPartNumber(third, 0)).toBe(4);

        // A run that only skipped parts after failures offers nothing.
        let skipped = startImportRun(SOURCE, PARTS);
        skipped = importPartFailed(skipped, 0, "network");
        skipped = skipImportPart(skipped);
        expect(continueImportRun(skipped)).toBeNull();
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

/** A run after its parts, at the notebook query, with these proposals. */
function checkingRun(entries: ProposedEntry[]): ImportRun {
    const run = importPartAnswered(
        startImportRun(SOURCE, PARTS.slice(0, 1)),
        0,
        result({ entries }),
    );
    expect(run.stage).toBe("checking");
    return run;
}

describe("the marks and the save of an import (I4, I5)", () => {
    test("the notebook query is asked in pages of at most 50", () => {
        const run = checkingRun(
            Array.from({ length: 120 }, (_, i) => entry(`E${i}`, { body: `B${i}` })),
        );
        const pages = importCheckPages(run);
        expect(pages.map((page) => page.length)).toEqual([50, 50, 20]);
        expect(pages[2][19]).toEqual({ title: "E119", body: "B119" });
    });

    test("the comparison ignores case and runs of white space", () => {
        expect(importComparisonText("  Develop\t your\n\nPIECES ")).toBe("develop your pieces");
    });

    test("what is in the notebook and the doubles start switched off; the first is the original", () => {
        const long = "Bring every piece out before the queen moves.";
        let run = checkingRun([
            entry("Develop", { body: long }),
            entry("develop  "),
            entry("Other title", { body: `  ${long.toUpperCase()}` }),
            entry("Short one", { body: "Castle early." }),
            entry("Short two", { body: "castle  early." }),
            entry("Known"),
        ]);
        run = importChecked(run, [false, false, false, false, false, true], 10);
        expect(run.stage).toBe("comparing");
        expect(run.free).toBe(10);
        expect(run.proposals.map((p) => [p.doubleOf, p.inNotebook, p.include])).toEqual([
            [null, false, true],
            // Same title as the first.
            [0, false, false],
            // Same long body as the first.
            [0, false, false],
            // Bodies under 20 characters are not compared.
            [null, false, true],
            [null, false, true],
            [null, true, false],
        ]);
    });

    test("a body counts for the doubles from 20 characters after normalising, not from 19", () => {
        const nineteen = "abcdefghij  klmnopqr";
        const twenty = "abcdefghij klmnopqrs";
        const run = importChecked(
            checkingRun([
                entry("One", { body: nineteen }),
                entry("Two", { body: nineteen.toUpperCase() }),
                entry("Three", { body: twenty }),
                entry("Four", { body: ` ${twenty.toUpperCase()}\t` }),
            ]),
            [false, false, false, false],
            9,
        );
        expect(run.proposals.map((p) => p.doubleOf)).toEqual([null, null, null, 2]);
    });

    test("an answer of another length changes nothing, and one proposal is compared with the notebook", () => {
        const run = checkingRun([entry("A"), entry("B")]);
        expect(importChecked(run, [false], 5)).toBe(run);
        // Step 8, A3: one proposal goes on to the comparison, which also compares with the notebook.
        const single = importChecked(checkingRun([entry("A")]), [false], 5);
        expect(single.stage).toBe("comparing");
        expect(comparedProposals(single)).toHaveLength(1);
    });

    test("a failed notebook query stops before the review until it is asked again", () => {
        const failed = importCheckFailed(checkingRun([entry("A")]), "storage");
        expect(failed.stage).toBe("checkFailed");
        expect(failed.checkError).toBe("storage");
        const again = retryImportCheck(failed);
        expect(again.stage).toBe("checking");
        expect(again.checkError).toBeNull();
    });

    test("the comparison sees the start of each title and body, within its byte bound", () => {
        const run = checkingRun([
            entry("t".repeat(150), { body: "b".repeat(200), kind: "lesson" }),
            entry("Short"),
        ]);
        const [first, second] = comparedProposals(run);
        expect(first).toEqual({
            number: 0,
            kind: "lesson",
            title: "t".repeat(COMPARED_TITLE_CHARS),
            body: "b".repeat(COMPARED_BODY_CHARS),
        });
        expect(second.number).toBe(1);

        // 600 proposals in a two-byte script pass 192 KiB with whole excerpts: bodies get shorter.
        const cyrillic = checkingRun(
            Array.from({ length: MAX_IMPORT_PROPOSALS }, () =>
                entry("ж".repeat(COMPARED_TITLE_CHARS), { body: "ж".repeat(COMPARED_BODY_CHARS) }),
            ),
        );
        const sent = comparedProposals(cyrillic);
        expect(sent).toHaveLength(MAX_IMPORT_PROPOSALS);
        const bodyChars = Array.from(sent[0].body).length;
        expect(bodyChars).toBeGreaterThan(0);
        expect(bodyChars).toBeLessThan(COMPARED_BODY_CHARS);
        const bytes = sent.reduce(
            (sum, proposal) => sum + new TextEncoder().encode(JSON.stringify(proposal)).length + 1,
            0,
        );
        expect(bytes).toBeLessThanOrEqual(MAX_COMPARED_TEXT_BYTES);
    });

    test("titles get shorter too when even bodyless excerpts pass the byte bound", () => {
        const emoji = checkingRun(
            Array.from({ length: MAX_IMPORT_PROPOSALS }, () =>
                entry("♟️🏆".repeat(COMPARED_TITLE_CHARS), { body: "x" }),
            ),
        );
        const sent = comparedProposals(emoji);
        expect(sent).toHaveLength(MAX_IMPORT_PROPOSALS);
        expect(sent[0].body).toBe("");
        const titleChars = Array.from(sent[0].title).length;
        expect(titleChars).toBeGreaterThan(0);
        expect(titleChars).toBeLessThan(COMPARED_TITLE_CHARS);
        const bytes = sent.reduce(
            (sum, proposal) => sum + new TextEncoder().encode(JSON.stringify(proposal)).length + 1,
            0,
        );
        expect(bytes).toBeLessThanOrEqual(MAX_COMPARED_TEXT_BYTES);
    });

    test("keep reads again only a part the cancel ended", () => {
        const cancelled = importPartFailed(startImportRun(SOURCE, PARTS), 0, "cancelled");
        expect(keepImporting(cancelled).stage).toBe("reading");
        const failed = importPartFailed(startImportRun(SOURCE, PARTS), 0, "rateLimited");
        expect(keepImporting(failed)).toBe(failed);
        const checking = checkingRun([entry("A")]);
        expect(keepImporting(checking)).toBe(checking);
    });

    test("pairs the model named mark both proposals with the reason; skip or failure opens the review without marks", () => {
        const run = importChecked(
            checkingRun([entry("A"), entry("B"), entry("C")]),
            [false, false, false],
            9,
        );
        const compared = importCompared(run, {
            same: [{ a: 0, b: 1, reason: "Both say: develop." }],
            contradict: [{ a: 1, b: 2, reason: "Early or late castling." }],
            known: [],
        });
        expect(compared.stage).toBe("review");
        expect(compared.comparison).toBe("done");
        expect(compared.proposals[1].same).toEqual([{ other: 0, reason: "Both say: develop." }]);
        expect(compared.proposals[0].same).toEqual([{ other: 1, reason: "Both say: develop." }]);
        expect(compared.proposals[2].contradicts).toEqual([
            { other: 1, reason: "Early or late castling." },
        ]);
        // The model's marks never switch a proposal off.
        expect(compared.proposals.every((p) => p.include)).toBe(true);

        expect(importCompareEnded(run, "skipped")).toMatchObject({
            stage: "review",
            comparison: "skipped",
        });
        expect(importCompareEnded(run, "failed")).toMatchObject({
            stage: "review",
            comparison: "failed",
        });
        // A late answer after the review opened changes nothing.
        const skipped = importCompareEnded(run, "skipped");
        expect(
            importCompared(skipped, {
                same: [{ a: 0, b: 1, reason: "late" }],
                contradict: [],
                known: [],
            }),
        ).toBe(skipped);
    });

    test("a notebook entry the model named marks its proposal and leaves the switch as it is (step 8, R1.5)", () => {
        const run = importChecked(
            checkingRun([entry("A"), entry("B"), entry("C")]),
            // B is already in the notebook by the exact check and starts switched off.
            [false, true, false],
            9,
        );
        const compared = importCompared(run, {
            same: [],
            contradict: [],
            known: [
                { a: 0, title: "Rooks behind passed pawns", reason: "Same idea." },
                { a: 0, title: "Activate the rook", reason: "" },
                { a: 1, title: "B in the notebook", reason: "Same words." },
            ],
        });
        expect(compared.proposals[0].known).toEqual([
            { title: "Rooks behind passed pawns", reason: "Same idea." },
            { title: "Activate the rook", reason: "" },
        ]);
        expect(compared.proposals[0].include).toBe(true);
        // The exact match keeps its switch off; the review shows only its mark (NoteImportReview).
        expect(compared.proposals[1].inNotebook).toBe(true);
        expect(compared.proposals[1].include).toBe(false);
        expect(compared.proposals[2].known).toEqual([]);
    });

    test("the source cuts a file name of 255 characters so that it fits the notebook's bound", () => {
        const template = (name: string) => `Import, ${name}, 30 Nov 2026`;
        const name = `${"n".repeat(250)}.docx`;
        const source = importSourceText(template, name);
        expect(Array.from(source)).toHaveLength(NOTEBOOK_MAX_SOURCE_CHARS);
        expect(source.startsWith("Import, nnn")).toBe(true);
        expect(source.endsWith("…, 30 Nov 2026")).toBe(true);
        expect(importSourceText(template, "notes.docx")).toBe("Import, notes.docx, 30 Nov 2026");
    });

    test("the save takes the proposals switched on, as the editor left them", () => {
        let run = checkingRun([entry("A", { group: "G" }), entry("B")]);
        run = updateImportProposal(run, 1, { include: false });
        run = updateImportProposal(run, 0, { title: "A2", kind: "principle" });
        expect(entriesToSave(run)).toEqual([
            { kind: "principle", title: "A2", body: "", group: "G" },
        ]);

        // A double or a known entry the player switches back on is saved like any other.
        let marked = importChecked(
            checkingRun([entry("X"), entry("x"), entry("K")]),
            [false, false, true],
            9,
        );
        expect(entriesToSave(marked).map((e) => e.title)).toEqual(["X"]);
        marked = updateImportProposal(marked, 1, { include: true });
        marked = updateImportProposal(marked, 2, { include: true });
        expect(entriesToSave(marked).map((e) => e.title)).toEqual(["X", "x", "K"]);
    });
});

describe("the pictures of a Word document (plan 5c)", () => {
    const FILE: ImportSource = {
        kind: "file",
        name: "Diagrams.docx",
        text: "[picture 1] [picture 2]",
        cut: false,
        pictures: [
            { status: "readable", dataUrl: "data:image/jpeg;base64,AA" },
            { status: "notReadable" },
        ],
        picturesLeftOut: 0,
    };

    test("a picture is found by its marker's number; any other number has none", () => {
        expect(importPicture(FILE, 1)).toEqual({
            status: "readable",
            dataUrl: "data:image/jpeg;base64,AA",
        });
        expect(importPicture(FILE, 2)).toEqual({ status: "notReadable" });
        for (const number of [null, 0, 3, -1, 1.5]) expect(importPicture(FILE, number)).toBeNull();
        expect(importPicture(SOURCE, 1)).toBeNull();
    });

    test("a proposal keeps a picture number only when the import has an entry for it", () => {
        let run = startImportRun(FILE, [{ text: "[picture 1] [picture 2]", heading: null }]);
        run = importPartAnswered(
            run,
            0,
            result({
                entries: [
                    entry("A", { picture: 1 }),
                    entry("B", { picture: 2 }),
                    entry("C", { picture: 9 }),
                    entry("D"),
                ],
            }),
        );
        expect(run.proposals.map((proposal) => proposal.picture)).toEqual([1, 2, null, null]);
        // Pasted text has no pictures: a marker typed into it names none.
        let pasted = startImportRun(SOURCE, [{ text: "[picture 1]", heading: null }]);
        pasted = importPartAnswered(pasted, 0, result({ entries: [entry("A", { picture: 1 })] }));
        expect(pasted.proposals[0].picture).toBeNull();
    });
});

describe("reading, confirming and saving a picture's position (plan 5c, V3, V4)", () => {
    const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
    const KP = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
    const FILE: ImportSource = {
        kind: "file",
        name: "Diagrams.docx",
        text: "",
        cut: false,
        pictures: [
            { status: "readable", dataUrl: "data:image/jpeg;base64,AA" },
            { status: "notReadable" },
            { status: "readable", dataUrl: "data:image/jpeg;base64,BB" },
            { status: "readable", dataUrl: "data:image/jpeg;base64,CC" },
        ],
        picturesLeftOut: 0,
    };

    function reviewRun() {
        let run = startImportRun(FILE, [{ text: "x", heading: null }]);
        run = importPartAnswered(
            run,
            0,
            result({
                entries: [
                    entry("A", { kind: "note", picture: 1 }),
                    entry("B", { picture: 2 }),
                    entry("C", { picture: 3 }),
                    entry("D", { picture: 4 }),
                    entry("E"),
                ],
            }),
        );
        return run;
    }

    test("only readable pictures without a position or a shown read are read by Read all", () => {
        let run = reviewRun();
        expect(readablePicture(run, run.proposals[0])).toBe("data:image/jpeg;base64,AA");
        expect(readablePicture(run, run.proposals[1])).toBeNull();
        expect(picturesToRead(run)).toEqual([0, 2, 3]);
        run = pictureReadAnswered(run, 0, { status: "position", fen: KP, orientation: "black" });
        run = pictureReadAnswered(run, 2, { status: "noBoard" });
        run = pictureReadFailed(run, 3, "network");
        // A shown read and "no board" are answered; a failed read is read again.
        expect(picturesToRead(run)).toEqual([3]);
        expect(run.proposals[0].read).toEqual({ status: "read", fen: KP, orientation: "black" });
        expect(run.proposals[2].read).toEqual({ status: "noBoard" });
        expect(run.proposals[3].read).toEqual({ status: "failed", error: "network" });
        // A read the player stopped leaves the proposal as it was.
        expect(pictureReadFailed(run, 3, "cancelled")).toBe(run);
    });

    test("use this position makes the proposal a lesson with the normalised position; no position leaves it", () => {
        let run = reviewRun();
        run = pictureReadAnswered(run, 0, {
            status: "position",
            fen: "4k3/8/8/8/8/8/4P3/4K3 w KQkq e3 0 1",
            orientation: "black",
        });
        run = confirmPictureRead(run, 0);
        expect(run.proposals[0].kind).toBe("lesson");
        expect(run.proposals[0].read).toBeNull();
        expect(run.proposals[0].position).toEqual({ fen: KP, orientation: "black" });

        let other = pictureReadAnswered(reviewRun(), 0, {
            status: "position",
            fen: KP,
            orientation: "white",
        });
        other = dismissPictureRead(other, 0);
        expect(other.proposals[0]).toMatchObject({ kind: "note", read: null, position: null });
    });

    test("a refused change of the field is not taken; changing it back is", () => {
        let run = pictureReadAnswered(reviewRun(), 0, {
            status: "position",
            fen: START,
            orientation: "white",
        });
        // The side not to move in check: refused, so "use" changes nothing.
        run = editPictureRead(run, 0, { fen: "4k2R/8/8/8/8/8/8/4K3 w - - 0 1" });
        expect(acceptedPictureRead(run.proposals[0])).toBeNull();
        expect(confirmPictureRead(run, 0)).toEqual(run);
        run = editPictureRead(run, 0, {
            fen: "4k2R/8/8/8/8/8/8/4K3 b - - 0 1",
            orientation: "black",
        });
        expect(acceptedPictureRead(run.proposals[0])).toEqual({
            fen: "4k2R/8/8/8/8/8/8/4K3 b - - 0 1",
            orientation: "black",
        });
    });

    test("use all positions shown takes only the read positions accepted as they stand", () => {
        let run = reviewRun();
        run = pictureReadAnswered(run, 0, { status: "position", fen: KP, orientation: "white" });
        run = pictureReadAnswered(run, 2, { status: "position", fen: START, orientation: "black" });
        run = editPictureRead(run, 2, { fen: "not a fen" });
        run = pictureReadAnswered(run, 3, { status: "noBoard" });
        run = confirmAllPictureReads(run);
        expect(run.proposals.map((proposal) => proposal.position?.fen ?? null)).toEqual([
            KP,
            null,
            null,
            null,
            null,
        ]);
        expect(run.proposals[2].read).toEqual({
            status: "read",
            fen: "not a fen",
            orientation: "black",
        });
    });

    test("the save sends a lesson's position and none for a proposal that is no longer a lesson", () => {
        let run = pictureReadAnswered(reviewRun(), 0, {
            status: "position",
            fen: "4k3/8/8/8/8/8/4P3/4K3 w - e3 0 1",
            orientation: "black",
        });
        run = confirmPictureRead(run, 0);
        expect(entriesToSave(run)[0]).toEqual({
            kind: "lesson",
            title: "A",
            body: "",
            group: null,
            positionFen: KP,
            orientation: "black",
        });
        const asNote = updateImportProposal(run, 0, { kind: "note" });
        expect(entriesToSave(asNote)[0]).toEqual({
            kind: "note",
            title: "A",
            body: "",
            group: null,
        });
        // The position stays on the proposal and comes back with the kind.
        expect(entriesToSave(updateImportProposal(asNote, 0, { kind: "lesson" }))[0]).toMatchObject(
            {
                positionFen: KP,
            },
        );
        expect(entriesToSave(removeImportPosition(run, 0))[0]).not.toHaveProperty("positionFen");
    });

    test("Read all goes on after a picture's own failure, stops after three in a row and at once on any other code", () => {
        const run = reviewRun();
        let readAll = startReadAll(run);
        expect(readAll).toEqual({ total: 3, attempted: [], failuresInARow: 0 });
        expect(nextReadAllTarget(run, readAll)).toBe(0);
        for (const code of PICTURE_READ_ITEM_CODES) {
            const step = readAllStep({ total: 9, attempted: [], failuresInARow: 0 }, 1, code);
            expect(step.stop).toBeNull();
            expect(step.readAll.failuresInARow).toBe(1);
        }
        let step = readAllStep(readAll, 0, "positionUnreadable");
        step = readAllStep(step.readAll, 2, "network");
        expect(step.stop).toBeNull();
        // An answer between failures starts the count again.
        step = readAllStep(step.readAll, 3, null);
        expect(step.readAll.failuresInARow).toBe(0);
        readAll = { total: 9, attempted: [], failuresInARow: 0 };
        for (const code of ["limitExceeded", "answerCutOff"] as const) {
            step = readAllStep(readAll, 1, code);
            readAll = step.readAll;
        }
        step = readAllStep(readAll, 1, "providerTimeout");
        expect(step.stop).toEqual({ reason: "failures", error: "providerTimeout" });
        for (const code of [
            "imagesUnsupported",
            "rateLimited",
            "busy",
            "invalidInput",
            "signInAgain",
        ] as const) {
            expect(readAllStep(startReadAll(run), 0, code).stop).toEqual({
                reason: "error",
                error: code,
            });
        }
        expect(readAllStep(startReadAll(run), 0, "cancelled").stop).toEqual({ reason: "stopped" });
        // Each picture is read once per run, also a failed one.
        expect(nextReadAllTarget(run, { total: 3, attempted: [0, 2], failuresInARow: 0 })).toBe(3);
        expect(
            nextReadAllTarget(run, { total: 3, attempted: [0, 2, 3], failuresInARow: 0 }),
        ).toBeNull();
    });
});
