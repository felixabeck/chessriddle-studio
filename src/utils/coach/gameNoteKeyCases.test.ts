import { describe, expect, test, vi } from "vitest";
import type { Token } from "@/bindings";
import cases from "./gameNoteKeyCases.json";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));

const { parsePgnTokens, getMainLine } = await import("@/utils/chess");
const { computeAnalysisKeyFromRoot, computeReviewDateKey } = await import("./reviewDocuments");
const { buildGameNoteSnapshotFromTree, validateLessonPosition } = await import("./notebook");
const { resolveProposal } = await import("./gameNoteProposal");

/**
 * The renderer's half of the game identity cases (Coach write access, area 1, D): the native
 * twin in `src-tauri/src/coach/game_note_game.rs` reads the same file. The tokens are what the
 * native lexer yields for `moves`, which the native test checks.
 */
describe("game note identity cases", () => {
    test.each(cases)("$name", async (c) => {
        expect(computeReviewDateKey(c.date)).toBe(c.dateKey);
        const { tree } = parsePgnTokens(c.tokens as Token[], c.fen);
        const snapshot = await buildGameNoteSnapshotFromTree(tree);
        const overlay = resolveProposal(
            {
                conclusion: "",
                principleMarks: [],
                takeaways: c.takeaways.map((t) => ({
                    moveNumber: t.moveNumber,
                    side: t.side as "white" | "black",
                    category: null,
                    text: "t",
                })),
            },
            tree.root.fen,
            snapshot?.mainlineMoves ?? [],
        );
        const observed = snapshot
            ? {
                  analysisKey: await computeAnalysisKeyFromRoot(tree.root),
                  rootFen: tree.root.fen,
                  plies: getMainLine(tree.root).length,
                  resolved: overlay.takeaways.map(({ move }) => {
                      if (!move) return null;
                      const check = validateLessonPosition(move.positionFen);
                      return {
                          movesBefore: move.movesBefore,
                          positionFen: check.status === "ok" ? check.fen : null,
                          moveSan: move.moveSan,
                          moveLabel: move.moveLabel,
                      };
                  }),
              }
            : { analysisKey: null, rootFen: null, plies: 0, resolved: [] };
        expect(observed).toEqual({
            analysisKey: c.analysisKey,
            rootFen: c.rootFen,
            plies: c.plies,
            resolved: c.takeaways.map((t) => t.resolved),
        });
    });
});
