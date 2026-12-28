import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ReviewTimeClass } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { fideKindsForGame } from "./fide";
import type { RatingSystem } from "./index";
import { RatingSuggestion } from "./RatingSuggestion";

const mocks = vi.hoisted(() => ({
  linkedId: vi.fn<(playerName: string) => string | undefined>(),
  history: vi.fn<() => { data?: unknown; error?: unknown }>(),
}));
vi.mock("./useRatings", () => ({
  useLinkedRatingId: (_system: unknown, playerName: string) => mocks.linkedId(playerName),
  useRatingHistory: () => mocks.history(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}(${opts.system} ${opts.rating} ${opts.color})` : key,
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const system = {
  id: "fide",
  label: "FIDE",
  kindsForGame: fideKindsForGame,
} as unknown as RatingSystem;
const history = {
  standard: [
    { month: "2025-01", rating: 1900 },
    { month: "2026-03", rating: 1987 },
  ],
  blitz: [],
};

let host: HTMLDivElement;
let root: Root;
const onUse = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.linkedId.mockImplementation((name) => (name === "Beck, Felix" ? "1503014" : undefined));
  mocks.history.mockReturnValue({ data: history });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(props: {
  playerName?: string;
  currentElo?: number | null;
  date?: string;
  timeControl?: string;
  eventClasses?: ReviewTimeClass[];
}) {
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <RatingSuggestion
          system={system}
          playerName={props.playerName ?? "Beck, Felix"}
          colorLabel="White"
          game={{
            date: props.date ?? "2026.03.14",
            timeControl: props.timeControl,
            eventClasses: props.eventClasses ?? [],
          }}
          currentElo={props.currentElo}
          onUse={onUse}
        />
      </MantineProvider>,
    );
  });
}

test("a linked player with an empty Elo gets the rating of the game's month, and Use hands it over", async () => {
  await render({ currentElo: undefined });
  expect(host.textContent).toContain("FIDE 1987 (2026-03)");
  const use = host.querySelector("button")!;
  expect(use.getAttribute("aria-label")).toBe("Databases.FIDE.UseRatingFor(FIDE 1987 White)");
  await act(async () => use.click());
  expect(onUse).toHaveBeenCalledExactlyOnceWith(1987);
});

test("a differing entered Elo still shows the suggestion", async () => {
  await render({ currentElo: 1850 });
  expect(host.textContent).toContain("FIDE 1987 (2026-03)");
});

test.each([
  ["the entered Elo already matches", { currentElo: 1987 }],
  ["the player has no link", { playerName: "Someone Else" }],
  ["the player name is empty (read-only form)", { playerName: "" }],
  ["the game has no known month", { date: "2026.??.??" }],
  ["the kind has no rating (no fallback to standard)", { timeControl: "180+2" }],
  ["the event's kind has no rating", { eventClasses: ["blitz" as const] }],
])("nothing is shown when %s", async (_case, props) => {
  await render(props);
  expect(host.querySelector("[data-rating-suggestion]")).toBeNull();
});

test.each([
  ["while the history loads", {}],
  ["after a failed lookup", { error: new Error("offline") }],
])("nothing is shown %s", async (_case, state) => {
  mocks.history.mockReturnValue(state);
  await render({});
  expect(host.querySelector("[data-rating-suggestion]")).toBeNull();
});
