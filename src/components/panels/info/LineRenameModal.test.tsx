import { notifications } from "@mantine/notifications";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle } from "@/bindings";
import LineRenameModal from "./LineRenameModal";

const mocks = vi.hoisted(() => ({
  readFileGame: vi.fn(),
  setFileGameNames: vi.fn(),
  parsePGN: vi.fn(),
  scanBlockingTabs: vi.fn(),
  tabs: [] as unknown[],
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { tab?: string }) => (options?.tab ? `${key} ${options.tab}` : key),
  }),
}));
vi.mock("jotai", async () => ({
  ...(await vi.importActual<typeof import("jotai")>("jotai")),
  useAtomValue: () => mocks.tabs,
}));
vi.mock("@/state/atoms", () => ({ tabsAtom: {} }));
vi.mock("@/state/quitGate", () => ({ scanBlockingTabs: mocks.scanBlockingTabs }));
vi.mock("@/utils/files", () => ({
  readFileGame: mocks.readFileGame,
  setFileGameNames: mocks.setFileGameNames,
  getFileGameName: vi.fn(),
}));
vi.mock("@/utils/chess", () => ({ parsePGN: mocks.parsePGN }));
vi.mock("@/components/common/AppModal", () => ({
  default: ({ children, title, opened }: any) =>
    opened ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("@mantine/core", () => ({
  Button: ({ children, type, disabled, loading, onClick }: any) => (
    <button type={type} disabled={disabled || loading} onClick={onClick}>
      {children}
    </button>
  ),
  Group: ({ children }: any) => <div>{children}</div>,
  Stack: ({ children }: any) => <div>{children}</div>,
  TextInput: ({ value, onChange, label }: any) => (
    <input aria-label={label} value={value} onChange={onChange} />
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const file: FileWorkspaceHandle = { id: { id: "file" }, kind: "fileWorkspace" };
const target = { index: 3, stamp: "s1", revision: "r1" };
const headers = (names: { white?: string; black?: string; event?: string }) => ({
  white: "?",
  black: "?",
  event: "?",
  result: "*",
  other: {},
  ...names,
});

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const onSaved = vi.fn();
const onRefresh = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tabs = [];
  mocks.scanBlockingTabs.mockReturnValue([]);
  mocks.readFileGame.mockResolvedValue({ pgn: "pgn", stamp: "s1", revision: "r1", present: true });
  mocks.parsePGN.mockResolvedValue({ headers: headers({ white: "1.d4 mit g3", black: "6.c4" }) });
  mocks.setFileGameNames.mockResolvedValue({ stamp: "s2", revision: "r2" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(handle: FileWorkspaceHandle = file) {
  await act(async () => {
    root.render(
      <LineRenameModal
        file={handle}
        target={target}
        onClose={onClose}
        onSaved={onSaved}
        onRefresh={onRefresh}
      />,
    );
  });
}

function input(label: string) {
  return host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
}

async function type(label: string, value: string) {
  const field = input(label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    host.querySelector("form")!.requestSubmit();
  });
}

test("the fields start from the chapter in the file, and a rename writes only the changed name", async () => {
  await render();
  expect(mocks.readFileGame).toHaveBeenCalledWith(file, 3, expect.any(AbortSignal));
  expect(host.querySelector('[role="dialog"]')!.getAttribute("aria-label")).toBe(
    "GameNameModal.RenameLine",
  );
  expect(input("GameInfo.LineName").value).toBe("1.d4 mit g3");
  expect(input("GameInfo.Idea").value).toBe("6.c4");
  await type("GameInfo.LineName", "  Dutch g3 ");
  await submit();
  expect(mocks.setFileGameNames).toHaveBeenCalledWith(
    file,
    3,
    { white: "Dutch g3", black: null, event: null },
    "s1",
    "r1",
  );
  expect(onSaved).toHaveBeenCalledWith(
    3,
    expect.objectContaining({ white: "Dutch g3", black: "6.c4" }),
    { stamp: "s2", revision: "r2" },
  );
  expect(onRefresh).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

test("a chapter named only by its Event is renamed there", async () => {
  mocks.parsePGN.mockResolvedValue({ headers: headers({ event: "Alt" }) });
  await render();
  expect(input("GameInfo.LineName").value).toBe("Alt");
  await type("GameInfo.LineName", "Neu");
  await type("GameInfo.Idea", "Idee");
  await submit();
  expect(mocks.setFileGameNames.mock.calls[0][2]).toEqual({
    white: null,
    black: "Idee",
    event: "Neu",
  });
});

test("an unchanged dialog closes without writing", async () => {
  await render();
  await submit();
  expect(mocks.setFileGameNames).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

test("a chapter that changed since the list read it is refused before the dialog opens", async () => {
  mocks.readFileGame.mockResolvedValue({
    pgn: "pgn",
    stamp: "other",
    revision: "r2",
    present: true,
  });
  await render();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(notifications.show).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Files.LineSection.Stale" }),
  );
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

test("an open tab with unsaved changes to the chapter blocks the rename", async () => {
  const tab = { gameOrigin: { kind: "file", gameNumber: 3, file: { handle: file } } };
  mocks.tabs = [tab];
  mocks.scanBlockingTabs.mockReturnValue([{ value: "tab", name: "Kapitel" }]);
  await render();
  await type("GameInfo.LineName", "Neu");
  await submit();
  expect(mocks.scanBlockingTabs).toHaveBeenCalledExactlyOnceWith([tab]);
  expect(mocks.setFileGameNames).not.toHaveBeenCalled();
  expect(notifications.show).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Files.LineSection.UnsavedTabNamed Kapitel" }),
  );
  expect(onClose).toHaveBeenCalledOnce();
});

test("a write refused as stale refreshes the list", async () => {
  mocks.setFileGameNames.mockRejectedValue({
    tag: "backend-error",
    category: "stale-game",
    message: "stale",
  });
  await render();
  await type("GameInfo.LineName", "Neu");
  await submit();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

test("a rename is written and shown as the file holds it: collapsed, cut, an empty idea unknown", async () => {
  await render();
  await type("GameInfo.LineName", `a \t b ${"x".repeat(300)}`);
  await type("GameInfo.Idea", "   ");
  await submit();
  const written = `a b ${"x".repeat(251)}`;
  expect(mocks.setFileGameNames.mock.calls[0][2]).toEqual({
    white: written,
    black: "",
    event: null,
  });
  expect(onSaved.mock.calls[0][1]).toMatchObject({ white: written, black: "?" });
});

test("a cut never splits a character", async () => {
  await render();
  await type("GameInfo.LineName", `${"x".repeat(254)}😀`);
  await submit();
  expect(mocks.setFileGameNames.mock.calls[0][2].white).toBe("x".repeat(254));
});

test("another chapter's change since the list read the file refuses before the dialog opens", async () => {
  mocks.readFileGame.mockResolvedValue({ pgn: "pgn", stamp: "s1", revision: "r2", present: true });
  await render();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(mocks.parsePGN).not.toHaveBeenCalled();
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

test.each([
  ["no longer in the file", { present: false }],
  ["too large to read", { omission: "tooLarge" }],
])("a chapter %s is refused before the dialog opens", async (_name, game) => {
  mocks.readFileGame.mockResolvedValue({
    pgn: "pgn",
    stamp: "s1",
    revision: "r1",
    present: true,
    ...game,
  });
  await render();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(mocks.parsePGN).not.toHaveBeenCalled();
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

test("closing before the read ends cancels it without an error or a second close", async () => {
  let finish: (value: object) => void = () => undefined;
  mocks.readFileGame.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render();
  const signal: AbortSignal = mocks.readFileGame.mock.calls[0][2];
  await act(async () => root.render(null));
  expect(signal.aborted).toBe(true);
  await act(async () => finish({ pgn: "pgn", stamp: "other", revision: "r9", present: true }));
  expect(notifications.show).not.toHaveBeenCalled();
  expect(onRefresh).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test("an ordinary write failure shows the error and keeps the list", async () => {
  mocks.setFileGameNames.mockRejectedValue({
    tag: "backend-error",
    category: "io",
    message: "disk full",
  });
  await render();
  await type("GameInfo.LineName", "Neu");
  await submit();
  expect(notifications.show).toHaveBeenCalledOnce();
  expect(onRefresh).not.toHaveBeenCalled();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

test("a failed read closes the dialog with the error", async () => {
  mocks.readFileGame.mockRejectedValue(new Error("disk"));
  await render();
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(notifications.show).toHaveBeenCalledOnce();
  expect(onRefresh).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

test("the same file under a new handle object is not read again, so typing survives", async () => {
  await render();
  await type("GameInfo.LineName", "Halb getippt");
  await render({ ...file, id: { ...file.id } });
  expect(mocks.readFileGame).toHaveBeenCalledOnce();
  expect(input("GameInfo.LineName").value).toBe("Halb getippt");
});

test("the dialog cannot be cancelled while the rename is written", async () => {
  let finish: (value: object) => void = () => undefined;
  mocks.setFileGameNames.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await render();
  await type("GameInfo.LineName", "Neu");
  await submit();
  const cancel = Array.from(host.querySelectorAll("button")).find(
    (button) => button.textContent === "Common.Cancel",
  )!;
  expect(cancel.disabled).toBe(true);
  expect(onClose).not.toHaveBeenCalled();
  await act(async () => finish({ stamp: "s2", revision: "r2" }));
  expect(onSaved).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});

test("a write that may have landed despite an error refreshes the list", async () => {
  mocks.setFileGameNames.mockRejectedValue({
    tag: "backend-error",
    category: "durability",
    message: "uncertain",
  });
  await render();
  await type("GameInfo.LineName", "Neu");
  await submit();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(notifications.show).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
});
