import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { initializeI18n } from "@/i18n";
import { tabsAtom } from "@/state/atoms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { Tab } from "@/utils/tabs";
import type { Directory, Entry, FileMetadata } from "./file";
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
vi.mock("./exportLibraryFile", () => ({ exportLibraryFile: mocks.exportLibraryFile }));
vi.mock("../tabs/CombineRepertoireModal", () => ({
  default: (props: unknown) => {
    mocks.combine(props);
    return <div data-testid="combine-dialog" />;
  },
}));
vi.mock("./FileCard", () => ({ default: () => <div data-testid="file-card" /> }));
vi.mock("@/components/library/VersionHistoryModal", () => ({ default: () => null }));

import { FileWorkspaceDetail } from "./FileWorkspaceDetail";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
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
    linkedCollection = false,
    store = createStore(),
    requestMove = vi.fn(),
    setDeleteTarget = vi.fn(),
  } = {},
) {
  const files = {
    selected,
    data,
    workspace: null,
    linkedCollection,
    requestMove,
    setDeleteTarget,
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

const exportButton = () =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Export to PGN",
  );

test("Export to PGN exports the selected file against the open tabs at the click", async () => {
  const store = createStore();
  await render(openGames, [openGames], { store });
  store.set(tabsAtom, [{ value: "tab-1", name: "Open games", type: "analysis" }] as Tab[]);
  const tabs = store.get(tabsAtom);
  expect(tabs).toHaveLength(1);
  await act(async () => exportButton()!.click());
  expect(mocks.exportLibraryFile).toHaveBeenCalledWith(
    expect.objectContaining({ file: openGames, tabs }),
  );
});

test("a linked collection's file has no second Export to PGN", async () => {
  await render(games, [games], { linkedCollection: true });
  expect(exportButton()).toBeUndefined();
});

const actionButtons = () =>
  [...container.querySelectorAll("button")].filter((button) => button.textContent !== "");

const actionButton = (label: string) =>
  actionButtons().find((button) => button.textContent === label)!;
const tooltips = () =>
  [...document.querySelectorAll('[role="tooltip"]')].map((tip) => tip.textContent);
async function hover(element: HTMLElement) {
  // React derives onMouseEnter from mouseover.
  await act(async () => {
    element.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    element.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
}

test("the file's actions stay quiet, each with its icon, and end with Delete", async () => {
  await render(openGames, [openGames]);
  const icons = [
    ["Rename", "lucide-pencil"],
    ["Move", "lucide-folder-symlink"],
    ["Export to PGN", "lucide-file-output"],
    ["Version history", "lucide-history"],
    ["Delete", "lucide-trash-2"],
  ];
  expect(actionButtons().map((button) => button.textContent)).toEqual(icons.map(([name]) => name));
  for (const [name, icon] of icons) {
    expect(actionButton(name).querySelector("svg")?.classList).toContain(icon);
    expect(actionButton(name).dataset.variant).toBe("default");
  }
});

test.each([
  ["Move", "Move this file to another folder."],
  ["Export to PGN", "Save a copy of this file as PGN."],
  ["Version history", "See and restore earlier versions of this file."],
  ["Delete", "Moves the file to the trash. You can restore it from there."],
])("%s explains itself on hover", async (label, explanation) => {
  await render(openGames, [openGames]);
  await hover(actionButton(label));
  await vi.waitFor(() => expect(tooltips()).toEqual([explanation]));
});

test("Rename needs no explanation", async () => {
  await render(openGames, [openGames]);
  await hover(actionButton("Rename"));
  // The next button's hint proves hints do open here, and that Rename opened none before it.
  await hover(actionButton("Move"));
  await vi.waitFor(() => expect(tooltips()).toEqual(["Move this file to another folder."]));
});

test("Move and Delete act on the selected file", async () => {
  const requestMove = vi.fn();
  const setDeleteTarget = vi.fn();
  await render(openGames, [openGames], { requestMove, setDeleteTarget });
  await act(async () => actionButton("Move").click());
  expect(requestMove).toHaveBeenCalledWith(openGames);
  await act(async () => actionButton("Delete").click());
  expect(setDeleteTarget).toHaveBeenCalledWith(openGames);
});

const combineButton = () =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Combine into one repertoire…",
  );

const kingPawn = file("King pawn", "repertoire", { numGames: 5 });
const black = folder("Black", [openGames, kingPawn, games, unreadable, nested]);
const key = (entry: FileMetadata) => entry.handle.id.id;

describe("the folder pane", () => {
  beforeEach(() => {
    mocks.due.rows = [];
    mocks.due.total = 0;
    mocks.due.incomplete = false;
    mocks.due.discoveryPending = false;
    mocks.due.decks = new Map();
    mocks.openFile.mockResolvedValue("tab-1");
    mocks.duePracticeChapterOf.mockResolvedValue(undefined);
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
    expect(container.textContent).toContain("3 positions due across 1 repertoire");
    expect(container.textContent).toContain("Open games3 positions due");
    expect(container.textContent).toContain("King pawnNothing due");
  });

  test("a failed deck is final: nothing due, the total incomplete, and the row says why", async () => {
    // As projectLibraryDueCounts reports it: the failed row has no count, so the total is incomplete.
    mocks.due.rows = [
      { file: { key: key(openGames), name: "Open games" }, count: null, failed: true },
      { file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false },
    ];
    mocks.due.incomplete = true;
    await render(black, [black]);
    expect(container.textContent).toContain("PracticeNothing due · Total incomplete");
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
      "Practice2 positions due across 1 repertoire · Total incomplete",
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

  test("Train opens the chapter where the due cards are, with practice shown", async () => {
    const deck = { status: "ready" };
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
    });
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
  });

  test("Train opens the tree tab with practice shown when no chapter is named", async () => {
    mocks.due.rows = [{ file: { key: key(kingPawn), name: "King pawn" }, count: 0, failed: false }];
    await render(black, [black]);
    await act(async () => trainButton("King pawn")!.click());
    expect(mocks.duePracticeChapterOf).toHaveBeenCalledWith(kingPawn, undefined);
    expect(mocks.openFile).toHaveBeenCalledWith(kingPawn, expect.any(Function), {
      panel: "practice",
    });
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
