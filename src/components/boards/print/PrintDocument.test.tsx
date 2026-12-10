import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { moveNotationTypeAtom } from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "de-DE", resolvedLanguage: "de-DE" },
  }),
}));
vi.mock("@/components/common/Comment", () => {
  const Comment = ({
    comment,
    coach,
  }: {
    comment: string;
    annotatedNode?: unknown;
    coach?: boolean;
  }) => (
    <span data-comment data-coach={coach ? "" : undefined}>
      {comment}
    </span>
  );
  return {
    default: Comment,
    MoveComments: ({
      comment,
      coachComment,
      annotatedNode,
    }: {
      comment?: string;
      coachComment?: string;
      annotatedNode?: any;
    }) => (
      <>
        {comment && <Comment comment={comment} annotatedNode={annotatedNode} />}
        {coachComment && <Comment comment={coachComment} annotatedNode={annotatedNode} coach />}
      </>
    ),
  };
});
vi.mock("@/chessground/Chessground", () => ({
  Chessground: (props: { fen: string; orientation: string; lastMove?: string[] }) => (
    <div
      data-chessground
      data-fen={props.fen}
      data-orientation={props.orientation}
      data-last-move={props.lastMove?.join("")}
    />
  ),
}));

import { PrintDocument, PrintDocumentHost, type PrintSnapshot } from "./PrintDocument";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

let host: HTMLDivElement;
let root: Root;
let tree: TreeStore;
let jotai: ReturnType<typeof createStore>;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  tree = createTreeStore();
  jotai = createStore();
  jotai.set(moveNotationTypeAtom, "letters");
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function play(...sans: string[]) {
  for (const san of sans) tree.getState().makeMove({ payload: san });
  return tree.getState().position;
}

const HEADERS: GameHeaders = {
  id: 0,
  fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
  event: "Club Championship",
  site: "?",
  date: "2026.11.30",
  round: "5",
  white: "Anna",
  white_elo: 1850,
  black: "Ben",
  black_elo: 0,
  result: "1-0",
  eco: "C20",
};

function snapshot(overrides: Partial<PrintSnapshot> = {}): PrintSnapshot {
  return {
    root: tree.getState().root,
    headers: HEADERS,
    orientation: "white",
    moveHighlight: true,
    includeEvaluations: false,
    ...overrides,
  };
}

async function render(snap: PrintSnapshot) {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={jotai}>
          <PrintDocument snapshot={snap} />
        </Provider>
      </MantineProvider>,
    ),
  );
}

const moves = () =>
  [...host.querySelectorAll<HTMLElement>("[data-print-move]")].map((move) => move.textContent);
const comments = () =>
  [...host.querySelectorAll<HTMLElement>("[data-comment]")].map((comment) => comment.textContent);
const diagrams = () => [...host.querySelectorAll<HTMLElement>("[data-print-diagram]")];

/** A copy of the tree the test may annotate directly; the store's tree is frozen. */
function editableRoot(): TreeNode {
  return structuredClone(tree.getState().root);
}

test("the header names the players, rating when known, the event details, result and ECO", async () => {
  await render(snapshot());
  const header = host.querySelector("[data-print-header]")!;
  expect(header.querySelector("h1")?.textContent).toBe("Anna (1850) – Ben");
  const details = [...header.querySelectorAll("p")].map((line) => line.textContent);
  // "?" fields are left out, as the notation leaves them out.
  expect(details).toEqual(["Club Championship · GameInfo.Round 5 · 2026.11.30", "1-0 · C20"]);
});

test("unknown event details and ECO are left out entirely", async () => {
  await render(
    snapshot({
      headers: { ...HEADERS, event: "?", site: "", round: "?", date: null, eco: "?" },
    }),
  );
  const details = [...host.querySelectorAll("[data-print-header] p")].map(
    (line) => line.textContent,
  );
  expect(details).toEqual(["1-0"]);
});

test("a game without a result prints only its ECO, and no line when the ECO is unknown too", async () => {
  const headerLines = () =>
    [...host.querySelectorAll("[data-print-header] p")].map((line) => line.textContent);
  const opening: GameHeaders = {
    ...HEADERS,
    event: "?",
    site: "",
    round: "?",
    date: null,
    result: "*",
  };

  await render(snapshot({ headers: { ...opening, eco: "B03" } }));
  // "*" means "no result": an opening file prints no stray character before the ECO.
  expect(headerLines()).toEqual(["B03"]);

  await render(snapshot({ headers: { ...opening, eco: "?" } }));
  expect(headerLines()).toEqual([]);
});

test("a comment before the first move and a variation's opening comment print in place", async () => {
  play("e4", "e5");
  tree.getState().goToMove([]);
  tree.getState().setComment("Before the game");
  tree.getState().goToMove([0]);
  tree.getState().makeMove({ payload: "c5" });
  tree.getState().setStartingComment("Also possible");
  await render(snapshot());

  expect(comments()).toEqual(["Before the game", "Also possible"]);
  const opening = host.querySelectorAll("[data-comment]")[1];
  // The opening comment sits in the variation, directly before its first move.
  expect(opening.nextElementSibling?.textContent).toBe("1...c5");
});

test("the Coach's comments print after the player's, at a move and under a diagram", async () => {
  play("e4", "e5", "Nf3");
  tree.getState().goToMove([0, 0]);
  tree.getState().toggleDiagram();
  const annotated = editableRoot();
  const e4 = annotated.children[0];
  e4.comment = "Mine.";
  e4.coachComment = "The Coach's.";
  e4.children[0].coachComment = "Under the board.";
  await render(snapshot({ root: annotated }));

  const printed = [...host.querySelectorAll<HTMLElement>("[data-comment]")].map((comment) => [
    comment.textContent,
    comment.dataset.coach ?? null,
  ]);
  expect(printed).toEqual([
    ["Mine.", null],
    ["The Coach's.", ""],
    ["Under the board.", ""],
  ]);
  expect(diagrams()[0].textContent).toContain("Under the board.");
});

test("a diagram follows the tab's orientation and highlight setting, indented in a variation", async () => {
  play("e4", "e5");
  tree.getState().goToMove([0]);
  tree.getState().makeMove({ payload: "c5" });
  tree.getState().toggleDiagram();
  await render(snapshot({ orientation: "black", moveHighlight: false }));

  expect(diagrams()).toHaveLength(1);
  const board = diagrams()[0].querySelector<HTMLElement>("[data-chessground]")!;
  expect(board.dataset.orientation).toBe("black");
  expect(board.dataset.lastMove).toBeUndefined();
  expect(diagrams()[0].style.getPropertyValue("--print-depth")).toBe("1");
});

test("the game end line carries the termination and notes analysis after the game", async () => {
  play("e4", "e5", "Nf3");
  tree.getState().setGameEnd([0, 0]);
  await render(snapshot({ headers: { ...HEADERS, other: { Termination: "Time forfeit" } } }));
  const end = host.querySelector("[data-notation-game-end]")?.textContent;
  expect(end).toContain("1-0");
  expect(end).toContain("Time forfeit");
  expect(end).toContain("Notation.AnalysisAfterGame");
});

test("a game end on an unfinished game prints no stray result token", async () => {
  play("e4", "e5");
  tree.getState().setGameEnd([0, 0]);
  await render(
    snapshot({ headers: { ...HEADERS, result: "*", other: { Termination: "Time forfeit" } } }),
  );
  const end = host.querySelector("[data-notation-game-end]")?.textContent;
  expect(end).not.toContain("*");
  expect(end).toContain("Time forfeit");
  expect(end).not.toMatch(/^ ·/);
});

test("an unknown player prints the side's name instead of a question mark", async () => {
  await render(snapshot({ headers: { ...HEADERS, white: "?", white_elo: null } }));
  expect(host.querySelector("h1")?.textContent).toBe("Common.WHITE – Ben");
});

test("every variation and comment prints, numbered like the notation, in the app's piece letters", async () => {
  play("e4", "e5", "Nf3");
  tree.getState().goToMove([0, 0]);
  tree.getState().setComment("The main idea");
  tree.getState().makeMove({ payload: "Nc3" });
  await render(snapshot());

  // German piece letters (S = Springer); the variation's first Black-to-White move is numbered.
  expect(moves()).toEqual(["1.e4", "e5", "2.Sf3", "2.Sc3"]);
  expect(comments()).toEqual(["The main idea"]);
  const variation = host.querySelectorAll("[data-print-move]")[3].parentElement!;
  expect(variation.style.getPropertyValue("--print-depth")).toBe("1");
});

test("a diagram prints only at a marked move, never at an unmarked final position", async () => {
  play("e4", "e5", "Nf3", "Nc6");
  tree.getState().goToMove([0]);
  tree.getState().setComment("Diagram note");
  tree.getState().toggleDiagram();
  await render(snapshot());

  expect(diagrams()).toHaveLength(1);
  const board = diagrams()[0].querySelector<HTMLElement>("[data-chessground]")!;
  expect(board.dataset.fen).toBe(tree.getState().root.children[0].fen);
  expect(board.dataset.lastMove).toBe("e2e4");
  // The comment is printed once, under the board.
  expect(diagrams()[0].querySelector("[data-comment]")?.textContent).toBe("Diagram note");
  expect(comments()).toEqual(["Diagram note"]);
});

test("evaluations print only when asked, and only the game's saved evaluations", async () => {
  play("e4", "e5");
  const annotated = editableRoot();
  annotated.children[0].score = { value: { type: "cp", value: 50 }, wdl: null };
  annotated.children[0].children[0].engineScore = { value: { type: "cp", value: 20 }, wdl: null };

  await render(snapshot({ root: annotated }));
  expect(host.querySelectorAll("[data-print-score]")).toHaveLength(0);

  await render(snapshot({ root: annotated, includeEvaluations: true }));
  const scores = [...host.querySelectorAll("[data-print-score]")].map((score) => score.textContent);
  // The live engine's view-only score on e5 is not part of the game.
  expect(scores).toEqual(["+0.5"]);
});

test("annotation symbols print after the move", async () => {
  play("e4");
  const annotated = editableRoot();
  annotated.children[0].nags = [1];
  await render(snapshot({ root: annotated }));
  expect(moves()).toEqual(["1.e4!"]);
});

test("a game from a Black-to-move position numbers its first move as Black's", async () => {
  tree.getState().setFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
  play("c5", "Nf3");
  await render(snapshot());
  expect(moves()).toEqual(["1...c5", "2.Sf3"]);
});

test("the result prints at the end, from the game end or from the header", async () => {
  play("e4", "e5");
  await render(snapshot());
  expect(host.querySelector("[data-notation-result]")?.textContent).toContain("1-0");

  await render(snapshot({ headers: { ...HEADERS, result: "*" } }));
  expect(host.querySelector("[data-notation-result]")).toBeNull();

  tree.getState().setGameEnd([0, 0]);
  await render(snapshot());
  expect(host.querySelector("[data-notation-game-end]")?.textContent).toContain("1-0");
  expect(host.querySelector("[data-notation-result]")).toBeNull();
});

test("the host lives in the body, hidden from assistive technology and inert", async () => {
  play("e4");
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={jotai}>
          <PrintDocumentHost snapshot={snapshot()} />
        </Provider>
      </MantineProvider>,
    ),
  );
  const printHost = document.body.querySelector<HTMLElement>(":scope > [data-print-document]");
  if (!printHost) throw new Error("no print host in the body");
  expect(printHost.getAttribute("aria-hidden")).toBe("true");
  expect(printHost.hasAttribute("inert")).toBe(true);
  expect(printHost.querySelector("[data-print-move]")?.textContent).toBe("1.e4");
});

const sideToMove = (diagram: HTMLElement) =>
  diagram.querySelector<HTMLElement>("[data-print-side-to-move]")?.textContent;

test("each printed diagram names the side to move, before the diagram's comment", async () => {
  play("e4", "e5", "Nf3");
  tree.getState().goToMove([0]);
  tree.getState().setComment("Black decides");
  tree.getState().toggleDiagram();
  tree.getState().goToMove([0, 0]);
  tree.getState().toggleDiagram();
  await render(snapshot());

  const [afterWhite, afterBlack] = diagrams();
  expect(sideToMove(afterWhite)).toBe("Fen.BlackToMove");
  // The caption is its own line above the comment, so an inline comment never runs into it.
  const caption = afterWhite.querySelector("[data-print-side-to-move]")!;
  expect(caption.nextElementSibling?.textContent).toBe("Black decides");
  // A diagram without a comment still names the side to move.
  expect(afterBlack.querySelector("[data-comment]")).toBeNull();
  expect(sideToMove(afterBlack)).toBe("Fen.WhiteToMove");
});

test("the side to move comes from the FEN, also from a Black-to-move start and a study fragment", async () => {
  tree.getState().setFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
  play("c5");
  tree.getState().toggleDiagram();
  await render(snapshot());
  // One ply after a Black-to-move start White is to move, whatever the ply parity says.
  expect(sideToMove(diagrams()[0])).toBe("Fen.WhiteToMove");

  // No White king: chessops rejects the position, but the FEN still says Black is to move.
  const fragment = editableRoot();
  fragment.fen = "4k3/8/8/8/8/8/8/8 b - - 0 1";
  fragment.children = [];
  fragment.diagram = true;
  await render(snapshot({ root: fragment }));
  expect(diagrams()).toHaveLength(1);
  expect(sideToMove(diagrams()[0])).toBe("Fen.BlackToMove");
});
