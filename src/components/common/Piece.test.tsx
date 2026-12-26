import { parseSquare } from "chessops";
import { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import PieceComponent from "./Piece";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderPalettePiece(selected = false, onClick?: () => void) {
  await act(async () => {
    root.render(
      <PieceComponent
        piece={{ role: "pawn", color: "black" }}
        boardRef={createRef<HTMLDivElement>()}
        putPiece={() => {}}
        selected={selected}
        onClick={onClick}
      />,
    );
  });
  const piece = host.querySelector<HTMLElement>(".black.pawn")!;
  return { piece, tile: piece.parentElement! };
}

// Black pieces vanish on the dark card and white ones on the light card without a tile.
test("a draggable palette piece sits on the scheme-independent palette tile", async () => {
  const { tile } = await renderPalettePiece();
  // The literal, not the exported constant: a darker or lighter tile must turn this red.
  expect(tile.style.backgroundColor).toBe("rgb(170, 160, 147)");
});

test("only the piece image is dragged; the tile and its selection frame stay in the palette", async () => {
  const { piece, tile } = await renderPalettePiece(true);
  // react-draggable marks and translates exactly the node it drags.
  expect(piece.classList.contains("react-draggable")).toBe(true);
  expect(tile.classList.contains("react-draggable")).toBe(false);
  expect(piece.style.backgroundColor).toBe("");
  expect(piece.style.border).toBe("");
  expect(tile.style.border).toBe("2px solid var(--cf-primary)");
  // Positioned and raised, so the dragged image paints above the later tiles and the board.
  expect(piece.style.position).toBe("relative");
  expect(piece.style.zIndex).toBe("100");
});

test("an unselected tile keeps a transparent frame of the same width", async () => {
  const { piece, tile } = await renderPalettePiece(false);
  expect(tile.style.border).toBe("2px solid transparent");
  expect(piece.style.border).toBe("");
});

test("a tile with a click action shows the pointer", async () => {
  const { tile } = await renderPalettePiece(false, vi.fn());
  expect(tile.style.cursor).toBe("pointer");
});

const BOARD = { left: 100, top: 100, size: 400 };
const PALETTE_POINT = { x: 700, y: 50 };
const E4_POINT = { x: 325, y: 325 };

function mouse(type: "mousedown" | "mouseup", { x, y }: { x: number; y: number }) {
  return new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
}

function touch(target: Element, type: "touchstart" | "touchend", point: { x: number; y: number }) {
  const finger = { identifier: 7, target, clientX: point.x, clientY: point.y };
  const event = new Event(type, { bubbles: true, cancelable: true });
  const down = type === "touchstart" ? [finger] : [];
  return Object.assign(event, { touches: down, targetTouches: down, changedTouches: [finger] });
}

const pointers = [
  {
    name: "mouse",
    press: (_piece: Element, point: { x: number; y: number }) => mouse("mousedown", point),
    release: (_piece: Element, point: { x: number; y: number }) => mouse("mouseup", point),
  },
  {
    name: "finger",
    press: (piece: Element, point: { x: number; y: number }) => touch(piece, "touchstart", point),
    release: (piece: Element, point: { x: number; y: number }) => touch(piece, "touchend", point),
  },
];

async function renderBesideBoard() {
  const board = document.createElement("div");
  board.getBoundingClientRect = () => new DOMRect(BOARD.left, BOARD.top, BOARD.size, BOARD.size);
  const putPiece = vi.fn();
  const onClick = vi.fn();
  await act(async () => {
    root.render(
      <PieceComponent
        piece={{ role: "queen", color: "white" }}
        boardRef={{ current: board }}
        putPiece={putPiece}
        onClick={onClick}
      />,
    );
  });
  return { piece: host.querySelector(".white.queen")!, putPiece, onClick };
}

test.each(pointers)("a $name tap selects the piece", async ({ press, release }) => {
  const { piece, putPiece, onClick } = await renderBesideBoard();
  await act(async () => void piece.dispatchEvent(press(piece, PALETTE_POINT)));
  await act(async () => void piece.dispatchEvent(release(piece, PALETTE_POINT)));
  expect(onClick).toHaveBeenCalledOnce();
  expect(putPiece).not.toHaveBeenCalled();
});

test.each(pointers)("a $name drag puts the piece on the square", async ({ press, release }) => {
  const { piece, putPiece, onClick } = await renderBesideBoard();
  await act(async () => void piece.dispatchEvent(press(piece, PALETTE_POINT)));
  await act(async () => void piece.dispatchEvent(release(piece, E4_POINT)));
  expect(putPiece).toHaveBeenCalledExactlyOnceWith(parseSquare("e4"), {
    role: "queen",
    color: "white",
  });
  expect(onClick).not.toHaveBeenCalled();
});
