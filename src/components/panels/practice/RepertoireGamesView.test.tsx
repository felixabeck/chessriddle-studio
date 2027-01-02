import { wheelClick } from "@/tests/pointer";
import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import i18n from "@/i18n";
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
  countPgnGames: vi.fn(),
  setGameSection: vi.fn(),
  setGameNames: vi.fn(),
  notify: vi.fn(),
  openFile: vi.fn(),
  attachDrag: vi.fn(),
  detachDrag: vi.fn(),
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
      countPgnGames: mocks.countPgnGames,
      setGameSection: mocks.setGameSection,
      setGameNames: mocks.setGameNames,
    },
  };
});
vi.mock("@/components/panels/info/lineDragController", () => ({
  attachLineDragController: (options: unknown) => {
    mocks.attachDrag(options);
    return mocks.detachDrag;
  },
}));
vi.mock("@/utils/openFile", () => ({ openFile: mocks.openFile }));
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
    i18n: { language: "en-US" },
    t: (key: string, options?: Record<string, unknown>) => {
      const shown = Object.entries(options ?? {})
        .filter(([name]) => name !== "defaultValue")
        .map(([, value]) => String(value));
      return [key, ...shown].join(" ");
    },
  }),
}));

import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { createTreeStore, closeTreeStore } from "@/state/store/tree";
import { tabStorage } from "@/state/store/tabStorage";
import { repertoirePositionFilterFamily, repertoireViewFamily, tabsAtom } from "@/state/atoms";
import { WorkspaceTabScope } from "@/state/tabScope";
import { FileChapterSwitchContext } from "@/components/boards/gameSwitchContext";
import { getFileFreshness, removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import type { Tab } from "@/state/workspaceTypes";
import { parsePGNWithLossReport } from "@/utils/chess";
import { defaultTree, getBoardState } from "@/utils/treeReducer";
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
          <WorkspaceTabScope tabId={TREE_TAB}>
            <RepertoireGamesView file={file} document={document} tabId={TREE_TAB} />
          </WorkspaceTabScope>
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
  host = undefined;
  root = undefined;
  for (const tab of [TREE_TAB, GAME_TAB]) {
    repertoireViewFamily.remove(tab);
    repertoirePositionFilterFamily.remove(tab);
  }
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
          <WorkspaceTabScope tabId={TREE_TAB}>
            <RepertoireGamesView
              file={{ ...file, numGames: 2 }}
              document={document}
              tabId={TREE_TAB}
            />
          </WorkspaceTabScope>
        </MantineProvider>
      </Provider>,
    ),
  );
  expect(host.querySelector("[data-outside-game]")).toBeNull();
});

test("three selected games are deleted in one batch after a confirmation naming the count", async () => {
  mocks.countPgnGames.mockResolvedValueOnce(1);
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
  mocks.countPgnGames.mockResolvedValueOnce(3);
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
    expect.objectContaining({ message: "Files.RemoveGameStale chapter" }),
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

test("a chapter renamed from its right-click menu checks the tab again and shows the new name", async () => {
  workspace.set(tabsAtom, [treeTab()]);
  setFileFreshness(TREE_TAB, "verified", { verifiedRevision: "r1" });
  mocks.readGame.mockResolvedValue(stamped(0));
  mocks.setGameNames.mockResolvedValue({ stamp: "s0b", revision: "r2" });
  await render();
  await act(async () => {
    row(0).dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
    );
  });
  await act(async () => buttonByText("GameNameModal.RenameLine").click());
  await act(async () => {});
  // The chapter is named only by its Event, so the name field edits the Event.
  const name = window.document.body.querySelector<HTMLInputElement>(
    'input[data-autofocus="true"], input[data-autofocus]',
  )!;
  expect(name.value).toBe("Main");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      name,
      "Hauptlinie",
    );
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => buttonByText("Files.Rename").click());
  await act(async () => {});
  expect(mocks.setGameNames).toHaveBeenCalledExactlyOnceWith(
    file.handle,
    0,
    { white: null, black: null, event: "Hauptlinie" },
    "s0",
    "r1",
  );
  expect(getFileFreshness(TREE_TAB).state).toBe("unverified");
  expect(row(0).querySelector('[role="button"]')?.textContent).toContain("Hauptlinie");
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
    expect.objectContaining({ message: "Files.RemoveGameStale chapter" }),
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
  expect(message).toContain("chapter");
  expect(message).toContain("2");
});

test("an unexpected failure is named and the confirmation closes", async () => {
  const translate = vi.spyOn(i18n, "t").mockImplementation(((key: string) => key) as typeof i18n.t);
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
    expect.objectContaining({ title: "Common.Error", message: "Files.Refusal.Permission" }),
  );
  expect(window.document.body.textContent).not.toContain("Common.ConfirmationError.unexpected");
  expect(window.document.body.querySelector('[role="dialog"]')).toBeNull();
  translate.mockRestore();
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
        <WorkspaceTabScope tabId={TREE_TAB}>
          <Harness />
        </WorkspaceTabScope>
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

const switchChapter = vi.fn();

/** The view beside a board that shows `boardFen`, in the tree tab or in the tab of `openGame`. */
async function renderBeside(
  boardFen: string,
  openGame?: number,
  given?: RepertoireDocument | null,
) {
  const document = given === undefined ? await documentOf() : given;
  if (!host) {
    host = window.document.createElement("div");
    window.document.body.append(host);
    root = createRoot(host);
  }
  await act(async () =>
    root!.render(
      <Provider store={workspace}>
        <MantineProvider env="test">
          <WorkspaceTabScope tabId={TREE_TAB}>
            <FileChapterSwitchContext.Provider value={switchChapter}>
              <RepertoireGamesView
                file={file}
                document={document}
                tabId={TREE_TAB}
                boardFen={boardFen}
                openGame={openGame}
              />
            </FileChapterSwitchContext.Provider>
          </WorkspaceTabScope>
        </MantineProvider>
      </Provider>,
    ),
  );
  await act(async () => {});
}

const listed = () =>
  [...host!.querySelectorAll("[data-line-index]")].map((item) =>
    Number(item.getAttribute("data-line-index")),
  );
const positionSwitch = () => host!.querySelector<HTMLInputElement>('input[role="switch"]')!;
const opener = (index: number) => row(index).querySelector<HTMLElement>('[role="button"]')!;

test("the list is cut to the games with the board's position and follows the board", async () => {
  await renderBeside(AFTER_E4);
  expect(listed()).toEqual([0, 1, 2, 3]);
  await act(async () => positionSwitch().click());
  // Game 3 only starts from the position; the game over the read limit cannot be judged.
  expect(listed()).toEqual([0, 2]);
  expect(row(2).textContent).toContain("Later");

  await renderBeside("rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1");
  expect(listed()).toEqual([1]);
  await renderBeside("rnbqkbnr/pppppppp/8/8/8/P7/1PPPPPPP/RNBQKBNR b KQkq - 0 1");
  expect(listed()).toEqual([]);
  expect(host!.querySelector("[data-repertoire-games-empty]")).not.toBeNull();
});

test("a range in the cut list leaves the hidden games out, and another position drops it", async () => {
  await renderBeside(AFTER_E4);
  await act(async () => positionSwitch().click());
  await act(async () => checkbox(0).click());
  await act(async () => {
    opener(2).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
  });
  const selection = () =>
    host!.querySelector("[data-games-selection]")?.getAttribute("data-games-selection");
  expect(selection()).toBe("2");
  await renderBeside("rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1");
  expect(selection()).toBeUndefined();
});

test("a game opened from the cut list opens at the position and keeps the list", async () => {
  mocks.openFile.mockResolvedValue(GAME_TAB);
  await renderBeside(AFTER_E4);
  await act(async () => positionSwitch().click());
  await act(async () => {
    opener(2).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(mocks.openFile).toHaveBeenCalledExactlyOnceWith(file, expect.any(Function), {
    gameNumber: 2,
    expected: { stamp: "s2", revision: "r1" },
    cursorAt: getBoardState(AFTER_E4),
  });
  expect(workspace.get(repertoireViewFamily(GAME_TAB))).toBe("games");
  expect(workspace.get(repertoirePositionFilterFamily(GAME_TAB))).toBe(true);
});

test("in a game's tab a click shows another game there, and the list cannot be changed", async () => {
  await renderBeside(AFTER_E4, 0);
  expect(opener(0).getAttribute("aria-current")).toBe("true");
  expect(host!.querySelector('input[type="checkbox"]:not([role="switch"])')).toBeNull();
  await act(async () => opener(0).click());
  expect(switchChapter).not.toHaveBeenCalled();
  await act(async () => opener(1).click());
  expect(switchChapter).toHaveBeenLastCalledWith(1, undefined);

  await act(async () => positionSwitch().click());
  await act(async () => opener(2).click());
  expect(switchChapter).toHaveBeenLastCalledWith(2, {
    path: [],
    boardState: getBoardState(AFTER_E4),
  });
  expect(mocks.openFile).not.toHaveBeenCalled();
});

test("the cut list waits for the document of the revision its rows are read at", async () => {
  workspace.set(repertoirePositionFilterFamily(TREE_TAB), true);
  setFileFreshness(TREE_TAB, "verified", { verifiedRevision: "r2" });
  await renderBeside(AFTER_E4);
  expect(listed()).toEqual([]);
  expect(host!.textContent).toContain("Common.LoadingGames chapter");
  await act(async () => setFileFreshness(TREE_TAB, "verified", { verifiedRevision: "r1" }));
  expect(listed()).toEqual([0, 2]);
});

test("the cut list has no headings, no section editor and no reorder; a game's tab has no editor", async () => {
  mocks.readGames.mockImplementation(async (_handle, start: number, end: number) =>
    Array.from({ length: end - start + 1 }, (_, offset) => {
      const game = stamped(start + offset);
      return start + offset === 0 ? { ...game, pgn: `[Section "Main lines"]\n${game.pgn}` } : game;
    }),
  );
  const headings = () => host!.querySelectorAll('[data-line-part="section"]').length;
  const editors = () => host!.querySelectorAll('[aria-label^="Files.LineSection"]').length;
  await renderBeside(AFTER_E4);
  expect(headings()).toBe(1);
  expect(editors()).toBeGreaterThan(0);
  expect(mocks.attachDrag).toHaveBeenCalled();
  const attached = mocks.attachDrag.mock.calls.length;
  expect(mocks.detachDrag.mock.calls.length).toBe(attached - 1);

  await act(async () => positionSwitch().click());
  expect(listed()).toEqual([0, 2]);
  expect(headings()).toBe(0);
  expect(editors()).toBe(0);
  expect(mocks.attachDrag).toHaveBeenCalledTimes(attached);
  expect(mocks.detachDrag).toHaveBeenCalledTimes(attached);

  // The game's tab shows the headings of the whole list, but changes nothing.
  await act(async () => positionSwitch().click());
  mocks.attachDrag.mockClear();
  await renderBeside(AFTER_E4, 0);
  expect(headings()).toBe(1);
  expect(editors()).toBe(0);
  expect(mocks.attachDrag).not.toHaveBeenCalled();
});

test("a game opened from the whole list opens at its start and keeps the whole list", async () => {
  mocks.openFile.mockResolvedValue(GAME_TAB);
  await renderBeside(AFTER_E4);
  await act(async () => {
    opener(1).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(mocks.openFile.mock.lastCall![2]).toMatchObject({ gameNumber: 1, cursorAt: undefined });
  expect(workspace.get(repertoireViewFamily(GAME_TAB))).toBe("games");
  expect(workspace.get(repertoirePositionFilterFamily(GAME_TAB))).toBe(false);
});

test("the switch is missing without a board and for a file not read to its end", async () => {
  await render();
  expect(positionSwitch()).toBeNull();
  workspace.set(repertoirePositionFilterFamily(TREE_TAB), true);
  await renderBeside(AFTER_E4, undefined, buildDocument("r1", [], "bytes", 4));
  expect(positionSwitch()).toBeNull();
  expect(listed()).toEqual([0, 1, 2, 3]);
});

test("a file that cannot be read says so instead of passing the whole list off as cut", async () => {
  workspace.set(repertoirePositionFilterFamily(TREE_TAB), true);
  await renderBeside(AFTER_E4, undefined, {
    status: "unavailable",
    error: { category: "unexpected", message: "gone" } as never,
  });
  expect(listed()).toEqual([]);
  expect(host!.querySelector('[role="alert"]')?.textContent).toBe(
    "Repertoire.Combine.Error.Unreadable",
  );
  await act(async () => positionSwitch().click());
  expect(listed()).toEqual([0, 1, 2, 3]);
});

test("a wheel click opens a game behind the tab and gives only a new tab the list's view", async () => {
  await render();
  const control = () => row(1).querySelector<HTMLElement>('[role="button"]')!;
  mocks.openFile.mockResolvedValue(GAME_TAB);
  await wheelClick(control());
  await vi.waitFor(() => expect(mocks.openFile).toHaveBeenCalledOnce());
  expect(mocks.openFile.mock.calls[0][2]).toMatchObject({ gameNumber: 1, background: true });
  expect(workspace.get(repertoireViewFamily(GAME_TAB))).toBe("games");

  workspace.set(repertoireViewFamily(GAME_TAB), "folders");
  const gameOrigin = { kind: "file", file, gameNumber: 1 } as const;
  const held: Tab = { value: GAME_TAB, name: "Model", type: "analysis", gameOrigin };
  await act(async () => void workspace.set(tabsAtom, [treeTab(), held]));
  await wheelClick(control());
  expect(mocks.openFile).toHaveBeenCalledOnce();
  expect(workspace.get(repertoireViewFamily(GAME_TAB))).toBe("folders");
});
