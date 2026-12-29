import { wheelClick } from "@/tests/pointer";
import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CrossTableGame } from "@/bindings";
import { catalogueI18n } from "@/tests/catalogues";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { TournamentCrossTable } from "./TournamentCrossTable";

installMatchMediaStub({ matches: (query) => query === "" });
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const PLAYERS = ["Ann", "Ben", "Cid", "Dee", "Eve", "Fay", "Gus", "Hal"];
const game = (
  id: number,
  white: number,
  black: number,
  result: CrossTableGame["result"],
  round: string,
) =>
  ({
    id,
    white: PLAYERS[white],
    white_id: white + 1,
    black: PLAYERS[black],
    black_id: black + 1,
    result,
    round,
    date: "2026.04.01",
  }) as CrossTableGame;

const onOpenInBackground = vi.fn();
async function render(games: CrossTableGame[], onOpen = vi.fn(), failure?: string) {
  const i18n = await catalogueI18n("de-DE");
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MantineProvider>
          <TournamentCrossTable
            games={games}
            fetching={false}
            failure={failure}
            resetKey={1}
            onOpen={onOpen}
            onOpenInBackground={onOpenInBackground}
          />
        </MantineProvider>
      </I18nextProvider>,
    ),
  );
  return onOpen;
}
const rowTexts = () =>
  [...host.querySelectorAll("tbody tr:not([aria-hidden])")]
    .map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent))
    .filter((cells) => cells.length > 1);

test("a round robin shows the grid and its tie-break, and a result opens its game", async () => {
  const games = [
    game(11, 0, 1, "1-0", "1"),
    game(12, 1, 2, "1/2-1/2", "2"),
    game(13, 2, 0, "1/2-1/2", "3"),
  ];
  const onOpen = await render(games);
  expect([...host.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual([
    "Spieler",
    "Punkte",
    "1",
    "2",
    "3",
    "SoBe",
    "Perf.",
  ]);
  expect(rowTexts()).toEqual([
    ["1Ann", "1½/2", "", "½", "1", "1", "–"],
    ["2Cid", "1/2", "½", "", "½", "1", "–"],
    ["3Ben", "½/2", "0", "½", "", "0,5", "–"],
  ]);
  const button = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Ann – Ben · 1-0 · Runde 1 · 2026.04.01"]',
  )!;
  const header = host.querySelector("thead [data-tooltip='Cid']")!;
  expect(header.getAttribute("aria-label")).toBe("2 Cid");
  expect(host.querySelector("thead [aria-description='Sonneborn-Berger-Wertung']")).not.toBeNull();
  expect(button.dataset.tooltip).toBe(button.getAttribute("aria-label"));
  await act(async () => button.click());
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(games[0]);
  await wheelClick(button);
  expect(onOpenInBackground).toHaveBeenCalledExactlyOnceWith(games[0]);
  expect(onOpen).toHaveBeenCalledOnce();
});

test("an open shows the opponent's rank, the colour played and the result per round", async () => {
  await render([
    game(21, 0, 1, "1-0", "1"),
    game(22, 2, 3, "1-0", "1"),
    game(23, 4, 5, "1/2-1/2", "1"),
    game(24, 6, 7, "*", "1"),
    game(25, 2, 0, "0-1", "2"),
  ]);
  const rows = rowTexts();
  expect(rows[0]).toEqual(["1Ann", "2/2", "51", "21", "–"]);
  expect(rows[1].slice(0, 4)).toEqual(["2Cid", "1/2", "61", "10"]);
  const sides = [...host.querySelectorAll("tbody tr")[0].querySelectorAll("[data-side]")];
  expect(sides.map((side) => side.getAttribute("data-side"))).toEqual(["white", "black"]);
  expect(host.querySelector("thead")!.textContent).not.toContain("SoBe");
  expect(rows.find(([name]) => name.endsWith("Gus"))![2]).toContain("*");
});

test("a match shows colour and result without the opponent, and the ratings", async () => {
  const rated = { white_elo: 2400, black_elo: 2500 };
  await render([
    { ...game(31, 0, 1, "1/2-1/2", "1"), ...rated },
    { ...game(32, 0, 1, "1-0", "2"), ...rated },
  ]);
  expect(rowTexts()).toEqual([
    ["1Ann2400", "1½/2", "½", "1", "2693"],
    ["2Ben2500", "½/2", "½", "0", "2207"],
  ]);
  expect(host.querySelectorAll("tbody [data-side]")).toHaveLength(4);
});

test("a large pool shows standings and renders only the rows near the view", async () => {
  const pool = Array.from({ length: 200 }, (_, index) => ({
    ...game(100 + index, 0, 1, "1-0", "?"),
    black: `Guest ${index}`,
    black_id: 1000 + index,
  }));
  await render(pool);
  expect([...host.querySelectorAll("thead th")].map((th) => th.textContent)).toEqual([
    "Spieler",
    "Punkte",
    "Perf.",
  ]);
  const rows = rowTexts();
  expect(rows[0].slice(0, 2)).toEqual(["1Ann", "200/200"]);
  expect(rows.length).toBeLessThan(100);
});

test("games that could not be read show the failure instead of an empty tournament", async () => {
  await render([], vi.fn(), "Datenbank nicht lesbar");
  expect(host.textContent).toContain("Datenbank nicht lesbar");
  expect(host.textContent).not.toContain("Keine Spieler gefunden");
  await render([]);
  expect(host.textContent).toContain("Keine Spieler gefunden");
});
