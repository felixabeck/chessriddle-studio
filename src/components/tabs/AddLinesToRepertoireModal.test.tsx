import { MantineProvider } from "@mantine/core";
import i18n from "i18next";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { StoreApi } from "zustand";
import type { FileMetadata } from "@/components/files/file";
import { initializeI18n } from "@/i18n";
import { cancellationError } from "@/platform/tauri";
import { fileWorkspaceAtom } from "@/state/atoms";
import type { TreeStoreState } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import { chooseSelectOption } from "@/tests/select";
import type { AddLinesOutcome } from "@/utils/fileGameWrite";
import type { Tab } from "@/utils/tabs";
import { defaultTree } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
  listing: vi.fn(),
  target: vi.fn(),
  addLines: vi.fn(),
  notify: vi.fn(),
}));
vi.mock("@/components/library/useWorkspaceListing", () => ({
  useWorkspaceListing: mocks.listing,
}));
vi.mock("@/components/files/repertoireColor", async (original) => ({
  ...(await original<typeof import("@/components/files/repertoireColor")>()),
  repertoireLinesTarget: mocks.target,
}));
vi.mock("@/utils/fileGameWrite", async (original) => ({
  ...(await original<typeof import("@/utils/fileGameWrite")>()),
  addLinesToFileGame: mocks.addLines,
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));

import AddLinesToRepertoireModal, { addLinesRefusalMessage } from "./AddLinesToRepertoireModal";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();
let restoreScrollIntoView: () => void;
beforeAll(() => {
  restoreScrollIntoView = stubScrollIntoView();
});
afterAll(() => restoreScrollIntoView());

function file(id: string, numGames: number, type = "repertoire"): FileMetadata {
  return {
    type: "file",
    handle: { id: { id }, kind: "fileWorkspace" },
    name: id,
    numGames,
    metadata: { type: type as FileMetadata["metadata"]["type"], tags: [] },
    lastModified: 1,
  };
}
const chapters = file("Black chapters", 3);
const tree = file("White tree", 1);
const own = file("Own tree", 1);
const game = file("A game", 4, "game");
const unreadable = { ...file("Unreadable", 2), readError: "io" } as FileMetadata;
const empty = file("Empty", 0);
const workspace = { id: { id: "workspace" }, kind: "fileWorkspace" } as const;
// The board is either chapter 2 of "Black chapters" or the one game of "Own tree": one tab for
// each case.
const chapterTab = {
  value: "board",
  name: "Board",
  type: "analysis",
  gameOrigin: { kind: "file", file: chapters, gameNumber: 1 },
} as unknown as Tab;
const ownTreeTab = {
  ...chapterTab,
  gameOrigin: { kind: "file", file: own, gameNumber: 0 },
} as unknown as Tab;

const source = defaultTree();
const store = { getState: () => source } as unknown as StoreApi<TreeStoreState>;

let container: HTMLDivElement;
let root: Root;
const onClose = vi.fn();

async function render(tab: Tab) {
  const atoms = createStore();
  atoms.set(fileWorkspaceAtom, workspace);
  await act(async () => {
    root.render(
      <Provider store={atoms}>
        <MantineProvider>
          <AddLinesToRepertoireModal onClose={onClose} tab={tab} store={store} />
        </MantineProvider>
      </Provider>,
    );
  });
}

beforeEach(async () => {
  await initializeI18n();
  vi.clearAllMocks();
  mocks.listing.mockReturnValue({
    data: [chapters, tree, own, game, unreadable, empty],
    error: undefined,
    isLoading: false,
  });
  mocks.target.mockImplementation(async (picked: FileMetadata) =>
    picked.numGames === 1
      ? { chapters: [{ game: 0, title: undefined }] }
      : {
          chapters: [
            { game: 0, title: "Sicilian" },
            { game: 1, title: "French" },
            { game: 2, title: undefined },
          ],
        },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
function selectInput(label: string) {
  return Array.from(dialog().querySelectorAll<HTMLInputElement>("input")).find(
    (candidate) => candidate.labels?.[0]?.textContent === label,
  )!;
}

/** The options of the select labelled `label`, read from the listbox it controls. */
function optionsOf(label: string) {
  const listbox = document.getElementById(selectInput(label).getAttribute("aria-controls")!);
  return Array.from(listbox?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
}

async function openSelect(label: string) {
  await act(async () => selectInput(label).click());
}

const options = (label: string) => optionsOf(label).map((option) => option.textContent);

async function pick(label: string, option: string) {
  await chooseSelectOption(selectInput(label), option);
  await act(async () => {});
}

const submit = () =>
  Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === "Add lines",
  )!;

test("offers readable repertoire files with games only, never one whose only game is this board's", async () => {
  await render(ownTreeTab);
  await openSelect("Repertoire");
  expect(options("Repertoire")).toEqual(["Black chapters", "White tree"]);
});

test("a repertoire's tree tab never offers its own file: the tree holds every game of it", async () => {
  const treeTab = {
    ...chapterTab,
    gameOrigin: { kind: "repertoireTree", file: chapters },
  } as unknown as Tab;
  await render(treeTab);
  await openSelect("Repertoire");
  expect(options("Repertoire")).toEqual(["White tree", "Own tree"]);
});

test("a chapter repertoire offers its chapters except this board's own and writes to the picked one", async () => {
  mocks.addLines.mockResolvedValue({ status: "added", added: 3 });
  await render(chapterTab);
  expect(submit().disabled).toBe(true);
  await pick("Repertoire", "Black chapters");
  expect(mocks.target).toHaveBeenCalledWith(chapters);
  await openSelect("Chapter");
  expect(options("Chapter")).toEqual(["Sicilian", "Chapter 3"]);
  await pick("Chapter", "Chapter 3");
  await act(async () => submit().click());
  expect(mocks.addLines).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ handle: chapters.handle, gameNumber: 2, source }),
  );
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      title: "Lines added",
      message: "Added to “Black chapters”. New moves: 3",
    }),
  );
  expect(onClose).toHaveBeenCalledOnce();
});

test("a one-game repertoire, tagged single-tree once or not, needs no chapter: its game is the target; a refusal stays in the dialog", async () => {
  mocks.addLines.mockResolvedValue({ status: "unplaced" });
  await render(chapterTab);
  await pick("Repertoire", "White tree");
  expect(dialog().textContent).not.toContain("Chapter");
  await act(async () => submit().click());
  expect(mocks.addLines).toHaveBeenCalledWith(
    expect.objectContaining({ handle: tree.handle, gameNumber: 0 }),
  );
  expect(dialog().querySelector('[role="alert"]')?.textContent).toBe(
    "The starting position of this board does not occur in this repertoire. Nothing was written.",
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("a failed write is reported even after Cancel; a cancellation stays quiet", async () => {
  let fail!: (cause: unknown) => void;
  mocks.addLines.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  await render(chapterTab);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  // The write has started; Cancel cannot stop it, and its failure must still be shown.
  const cancel = Array.from(dialog().querySelectorAll<HTMLButtonElement>("button")).find(
    (button) => button.textContent === "Cancel",
  )!;
  await act(async () => cancel.click());
  await act(async () => fail({ tag: "backend-error", category: "io", message: "disk full" }));
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Error", message: expect.stringContaining("disk full") }),
  );
  mocks.notify.mockClear();
  mocks.addLines.mockRejectedValueOnce(cancellationError());
  await act(async () => submit().click());
  expect(mocks.notify).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test("an outcome that arrives after the dialog is gone is still shown", async () => {
  let settle!: (outcome: AddLinesOutcome) => void;
  mocks.addLines.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  );
  await render(chapterTab);
  await pick("Repertoire", "White tree");
  await act(async () => submit().click());
  await act(async () => root.render(null));
  await act(async () => settle({ status: "uncertain" }));
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      color: "warning",
      message: "The change was saved, but the save could not be fully confirmed. Do not retry.",
    }),
  );
});

test("a picked chapter that a refreshed listing no longer offers falls back to the first one", async () => {
  await render(chapterTab);
  await pick("Repertoire", "Black chapters");
  await pick("Chapter", "Chapter 3");
  // The file lost its third game: the index now reads two chapters.
  mocks.target.mockResolvedValue({
    chapters: [
      { game: 0, title: "Sicilian" },
      { game: 1, title: "French" },
    ],
  });
  mocks.listing.mockReturnValue({
    data: [{ ...chapters, numGames: 2 }, tree],
    error: undefined,
    isLoading: false,
  });
  await render(chapterTab);
  await act(async () => {});
  mocks.addLines.mockResolvedValue({ status: "nothing-new" });
  await act(async () => submit().click());
  expect(mocks.addLines).toHaveBeenCalledWith(expect.objectContaining({ gameNumber: 0 }));
});

test("a file the listing still counts two games in but the index reads as only this board's game is no target", async () => {
  mocks.listing.mockReturnValue({
    data: [{ ...own, numGames: 2 }],
    error: undefined,
    isLoading: false,
  });
  mocks.target.mockResolvedValue({ chapters: [{ game: 0, title: undefined }] });
  await render(ownTreeTab);
  await pick("Repertoire", "Own tree");
  expect(mocks.target).toHaveBeenCalled();
  expect(submit().disabled).toBe(true);
});

describe("addLinesRefusalMessage", () => {
  test.each<[Exclude<AddLinesOutcome, { status: "added" }>, string]>([
    [
      { status: "blocked", tab: { value: "t", name: "Najdorf", uninspectable: false } },
      "“Najdorf” has unsaved changes, a conflict or cannot be checked. Save or close it first.",
    ],
    [{ status: "missing" }, "This repertoire game is no longer in its file. Nothing was written."],
    [{ status: "too-large" }, "This repertoire game is too large to read. Nothing was written."],
    [
      { status: "lossy" },
      "This repertoire game contains moves or comments ChessRiddle Studio cannot keep, so nothing was written.",
    ],
    [
      { status: "nothing-new" },
      "This repertoire already holds every move and comment of this board. Nothing was written.",
    ],
    [
      { status: "stale" },
      "The repertoire changed while the lines were being added. Nothing was written. Try again.",
    ],
    [
      { status: "uncertain" },
      "The change was saved, but the save could not be fully confirmed. Do not retry.",
    ],
  ])("%o", (outcome, message) => {
    expect(addLinesRefusalMessage(outcome, i18n.t.bind(i18n))).toBe(message);
  });

  test("a bound refusal uses the merge's own bound message", () => {
    expect(
      addLinesRefusalMessage({ status: "refused", reason: "max-bytes" }, i18n.t.bind(i18n)),
    ).toBe(i18n.t("Repertoire.Import.Error.MaxBytes"));
  });
});
