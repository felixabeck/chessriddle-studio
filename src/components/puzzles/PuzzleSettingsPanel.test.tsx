import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { labelledByText } from "@/tests/accessibleText";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { rangeSliderThumbs } from "@/tests/rangeSliderDrag";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import PuzzleSettingsPanel from "./PuzzleSettingsPanel";

vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

test("the rating range names its two handles inside a group with its heading", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <PuzzleSettingsPanel
          opened
          onOpenedChange={vi.fn()}
          themesTableMissing={false}
          availableThemes={[]}
          selectedTheme={null}
          onSelectedThemeChange={vi.fn()}
          onTrackTimeDisabled={vi.fn()}
        />
      </MantineProvider>,
    ),
  );
  const thumbs = [...rangeSliderThumbs(host)];
  expect(thumbs.map((thumb) => thumb.getAttribute("aria-label"))).toEqual([
    "Common.From",
    "Common.To",
  ]);
  expect(labelledByText(thumbs[0]!.closest('[role="group"]')!)).toBe("Puzzle.RatingRange");
  await act(async () => root.unmount());
  host.remove();
});
