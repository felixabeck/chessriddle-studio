import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { EndgameFamily } from "@/bindings";
import outline from "@/components/common/pieceOutline.module.css";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { isKeyHandledByFocusedWidget } from "@/utils/keyboardOwnership";
import EndgameFamilyPicker from "./EndgameFamilyPicker";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const FAMILIES: EndgameFamily[] = [
  "kingPawnKing",
  "queenPawn",
  "rookPawn",
  "bishopKnightMate",
  "queenRook",
  "rookPawnRook",
];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  installMatchMediaStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(value: EndgameFamily, onChange = vi.fn()) {
  await act(async () =>
    root.render(
      <MantineProvider>
        <EndgameFamilyPicker families={FAMILIES} value={value} onChange={onChange} />
      </MantineProvider>,
    ),
  );
  return onChange;
}

function card(family: EndgameFamily): HTMLElement {
  const element = host.querySelector<HTMLElement>(`[data-endgame-family="${family}"]`);
  if (!element) throw new Error(`no card for ${family}`);
  return element;
}

/** Each card's pieces in reading order, per side, as the board's piece-set classes. */
function material(family: EndgameFamily) {
  const side = (color: string) =>
    Array.from(
      card(family).querySelectorAll(`[data-endgame-family-side="${color}"] > div`),
      (piece) => piece.className,
    );
  const sides = Array.from(
    card(family).querySelectorAll<HTMLElement>("[data-endgame-family-side]"),
    (element) => element.dataset.endgameFamilySide,
  );
  return { sides, white: side("white"), black: side("black") };
}

test("every endgame's card shows its material, the stronger side White and on the left", async () => {
  await render("kingPawnKing");
  expect(Object.fromEntries(FAMILIES.map((family) => [family, material(family)]))).toEqual({
    kingPawnKing: {
      sides: ["white", "black"],
      white: ["white king", "white pawn"],
      black: ["black king"],
    },
    queenPawn: {
      sides: ["white", "black"],
      white: ["white king", "white queen"],
      black: ["black king", "black pawn"],
    },
    rookPawn: {
      sides: ["white", "black"],
      white: ["white king", "white rook"],
      black: ["black king", "black pawn"],
    },
    bishopKnightMate: {
      sides: ["white", "black"],
      white: ["white king", "white bishop", "white knight"],
      black: ["black king"],
    },
    queenRook: {
      sides: ["white", "black"],
      white: ["white king", "white queen"],
      black: ["black king", "black rook"],
    },
    rookPawnRook: {
      sides: ["white", "black"],
      white: ["white king", "white rook", "white pawn"],
      black: ["black king", "black rook"],
    },
  });
});

test("the cards are one radio group named by their label; only the chosen one is checked", async () => {
  await render("queenRook");
  const group = host.querySelector('[role="radiogroup"]');
  const labelId = group?.getAttribute("aria-labelledby");
  expect(labelId && document.getElementById(labelId)?.textContent).toBe("Endgames.FamilyLabel");
  const radios = Array.from(host.querySelectorAll<HTMLElement>('[role="radio"]'));
  expect(radios.map((radio) => radio.dataset.endgameFamily)).toEqual(FAMILIES);
  expect(
    radios
      .filter((radio) => radio.getAttribute("aria-checked") === "true")
      .map((r) => r.dataset.endgameFamily),
  ).toEqual(["queenRook"]);
  // Tab reaches the group once, on the chosen card; the arrows move from there.
  expect(
    radios.filter((radio) => radio.tabIndex === 0).map((r) => r.dataset.endgameFamily),
  ).toEqual(["queenRook"]);
  // The accessible name is the endgame's name; the pieces are decoration.
  expect(card("queenRook").textContent).toContain("Endgames.Family.QueenRook");
  expect(card("queenRook").querySelector("[aria-hidden]")).not.toBeNull();
});

test("only the Black pieces carry the dark-mode outline", async () => {
  await render("kingPawnKing");
  const black = card("rookPawnRook").querySelector('[data-endgame-family-side="black"]');
  const white = card("rookPawnRook").querySelector('[data-endgame-family-side="white"]');
  expect(black?.classList.contains(outline.blackPieces)).toBe(true);
  expect(white?.classList.contains(outline.blackPieces)).toBe(false);
});

test("choosing another card reports it; clicking the chosen card again reports nothing", async () => {
  const onChange = await render("kingPawnKing");
  await act(async () => card("kingPawnKing").click());
  expect(onChange).not.toHaveBeenCalled();
  await act(async () => card("queenRook").click());
  expect(onChange).toHaveBeenCalledExactlyOnceWith("queenRook");
});

test("an arrow key on a card moves the choice and stays away from the move hotkeys", async () => {
  const onChange = await render("queenPawn");
  const event = new KeyboardEvent("keydown", {
    key: "ArrowRight",
    code: "ArrowRight",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => card("queenPawn").dispatchEvent(event));
  expect(onChange).toHaveBeenCalledExactlyOnceWith("rookPawn");
  expect(isKeyHandledByFocusedWidget(event)).toBe(true);
});
