import { describe, expect, test } from "vitest";
import type { GameNote, NormalizedGame, TrackingSheetEntry } from "@/bindings";
import type { GameNoteBoardSnapshot } from "@/utils/coach/notebook";
import type { SheetChoice, SheetGame } from "@/utils/coach/trackingSheet";
import {
    partsToReadAgain,
    entriesCutOnSave,
    previewOf,
    readPartsAgain,
    sheetCandidateChosen,
    sheetCandidateLoaded,
    sheetItemsSaved,
    sheetMatched,
    sheetNotesToSave,
    sheetPartAnswered,
    sheetPartFailed,
    sheetReviewUnfinished,
    type SheetRun,
    saveSheetGroups,
    sheetNotesToSaveCount,
    startSheetRun,
    stopSheetRun,
    unmatchedEntries,
    updateSheetItem,
} from "./trackingSheetImport";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const parts = [0, 1, 2, 3].map((n) => ({ text: `part ${n}`, heading: null }));

function entry(opponent: string, fields: Partial<TrackingSheetEntry> = {}): TrackingSheetEntry {
    return {
        day: "2026-10-29",
        dateText: "29.10.26",
        opponent,
        color: "black",
        result: "win",
        event: "",
        conclusion: `${opponent} conclusion`,
        takeaways: [],
        shortened: false,
        ...fields,
    };
}

function game(key: string): SheetGame {
    const snapshot: GameNoteBoardSnapshot = {
        analysisKey: key.repeat(64).slice(0, 64),
        white: "Prassas, Nikolaos",
        black: "Beck, Felix",
        date: "2026.10.29",
        dateKey: "20261029",
        result: "0-1",
        event: "Club",
        mainlinePlies: 2,
        startFen: START,
        orientation: "black",
        mainlineSan: ["e4", "c6"],
        mainlineMoves: [
            { movesBefore: 0, positionFen: START, moveSan: "e4", moveLabel: "1. e4" },
            { movesBefore: 1, positionFen: AFTER_E4, moveSan: "c6", moveLabel: "1... c6" },
        ],
    };
    return { snapshot };
}

function stored(conclusion: string): GameNote {
    return {
        ...game("a").snapshot,
        conclusion,
        principleMarks: [],
        takeaways: [],
        createdAt: 1,
        updatedAt: 1,
    } as unknown as GameNote;
}

/** The rows 7 and 8 are offered. */
const choice: SheetChoice = {
    candidates: [7, 8].map((id) => ({ row: { id } as NormalizedGame, side: "black" })),
    more: false,
};

/** A run whose four parts were read, each answering the given entries. */
function readRun(answers: TrackingSheetEntry[][]): SheetRun {
    let run = startSheetRun(parts.slice(0, answers.length));
    answers.forEach((entries, part) => {
        run = sheetPartAnswered(run, part, { entries, dropped: 0, unusable: 0 });
    });
    return run;
}

describe("reading the parts (O2 run policy)", () => {
    test("answers are kept in the document's order and an answer for another part changes nothing", () => {
        let run = startSheetRun(parts);
        expect(sheetPartAnswered(run, 2, { entries: [entry("X")], dropped: 0, unusable: 1 })).toBe(
            run,
        );
        run = sheetPartAnswered(run, 0, { entries: [entry("A")], dropped: 1, unusable: 2 });
        expect(run.queue).toEqual([1, 2, 3]);
        expect(run.dropped).toBe(1);
        expect(run.stage).toBe("reading");
        run = sheetPartAnswered(run, 1, { entries: [], dropped: 0, unusable: 3 });
        expect([run.dropped, run.unusable]).toEqual([1, 5]);
    });

    test("part failures go on until three in a row; another code stops at once", () => {
        let run = startSheetRun(parts);
        run = sheetPartFailed(run, 0, "network");
        run = sheetPartFailed(run, 1, "proposalsUnreadable");
        expect(run.stage).toBe("reading");
        run = sheetPartFailed(run, 2, "providerTimeout");
        expect(run.stage).toBe("matching");
        expect(run.stop).toEqual({ kind: "failuresInARow", error: "providerTimeout" });
        expect(run.notRead.map((item) => item.part)).toEqual([0, 1, 2]);

        const stopped = sheetPartFailed(startSheetRun(parts), 0, "keyRejected");
        expect(stopped.stage).toBe("matching");
        expect(stopped.stop).toEqual({ kind: "error", error: "keyRejected" });
        expect(stopped.notRead).toEqual([]);
    });

    test("an answer between failures resets the count", () => {
        let run = startSheetRun(parts);
        run = sheetPartFailed(run, 0, "network");
        run = sheetPartFailed(run, 1, "network");
        run = sheetPartAnswered(run, 2, { entries: [], dropped: 0, unusable: 0 });
        run = sheetPartFailed(run, 3, "network");
        expect(run.failuresInARow).toBe(1);
        expect(run.stage).toBe("matching");
        expect(run.stop).toBeNull();
    });

    test("read again reads exactly the failed parts and those a stop left, keeping the review", () => {
        let run = startSheetRun(parts);
        run = sheetPartAnswered(run, 0, { entries: [entry("A")], dropped: 0, unusable: 0 });
        run = sheetPartFailed(run, 1, "network");
        run = stopSheetRun(run);
        run = sheetMatched(run, [0], [{ kind: "none", reason: "notFound" }]);
        expect(run.stage).toBe("review");
        expect(partsToReadAgain(run)).toEqual([1, 2, 3]);
        const again = readPartsAgain(run);
        expect(again.queue).toEqual([1, 2, 3]);
        expect(again.stage).toBe("reading");
        expect(again.items).toHaveLength(1);
        const read = sheetPartAnswered(again, 1, {
            entries: [entry("B")],
            dropped: 0,
            unusable: 0,
        });
        expect(unmatchedEntries(read)).toEqual([1]);
    });
});

describe("the review and the save (O3, O4)", () => {
    test("a matched entry is laid onto its game; others cannot be switched on", () => {
        let run = readRun([
            [
                entry("A", {
                    takeaways: [
                        { moveNumber: 1, side: "black", category: null, text: "c6 war gut" },
                        { moveNumber: 30, side: "white", category: null, text: "off the line" },
                    ],
                }),
                entry("B"),
            ],
        ]);
        run = sheetMatched(
            run,
            [0, 1],
            [
                { kind: "matched", game: game("a"), existing: null },
                { kind: "none", reason: "notFound" },
            ],
        );
        const [a, b] = run.items;
        expect(a.include).toBe(true);
        expect(a.takeaways[0].move?.moveSan).toBe("c6");
        expect(a.takeaways[1].move).toBeNull();
        expect(b.include).toBe(false);
        expect(updateSheetItem(run, 1, { include: true }).items[1].include).toBe(false);
    });

    test("the payload holds the reviewed content, never the stored note", () => {
        let run = readRun([[entry("A")]]);
        run = sheetMatched(
            run,
            [0],
            [{ kind: "matched", game: game("a"), existing: stored("Played too fast.") }],
        );
        run = updateSheetItem(run, 0, { conclusion: "Zeiteinteilung mittel. (checked)" });
        const groups = sheetNotesToSave(run)!;
        expect(groups).toHaveLength(1);
        expect(groups[0].payload.conclusion).toBe("Zeiteinteilung mittel. (checked)");
        expect(groups[0].payload.principleMarks).toEqual([]);
        expect(groups[0].payload.orientation).toBe("black");
        // The preview shows the merge; the save does not send it.
        expect(previewOf(run.items[0])?.conclusion).toBe(
            "Played too fast.\n\nZeiteinteilung mittel. (checked)",
        );
    });

    test("entries for the same game, also after a chosen candidate, become one note (CR-2)", () => {
        let run = readRun([
            [
                entry("A", {
                    conclusion: "C1",
                    takeaways: [{ moveNumber: 1, side: "black", category: null, text: "c6 first" }],
                }),
                entry("A", {
                    conclusion: "C2",
                    day: null,
                    takeaways: [
                        { moveNumber: 1, side: "black", category: null, text: "c6 again" },
                        { moveNumber: 1, side: "white", category: null, text: "e4 note" },
                    ],
                }),
            ],
        ]);
        run = sheetMatched(
            run,
            [0, 1],
            [
                { kind: "matched", game: game("a"), existing: null },
                { kind: "choose", ...choice },
            ],
        );
        run = sheetCandidateChosen(run, 1, 7);
        expect(run.items[1].choosing).toEqual({ status: "loading" });
        run = sheetCandidateLoaded(run, 1, 7, { game: game("a"), existing: null });
        expect(run.items[1].match.kind).toBe("matched");
        const groups = sheetNotesToSave(run)!;
        expect(groups).toHaveLength(1);
        expect(groups[0].entries).toEqual([0, 1]);
        expect(groups[0].payload.conclusion).toBe("C1\n\nC2");
        // Takeaways of the same move are merged into one (the note keeps them in move order).
        expect(
            groups[0].payload.takeaways.map((takeaway) => [takeaway.moveSan, takeaway.text]),
        ).toEqual([
            ["e4", "e4 note"],
            ["c6", "c6 first\nc6 again"],
        ]);
        expect(sheetNotesToSaveCount(run)).toBe(1);
    });

    test("the entries of a game whose note cannot hold all their text are named (f-20261224-74)", () => {
        const long = (letter: string, length: number) => letter.repeat(length);
        const run = sheetMatched(
            readRun([
                [
                    entry("A", { conclusion: long("a", 900) }),
                    entry("B", { conclusion: long("b", 2_500) }),
                    entry("B", { conclusion: long("c", 2_500), day: null }),
                    entry("C", { conclusion: "Fits." }),
                ],
            ]),
            [0, 1, 2, 3],
            [
                { kind: "matched", game: game("a"), existing: stored(long("s", 3_900)) },
                { kind: "matched", game: game("b"), existing: null },
                { kind: "matched", game: game("b"), existing: null },
                { kind: "matched", game: game("c"), existing: stored("Played too fast.") },
            ],
        );
        expect([...entriesCutOnSave(run)]).toEqual([0, 1, 2]);
        // An entry that is not saved cuts nothing, and what is left of its game fits.
        const less = updateSheetItem(run, 2, { include: false });
        expect([...entriesCutOnSave(less)]).toEqual([0]);
        // Once the first entry of the game is stored, the second meets its note.
        const later = updateSheetItem(sheetItemsSaved(less, [0, 1]), 2, { include: true });
        expect([...entriesCutOnSave(later)]).toEqual([2]);
        expect(previewOf(later.items[2])?.conclusion.startsWith(long("b", 2_500))).toBe(true);
        expect(previewOf(later.items[1])).toBeNull();
    });

    test("a later entry of a game that had a note meets that note with the entry saved before", () => {
        const long = (letter: string, length: number) => letter.repeat(length);
        const match = () => ({
            kind: "matched" as const,
            game: game("a"),
            existing: stored(long("s", 2_000)),
        });
        let run = sheetMatched(
            readRun([
                [
                    entry("A", { conclusion: long("a", 1_500) }),
                    entry("A", { conclusion: long("b", 1_000), day: null }),
                ],
            ]),
            [0, 1],
            [match(), match()],
        );
        run = sheetItemsSaved(updateSheetItem(run, 1, { include: false }), [0]);
        run = updateSheetItem(run, 1, { include: true });
        expect([...entriesCutOnSave(run)]).toEqual([1]);
        expect(previewOf(run.items[1])?.conclusion.slice(0, 3_502)).toBe(
            `${long("s", 2_000)}\n\n${long("a", 1_500)}`,
        );
    });

    test("a takeaway that does not fit into the stored one counts as cut too", () => {
        const takeaway = (text: string) => [
            { moveNumber: 1, side: "white" as const, category: null, text },
        ];
        const note = {
            ...stored("Played too fast."),
            takeaways: [{ id: "t", movesBefore: 0, categoryId: null, text: "s".repeat(900) }],
        } as unknown as GameNote;
        const run = sheetMatched(
            readRun([[entry("A", { takeaways: takeaway("n".repeat(200)) })]]),
            [0],
            [{ kind: "matched", game: game("a"), existing: note }],
        );
        expect([...entriesCutOnSave(run)]).toEqual([0]);
        const without = updateSheetItem(run, 0, { takeaways: [] });
        expect(entriesCutOnSave(without).size).toBe(0);
    });

    test("a failed candidate load keeps the choice; saved items are left out of a later save", () => {
        let run = readRun([[entry("A"), entry("B")]]);
        run = sheetMatched(
            run,
            [0, 1],
            [
                { kind: "matched", game: game("a"), existing: null },
                { kind: "choose", ...choice },
            ],
        );
        run = sheetCandidateLoaded(sheetCandidateChosen(run, 1, 7), 1, 7, null);
        expect(run.items[1].choosing).toEqual({ status: "failed" });
        expect(run.items[1].match.kind).toBe("choose");
        run = sheetItemsSaved(run, [0]);
        expect(run.items[0]).toMatchObject({ saved: true, include: false });
        expect(sheetNotesToSave(run)).toEqual([]);
        // A saved item is no longer edited.
        expect(updateSheetItem(run, 0, { include: true }).items[0].include).toBe(false);
    });
});

describe("the order of the entries and the chunked save (CR1 repairs)", () => {
    test("reading a failed part again never re-points an item to another entry", () => {
        let run = startSheetRun(parts.slice(0, 3));
        run = sheetPartAnswered(run, 0, { entries: [entry("A")], dropped: 0, unusable: 0 });
        run = sheetPartFailed(run, 1, "network");
        run = sheetPartAnswered(run, 2, { entries: [entry("C")], dropped: 0, unusable: 0 });
        run = sheetMatched(
            run,
            [0, 1],
            [
                { kind: "none", reason: "notFound" },
                { kind: "matched", game: game("c"), existing: null },
            ],
        );
        run = updateSheetItem(run, 1, { conclusion: "C edited" });
        run = readPartsAgain(run);
        run = sheetPartAnswered(run, 1, { entries: [entry("B")], dropped: 0, unusable: 0 });
        expect(unmatchedEntries(run)).toEqual([2]);
        run = sheetMatched(run, unmatchedEntries(run), [{ kind: "none", reason: "notFound" }]);
        // Each item still belongs to its own entry: C keeps its game and its edit, and the review
        // follows the sheet's order.
        expect(
            run.items.map((item) => [run.entries[item.entry].entry.opponent, item.conclusion]),
        ).toEqual([
            ["A", "A conclusion"],
            ["B", "B conclusion"],
            ["C", "C edited"],
        ]);
        expect(run.items[2].match.kind).toBe("matched");
    });

    test("a later failing call keeps what the earlier calls stored and reports it", async () => {
        let run = readRun([[entry("A"), entry("B"), entry("C")]]);
        run = sheetMatched(
            run,
            [0, 1, 2],
            [
                { kind: "matched", game: game("a"), existing: null },
                { kind: "matched", game: game("b"), existing: null },
                { kind: "matched", game: game("c"), existing: null },
            ],
        );
        const groups = sheetNotesToSave(run)!;
        const calls: number[] = [];
        const progress: number[] = [];
        const outcome = await saveSheetGroups(
            groups,
            { created: 0, merged: 0, unchanged: 0 },
            async (notes) => {
                calls.push(notes.length);
                if (calls.length === 2) throw new Error("full");
                return { created: notes.length, merged: 0, unchanged: 0 };
            },
            (entries, total) => {
                run = sheetItemsSaved(run, entries);
                progress.push(total.created);
            },
            2,
        );
        expect(calls).toEqual([2, 1]);
        expect(progress).toEqual([2]);
        expect(outcome.status).toBe("failed");
        expect(run.items.map((item) => item.saved)).toEqual([true, true, false]);
        // A retry sends only the note not stored yet.
        expect(sheetNotesToSave(run)!.map((group) => group.entries)).toEqual([[2]]);
    });

    test("a failing note query for a chosen game is the notebook's failure", () => {
        let run = readRun([[entry("A")]]);
        run = sheetMatched(run, [0], [{ kind: "choose", ...choice }]);
        run = sheetCandidateLoaded(sheetCandidateChosen(run, 0, 7), 0, 7, {
            notesFailed: "storage",
        });
        expect(run.items[0].choosing).toEqual({ status: "notesFailed", error: "storage" });
        expect(run.items[0].match.kind).toBe("choose");
    });

    test("a pick can be changed until the item is saved, and the player's edits stay", () => {
        const takeaways = [
            { moveNumber: 1, side: "white" as const, category: null, text: "e4 note" },
            { moveNumber: 1, side: "black" as const, category: null, text: "c6 note" },
        ];
        let run = sheetMatched(
            readRun([[entry("A", { takeaways })]]),
            [0],
            [{ kind: "choose", ...choice }],
        );
        expect(sheetReviewUnfinished(run)).toBe(true);
        run = sheetCandidateChosen(run, 0, 7);
        // While one game loads, no other pick is taken.
        expect(sheetCandidateChosen(run, 0, 8).items[0].choice?.pickedRow).toBe(7);
        run = sheetCandidateLoaded(run, 0, 7, { game: game("a"), existing: null });
        expect(run.items[0].choice).toEqual({ ...choice, pickedRow: 7 });
        run = updateSheetItem(run, 0, {
            conclusion: "Edited",
            takeaways: run.items[0].takeaways.slice(1),
        });

        run = sheetCandidateChosen(run, 0, 8);
        // The first pick is given up at once: nothing is saved to it.
        expect(sheetNotesToSave(run)).toEqual([]);
        // An answer for the game picked before changes nothing.
        expect(
            sheetCandidateLoaded(run, 0, 7, { game: game("a"), existing: null }).items[0].match
                .kind,
        ).toBe("choose");
        // A failing load keeps the edits for the next pick, also of the same game.
        run = sheetCandidateLoaded(run, 0, 8, null);
        expect(run.items[0].choice?.pickedRow).toBeNull();
        run = sheetCandidateChosen(run, 0, 8);
        run = sheetCandidateLoaded(run, 0, 8, { game: game("b"), existing: null });
        const [group] = sheetNotesToSave(run)!;
        expect(group.payload.analysisKey).toBe(game("b").snapshot.analysisKey);
        expect(group.payload.conclusion).toBe("Edited");
        expect(group.payload.takeaways.map((takeaway) => takeaway.text)).toEqual(["c6 note"]);

        run = sheetItemsSaved(run, [0]);
        expect(sheetCandidateChosen(run, 0, 7)).toEqual(run);
        expect(sheetReviewUnfinished(run)).toBe(false);
    });

    test("a game chosen for an entry and loaded during a save stays, and meets the saved note", () => {
        let run = sheetMatched(
            readRun([[entry("A", { conclusion: "C1" }), entry("A", { conclusion: "C2" })]]),
            [0, 1],
            [
                { kind: "matched", game: game("a"), existing: null },
                { kind: "choose", ...choice },
            ],
        );
        run = sheetCandidateChosen(run, 1, 7);
        const stored = sheetNotesToSave(run)!.flatMap((group) => group.entries);
        expect(stored).toEqual([0]);
        run = sheetCandidateLoaded(run, 1, 7, { game: game("a"), existing: null });
        run = sheetItemsSaved(run, stored);
        expect(run.items.map((item) => [item.match.kind, item.saved, item.include])).toEqual([
            ["matched", true, false],
            ["matched", false, true],
        ]);
        // The stored note holds the first entry only.
        expect(previewOf(run.items[1])?.conclusion).toBe("C1\n\nC2");
    });

    test("parts not read keep the review unfinished; an entry without a game does not", () => {
        const none = { kind: "none", reason: "notFound" } as const;
        const done = sheetMatched(readRun([[entry("A")]]), [0], [none]);
        expect(sheetReviewUnfinished(done)).toBe(false);
        let run = sheetPartFailed(startSheetRun(parts.slice(0, 1)), 0, "network");
        run = sheetMatched(run, [], []);
        expect(sheetReviewUnfinished(run)).toBe(true);
    });
});
