import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { labelledByText } from "@/tests/accessibleText";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { CastlingRightsControl } from "./CastlingRightsControl";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function show(fen: string, onChange: (fen: string) => void, onlyPossible = false) {
  act(() =>
    root.render(
      <MantineProvider env="test">
        <CastlingRightsControl fen={fen} onChange={onChange} onlyPossible={onlyPossible} />
      </MantineProvider>,
    ),
  );
  return [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
}

describe("the castling rights control", () => {
  test("a right that can be set goes back as the new FEN", () => {
    const onChange = vi.fn();
    const [whiteKingside] = show("r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1", onChange);
    act(() => whiteKingside!.click());
    expect(onChange).toHaveBeenCalledWith("r3k2r/8/8/8/8/8/8/R3K2R w K - 0 1");
  });

  test("all four rights show unless only the possible ones are asked for", () => {
    const fen = "4k2r/8/8/8/8/8/8/4K3 w - - 0 1";
    expect(show(fen, vi.fn())).toHaveLength(4);
    const onChange = vi.fn();
    const possible = show(fen, onChange, true);
    expect(possible).toHaveLength(1);
    // The side without a right has no heading either.
    expect(host.textContent).toContain("Fen.Black");
    expect(host.textContent).not.toContain("Fen.White");
    act(() => possible[0]!.click());
    expect(onChange).toHaveBeenCalledWith("4k2r/8/8/8/8/8/8/4K3 w k - 0 1");
  });

  test("with only the possible rights asked for, a position without any shows no control", () => {
    expect(show("2k5/8/8/8/4K3/8/8/8 w - - 0 1", vi.fn(), true)).toHaveLength(0);
    expect(host.textContent).not.toContain("Fen.");
  });

  test("a right that cannot be set sends nothing, so the holder keeps its game", () => {
    // White's king has left e1: neither White right can be set.
    const onChange = vi.fn();
    const [whiteKingside, whiteQueenside] = show(
      "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPPKPPP/RNBQ1BNR b kq - 1 2",
      onChange,
    );
    act(() => whiteKingside!.click());
    act(() => whiteQueenside!.click());
    expect(onChange).not.toHaveBeenCalled();
  });

  test("each side's boxes are in a group named after the side", () => {
    show("r3k2r/8/8/8/8/8/8/R3K2R w - - 0 1", vi.fn());
    const groups = [...host.querySelectorAll('[role="group"]')].map((group) => ({
      name: labelledByText(group),
      boxes: [...group.querySelectorAll("label")].map((label) => label.textContent),
    }));
    expect(groups).toEqual([
      { name: "Fen.White", boxes: ["O-O", "O-O-O"] },
      { name: "Fen.Black", boxes: ["O-O", "O-O-O"] },
    ]);
  });
});
