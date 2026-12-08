import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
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

function show(fen: string, onChange: (fen: string) => void) {
  act(() =>
    root.render(
      <MantineProvider env="test">
        <CastlingRightsControl fen={fen} onChange={onChange} />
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
});
