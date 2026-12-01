import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import { initializeI18n } from "@/i18n";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";

const mocks = vi.hoisted(() => ({
  combine: vi.fn(),
  color: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("./combineRepertoireFiles", () => ({ combineRepertoireFiles: mocks.combine }));
vi.mock("../files/repertoireColor", async (original) => ({
  ...(await original<typeof import("../files/repertoireColor")>()),
  repertoireFilesColor: mocks.color,
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));

import CombineRepertoireModal from "./CombineRepertoireModal";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

function repertoire(id: string): FileMetadata {
  return {
    type: "file",
    handle: { id: { id }, kind: "fileWorkspace" },
    name: `${id}.pgn`,
    numGames: 3,
    metadata: { type: "repertoire", tags: [] },
    lastModified: 1,
  };
}
const files = [repertoire("Open games"), repertoire("Queen pawn"), repertoire("Gambits")];
const folder = { id: { id: "White" }, kind: "fileWorkspace" } as const;

let container: HTMLDivElement;
let root: Root;
const onClose = vi.fn();

beforeEach(async () => {
  await initializeI18n();
  vi.clearAllMocks();
  mocks.color.mockResolvedValue("black");
  mocks.combine.mockResolvedValue({
    status: "opened",
    tabId: "t",
    report: {},
    read: 3,
    skipped: 0,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <Provider store={createStore()}>
        <MantineProvider>
          <CombineRepertoireModal
            onClose={onClose}
            files={files}
            parent={folder}
            folderName="White"
          />
        </MantineProvider>
      </Provider>,
    );
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;

test("lists the folder's files ticked, says the originals stay and count twice", () => {
  const boxes = Array.from(dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  expect(boxes.map((box) => box.checked)).toEqual([true, true, true]);
  expect(dialog().textContent).toContain("Open games.pgn");
  expect(dialog().textContent).toContain("Your original files stay unchanged");
  expect(dialog().textContent).toContain("count their positions twice");
  expect(
    dialog().querySelector<HTMLInputElement>('input[type="text"], input:not([type])')?.value,
  ).toBe("White");
});

test("combines the ticked files with the shared colour into the folder", async () => {
  // The files' chapters all play Black, so Black is preselected.
  await vi.waitFor(() =>
    expect(dialog().querySelector<HTMLInputElement>('input[value="black"]')?.checked).toBe(true),
  );
  const second = dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1];
  await act(async () => second.click());
  await act(async () =>
    dialog()
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
  await vi.waitFor(() => expect(mocks.combine).toHaveBeenCalledOnce());
  expect(mocks.combine.mock.calls[0][0]).toMatchObject({
    name: "White",
    color: "black",
    parent: folder,
    files: [files[0], files[2]],
  });
  await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
});

async function remount(color: Promise<"white" | "black" | null>) {
  await act(async () => root.unmount());
  mocks.color.mockReset().mockReturnValue(color);
  root = createRoot(container);
  await act(async () => {
    root.render(
      <Provider store={createStore()}>
        <MantineProvider>
          <CombineRepertoireModal onClose={onClose} files={files} parent={null} folderName="" />
        </MantineProvider>
      </Provider>,
    );
  });
}

const submit = () =>
  act(async () =>
    dialog()
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );

test("files whose chapters disagree start from White", async () => {
  await remount(Promise.resolve(null));
  await vi.waitFor(() => expect(mocks.color).toHaveBeenCalledWith(files));
  expect(dialog().querySelector<HTMLInputElement>('input[value="white"]')?.checked).toBe(true);
});

test("a colour picked before the files' colour is known stays", async () => {
  let answer!: (color: "white" | "black" | null) => void;
  await remount(
    new Promise((resolve) => {
      answer = resolve;
    }),
  );
  await act(async () => dialog().querySelector<HTMLInputElement>('input[value="black"]')!.click());
  await act(async () => answer("white"));
  expect(dialog().querySelector<HTMLInputElement>('input[value="black"]')?.checked).toBe(true);
});

test("an empty name and no ticked file combine nothing", async () => {
  await remount(Promise.resolve(null));
  await submit();
  expect(dialog().textContent).toContain("Name is required");
  for (const box of dialog().querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
    await act(async () => box.click());
  }
  expect(dialog().querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
  await submit();
  expect(mocks.combine).not.toHaveBeenCalled();
});
