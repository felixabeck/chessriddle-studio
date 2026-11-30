import { describe, expect, test } from "vitest";
import type { PersonalGameNoteProposal } from "@/bindings";
import {
    GAME_NOTE_MAX_CONCLUSION_BYTES,
    GAME_NOTE_MAX_PRINCIPLE_MARKS,
    GAME_NOTE_MAX_TAKEAWAYS,
} from "./notebook";
import {
    type GameNoteProposalOverlay,
    mergeProposal,
    proposalMoveIndex,
    resolveProposal,
} from "./gameNoteProposal";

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
            principleMarks: [{ principleId: "p1", kept: false }],
        };
        const overlay = resolveProposal(proposal, START, [option(0), option(1)]);
        expect(overlay.takeaways[0].move).toEqual(option(1));
        expect(overlay.takeaways[0].categoryName).toBe("Calculation");
        expect(overlay.takeaways[1].move).toBeNull();
        expect(overlay.principleMarks).toEqual([{ principleId: "p1", kept: false }]);
    });
});

type Draft = { text: string; categoryId: string | null; movesBefore: number | null };

function merge(
    proposal: Partial<GameNoteProposalOverlay>,
    existing: {
        conclusion?: string;
        takeaways?: Draft[];
        ratings?: Record<string, "kept" | "broken" | "none">;
    } = {},
    focused: string[] = ["p1", "p2"],
) {
    return mergeProposal<Draft, "kept" | "broken" | "none">({
        existingConclusion: existing.conclusion ?? "",
        existingTakeaways: existing.takeaways ?? [],
        existingRatings: existing.ratings ?? {},
        proposal: { conclusion: "", takeaways: [], principleMarks: [], ...proposal },
        categories: [{ id: "cat-calc", name: "Calculation" }],
        focusedPrincipleIds: new Set(focused),
        makeTakeaway: (takeaway, categoryId) => ({
            text: takeaway.text,
            categoryId,
            movesBefore: takeaway.move?.movesBefore ?? null,
        }),
    });
}

describe("mergeProposal (K4)", () => {
    test("puts the proposed conclusion below an existing one", () => {
        const merged = merge({ conclusion: "New." }, { conclusion: "Old." });
        expect(merged.conclusion).toBe("Old.\n\nNew.");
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

    test("adds takeaways after the existing ones up to the bound and matches categories by name", () => {
        const existing = Array.from({ length: GAME_NOTE_MAX_TAKEAWAYS - 1 }, () => ({
            text: "x",
            categoryId: null,
            movesBefore: null,
        }));
        const merged = merge(
            {
                takeaways: [
                    { move: null, categoryName: "calculation", text: "first" },
                    { move: null, categoryName: "Unknown kind", text: "second" },
                ],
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

        const unmatched = merge({
            takeaways: [{ move: null, categoryName: "Unknown kind", text: "t" }],
        });
        expect(unmatched.takeaways[0].categoryId).toBeNull();
        expect(unmatched.cut).toBe(false);
    });

    test("marks fill only principles in focus the note does not mark yet", () => {
        const merged = merge(
            {
                principleMarks: [
                    { principleId: "p1", kept: true },
                    { principleId: "p2", kept: false },
                    { principleId: "not-in-focus", kept: true },
                ],
            },
            { ratings: { p1: "broken", p2: "none" } },
        );
        expect(merged.ratings).toEqual({ p1: "broken", p2: "broken" });
        expect(merged.cut).toBe(false);
    });

    test("marks beyond the bound are cut and said", () => {
        const focused = Array.from(
            { length: GAME_NOTE_MAX_PRINCIPLE_MARKS + 1 },
            (_, i) => `p${i}`,
        );
        const ratings = Object.fromEntries(
            focused.slice(0, GAME_NOTE_MAX_PRINCIPLE_MARKS).map((id) => [id, "kept" as const]),
        );
        const merged = merge(
            { principleMarks: [{ principleId: focused.at(-1)!, kept: false }] },
            { ratings },
            focused,
        );
        expect(Object.keys(merged.ratings)).toHaveLength(GAME_NOTE_MAX_PRINCIPLE_MARKS);
        expect(merged.cut).toBe(true);
    });
});
