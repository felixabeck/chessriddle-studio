import { wheelClick } from "@/tests/pointer";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PersonalGameLink } from "@/bindings";
import enUS from "@/translation/en-US.json";

const translations = enUS.translation as Record<string, string>;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      let text = translations[key] ?? key;
      for (const [k, v] of Object.entries(params ?? {})) {
        text = text.replaceAll(`{{${k}}}`, String(v));
      }
      return text;
    },
    i18n: { language: "en-US" },
  }),
}));

import { PersonalCoachGameLink } from "./PersonalCoachGameLink";

const game: PersonalGameLink = {
  sourceId: "database:my.db3",
  contentId: "c".repeat(64),
  rowNumberHint: 3,
  players: "Felix – Elena",
  dateKey: "20261120",
  analysisKey: "a".repeat(64),
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

async function mount(link: PersonalGameLink, onOpen = vi.fn(), opening = false) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<PersonalCoachGameLink game={link} opening={opening} onOpen={onOpen} />);
  });
  return container.querySelector("button")!;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  container?.remove();
  container = null;
});

describe("a game link in a personal Coach answer (step 9)", () => {
  test("is labelled with the players and the date, and named as opening that game", async () => {
    const button = await mount(game);
    expect(button.textContent).toBe("Felix – Elena, Nov 20, 2026");
    expect(button.getAttribute("aria-label")).toBe("Open the game Felix – Elena, Nov 20, 2026");
  });

  test("an undated game shows its players only, a partial date as far as it is known", async () => {
    expect((await mount({ ...game, dateKey: null })).textContent).toBe("Felix – Elena");
    await act(async () => root!.unmount());
    expect((await mount({ ...game, dateKey: "20261100" })).textContent).toBe(
      "Felix – Elena, Nov 2026",
    );
  });

  test("a game without names says game, with its date when it has one", async () => {
    expect((await mount({ ...game, players: "" })).textContent).toBe("Game, Nov 20, 2026");
    await act(async () => root!.unmount());
    expect((await mount({ ...game, players: "", dateKey: null })).textContent).toBe("Game");
  });

  test("a click opens the segment's game", async () => {
    const onOpen = vi.fn();
    const button = await mount(game, onOpen);
    await act(async () => button.click());
    expect(onOpen).toHaveBeenCalledWith(game, false);
    await wheelClick(button);
    expect(onOpen).toHaveBeenLastCalledWith(game, true);
  });

  test("is marked busy only while its game is being opened", async () => {
    expect((await mount(game)).hasAttribute("aria-busy")).toBe(false);
    await act(async () => root!.unmount());
    expect((await mount(game, vi.fn(), true)).getAttribute("aria-busy")).toBe("true");
  });
});
