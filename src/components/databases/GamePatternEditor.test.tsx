import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import type { GamePattern, GamePatternPresetInfo } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { emptyGamePattern } from "@/state/gamePatterns";
import { GamePatternEditor, paintSquare } from "./GamePatternEditor";
import { resetGamePatternPresetsForTests } from "./GamePatternMenu";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { chooseSelectOption } from "@/tests/select";

const native = vi.hoisted(() => ({ listGamePatterns: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: native }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values ? `${key}:${Object.values(values).join(",")}` : key,
  }),
}));

installMatchMediaStub();
installResizeObserverStub();

const carlsbad: GamePattern = {
  whitePawns: { required: ["d4", "e3"], forbidden: ["c2", "c3"] },
  blackPawns: { required: ["c6", "d5"], forbidden: ["e7"] },
  white: {},
  black: {},
  pawnsOnBothWings: false,
  minPlies: 10,
};
const catalogue: GamePatternPresetInfo[] = [
  { id: "carlsbad", category: "pawnStructure", pattern: carlsbad },
  { id: "checkmate", category: "gameEvent" },
];

describe("paintSquare", () => {
  test("paints, repaints to clear, and keeps pawns off the back ranks", () => {
    const empty = emptyGamePattern();
    const white = paintSquare(empty, "d4", "whitePawn");
    expect(white.whitePawns).toEqual({ required: ["d4"], forbidden: [] });
    expect(paintSquare(white, "d4", "whitePawn").whitePawns.required).toEqual([]);
    const black = paintSquare(white, "d4", "blackPawn");
    expect(black.whitePawns.required).toEqual([]);
    expect(black.blackPawns.required).toEqual(["d4"]);
    const none = paintSquare(empty, "c3", "noPawn");
    expect(none.whitePawns.forbidden).toEqual(["c3"]);
    expect(none.blackPawns.forbidden).toEqual(["c3"]);
    expect(paintSquare(none, "c3", "noPawn").whitePawns.forbidden).toEqual([]);
    // A black pawn may stand where white pawns are excluded.
    const mixed = paintSquare(paintSquare(empty, "e6", "blackPawn"), "e6", "noWhitePawn");
    expect(mixed.blackPawns.required).toEqual(["e6"]);
    expect(mixed.whitePawns.forbidden).toEqual(["e6"]);
    expect(paintSquare(empty, "e1", "whitePawn").whitePawns.required).toEqual([]);
    expect(paintSquare(mixed, "e6", "clear").blackPawns).toEqual({ required: [], forbidden: [] });
  });
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  resetGamePatternPresetsForTests();
  native.listGamePatterns.mockResolvedValue(catalogue);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(value: GamePattern | null, onApply = vi.fn(), onClear = vi.fn()) {
  await act(async () => {
    root.render(
      <MantineProvider>
        <GamePatternEditor
          opened
          value={value}
          onApply={onApply}
          onClear={onClear}
          onClose={vi.fn()}
        />
      </MantineProvider>,
    );
  });
  return onApply;
}

const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) =>
      candidate.textContent === label || candidate.getAttribute("aria-label") === label,
  );
const square = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((candidate) =>
    candidate.getAttribute("aria-label")?.startsWith(`${name}:`),
  )!;
const labelled = (label: string) =>
  [...document.querySelectorAll<HTMLInputElement>("input")].find(
    (input) =>
      input.getAttribute("aria-label") === label ||
      document.querySelector(`label[for="${input.id}"]`)?.textContent === label,
  )!;

const minMoves = () =>
  [...document.querySelectorAll<HTMLInputElement>("input")].find(
    (input) =>
      document.querySelector(`label[for="${input.id}"]`)?.textContent ===
      "Databases.Patterns.MinMoves",
  )!;

test("Apply stays off until the pattern asks for something, then sends plies", async () => {
  const onApply = await render(null);
  expect(button("Databases.Patterns.Apply")!.disabled).toBe(true);
  await act(async () => square("d4").click());
  expect(square("d4").getAttribute("aria-label")).toBe("d4: Databases.Patterns.Square.WhitePawn");
  expect(button("Databases.Patterns.Apply")!.disabled).toBe(false);
  // The editor shows moves; one move by default is two plies on the wire.
  expect(minMoves().value).toBe("1");
  await act(async () => button("Databases.Patterns.Apply")!.click());
  expect(onApply).toHaveBeenCalledWith(
    expect.objectContaining({
      whitePawns: { required: ["d4"], forbidden: [] },
      minPlies: 2,
    }),
  );
});

test("a loaded pattern shows its plies as moves", async () => {
  await render(carlsbad);
  expect(minMoves().value).toBe("5");
  expect(square("c6").getAttribute("aria-label")).toBe("c6: Databases.Patterns.Square.BlackPawn");
  expect(square("e7").getAttribute("aria-label")).toBe("e7: Databases.Patterns.Square.NoBlackPawn");
});

test("Start from a preset offers only presets that are one pattern", async () => {
  await render(null);
  const input = [...document.querySelectorAll<HTMLInputElement>("input")].find(
    (candidate) =>
      document.querySelector(`label[for="${candidate.id}"]`)?.textContent ===
      "Databases.Patterns.StartFromPreset",
  )!;
  await act(async () => input.click());
  // Every select of the editor keeps its options in the document: read this one's list only.
  const options = () => [
    ...(document
      .getElementById(input.getAttribute("aria-controls") ?? "")
      ?.querySelectorAll<HTMLElement>('[role="option"]') ?? []),
  ];
  await vi.waitFor(() =>
    expect(options().map((option) => option.textContent)).toEqual([
      "Databases.Patterns.Preset.Carlsbad",
    ]),
  );
  const option = options()[0]!;
  await act(async () => {
    option.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    option.click();
  });
  await vi.waitFor(() =>
    expect(square("d5").getAttribute("aria-label")).toBe("d5: Databases.Patterns.Square.BlackPawn"),
  );
  expect(minMoves().value).toBe("5");
});

test("material, bishops, duration and both wings reach the applied pattern", async () => {
  const restoreScroll = stubScrollIntoView();
  onTestFinished(restoreScroll);
  const onApply = await render(null);
  await chooseSelectOption(labelled("Fen.White ♖"), "1");
  await chooseSelectOption(labelled("Fen.Black ♟"), "8");
  await chooseSelectOption(labelled("Fen.Black ♟"), "Databases.Patterns.AnyCount");
  await chooseSelectOption(labelled("Fen.Black ♜"), "2");
  await chooseSelectOption(
    labelled("Databases.Patterns.Bishops"),
    "Databases.Patterns.OppositeColoured",
  );
  const moves = minMoves();
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(moves, "7");
    moves.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const wings = labelled("Databases.Patterns.BothWings");
  await act(async () => wings.click());
  await act(async () => button("Databases.Patterns.Apply")!.click());
  expect(onApply).toHaveBeenCalledWith(
    expect.objectContaining({
      white: { rooks: { min: 1, max: 1 } },
      black: { rooks: { min: 2, max: 2 } },
      bishops: "oppositeColoured",
      pawnsOnBothWings: true,
      minPlies: 14,
    }),
  );
});

test("removing the custom pattern clears it", async () => {
  const onClear = vi.fn();
  await render(carlsbad, vi.fn(), onClear);
  await act(async () => button("Databases.Patterns.Remove:Databases.Patterns.Custom")!.click());
  expect(onClear).toHaveBeenCalledTimes(1);
});

test("a failed catalogue is named at Start from a preset", async () => {
  native.listGamePatterns.mockRejectedValue(new Error("boom"));
  await render(null);
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Databases.Patterns.LoadFailed"),
  );
});
