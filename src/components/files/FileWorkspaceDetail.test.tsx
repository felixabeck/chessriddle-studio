import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { initializeI18n } from "@/i18n";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { Directory, Entry, FileMetadata } from "./file";
import type { FileWorkspace } from "./useFileWorkspace";

const mocks = vi.hoisted(() => ({
  combine: vi.fn(),
}));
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

async function render(selected: Entry | null, data: Entry[]) {
  const files = { selected, data, workspace: null } as unknown as FileWorkspace;
  await act(async () => {
    root.render(
      <MantineProvider>
        <FileWorkspaceDetail files={files} />
      </MantineProvider>,
    );
  });
}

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

test("the Library root offers Combine for its top-level repertoire files", async () => {
  await render(null, [queenPawn, games, white]);
  await act(async () => combineButton()!.click());
  expect(mocks.combine).toHaveBeenLastCalledWith(
    expect.objectContaining({ files: [queenPawn], parent: null, folderName: "" }),
  );
});

test("a folder without repertoire files offers no Combine", async () => {
  await render(folder("Games", [games, nested]), []);
  expect(combineButton()).toBeUndefined();
});
