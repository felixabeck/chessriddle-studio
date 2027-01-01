import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { labelledByText } from "@/tests/accessibleText";
import { catalogueI18n } from "@/tests/catalogues";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { rangeSliderThumbs } from "@/tests/rangeSliderDrag";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import PuzzleSettingsPanel from "./PuzzleSettingsPanel";

const i18nMock = vi.hoisted(() => ({
  t: (key: string) => key,
  language: "en-US",
}));

vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: i18nMock.t, i18n: { language: i18nMock.language } }),
}));

afterEach(() => {
  i18nMock.t = (key: string) => key;
  i18nMock.language = "en-US";
});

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

test.each([
  {
    locale: "de-DE" as const,
    forkLabel: "Gabel",
    endgameGroup: "Endspiele",
    queenEndgameLabel: "Endspiele: Dame",
    endgameQuery: "Endspiel",
    otherGroup: "Sonstige",
  },
  {
    locale: "en-US" as const,
    forkLabel: "Fork",
    endgameGroup: "Endgames",
    queenEndgameLabel: "Endgames: Queen",
    endgameQuery: "endgame",
    otherGroup: "Other",
  },
])(
  "local puzzle themes are translated, grouped, searchable and keep endgame context in $locale",
  async ({ locale, forkLabel, endgameGroup, queenEndgameLabel, endgameQuery, otherGroup }) => {
    const instance = await catalogueI18n(locale);
    i18nMock.t = instance.t.bind(instance);
    i18nMock.language = locale;

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    const render = async (selectedTheme: string | null) => {
      await act(async () =>
        root.render(
          <MantineProvider env="test">
            <PuzzleSettingsPanel
              opened
              onOpenedChange={vi.fn()}
              themesTableMissing={false}
              availableThemes={["queenEndgame", "fork", "custom_theme"]}
              selectedTheme={selectedTheme}
              onSelectedThemeChange={vi.fn()}
              onTrackTimeDisabled={vi.fn()}
            />
          </MantineProvider>,
        ),
      );
    };

    await render(null);
    const input = host.querySelector<HTMLInputElement>(
      `input[placeholder="${instance.t("Puzzle.AllThemes")}"]`,
    )!;
    await act(async () => input.click());

    const listboxId = input.getAttribute("aria-controls");
    const listbox = document.getElementById(listboxId!)!;
    const groupLabels = [...listbox.querySelectorAll(".mantine-Select-groupLabel")].map(
      (node) => node.textContent,
    );
    expect(groupLabels).toContain(endgameGroup);
    expect(groupLabels).toContain(otherGroup);

    const optionsText = () =>
      [...listbox.querySelectorAll('[role="option"]')].map((node) => node.textContent);
    expect(optionsText()).toContain(forkLabel);
    expect(optionsText()).toContain(queenEndgameLabel);
    expect(optionsText()).toContain("Custom Theme");

    const setInputValue = async (value: string) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      await act(async () => {
        setter.call(input, value);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    await setInputValue(forkLabel);
    expect(optionsText()).toEqual([forkLabel]);

    await setInputValue(endgameQuery);
    expect(optionsText()).toEqual([queenEndgameLabel]);

    await render("queenEndgame");
    expect(input.value).toBe(queenEndgameLabel);

    await act(async () => root.unmount());
    host.remove();
  },
);
