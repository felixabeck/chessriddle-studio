import { describe, expect, test } from "vitest";
import type { PersonalGameNoteProposal } from "@/bindings";
import {
    GAME_NOTE_MAX_CONCLUSION_BYTES,
    GAME_NOTE_MAX_TAKEAWAY_TEXT_BYTES,
    GAME_NOTE_MAX_TAKEAWAYS,
} from "./notebook";
import {
    type MergeableNote,
    mergeConclusion,
    mergeNotes,
    proposalMoveIndex,
    resolveProposal,
} from "./gameNoteProposal";
// The cases the native `merge_conclusion` and `merge_takeaway` tests read as well (step 11b, T5).
import conclusionCases from "./gameNoteConclusionMergeCases.json";
import mergeCases from "./gameNoteMergeCases.json";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
// Black to move at move 12.
const BLACK_AT_12 = "r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N2N2/PP2BPPP/R2QKB1R b KQ - 3 12";

describe("proposalMoveIndex", () => {
    test("counts from the standard start", () => {
        expect(proposalMoveIndex(START, 1, "white")).toBe(0);
        expect(proposalMoveIndex(START, 1, "black")).toBe(1);
        expect(proposalMoveIndex(START, 23, "black")).toBe(45);
    });

    test("a game that starts with Black to move at a later number maps from its root", () => {
        expect(proposalMoveIndex(BLACK_AT_12, 12, "black")).toBe(0);
        expect(proposalMoveIndex(BLACK_AT_12, 13, "white")).toBe(1);
        expect(proposalMoveIndex(BLACK_AT_12, 12, "white")).toBeNull();
        expect(proposalMoveIndex(BLACK_AT_12, 3, "black")).toBeNull();
    });
});

const option = (movesBefore: number) => ({
    movesBefore,
    positionFen: `fen-${movesBefore}`,
    moveSan: `san-${movesBefore}`,
    moveLabel: `label-${movesBefore}`,
});

describe("resolveProposal", () => {
    test("a takeaway whose move is not on the main line becomes one for the whole game", () => {
        const proposal: PersonalGameNoteProposal = {
            conclusion: "c",
            takeaways: [
                { moveNumber: 1, side: "black", category: "Calculation", text: "a" },
                { moveNumber: 30, side: "white", category: null, text: "b" },
            ],
            shortened: false,
        };
        const overlay = resolveProposal(proposal, START, [option(0), option(1)]);
        expect(overlay.takeaways[0].move).toEqual(option(1));
        expect(overlay.takeaways[0].categoryName).toBe("Calculation");
        expect(overlay.takeaways[1].move).toBeNull();
    });
});

type Draft = { text: string; categoryId: string | null; movesBefore: number | null };

function merge(later: Partial<MergeableNote<Draft>>, first: Partial<MergeableNote<Draft>> = {}) {
    const empty = { conclusion: "", takeaways: [] };
    return mergeNotes<Draft>({ ...empty, ...first }, { ...empty, ...later });
}

const takeaway = (
    movesBefore: number | null,
    text: string,
    categoryId: string | null = null,
): Draft => ({ text, categoryId, movesBefore });

const bytes = (text: string) => new TextEncoder().encode(text).length;

describe("mergeNotes (K4)", () => {
    test("puts the proposed conclusion below an existing one", () => {
        const merged = merge({ conclusion: "New." }, { conclusion: "Old." });
        expect(merged.conclusion).toBe("Old.\n\nNew.");
        expect(merged.cut).toBe(false);
    });

    test("adds only the paragraphs of the proposed conclusion that the note does not hold", () => {
        const merged = merge({ conclusion: "Old.\n\nNew." }, { conclusion: "Old." });
        expect(merged.conclusion).toBe("Old.\n\nNew.");
        expect(merge({ conclusion: "Old." }, { conclusion: "Old." }).conclusion).toBe("Old.");
    });

    test("merges conclusions by the cases the native import shares", () => {
        expect(conclusionCases.length).toBeGreaterThanOrEqual(6);
        // `{A4093}` stands for 4,093 letters a, so the case reaches the bound.
        const fill = "a".repeat(GAME_NOTE_MAX_CONCLUSION_BYTES - 3);
        for (const sample of conclusionCases) {
            const first = sample.first.replace("{A4093}", fill);
            const expected = sample.merged.replace("{A4093}", fill);
            const merged = mergeConclusion(first, sample.later);
            expect({ name: sample.name, text: merged.text }).toEqual({
                name: sample.name,
                text: expected,
            });
            expect(merged.cut).toBe(sample.name.includes("cut"));
        }
    });

    test("a whole-game takeaway the note already holds adds nothing", () => {
        const merged = merge(
            { takeaways: [takeaway(null, "Druck aufgebaut")] },
            {
                takeaways: [
                    { text: "Gut: Druck aufgebaut", categoryId: "cat-calc", movesBefore: null },
                ],
            },
        );
        expect(merged.takeaways).toEqual([
            { text: "Gut: Druck aufgebaut", categoryId: "cat-calc", movesBefore: null },
        ]);
        expect(merged.cut).toBe(false);
    });

    test("cuts the joined conclusion to its bound and says so", () => {
        const merged = merge(
            { conclusion: "ä".repeat(GAME_NOTE_MAX_CONCLUSION_BYTES) },
            { conclusion: "Old." },
        );
        expect(new TextEncoder().encode(merged.conclusion).length).toBeLessThanOrEqual(
            GAME_NOTE_MAX_CONCLUSION_BYTES,
        );
        expect(merged.conclusion.startsWith("Old.")).toBe(true);
        expect(merged.cut).toBe(true);
    });

    test("adds whole-game takeaways after the existing ones up to the bound", () => {
        const existing = Array.from({ length: GAME_NOTE_MAX_TAKEAWAYS - 1 }, () => ({
            text: "x",
            categoryId: null,
            movesBefore: null,
        }));
        const merged = merge(
            {
                takeaways: [takeaway(null, "first", "cat-calc"), takeaway(null, "second")],
            },
            { takeaways: existing },
        );
        expect(merged.takeaways).toHaveLength(GAME_NOTE_MAX_TAKEAWAYS);
        expect(merged.takeaways.at(-1)).toEqual({
            text: "first",
            categoryId: "cat-calc",
            movesBefore: null,
        });
        expect(merged.cut).toBe(true);
    });

    test("merges a proposed takeaway into the note's takeaway of the same move by the shared cases", () => {
        expect(mergeCases.length).toBeGreaterThanOrEqual(9);
        for (const sample of mergeCases) {
            // The note's takeaway at 22.b4 and the later one for the same move.
            const merged = merge(
                { takeaways: [takeaway(42, sample.later.text, sample.later.category)] },
                { takeaways: [takeaway(42, sample.first.text, sample.first.category)] },
            );
            // The case's name goes with each comparison, so a failure names its case.
            expect({ name: sample.name, takeaways: merged.takeaways, cut: merged.cut }).toEqual({
                name: sample.name,
                takeaways: [
                    {
                        text: sample.merged.text,
                        categoryId: sample.merged.category,
                        movesBefore: 42,
                    },
                ],
                cut: sample.merged.cut,
            });
            // The player's words come first and are never changed.
            const text = merged.takeaways[0].text;
            expect({
                name: sample.name,
                playersWordsFirst: text.startsWith(sample.first.text),
                withinBound: bytes(text) <= GAME_NOTE_MAX_TAKEAWAY_TEXT_BYTES,
            }).toEqual({ name: sample.name, playersWordsFirst: true, withinBound: true });
        }
    });

    test("keeps the note's kind of mistake, takes the proposal's for a takeaway without one, and keeps other moves apart", () => {
        const merged = merge(
            {
                takeaways: [
                    takeaway(42, "Bh6 was the answer.", "cat-calc"),
                    takeaway(43, "Black's reply.", "cat-calc"),
                    takeaway(10, "An early idea.", "cat-calc"),
                ],
            },
            {
                takeaways: [
                    { text: "Candidate move missed.", categoryId: "cat-own", movesBefore: 42 },
                    { text: "Black's move.", categoryId: null, movesBefore: 43 },
                ],
            },
        );
        expect(merged.takeaways).toEqual([
            {
                text: "Candidate move missed.\nBh6 was the answer.",
                categoryId: "cat-own",
                movesBefore: 42,
            },
            { text: "Black's move.\nBlack's reply.", categoryId: "cat-calc", movesBefore: 43 },
            { text: "An early idea.", categoryId: "cat-calc", movesBefore: 10 },
        ]);
        expect(merged.cut).toBe(false);
    });

    test("never merges whole-game takeaways", () => {
        const merged = merge(
            { takeaways: [takeaway(null, "About the game.")] },
            { takeaways: [{ text: "About the game too.", categoryId: null, movesBefore: null }] },
        );
        expect(merged.takeaways.map((takeaway) => takeaway.text)).toEqual([
            "About the game too.",
            "About the game.",
        ]);
    });

    test("merges into a note that already holds the most takeaways, and cuts only the added text", () => {
        const full: Draft[] = Array.from({ length: GAME_NOTE_MAX_TAKEAWAYS }, (_, index) => ({
            text: index === 7 ? "p".repeat(GAME_NOTE_MAX_TAKEAWAY_TEXT_BYTES - 5) : `Move ${index}`,
            categoryId: null,
            movesBefore: index,
        }));
        const merged = merge(
            {
                takeaways: [
                    takeaway(3, "More about move 3."),
                    // A new move does not fit, and the merges after it still happen.
                    takeaway(99, "A new move does not fit."),
                    takeaway(7, "This does not fit after the player's long text."),
                ],
            },
            { takeaways: full },
        );
        expect(merged.takeaways).toHaveLength(GAME_NOTE_MAX_TAKEAWAYS);
        expect(merged.takeaways[3].text).toBe("Move 3\nMore about move 3.");
        // The player's text at the bound stays whole; only the Coach's words are cut.
        expect(merged.takeaways[7].text.startsWith(full[7].text)).toBe(true);
        expect(merged.takeaways[7].text).toBe(`${full[7].text}\nThis`);
        expect(merged.takeaways.some((takeaway) => takeaway.movesBefore === 99)).toBe(false);
        expect(merged.cut).toBe(true);
    });
});
