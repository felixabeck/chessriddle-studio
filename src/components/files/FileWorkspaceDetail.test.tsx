import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initializeI18n } from "@/i18n";
import { tabsAtom } from "@/state/atoms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { Tab } from "@/utils/tabs";
import type { Directory, Entry, FileMetadata } from "./file";
import type { FileWorkspace } from "./useFileWorkspace";

const mocks = vi.hoisted(() => ({
  combine: vi.fn(),
  exportLibraryFile: vi.fn(),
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
  { linkedCollection = false, store = createStore() } = {},
) {
  const files = { selected, data, workspace: null, linkedCollection } as unknown as FileWorkspace;
  await act(async () => {
    root.render(
      <Provider store={store}>
        <MantineProvider>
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

const combineButton = () =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Combine into one repertoire…",
  );

test("a folder offers Combine for its own readable repertoire files only", async () => {
  await render(white, [white]);
  await act(async () => combineButton()!.click());
  expect(mocks.combine).toHaveBeenLastCalledWith(
    expect.objectContaining({ files: [openGames], parent: white.handle, folderName: "White" }),
  );
});

test("a folder without repertoire files offers no Combine", async () => {
  await render(folder("Games", [games, nested]), []);
  expect(combineButton()).toBeUndefined();
});
