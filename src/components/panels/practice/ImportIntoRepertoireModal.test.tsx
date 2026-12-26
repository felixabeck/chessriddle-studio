import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { LexPgnGamesOutcome } from "@/bindings";
import type { Tab } from "@/state/workspaceTypes";
import { defaultTree, type TreeState } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
  lexPgnGames: vi.fn(),
  notificationsShow: vi.fn(),
  pickPgnFile: vi.fn(),
  applyFileBatch: vi.fn(),
  document: null as unknown,
  scanBlockingTabs: vi.fn(),
  tab: undefined as unknown,
  // The repertoire byte bound a test runs against; null keeps the real one (f-20261214-04).
  bytesBound: null as number | null,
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
vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));
vi.mock("@/state/tabScope", () => ({ useOwnerTab: () => [mocks.tab, vi.fn()] }));
vi.mock("@/state/quitGate", () => ({ scanBlockingTabs: mocks.scanBlockingTabs }));
vi.mock("@/state/repertoireIndex", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/repertoireIndex")>();
  return {
    ...actual,
    REPERTOIRE_BOUNDS: {
      ...actual.REPERTOIRE_BOUNDS,
      get bytes() {
        return mocks.bytesBound ?? actual.REPERTOIRE_BOUNDS.bytes;
      },
    },
  };
});
vi.mock("@/state/repertoireDocument", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/repertoireDocument")>()),
  acquireRepertoireDocument: () => ({
    document: async () => mocks.document,
    refresh: async () => mocks.document,
    release: () => undefined,
  }),
}));
vi.mock("@/utils/files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/files")>()),
  pickPgnFile: mocks.pickPgnFile,
  applyFileBatch: mocks.applyFileBatch,
}));
vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return { ...actual, tauri: { ...actual.tauri, lexPgnGames: mocks.lexPgnGames } };
});
vi.mock("@/components/common/AppModal", async () => ({
  default: (await import("@/tests/appModal")).PendingAppModal,
}));
vi.mock("@mantine/core", () => ({
  Button: ({
    children,
    loading,
    fullWidth: _fullWidth,
    variant: _variant,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & {
    loading?: boolean;
    fullWidth?: boolean;
    variant?: string;
  }) => (
    <button {...props} disabled={props.disabled || loading} aria-busy={loading}>
      {children}
    </button>
  ),
  Divider: () => <hr />,
  FileInput: ({ onClick, disabled }: { onClick?: () => void; disabled?: boolean }) => (
    <button type="button" data-testid="choose-file" disabled={disabled} onClick={onClick}>
      Choose file
    </button>
  ),
  Stack: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Text: ({ children, role }: { children: React.ReactNode; role?: string }) => (
    <span role={role}>{children}</span>
  ),
  Textarea: (props: React.TextareaHTMLAttributes<HTMLTextAreaElement>) => <textarea {...props} />,
}));

import { Provider, createStore } from "jotai";
import { tabsAtom } from "@/state/atoms";
import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { createTreeStore } from "@/state/store/tree";
import { ImportIntoRepertoireModal } from "./ImportIntoRepertoireModal";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const file = {
  type: "file" as const,
  handle: { id: { id: "rep" }, kind: "fileWorkspace" as const },
  name: "Reti.pgn",
  numGames: 3,
  metadata: { type: "repertoire" as const, tags: [] },
  lastModified: 1,
};
const treeTab = {
  value: "tree",
  name: "Reti tree",
  type: "analysis",
  gameOrigin: { kind: "repertoireTree", file },
} as unknown as Tab;

let host: HTMLDivElement;
let root: Root;
let workspace: ReturnType<typeof createStore>;

function game(moves: string[], color?: "white" | "black"): TreeState {
  const store = createTreeStore();
  store.getState().makeMoves({ payload: moves });
  const state = store.getState();
  return {
    ...defaultTree(),
    root: state.root,
    headers: { ...state.headers, ...(color ? { orientation: color } : {}) },
  };
}

function fileOf(trees: TreeState[], extra: Record<string, unknown> = {}): RepertoireDocument {
  return {
    ...buildDocument(
      "r1",
      trees.map((tree, index) => ({ index, stamp: `s${index}`, parsed: { tree, losses: [] } })),
      null,
      trees.length,
      1000,
    ),
    ...extra,
  } as RepertoireDocument;
}

const tokens = (...sans: string[]) => sans.map((value) => ({ type: "San" as const, value }));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.tab = treeTab;
  mocks.bytesBound = null;
  mocks.scanBlockingTabs.mockReturnValue([]);
  mocks.applyFileBatch.mockResolvedValue({ revision: "r2", stamps: [] });
  mocks.document = fileOf([game(["e4"], "white"), game(["d4"], "white"), game(["c4"], "white")]);
  workspace = createStore();
  workspace.set(tabsAtom, [treeTab]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function renderModal(onClose = vi.fn()) {
  await act(async () => {
    root.render(
      <Provider store={workspace}>
        <ImportIntoRepertoireModal opened onClose={onClose} />
      </Provider>,
    );
  });
  return onClose;
}

async function pastePgn(pgn: string) {
  const textarea = host.querySelector("textarea")!;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(textarea, pgn);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function submitButton() {
  return [...host.querySelectorAll("button")].find(
    (btn) =>
      btn.textContent === "Home.Card.ImportGame.Button" || btn.textContent === "Import.Importing",
  )!;
}

function lastNotice(): { message: string; title: string } {
  return mocks.notificationsShow.mock.calls.at(-1)?.[0];
}

test("each readable game is appended as its own game in one write; a malformed one is named", async () => {
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [
      { status: "ok", tokens: tokens("Nf3", "d5") },
      { status: "failed" },
      { status: "ok", tokens: tokens("Nf3", "Nf6") },
    ],
  } as LexPgnGamesOutcome);
  const onClose = await renderModal();
  await pastePgn("three games");
  await act(async () => submitButton().click());

  expect(mocks.applyFileBatch).toHaveBeenCalledOnce();
  const [handle, revision, batch] = mocks.applyFileBatch.mock.calls[0];
  expect(handle).toEqual(file.handle);
  expect(revision).toBe("r1");
  expect(batch.replace).toEqual([]);
  expect(batch.delete).toEqual([]);
  expect(batch.append).toHaveLength(2);
  expect(batch.append[0]).toContain("1. Nf3 d5");
  expect(batch.append[1]).toContain("1. Nf3 Nf6");
  expect(lastNotice().title).toBe("Repertoire.Import.AddedTitle");
  expect(lastNotice().message).toContain("Repertoire.Import.AddedGames 2 Reti.pgn");
  expect(lastNotice().message).toContain("Repertoire.Import.LeftOut 1 2");
  expect(onClose).toHaveBeenCalledOnce();
  expect(workspace.get(tabsAtom)[0].gameOrigin).toMatchObject({ file: { numGames: 5 } });
});

test("a game of the other colour is reported outside the tree", async () => {
  await renderModal();
  await pastePgn('[Orientation "black"] 1. d4 *');
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [
      {
        status: "ok",
        tokens: [
          { type: "Header", value: { tag: "Orientation", value: "black" } },
          ...tokens("d4"),
        ],
      },
    ],
  } as unknown as LexPgnGamesOutcome);
  await act(async () => submitButton().click());
  expect(mocks.applyFileBatch).toHaveBeenCalledOnce();
  expect(lastNotice().message).toContain("Repertoire.Import.OutsideColor 1");
});

test("the import is refused, naming the tab, while the tree tab holds unsaved changes", async () => {
  mocks.scanBlockingTabs.mockImplementation((tabs: Tab[]) =>
    tabs.filter((tab) => tab.value === "tree").map((tab) => ({ value: tab.value, name: tab.name })),
  );
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [{ status: "ok", tokens: tokens("Nf3") }],
  } as LexPgnGamesOutcome);
  const onClose = await renderModal();
  await pastePgn("1. Nf3 *");
  await act(async () => submitButton().click());
  expect(mocks.applyFileBatch).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Repertoire.Combine.Error.OpenTab Reti tree",
  );
  expect(host.querySelector("textarea")?.value).toBe("1. Nf3 *");
  expect(onClose).not.toHaveBeenCalled();
});

test("nothing is written when the repertoire would hold more than 2,000 games or 32 MB", async () => {
  mocks.lexPgnGames.mockResolvedValue({
    status: "games",
    games: [
      { status: "ok", tokens: tokens("Nf3") },
      { status: "ok", tokens: tokens("g3") },
    ],
  } as LexPgnGamesOutcome);
  mocks.document = fileOf([game(["e4"], "white")], { gameCount: 1999 });
  await renderModal();
  await pastePgn("two games");
  await act(async () => submitButton().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Repertoire.Append.Error.TooManyGames 2000",
  );
  mocks.document = fileOf([game(["e4"], "white")], { bytes: 32 * 1024 * 1024 });
  await act(async () => submitButton().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Repertoire.Import.Error.MaxBytes",
  );
  expect(mocks.applyFileBatch).not.toHaveBeenCalled();
});

test("the report is shown after the dialog was closed during the write", async () => {
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [{ status: "ok", tokens: tokens("Nf3") }],
  } as LexPgnGamesOutcome);
  let finish!: (value: unknown) => void;
  mocks.applyFileBatch.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await renderModal();
  await pastePgn("1. Nf3 *");
  await act(async () => {
    submitButton().click();
    await Promise.resolve();
  });
  await act(async () => root.render(<Provider store={workspace}>{null}</Provider>));
  await act(async () => finish({ revision: "r2", stamps: [] }));
  expect(lastNotice().title).toBe("Repertoire.Import.AddedTitle");
});

test("an uncertain write says not to retry", async () => {
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [{ status: "ok", tokens: tokens("Nf3") }],
  } as LexPgnGamesOutcome);
  mocks.applyFileBatch.mockRejectedValueOnce({
    tag: "backend-error",
    category: "durability",
    message: "fsync",
  });
  await renderModal();
  await pastePgn("1. Nf3 *");
  await act(async () => submitButton().click());
  expect(lastNotice().message).toBe("Common.DurabilityUncertain");
});

test("a source without a usable game is refused in the dialog with the input kept", async () => {
  mocks.lexPgnGames.mockResolvedValueOnce({ status: "games", games: [] });
  const onClose = await renderModal();
  await pastePgn("bad");
  await act(async () => submitButton().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Repertoire.Import.Error.NoUsableGames",
  );
  expect(host.querySelector("textarea")?.value).toBe("bad");
  expect(onClose).not.toHaveBeenCalled();
  expect(mocks.applyFileBatch).not.toHaveBeenCalled();
});

test("Cancel aborts an in-flight read without error or write", async () => {
  const { cancellationError } = await import("@/platform/tauri");
  let capturedSignal: AbortSignal | undefined;
  mocks.lexPgnGames.mockImplementationOnce(
    (_pgn: string, _max: number, options?: { signal?: AbortSignal }) => {
      capturedSignal = options?.signal;
      return new Promise((_resolve, reject) => {
        options?.signal?.addEventListener("abort", () => reject(cancellationError()));
      });
    },
  );
  const onClose = await renderModal();
  await pastePgn("1. e4 e5 *");
  await act(async () => submitButton().click());
  const cancel = [...host.querySelectorAll("button")].find(
    (btn) => btn.textContent === "Common.Cancel",
  )!;
  await act(async () => cancel.click());
  expect(capturedSignal?.aborted).toBe(true);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  expect(mocks.applyFileBatch).not.toHaveBeenCalled();
});

test("a game that would lose content is left out and named, not imported", async () => {
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [
      { status: "ok", tokens: tokens("Nf3", "d5") },
      // Legal moves, but a move after the result: saving the game would lose it.
      {
        status: "ok",
        tokens: [...tokens("e4"), { type: "Outcome", value: "1-0" }, ...tokens("e5")],
      },
    ],
  } as LexPgnGamesOutcome);
  await renderModal();
  await pastePgn("two games");
  await act(async () => submitButton().click());
  const batch = mocks.applyFileBatch.mock.calls[0][2];
  expect(batch.append).toHaveLength(1);
  expect(batch.append[0]).toContain("1. Nf3 d5");
  expect(lastNotice().message).toContain("Repertoire.Import.LeftOut 1 2");
});

test("the read stops once the source holds more than a repertoire may hold", async () => {
  // A small bound keeps the work in milliseconds: each game fits, the two together do not. The
  // real 32 MiB bound made this test build 34 MiB of comments and time out under coverage.
  mocks.bytesBound = 2_000;
  const comment = "x".repeat(1_500);
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [
      { status: "ok", tokens: [...tokens("Nf3"), { type: "Comment", value: comment }] },
      { status: "ok", tokens: [...tokens("d4"), { type: "Comment", value: comment }] },
    ],
  } as LexPgnGamesOutcome);
  mocks.document = undefined;
  await renderModal();
  await pastePgn("large");
  await act(async () => submitButton().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Repertoire.Import.Error.MaxBytes",
  );
  expect(mocks.applyFileBatch).not.toHaveBeenCalled();
});

test("games from another start leave the repertoire without a tree, and the report says so", async () => {
  const later = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
  const other = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";
  const store = createTreeStore(undefined, defaultTree(later));
  store.getState().makeMoves({ payload: ["e5"] });
  mocks.document = fileOf([
    { ...defaultTree(later), root: store.getState().root, headers: store.getState().headers },
  ]);
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [
      {
        status: "ok",
        tokens: [
          { type: "Header", value: { tag: "SetUp", value: "1" } },
          { type: "Header", value: { tag: "FEN", value: other } },
          ...tokens("d5"),
        ],
      },
    ],
  } as unknown as LexPgnGamesOutcome);
  await renderModal();
  await pastePgn("other start");
  await act(async () => submitButton().click());
  expect(lastNotice().message).toMatch(/Repertoire\.Import\.NoTree$/);
});

test("an uncertain write closes the dialog, so it is not tried again", async () => {
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [{ status: "ok", tokens: tokens("Nf3") }],
  } as LexPgnGamesOutcome);
  mocks.applyFileBatch.mockRejectedValueOnce({
    tag: "backend-error",
    category: "durability",
    message: "fsync",
  });
  const onClose = await renderModal();
  await pastePgn("1. Nf3 *");
  await act(async () => submitButton().click());
  expect(onClose).toHaveBeenCalledOnce();
});

test("a refusal after the dialog was closed is still reported", async () => {
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [{ status: "ok", tokens: tokens("Nf3") }],
  } as LexPgnGamesOutcome);
  let fail!: (cause: unknown) => void;
  mocks.applyFileBatch.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  await renderModal();
  await pastePgn("1. Nf3 *");
  await act(async () => {
    submitButton().click();
    await Promise.resolve();
  });
  await act(async () => root.render(<Provider store={workspace}>{null}</Provider>));
  await act(async () => fail({ tag: "backend-error", category: "stale-game", message: "stale" }));
  expect(lastNotice().message).toBe("Repertoire.Append.Error.Stale");
});

test("a game from another start position is reported outside the tree", async () => {
  const later = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [
      {
        status: "ok",
        tokens: [
          { type: "Header", value: { tag: "SetUp", value: "1" } },
          { type: "Header", value: { tag: "FEN", value: later } },
          ...tokens("e5"),
        ],
      },
    ],
  } as unknown as LexPgnGamesOutcome);
  await renderModal();
  await pastePgn("other start");
  await act(async () => submitButton().click());
  expect(lastNotice().message).toContain("Repertoire.Import.OutsideStart 1");
});

test("an unreadable repertoire is named through the file-error messages, not the raw error", async () => {
  mocks.document = {
    status: "unavailable",
    error: { category: "permission", message: "raw backend text" },
  };
  mocks.lexPgnGames.mockResolvedValueOnce({
    status: "games",
    games: [{ status: "ok", tokens: tokens("Nf3") }],
  } as LexPgnGamesOutcome);
  await renderModal();
  await pastePgn("1. Nf3 *");
  await act(async () => submitButton().click());
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Files.Refusal.Permission");
  expect(mocks.applyFileBatch).not.toHaveBeenCalled();
});
