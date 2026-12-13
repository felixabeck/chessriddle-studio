import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { StampedGame } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { lex } from "@/state/tests/lexPgn";

const mocks = vi.hoisted(() => ({
  readGames: vi.fn(),
  readGame: vi.fn(),
  applyPgnBatch: vi.fn(),
  deleteGame: vi.fn(),
  setGameSection: vi.fn(),
  notify: vi.fn(),
  visibleIndices: [0, 1, 2, 3],
}));

vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      lexPgn: vi.fn(async (pgn: string) => lex(pgn)),
      readGames: mocks.readGames,
      readGame: mocks.readGame,
      applyPgnBatch: mocks.applyPgnBatch,
      deleteGame: mocks.deleteGame,
      setGameSection: mocks.setGameSection,
    },
  };
});
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 30,
    measure: () => undefined,
    measurementsCache: [],
    getOffsetForIndex: () => undefined,
    scrollToOffset: () => undefined,
    getVirtualItems: () =>
      mocks.visibleIndices
        .filter((index) => index < count)
        .map((index) => ({ index, size: 30, start: index * 30 })),
  }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const shown = Object.entries(options ?? {})
        .filter(([name]) => name !== "defaultValue")
        .map(([, value]) => String(value));
      return [key, ...shown].join(" ");
    },
  }),
}));

import { buildDocument } from "@/state/repertoireDocument";
import { createTreeStore, closeTreeStore } from "@/state/store/tree";
import { tabStorage } from "@/state/store/tabStorage";
import { tabsAtom } from "@/state/atoms";
import { getFileFreshness, removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import type { Tab } from "@/state/workspaceTypes";
import { parsePGNWithLossReport } from "@/utils/chess";
import { defaultTree } from "@/utils/treeReducer";
import { RepertoireGamesView } from "./RepertoireGamesView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

const TREE_TAB = "11111111-1111-4111-8111-111111111111";
const GAME_TAB = "22222222-2222-4222-8222-222222222222";
const file: FileMetadata = {
  type: "file",
  handle: { id: { id: "games-view" }, kind: "fileWorkspace" },
  name: "Repertoire.pgn",
  numGames: 4,
  metadata: { type: "repertoire", tags: [] },
  lastModified: 1,
};
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const TEXTS = [
  '[Event "Main"]\n[Orientation "white"]\n\n1. e4 e5 *\n\n',
  '[Event "Model"]\n[Orientation "black"]\n\n1. d4 d5 *\n\n',
  `[Event "Later"]\n[Orientation "white"]\n[SetUp "1"]\n[FEN "${AFTER_E4}"]\n\n1... c5 *\n\n`,
  "",
];

let root: Root | undefined;
let host: HTMLDivElement | undefined;
let workspace: ReturnType<typeof createStore>;

function stamped(index: number, revision = "r1"): StampedGame {
  if (index === 3) {
    return { pgn: "", stamp: "", revision, present: true, omission: "tooLarge" };
  }
  return { pgn: TEXTS[index], stamp: `s${index}`, revision, present: true };
}

async function documentOf() {
  const read = [];
  for (const index of [0, 1, 2]) {
    read.push({
      index,
      stamp: `s${index}`,
      parsed: await parsePGNWithLossReport(TEXTS[index]),
    });
  }
  read.push({ index: 3, stamp: "s3", parsed: null, reason: "omitted" as const });
  return buildDocument("r1", read, null);
}

function treeTab(): Tab {
  return {
    value: TREE_TAB,
    name: "Repertoire tree",
    type: "analysis",
    gameOrigin: { kind: "repertoireTree", file },
  } as Tab;
}

async function render() {
  const document = await documentOf();
  host = window.document.createElement("div");
  window.document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <Provider store={workspace}>
        <MantineProvider env="test">
          <RepertoireGamesView file={file} document={document} tabId={TREE_TAB} />
        </MantineProvider>
      </Provider>,
    ),
  );
  await act(async () => {});
}

function row(index: number): HTMLElement {
  return host!.querySelector<HTMLElement>(`[data-line-index="${index}"]`)!;
}

function checkbox(index: number): HTMLInputElement {
  return row(index).querySelector<HTMLInputElement>('input[type="checkbox"]')!;
}

function buttonByText(text: string): HTMLButtonElement {
  const found = [...window.document.body.querySelectorAll("button")].find(
    (button) => button.textContent === text,
  );
  if (!found)
    throw new Error(
      `No button "${text}" in ${[...window.document.body.querySelectorAll("button")].map((b) => b.textContent).join("|")}`,
    );
  return found as HTMLButtonElement;
}

beforeEach(() => {
  workspace = createStore();
  workspace.set(tabsAtom, [treeTab()]);
  setFileFreshness(TREE_TAB, "verified", { verifiedRevision: "r1" });
  mocks.visibleIndices = [0, 1, 2, 3];
  mocks.readGames.mockImplementation(async (_handle, start: number, end: number) =>
    Array.from({ length: end - start + 1 }, (_, offset) => stamped(start + offset)),
  );
  mocks.applyPgnBatch.mockResolvedValue({ revision: "r2", stamps: ["s0"] });
  mocks.deleteGame.mockResolvedValue(null);
});

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = undefined;
  removeFileFreshness(TREE_TAB);
  removeFileFreshness(GAME_TAB);
  vi.clearAllMocks();
});

test("each game outside the tree carries its reason in its row", async () => {
  await render();
  const notes = [...host!.querySelectorAll("[data-outside-game]")].map((note) => [
    note.getAttribute("data-outside-game"),
    note.textContent,
  ]);
  expect(notes).toEqual([
    ["1", "Repertoire.Games.RowNote Repertoire.Games.OtherColor"],
    ["2", "Repertoire.Games.RowNote Repertoire.Games.OtherStart"],
    ["3", "Repertoire.Games.RowNote Repertoire.Games.TooLarge"],
  ]);
  expect(row(0).querySelector("[data-outside-game]")).toBeNull();
});

test("no row carries a reason when the file has no tree", async () => {
  const read = [];
  const fen = "8/8/8/8/8/8/4P3/4K2k w - - 0 1";
  const other = "8/8/8/8/8/8/3P4/4K2k w - - 0 1";
  for (const [index, start] of [fen, other].entries()) {
    read.push({
      index,
      stamp: `s${index}`,
      parsed: await parsePGNWithLossReport(`[SetUp "1"]\n[FEN "${start}"]\n\n1. Kf2 *\n\n`),
    });
  }
  const document = buildDocument("r1", read, null);
  expect(document.tree).toBeNull();
  host = window.document.createElement("div");
  window.document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <Provider store={workspace}>
        <MantineProvider env="test">
          <RepertoireGamesView
            file={{ ...file, numGames: 2 }}
            document={document}
            tabId={TREE_TAB}
          />
        </MantineProvider>
      </Provider>,
    ),
  );
  expect(host.querySelector("[data-outside-game]")).toBeNull();
});

test("three selected games are deleted in one batch after a confirmation naming the count", async () => {
  await render();
  await act(async () => checkbox(0).click());
  await act(async () => {
    row(2)
      .querySelector<HTMLElement>('[role="button"]')!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
  });
  expect(host!.querySelector("[data-games-selection]")?.getAttribute("data-games-selection")).toBe(
    "3",
  );
  await act(async () => buttonByText("Files.RemoveSelected").click());
  expect(window.document.body.textContent).toContain("Files.RemoveGamesConfirm 3");
  await act(async () => buttonByText("Common.Delete").click());

  expect(mocks.applyPgnBatch).toHaveBeenCalledOnce();
  expect(mocks.applyPgnBatch).toHaveBeenCalledWith(file.handle, "r1", {
    replace: [],
    delete: [
      { n: 0, stamp: "s0" },
      { n: 1, stamp: "s1" },
      { n: 2, stamp: "s2" },
    ],
    append: [],
  });
  expect(mocks.deleteGame).not.toHaveBeenCalled();
  expect(workspace.get(tabsAtom)[0].gameOrigin).toMatchObject({ file: { numGames: 1 } });
});

test("a game over the read limit cannot be selected; an unreadable game can be deleted", async () => {
  mocks.readGames.mockImplementation(async (_handle, start: number, end: number) =>
    Array.from({ length: end - start + 1 }, (_, offset) =>
      start + offset === 1 ? { ...stamped(1), pgn: "1. e4 {" } : stamped(start + offset),
    ),
  );
  await render();
  expect(checkbox(3).disabled).toBe(true);
  expect(checkbox(1).disabled).toBe(false);
  await act(async () => checkbox(1).click());
  await act(async () => buttonByText("Files.RemoveSelected").click());
  await act(async () => buttonByText("Common.Delete").click());
  // One game goes through the single-game delete, pinned to the same revision.
  expect(mocks.deleteGame).toHaveBeenCalledExactlyOnceWith(file.handle, 1, "s1", "r1");
  expect(mocks.applyPgnBatch).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalledWith(expect.objectContaining({ color: "danger" }));
  expect(workspace.get(tabsAtom)[0].gameOrigin).toMatchObject({ file: { numGames: 3 } });
});

test("the delete is refused, naming the tab, while the tree tab holds unsaved changes", async () => {
  tabStorage.seed(TREE_TAB, defaultTree());
  createTreeStore(TREE_TAB, defaultTree()).setState({ dirty: true });
  try {
    await render();
    await act(async () => checkbox(1).click());
    await act(async () => buttonByText("Files.RemoveSelected").click());
    await act(async () => buttonByText("Common.Delete").click());
    expect(mocks.applyPgnBatch).not.toHaveBeenCalled();
    expect(mocks.deleteGame).not.toHaveBeenCalled();
    expect(mocks.notify).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Files.RemoveGamesBlocked Repertoire tree" }),
    );
  } finally {
    closeTreeStore(TREE_TAB);
    tabStorage.remove(TREE_TAB);
  }
});

test("rows read at two revisions are refused as stale without a write", async () => {
  mocks.readGames.mockImplementation(async (_handle, start: number, end: number) =>
    Array.from({ length: end - start + 1 }, (_, offset) =>
      stamped(start + offset, start + offset === 2 ? "r0" : "r1"),
    ),
  );
  setFileFreshness(TREE_TAB, "unverified");
  await render();
  await act(async () => checkbox(0).click());
  await act(async () => checkbox(2).click());
  await act(async () => buttonByText("Files.RemoveSelected").click());
  await act(async () => buttonByText("Common.Delete").click());
  expect(mocks.applyPgnBatch).not.toHaveBeenCalled();
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Files.RemoveGameStale" }),
  );
  expect(getFileFreshness(TREE_TAB).state).toBe("unverified");
});

test("an uncertain delete says not to retry instead of the confirmation's retry text", async () => {
  mocks.deleteGame.mockRejectedValueOnce({
    tag: "backend-error",
    category: "durability",
    message: "Committed but durability uncertain: PGN edit",
  });
  await render();
  await act(async () => checkbox(1).click());
  await act(async () => buttonByText("Files.RemoveSelected").click());
  await act(async () => buttonByText("Common.Delete").click());
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Common.DurabilityUncertain" }),
  );
  expect(window.document.body.textContent).not.toContain("Common.ConfirmationError.unexpected");
});

test("a section saved in the Games view checks the tab again and shows the rows at the new revision", async () => {
  workspace.set(tabsAtom, [
    treeTab(),
    {
      value: GAME_TAB,
      name: "Game 1",
      type: "analysis",
      gameOrigin: { kind: "file", file, gameNumber: 0 },
    } as Tab,
  ]);
  setFileFreshness(GAME_TAB, "verified", { verifiedRevision: "r1" });
  mocks.readGame.mockResolvedValue(stamped(0));
  mocks.setGameSection.mockResolvedValue({ stamp: "s0b", revision: "r2" });
  await render();
  const sectionButton = row(0).querySelector<HTMLButtonElement>(
    'button[aria-label="Files.LineSection.Start"]',
  )!;
  await act(async () => sectionButton.click());
  const form = window.document.body.querySelector("form")!;
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await act(async () => {});
  expect(mocks.setGameSection).toHaveBeenCalledOnce();
  expect(getFileFreshness(TREE_TAB).state).toBe("unverified");
  expect(getFileFreshness(GAME_TAB).state).toBe("unverified");

  // The tab's check settles at the written revision: the rows read there are shown.
  mocks.readGames.mockImplementation(async (_handle, start: number, end: number) =>
    Array.from({ length: end - start + 1 }, (_, offset) => stamped(start + offset, "r2")),
  );
  await act(async () => setFileFreshness(TREE_TAB, "verified", { verifiedRevision: "r2" }));
  await act(async () => {});
  expect(row(0).querySelector('[role="button"]')?.textContent).toContain("Main");
});

test("a stale delete resets the rows and checks the verified tab again", async () => {
  mocks.deleteGame.mockRejectedValueOnce({
    tag: "backend-error",
    category: "stale-game",
    message: "stale game",
  });
  await render();
  const readsBefore = mocks.readGames.mock.calls.length;
  await act(async () => checkbox(1).click());
  await act(async () => buttonByText("Files.RemoveSelected").click());
  await act(async () => buttonByText("Common.Delete").click());
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Files.RemoveGameStale" }),
  );
  expect(getFileFreshness(TREE_TAB).state).toBe("unverified");
  await act(async () => {});
  expect(mocks.readGames.mock.calls.length).toBeGreaterThan(readsBefore);
});

test("rows read before the tab's revision moved are no longer shown or selectable", async () => {
  await render();
  expect(checkbox(1).disabled).toBe(false);
  // The file moved on; the new page has not been read yet.
  mocks.readGames.mockImplementation(() => new Promise(() => undefined));
  await act(async () => setFileFreshness(TREE_TAB, "verified", { verifiedRevision: "r2" }));
  expect(row(1).querySelector('[role="button"]')?.textContent?.startsWith("2...")).toBe(true);
  expect(checkbox(1).disabled).toBe(true);
});

test("a game the native command refuses is named", async () => {
  mocks.applyPgnBatch.mockRejectedValueOnce({
    tag: "backend-error",
    category: "invalid-input",
    message: "two games",
    pgnBatch: { game: 1, reason: "severalGames" },
  });
  await render();
  await act(async () => checkbox(0).click());
  await act(async () => checkbox(1).click());
  await act(async () => buttonByText("Files.RemoveSelected").click());
  await act(async () => buttonByText("Common.Delete").click());
  const message = mocks.notify.mock.calls.at(-1)?.[0]?.message as string;
  expect(message.startsWith("Files.PgnBatch.")).toBe(true);
  expect(message).toContain("2");
});

test("an unexpected failure is named and the confirmation closes", async () => {
  mocks.deleteGame.mockRejectedValueOnce({
    tag: "backend-error",
    category: "permission",
    message: "permission denied",
  });
  await render();
  await act(async () => checkbox(1).click());
  await act(async () => buttonByText("Files.RemoveSelected").click());
  await act(async () => buttonByText("Common.Delete").click());
  expect(mocks.deleteGame).toHaveBeenCalledOnce();
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Common.Error", message: "permission denied" }),
  );
  expect(window.document.body.textContent).not.toContain("Common.ConfirmationError.unexpected");
  expect(window.document.body.querySelector('[role="dialog"]')).toBeNull();
});

test("selection: Ctrl+click toggles, a first Shift+click anchors, a range skips undeletable games, Clear empties", async () => {
  await render();
  const control = (index: number) => row(index).querySelector<HTMLElement>('[role="button"]')!;
  const click = (index: number, init: MouseEventInit) =>
    act(async () => {
      control(index).dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
    });
  const count = () =>
    host!.querySelector("[data-games-selection]")?.getAttribute("data-games-selection") ?? "0";

  await click(1, { ctrlKey: true });
  expect(count()).toBe("1");
  await click(1, { metaKey: true });
  expect(count()).toBe("0");

  // A first Shift+click starts the range; the next one extends it, leaving the too-large game out.
  await click(0, { shiftKey: true });
  await click(3, { shiftKey: true });
  expect(count()).toBe("3");
  expect(checkbox(3).checked).toBe(false);

  await act(async () => buttonByText("Files.ClearSelection").click());
  expect(count()).toBe("0");
});

test("a refused delete clears the selection", async () => {
  tabStorage.seed(TREE_TAB, defaultTree());
  createTreeStore(TREE_TAB, defaultTree()).setState({ dirty: true });
  try {
    await render();
    await act(async () => checkbox(1).click());
    await act(async () => buttonByText("Files.RemoveSelected").click());
    await act(async () => buttonByText("Common.Delete").click());
    expect(host!.querySelector("[data-games-selection]")).toBeNull();
    expect(checkbox(1).checked).toBe(false);
  } finally {
    closeTreeStore(TREE_TAB);
    tabStorage.remove(TREE_TAB);
  }
});

test("a first Shift+click on a game that cannot be deleted selects nothing but starts the range", async () => {
  await render();
  const shiftClick = (index: number) =>
    act(async () => {
      row(index)
        .querySelector<HTMLElement>('[role="button"]')!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    });
  await shiftClick(3);
  expect(host!.querySelector("[data-games-selection]")).toBeNull();
  await shiftClick(1);
  expect(host!.querySelector("[data-games-selection]")?.getAttribute("data-games-selection")).toBe(
    "2",
  );
  expect(checkbox(3).checked).toBe(false);
});

test("the selection is dropped when the tab's revision moves", async () => {
  await render();
  await act(async () => checkbox(0).click());
  await act(async () => checkbox(1).click());
  expect(host!.querySelector("[data-games-selection]")).not.toBeNull();
  mocks.readGames.mockImplementation(() => new Promise(() => undefined));
  await act(async () => setFileFreshness(TREE_TAB, "verified", { verifiedRevision: "r2" }));
  expect(host!.querySelector("[data-games-selection]")).toBeNull();
});

test("a section write that finds the file changed checks the tabs again", async () => {
  mocks.readGame.mockResolvedValue(stamped(0));
  mocks.setGameSection.mockRejectedValue({
    tag: "backend-error",
    category: "stale-game",
    message: "stale",
  });
  await render();
  await act(async () =>
    row(0)
      .querySelector<HTMLButtonElement>('button[aria-label="Files.LineSection.Start"]')!
      .click(),
  );
  await act(async () => {
    window.document.body
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await act(async () => {});
  expect(mocks.setGameSection).toHaveBeenCalledOnce();
  expect(getFileFreshness(TREE_TAB).state).toBe("unverified");
});

test("a rejected delete keeps the confirmation and its games for another try", async () => {
  const { default: GameSelector } = await import("@/components/panels/info/GameSelector");
  const deleteGames = vi
    .fn()
    .mockRejectedValueOnce(new Error("failed"))
    .mockResolvedValueOnce(undefined);
  host = window.document.createElement("div");
  window.document.body.append(host);
  root = createRoot(host);
  let dropRows = () => {};
  function Harness() {
    const [games, setGames] = React.useState(new Map());
    dropRows = () => setGames(new Map());
    return (
      <GameSelector
        games={games}
        setGames={setGames}
        setPage={vi.fn()}
        total={3}
        path={file.handle}
        activePage={0}
        deleteGames={deleteGames}
        selectable
      />
    );
  }
  await act(async () =>
    root!.render(
      <MantineProvider env="test">
        <Harness />
      </MantineProvider>,
    ),
  );
  await act(async () => {});
  await act(async () => checkbox(0).click());
  await act(async () => checkbox(1).click());
  await act(async () => buttonByText("Files.RemoveSelected").click());
  await act(async () => buttonByText("Common.Delete").click());
  expect(window.document.body.querySelector('[role="dialog"]')?.textContent).toContain(
    "Files.RemoveGamesConfirm 2",
  );
  // The failed attempt keeps the player's selection.
  expect(host.querySelector("[data-games-selection]")?.getAttribute("data-games-selection")).toBe(
    "2",
  );
  // Rows read again while the confirmation is open: it still deletes the games it named.
  await act(async () => dropRows());
  await act(async () => {});
  expect(host.querySelector("[data-games-selection]")).toBeNull();
  await act(async () => buttonByText("Common.Delete").click());
  expect(deleteGames).toHaveBeenCalledTimes(2);
  expect(deleteGames.mock.calls[1][0]).toEqual(deleteGames.mock.calls[0][0]);
  expect(deleteGames.mock.calls[1][0]).toHaveLength(2);
  expect(host.querySelector("[data-games-selection]")).toBeNull();
});
