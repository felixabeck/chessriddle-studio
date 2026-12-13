import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { moveNotationTypeAtom } from "@/state/atoms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { droppedGroupOrder, NamedPositionList, type NamedPositionEntry } from "./NamedPositionList";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "de", resolvedLanguage: "de" },
    t: (key: string, options?: { count?: number }) =>
      options?.count !== undefined ? `${key}:${options.count}` : key,
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  installMatchMediaStub();
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const NBSP = "\u00a0";

/** An entry whose line is `sans` from ply `start + 1` on. */
const entry = (
  key: string,
  name: string,
  sans: string,
  lines = 1,
  start = 0,
): NamedPositionEntry => ({
  key,
  name,
  line: () => sans.split(" ").map((san, index) => ({ san, halfMoves: start + index + 1 })),
  depth: 0,
  lines,
});

async function render(
  entries: NamedPositionEntry[],
  reorder?: { onReorder: (keys: string[]) => void; reorderDisabled?: boolean },
) {
  const store = createStore();
  store.set(moveNotationTypeAtom, "letters");
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <NamedPositionList entries={entries} onActivate={() => {}} {...reorder} />
        </Provider>
      </MantineProvider>,
    ),
  );
  return [...host.querySelectorAll<HTMLElement>("[data-named-position]")];
}

test("a repeated name shows its numbered move in the reader's piece letters, a unique one does not", async () => {
  const rows = await render([
    entry("0", "Morra Gambit", "e4 c5 d4 cxd4 c3", 30),
    entry("0.0", "abgelehnt", "e4 c5 d4 cxd4 c3 Nf6", 23),
    entry("0.1", "abgelehnt", "e4 c5 d4 cxd4 c3 d3", 7),
    entry("1", "Bird", "f4", 12),
  ]);
  expect(rows.map((row) => [row.dataset.namedPosition, row.dataset.moves])).toEqual([
    ["Morra Gambit", undefined],
    ["abgelehnt", `3...${NBSP}Sf6`],
    ["abgelehnt", `3...${NBSP}d3`],
    ["Bird", undefined],
  ]);
  // The move sits beside the name, dimmed like the counts.
  const moves = rows[1].querySelector<HTMLElement>("[data-named-position-moves]")!;
  expect(moves.previousElementSibling?.textContent).toBe("abgelehnt");
  expect(moves.textContent).toBe(`3...${NBSP}Sf6`);
  expect(moves.style.color).toBe("var(--mantine-color-dimmed)");
  expect(rows[1].textContent).toBe(`abgelehnt3...${NBSP}Sf6Notation.Focus.Lines:23`);
  expect(rows[0].textContent).toBe("Morra GambitNotation.Focus.Lines:30");
  expect(rows[0].querySelector("[data-named-position-moves]")).toBeNull();
});

test("equal names on the same move show the line back to where they part", async () => {
  const rows = await render([
    entry("0", "Abtausch", "e4 c6 d4 d5 exd5"),
    entry("1", "Abtausch", "e4 c6 Nf3 d5 exd5"),
    entry("2", "Open Sicilian", "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6"),
    entry("3", "Open Sicilian", "e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nf6"),
  ]);
  expect(rows.map((row) => row.dataset.moves)).toEqual([
    `2.${NBSP}d4 d5 3.${NBSP}exd5`,
    `2.${NBSP}Sf3 d5 3.${NBSP}exd5`,
    // Longer than three moves: the move where it parts and its own move.
    `2...${NBSP}d6 … 4...${NBSP}Sf6`,
    `2...${NBSP}e6 … 4...${NBSP}Sf6`,
  ]);
});

test("a White move after a Black-to-move start keeps the number its ply gives", async () => {
  // Ply 2 is Black's first move "1...", ply 3 is White's second move "2.".
  const rows = await render([
    entry("0", "Line", "c5 Nf3", 1, 1),
    entry("1", "Line", "e6 Nf3", 1, 1),
    entry("2", "Other", "e6 d4", 1, 1),
    entry("3", "Other", "e6 d4 d5", 1, 1),
  ]);
  expect(rows.map((row) => row.dataset.moves)).toEqual([
    `1...${NBSP}c5 2.${NBSP}Sf3`,
    `1...${NBSP}e6 2.${NBSP}Sf3`,
    `2.${NBSP}d4`,
    `2...${NBSP}d5`,
  ]);
});

/** `entry` at `depth`. */
const nested = (key: string, name: string, depth: number) => ({
  ...entry(key, name, "e4"),
  depth,
});

test("with reordering, entries of a group of two or more get a grip; one alone does not", async () => {
  const entries = [
    nested("0", "King pawn", 0),
    nested("0.0", "Open", 1),
    nested("0.0.0", "Ruy Lopez", 2),
    nested("0.1", "Sicilian", 1),
    nested("1", "Queen pawn", 0),
  ];
  const rows = await render(entries, { onReorder: () => {} });
  const grips = rows.map((row) => row.querySelector("[data-named-position-grip]") !== null);
  expect(rows.map((row) => row.dataset.namedPosition)).toEqual([
    "King pawn",
    "Open",
    "Ruy Lopez",
    "Sicilian",
    "Queen pawn",
  ]);
  expect(grips).toEqual([true, true, false, true, true]);
  // The entry without a grip keeps the grip's column, so names line up by their level.
  expect(rows[2].firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  const grip = rows[1].querySelector<HTMLElement>("[data-named-position-grip]")!;
  expect(grip.getAttribute("aria-label")).toBe("Board.Practice.Build.ReorderNamedPosition");
  // A keyboard user reaches the grip.
  expect(grip.tabIndex).toBe(0);
  // Each group nests in its parent's entry, so a drag carries the names below with it.
  const openEntry = rows[1].parentElement!;
  expect(openEntry.contains(rows[2])).toBe(true);
  expect(openEntry.contains(rows[3])).toBe(false);
});

test("with reordering but no level holding two entries, no row has a grip or its column", async () => {
  const rows = await render([nested("0", "King pawn", 0), nested("0.0", "Open", 1)], {
    onReorder: () => {},
  });
  expect(host.querySelectorAll("[data-named-position-grip]")).toHaveLength(0);
  expect(rows.map((row) => row.querySelector("[aria-hidden]"))).toEqual([null, null]);
});

test("without reordering, or while a change is saved, no entry can be dragged", async () => {
  const entries = [nested("0", "King pawn", 0), nested("1", "Queen pawn", 0)];
  let rows = await render(entries);
  expect(host.querySelectorAll("[data-named-position-grip]")).toHaveLength(0);
  expect(rows[0].querySelector("[aria-hidden]")).toBeNull();
  rows = await render(entries, { onReorder: () => {}, reorderDisabled: true });
  const grip = rows[0].querySelector<HTMLElement>("[data-named-position-grip]");
  // The grip stays in place, but it is no drag handle: not reachable, nothing to lift.
  expect(grip).not.toBeNull();
  expect(grip?.hasAttribute("data-rfd-drag-handle-draggable-id")).toBe(false);
  expect(grip?.hasAttribute("tabindex")).toBe(false);
});

test("a drop gives the new order of the group it changed, nested groups included", () => {
  const entries = [
    nested("0", "King pawn", 0),
    nested("0.0", "Open", 1),
    nested("0.1", "Sicilian", 1),
    nested("0.2", "French", 1),
    nested("1", "Queen pawn", 0),
  ];
  const groups = new Map([
    [-1, [0, 4]],
    [0, [1, 2, 3]],
  ]);
  const drop = (droppableId: string, from: number, to: number | null, toId = droppableId) =>
    droppedGroupOrder(entries, groups, {
      source: { droppableId, index: from },
      destination: to === null ? null : { droppableId: toId, index: to },
    });
  expect(drop("named-group:0", 2, 0)).toEqual(["0.2", "0.0", "0.1"]);
  expect(drop("named-group:0", 0, 2)).toEqual(["0.1", "0.2", "0.0"]);
  expect(drop("named-group:-1", 1, 0)).toEqual(["1", "0"]);
  // Nothing changed: dropped outside, in another group, or where it started.
  expect(drop("named-group:0", 1, null)).toBeNull();
  expect(drop("named-group:0", 1, 0, "named-group:-1")).toBeNull();
  expect(drop("named-group:0", 1, 1)).toBeNull();
});
