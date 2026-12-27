import type { Config } from "@lichess-org/chessground/config";
import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { trainingSettings } from "@/state/chessRiddleTrainingSettings";
import { openingNameCache } from "@/hooks/useOpeningName";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { trainingOpenings } from "@/tests/trainingFixtures";
import OpeningPicker from "./OpeningPicker";

const mocks = vi.hoisted(() => ({
  openings: vi.fn(),
  openingFromFens: vi.fn(),
  board: { config: null as Config | null },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    chessriddleTrainingOpenings: mocks.openings,
    getOpeningFromFens: mocks.openingFromFens,
  },
}));
vi.mock("@/chessground/Chessground", () => ({
  Chessground: (config: Config) => {
    mocks.board.config = config;
    return <div data-chessground />;
  },
}));
vi.mock("@/hooks/useFormatSan", () => ({ useFormatSan: () => (san: string) => san }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let host: HTMLElement;
const onChange = vi.fn();
const render = (disabled = false) =>
  act(async () =>
    root.render(
      <MantineProvider env="test">
        <OpeningPicker disabled={disabled} onChange={onChange} />
      </MantineProvider>,
    ),
  );

beforeEach(async () => {
  installMatchMediaStub();
  installResizeObserverStub();
  trainingSettings.reset();
  onChange.mockReset();
  mocks.openings.mockReset().mockResolvedValue(trainingOpenings);
  mocks.openingFromFens.mockReset().mockRejectedValue(new Error("No opening found"));
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  openingNameCache.clear();
  await render();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const trigger = () => host.querySelector<HTMLButtonElement>("[data-training-opening]")!;
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const button = (text: string) =>
  [...dialog().querySelectorAll("button")].find((item) => item.textContent?.startsWith(text))!;
const rows = () =>
  [...dialog().querySelectorAll("button")]
    .map((item) => item.firstElementChild?.textContent ?? "")
    .filter((text) => /Defense|Gambit|Variation|All|Declined/.test(text));
const click = (element: HTMLElement) => act(async () => element.click());
const view = (value: string) =>
  click(dialog().querySelector<HTMLInputElement>(`input[value="${value}"]`)!);
const search = (text: string) =>
  act(async () => {
    const input = dialog().querySelector<HTMLInputElement>(
      'input[type="text"], input:not([type])',
    )!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const play = (from: string, to: string) =>
  act(async () =>
    mocks.board.config!.movable!.events!.after!(from as never, to as never, {} as never),
  );

test("reads the openings on opening, popular ones first, and leads into the variations", async () => {
  expect(mocks.openings).not.toHaveBeenCalled();
  expect(trigger().textContent).toContain("Training.Opening.All");
  await click(trigger());
  expect(rows()).toEqual(["Training.Opening.All", "Sicilian Defense", "Queen's Gambit"]);
  await view("alphabetical");
  expect(rows()).toEqual([
    "Training.Opening.All",
    "Grünfeld Defense",
    "Queen's Gambit",
    "Sicilian Defense",
  ]);
  await click(button("Sicilian Defense"));
  expect(rows()).toEqual([
    "Sicilian Defense: Training.Opening.AllVariations",
    "Najdorf Variation",
    "O'Kelly Variation",
  ]);
  expect(onChange).not.toHaveBeenCalled();
  await click(button("Najdorf"));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({
    opening: "sicilian-defense",
    variation: "najdorf-variation",
  });
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
});

test("an opening without variations is chosen at once, and the chosen one is not asked for again", async () => {
  await click(trigger());
  await search("grün");
  await click(button("Grünfeld"));
  const grunfeld = { opening: "grunfeld-defense", variation: null };
  expect(onChange).toHaveBeenCalledExactlyOnceWith(grunfeld);
  await act(async () => trainingSettings.chooseOpening(grunfeld));
  expect(trigger().textContent).toContain("Grünfeld Defense");
  await click(trigger());
  await search("grün");
  expect(button("Grünfeld").getAttribute("aria-pressed")).toBe("true");
  await click(button("Grünfeld"));
  expect(onChange).toHaveBeenCalledOnce();
});

test("a search without a result says so", async () => {
  await click(trigger());
  await search("zzz");
  expect(dialog().textContent).toContain("Training.Opening.NoneFound");
});

test("a failed read shows its reason and can be repeated", async () => {
  mocks.openings.mockRejectedValueOnce("network");
  await click(trigger());
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe("Training.Error.Network");
  await click(button("Training.Retry"));
  expect(rows()).toContain("Sicilian Defense");
});

test("moves on the board find their opening and the wider ones", async () => {
  await click(trigger());
  await view("moves");
  expect(dialog().textContent).toContain("Training.Opening.PlayMoves");
  mocks.openingFromFens.mockResolvedValue("Sicilian Defense: Najdorf Variation");
  await play("e2", "e4");
  await play("c7", "c5");
  expect(dialog().querySelector("[data-training-opening-moves]")?.textContent).toBe("1.e4 c5");
  expect(
    mocks.openingFromFens.mock.lastCall![0].map((fen: string) => fen.split(" ").slice(0, 2)),
  ).toEqual([
    ["rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR", "w"],
    ["rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR", "b"],
    ["rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR", "w"],
  ]);
  expect(rows()).toEqual(["Sicilian Defense: Najdorf Variation", "Sicilian Defense"]);
  await click(button("Common.Undo"));
  expect(dialog().querySelector("[data-training-opening-moves]")?.textContent).toBe("1.e4");
  await click(button("Common.Reset"));
  expect(dialog().textContent).toContain("Training.Opening.PlayMoves");
});

test("from an opening's variations all of them or the other openings can be chosen", async () => {
  await click(trigger());
  await click(button("Sicilian Defense"));
  await click(button("Training.Opening.Back"));
  expect(rows()).toContain("Queen's Gambit");
  await click(button("Queen's Gambit"));
  await click(button("Queen's Gambit: Training.Opening.AllVariations"));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ opening: "queens-gambit", variation: null });
  await click(trigger());
  await view("alphabetical");
  await click(button("Grünfeld"));
  expect(onChange).toHaveBeenLastCalledWith({ opening: "grunfeld-defense", variation: null });
});

test("a picker that was disabled while open stays closed afterwards", async () => {
  await click(trigger());
  await render(true);
  await render(false);
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
});

test("the openings are announced as loading, and moves only once their opening is known", async () => {
  let arrive!: (openings: typeof trainingOpenings) => void;
  mocks.openings.mockReturnValueOnce(new Promise((resolve) => (arrive = resolve)));
  await click(trigger());
  expect(dialog().textContent).toBe("Common.Loading");
  await act(async () => arrive(trainingOpenings));
  await view("moves");
  let none!: (cause: Error) => void;
  mocks.openingFromFens.mockReturnValueOnce(new Promise((_, reject) => (none = reject)));
  await play("h2", "h4");
  expect(dialog().textContent).not.toContain("Training.Opening.NoneForMoves");
  await act(async () => none(new Error("No opening found")));
  expect(dialog().textContent).toContain("Training.Opening.NoneForMoves");
  // Back at the same move, the answer is remembered and not asked for again.
  const asked = mocks.openingFromFens.mock.calls.length;
  await play("h7", "h5");
  await click(button("Common.Undo"));
  expect(mocks.openingFromFens).toHaveBeenCalledTimes(asked + 1);
  expect(dialog().textContent).toContain("Training.Opening.NoneForMoves");
});

test("moves without puzzles say so", async () => {
  await click(trigger());
  await view("moves");
  await play("h2", "h4");
  expect(dialog().textContent).toContain("Training.Opening.NoneForMoves");
});
