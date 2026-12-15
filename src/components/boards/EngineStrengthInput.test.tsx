import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { EngineConfig, EngineOption } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import type { LocalEngine } from "@/utils/engines";
import { EngineStrengthInput } from "./EngineStrengthInput";

installMatchMediaStub();
installResizeObserverStub();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { elo?: number }) =>
      options?.elo === undefined ? key : `${key}:${options.elo}`,
  }),
}));
const engineConfig = vi.hoisted(() => ({ data: undefined as EngineConfig | undefined }));
vi.mock("@/components/engines/useEngineConfig", () => ({
  useEngineConfig: () => ({ data: engineConfig.data }),
}));

const engine = {
  type: "local",
  id: "stockfish",
  name: "Stockfish",
  version: "19",
  filename: "stockfish",
  handle: { id: { id: "stockfish" }, kind: "engine" },
} as LocalEngine;

const strengthOptions: EngineConfig["options"] = [
  { type: "check", value: { name: "UCI_LimitStrength", default: false } },
  { type: "spin", value: { name: "UCI_Elo", default: 1320n, min: 1320n, max: 3190n } },
];

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  engineConfig.data = { name: "Stockfish", options: strengthOptions };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

/**
 * Renders the control and returns what its last update makes of `current`, the player's settings
 * at the moment the update is applied (the rendered ones unless a test says otherwise).
 */
async function render(settings: EngineOption[]) {
  const updateSettings =
    vi.fn<(update: (prev: readonly EngineOption[]) => EngineOption[]) => void>();
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <EngineStrengthInput engine={engine} settings={settings} updateSettings={updateSettings} />
      </MantineProvider>,
    );
  });
  return {
    updateSettings,
    lastWrite: (current: readonly EngineOption[] = settings) =>
      updateSettings.mock.lastCall![0](current),
  };
}

const option = (label: string) =>
  [...host.querySelectorAll<HTMLInputElement>("input[type='radio']")].find(
    (input) => host.querySelector(`label[for="${input.id}"]`)?.textContent === label,
  )!;

test("an engine without the strength options shows no strength control", async () => {
  engineConfig.data = { name: "Engine", options: strengthOptions.slice(0, 1) };
  await render([]);
  expect(host.textContent).not.toContain("Board.Opponent.Strength");
  expect(host.querySelector("input[type='radio']")).toBeNull();
  engineConfig.data = undefined;
  await render([]);
  expect(host.textContent).not.toContain("Board.Opponent.Strength");
  expect(host.querySelector("input[type='radio']")).toBeNull();
});

test("full strength is chosen by default and hides the rating slider", async () => {
  await render([]);
  expect(host.textContent).toContain("Board.Opponent.Strength");
  expect(option("Board.Opponent.FullStrength").checked).toBe(true);
  expect(host.querySelector("[role='slider']")).toBeNull();
});

test("choosing Limited switches the engine's strength limit on at its default rating", async () => {
  const { lastWrite } = await render([{ type: "string", name: "Threads", value: "2" }]);
  await act(async () => option("Board.Opponent.LimitedStrength").click());
  expect(lastWrite()).toEqual([
    { type: "string", name: "Threads", value: "2" },
    { type: "string", name: "UCI_LimitStrength", value: "true" },
    { type: "string", name: "UCI_Elo", value: "1320" },
  ]);
});

test("a limited engine shows its rating and the slider writes the new one", async () => {
  const { lastWrite } = await render([
    { type: "string", name: "UCI_LimitStrength", value: "true" },
    { type: "string", name: "UCI_Elo", value: "1500" },
  ]);
  expect(option("Board.Opponent.LimitedStrength").checked).toBe(true);
  expect(host.textContent).toContain("Board.Opponent.StrengthElo:1500");
  const thumb = host.querySelector<HTMLElement>("[role='slider']")!;
  expect(thumb.getAttribute("aria-label")).toBe("Engines.Options.UCI_Elo.Label");
  expect(thumb.getAttribute("aria-valuemin")).toBe("1320");
  expect(thumb.getAttribute("aria-valuemax")).toBe("3190");

  await act(async () => {
    thumb.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  expect(lastWrite()).toEqual([
    { type: "string", name: "UCI_LimitStrength", value: "true" },
    { type: "string", name: "UCI_Elo", value: "1510" },
  ]);
  // While the parent saves it, the readout keeps the chosen rating, and the next key press
  // builds on it rather than on the rating stored before.
  expect(host.textContent).toContain("Board.Opponent.StrengthElo:1510");
  await act(async () => {
    thumb.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  expect(lastWrite()).toEqual([
    { type: "string", name: "UCI_LimitStrength", value: "true" },
    { type: "string", name: "UCI_Elo", value: "1520" },
  ]);
});

test("switching back to full strength keeps the chosen rating for later", async () => {
  const { lastWrite } = await render([
    { type: "string", name: "UCI_LimitStrength", value: "true" },
    { type: "string", name: "UCI_Elo", value: "1800" },
  ]);
  await act(async () => option("Board.Opponent.FullStrength").click());
  expect(lastWrite()).toEqual([
    { type: "string", name: "UCI_LimitStrength", value: "false" },
    { type: "string", name: "UCI_Elo", value: "1800" },
  ]);
});

test("an engine that limits its strength by default shows Limited until told otherwise", async () => {
  engineConfig.data = {
    name: "Engine",
    options: [
      { type: "check", value: { name: "UCI_LimitStrength", default: true } },
      strengthOptions[1],
    ],
  };
  const { lastWrite } = await render([]);
  expect(option("Board.Opponent.LimitedStrength").checked).toBe(true);
  expect(host.textContent).toContain("Board.Opponent.StrengthElo:1320");
  await act(async () => option("Board.Opponent.FullStrength").click());
  expect(lastWrite()).toEqual([
    { type: "string", name: "UCI_LimitStrength", value: "false" },
    { type: "string", name: "UCI_Elo", value: "1320" },
  ]);
});

test("an engine that always plays at a rating shows only the slider", async () => {
  engineConfig.data = {
    name: "Maia",
    options: [{ type: "spin", value: { name: "UCI_Elo", default: 1500n, min: 600n, max: 2600n } }],
  };
  const { lastWrite } = await render([{ type: "string", name: "MultiPV", value: "1" }]);
  expect(host.querySelector("input[type='radio']")).toBeNull();
  expect(host.textContent).toContain("Board.Opponent.StrengthElo:1500");
  await act(async () => {
    host
      .querySelector("[role='slider']")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  expect(lastWrite()).toEqual([
    { type: "string", name: "MultiPV", value: "1" },
    { type: "string", name: "UCI_Elo", value: "1510" },
  ]);
});

// Regression for the Mantine patch (patches/@mantine__hooks@8.3.14.patch): a tap on a touchpad
// presses and releases within one frame.
test("a click shorter than a frame writes the rating it shows", async () => {
  const { lastWrite } = await render([
    { type: "string", name: "UCI_LimitStrength", value: "true" },
    { type: "string", name: "UCI_Elo", value: "1500" },
  ]);
  const track = host.querySelector<HTMLElement>("[role='slider']")!.parentElement!.parentElement!;
  vi.spyOn(track.parentElement!, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, 10),
  );
  vi.spyOn(track, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 10));
  await act(async () => {
    track.dispatchEvent(new MouseEvent("mousedown", { clientX: 50, clientY: 5, bubbles: true }));
    document.dispatchEvent(new MouseEvent("mouseup", { clientX: 50, clientY: 5, bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  // The middle of 1320 to 3190, in steps of 10.
  expect(host.textContent).toContain("Board.Opponent.StrengthElo:2260");
  expect(lastWrite()).toEqual([
    { type: "string", name: "UCI_LimitStrength", value: "true" },
    { type: "string", name: "UCI_Elo", value: "2260" },
  ]);
});

test("an update applies to the settings current when it lands, not to the rendered ones", async () => {
  const { lastWrite } = await render([{ type: "string", name: "Threads", value: "1" }]);
  await act(async () => option("Board.Opponent.LimitedStrength").click());
  // Threads changed in Advanced settings before this update was applied.
  expect(lastWrite([{ type: "string", name: "Threads", value: "8" }])).toEqual([
    { type: "string", name: "Threads", value: "8" },
    { type: "string", name: "UCI_LimitStrength", value: "true" },
    { type: "string", name: "UCI_Elo", value: "1320" },
  ]);
});

test("the rating shows the stored value as soon as the engine's options arrive", async () => {
  engineConfig.data = undefined;
  const settings: EngineOption[] = [
    { type: "string", name: "UCI_LimitStrength", value: "true" },
    { type: "string", name: "UCI_Elo", value: "2000" },
  ];
  await render(settings);
  expect(host.querySelector("[role='slider']")).toBeNull();
  engineConfig.data = { name: "Stockfish", options: strengthOptions };
  await render(settings);
  expect(host.textContent).toContain("Board.Opponent.StrengthElo:2000");
  expect(host.querySelector("[role='slider']")?.getAttribute("aria-valuenow")).toBe("2000");
});
