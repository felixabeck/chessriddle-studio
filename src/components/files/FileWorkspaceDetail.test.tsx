import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { notifications } from "@mantine/notifications";
import { afterEach, beforeEach, describe, expect, test, vi, type MockInstance } from "vitest";
import i18n, { initializeI18n } from "@/i18n";
import german from "@/translation/de-DE.json";
import { tabsAtom } from "@/state/atoms";
import type { CollectionDescriptor } from "@/bindings";
import { chooseLibraryMenuItem, libraryMenuItems, openLibraryMenuItem } from "@/tests/libraryMenu";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { Tab } from "@/utils/tabs";
import type { Directory, Entry, FileMetadata } from "./file";
import type { OpeningsRunFile } from "@/components/panels/practice/startOpeningsRun";
import * as fileDeckSources from "@/components/panels/practice/fileDeckSources";
import { buildDocument } from "@/state/repertoireDocument";
import { createTreeStore } from "@/state/store/tree";
import { useChapterTraining } from "./TrainRepertoires";
import type { FileWorkspace } from "./useFileWorkspace";

const mocks = vi.hoisted(() => ({
  combine: vi.fn(),
  exportLibraryFile: vi.fn(),
  navigate: vi.fn(),
  openFile: vi.fn(),
  duePracticeChapterOf: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
  due: {
    rows: [] as { file: { key: string; name: string }; count: number | null; failed: boolean }[],
    total: 0,
    incomplete: false,
    discoveryPending: false,
    decks: new Map<string, unknown>(),
  },
  dueInput: vi.fn(),
  startRun: vi.fn(),
  pauseState: vi.fn(),
  fileRevision: vi.fn(),
  setFileTrainingPaused: vi.fn(),
  markFileTabsFreshness: vi.fn(),
  newestFirst: vi.fn(),
  cardOrder: undefined as unknown,
}));
vi.mock("@/components/library/useNewestFirst", () => ({ useNewestFirst: mocks.newestFirst }));
vi.mock("@/state/fileStructureEffects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/fileStructureEffects")>()),
  markFileTabsFreshness: mocks.markFileTabsFreshness,
}));
vi.mock("@/components/library/TrainingPauseLabel", () => ({
  useFilePauseState: (handle: unknown) => mocks.pauseState(handle),
}));
vi.mock("@/platform/tauri", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/tauri")>()),
  tauri: { fileRevision: mocks.fileRevision },
}));
vi.mock("@/utils/files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/files")>()),
  setFileTrainingPaused: mocks.setFileTrainingPaused,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/utils/openFile", () => ({ openFile: mocks.openFile }));
vi.mock("./notifyError", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./notifyError")>()),
  notifyUnlessCancelled: mocks.notifyUnlessCancelled,
}));
vi.mock("@/components/library/useLibraryDueCounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/library/useLibraryDueCounts")>()),
  duePracticeChapterOf: mocks.duePracticeChapterOf,
  useLibraryDueCounts: (rows: unknown) => {
    mocks.dueInput(rows);
    return mocks.due;
  },
}));
vi.mock("@/components/panels/practice/startOpeningsRun", () => ({
  startOpeningsRun: mocks.startRun,
}));
vi.mock("./exportLibraryFile", () => ({ exportLibraryFile: mocks.exportLibraryFile }));
vi.mock("../tabs/CombineRepertoireModal", () => ({
  default: (props: unknown) => {
    mocks.combine(props);
    return <div data-testid="combine-dialog" />;
  },
}));
vi.mock("./FileCard", () => ({
  default: ({
    training,
    newestFirst,
  }: {
    training?: (fullWidth: boolean) => ReactNode;
    newestFirst?: unknown;
  }) => {
    mocks.cardOrder = newestFirst;
    return <div data-testid="file-card">{training?.(false)}</div>;
  },
}));
vi.mock("@/components/library/VersionHistoryModal", () => ({ default: () => null }));

import { FileWorkspaceDetail } from "./FileWorkspaceDetail";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
installMatchMediaStub();

function file(id: string, type: FileMetadata["metadata"]["type"], extra = {}): FileMetadata {
  return {
    type: "file",
    handle: { id: { id }, kind: "fileWorkspace" },
    name: id,
    numGames: 2,
    metadata: { type, tags: [] },
    lastModified: 1,
    ...extra,
  };
}
const openGames = file("Open games", "repertoire");
const queenPawn = file("Queen pawn", "repertoire");
const games = file("My games", "game");
const unreadable = file("Broken", "repertoire", { readError: "io" });
function folder(name: string, children: Entry[]): Directory {
  return {
    type: "directory",
    handle: { id: { id: name }, kind: "fileWorkspace" },
    name,
    children,
    lastModified: 1,
  };
}
const nested = folder("Nested", [queenPawn]);
const white = folder("White", [openGames, games, unreadable, nested]);

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await initializeI18n();
  vi.clearAllMocks();
  mocks.pauseState.mockReturnValue("none");
  mocks.fileRevision.mockResolvedValue("r7");
  mocks.setFileTrainingPaused.mockResolvedValue({ revision: "r8", stamps: ["a", "b"] });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function render(
  selected: Entry | null,
  data: Entry[],
  {
    store = createStore(),
    requestMove = vi.fn(),
    setDeleteTarget = vi.fn(),
    rename = vi.fn(),
    editMetadata = vi.fn(),
  } = {},
) {
  const files = {
    selected,
    data,
    workspace: null,
    requestMove,
    setDeleteTarget,
    rename,
    editMetadata,
  } as unknown as FileWorkspace;
  await act(async () => {
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <FileWorkspaceDetail files={files} />
        </MantineProvider>
      </Provider>,
    );
  });
}

test("the header names the file, its type and how much it holds", async () => {
  await render(games, [games]);
  const header = () => container.querySelector("[data-library-detail-header]")!.textContent;
  expect(header()).toBe("My gamesGames2 games");
  await render(openGames, [openGames]);
  expect(header()).toBe("Open gamesRepertoire2 chapters");
});

test("Export to PGN exports the selected file against the open tabs at the click", async () => {
  const store = createStore();
  await render(openGames, [openGames], { store });
  store.set(tabsAtom, [{ value: "tab-1", name: "Open games", type: "analysis" }] as Tab[]);
  const tabs = store.get(tabsAtom);
  expect(tabs).toHaveLength(1);
  await chooseLibraryMenuItem("Export to PGN");
  expect(mocks.exportLibraryFile).toHaveBeenCalledWith(
    expect.objectContaining({ file: openGames, tabs }),
  );
});

test("the ⋯ menu holds the file's actions, each with its icon, and ends with Delete", async () => {
  await render(openGames, [openGames]);
  const entries = [
    ["Rename", "lucide-pencil", null],
    ["Edit metadata", "lucide-tag", null],
    ["Move", "lucide-folder-symlink", "Move this file to another folder."],
    ["Export to PGN", "lucide-file-output", "Save a copy of this file as PGN."],
    ["Version history", "lucide-history", "See and restore earlier versions of this file."],
    [
      "Pause training",
      "lucide-circle-pause",
      "Train openings and opponent preparation leave this repertoire out until you resume it. Its progress is kept.",
    ],
    ["Delete", "lucide-trash-2", "Moves the file to the trash. You can restore it from there."],
  ];
  await openLibraryMenuItem("Rename");
  const items = libraryMenuItems();
  expect(items.map((item) => [item.textContent, item.getAttribute("data-tooltip")])).toEqual(
    entries.map(([name, , explanation]) => [name, explanation]),
  );
  for (const [index, [, icon]] of entries.entries())
    expect(items[index].querySelector("svg")?.classList).toContain(icon);
  for (const item of items)
    expect(item.getAttribute("aria-description")).toBe(item.getAttribute("data-tooltip"));
});

test("the menu's entries act on the selected file", async () => {
  const requestMove = vi.fn();
  const setDeleteTarget = vi.fn();
  const rename = vi.fn();
  const editMetadata = vi.fn();
  await render(openGames, [openGames], { requestMove, setDeleteTarget, rename, editMetadata });
  await chooseLibraryMenuItem("Rename");
  expect(rename).toHaveBeenCalledOnce();
  await chooseLibraryMenuItem("Edit metadata");
  expect(editMetadata).toHaveBeenCalledOnce();
  await chooseLibraryMenuItem("Move");
  expect(requestMove).toHaveBeenCalledWith(openGames);
  await chooseLibraryMenuItem("Delete");
  expect(setDeleteTarget).toHaveBeenCalledWith(openGames);
});

describe("pausing a repertoire's training", () => {
  test.each([
    ["none", ["Pause training"], null],
    ["partly", ["Pause training", "Resume training"], "Partly paused"],
    ["all", ["Resume training"], "Paused"],
    ["unknown", ["Pause training", "Resume training"], null],
  ])("a file whose state is %s offers %j and shows %s", async (state, offered, label) => {
    mocks.pauseState.mockReturnValue(state);
    await render(openGames, [openGames]);
    await openLibraryMenuItem("Rename");
    const names = libraryMenuItems().map((item) => item.textContent);
    expect(names.filter((name) => name?.endsWith("training"))).toEqual(offered);
    expect(container.querySelector("[data-training-paused]")?.textContent ?? null).toBe(label);
  });

  test("a games file has no pause", async () => {
    await render(games, [games]);
    await openLibraryMenuItem("Rename");
    expect(libraryMenuItems().some((item) => item.textContent?.endsWith("training"))).toBe(false);
    expect(mocks.pauseState).toHaveBeenCalledWith(undefined);
  });

  test("Pause writes every chapter at the file's current revision and has its tabs read it again", async () => {
    await render(openGames, [openGames]);
    await chooseLibraryMenuItem("Pause training");
    expect(mocks.setFileTrainingPaused).toHaveBeenCalledExactlyOnceWith(
      openGames.handle,
      "r7",
      null,
      true,
    );
    await vi.waitFor(() =>
      expect(mocks.markFileTabsFreshness).toHaveBeenCalledWith(
        expect.any(Array),
        fileWorkspaceKey(openGames.handle),
        "unverified",
      ),
    );
  });

  test("Resume writes the file's chapters back unpaused", async () => {
    mocks.pauseState.mockReturnValue("all");
    await render(openGames, [openGames]);
    await chooseLibraryMenuItem("Resume training");
    expect(mocks.setFileTrainingPaused).toHaveBeenCalledExactlyOnceWith(
      openGames.handle,
      "r7",
      null,
      false,
    );
  });

  test("an open tab with unsaved changes to the file stops the pause", async () => {
    const store = createStore();
    const dirty = {
      value: "tab-1",
      name: "Najdorf",
      type: "analysis",
      gameOrigin: { kind: "file", gameNumber: 0, file: { handle: openGames.handle } },
    } as unknown as Tab;
    const blocking = vi.spyOn(await import("@/utils/fileGameWrite"), "firstBlockingTabOfFile");
    blocking.mockReturnValue({
      value: "tab-1",
      name: "Najdorf",
    } as never);
    const show = vi.spyOn(notifications, "show");
    await render(openGames, [openGames], { store });
    store.set(tabsAtom, [dirty]);
    await chooseLibraryMenuItem("Pause training");
    expect(mocks.setFileTrainingPaused).not.toHaveBeenCalled();
    expect(show).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining("Save or close Najdorf first") }),
    );
    blocking.mockRestore();
  });

  test("a write the file could not be read back after still has its tabs read it again", async () => {
    mocks.setFileTrainingPaused.mockResolvedValue({ revision: null, stamps: null });
    const show = vi.spyOn(notifications, "show");
    await render(openGames, [openGames]);
    await chooseLibraryMenuItem("Pause training");
    await vi.waitFor(() =>
      expect(mocks.markFileTabsFreshness).toHaveBeenCalledWith(
        expect.any(Array),
        fileWorkspaceKey(openGames.handle),
        "unverified",
      ),
    );
    expect(show).not.toHaveBeenCalled();
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
  });

  test("a file changed since its revision was read says so, and its tabs read it again", async () => {
    mocks.setFileTrainingPaused.mockRejectedValue({
      tag: "backend-error",
      category: "stale-game",
      message: "stale",
    });
    const show = vi.spyOn(notifications, "show");
    await render(openGames, [openGames]);
    await chooseLibraryMenuItem("Pause training");
    await vi.waitFor(() =>
      expect(show).toHaveBeenCalledWith(
        expect.objectContaining({ message: "The file changed. Check the list and try again." }),
      ),
    );
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
    expect(mocks.markFileTabsFreshness).toHaveBeenCalled();
  });

  test("any other failure is reported unless it was cancelled", async () => {
    const failure = new Error("disk full");
    mocks.setFileTrainingPaused.mockRejectedValue(failure);
    await render(openGames, [openGames]);
    await chooseLibraryMenuItem("Pause training");
    await vi.waitFor(() =>
      expect(mocks.notifyUnlessCancelled).toHaveBeenCalledWith("Error", failure),
    );
    expect(mocks.markFileTabsFreshness).toHaveBeenCalled();
  });
});

const combineButton = () =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Combine into one repertoire…",
  );

const kingPawn = file("King pawn", "repertoire", { numGames: 5 });
const black = folder("Black", [openGames, kingPawn, games, unreadable, nested]);
const key = (entry: FileMetadata) => entry.handle.id.id;

describe("the folder pane", () => {
  let show: MockInstance<typeof notifications.show>;
  beforeEach(() => {
    show = vi.spyOn(notifications, "show").mockReturnValue("id");
  });
  afterEach(() => show.mockRestore());

  beforeEach(() => {
    mocks.due.rows = [];
    mocks.due.total = 0;
    mocks.due.incomplete = false;
    mocks.due.discoveryPending = false;
    mocks.due.decks = new Map();
    mocks.openFile.mockResolvedValue("tab-1");
    mocks.duePracticeChapterOf.mockResolvedValue(undefined);
    mocks.openFile.mockClear();
    mocks.navigate.mockClear();
    mocks.startRun.mockReset().mockResolvedValue("nothing");
  });

  test("a folder offers Combine for its own readable repertoire files only", async () => {
    await render(black, [black]);
    expect(container.textContent).toContain("Your files stay unchanged.");
    // A plain secondary action, not the gold primary button.
    expect(combineButton()!.getAttribute("data-variant")).toBe("default");
    await act(async () => combineButton()!.click());
    expect(mocks.combine).toHaveBeenLastCalledWith(
      expect.objectContaining({
        files: [openGames, kingPawn],
        parent: black.handle,
        folderName: "Black",
      }),
    );
  });

  test("one repertoire file is not offered for combining", async () => {
    // White holds one readable repertoire file directly; its subfolder's file does not count.
    await render(white, [white]);
    expect(combineButton()).toBeUndefined();
  });

  test("a folder without repertoire files offers no Combine and no practice", async () => {
    await render(folder("Games", [games, nested]), []);
    expect(combineButton()).toBeUndefined();
    expect(container.textContent).not.toContain("Practice");
    expect(container.textContent).toContain("1 file · 2 games · 1 subfolder");
  });

  test("a folder summarises what lies directly in it", async () => {
    await render(black, [black]);
    // The unreadable repertoire file counts as a repertoire; its chapters are whatever it reports.
    expect(container.textContent).toContain(
      "3 repertoires · 9 chapters · 1 other file · 2 games · 1 subfolder",
    );
    await render(folder("Empty", []), []);
    expect(container.textContent).toContain("Empty folder");
  });

  test("a folder lists each readable repertoire's due practice", async () => {
    mocks.due.rows = [
      { file: { key: key(openGames), name: "Open games" }, count: 3, failed: false },
      { file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false },
    ];
    mocks.due.total = 3;
    await render(black, [black]);
    expect(mocks.dueInput).toHaveBeenLastCalledWith([
      expect.objectContaining({ kind: "file", key: key(openGames), file: openGames }),
      expect.objectContaining({ kind: "file", key: key(kingPawn), file: kingPawn }),
    ]);
    // Black also holds a repertoire that cannot be read.
    expect(container.textContent).toContain(
      "3 positions to train across 1 repertoire · Total incomplete",
    );
    expect(container.textContent).toContain("Open games3 positions to train");
    expect(container.textContent).toContain("King pawnNothing to train");
  });

  test("a failed deck is final: nothing due, the total incomplete, and the row says why", async () => {
    // As projectLibraryDueCounts reports it: the failed row has no count, so the total is incomplete.
    mocks.due.rows = [
      { file: { key: key(openGames), name: "Open games" }, count: null, failed: true },
      { file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false },
    ];
    mocks.due.incomplete = true;
    await render(black, [black]);
    expect(container.textContent).toContain("PracticeNothing to train · Total incomplete");
    expect(container.textContent).not.toContain("Loading");
    expect(container.textContent).toContain("Open gamesCould not be loaded");
  });

  test("while decks are still read, the pane says Loading, and a total already counted is incomplete", async () => {
    mocks.due.rows = [
      { file: { key: key(openGames), name: "Open games" }, count: null, failed: false },
      { file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false },
    ];
    mocks.due.incomplete = true;
    mocks.due.discoveryPending = true;
    await render(black, [black]);
    expect(container.textContent).toContain("PracticeLoading...");
    expect(container.textContent).not.toContain("Total incomplete");
    expect(container.textContent).toContain("Open gamesLoading...");
    mocks.due.rows = [
      { file: { key: key(openGames), name: "Open games" }, count: 2, failed: false },
      { file: { key: key(kingPawn), name: "King pawn" }, count: null, failed: false },
    ];
    mocks.due.total = 2;
    await render(black, [black]);
    expect(container.textContent).toContain(
      "Practice2 positions to train across 1 repertoire · Total incomplete",
    );
  });

  test("a folder counts entries that could not be read", async () => {
    const broken: Entry = {
      type: "unreadable",
      name: "Broken entry",
      category: "permission",
      key: "broken",
    };
    await render(folder("Odd", [broken]), []);
    expect(container.textContent).toContain("1 unreadable entry");
    expect(container.textContent).not.toContain("Empty folder");
  });

  const trainButton = (name: string) =>
    [...container.querySelectorAll("button")].find(
      (button) => button.getAttribute("aria-label") === `Train ${name}`,
    );

  const runKeys = () =>
    (mocks.startRun.mock.lastCall![0] as { files: { key: string }[] }).files.map(
      (entry) => entry.key,
    );

  test("Train on a row starts a run over that file and opens no Practice of its own", async () => {
    mocks.startRun.mockResolvedValue("started");
    mocks.due.rows = [
      { file: { key: key(openGames), name: "Open games" }, count: 3, failed: false },
    ];
    await render(black, [black]);
    await act(async () => trainButton("Open games")!.click());
    expect(runKeys()).toEqual([key(openGames)]);
    expect(mocks.openFile).not.toHaveBeenCalled();
  });

  test("Train folder starts one run over the folder's repertoires, once something can be trained", async () => {
    mocks.startRun.mockResolvedValue("started");
    const trainFolder = () =>
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Train folder",
      )!;
    await render(black, [black]);
    expect(trainFolder().disabled).toBe(true);
    mocks.due.total = 1;
    await render(black, [black]);
    expect(trainFolder().disabled).toBe(false);
    await act(async () => trainFolder().click());
    expect(runKeys()).toEqual([key(openGames), key(kingPawn)]);
  });

  test("a folder with one repertoire has no Train folder", async () => {
    await render(white, [white]);
    expect(container.textContent).not.toContain("Train folder");
  });

  test("a repertoire's page trains that repertoire and shows its due count; a games file has none", async () => {
    mocks.startRun.mockResolvedValue("started");
    mocks.due.total = 7;
    await render(openGames, [black]);
    const train = container.querySelector<HTMLButtonElement>("[data-train-repertoire]")!;
    expect(train.textContent).toBe("Train7");
    await act(async () => train.click());
    expect(runKeys()).toEqual([key(openGames)]);
    await render(games, [black]);
    expect(container.querySelector("[data-train-repertoire]")).toBeNull();
  });

  test("a chapter or section trains that part, or opens its Practice when it has nothing", async () => {
    let train: ReturnType<typeof useChapterTraining>;
    function Probe() {
      train = useChapterTraining(openGames);
      return null;
    }
    mocks.startRun.mockResolvedValueOnce("started");
    await act(async () =>
      root.render(
        <Provider store={createStore()}>
          <Probe />
        </Provider>,
      ),
    );
    await act(async () => train({ kind: "section", index: 1, stamp: "s1" }));
    const [file] = (mocks.startRun.mock.lastCall![0] as { files: OpeningsRunFile[] }).files;
    type ReadyDocument = fileDeckSources.ReadyDocument;
    expect(file).toMatchObject({ key: key(openGames), metadata: openGames });
    const builder = createTreeStore();
    builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] });
    const chapter = (index: number) => ({
      index,
      stamp: `s${index}`,
      parsed: { tree: { ...builder.getState() }, losses: [] },
    });
    const document = buildDocument("r1", [0, 1, 2].map(chapter), null) as ReadyDocument;
    const cardTrainers = vi.spyOn(fileDeckSources, "cardTrainingGames");
    file.picked!("file", document, []);
    // The whole section, not only the chapter that starts it.
    expect(cardTrainers.mock.lastCall![1]).toEqual(new Set([1, 2]));
    cardTrainers.mockRestore();
    // The pick is bound to the chapter as it was listed.
    expect(file.picked!("file", { games: [{}, { stamp: "other" }] } as never, [])).toBeNull();
    expect(mocks.openFile).not.toHaveBeenCalled();

    // A list that no longer matches the file says so instead of opening another chapter.
    const notify = vi.spyOn(notifications, "show").mockReturnValue("");
    mocks.startRun.mockResolvedValueOnce("changed");
    await act(async () => train({ kind: "chapter", index: 1, stamp: "s1" }));
    expect(notify).toHaveBeenCalledWith({
      color: "danger",
      message: "The file changed. Check the list and try again.",
    });
    expect(mocks.openFile).not.toHaveBeenCalled();
    notify.mockRestore();

    mocks.startRun.mockResolvedValueOnce("nothing");
    await act(async () => train({ kind: "chapter", index: 1, stamp: "s1" }));
    expect(mocks.openFile).toHaveBeenCalledWith(openGames, expect.any(Function), {
      gameNumber: 1,
      panel: "practice",
      signal: expect.any(AbortSignal),
    });
  });

  test("with nothing to run, Train opens the chapter where the due cards are, with practice shown", async () => {
    const deck = { status: "ready", positions: [] };
    mocks.due.rows = [
      { file: { key: key(openGames), name: "Open games" }, count: 3, failed: false },
      { file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false },
    ];
    mocks.due.decks = new Map([[key(openGames), deck]]);
    mocks.duePracticeChapterOf.mockResolvedValueOnce(1);
    await render(black, [black]);
    await act(async () => trainButton("Open games")!.click());
    expect(mocks.duePracticeChapterOf).toHaveBeenCalledWith(openGames, deck);
    expect(mocks.openFile).toHaveBeenCalledWith(openGames, expect.any(Function), {
      gameNumber: 1,
      panel: "practice",
      signal: expect.any(AbortSignal),
    });
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
  });

  test("with nothing to run, Train opens the tree tab with practice shown when no chapter is named", async () => {
    mocks.due.rows = [{ file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false }];
    await render(black, [black]);
    await act(async () => trainButton("King pawn")!.click());
    expect(mocks.duePracticeChapterOf).toHaveBeenCalledWith(kingPawn, undefined);
    expect(mocks.openFile).toHaveBeenCalledWith(kingPawn, expect.any(Function), {
      panel: "practice",
      signal: expect.any(AbortSignal),
    });
  });

  test("leaving while Train looks for the due chapter opens nothing and stays there", async () => {
    let found!: (chapter: number) => void;
    mocks.duePracticeChapterOf.mockReturnValueOnce(
      new Promise<number>((resolve) => {
        found = resolve;
      }),
    );
    mocks.due.rows = [{ file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false }];
    await render(black, [black]);
    await act(async () => trainButton("King pawn")!.click());
    await render(folder("Empty", []), []);
    await act(async () => found(1));
    expect(mocks.openFile).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  test("a folder is complete when all of it was read, and short with an unreadable entry", async () => {
    const broken: Entry = { type: "unreadable", name: "Broken", category: "io", key: "broken" };
    mocks.due.total = 1;
    await render(folder("Good", [openGames]), []);
    expect(container.textContent).not.toContain("Total incomplete");
    await render(folder("Short", [openGames, broken]), []);
    expect(container.textContent).toContain("Total incomplete");
  });

  test("leaving while the Practice panel's tab opens does not navigate", async () => {
    let opened!: (tab: string) => void;
    mocks.openFile.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        opened = resolve;
      }),
    );
    mocks.due.rows = [{ file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false }];
    await render(black, [black]);
    await act(async () => trainButton("King pawn")!.click());
    expect(mocks.openFile).toHaveBeenCalledOnce();
    await render(folder("Empty", []), []);
    await act(async () => opened("tab-1"));
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  test("Train folder over files that cannot be read names them and never says nothing is due", async () => {
    mocks.startRun.mockImplementation(async ({ onSkipped }: { onSkipped: (n: number) => void }) => {
      onSkipped(2);
      return "unreadable";
    });
    mocks.due.total = 1;
    await render(black, [black]);
    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Train folder")!
        .click(),
    );
    expect(show).toHaveBeenCalledOnce();
    expect(show.mock.lastCall![0].message).toContain("2 repertoire files were left out");
  });

  test("leaving aborts a run that is still being prepared", async () => {
    mocks.startRun.mockReturnValueOnce(new Promise(() => undefined));
    mocks.due.rows = [
      { file: { key: key(openGames), name: "Open games" }, count: 3, failed: false },
    ];
    await render(black, [black]);
    await act(async () => trainButton("Open games")!.click());
    const { signal } = mocks.startRun.mock.lastCall![0] as { signal: AbortSignal };
    expect(signal.aborted).toBe(false);
    await render(folder("Empty", []), []);
    expect(signal.aborted).toBe(true);
  });

  test("a file that cannot be read opens Practice, which says why, without a notice", async () => {
    mocks.startRun.mockImplementation(async ({ onSkipped }: { onSkipped?: () => void }) => {
      onSkipped?.();
      return "unreadable";
    });
    mocks.due.rows = [{ file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: true }];
    await render(black, [black]);
    await act(async () => trainButton("King pawn")!.click());
    expect(mocks.openFile).toHaveBeenCalledOnce();
    expect(show).not.toHaveBeenCalled();
  });

  test("a failed Train open is reported and does not navigate", async () => {
    mocks.due.rows = [{ file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false }];
    const failure = new Error("gone");
    mocks.openFile.mockRejectedValueOnce(failure);
    await render(black, [black]);
    await act(async () => trainButton("King pawn")!.click());
    expect(mocks.notifyUnlessCancelled).toHaveBeenCalledExactlyOnceWith("Error", failure);
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  test("while one Train open runs, every Train button waits", async () => {
    mocks.due.rows = [
      { file: { key: key(openGames), name: "Open games" }, count: 3, failed: false },
      { file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false },
    ];
    let finish!: (id: string) => void;
    mocks.openFile.mockReturnValueOnce(new Promise<string>((resolve) => (finish = resolve)));
    await render(black, [black]);
    await act(async () => trainButton("Open games")!.click());
    expect(trainButton("Open games")!.disabled).toBe(true);
    expect(trainButton("King pawn")!.disabled).toBe(true);
    await act(async () => finish("tab-1"));
    expect(trainButton("King pawn")!.disabled).toBe(false);
    expect(mocks.openFile).toHaveBeenCalledTimes(1);
  });
});

test("the top folder of own online games has its German name in the details and as the combined name", async () => {
  const files = [openGames, queenPawn];
  const top: Directory = { ...folder("Online games", files), topLevel: true };
  i18n.addResourceBundle("de-DE", "translation", german.translation);
  await i18n.changeLanguage("de-DE");
  try {
    await render(top, [top]);
    const detail = () => container.querySelector("[data-folder-detail]")!;
    expect(detail().textContent).toContain("Online-Partien");
    expect(detail().textContent).not.toContain("Online games");
    const combine = [...detail().querySelectorAll("button")].find(
      (button) => button.textContent === i18n.t("Repertoire.Combine.Action"),
    )!;
    await act(async () => combine.click());
    expect(mocks.combine).toHaveBeenCalledWith(
      expect.objectContaining({ folderName: "Online-Partien" }),
    );
    // Not at the top: the name on disk.
    await render(folder("Online games", files), []);
    expect(detail().textContent).toContain("Online games");
  } finally {
    await i18n.changeLanguage("en-US");
  }
});

test.each([
  ["game", "ready", true],
  ["repertoire", "ready", false],
  ["tournament", "ready", false],
  ["game", "preservedOriginal", false],
] as const)("a linked %s file that is %s is listed by date: %s", async (type, status, byDate) => {
  mocks.newestFirst.mockImplementation((linked: unknown) => (linked ? [1, 0] : undefined));
  const selected = file("Linked", type);
  const collection: CollectionDescriptor = {
    id: "collection",
    name: selected.name,
    file: selected.handle,
    database: { id: { id: "index" }, kind: "database" },
    account: null,
    status,
    generation: "g1",
    omitted: 0,
    retiredDatabase: null,
    fetchSinceMs: null,
  };
  const files = {
    selected,
    data: [selected],
    workspace: folder("Library", []).handle,
  } as unknown as FileWorkspace;
  await act(async () => {
    root.render(
      <Provider store={createStore()}>
        <MantineProvider env="test">
          <FileWorkspaceDetail files={files} collection={collection} />
        </MantineProvider>
      </Provider>,
    );
  });
  expect(mocks.cardOrder).toEqual(byDate ? [1, 0] : undefined);
});
