import { DEFAULT_THEME, MantineProvider, mergeMantineTheme } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createAppTheme } from "@/styles/theme";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { ReviewTimeClass } from "@/utils/timeControl";
import TimeClassToggles, { toggleTimeClass } from "./TimeClassToggles";

// The app's theme: its ActionIcon default colour (gray) and filled-variant resolver are what the
// chosen buttons' fill depends on.
const theme = mergeMantineTheme(DEFAULT_THEME, createAppTheme({ spellCheck: true, fontSize: 100 }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

describe("toggleTimeClass", () => {
  test.each<
    [string, ReviewTimeClass[] | undefined, ReviewTimeClass, ReviewTimeClass[] | undefined]
  >([
    ["from all, a class is chosen alone", undefined, "blitz", ["blitz"]],
    ["a second class joins in display order", ["classical"], "rapid", ["rapid", "classical"]],
    ["a chosen class is switched off", ["rapid", "classical"], "rapid", ["classical"]],
    ["switching off the last class is all again", ["blitz"], "blitz", undefined],
    [
      "choosing the fourth class is all again",
      ["bullet", "blitz", "rapid"],
      "classical",
      undefined,
    ],
  ])("%s", (_name, current, clicked, expected) => {
    expect(toggleTimeClass(current, clicked)).toEqual(expected);
  });
});

describe("TimeClassToggles", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  async function render(value: ReviewTimeClass[] | undefined, onChange = vi.fn()) {
    await act(async () => {
      root.render(
        <MantineProvider theme={theme}>
          <TimeClassToggles value={value} onChange={onChange} />
        </MantineProvider>,
      );
    });
    return onChange;
  }

  const button = (label: string) =>
    container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`) ??
    [...container.querySelectorAll<HTMLButtonElement>("button")].find(
      (candidate) => candidate.textContent === label,
    )!;

  test("all is pressed while no class is chosen, and each class names itself", async () => {
    await render(undefined);
    expect(container.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe(
      "Board.Database.TimeClasses",
    );
    expect(button("Board.Database.TimeClasses.All").getAttribute("aria-pressed")).toBe("true");
    for (const name of ["Bullet", "Blitz", "Rapid", "Classical"]) {
      expect(button(`TimeControl.${name}`).getAttribute("aria-pressed")).toBe("false");
    }
  });

  test("the chosen classes are pressed and all is not", async () => {
    await render(["rapid", "classical"]);
    expect(button("Board.Database.TimeClasses.All").getAttribute("aria-pressed")).toBe("false");
    expect(button("TimeControl.Rapid").getAttribute("aria-pressed")).toBe("true");
    expect(button("TimeControl.Classical").getAttribute("aria-pressed")).toBe("true");
    expect(button("TimeControl.Blitz").getAttribute("aria-pressed")).toBe("false");
  });

  test("a chosen class takes the chosen all's fill and foreground, not the action icons' gray", async () => {
    const chosenAll = () => button("Board.Database.TimeClasses.All").style;
    await render(undefined);
    const allFill = chosenAll().getPropertyValue("--button-bg");
    const allForeground = chosenAll().getPropertyValue("--button-color");
    expect(allForeground).toBe("var(--cf-primary-foreground)");
    await render(["rapid"]);
    const rapid = button("TimeControl.Rapid").style;
    expect(rapid.getPropertyValue("--ai-bg")).toBe(allFill);
    expect(rapid.getPropertyValue("--ai-color")).toBe(allForeground);
  });

  test("a click reports the next classes, and all clears them", async () => {
    const onChange = await render(["classical"]);
    await act(async () => button("TimeControl.Blitz").click());
    expect(onChange).toHaveBeenLastCalledWith(["blitz", "classical"]);
    await act(async () => button("Board.Database.TimeClasses.All").click());
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
});
