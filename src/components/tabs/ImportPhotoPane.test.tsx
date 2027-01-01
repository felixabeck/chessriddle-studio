import { createInstance } from "i18next";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { boardLayoutFamily } from "@/state/layoutStorage";
import type { ConnectionSummary, ModelInfo, ScoresheetGame } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { ownGamesIdentityAtom, tabFamily, tabsAtom } from "@/state/atoms";
import {
  clearAllScoresheetPhotosForTests,
  formatScoresheetIntakeCounts,
  getCachedScoresheetPhoto,
  getScoresheetStoreError,
  getUnsavedScoresheetPhotos,
  scoresheetNoticeAcceptedAtom,
} from "@/state/scoresheetPhotos";
import { settingsNavigationRequestAtom } from "@/state/settingsNavigation";
import { defaultTree, type TreeState } from "@/utils/treeReducer";
import { photoDropConsumer, usePhotoDropRouter } from "@/components/coach/photoDropRouting";
import ImportPhotoPane from "./ImportPhotoPane";

const catalogues = import.meta.glob<{ translation: Record<string, string> }>(
  "../../translation/*.json",
  { eager: true, import: "default" },
);

const CONNECTION: ConnectionSummary = {
  handle: "conn-1",
  kind: "api",
  label: "Local model",
  address: "http://localhost:11434/v1",
  hasKey: false,
  account: null,
  status: "ready",
};

const MODEL: ModelInfo = {
  id: "vision-model",
  name: "Vision Model",
  effortLevels: [],
  defaultEffort: null,
};

const mocks = vi.hoisted(() => ({
  showPageTab: vi.fn(),
  warnSafely: vi.fn(),
  coachAvailable: vi.fn(),
  coachConnectionHandles: vi.fn(),
  coachConnections: vi.fn(),
  coachModels: vi.fn(),
  scoresheetPickPhotos: vi.fn(),
  scoresheetPastePhoto: vi.fn(),
  scoresheetTakeDroppedPhotos: vi.fn(),
  scoresheetRead: vi.fn(),
  scoresheetStorePhotos: vi.fn(),
  buildScoresheetTree: vi.fn(),
  modelSelection: {
    connection: null as ConnectionSummary | null,
    model: null as ModelInfo | null,
    effort: null as string | null,
    hint: null as string | null,
    reconnect: undefined as (() => void) | undefined,
  },
  dropRegistrationError: null as Error | null,
  dropListeners: new Set<
    (event: {
      payload: { drop: string; position: { window: "main"; x: number; y: number } };
    }) => void
  >(),
  unlistenCount: 0,
}));

vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/errors")>()),
  warnSafely: (message: string) => mocks.warnSafely(message),
}));

vi.mock("./TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: mocks.showPageTab }),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    coachAvailable: () => mocks.coachAvailable(),
    coachConnectionHandles: () => mocks.coachConnectionHandles(),
    coachConnections: () => mocks.coachConnections(),
    coachModels: (handle: string) => mocks.coachModels(handle),
    scoresheetPickPhotos: mocks.scoresheetPickPhotos,
    scoresheetPastePhoto: () => mocks.scoresheetPastePhoto(),
    scoresheetTakeDroppedPhotos: (drop: string) => mocks.scoresheetTakeDroppedPhotos(drop),
    scoresheetRead: (read: unknown, opts?: unknown) => mocks.scoresheetRead(read, opts),
    scoresheetStorePhotos: (photos: string[]) => mocks.scoresheetStorePhotos(photos),
  },
  tauriSubscriptions: {
    scoresheetPhotosDropped: async (
      callback: (event: {
        payload: { drop: string; position: { window: "main"; x: number; y: number } };
      }) => void,
    ) => {
      if (mocks.dropRegistrationError) {
        throw mocks.dropRegistrationError;
      }
      mocks.dropListeners.add(callback);
      return () => {
        mocks.dropListeners.delete(callback);
        mocks.unlistenCount += 1;
      };
    },
  },
}));

vi.mock("@/utils/scoresheet", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/scoresheet")>()),
  buildScoresheetTree: (game: unknown, opts?: unknown) => mocks.buildScoresheetTree(game, opts),
}));

vi.mock("@/components/panels/coach/AiModelSelection", () => ({
  useAiModelSelection: () => ({
    connectionsState: {
      status: "ready",
      connections: mocks.modelSelection.connection ? [mocks.modelSelection.connection] : [],
    },
    reloadConnections: vi.fn(),
    connections: mocks.modelSelection.connection ? [mocks.modelSelection.connection] : [],
    connection: mocks.modelSelection.connection?.handle ?? null,
    modelsState: {
      status: "ready",
      connection: mocks.modelSelection.connection?.handle ?? null,
      models: mocks.modelSelection.model ? [mocks.modelSelection.model] : [],
    },
    models: mocks.modelSelection.model ? [mocks.modelSelection.model] : [],
    reconnect: mocks.modelSelection.reconnect,
    chosen: {
      connection: mocks.modelSelection.connection,
      model: mocks.modelSelection.model,
      effort: mocks.modelSelection.effort,
    },
    selection: {
      connection: mocks.modelSelection.connection?.handle ?? null,
      model: mocks.modelSelection.model?.id ?? null,
      effort: mocks.modelSelection.effort,
    },
    setSelection: vi.fn(),
  }),
  aiSelectionHint: () => mocks.modelSelection.hint,
  AiModelButton: ({ disabled }: { disabled?: boolean }) => (
    <button type="button" data-testid="ai-model-button" disabled={disabled}>
      {mocks.modelSelection.model?.name ?? "Coach.ChooseModel"}
    </button>
  ),
}));

vi.mock("@/components/panels/coach/AiNoticeModal", async () => {
  const { AppModal } = await import("@/components/common/AppModal");
  return {
    AiNoticeModal: ({
      title,
      body,
      acceptLabel,
      onCancel,
      onAccept,
    }: {
      title: string;
      body: string;
      acceptLabel: string;
      onCancel: () => void;
      onAccept: () => void;
    }) => (
      <AppModal opened onClose={onCancel} title={title}>
        <div data-testid="ai-notice-modal">
          <div>{title}</div>
          <div>{body}</div>
          <button type="button" onClick={onCancel}>
            NoticeCancel
          </button>
          <button type="button" onClick={onAccept}>
            {acceptLabel}
          </button>
        </div>
      </AppModal>
    ),
  };
});

vi.mock("@mantine/core", () => ({
  Anchor: ({ children, ...props }: any) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Button: ({ children, leftSection, rightSection, fullWidth: _fw, radius: _r, ...props }: any) => (
    <button type="button" {...props}>
      {leftSection}
      {children}
      {rightSection}
    </button>
  ),
  Group: ({ children, ...props }: any) => <div {...props}>{children}</div>,
  Loader: () => <span data-mock-loader />,
  Modal: ({ opened, children }: any) => (opened ? <div data-mock-modal>{children}</div> : null),
  Text: ({ children, ...props }: any) => <div {...props}>{children}</div>,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (!options) return key;
      const parts = Object.entries(options)
        .map(([k, v]) => `${k}=${String(v)}`)
        .join(",");
      return `${key}(${parts})`;
    },
  }),
}));

vi.mock("lucide-react", async (importOriginal) => {
  const Icon = () => null;
  return {
    ...(await importOriginal<typeof import("lucide-react")>()),
    Clipboard: Icon,
    ImagePlus: Icon,
    X: Icon,
  };
});

vi.mock("@/components/common/IconAction", () => ({
  default: ({ children, label, ...props }: any) => (
    <button type="button" aria-label={label} {...props}>
      {children}
    </button>
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const PHOTO_1 = "data:image/jpeg;base64,AAAA";
const PHOTO_2 = "data:image/jpeg;base64,BBBB";
const PHOTO_3 = "data:image/jpeg;base64,CCCC";
const PHOTO_4 = "data:image/jpeg;base64,DDDD";
const PHOTO_5 = "data:image/jpeg;base64,EEEE";

const SAMPLE_GAME: ScoresheetGame = {
  headers: {
    white: "Alice",
    black: "Bob",
    event: "Club",
    site: "",
    date: "2026.11.24",
    round: "",
    result: "1-0",
    whiteElo: "",
    blackElo: "",
  },
  moves: [
    { san: "e4", unsure: false },
    { san: "e5", unsure: true },
  ],
  stopped: null,
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  clearAllScoresheetPhotosForTests();
  mocks.dropRegistrationError = null;
  mocks.dropListeners.clear();
  mocks.unlistenCount = 0;
  mocks.coachAvailable.mockResolvedValue(true);
  mocks.coachConnectionHandles.mockResolvedValue(["conn-1"]);
  mocks.scoresheetStorePhotos.mockImplementation(async (photos: string[]) =>
    photos.map((_, idx) => (idx + 1).toString(16).repeat(64)),
  );
  mocks.modelSelection = {
    connection: CONNECTION,
    model: MODEL,
    effort: null,
    hint: null,
    reconnect: undefined,
  };
  mocks.buildScoresheetTree.mockImplementation(async () => {
    const tree = defaultTree();
    tree.headers.white = "Alice";
    tree.headers.black = "Bob";
    tree.scoresheetReview = {};
    tree.dirty = true;
    return tree;
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

/** The root's photo drop router, which hands every drop to the open pane. */
function PhotoDropRouterHost() {
  usePhotoDropRouter();
  return null;
}

async function renderPane(options?: {
  hasConnection?: boolean;
  ownerId?: string;
  onClose?: () => void;
  openImportedGame?: any;
  onReadingChange?: (reading: boolean) => void;
  noticeAccepted?: string[];
  tabs?: { value: string; name: string; type: "new" | "analysis"; gameOrigin: { kind: "none" } }[];
}) {
  mocks.coachAvailable.mockResolvedValue(true);
  mocks.coachConnectionHandles.mockResolvedValue(
    (options?.hasConnection ?? true) ? ["conn-1"] : [],
  );
  const store = createStore();
  if (options?.noticeAccepted) {
    store.set(scoresheetNoticeAcceptedAtom, options.noticeAccepted);
  }
  if (options?.tabs) {
    store.set(tabsAtom, options.tabs as never);
  }
  await act(async () => {
    root.render(
      <Provider store={store}>
        <PhotoDropRouterHost />
        <ImportPhotoPane
          ownerId={options?.ownerId ?? "owner-tab"}
          onClose={options?.onClose ?? vi.fn()}
          openImportedGame={options?.openImportedGame ?? vi.fn()}
          onReadingChange={options?.onReadingChange ?? vi.fn()}
        />
      </Provider>,
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return store;
}

function buttonByText(text: string): HTMLButtonElement {
  const found = Array.from(host.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes(text),
  );
  if (!found) throw new Error(`Button not found: ${text}`);
  return found;
}

async function addOnePhoto() {
  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [{ dataUrl: PHOTO_1 }],
    skipped: 0,
    failed: 0,
  });
  await act(async () => {
    buttonByText("Scoresheet.Intake.ChoosePhotos").click();
  });
  expect(mocks.scoresheetPickPhotos).toHaveBeenLastCalledWith("FilePicker.ImagesAndPdf");
}

test("without a connection shows hint, navigates to AI settings, and takes no drop", async () => {
  const onClose = vi.fn();
  const store = await renderPane({ hasConnection: false, onClose });

  expect(host.querySelector("[data-scoresheet-no-connection]")?.textContent).toContain(
    "Scoresheet.Intake.NeedsConnection",
  );
  expect(host.querySelector("[data-scoresheet-intake-pane]")).toBeNull();
  // Only the root's router listens; the pane without a connection takes no drop.
  expect(mocks.dropListeners.size).toBe(1);
  const [listener] = [...mocks.dropListeners];
  await act(async () => {
    listener({
      payload: { drop: "drop-without-connection", position: { window: "main", x: 0, y: 0 } },
    });
    await Promise.resolve();
  });
  expect(mocks.scoresheetTakeDroppedPhotos).not.toHaveBeenCalled();

  await act(async () => {
    buttonByText("Scoresheet.Intake.OpenAiSettings").click();
  });

  expect(onClose).toHaveBeenCalledTimes(1);
  expect(store.get(settingsNavigationRequestAtom)).toMatchObject({
    target: {
      kind: "category",
      category: "coach",
    },
  });
  expect(mocks.showPageTab).toHaveBeenCalledWith("settings");
});

test("choosing photos appends thumbnails in order, removes one, caps at 4, and reports skipped/failed", async () => {
  await renderPane({ hasConnection: true });

  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [{ dataUrl: PHOTO_1 }, { dataUrl: PHOTO_2 }],
    skipped: 0,
    failed: 1,
  });
  await act(async () => {
    buttonByText("Scoresheet.Intake.ChoosePhotos").click();
  });

  let images = Array.from(host.querySelectorAll("img"));
  expect(images.map((img) => img.getAttribute("src"))).toEqual([PHOTO_1, PHOTO_2]);
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Scoresheet.Intake.Failed(count=1)",
  );

  const removeBtn = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Scoresheet.Intake.RemovePhoto(number=1)"]',
  )!;
  await act(async () => {
    removeBtn.click();
  });
  images = Array.from(host.querySelectorAll("img"));
  expect(images.map((img) => img.getAttribute("src"))).toEqual([PHOTO_2]);

  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [
      { dataUrl: PHOTO_1 },
      { dataUrl: PHOTO_3 },
      { dataUrl: PHOTO_4 },
      { dataUrl: PHOTO_5 },
    ],
    skipped: 1,
    failed: 0,
  });
  await act(async () => {
    buttonByText("Scoresheet.Intake.ChoosePhotos").click();
  });

  images = Array.from(host.querySelectorAll("img"));
  expect(images.map((img) => img.getAttribute("src"))).toEqual([
    PHOTO_2,
    PHOTO_1,
    PHOTO_3,
    PHOTO_4,
  ]);
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Scoresheet.Intake.Skipped(count=2)",
  );
});

test("paste button and Ctrl/Cmd+V paste when no text field is focused, and respect quiet/error codes", async () => {
  await renderPane({ hasConnection: true });

  const input = document.createElement("input");
  host.append(input);
  input.focus();
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true }));
  });
  expect(mocks.scoresheetPastePhoto).not.toHaveBeenCalled();
  input.blur();

  mocks.scoresheetPastePhoto.mockResolvedValueOnce({ dataUrl: PHOTO_1 });
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true }));
  });
  expect(mocks.scoresheetPastePhoto).toHaveBeenCalledTimes(1);
  expect(host.querySelectorAll("img")).toHaveLength(1);

  mocks.scoresheetPastePhoto.mockRejectedValueOnce(new CoachCommandError("clipboardEmpty"));
  await act(async () => {
    buttonByText("Scoresheet.Intake.PasteFromClipboard").click();
  });
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Coach.Error.ClipboardEmpty",
  );

  mocks.scoresheetPickPhotos.mockRejectedValueOnce(new CoachCommandError("cancelled"));
  await act(async () => {
    buttonByText("Scoresheet.Intake.ChoosePhotos").click();
  });
  expect(host.querySelector("[data-scoresheet-intake-status]")).toBeNull();

  mocks.scoresheetPickPhotos.mockRejectedValueOnce(new CoachCommandError("unavailable"));
  await act(async () => {
    buttonByText("Scoresheet.Intake.ChoosePhotos").click();
  });
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Scoresheet.Error.Unavailable",
  );

  mocks.scoresheetPastePhoto.mockRejectedValueOnce(new CoachCommandError("network"));
  await act(async () => {
    buttonByText("Scoresheet.Intake.PasteFromClipboard").click();
  });
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Coach.Error.Network",
  );

  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [{ dataUrl: PHOTO_2 }, { dataUrl: PHOTO_3 }, { dataUrl: PHOTO_4 }],
    skipped: 0,
    failed: 0,
  });
  await act(async () => {
    buttonByText("Scoresheet.Intake.ChoosePhotos").click();
  });
  expect(host.querySelectorAll("img")).toHaveLength(4);
  mocks.scoresheetPastePhoto.mockClear();
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true }));
  });
  expect(mocks.scoresheetPastePhoto).not.toHaveBeenCalled();
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Scoresheet.Intake.Skipped(count=1)",
  );

  const t = (key: string, options?: Record<string, unknown>) =>
    `${key}(${Object.entries(options ?? {})
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(",")})`;
  expect(formatScoresheetIntakeCounts({ skipped: 2, failed: 1 }, t)).toBe(
    "Scoresheet.Intake.Skipped(count=2) Scoresheet.Intake.Failed(count=1)",
  );
});

test("drop subscription takes dropped photos while open, shows visible errors, stays quiet on notFound, and unsubscribes on unmount", async () => {
  await renderPane({ hasConnection: true });
  expect(mocks.dropListeners.size).toBe(1);

  mocks.scoresheetTakeDroppedPhotos.mockResolvedValueOnce({
    photos: [{ dataUrl: PHOTO_1 }],
    skipped: 0,
    failed: 0,
  });
  const [listener] = [...mocks.dropListeners];
  await act(async () => {
    listener({ payload: { drop: "drop-1", position: { window: "main", x: 0, y: 0 } } });
    await Promise.resolve();
  });
  expect(mocks.scoresheetTakeDroppedPhotos).toHaveBeenCalledWith("drop-1");
  expect(host.querySelectorAll("img")).toHaveLength(1);

  mocks.scoresheetTakeDroppedPhotos.mockRejectedValueOnce(new CoachCommandError("unavailable"));
  await act(async () => {
    listener({ payload: { drop: "drop-error", position: { window: "main", x: 0, y: 0 } } });
    await Promise.resolve();
  });
  expect(host.querySelector("[data-scoresheet-intake-status]")?.textContent).toBe(
    "Scoresheet.Error.Unavailable",
  );

  mocks.scoresheetTakeDroppedPhotos.mockRejectedValueOnce(new CoachCommandError("notFound"));
  await act(async () => {
    listener({ payload: { drop: "drop-stale", position: { window: "main", x: 0, y: 0 } } });
    await Promise.resolve();
  });
  expect(host.querySelector("[data-scoresheet-intake-status]")).toBeNull();

  await act(async () => {
    root.unmount();
  });
  expect(mocks.dropListeners.size).toBe(0);
  expect(mocks.unlistenCount).toBe(1);
  mocks.scoresheetTakeDroppedPhotos.mockClear();
  listener({ payload: { drop: "drop-after-unmount", position: { window: "main", x: 0, y: 0 } } });
  expect(mocks.scoresheetTakeDroppedPhotos).not.toHaveBeenCalled();
});

test("failed drop listener registration logs through warnSafely without showing an intake error", async () => {
  mocks.dropRegistrationError = new Error("ipc listen refused");
  await renderPane({ hasConnection: true });
  expect(mocks.warnSafely).toHaveBeenCalledWith("Photo drop listener failed: ipc listen refused");
  expect(host.querySelector("[data-scoresheet-intake-status]")).toBeNull();
});

test("first-use notice blocks sending until accepted, then reads, builds tree, stores photos, selects Photo panel and closes", async () => {
  const onClose = vi.fn();
  const openImportedGame = vi.fn(() => ({ kind: "committed" as const, id: "review-tab-1" }));
  const store = await renderPane({ hasConnection: true, onClose, openImportedGame });
  store.set(boardLayoutFamily("game"), (prev) => ({ ...prev, tabsHidden: true }));

  await addOnePhoto();
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);

  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  // First use opens notice and sends nothing yet.
  expect(host.querySelector('[data-testid="ai-notice-modal"]')).not.toBeNull();
  expect(mocks.scoresheetRead).not.toHaveBeenCalled();

  await act(async () => {
    buttonByText("Scoresheet.Notice.Accept").click();
  });

  expect(store.get(scoresheetNoticeAcceptedAtom)).toContain(CONNECTION.handle);
  expect(mocks.scoresheetRead).toHaveBeenCalledOnce();
  expect(mocks.scoresheetStorePhotos).toHaveBeenCalledWith([PHOTO_1]);
  const storedId = "1".repeat(64);
  expect(mocks.buildScoresheetTree).toHaveBeenCalledWith(
    SAMPLE_GAME,
    expect.objectContaining({ photoIds: [storedId] }),
  );
  expect(openImportedGame).toHaveBeenCalledOnce();
  expect(getCachedScoresheetPhoto(storedId)).toEqual({ status: "ok", dataUrl: PHOTO_1 });
  expect(getUnsavedScoresheetPhotos("review-tab-1")).toEqual([]);
  expect(getScoresheetStoreError("review-tab-1")).toBeNull();
  expect(store.get(tabFamily("review-tab-1"))).toBe("photo");
  // The Photo tab lives in the tab strip, so a hidden strip is shown.
  expect(store.get(boardLayoutFamily("game")).tabsHidden).toBe(false);
  expect(onClose).toHaveBeenCalledOnce();
});

test("a game the user played as Black opens from Black's side", async () => {
  const openImportedGame = vi.fn((_ownerId: string, _tab: unknown, _tree: TreeState) => ({
    kind: "committed" as const,
    id: "own-black-tab",
  }));
  const store = await renderPane({ openImportedGame, noticeAccepted: [CONNECTION.handle] });
  store.set(ownGamesIdentityAtom, { names: ["Bob"], sources: [], excluded: [] });

  await addOnePhoto();
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });

  expect(openImportedGame).toHaveBeenCalledOnce();
  expect(openImportedGame.mock.calls[0][2].headers.orientation).toBe("black");
});

test("a reading uses the time control remembered from the Photo panel, loaded from storage", async () => {
  // Stored by an earlier session; the pane has to load it without a Photo panel ever mounting.
  localStorage.setItem("scoresheet-time-control-pick", JSON.stringify("40/5400+30:1800+30"));
  const openImportedGame = vi.fn(() => ({ kind: "committed" as const, id: "pick-tab-1" }));
  await renderPane({ hasConnection: true, openImportedGame, noticeAccepted: [CONNECTION.handle] });

  await addOnePhoto();
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });

  expect(mocks.buildScoresheetTree).toHaveBeenCalledWith(
    SAMPLE_GAME,
    expect.objectContaining({ fallbackTimeControl: "40/5400+30:1800+30" }),
  );
});

test.each([
  ["on", "true", true],
  ["off by default", null, false],
])("a reading passes the remembered blank-time switch: %s", async (_name, stored, expected) => {
  if (stored !== null) localStorage.setItem("scoresheet-copy-blank-times", stored);
  const openImportedGame = vi.fn(() => ({ kind: "committed" as const, id: "blank-tab-1" }));
  await renderPane({ hasConnection: true, openImportedGame, noticeAccepted: [CONNECTION.handle] });

  await addOnePhoto();
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });

  expect(mocks.buildScoresheetTree).toHaveBeenCalledWith(
    SAMPLE_GAME,
    expect.objectContaining({ copyBlankTimes: expected }),
  );
});

test("without a remembered pick a reading passes no time control", async () => {
  const openImportedGame = vi.fn(() => ({ kind: "committed" as const, id: "no-pick-tab-1" }));
  await renderPane({ hasConnection: true, openImportedGame, noticeAccepted: [CONNECTION.handle] });

  await addOnePhoto();
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });

  expect(mocks.buildScoresheetTree).toHaveBeenCalledWith(
    SAMPLE_GAME,
    expect.objectContaining({ fallbackTimeControl: undefined }),
  );
});

test("when storing photos fails after reading, opens tab without photoIds, keeps photos tab-scoped, and records store error", async () => {
  const onClose = vi.fn();
  const openImportedGame = vi.fn(() => ({ kind: "committed" as const, id: "fallback-tab-1" }));
  const store = await renderPane({
    hasConnection: true,
    onClose,
    openImportedGame,
    noticeAccepted: [CONNECTION.handle],
  });

  await addOnePhoto();
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);
  mocks.scoresheetStorePhotos.mockRejectedValueOnce(new CoachCommandError("photoStorage"));

  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });

  expect(mocks.buildScoresheetTree).toHaveBeenCalledWith(
    SAMPLE_GAME,
    expect.objectContaining({ photoIds: undefined }),
  );
  expect(openImportedGame).toHaveBeenCalledOnce();
  expect(getUnsavedScoresheetPhotos("fallback-tab-1")).toEqual([PHOTO_1]);
  expect(getScoresheetStoreError("fallback-tab-1")).toBe("photoStorage");
  expect(store.get(tabFamily("fallback-tab-1"))).toBe("photo");
  expect(onClose).toHaveBeenCalledOnce();
});

test("opening the game cannot be cancelled: a pending opener keeps Cancel and Read unavailable and still binds after unmount", async () => {
  const onClose = vi.fn();
  const onReadingChange = vi.fn();
  let resolveOpen!: (result: { kind: "committed"; id: string }) => void;
  const openImportedGame = vi.fn(
    () =>
      new Promise<{ kind: "committed"; id: string }>((resolve) => {
        resolveOpen = resolve;
      }),
  );
  const store = await renderPane({
    hasConnection: true,
    onClose,
    onReadingChange,
    openImportedGame,
    noticeAccepted: [CONNECTION.handle],
  });
  await addOnePhoto();
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);

  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  expect(openImportedGame).toHaveBeenCalledOnce();
  // The pane hands over a tab without an origin: the opener decides it.
  const [, handedTab] = openImportedGame.mock.calls[0] as unknown as [string, object];
  expect(handedTab).not.toHaveProperty("gameOrigin");

  const cancel = buttonByText("Common.Cancel");
  expect(cancel.disabled).toBe(true);
  await act(async () => {
    cancel.click();
  });
  // Still reading: no Read button, the dialog stays blocked, no second open.
  expect(host.querySelector("[data-scoresheet-reading]")).not.toBeNull();
  expect(() => buttonByText("Scoresheet.Read.Button")).toThrow("Button not found");
  expect(onReadingChange).not.toHaveBeenCalledWith(false);
  expect(openImportedGame).toHaveBeenCalledOnce();

  // The pane goes away while the opener is pending; the committed tab still gets its photos.
  await act(async () => root.unmount());
  await act(async () => {
    resolveOpen({ kind: "committed", id: "late-tab-1" });
    await Promise.resolve();
    await Promise.resolve();
  });
  const storedId = "1".repeat(64);
  expect(getCachedScoresheetPhoto(storedId)).toEqual({ status: "ok", dataUrl: PHOTO_1 });
  expect(getUnsavedScoresheetPhotos("late-tab-1")).toEqual([]);
  expect(store.get(tabFamily("late-tab-1"))).toBe("photo");
  expect(onClose).toHaveBeenCalledOnce();
  // afterEach unmounts again; give it a fresh root.
  root = createRoot(host);
});

test("a rejecting opener shows could-not-open and lets the user read again", async () => {
  const openImportedGame = vi.fn(() => Promise.reject(new Error("tab refused")));
  await renderPane({ hasConnection: true, openImportedGame, noticeAccepted: [CONNECTION.handle] });
  await addOnePhoto();
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  expect(host.querySelector("[data-scoresheet-read-error]")?.textContent).toBe(
    "Scoresheet.Read.CouldNotOpen",
  );
  expect(buttonByText("Scoresheet.Read.Button").disabled).toBe(false);
});

test("cancel, owner tab close, and unmount abort the read signal and a cancelled or superseded read shows nothing", async () => {
  const onReadingChange = vi.fn();
  const openImportedGame = vi.fn(() => ({ kind: "committed" as const, id: "review-tab-2" }));
  let capturedSignal: AbortSignal | undefined;
  let resolveFirst!: (g: ScoresheetGame) => void;
  mocks.scoresheetRead.mockImplementationOnce(
    (_input: unknown, opts: { signal: AbortSignal }) =>
      new Promise<ScoresheetGame>((resolve) => {
        capturedSignal = opts.signal;
        resolveFirst = resolve;
      }),
  );

  const store = await renderPane({
    hasConnection: true,
    ownerId: "owner-1",
    noticeAccepted: [CONNECTION.handle],
    openImportedGame,
    onReadingChange,
    tabs: [{ value: "owner-1", name: "New tab", type: "new", gameOrigin: { kind: "none" } }],
  });
  await addOnePhoto();

  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  const readingState = host.querySelector("[data-scoresheet-reading]");
  expect(readingState?.getAttribute("role")).toBe("status");
  expect(readingState?.textContent).toContain("Scoresheet.Read.TakesAMinute");
  // The progress button keeps a visible label beside its spinner and does nothing when clicked.
  const progressButton = buttonByText("Scoresheet.Read.Reading");
  expect(progressButton.querySelector("[data-mock-loader]")).not.toBeNull();
  expect(progressButton.getAttribute("aria-disabled")).toBe("true");
  expect(progressButton.getAttribute("aria-busy")).toBe("true");
  await act(async () => {
    progressButton.click();
  });
  expect(mocks.scoresheetRead).toHaveBeenCalledTimes(1);
  expect(onReadingChange).toHaveBeenCalledWith(true);

  // Cancel aborts signal, shows nothing and releases the dialog's mode cards.
  await act(async () => {
    buttonByText("Common.Cancel").click();
  });
  expect(capturedSignal?.aborted).toBe(true);
  expect(onReadingChange).toHaveBeenLastCalledWith(false);
  expect(host.querySelector("[data-scoresheet-read-error]")).toBeNull();

  // Start Read 2 while Read 1 is still pending (overlapping superseded read).
  let resolveSecond!: (g: ScoresheetGame) => void;
  mocks.scoresheetRead.mockImplementationOnce(
    () =>
      new Promise<ScoresheetGame>((resolve) => {
        resolveSecond = resolve;
      }),
  );
  onReadingChange.mockClear();
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  expect(onReadingChange).toHaveBeenCalledWith(true);
  expect(host.querySelector("[data-scoresheet-reading]")).not.toBeNull();

  // Read 1 settles late while Read 2 is active: Read 1's result is ignored and Read 2 stays pending.
  await act(async () => {
    resolveFirst(SAMPLE_GAME);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(openImportedGame).not.toHaveBeenCalled();
  expect(host.querySelector("[data-scoresheet-reading]")).not.toBeNull();
  expect(onReadingChange).not.toHaveBeenCalledWith(false);

  // Settle Read 2 cleanly before testing owner-tab close.
  await act(async () => {
    resolveSecond(SAMPLE_GAME);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(openImportedGame).toHaveBeenCalledTimes(1);
  // A finished reading releases the dialog's mode cards.
  expect(onReadingChange).toHaveBeenLastCalledWith(false);

  // Closing the owner tab aborts an in-flight read.
  let secondSignal: AbortSignal | undefined;
  mocks.scoresheetRead.mockImplementationOnce(
    (_input: unknown, opts: { signal: AbortSignal }) =>
      new Promise<ScoresheetGame>(() => {
        secondSignal = opts.signal;
      }),
  );
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  expect(secondSignal?.aborted).toBe(false);
  await act(async () => {
    store.set(tabsAtom, [
      { value: "other-tab", name: "Other", type: "new", gameOrigin: { kind: "none" } },
    ]);
  });
  expect(secondSignal?.aborted).toBe(true);

  // Unmount aborts an in-flight read as well.
  let thirdSignal: AbortSignal | undefined;
  mocks.scoresheetRead.mockImplementationOnce(
    (_input: unknown, opts: { signal: AbortSignal }) =>
      new Promise<ScoresheetGame>(() => {
        thirdSignal = opts.signal;
      }),
  );
  await act(async () => {
    buttonByText("Common.Cancel").click();
  });
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  expect(thirdSignal?.aborted).toBe(false);
  await act(async () => {
    root.unmount();
  });
  expect(thirdSignal?.aborted).toBe(true);
});

test("provider failure, parse mismatch, and non-committed tab result show the right message and keep photos", async () => {
  const onClose = vi.fn();
  const openImportedGame = vi.fn(() => ({ kind: "superseded" as const }));
  const onReadingChange = vi.fn();
  await renderPane({
    hasConnection: true,
    onClose,
    openImportedGame,
    onReadingChange,
    noticeAccepted: [CONNECTION.handle],
  });
  await addOnePhoto();

  // Provider error shows the feature's error message under the button; photos stay.
  mocks.scoresheetRead.mockRejectedValueOnce(new CoachCommandError("imagesUnsupported"));
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  expect(host.querySelector("[data-scoresheet-read-error]")?.textContent).toBe(
    "Coach.Error.ImagesUnsupported",
  );
  expect(host.querySelectorAll("img")).toHaveLength(1);
  // A failed reading releases the dialog's mode cards too.
  expect(onReadingChange).toHaveBeenLastCalledWith(false);

  // Parse/length mismatch shows pane's own "could not open" message, never a provider error.
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);
  mocks.buildScoresheetTree.mockRejectedValueOnce(new Error("Scoresheet move count mismatch"));
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  expect(host.querySelector("[data-scoresheet-read-error]")?.textContent).toBe(
    "Scoresheet.Read.CouldNotOpen",
  );
  expect(host.querySelectorAll("img")).toHaveLength(1);

  // Non-committed openImportedGame result shows "could not open", keeps photos, does not close.
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);
  mocks.buildScoresheetTree.mockResolvedValueOnce(defaultTree());
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  expect(host.querySelector("[data-scoresheet-read-error]")?.textContent).toBe(
    "Scoresheet.Read.CouldNotOpen",
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(host.querySelectorAll("img")).toHaveLength(1);
  // Build failure was logged via warnSafely.
  expect(mocks.warnSafely).toHaveBeenCalledWith(
    expect.stringContaining("Scoresheet tree build failed:"),
  );

  // Throwing during tab opening logs via warnSafely, shows "could not open", and keeps photos.
  mocks.warnSafely.mockClear();
  openImportedGame.mockImplementationOnce(() => {
    throw new Error("tab storage quota exceeded");
  });
  mocks.scoresheetRead.mockResolvedValueOnce(SAMPLE_GAME);
  mocks.buildScoresheetTree.mockResolvedValueOnce(defaultTree());
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  expect(host.querySelector("[data-scoresheet-read-error]")?.textContent).toBe(
    "Scoresheet.Read.CouldNotOpen",
  );
  expect(mocks.warnSafely).toHaveBeenCalledWith(
    expect.stringContaining("Scoresheet tab open failed:"),
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(host.querySelectorAll("img")).toHaveLength(1);
});

test("missing model or connection shows selection hint and disables Read game", async () => {
  mocks.modelSelection = {
    connection: CONNECTION,
    model: null,
    effort: null,
    hint: "Coach.Hint.ChooseModel",
    reconnect: undefined,
  };
  await renderPane({ hasConnection: true });
  await addOnePhoto();
  expect(host.querySelector("[data-scoresheet-selection-hint]")?.textContent).toBe(
    "Coach.Hint.ChooseModel",
  );
  expect(buttonByText("Scoresheet.Read.Button").disabled).toBe(true);

  mocks.modelSelection = {
    connection: null,
    model: null,
    effort: null,
    hint: "Coach.Hint.ChooseConnection",
    reconnect: undefined,
  };
  await renderPane({ hasConnection: true });
  await addOnePhoto();
  expect(host.querySelector("[data-scoresheet-selection-hint]")?.textContent).toBe(
    "Coach.Hint.ChooseConnection",
  );
  expect(buttonByText("Scoresheet.Read.Button").disabled).toBe(true);
  expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Common.Retry")).toBe(
    false,
  );
});

test("a failed model list offers Retry beside the hint, which reads the list again", async () => {
  const reconnect = vi.fn();
  mocks.modelSelection = {
    connection: CONNECTION,
    model: null,
    effort: null,
    hint: "Coach.Error.Storage",
    reconnect,
  };
  await renderPane({ hasConnection: true });
  await addOnePhoto();
  expect(host.querySelector("[data-scoresheet-selection-hint]")?.textContent).toBe(
    "Coach.Error.Storage",
  );
  await act(async () => buttonByText("Common.Retry").click());
  expect(reconnect).toHaveBeenCalledTimes(1);
});

test("Escape on the first-use notice closes only the notice and keeps the enclosing dialog and photos", async () => {
  const { AppModal } = await import("@/components/common/AppModal");
  const { dispatchEscape } = await import("@/tests/keyboard");
  const onOuterClose = vi.fn();
  const store = createStore();

  await act(async () => {
    root.render(
      <Provider store={store}>
        <PhotoDropRouterHost />
        <AppModal opened onClose={onOuterClose} title="Import">
          <ImportPhotoPane
            ownerId="owner-tab"
            onClose={onOuterClose}
            openImportedGame={vi.fn()}
            onReadingChange={vi.fn()}
          />
        </AppModal>
      </Provider>,
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  await addOnePhoto();
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
  });
  expect(host.querySelector('[data-testid="ai-notice-modal"]')).not.toBeNull();

  // First Escape closes only the notice; outer dialog stays open and photos remain.
  await act(async () => {
    dispatchEscape(document.body);
  });
  expect(host.querySelector('[data-testid="ai-notice-modal"]')).toBeNull();
  expect(onOuterClose).not.toHaveBeenCalled();
  expect(host.querySelectorAll("img")).toHaveLength(1);
});

test("while a read is pending, paste, drop events, and photo removal change nothing and call no intake command", async () => {
  await renderPane({
    hasConnection: true,
    noticeAccepted: [CONNECTION.handle],
  });

  // Fill all 4 photo slots so handlePastePhoto's own readingRef guard is exercised directly
  // (without it, handlePastePhoto would set an intake status before reaching runIntake).
  mocks.scoresheetPickPhotos.mockResolvedValueOnce({
    photos: [
      { dataUrl: PHOTO_1 },
      { dataUrl: PHOTO_2 },
      { dataUrl: PHOTO_3 },
      { dataUrl: PHOTO_4 },
    ],
    skipped: 0,
    failed: 0,
  });
  await act(async () => {
    buttonByText("Scoresheet.Intake.ChoosePhotos").click();
  });
  expect(host.querySelectorAll("img")).toHaveLength(4);
  expect(host.querySelector("[data-scoresheet-intake-status]")).toBeNull();
  // Before the read the open pane takes every drop.
  const anyDrop = { drop: "probe", position: { window: "main", x: 0, y: 0 } } as const;
  expect(photoDropConsumer(anyDrop, () => document.body)).not.toBeNull();

  // Start a read that stays pending, and fire a same-tick remove click before React commits
  // disabled={reading} so handleRemovePhoto's own readingRef guard is exercised directly.
  const removeBtn = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Scoresheet.Intake.RemovePhoto(number=1)"]',
  )!;
  mocks.scoresheetRead.mockImplementationOnce(() => new Promise<ScoresheetGame>(() => {}));
  await act(async () => {
    buttonByText("Scoresheet.Read.Button").click();
    removeBtn.click();
  });
  expect(host.querySelector("[data-scoresheet-reading]")).not.toBeNull();
  expect(host.querySelectorAll("img")).toHaveLength(4);
  expect(removeBtn.disabled).toBe(true);
  // While its read runs the pane takes no drop: one over a chat composer reaches the composer.
  expect(photoDropConsumer(anyDrop, () => document.body)).toBeNull();

  mocks.scoresheetPickPhotos.mockClear();
  mocks.scoresheetPastePhoto.mockClear();
  mocks.scoresheetTakeDroppedPhotos.mockClear();

  // 1. Ctrl+V paste while reading does nothing and sets no intake status.
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "v", ctrlKey: true, bubbles: true }));
    await Promise.resolve();
  });
  expect(mocks.scoresheetPastePhoto).not.toHaveBeenCalled();
  expect(host.querySelector("[data-scoresheet-intake-status]")).toBeNull();
  expect(host.querySelectorAll("img")).toHaveLength(4);

  // 2. Drop event while reading calls no intake command and changes nothing.
  const [listener] = [...mocks.dropListeners];
  await act(async () => {
    listener({ payload: { drop: "drop-during-read", position: { window: "main", x: 0, y: 0 } } });
    await Promise.resolve();
  });
  expect(mocks.scoresheetTakeDroppedPhotos).not.toHaveBeenCalled();
  expect(host.querySelector("[data-scoresheet-intake-status]")).toBeNull();
  expect(host.querySelectorAll("img")).toHaveLength(4);
  expect(mocks.scoresheetPickPhotos).not.toHaveBeenCalled();
});

test.each(Object.entries(catalogues))(
  "ships scoresheet intake, read, notice, and error copy in %s with fallback disabled",
  async (path, catalogue) => {
    const locale = path.split("/").at(-1)!.replace(".json", "");
    const i18n = createInstance();
    await i18n.init({
      lng: locale,
      fallbackLng: false,
      keySeparator: false,
      resources: { [locale]: catalogue },
    });
    const cases: readonly (readonly [string, Record<string, string | number> | undefined])[] = [
      ["Coach.Error.PhotoUnreadable", undefined],
      ["Coach.Error.ClipboardEmpty", undefined],
      ["Coach.Error.ImagesUnsupported", undefined],
      ["Coach.Error.ScoresheetUnreadable", undefined],
      ["Import.FromPhoto", undefined],
      ["Scoresheet.Error.Busy", undefined],
      ["Scoresheet.Error.LimitExceeded", undefined],
      ["Scoresheet.Error.Unavailable", undefined],
      ["Scoresheet.Error.InvalidInput", undefined],
      ["Scoresheet.LoadPhotoAgain", undefined],
      ["Scoresheet.Intake.NeedsConnection", undefined],
      ["Scoresheet.Intake.OpenAiSettings", undefined],
      ["Scoresheet.Intake.ChoosePhotos", undefined],
      ["Scoresheet.Intake.PasteFromClipboard", undefined],
      ["Scoresheet.Intake.DropHint", undefined],
      ["Scoresheet.Intake.RemovePhoto", { number: 1 }],
      ["Scoresheet.Intake.Skipped", { count: 1 }],
      ["Scoresheet.Intake.Skipped", { count: 3 }],
      ["Scoresheet.Intake.Failed", { count: 1 }],
      ["Scoresheet.Intake.Failed", { count: 2 }],
      ["Scoresheet.Read.Button", undefined],
      ["Scoresheet.Read.Reading", undefined],
      ["Scoresheet.Read.TakesAMinute", undefined],
      ["Scoresheet.Read.CouldNotOpen", undefined],
      ["Scoresheet.Notice.Title", undefined],
      ["Scoresheet.Notice.Body", { provider: "Local model" }],
      ["Scoresheet.Notice.Accept", undefined],
    ];
    for (const [key, opts] of cases) {
      const value = String(opts ? i18n.t(key, opts) : i18n.t(key));
      expect(value.trim()).toBeTruthy();
      expect(value).not.toBe(key);
    }
  },
);
