import { MantineProvider } from "@mantine/core";
import type { Piece } from "chessops";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";

type BoardProps = {
  fen: string;
  orientation?: string;
  draggable?: { enabled?: boolean; deleteOnDropOff?: boolean };
  movable?: { free?: boolean; color?: string };
  setBoardFen?: (fen: string) => void;
  events?: { select?: (key: string) => void };
};
type GridProps = {
  fen: string;
  orientation?: string;
  onPut: (fen: string) => void;
  onSelectPiece?: (piece: Piece | null) => void;
};

const captured = vi.hoisted(() => ({
  board: null as BoardProps | null,
  grid: null as GridProps | null,
}));

// Chessground cannot run in jsdom: the stub keeps the props the editor gives it.
vi.mock("@/chessground/Chessground", () => ({
  Chessground: (props: BoardProps) => {
    captured.board = props;
    return <div data-testid="mock-chessground" data-fen={props.fen} />;
  },
}));
vi.mock("@/components/boards/PiecesGrid", () => ({
  default: (props: GridProps) => {
    captured.grid = props;
    return null;
  },
}));

const { FreeBoardEditor } = await import("./FreeBoardEditor");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;
let changes: string[];

function show(fen: string, orientation: "white" | "black" = "white") {
  act(() =>
    root.render(
      <MantineProvider env="test">
        <FreeBoardEditor
          fen={fen}
          orientation={orientation}
          onChange={(next) => changes.push(next)}
        />
      </MantineProvider>,
    ),
  );
}

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  changes = [];
  captured.board = null;
  captured.grid = null;
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe("FreeBoardEditor", () => {
  const start = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";

  test("lets pieces move anywhere and leave the board when dragged off it", () => {
    show(start);
    expect(captured.board?.movable).toEqual({ free: true, color: "both" });
    expect(captured.board?.draggable).toEqual({ enabled: true, deleteOnDropOff: true });
  });

  test("the pieces column may grow past its height, so no piece runs into what is below", () => {
    act(() =>
      root.render(
        <MantineProvider env="test">
          <FreeBoardEditor fen={start} onChange={() => {}} piecesHeight="24rem" />
        </MantineProvider>,
      ),
    );
    const columns = [...host.querySelectorAll<HTMLElement>("[style]")];
    const column = columns.find((element) => element.style.flexDirection === "column");
    expect(column?.style.minHeight).toContain("24rem");
    expect(column?.style.height).toBe("");
  });

  test("a board change (a move, a removal) is normalised and keeps the side to move", () => {
    show(start);
    act(() => captured.board?.setBoardFen?.("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN1"));
    expect(changes).toEqual(["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN1 b Qkq - 0 1"]);
    // An unchanged board reports nothing.
    act(() => captured.board?.setBoardFen?.("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR"));
    expect(changes).toHaveLength(1);
  });

  test("a chosen piece rests the board's own pieces, so one click cannot also move one", () => {
    show(start);
    act(() => captured.grid?.onSelectPiece?.({ role: "queen", color: "white" }));
    expect(captured.board?.movable).toEqual({ free: true, color: undefined });
    act(() => captured.grid?.onSelectPiece?.(null));
    expect(captured.board?.movable).toEqual({ free: true, color: "both" });
  });

  test("a selected piece is put on the square selected next, and the grid's puts pass through", () => {
    show(start);
    act(() => captured.grid?.onSelectPiece?.({ role: "queen", color: "white" }));
    act(() => captured.board?.events?.select?.("e4"));
    expect(changes).toEqual(["rnbqkbnr/pppppppp/8/8/4Q3/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1"]);
    // a1 is square 0: it takes a piece like every other square.
    act(() => captured.board?.events?.select?.("a1"));
    expect(changes.at(-1)).toBe("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/QNBQKBNR b Kkq - 0 1");
    act(() => captured.grid?.onPut("4k3/8/8/8/8/8/8/4K3 b - - 0 1"));
    expect(changes.at(-1)).toBe("4k3/8/8/8/8/8/8/4K3 b - - 0 1");
  });

  test("the board and the pieces follow the orientation", () => {
    show(start, "black");
    expect(captured.board?.orientation).toBe("black");
    expect(captured.grid?.orientation).toBe("black");
  });

  test("an edit of a FEN that does not parse is ignored", () => {
    show("not a fen");
    act(() => captured.board?.setBoardFen?.("8/8/8/8/8/8/8/8"));
    act(() => captured.grid?.onSelectPiece?.({ role: "king", color: "white" }));
    act(() => captured.board?.events?.select?.("e1"));
    expect(changes).toEqual([]);
  });
});
