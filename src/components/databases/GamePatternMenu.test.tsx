import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { GamePatternPreset, GamePatternPresetInfo } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import {
  GamePatternChips,
  GamePatternMenu,
  resetGamePatternPresetsForTests,
} from "./GamePatternMenu";

const native = vi.hoisted(() => ({ listGamePatterns: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: native }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) =>
      values ? `${key}:${Object.values(values).join(",")}` : key,
  }),
}));

installMatchMediaStub();

const catalogue: GamePatternPresetInfo[] = [
  { id: "whiteIqp", category: "pawnStructure", pattern: { minPlies: 10 } },
  { id: "carlsbad", category: "pawnStructure", pattern: { minPlies: 10 } },
  { id: "rookEnding", category: "endgame", pattern: { minPlies: 6 } },
  { id: "checkmate", category: "gameEvent" },
  { id: "oppositeSideCastling", category: "castling" },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  resetGamePatternPresetsForTests();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(node: React.ReactNode) {
  await act(async () => {
    root.render(<MantineProvider>{node}</MantineProvider>);
  });
}

const trigger = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label^="Databases.Patterns.Menu"]')!;
const items = () => [
  ...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"], [role="menuitem"]'),
];

test("the menu lists presets by category and toggles them", async () => {
  native.listGamePatterns.mockResolvedValue(catalogue);
  const onToggle = vi.fn();
  const onCustom = vi.fn();
  await render(
    <GamePatternMenu
      active={["carlsbad"]}
      customActive={false}
      onToggle={onToggle}
      onCustom={onCustom}
    />,
  );
  expect(trigger().getAttribute("aria-label")).toBe("Databases.Patterns.MenuFiltersSet");
  expect(trigger().getAttribute("aria-pressed")).toBe("true");
  await act(async () => trigger().click());
  await vi.waitFor(() => expect(items().length).toBe(catalogue.length + 1));
  const labels = [...document.querySelectorAll(".mantine-Menu-label")].map(
    (label) => label.textContent,
  );
  expect(labels).toEqual([
    "Databases.Patterns.Category.PawnStructure",
    "Databases.Patterns.Category.Endgame",
    "Databases.Patterns.Category.GameEvent",
    "Databases.Patterns.Category.Castling",
  ]);
  const carlsbad = items().find((item) => item.textContent?.includes("Preset.Carlsbad"))!;
  // A preset is a checkbox item, though Mantine writes "menuitem".
  expect(carlsbad.getAttribute("role")).toBe("menuitemcheckbox");
  expect(carlsbad.getAttribute("aria-checked")).toBe("true");
  const iqp = items().find((item) => item.textContent?.includes("Preset.WhiteIqp"))!;
  expect(iqp.getAttribute("aria-checked")).toBe("false");
  await act(async () => iqp.click());
  expect(onToggle).toHaveBeenCalledWith("whiteIqp" satisfies GamePatternPreset);
  const custom = items().find((item) => item.textContent === "Databases.Patterns.CustomEllipsis")!;
  await act(async () => custom.click());
  expect(onCustom).toHaveBeenCalledTimes(1);
});

test("a failed catalogue shows an error instead of an empty list", async () => {
  native.listGamePatterns.mockRejectedValue(new Error("boom"));
  await render(
    <GamePatternMenu active={[]} customActive={false} onToggle={vi.fn()} onCustom={vi.fn()} />,
  );
  expect(trigger().getAttribute("aria-pressed")).toBe("false");
  await act(async () => trigger().click());
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Databases.Patterns.LoadFailed"),
  );
  // The custom pattern stays reachable.
  expect(items().map((item) => item.textContent)).toEqual(["Databases.Patterns.CustomEllipsis"]);
  // The next opening asks again.
  native.listGamePatterns.mockResolvedValue(catalogue);
  await act(async () => trigger().click());
  await act(async () => trigger().click());
  await vi.waitFor(() =>
    expect(items().map((item) => item.textContent)).toContain("Databases.Patterns.Preset.WhiteIqp"),
  );
  expect(document.body.textContent).not.toContain("Databases.Patterns.LoadFailed");
});

test("chips show the active filters and remove them", async () => {
  const onRemove = vi.fn();
  const onRemoveCustom = vi.fn();
  await render(
    <GamePatternChips
      active={["whiteIqp", "checkmate"]}
      customActive
      onRemove={onRemove}
      onRemoveCustom={onRemoveCustom}
    />,
  );
  const remove = (pattern: string) =>
    container.querySelector<HTMLButtonElement>(
      `button[aria-label="Databases.Patterns.Remove:${pattern}"]`,
    )!;
  expect(container.textContent).toContain("Databases.Patterns.Preset.WhiteIqp");
  // Each chip's remove button is reachable by keyboard and assistive technology.
  expect(remove("Databases.Patterns.Custom").tabIndex).toBe(0);
  expect(remove("Databases.Patterns.Custom").getAttribute("aria-hidden")).toBe("false");
  await act(async () => remove("Databases.Patterns.Preset.Checkmate").click());
  expect(onRemove).toHaveBeenCalledWith("checkmate");
  await act(async () => remove("Databases.Patterns.Custom").click());
  expect(onRemoveCustom).toHaveBeenCalledTimes(1);
});

test("no chips without active filters", async () => {
  await render(
    <GamePatternChips
      active={[]}
      customActive={false}
      onRemove={vi.fn()}
      onRemoveCustom={vi.fn()}
    />,
  );
  expect(container.querySelector(".mantine-Pill-root")).toBeNull();
});
