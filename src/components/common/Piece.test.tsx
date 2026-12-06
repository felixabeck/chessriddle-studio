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
