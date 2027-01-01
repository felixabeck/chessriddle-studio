import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createPortal } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { moveNotationTypeAtom } from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { openSecondDocument } from "@/tests/secondDocument";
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
import { PRINT_LAYOUT_DEFAULT } from "@/state/printLayout";
import {
  PagedPrintDocument,
  PrintDocumentHost,
  measureFlow,
  type PrintSnapshot,
} from "./PrintDocument";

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
  vi.restoreAllMocks();
});

/** Lets the measured flow report a height, so the game runs over several columns and pages. */
function measureFlowAs(height: (flow: HTMLElement) => number) {
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight")!;
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
    function (this: HTMLElement) {
      return this.hasAttribute("data-print-measure") ? height(this) : offsetHeight.get!.call(this);
    },
  );
}

/**
 * Lays the measured rows out one under the other, each `rowHeight` pixels high; jsdom has no layout.
 * The printed columns are not laid out.
 */
function layOutRows(rowHeight: number) {
  const rowsOf = (flow: Element) => [...flow.querySelectorAll("[data-print-row]")];
  measureFlowAs((flow) => rowsOf(flow).length * rowHeight);
  const rect = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const flow = this.closest("[data-print-measure]");
      if (!flow || !this.hasAttribute("data-print-row")) return rect.call(this);
      return new DOMRect(0, rowsOf(flow).indexOf(this) * rowHeight, 100, rowHeight);
    },
  );
}

/** A main line of `plies` moves, each with its ply as its name. */
function longLine(plies: number): TreeNode {
  const root = editableRoot();
  const start = structuredClone(root);
  let node = root;
  for (let ply = 1; ply <= plies; ply++) {
    const next = { ...structuredClone(start), halfMoves: ply, fen: `ply ${ply}`, san: `m${ply}` };
    node.children = [next];
    node = next;
  }
  return root;
}

const pages = () => [...host.querySelectorAll<HTMLElement>("[data-print-page]")];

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
    showEngineMarks: true,
    showEngineLines: true,
    layout: PRINT_LAYOUT_DEFAULT,
    ...overrides,
  };
}

async function render(
  snap: PrintSnapshot,
  onPaginated?: (pageCount: number) => void,
  page: Document = document,
) {
  const printDocument = <PagedPrintDocument snapshot={snap} zoom={1} onPaginated={onPaginated} />;
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={jotai}>
          {page === document ? printDocument : createPortal(printDocument, page.body)}
        </Provider>
      </MantineProvider>,
    ),
  );
}

/**
 * The first printed page. jsdom lays nothing out, so the whole flow fits its first column; the
 * measuring copy outside the pages is never counted.
 */
function printed(): HTMLElement {
  const page = host.querySelector<HTMLElement>("[data-print-page]");
  if (!page) throw new Error("no printed page");
  return page;
}

const moves = () =>
  [...printed().querySelectorAll<HTMLElement>("[data-print-move]")].map((move) => move.textContent);
const comments = () =>
  [...printed().querySelectorAll<HTMLElement>("[data-comment]")].map(
    (comment) => comment.textContent,
  );
const diagrams = () => [...printed().querySelectorAll<HTMLElement>("[data-print-diagram]")];

/** A copy of the tree the test may annotate directly; the store's tree is frozen. */
function editableRoot(): TreeNode {
  return structuredClone(tree.getState().root);
}

test("the header names the players, rating when known, the event details, result and ECO", async () => {
  await render(snapshot());
  const header = printed().querySelector("[data-print-header]")!;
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
  const details = [...printed().querySelectorAll("[data-print-header] p")].map(
    (line) => line.textContent,
  );
  expect(details).toEqual(["1-0"]);
});

test("a game without a result prints only its ECO, and no line when the ECO is unknown too", async () => {
  const headerLines = () =>
    [...printed().querySelectorAll("[data-print-header] p")].map((line) => line.textContent);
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
  const opening = printed().querySelectorAll("[data-comment]")[1];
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

  const printedComments = [...printed().querySelectorAll<HTMLElement>("[data-comment]")].map(
    (comment) => [comment.textContent, comment.dataset.coach ?? null],
  );
  expect(printedComments).toEqual([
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
  // From Black's side White's a1 rook stands in the top right corner.
  const rook = [...diagrams()[0].querySelectorAll<HTMLElement>("[data-print-piece='white rook']")];
  expect(rook.map((piece) => [piece.style.left, piece.style.top])).toContainEqual(["87.5%", "0%"]);
  expect(diagrams()[0].querySelector("[data-print-last-move]")).toBeNull();
  expect(diagrams()[0].style.getPropertyValue("--print-depth")).toBe("1");
});

test("the game end line carries the termination and notes analysis after the game", async () => {
  play("e4", "e5", "Nf3");
  tree.getState().setGameEnd([0, 0]);
  await render(snapshot({ headers: { ...HEADERS, other: { Termination: "Time forfeit" } } }));
  const end = printed().querySelector("[data-notation-game-end]")?.textContent;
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
  const end = printed().querySelector("[data-notation-game-end]")?.textContent;
  expect(end).not.toContain("*");
  expect(end).toContain("Time forfeit");
  expect(end).not.toMatch(/^ ·/);
});

test("an unknown player prints the side's name instead of a question mark", async () => {
  await render(snapshot({ headers: { ...HEADERS, white: "?", white_elo: null } }));
  expect(printed().querySelector("h1")?.textContent).toBe("Common.WHITE – Ben");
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
  const variation = printed().querySelectorAll("[data-print-move]")[3].parentElement!;
  expect(variation.style.getPropertyValue("--print-depth")).toBe("1");
});

test("a diagram prints only at a marked move, never at an unmarked final position", async () => {
  play("e4", "e5", "Nf3", "Nc6");
  tree.getState().goToMove([0]);
  tree.getState().setComment("Diagram note");
  tree.getState().toggleDiagram();
  await render(snapshot());

  expect(diagrams()).toHaveLength(1);
  // The position after 1.e4, with the move highlighted on e2 and e4.
  const board = diagrams()[0];
  const pawnsOnFourthRank = [
    ...board.querySelectorAll<HTMLElement>("[data-print-piece='white pawn']"),
  ].filter((pawn) => pawn.style.top === "50%");
  expect(pawnsOnFourthRank.map((pawn) => pawn.style.left)).toEqual(["50%"]);
  const highlighted = [...board.querySelectorAll<HTMLElement>("[data-print-last-move]")].map(
    (square) => `${square.style.left} ${square.style.top}`,
  );
  expect(highlighted).toEqual(["50% 75%", "50% 50%"]);
  // The comment is printed once, under the board.
  expect(diagrams()[0].querySelector("[data-comment]")?.textContent).toBe("Diagram note");
  expect(comments()).toEqual(["Diagram note"]);
});

test("evaluations print only when asked, and only where the game has one", async () => {
  play("e4", "e5");
  const annotated = editableRoot();
  annotated.children[0].score = { value: { type: "cp", value: 50 }, wdl: null };

  await render(snapshot({ root: annotated }));
  expect(printed().querySelectorAll("[data-print-score]")).toHaveLength(0);

  await render(snapshot({ root: annotated, includeEvaluations: true }));
  const scores = [...printed().querySelectorAll("[data-print-score]")].map(
    (score) => score.textContent,
  );
  expect(scores).toEqual(["+0.5"]);
});

test("annotation symbols print after the move", async () => {
  play("e4");
  const annotated = editableRoot();
  annotated.children[0].nags = [1];
  await render(snapshot({ root: annotated }));
  expect(moves()).toEqual(["1.e4!"]);
});

test("a report's marks and lines print only while the notation shows them, the player's always", async () => {
  play("e4", "e5", "Nf3");
  const annotated = editableRoot();
  const [e4] = annotated.children;
  const [e5] = e4.children;
  tree.getState().goToMove([0]);
  tree.getState().makeMove({ payload: "c5" });
  tree.getState().goToMove([0]);
  tree.getState().makeMove({ payload: "c6" });
  const [, c5, c6] = tree.getState().root.children[0].children;
  e4.children.push(structuredClone(c5), { ...structuredClone(c6), reportLine: true });
  e4.nags = [1];
  e5.nags = [6];
  e5.reportMark = 6;

  await render(snapshot({ root: annotated }));
  expect(moves()).toEqual(["1.e4!", "e5?!", "1...c5", "1...c6", "2.Sf3"]);

  await render(snapshot({ root: annotated, showEngineMarks: false, showEngineLines: false }));
  expect(moves()).toEqual(["1.e4!", "e5", "1...c5", "2.Sf3"]);
});

test("Black's reply repeats the number after a comment on White's move", async () => {
  play("e4", "e5", "Nf3");
  tree.getState().goToMove([0]);
  tree.getState().setComment("Best by test.");
  await render(snapshot());
  expect(moves()).toEqual(["1.e4", "1...e5", "2.Sf3"]);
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
  expect(printed().querySelector("[data-notation-result]")?.textContent).toContain("1-0");

  await render(snapshot({ headers: { ...HEADERS, result: "*" } }));
  expect(printed().querySelector("[data-notation-result]")).toBeNull();

  tree.getState().setGameEnd([0, 0]);
  await render(snapshot());
  expect(printed().querySelector("[data-notation-game-end]")?.textContent).toContain("1-0");
  expect(printed().querySelector("[data-notation-result]")).toBeNull();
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
  expect(printHost.querySelector("[data-print-page] [data-print-move]")?.textContent).toBe("1.e4");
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

test("main line only: variations off leave out every variation, their comments with them", async () => {
  play("e4", "e5");
  tree.getState().goToMove([0]);
  tree.getState().makeMove({ payload: "c5" });
  tree.getState().setComment("The Sicilian.");
  await render(snapshot({ layout: { ...PRINT_LAYOUT_DEFAULT, variations: false } }));
  expect(moves()).toEqual(["1.e4", "e5"]);
  expect(comments()).not.toContain("The Sicilian.");
});

test("diagrams off print no board, but the marked move's comment still prints", async () => {
  play("e4");
  tree.getState().setComment("Central.");
  tree.getState().toggleDiagram();
  await render(snapshot({ layout: { ...PRINT_LAYOUT_DEFAULT, diagrams: false } }));
  expect(diagrams()).toHaveLength(0);
  expect(comments()).toContain("Central.");
});

test("text and board sizes set the document's own variables", async () => {
  play("e4");
  await render(
    snapshot({ layout: { ...PRINT_LAYOUT_DEFAULT, textSize: "large", boardSize: "small" } }),
  );
  const document = host.querySelector<HTMLElement>("[data-print-page]")!.parentElement!
    .parentElement as HTMLElement;
  const styled = document.closest<HTMLElement>("[style*='--print-font-size']")!;
  expect(styled.style.getPropertyValue("--print-font-size")).toBe("11.5pt");
  expect(styled.style.getPropertyValue("--print-board")).toBe("38mm");
});

test("a long game runs over pages of two columns, numbered, with the players from page 2", async () => {
  play("e4", "e5");
  measureFlowAs(() => 5000);
  await render(snapshot());
  const printedPages = pages();
  expect(printedPages.length).toBeGreaterThan(1);
  for (const page of printedPages.slice(0, -1)) {
    expect(page.querySelectorAll("[data-print-column]")).toHaveLength(2);
  }
  const footers = printedPages.map(
    (page) => page.querySelector<HTMLElement>("[data-print-footer]")!.textContent,
  );
  expect(footers[0]).toBe(`1 / ${printedPages.length}`);
  expect(footers[1]).toBe(`Anna – Ben2 / ${printedPages.length}`);
  // The game header prints once, on the first page.
  expect(host.querySelectorAll("[data-print-page] [data-print-header]")).toHaveLength(1);
});

test("a column renders only the rows that touch it, so a long game is not copied per column", async () => {
  // A row holds 32 moves and a column is about 900 px high: 64 rows of this height fill 40 columns.
  const plies = 2000;
  const rowHeight = 555;
  layOutRows(rowHeight);
  await render(snapshot({ root: longLine(plies) }));

  const columns = [...host.querySelectorAll<HTMLElement>("[data-print-page] [data-print-column]")];
  expect(columns.length).toBeGreaterThanOrEqual(35);
  const shown = columns.map((column) =>
    [...column.querySelectorAll("[data-print-move] > :last-child")].map((san) =>
      Number(san.textContent!.slice(1)),
    ),
  );
  expect(shown.flat().length).toBeLessThan(2 * plies);
  // Every move prints, in the order of the game.
  expect([...new Set(shown.flat())]).toEqual(Array.from({ length: plies }, (_, i) => i + 1));

  // Each column shows its slice: the first row starts where it was measured, above the slice's
  // top by the part the columns before it already showed.
  // Each row's text names its moves or the result, so it identifies the row.
  const measuredRows = [...host.querySelectorAll("[data-print-measure] [data-print-row]")].map(
    (row) => row.textContent,
  );
  let sliceStart = 0;
  for (const column of columns) {
    const [flow] = column.children as unknown as HTMLElement[];
    const [float, firstRow] = flow.children as unknown as HTMLElement[];
    expect(firstRow.hasAttribute("data-print-row")).toBe(true);
    const rowTop = parseFloat(flow.style.marginTop) + parseFloat(float.style.height);
    const measuredTop = measuredRows.indexOf(firstRow.textContent) * rowHeight;
    expect(rowTop).toBeCloseTo(measuredTop - sliceStart, 3);
    const sliceEnd = sliceStart + parseFloat(column.style.height);
    // Every row with a part in the slice is there: one cut by a column's end shows in both.
    const rendered = [...flow.querySelectorAll("[data-print-row]")].map((row) => row.textContent);
    const overlapping = measuredRows.filter(
      (_, index) => index * rowHeight < sliceEnd && (index + 1) * rowHeight > sliceStart,
    );
    expect(rendered).toEqual(expect.arrayContaining(overlapping));
    sliceStart = sliceEnd;
  }
  expect(sliceStart).toBeCloseTo(measuredRows.length * rowHeight, 3);
  // Renders 2,000 moves. Measured 0.7 s alone; it passed 5 s in a push gate on a machine whose
  // load average was above 60.
}, 30_000);

test("one column needs more pages than two, and page numbers off print no footer", async () => {
  play("e4", "e5");
  measureFlowAs(() => 5000);
  await render(snapshot());
  const twoColumns = pages().length;
  await render(snapshot({ layout: { ...PRINT_LAYOUT_DEFAULT, columns: 1, pageNumbers: false } }));
  expect(pages().length).toBeGreaterThan(twoColumns);
  expect(host.querySelector("[data-print-footer]")).toBeNull();
  expect(pages()[0].querySelectorAll("[data-print-column]")).toHaveLength(1);
});

test("the paper diagram draws the move highlight, a check, an arrow and marked squares", async () => {
  play("e4", "e5", "Qh5", "Nc6", "Qxf7");
  tree.getState().toggleDiagram();
  const annotated = editableRoot();
  let node = annotated;
  while (node.children.length > 0) node = node.children[0];
  node.shapes = [
    { orig: "f7", dest: "e8", brush: "red" },
    { orig: "e8", dest: "e8", brush: "yellow" },
    { orig: "a1", brush: "green" },
    { orig: "d1" },
  ];
  await render(snapshot({ root: annotated }));
  const [diagram] = diagrams();
  expect(diagram.querySelectorAll("[data-print-last-move]")).toHaveLength(2);
  expect(diagram.querySelector("[data-print-check]")).not.toBeNull();
  expect(diagram.querySelectorAll("[data-print-arrow]")).toHaveLength(1);
  // Marked squares from PGN `%csl` (`dest` equal to `orig`) and from a drawing without a
  // destination; a shape without a brush draws nothing.
  const marks = [...diagram.querySelectorAll("[data-print-square-mark]")];
  expect(marks.map((mark) => mark.tagName.toLowerCase())).toEqual(["rect", "rect"]);
  expect(diagram.querySelectorAll("circle")).toHaveLength(0);
  // Board units (1 = a square), White at the bottom: e8 is column 4 of row 0, a1 column 0 of
  // row 7. The outline's outer edge sits 1/64 inside the square with a 10/64 outer corner, and
  // print keeps the brush's line width (10/64), stronger than the board's.
  const stroke = 10 / 64;
  for (const [mark, left, top] of [
    [marks[0], 4, 0],
    [marks[1], 0, 7],
  ] as const) {
    const [x, y, width, height, rx] = ["x", "y", "width", "height", "rx"].map((name) =>
      Number(mark.getAttribute(name)),
    );
    expect(Number(mark.getAttribute("stroke-width"))).toBeCloseTo(stroke, 10);
    expect(x - stroke / 2).toBeCloseTo(left + 1 / 64, 10);
    expect(y - stroke / 2).toBeCloseTo(top + 1 / 64, 10);
    expect(width + stroke).toBeCloseTo(1 - 2 / 64, 10);
    expect(height + stroke).toBeCloseTo(1 - 2 / 64, 10);
    expect(rx + stroke / 2).toBeCloseTo(10 / 64, 10);
  }
  expect(diagram.querySelectorAll("[data-print-piece]")).toHaveLength(31);
});

/** Pretends the web fonts of `page` are still loading until the returned promise settles. */
function fontsLoading(page: Document = document) {
  let settle!: { resolve: () => void; reject: (error: Error) => void };
  const ready = new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const fonts = { status: "loading", ready };
  Object.defineProperty(page, "fonts", { configurable: true, value: fonts });
  return {
    resolve: async () => {
      fonts.status = "loaded";
      await act(async () => settle.resolve());
    },
    reject: async () => {
      await act(async () => settle.reject(new Error("font failed")));
    },
  };
}

test("pages laid out before the fonts arrive are reported only once the fonts have loaded", async () => {
  const fonts = fontsLoading();
  try {
    play("e4");
    const onPaginated = vi.fn();
    await render(snapshot(), onPaginated);
    expect(pages()).toHaveLength(1);
    expect(onPaginated).not.toHaveBeenCalled();
    await fonts.resolve();
    expect(onPaginated).toHaveBeenCalledWith(1);
  } finally {
    Reflect.deleteProperty(document, "fonts");
  }
});

test("a preview in the second window waits for the fonts of that window", async () => {
  const second = openSecondDocument();
  onTestFinished(second.close);
  const fonts = fontsLoading(second.page);
  play("e4");
  const onPaginated = vi.fn();
  await render(snapshot(), onPaginated, second.page);
  expect(second.page.querySelectorAll("[data-print-page]")).toHaveLength(1);
  expect(onPaginated).not.toHaveBeenCalled();
  await fonts.resolve();
  expect(onPaginated).toHaveBeenCalledWith(1);
});

test("a font that fails to load still lets the pages be reported, measured with what is there", async () => {
  const fonts = fontsLoading();
  try {
    play("e4");
    const onPaginated = vi.fn();
    await render(snapshot(), onPaginated);
    await fonts.reject();
    expect(onPaginated).toHaveBeenCalledWith(1);
  } finally {
    Reflect.deleteProperty(document, "fonts");
  }
});

test("measuring undoes a scaling transform around the flow and keeps a diagram whole", () => {
  const flow = document.createElement("div");
  flow.append("1.e4");
  const diagram = document.createElement("figure");
  diagram.setAttribute("data-print-atomic", "");
  diagram.setAttribute("data-print-row", "");
  diagram.append("Black to move");
  flow.append(diagram);
  host.append(flow);
  // The preview scales the flow by one half: rectangles are half the laid-out size.
  vi.spyOn(flow, "offsetHeight", "get").mockReturnValue(400);
  vi.spyOn(flow, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 100, 50, 200));
  vi.spyOn(diagram, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 150, 50, 50));
  vi.spyOn(Range.prototype, "getClientRects").mockReturnValue([
    new DOMRect(0, 110, 50, 10),
  ] as unknown as DOMRectList);

  // The diagram's own caption text is not measured as a line: the figure counts as one block.
  expect(measureFlow(flow)).toEqual({
    height: 400,
    spans: [
      { top: 20, bottom: 40 },
      { top: 100, bottom: 200 },
    ],
    extents: [{ top: 100, bottom: 200 }],
  });
});

test("a study fragment without a king still draws its pieces, and every PGN colour draws", async () => {
  const fragment = editableRoot();
  fragment.fen = "4k3/8/8/8/8/8/8/8 b - - 0 1";
  fragment.children = [];
  fragment.diagram = true;
  fragment.shapes = [{ orig: "e8", dest: "e1", brush: "orange" }];
  await render(snapshot({ root: fragment }));
  const [diagram] = diagrams();
  expect(diagram.querySelectorAll("[data-print-piece]")).toHaveLength(1);
  expect(diagram.querySelector("[data-print-arrow] line")?.getAttribute("stroke")).toBe("#ff6600");
});
