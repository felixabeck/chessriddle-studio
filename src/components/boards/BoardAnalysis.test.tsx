import { WorkspaceTabScope } from "@/state/tabScope";
import { act, useContext, useRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider as JotaiProvider, createStore as createJotaiStore, useAtomValue } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  BoardArrangementContext,
  type BoardArrangementContextValue,
} from "@/components/tabs/BoardTabLayout";
import {
  ALWAYS_PRESENT_PANEL_IDS,
  defaultBoardArrangement,
  engineAreaId,
  type EngineAreaId,
  type PanelAreaId,
} from "@/state/boardArrangement";
import { boardLayoutFamily } from "@/state/layoutStorage";
import { TreeStateContext, TreeStateProvider } from "@/components/common/TreeStateContext";
import {
  activeTabAtom,
  autoSaveAtom,
  closeWorkspaceTabAtom,
  currentTabAtom,
  boardTabsHiddenFamily,
  clockEntryFocusFamily,
  tabFamily,
  practiceMoveControllerFamily,
  reportModalOpenFamily,
  practiceStateFamily,
  tabsAtom,
  updateTabById,
  enginesAtom,
  engineMovesFamily,
  engineTerminalFamily,
  engineRetryFamily,
  threatFamily,
  tabEngineSettingsFamily,
  tabPreparationViewFamily,
} from "@/state/atoms";
import { displayEngine, displayLines } from "@/tests/engineDisplay";
import { focusedDialogButton, press, pressShortcut } from "@/tests/keyboard";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { analysisSearch } from "@/utils/analysisSearch";
import { AnalysisLineMemory } from "@/utils/analysisLineMemory";
import { engineIdentity, engineLineContext } from "../panels/analysis/analysisLineContext";
import type { Engine } from "@/utils/engines";
import { keyMapAtom } from "@/state/keybinds";
import { getFileFreshness, removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import { closeTreeStore, createTreeStore, type TreeStore } from "@/state/store/tree";
import { tabStorage, TabStorageRepository } from "@/state/store/tabStorage";
import { deserializeStorageValue } from "@/state/store/debouncedStorage";
import { WORKSPACE_STORAGE_KEY } from "@/state/workspace";
import type { Tab } from "@/state/workspaceTypes";
import { defaultPGN } from "@/utils/chess";
import { defaultTree } from "@/utils/treeReducer";
import {
  AddGameContext,
  getAddGameLease,
  getTabTreeKey,
  isFileBackedTab,
  replaceFileGame,
  serializeStoreTree,
  saveToFile,
} from "@/utils/tabs";
import * as tabs from "@/utils/tabs";
import { useFocusedFieldCommit } from "@/hooks/useFocusedFieldCommit";
import { useHotkeyList } from "@/hooks/useHotkeys";
import { matchesHotkey } from "@/utils/hotkeys";
import { MantineProvider } from "@mantine/core";
import BoardAnalysis, { scoresheetPhotoPanelLoader } from "./BoardAnalysis";
import { useFileChapterSwitch, type SwitchFileChapter } from "./gameSwitchContext";
import { requestBoardCommand } from "./boardCommands";
import type Board from "./Board";
import { normalizeError, type AppError } from "@/platform/errors";
import FileFreshnessGate from "@/components/tabs/FileFreshnessGate";
import i18n, { initializeI18n } from "@/i18n";

// Mantine layout controls measure their containers with ResizeObserver.
installResizeObserverStub();

const mocks = vi.hoisted(() => ({
  notifyUnlessCancelled: vi.fn(),
  moveToSecondWindow: vi.fn(async () => true),
  writeGame: vi.fn(),
  countPgnGames: vi.fn(),
  parsePGN: vi.fn(),
  parsePGNWithLossReport: vi.fn(),
  issuePgnWorkspace: vi.fn(),
  issuePgnExportDestination: vi.fn(),
  readGame: vi.fn(),
  writeDbGame: vi.fn(),
  insertDbGame: vi.fn(),
  collectionForDatabase: vi.fn(),
  coachAvailable: vi.fn(),
  showNotification: vi.fn(),
  // A destination argument stays visible, so a label that names it can be checked.
  translate: (key: string, options?: { target?: string }) =>
    options?.target === undefined ? key : `${key}(${options.target})`,
  printGame: undefined as import("./print/PrintGame").PrintGameProps | undefined,
  platformName: "linux" as "linux" | "macos",
  boardControls: undefined as
    | {
        saveFile?: () => void;
        onPrint?: () => void;
        onApplyLayout?: (layoutId: string) => void;
        onSaveLayoutAs?: () => void;
        onManageLayouts?: () => void;
        onShowTabs?: () => void;
        onSavePositionToNotebook?: () => void;
      }
    | undefined,
  addGameActivation: undefined as (() => void) | undefined,
  notationChapterSwitch: undefined as SwitchFileChapter | null | undefined,
  requestFilePositionIndex: vi.fn(),
  releaseFilePositionIndex: vi.fn(),
  realTabs: false,
  realBoardControls: false,
  compactPanels: false,
  gameNameModal: undefined as
    | React.ComponentProps<typeof import("./GameNameModal").default>
    | undefined,
  savePositionModal: undefined as
    | React.ComponentProps<typeof import("./SavePositionToNotebookModal").default>
    | undefined,
  editingMode: false,
  toggleEditingMode: vi.fn(),
}));

vi.mock("@/hooks/useScaledMaxWidth", () => ({ useScaledMaxWidth: () => mocks.compactPanels }));

vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: mocks.translate }),
}));

vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.showNotification } }));

vi.mock("@mantine/hooks", async (importOriginal) => ({
  useMergedRef: (await importOriginal<typeof import("@mantine/hooks")>()).useMergedRef,
  setFocusDocument: () => undefined,
  useElementSize: () => ({ ref: { current: null }, width: 0, height: 0 }),
  useToggle: () => [mocks.editingMode, mocks.toggleEditingMode],
}));

vi.mock("@/hooks/useHotkeys", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/useHotkeys")>()),
  useHotkeyList: vi.fn(),
}));

vi.mock("@mantine/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mantine/core")>();
  const passthrough = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  // The Stack stand-in keeps data attributes: the pinned panes are found by them.
  const stack = ({ children, ...props }: { children?: ReactNode } & Record<string, unknown>) => (
    <div
      {...Object.fromEntries(
        Object.entries(props).filter(([name]) => name.startsWith("data-") || name === "role"),
      )}
    >
      {children}
    </div>
  );
  const Tabs = Object.assign(
    (props: React.ComponentProps<typeof actual.Tabs>) =>
      mocks.realTabs ? <actual.Tabs {...props} /> : passthrough(props),
    {
      List: (props: React.ComponentProps<typeof actual.Tabs.List>) =>
        mocks.realTabs ? <actual.Tabs.List {...props} /> : passthrough(props),
      Panel: (props: React.ComponentProps<typeof actual.Tabs.Panel>) =>
        mocks.realTabs ? <actual.Tabs.Panel {...props} /> : passthrough(props),
      Tab: (props: React.ComponentProps<typeof actual.Tabs.Tab>) =>
        mocks.realTabs ? <actual.Tabs.Tab {...props} /> : passthrough(props),
    },
  );
  const Menu = Object.assign(
    ({ children }: { children?: ReactNode }) => <div data-testid="mock-menu">{children}</div>,
    {
      Target: ({ children }: { children?: ReactNode }) => <>{children}</>,
      Dropdown: ({ children }: { children?: ReactNode }) => <div role="menu">{children}</div>,
      Divider: () => <hr />,
      Label: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
      Item: ({
        children,
        onClick,
      }: {
        children?: ReactNode;
        onClick?: () => void;
        leftSection?: ReactNode;
      }) => (
        <button type="button" role="menuitem" onClick={onClick}>
          {children}
        </button>
      ),
    },
  );
  return {
    MantineProvider: actual.MantineProvider,
    MantineThemeProvider: actual.MantineThemeProvider,
    useMantineTheme: actual.useMantineTheme,
    ActionIcon: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
      <button type="button" {...props}>
        {children}
      </button>
    ),
    Menu,
    Tooltip: ({ children }: { children?: ReactNode }) => <>{children}</>,
    Paper: ({
      children,
      onScroll,
      ...props
    }: {
      children?: ReactNode;
      onScroll?: React.UIEventHandler<HTMLDivElement>;
    } & Record<string, unknown>) => (
      <div
        onScroll={onScroll}
        {...Object.fromEntries(
          Object.entries(props).filter(([name]) => name.startsWith("data-") || name === "role"),
        )}
      >
        {children}
      </div>
    ),
    // The Portal stand-in names its destination element's area so panel areas can be asserted.
    Portal: ({ children, target }: { children?: ReactNode; target?: HTMLElement | string }) => (
      <div
        data-portal-target={
          typeof target === "string" ? target : (target?.dataset.boardArea ?? target?.id)
        }
      >
        {children}
      </div>
    ),
    Stack: stack,
    Tabs,
    Button: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
      <button {...props}>{children}</button>
    ),
    Group: ({
      children,
      onPointerDown,
      onClickCapture,
    }: {
      children?: ReactNode;
      onPointerDown?: React.PointerEventHandler<HTMLDivElement>;
      onClickCapture?: React.MouseEventHandler<HTMLDivElement>;
    }) => (
      <div onPointerDown={onPointerDown} onClickCapture={onClickCapture}>
        {children}
      </div>
    ),
    Loader: () => <span>loader</span>,
    Text: passthrough,
    Center: stack,
    VisuallyHidden: passthrough,
    Alert: ({ children, role }: { children?: ReactNode; role?: string }) => (
      <div role={role}>{children}</div>
    ),
    Badge: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
    Modal: ({
      opened,
      title,
      children,
      onClose,
    }: {
      opened: boolean;
      title?: string;
      children?: ReactNode;
      onClose?: () => void;
    }) =>
      opened ? (
        <div role="dialog" aria-label={title}>
          <h2>{title}</h2>
          <button type="button" aria-label="close-modal" onClick={onClose}>
            close
          </button>
          {children}
        </div>
      ) : null,
    TextInput: ({
      label,
      value,
      onChange,
      placeholder,
      "aria-label": ariaLabel,
    }: {
      label?: string;
      value?: string;
      onChange?: React.ChangeEventHandler<HTMLInputElement>;
      placeholder?: string;
      "aria-label"?: string;
    }) => (
      <input
        aria-label={ariaLabel ?? label}
        placeholder={placeholder}
        value={value}
        onChange={onChange}
      />
    ),
  };
});

vi.mock("lucide-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react")>()),
  Database: () => null,
  Tags: () => <svg data-icon="Tags" />,
  NotebookPen: () => null,
  Dumbbell: () => <svg data-icon="Dumbbell" />,
  ScanSearch: () => null,
  MessagesSquare: () => null,
}));

vi.mock("@/components/files/notifyError", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/files/notifyError")>()),
  notifyUnlessCancelled: mocks.notifyUnlessCancelled,
}));

vi.mock("@/secondWindow/load", () => ({
  loadSecondWindow: async () => ({ moveToSecondWindow: mocks.moveToSecondWindow }),
}));

vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

vi.mock("@/platform/native", () => ({
  platform: () => mocks.platformName,
  error: vi.fn(),
  warn: vi.fn(async () => undefined),
  info: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
}));

vi.mock("@/platform/tauri", async () => {
  const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      countPgnGames: mocks.countPgnGames,
      writeGame: mocks.writeGame,
      issuePgnWorkspace: mocks.issuePgnWorkspace,
      issuePgnExportDestination: mocks.issuePgnExportDestination,
      readGame: mocks.readGame,
      writeDbGame: mocks.writeDbGame,
      insertDbGame: mocks.insertDbGame,
      collectionForDatabase: mocks.collectionForDatabase,
      coachAvailable: mocks.coachAvailable,
      reconcileEngineAttachments: vi.fn().mockResolvedValue(undefined),
    },
  };
});

vi.mock("@/utils/chess", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/chess")>()),
  parsePGN: mocks.parsePGN,
  parsePGNWithLossReport: mocks.parsePGNWithLossReport,
}));

vi.mock("@/components/tabs/ConfirmChangesModal", () => ({
  default: ({
    pendingClose,
    onCancel,
    onSaved,
  }: {
    pendingClose: { intent: string } | null;
    onCancel: () => void;
    onSaved: () => void;
  }) => {
    const saved = useRef(onSaved);
    if (!pendingClose) saved.current = onSaved;
    return pendingClose ? (
      <div role="dialog" data-intent={pendingClose.intent}>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" onClick={saved.current}>
          Save and add game
        </button>
      </div>
    ) : null;
  },
}));

vi.mock("../panels/info/InfoPanel", () => ({
  default: ({ addGame }: { addGame?: () => void }) => {
    mocks.addGameActivation = addGame;
    return (
      <button type="button" data-testid="add-game" onClick={addGame}>
        Add game
      </button>
    );
  },
}));

vi.mock("../common/GameNotation", () => ({
  default: ({
    arrange,
    headerActions,
    notice,
    markOpenVariations,
  }: {
    arrange?: {
      onDragStart: React.PointerEventHandler<HTMLElement>;
      onSuppressClick: React.MouseEventHandler;
      onStartPlacing: () => void;
    };
    headerActions?: ReactNode;
    notice?: ReactNode;
    markOpenVariations?: boolean;
  }) => {
    mocks.notationChapterSwitch = useFileChapterSwitch();
    return (
      <span data-game-notation data-mark-open-variations={markOpenVariations ? "true" : "false"}>
        {arrange && (
          <button
            type="button"
            data-arrange-grip="bottomRight"
            onPointerDown={arrange.onDragStart}
            onClickCapture={arrange.onSuppressClick}
            onClick={arrange.onStartPlacing}
          >
            grip
          </button>
        )}
        {headerActions}
        {notice}
      </span>
    );
  },
}));
vi.mock("../common/MoveControls", () => ({ default: () => <span data-move-controls /> }));
vi.mock("../panels/analysis/AnalysisPanel", () => ({ default: () => null }));
vi.mock("../panels/analysis/ReportPanel", () => ({
  default: () => <div data-testid="report-panel" />,
}));
vi.mock("../panels/analysis/StoredReviewLoader", () => ({
  StoredReviewLoader: () => <span data-stored-review-loader />,
}));
vi.mock("../panels/analysis/BestMoves", () => ({
  default: ({
    engine,
    mode,
    moves,
    onReturn,
    onStartPlacing,
  }: {
    engine: Engine;
    mode?: string;
    moves?: string[];
    onReturn?: () => void;
    onStartPlacing?: () => void;
  }) => (
    <div
      data-testid="mock-engine-card"
      data-engine-id={engine.id}
      data-mode={mode}
      data-moves={moves?.join(",")}
    >
      <button type="button" data-arrange-grip={engineAreaId(engine.id)} onClick={onStartPlacing}>
        grip
      </button>
      <span>{engine.name}</span>
      {mode === "window" && onReturn && (
        <button type="button" aria-label="Board.Area.ReturnToEngines" onClick={onReturn}>
          close
        </button>
      )}
    </div>
  ),
}));
vi.mock("../panels/annotation/AnnotationPanel", () => ({ default: () => null }));
vi.mock("../panels/coach/BoardCoachPanel", () => ({
  default: () => <div data-testid="coach-panel" />,
}));
vi.mock("../panels/scoresheet/ScoresheetPhotoPanel", () => ({
  default: () => <div data-testid="scoresheet-photo-panel" />,
}));
vi.mock("../panels/database/DatabasePanel", () => ({
  default: () => <span data-testid="database-panel" />,
}));
vi.mock("../panels/practice/PracticePanel", () => ({ default: () => null }));
vi.mock("../panels/practice/RepertoireInfo", () => ({ default: () => null }));
const board = vi.hoisted(() =>
  vi.fn((props: React.ComponentProps<typeof Board>) => <>{props.actions}</>),
);
vi.mock("./Board", () => ({ default: board }));
vi.mock("./print/PrintGameLoader", () => ({
  PrintGameLoader: (props: import("./print/PrintGame").PrintGameProps) => {
    mocks.printGame = props;
    return null;
  },
}));
vi.mock("./BoardControls", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./BoardControls")>();
  return {
    default: (props: React.ComponentProps<typeof actual.default>) => {
      mocks.boardControls = props;
      return mocks.realBoardControls ? <actual.default {...props} /> : null;
    },
  };
});
vi.mock("./GameNameModal", () => ({
  default: (props: React.ComponentProps<typeof import("./GameNameModal").default>) => {
    mocks.gameNameModal = props;
    return <div role="dialog" data-game-name-modal={props.title} />;
  },
}));
vi.mock("./SavePositionToNotebookModal", () => ({
  default: (
    props: React.ComponentProps<typeof import("./SavePositionToNotebookModal").default>,
  ) => {
    mocks.savePositionModal = props;
    return <div data-testid="save-position-to-notebook-modal" />;
  },
}));
vi.mock("./EditingCard", () => ({ default: () => null }));
vi.mock("./SaveToTargetModal", () => ({ default: () => null }));
vi.mock("@/components/tabs/TabCommands", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/tabs/TabCommands")>()),
  useTabCommands: () => ({ newAnalysis: () => undefined }),
}));
vi.mock("@/state/filePositionIndex", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/filePositionIndex")>()),
  requestFilePositionIndex: (...args: unknown[]) => mocks.requestFilePositionIndex(...args),
}));

vi.mock("./EvalListener", () => ({ default: () => null }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const hotkeys = vi.mocked(useHotkeyList);

function expectNotification(error: AppError, shown = error.message) {
  expect(mocks.showNotification).toHaveBeenCalledWith({
    color: "danger",
    title: "Common.Error",
    message: shown,
  });
  expect(
    mocks.notifyUnlessCancelled.mock.calls.map(([, cause]) => normalizeError(cause)),
  ).toContainEqual(error);
}

// Keep the earlier standalone board witnesses, sourcing their callback from the real gate.
// The composed witnesses below additionally exercise the production withholding boundary.
function CaptureAction({
  action,
}: {
  action: React.RefObject<React.ContextType<typeof AddGameContext>>;
}) {
  action.current = useContext(AddGameContext);
  return null;
}

function RetainedBoardHarness() {
  const tab = useAtomValue(currentTabAtom);
  const action = useRef<React.ContextType<typeof AddGameContext>>(null);
  return (
    <>
      {tab && (
        <FileFreshnessGate tab={tab} closeTab={() => undefined}>
          <CaptureAction action={action} />
        </FileFreshnessGate>
      )}
      <WorkspaceTabScope tabId="11111111-1111-4111-8111-111111111111">
        <AddGameContext.Provider value={(owner) => action.current?.(owner) ?? Promise.resolve()}>
          <BoardAnalysis />
        </AddGameContext.Provider>
      </WorkspaceTabScope>
    </>
  );
}

function ComposedBoardHarness() {
  const tab = useAtomValue(currentTabAtom);
  if (!tab || tab.type !== "analysis") return <div data-testid="away">away</div>;
  return (
    <WorkspaceTabScope tabId={tab.value}>
      <TreeStateProvider key={tab.value} id={tab.value} treeKey={getTabTreeKey(tab)}>
        <FileFreshnessGate tab={tab} closeTab={() => undefined}>
          <BoardAnalysis />
        </FileFreshnessGate>
      </TreeStateProvider>
    </WorkspaceTabScope>
  );
}

describe("BoardAnalysis", () => {
  const tabId = "11111111-1111-4111-8111-111111111111";
  const fileHandle = { id: { id: "workspace-token" }, kind: "fileWorkspace" } as const;
  const tab: Tab = {
    name: "Games",
    value: tabId,
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: 1,
      file: {
        type: "file",
        handle: fileHandle,
        name: "games.pgn",
        numGames: 3,
        metadata: { type: "game", tags: [] },
        lastModified: 1,
      },
    },
  };

  let container: HTMLDivElement;
  let root: Root;
  let jotaiStore: ReturnType<typeof createJotaiStore>;
  let treeStore: TreeStore;
  let reset: ReturnType<typeof vi.fn>;

  beforeEach(async ({ task }) => {
    board.mockClear();
    hotkeys.mockClear();
    mocks.gameNameModal = undefined;
    mocks.savePositionModal = undefined;
    mocks.editingMode = false;
    mocks.toggleEditingMode.mockReset();
    mocks.notationChapterSwitch = undefined;
    mocks.releaseFilePositionIndex.mockReset();
    mocks.requestFilePositionIndex.mockReset().mockImplementation(() => ({
      release: mocks.releaseFilePositionIndex,
      finished: Promise.resolve("built" as const),
    }));
    mocks.realTabs = false;
    mocks.realBoardControls = false;
    mocks.compactPanels = false;
    sessionStorage.clear();
    localStorage.clear();
    mocks.notifyUnlessCancelled.mockReset();
    const actualNotify = await vi.importActual<typeof import("@/components/files/notifyError")>(
      "@/components/files/notifyError",
    );
    mocks.notifyUnlessCancelled.mockImplementation(actualNotify.notifyUnlessCancelled);
    mocks.showNotification.mockReset();
    // The board is rendered below, and a build's Coach switch is read once: the Coach tests
    // name the build they need.
    mocks.coachAvailable.mockReset().mockResolvedValue(task.name.includes("(available: true)"));
    mocks.countPgnGames.mockReset().mockResolvedValue(4);
    mocks.parsePGNWithLossReport.mockReset().mockResolvedValue({ tree: defaultTree(), losses: [] });
    // Save validation reads settle. Gate reconciliation stays pending until cancellation.
    mocks.readGame.mockReset().mockImplementation((_handle, _page, options) =>
      !options?.signal
        ? Promise.resolve({
            pgn: defaultPGN(),
            stamp: treeStore.getState().sourceStamp,
            present: true,
          })
        : new Promise((_resolve, reject) => {
            options?.signal.addEventListener(
              "abort",
              () => reject({ category: "cancellation", message: "Cancellation" }),
              { once: true },
            );
          }),
    );
    mocks.writeGame
      .mockReset()
      .mockResolvedValue({ stamp: "b".repeat(64), revision: "new-revision" });
    mocks.parsePGN.mockReset().mockImplementation(async () => {
      const tree = defaultTree();
      tree.headers.event = "?";
      tree.headers.site = "?";
      tree.headers.date = "????.??.??";
      tree.headers.round = "?";
      tree.headers.white = "?";
      tree.headers.black = "?";
      tree.headers.start = [];
      tree.headers.orientation = "white";
      return tree;
    });
    removeFileFreshness(tabId);
    setFileFreshness(tabId, "verified", { verifiedRevision: "original-revision" });

    jotaiStore = createJotaiStore();
    jotaiStore.set(tabsAtom, [tab], tabId);
    jotaiStore.set(activeTabAtom, tabId);
    jotaiStore.set(autoSaveAtom, false);

    const initialTree = defaultTree();
    initialTree.headers.event = "Keep this tree";
    initialTree.sourceStamp = "a".repeat(64);
    initialTree.dirty = true;
    reset = vi.fn();
    tabStorage.seed(tabId, initialTree);
    treeStore = createTreeStore(tabId);
    reset = vi.spyOn(treeStore.getState(), "reset");

    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    await act(async () => {
      root.render(
        <JotaiProvider store={jotaiStore}>
          <TreeStateContext.Provider value={treeStore}>
            <RetainedBoardHarness />
          </TreeStateContext.Provider>
        </JotaiProvider>,
      );
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    removeFileFreshness(tabId);
    tabStorage.flush();
    closeTreeStore(tabId);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  test("mounts the save-position modal for one opening, with the tab's game origin", async () => {
    const modal = () => container.querySelector('[data-testid="save-position-to-notebook-modal"]');
    expect(modal()).toBeNull();
    await act(async () => {
      mocks.boardControls?.onSavePositionToNotebook?.();
    });
    await vi.waitFor(() => expect(modal()).not.toBeNull());
    expect(mocks.savePositionModal?.gameOrigin).toEqual(tab.gameOrigin);
    await act(async () => mocks.savePositionModal?.onClose());
    expect(modal()).toBeNull();
  });

  test.each(["repertoire", "game"] as const)(
    "passes the %s file type to Board, and marks open variations and opens no stored review in a repertoire only",
    async (type) => {
      await act(async () =>
        jotaiStore.set(tabsAtom, (tabs) =>
          tabs.map((current) =>
            current.value === tabId && current.gameOrigin.kind === "file"
              ? {
                  ...current,
                  gameOrigin: {
                    ...current.gameOrigin,
                    file: {
                      ...current.gameOrigin.file,
                      metadata: { ...current.gameOrigin.file.metadata, type },
                    },
                  },
                }
              : current,
          ),
        ),
      );
      expect(board).toHaveBeenCalled();
      expect(board.mock.lastCall?.[0].repertoire).toBe(type === "repertoire");
      const notation = document.querySelector("[data-game-notation]");
      expect(notation?.getAttribute("data-mark-open-variations")).toBe(
        String(type === "repertoire"),
      );
      expect(document.querySelector("[data-stored-review-loader]") === null).toBe(
        type === "repertoire",
      );
    },
  );

  test("BoardAnalysis provides the chapter switcher to notation while a non-Info side panel is active", async () => {
    mocks.realTabs = true;
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    await act(async () => {
      jotaiStore.set(tabFamily(tabId), "analysis");
      root.render(
        <MantineProvider>
          <JotaiProvider store={jotaiStore}>
            <TreeStateContext.Provider value={treeStore}>
              <RetainedBoardHarness />
            </TreeStateContext.Provider>
          </JotaiProvider>
        </MantineProvider>,
      );
    });
    expect(container.querySelector('[data-testid="add-game"]')).toBeNull();
    expect(container.querySelector("[data-game-notation]")).not.toBeNull();
    expect(typeof mocks.notationChapterSwitch).toBe("function");
  });

  async function renderWithArrangement(
    shownPanelAreas: readonly PanelAreaId[],
    returnPanel: (panel: PanelAreaId) => void = vi.fn(),
    overrides: Partial<BoardArrangementContextValue> = {},
  ) {
    mocks.realTabs = true;
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    const shownSet = new Set(shownPanelAreas);
    let registeredReturnListener: ((panel: PanelAreaId) => void) | null = null;
    const wrappedReturnPanel = (panel: PanelAreaId) => {
      registeredReturnListener?.(panel);
      returnPanel(panel);
    };
    const areaTargets = new Map<string, HTMLDivElement>();
    const getAreaTarget = (area: string) => {
      let el = areaTargets.get(area);
      if (!el) {
        el = document.createElement("div");
        el.dataset.boardArea = area;
        areaTargets.set(area, el);
      }
      return el;
    };
    const ctx: BoardArrangementContextValue = {
      shownPanelAreas: shownSet,
      shownEngineAreas: new Set<EngineAreaId>(),
      windowAreas: new Set(),
      returnFromWindow: vi.fn(async () => undefined),
      keepNotationHere: vi.fn(),
      getAreaTarget,
      arrangingAvailable: true,
      canTakeOut: (panel) => {
        if (shownSet.has(panel)) return false;
        const next = new Set([...shownSet, panel]);
        return ALWAYS_PRESENT_PANEL_IDS.some((id) => !next.has(id));
      },
      canTakeOutEngine: () => true,
      returnPanel: wrappedReturnPanel,
      returnEngine: vi.fn(),
      switchEngine: vi.fn(),
      registerReturnListener: vi.fn((listener) => {
        registeredReturnListener = listener;
      }),
      beginDrag: vi.fn(),
      consumeSuppressedClick: vi.fn(),
      startPlacing: vi.fn(),
      tabsHidden: false,
      setTabsHidden: vi.fn(),
      ...overrides,
    };
    await act(async () => {
      root.render(
        <MantineProvider>
          <JotaiProvider store={jotaiStore}>
            <TreeStateContext.Provider value={treeStore}>
              <BoardArrangementContext.Provider value={ctx}>
                <RetainedBoardHarness />
              </BoardArrangementContext.Provider>
            </TreeStateContext.Provider>
          </JotaiProvider>
        </MantineProvider>,
      );
    });
    return {
      returnPanel,
      ctx,
      triggerReturn: (panel: PanelAreaId) => wrappedReturnPanel(panel),
    };
  }

  test("a detached panel area renders once in its own portal with header and Return button, leaves the tab strip, and falls back to Annotate", async () => {
    const returnPanel = vi.fn();
    jotaiStore.set(tabFamily(tabId), "database");
    await renderWithArrangement([], returnPanel);

    const panels = () => [...container.querySelectorAll('[data-testid="database-panel"]')];
    const headings = () =>
      Array.from(container.querySelectorAll('[role="tab"]'), (heading) => heading.textContent);
    const selected = () =>
      container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
    const hotkeyFor = async (keys: string) => {
      const binding = hotkeys.mock.calls
        .flatMap(([bindings]) => bindings)
        .findLast(([bound]) => bound === keys)!;
      await act(async () => binding[1](new KeyboardEvent("keydown", { cancelable: true })));
    };

    // In the strip: one panel inside the tabpanel.
    expect(panels()).toHaveLength(1);
    expect(panels()[0].closest('[role="tabpanel"]')).not.toBeNull();
    expect(selected()).toBe("Board.Tabs.Database");

    // Shown as an area: mounted once in its target element, removed from the strip, stored choice untouched.
    await renderWithArrangement(["database"], returnPanel);
    expect(panels()).toHaveLength(1);
    expect(panels()[0].closest('[role="tabpanel"]')).toBeNull();
    const area = container.querySelector(
      '[data-portal-target="database"] [data-panel-area="database"]',
    )!;
    expect(area).not.toBeNull();
    expect(area.textContent).toContain("Board.Tabs.Database");
    expect(headings()).toEqual([
      "Board.Tabs.Analysis",
      "Board.Analysis.Report",
      "Board.Tabs.Annotate",
      "Board.Tabs.Info",
    ]);
    expect(selected()).toBe("Board.Tabs.Annotate");
    expect(jotaiStore.get(tabFamily(tabId))).toBe("database");

    // Hotkey for a detached panel does nothing.
    await act(async () => jotaiStore.set(tabFamily(tabId), "info"));
    await hotkeyFor(jotaiStore.get(keyMapAtom).DATABASE_TAB.keys);
    expect(jotaiStore.get(tabFamily(tabId))).toBe("info");

    // Clicking Return selects the panel in the strip and asks the layout to return it.
    const returnButton = area.querySelector<HTMLButtonElement>(
      'button[aria-label="Board.Area.ReturnToTabs"]',
    )!;
    await act(async () => returnButton.click());
    expect(returnPanel).toHaveBeenCalledExactlyOnceWith("database");
    expect(jotaiStore.get(tabFamily(tabId))).toBe("database");
  });

  test("ANALYSIS_TAB and COACH_TAB hotkeys do nothing while those panels are areas (available: true)", async () => {
    await renderWithArrangement(["analysis", "coach"]);
    await act(async () => {});
    await act(async () => jotaiStore.set(tabFamily(tabId), "info"));

    const fireHotkey = async (keys: string) => {
      const binding = hotkeys.mock.calls
        .flatMap(([bindings]) => bindings)
        .findLast(([bound]) => bound === keys)!;
      await act(async () => binding[1](new KeyboardEvent("keydown", { cancelable: true })));
    };

    await fireHotkey(jotaiStore.get(keyMapAtom).ANALYSIS_TAB.keys);
    expect(jotaiStore.get(tabFamily(tabId))).toBe("info");

    await fireHotkey(jotaiStore.get(keyMapAtom).COACH_TAB.keys);
    expect(jotaiStore.get(tabFamily(tabId))).toBe("info");
  });

  test("report hotkey with Report as its own area opens the modal without moving the strip selection or showing hidden tabs", async () => {
    await act(async () => {
      treeStore.setState({ root: defaultTree().root, position: [], dirty: false });
      treeStore.getState().makeMove({ payload: "e4" });
      jotaiStore.set(tabFamily(tabId), "info");
      jotaiStore.set(boardLayoutFamily("game"), (prev) => ({ ...prev, tabsHidden: true }));
      jotaiStore.set(reportModalOpenFamily(tabId), false);
    });
    await renderWithArrangement(["report"], vi.fn(), { tabsHidden: true });

    const keys = jotaiStore.get(keyMapAtom).GENERATE_REPORT.keys;
    const binding = hotkeys.mock.calls
      .flatMap(([bindings]) => bindings)
      .findLast(([bound]) => bound === keys)!;
    await act(async () => binding[1](new KeyboardEvent("keydown", { cancelable: true })));

    expect(jotaiStore.get(tabFamily(tabId))).toBe("info");
    expect(jotaiStore.get(boardLayoutFamily("game")).tabsHidden).toBe(true);
    expect(jotaiStore.get(reportModalOpenFamily(tabId))).toBe(true);
  });

  test("on a repertoire tab with Annotate taken out, fallback skips Practice and keeps training mode off; training mode works with other panels taken out", async () => {
    const practiceController = { canMove: true, submitMove: vi.fn() };
    await act(async () => {
      jotaiStore.set(tabsAtom, (tabs) =>
        tabs.map((current) =>
          current.value === tabId && current.gameOrigin.kind === "file"
            ? {
                ...current,
                gameOrigin: {
                  ...current.gameOrigin,
                  file: {
                    ...current.gameOrigin.file,
                    metadata: { ...current.gameOrigin.file.metadata, type: "repertoire" },
                  },
                },
              }
            : current,
        ),
      );
      jotaiStore.set(practiceMoveControllerFamily(tabId), practiceController);
      jotaiStore.set(tabFamily(tabId), "annotate");
    });
    await renderWithArrangement(["annotate"]);

    const selected = () =>
      container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
    // The fallback is the board's first strip tab other than Practice: its Repertoire panel.
    expect(selected()).toBe("Board.Tabs.Repertoire");
    expect(jotaiStore.get(tabFamily(tabId))).toBe("annotate");
    expect(board.mock.lastCall?.[0].practiceMove).toBeUndefined();

    // Selecting Practice explicitly still enters training mode even when Database is an area.
    await act(async () => jotaiStore.set(tabFamily(tabId), "practice"));
    await renderWithArrangement(["database"]);
    expect(selected()).toBe("Board.Tabs.Practice");
    expect(board.mock.lastCall?.[0].practiceMove).toBe(practiceController);

    // The Repertoire panel taken out leaves the strip; training follows the strip tab alone.
    await renderWithArrangement(["repertoire"]);
    const headings = Array.from(container.querySelectorAll('[role="tab"]')).map(
      (heading) => heading.textContent,
    );
    expect(headings).not.toContain("Board.Tabs.Repertoire");
    expect(headings[0]).toBe("Board.Tabs.Practice");
    expect(board.mock.lastCall?.[0].practiceMove).toBe(practiceController);
    await act(async () => jotaiStore.set(tabFamily(tabId), "info"));
    expect(board.mock.lastCall?.[0].practiceMove).toBeUndefined();
  });

  describe("a board clock double-click", () => {
    const doubleClickClock = async (color: "white" | "black") => {
      const onClockDoubleClick = board.mock.lastCall?.[0].onClockDoubleClick;
      expect(onClockDoubleClick).toBeTypeOf("function");
      await act(async () => onClockDoubleClick!(color));
    };
    const playE4E5 = async () => {
      await act(async () => {
        treeStore.getState().makeMove({ payload: "e4" });
        treeStore.getState().makeMove({ payload: "e5" });
      });
    };

    test("goes to the side's last move, selects Annotate in the strip and asks for its clock field", async () => {
      await playE4E5();
      jotaiStore.set(tabFamily(tabId), "info");
      await renderWithArrangement([]);

      // White is to move after 1. e4 e5: its clock shows the time of 1. e4.
      await doubleClickClock("white");
      expect(treeStore.getState().position).toEqual([0]);
      expect(jotaiStore.get(tabFamily(tabId))).toBe("annotate");
      expect(jotaiStore.get(clockEntryFocusFamily(tabId))).toEqual([0]);
    });

    test("like renaming the title, is offered on a repertoire's game tab but not on its tree tab", async () => {
      if (!isFileBackedTab(tab)) throw new Error("Expected file owner");
      const file = { ...tab.gameOrigin.file, metadata: { type: "repertoire" as const, tags: [] } };
      const treeTab: Tab = { ...tab, gameOrigin: { kind: "repertoireTree", file } };
      await act(async () => jotaiStore.set(tabsAtom, [treeTab], tabId));
      await renderWithArrangement([]);
      expect(board.mock.lastCall?.[0].repertoire).toBe(true);
      for (const mode of ["read", "edit"] as const) {
        await act(async () => treeStore.getState().setEditMode(mode));
        expect(treeStore.getState().editMode).toBe(mode);
        expect(board.mock.lastCall?.[0].onClockDoubleClick).toBeUndefined();
        expect(board.mock.lastCall?.[0].onRenameLine).toBeUndefined();
      }

      const gameTab: Tab = { ...tab, gameOrigin: { ...tab.gameOrigin, file } };
      await act(async () => jotaiStore.set(tabsAtom, [gameTab], tabId));
      expect(board.mock.lastCall?.[0].onClockDoubleClick).toBeTypeOf("function");
      expect(board.mock.lastCall?.[0].onRenameLine).toBeTypeOf("function");
    });

    test("leaves the strip's selection alone when Annotate has its own area", async () => {
      await playE4E5();
      jotaiStore.set(tabFamily(tabId), "info");
      await renderWithArrangement(["annotate"]);

      await doubleClickClock("black");
      expect(treeStore.getState().position).toEqual([0, 0]);
      expect(jotaiStore.get(tabFamily(tabId))).toBe("info");
      expect(jotaiStore.get(clockEntryFocusFamily(tabId))).toEqual([0, 0]);
    });

    test("does nothing for a side that has not moved yet", async () => {
      await act(async () => treeStore.getState().makeMove({ payload: "e4" }));
      jotaiStore.set(tabFamily(tabId), "info");
      await renderWithArrangement([]);

      await doubleClickClock("black");
      expect(treeStore.getState().position).toEqual([0]);
      expect(jotaiStore.get(tabFamily(tabId))).toBe("info");
      expect(jotaiStore.get(clockEntryFocusFamily(tabId))).toBeNull();
    });

    test("does nothing while Practice trains on the board", async () => {
      await playE4E5();
      await act(async () => {
        jotaiStore.set(tabsAtom, (tabs) =>
          tabs.map((current) =>
            current.value === tabId && current.gameOrigin.kind === "file"
              ? {
                  ...current,
                  gameOrigin: {
                    ...current.gameOrigin,
                    file: {
                      ...current.gameOrigin.file,
                      metadata: { ...current.gameOrigin.file.metadata, type: "repertoire" },
                    },
                  },
                }
              : current,
          ),
        );
        jotaiStore.set(tabFamily(tabId), "practice");
      });
      await renderWithArrangement([]);

      await doubleClickClock("white");
      expect(treeStore.getState().position).toEqual([0, 0]);
      expect(jotaiStore.get(tabFamily(tabId))).toBe("practice");
      expect(jotaiStore.get(clockEntryFocusFamily(tabId))).toBeNull();
    });
  });

  test("a panel in the second window leaves the strip and the menu, and offers only Return there", async () => {
    const returnFromWindow = vi.fn(async () => undefined);
    const moveToWindow = mocks.moveToSecondWindow.mockReset().mockResolvedValue(true);
    jotaiStore.set(tabFamily(tabId), "database");
    await renderWithArrangement(["annotate"], undefined, {
      windowAreas: new Set(["database"] as const),
      returnFromWindow,
    });
    const tabs = () =>
      Array.from(container.querySelectorAll('[role="tab"]'), (heading) => heading.textContent);
    expect(tabs()).not.toContain("Board.Tabs.Database");
    const inWindow = container.querySelector(
      '[data-portal-target="database"] [data-panel-area="database"]',
    )!;
    expect(inWindow.querySelectorAll('[data-testid="database-panel"]')).toHaveLength(1);
    expect(inWindow.querySelector('[aria-label="Board.SecondWindow.Move"]')).toBeNull();
    expect(inWindow.querySelector("[data-arrange-grip]")).toBeNull();
    await act(async () =>
      inWindow
        .querySelector<HTMLButtonElement>('[aria-label="Board.SecondWindow.Return"]')!
        .click(),
    );
    expect(returnFromWindow).toHaveBeenCalledExactlyOnceWith("database");

    // A panel on the board offers the way out in its header, a strip panel in the menu.
    const onBoard = container.querySelector('[data-panel-area="annotate"]')!;
    await act(async () =>
      onBoard.querySelector<HTMLButtonElement>('[aria-label="Board.SecondWindow.Move"]')!.click(),
    );
    expect(moveToWindow).toHaveBeenLastCalledWith(jotaiStore, "annotate");
    const items = [...container.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.some((item) => item.textContent === "Board.Tabs.Database")).toBe(false);
    await act(async () =>
      items.findLast((item) => item.textContent === "Board.Tabs.Info")!.click(),
    );
    expect(moveToWindow).toHaveBeenLastCalledWith(jotaiStore, "info");

    // The user reads why a panel stayed.
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
    moveToWindow.mockResolvedValueOnce(false);
    await act(async () =>
      onBoard.querySelector<HTMLButtonElement>('[aria-label="Board.SecondWindow.Move"]')!.click(),
    );
    expect(
      mocks.notifyUnlessCancelled.mock.calls.map(([, cause]) => normalizeError(cause).message),
    ).toEqual(["Board.SecondWindow.OpenFailed"]);
  });

  test("Photo is a conditional panel area: draggable and in the menu while review is active, never a fallback, and returns to the strip on ×", async () => {
    await act(async () => {
      treeStore.setState({
        scoresheetReview: {},
      });
      jotaiStore.set(tabFamily(tabId), "photo");
    });
    const returnPanel = vi.fn();
    await renderWithArrangement(["annotate"], returnPanel);
    const selected = () =>
      container.querySelector('[role="tab"][aria-selected="true"]')?.textContent;
    // With a review and Annotate taken out, stored `photo` shows Photo.
    expect(selected()).toBe("Board.Tabs.Photo");

    // After the review ends, fallback shows the first always-present strip panel and stored selection stays `photo`.
    await act(async () => treeStore.setState({ scoresheetReview: undefined }));
    expect(selected()).toBe("Board.Tabs.Analysis");
    expect(jotaiStore.get(tabFamily(tabId))).toBe("photo");

    // Without a review, Photo is absent from the menu and from detached panel areas even if listed in shownPanelAreas.
    await renderWithArrangement(["photo"], returnPanel);
    expect(container.querySelector('[data-panel-area="photo"]')).toBeNull();
    await renderWithArrangement(["analysis", "report", "database", "annotate"], returnPanel);
    const noReviewMenuItems = [...container.querySelectorAll('[role="menuitem"]')].map(
      (el) => el.textContent,
    );
    expect(noReviewMenuItems).toEqual(["Board.Arrange.MoveTabs"]);

    // With Analysis, Report, Database and Annotate taken out and a review present, fallback shows Info, never Photo.
    await act(async () => {
      treeStore.setState({
        scoresheetReview: {},
      });
      jotaiStore.set(tabFamily(tabId), "database");
    });
    await renderWithArrangement(["analysis", "report", "database", "annotate"], returnPanel);
    expect(selected()).toBe("Board.Tabs.Info");
    expect(container.querySelector('[data-testid="scoresheet-photo-panel"]')).toBeNull();
    // Photo IS draggable (`data-panel-tab="photo"`) and listed in the grip menu even when 4 always-present panels are out; Info is still locked by the strip rule.
    const photoTab = container.querySelector('[data-panel-tab="photo"]')!;
    expect(photoTab).not.toBeNull();
    expect(photoTab.getAttribute("data-draggable-tab")).toBe("true");
    const infoTab = container.querySelector('[data-panel-tab="info"]')!;
    expect(infoTab.getAttribute("data-draggable-tab")).toBeNull();
    const menuItems = [...container.querySelectorAll('[role="menuitem"]')].map(
      (el) => el.textContent,
    );
    expect(menuItems).toEqual([
      "Board.Arrange.MoveTabs",
      "Board.Arrange.ShowAsArea",
      "Board.Tabs.Photo",
    ]);

    // Pulling Photo out renders it once in its own PanelArea portal with title, grip and ×; × returns it to the strip and selects it.
    await act(async () => jotaiStore.set(tabFamily(tabId), "photo"));
    await renderWithArrangement(["photo"], returnPanel);
    const photoArea = container.querySelector(
      '[data-portal-target="photo"] [data-panel-area="photo"]',
    )!;
    expect(photoArea).not.toBeNull();
    expect(photoArea.textContent).toContain("Board.Tabs.Photo");
    expect(photoArea.querySelector('[data-arrange-grip="photo"]')).not.toBeNull();
    expect(container.querySelector('[data-panel-tab="photo"]')).toBeNull();
    expect(selected()).toBe("Board.Tabs.Annotate");
    const returnButton = photoArea.querySelector<HTMLButtonElement>(
      'button[aria-label="Board.Area.ReturnToTabs"]',
    )!;
    await act(async () => returnButton.click());
    expect(returnPanel).toHaveBeenCalledExactlyOnceWith("photo");
    expect(jotaiStore.get(tabFamily(tabId))).toBe("photo");
  });

  test("arranging grips and entry points wire through the real DOM, Return selects via listener, and notation grip hides in editing mode", async () => {
    const startPlacing = vi.fn();
    const beginDrag = vi.fn();
    const { triggerReturn } = await renderWithArrangement(["database"], vi.fn(), {
      startPlacing,
      beginDrag,
    });

    // Panel area grip starts placing database; notation grip starts placing bottomRight.
    const dbArea = container.querySelector<HTMLElement>('[data-panel-area="database"]')!;
    const dbGrip = dbArea.querySelector<HTMLButtonElement>('[data-arrange-grip="database"]')!;
    const returnBtn = dbArea.querySelector<HTMLButtonElement>(
      'button[aria-label="Board.Area.ReturnToTabs"]',
    )!;
    const notationGrip = container.querySelector<HTMLButtonElement>(
      '[data-arrange-grip="bottomRight"]',
    )!;
    const stripGrip = container.querySelector<HTMLButtonElement>('[data-arrange-grip="topRight"]')!;
    expect(dbGrip).not.toBeNull();
    expect(notationGrip).not.toBeNull();
    expect(stripGrip).not.toBeNull();
    expect(returnBtn.getAttribute("data-no-drag")).toBe("true");

    // PanelArea header pointerdown calls beginDrag("database", ...).
    await act(async () => {
      dbArea.firstElementChild!.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    expect(beginDrag).toHaveBeenCalledWith("database", expect.anything());

    // Tab strip grip pointerdown calls beginDrag("topRight", ...).
    beginDrag.mockClear();
    await act(async () => {
      stripGrip.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    expect(beginDrag).toHaveBeenCalledWith("topRight", expect.anything());

    // "Move the tabs" menu item starts placing "topRight" with origin "topRight".
    const moveTabsItem = [
      ...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((el) => el.textContent === "Board.Arrange.MoveTabs")!;
    await act(async () => moveTabsItem.click());
    expect(startPlacing).toHaveBeenCalledWith("topRight", "topRight");

    await act(async () => dbGrip.click());
    expect(startPlacing).toHaveBeenCalledWith("database");
    await act(async () => notationGrip.click());
    expect(startPlacing).toHaveBeenCalledWith("bottomRight");

    // Returning a panel via the layout's return listener selects its strip tab.
    await act(async () => jotaiStore.set(tabFamily(tabId), "info"));
    await act(async () => triggerReturn("database"));
    expect(jotaiStore.get(tabFamily(tabId))).toBe("database");

    // In editing mode, EditingCard replaces GameNotation so the notation grip is absent.
    mocks.editingMode = true;
    await renderWithArrangement(["database"], vi.fn(), { startPlacing, beginDrag });
    expect(container.querySelector('[data-arrange-grip="bottomRight"]')).toBeNull();
  });

  test("the tab strip hides with its × and shows again from a button in the notation header", async () => {
    const setTabsHidden = vi.fn();
    const startPlacing = vi.fn();
    await renderWithArrangement([], vi.fn(), { setTabsHidden, startPlacing });

    // Shown: the strip offers Hide and the notation header has no Show button.
    const hide = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Board.Area.HideTabs"]',
    )!;
    expect(hide).not.toBeNull();
    await act(async () => hide.click());
    expect(setTabsHidden).toHaveBeenCalledExactlyOnceWith(true);
    const notationPortal = () => container.querySelector('[data-portal-target="bottomRight"]')!;
    const showButton = () =>
      notationPortal().querySelector<HTMLButtonElement>(
        'button[aria-label="Board.Arrange.ShowTabs"]',
      );
    expect(showButton()).toBeNull();

    // Hidden: the notation header shows the button and the grip still places directly.
    setTabsHidden.mockClear();
    await renderWithArrangement([], vi.fn(), { setTabsHidden, startPlacing, tabsHidden: true });
    const grip = container.querySelector<HTMLButtonElement>('[data-arrange-grip="bottomRight"]')!;
    // The × leaves the page while hidden, so its open tooltip cannot outlive the strip.
    expect(container.querySelector('button[aria-label="Board.Area.HideTabs"]')).toBeNull();
    await act(async () => grip.click());
    expect(startPlacing).toHaveBeenCalledExactlyOnceWith("bottomRight");
    expect(showButton()).not.toBeNull();
    await act(async () => showButton()!.click());
    expect(setTabsHidden).toHaveBeenCalledExactlyOnceWith(false);
  });

  test("a panel returning to the hidden strip keeps the strip hidden and the selection on the tab last visible", async () => {
    // Stored selection "annotate" is detached, so the strip showed Analysis as its fallback.
    await act(async () => {
      jotaiStore.set(tabFamily(tabId), "annotate");
      jotaiStore.set(boardLayoutFamily("game"), (prev) => ({ ...prev, tabsHidden: true }));
    });
    const first = await renderWithArrangement(["annotate", "database"], vi.fn(), {
      tabsHidden: true,
    });
    await act(async () => first.triggerReturn("database"));
    expect(jotaiStore.get(tabFamily(tabId))).toBe("analysis");
    expect(jotaiStore.get(boardLayoutFamily("game")).tabsHidden).toBe(true);

    // A selection that is in the strip is left alone.
    await act(async () => jotaiStore.set(tabFamily(tabId), "info"));
    const second = await renderWithArrangement(["database"], vi.fn(), { tabsHidden: true });
    await act(async () => second.triggerReturn("database"));
    expect(jotaiStore.get(tabFamily(tabId))).toBe("info");
    expect(jotaiStore.get(boardLayoutFamily("game")).tabsHidden).toBe(true);
  });

  test("every strip-tab shortcut and Generate Report shows the hidden strip with that tab; a detached panel's shortcut does not", async () => {
    await act(async () => {
      treeStore.setState({ root: defaultTree().root, position: [], dirty: false });
      treeStore.getState().makeMove({ payload: "e4" });
      // Report stays in the strip, as on the default arrangement; the shipped Game review preset detaches it.
      jotaiStore.set(boardLayoutFamily("game"), (prev) => ({
        ...prev,
        arrangement: defaultBoardArrangement(),
      }));
    });
    const showTabsSpy = vi.fn();
    await renderWithArrangement(["annotate"], vi.fn(), {
      tabsHidden: true,
      setTabsHidden: showTabsSpy,
    });
    // A hidden strip is published for the View menu and offered in the More menu.
    expect(jotaiStore.get(boardTabsHiddenFamily(tabId))).toBe(true);
    await act(async () => mocks.boardControls!.onShowTabs!());
    expect(showTabsSpy).toHaveBeenCalledExactlyOnceWith(false);
    const fire = async (keys: string) => {
      const binding = hotkeys.mock.calls
        .flatMap(([bindings]) => bindings)
        .findLast(([bound]) => bound === keys)!;
      await act(async () => binding[1](new KeyboardEvent("keydown", { cancelable: true })));
    };
    const keyMap = jotaiStore.get(keyMapAtom);
    for (const [keys, tab] of [
      [keyMap.ANALYSIS_TAB.keys, "analysis"],
      [keyMap.DATABASE_TAB.keys, "database"],
      [keyMap.INFO_TAB.keys, "info"],
      [keyMap.GENERATE_REPORT.keys, "report"],
    ] as const) {
      await act(async () => {
        jotaiStore.set(boardLayoutFamily("game"), (prev) => ({ ...prev, tabsHidden: true }));
        jotaiStore.set(tabFamily(tabId), tab === "info" ? "database" : "info");
      });
      await fire(keys);
      expect(jotaiStore.get(tabFamily(tabId))).toBe(tab);
      expect(jotaiStore.get(boardLayoutFamily("game")).tabsHidden).toBe(false);
    }

    await act(async () => {
      jotaiStore.set(boardLayoutFamily("game"), (prev) => ({ ...prev, tabsHidden: true }));
      jotaiStore.set(tabFamily(tabId), "info");
    });
    await fire(keyMap.ANNOTATE_TAB.keys);
    expect(jotaiStore.get(tabFamily(tabId))).toBe("info");
    expect(jotaiStore.get(boardLayoutFamily("game")).tabsHidden).toBe(true);
  });

  test("PRACTICE_TAB on a repertoire tab and COACH_TAB show the hidden strip with their tab (available: true)", async () => {
    await act(async () => {
      jotaiStore.set(tabsAtom, (tabs) =>
        tabs.map((current) =>
          current.value === tabId && current.gameOrigin.kind === "file"
            ? {
                ...current,
                gameOrigin: {
                  ...current.gameOrigin,
                  file: {
                    ...current.gameOrigin.file,
                    metadata: { ...current.gameOrigin.file.metadata, type: "repertoire" },
                  },
                },
              }
            : current,
        ),
      );
    });
    await renderWithArrangement([], vi.fn(), { tabsHidden: true });
    await act(async () => {});
    const fire = async (keys: string) => {
      const binding = hotkeys.mock.calls
        .flatMap(([bindings]) => bindings)
        .findLast(([bound]) => bound === keys)!;
      await act(async () => binding[1](new KeyboardEvent("keydown", { cancelable: true })));
    };
    const keyMap = jotaiStore.get(keyMapAtom);
    for (const [keys, tab] of [
      [keyMap.PRACTICE_TAB.keys, "practice"],
      [keyMap.COACH_TAB.keys, "coach"],
    ] as const) {
      await act(async () => {
        jotaiStore.set(boardLayoutFamily("repertoire"), (prev) => ({
          ...prev,
          tabsHidden: true,
        }));
        jotaiStore.set(tabFamily(tabId), "info");
      });
      await fire(keys);
      expect(jotaiStore.get(tabFamily(tabId))).toBe(tab);
      expect(jotaiStore.get(boardLayoutFamily("repertoire")).tabsHidden).toBe(false);
    }
  });

  async function renderCoachChoice() {
    mocks.realTabs = true;
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    await act(async () => {
      jotaiStore.set(tabFamily(tabId), "coach");
      root.render(
        <MantineProvider>
          <JotaiProvider store={jotaiStore}>
            <TreeStateContext.Provider value={treeStore}>
              <RetainedBoardHarness />
            </TreeStateContext.Provider>
          </JotaiProvider>
        </MantineProvider>,
      );
    });
    await act(async () => {});
    const coachKeys = jotaiStore.get(keyMapAtom).COACH_TAB.keys;
    return {
      headings: Array.from(
        container.querySelectorAll('[role="tab"]'),
        (heading) => heading.textContent,
      ),
      selected: container.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
      shortcut: hotkeys.mock.calls
        .flatMap(([bindings]) => bindings)
        .findLast(([keys]) => keys === coachKeys),
    };
  }

  test("a build without the Coach has no Coach tab, panel or shortcut", async () => {
    const { headings, selected, shortcut } = await renderCoachChoice();
    expect(headings).not.toContain("Board.Tabs.Coach");
    // Info stands in for a stored choice of the Coach, which is not rewritten.
    expect(selected).toBe("Board.Tabs.Info");
    expect(jotaiStore.get(tabFamily(tabId))).toBe("coach");
    expect(container.querySelector('[data-testid="coach-panel"]')).toBeNull();
    expect(shortcut).toBeUndefined();
  });

  test("a build with the Coach shows its tab after Annotate and binds its shortcut (available: true)", async () => {
    const { headings, selected, shortcut } = await renderCoachChoice();
    expect(headings).toEqual([
      "Board.Tabs.Analysis",
      "Board.Analysis.Report",
      "Board.Tabs.Database",
      "Board.Tabs.Annotate",
      "Board.Tabs.Coach",
      "Board.Tabs.Info",
    ]);
    expect(selected).toBe("Board.Tabs.Coach");
    expect(container.querySelector('[data-testid="coach-panel"]')).not.toBeNull();
    await act(async () => jotaiStore.set(tabFamily(tabId), "info"));
    await act(async () => shortcut![1](new KeyboardEvent("keydown", { cancelable: true })));
    expect(jotaiStore.get(tabFamily(tabId))).toBe("coach");
  });

  test("a pulled-out engine window analyses a move played beside a repertoire in Read (row 75)", async () => {
    if (!isFileBackedTab(tab)) throw new Error("Expected file owner");
    const file = { ...tab.gameOrigin.file, metadata: { type: "repertoire" as const, tags: [] } };
    const treeTab: Tab = { ...tab, gameOrigin: { kind: "repertoireTree", file } };
    await act(async () => jotaiStore.set(tabsAtom, [treeTab], tabId));
    const engine = { ...displayEngine, id: "window", name: "Window", loaded: true };
    await act(async () => {
      await jotaiStore.set(enginesAtom, [engine]);
      treeStore.getState().makeMove({ payload: "e4" });
      treeStore.getState().save();
      treeStore.getState().setEditMode("read");
    });
    const area = engineAreaId(engine.id);
    await renderWithArrangement([], vi.fn(), { shownEngineAreas: new Set([area]) });
    await act(async () => treeStore.getState().makeMove({ payload: "c5" }));
    const card = () =>
      container.querySelector(`[data-portal-target="${area}"] [data-testid="mock-engine-card"]`);
    expect(card()?.getAttribute("data-moves")).toBe("e2e4,c7c5");
  });

  test("pulled-out engine window renders once in its own tile without PanelArea header and returns via ×", async () => {
    const first = { ...displayEngine, id: "first", name: "Alpha", loaded: true };
    const second = {
      ...displayEngine,
      id: "legacy:second",
      name: "Beta",
      loaded: true,
    };
    await act(async () => {
      await jotaiStore.set(enginesAtom, [first, second]);
    });
    const returnEngine = vi.fn();
    const area = engineAreaId(second.id);
    await renderWithArrangement([], vi.fn(), {
      shownEngineAreas: new Set([area]),
      returnEngine,
    });
    const portal = container.querySelector(`[data-portal-target="${area}"]`)!;
    expect(portal).not.toBeNull();
    // Plain bordered tile without a PanelArea header: exactly one grip, one close button, and no panel-area wrapper.
    expect(portal.querySelector("[data-panel-area]")).toBeNull();
    expect(portal.querySelectorAll("[data-arrange-grip]")).toHaveLength(1);
    expect(portal.querySelectorAll('[aria-label="Board.Area.ReturnToEngines"]')).toHaveLength(1);
    const card = portal.querySelector('[data-testid="mock-engine-card"]')!;
    expect(card.getAttribute("data-engine-id")).toBe(second.id);
    expect(card.getAttribute("data-mode")).toBe("window");

    await act(async () => {
      portal.querySelector<HTMLButtonElement>('[aria-label="Board.Area.ReturnToEngines"]')!.click();
    });
    expect(returnEngine).toHaveBeenCalledWith(area);

    // Scrolling the engine window dispatches the shared preview-reposition scroll event.
    const onScrollEvent = vi.fn();
    document.addEventListener("analysis-panel-scroll", onScrollEvent);
    try {
      const windowEl = portal.querySelector<HTMLElement>("[data-engine-window]")!;
      await act(async () => {
        windowEl.dispatchEvent(new Event("scroll"));
      });
      expect(onScrollEvent).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener("analysis-panel-scroll", onScrollEvent);
    }
  });

  async function resetToFirstMove() {
    await act(async () => {
      treeStore.setState({ root: defaultTree().root, position: [], dirty: false });
      treeStore.getState().makeMove({ payload: "e4" });
      treeStore.setState({ dirty: false });
    });
  }

  async function modalShortcut(keys: string, key: string, ctrlKey = false) {
    const binding = hotkeys.mock.calls
      .flatMap(([bindings]) => bindings)
      .findLast(([bound]) => bound === keys)!;
    const handler = (event: KeyboardEvent) => {
      if (matchesHotkey(keys, event)) binding[1](event);
    };
    const { dialog, button } = focusedDialogButton(container);
    expect(document.activeElement).toBe(button);
    document.documentElement.addEventListener("keydown", handler);
    try {
      return press(key, { target: button, ctrlKey });
    } finally {
      document.documentElement.removeEventListener("keydown", handler);
      dialog.remove();
    }
  }

  describe("engine hotkeys", () => {
    function engineLines(engine: Engine = displayEngine, uci = "e2e4", key?: string) {
      const settingsAtom = tabEngineSettingsFamily({ tab: tabId, engineId: engine.id });
      jotaiStore.set(settingsAtom, {
        enabled: true,
        settings: [],
        go: { t: "Infinite" },
        synced: false,
      });
      const context = engineLineContext(jotaiStore.get(settingsAtom), engine);
      const memory = new AnalysisLineMemory();
      memory.context = context;
      const searchedKey = key ?? analysisSearch(treeStore.getState().root.fen, [], false).key!;
      memory.set(searchedKey, [{ ...displayLines[0], uciMoves: [uci] }]);
      jotaiStore.set(engineMovesFamily({ tab: tabId, engine: engine.id }), memory);
      return { memory, settingsAtom, context, searchedKey };
    }

    async function engineKey(
      id: "PLAY_BEST_ENGINE_MOVE" | "TOGGLE_THREAT_MODE",
      prevented = false,
    ) {
      const key = jotaiStore.get(keyMapAtom)[id].keys;
      const binding = hotkeys.mock.calls
        .flatMap(([bindings]) => bindings)
        .findLast(([bound]) => bound === key)!;
      expect(binding[2]?.preventDefault).toBe(false);
      const event = new KeyboardEvent("keydown", { cancelable: true });
      if (prevented) event.preventDefault();
      await act(async () => binding[1](event));
      return event;
    }

    test.each([false, true])(
      "Space adds a variation or navigates an existing child, existing=%s",
      async (existing) => {
        await act(async () => {
          treeStore.getState().makeMove({ payload: "d4" });
          treeStore.getState().goToStart();
          if (existing) {
            treeStore.getState().makeMove({ payload: "e4" });
            treeStore.getState().goToStart();
          }
          await jotaiStore.set(enginesAtom, [displayEngine]);
          engineLines();
        });
        const event = await engineKey("PLAY_BEST_ENGINE_MOVE");
        expect(event.defaultPrevented).toBe(true);
        expect(treeStore.getState().root.children.map((child) => child.san)).toEqual(["d4", "e4"]);
        expect(treeStore.getState().position).toEqual([1]);
        await act(async () => treeStore.getState().goToStart());
        await engineKey("PLAY_BEST_ENGINE_MOVE");
        expect(treeStore.getState().root.children).toHaveLength(2);
      },
    );

    test("Space on a move played beside a repertoire in Read plays the shown position's best move (row 75)", async () => {
      if (!isFileBackedTab(tab)) throw new Error("Expected file owner");
      const file = { ...tab.gameOrigin.file, metadata: { type: "repertoire" as const, tags: [] } };
      const treeTab: Tab = { ...tab, gameOrigin: { kind: "repertoireTree", file } };
      await act(async () => jotaiStore.set(tabsAtom, [treeTab], tabId));
      await act(async () => {
        treeStore.getState().makeMove({ payload: "e4" });
        treeStore.getState().goToStart();
        treeStore.getState().save();
        treeStore.getState().setEditMode("read");
        treeStore.getState().makeMove({ payload: "d4" });
        await jotaiStore.set(enginesAtom, [displayEngine]);
        engineLines(
          displayEngine,
          "d7d5",
          analysisSearch(treeStore.getState().root.fen, ["d2d4"], false).key!,
        );
      });
      const root = treeStore.getState().root;
      const event = await engineKey("PLAY_BEST_ENGINE_MOVE");
      expect(event.defaultPrevented).toBe(true);
      expect(treeStore.getState().readLine?.nodes.map((node) => node.san)).toEqual(["d4", "d5"]);
      expect(treeStore.getState().root).toBe(root);
    });

    test("Space from a focused blocking dialog leaves the tree and native default unchanged", async () => {
      await act(async () => {
        treeStore.getState().makeMove({ payload: "d4" });
        treeStore.getState().goToStart();
        treeStore.setState({ dirty: false });
        await jotaiStore.set(enginesAtom, [displayEngine]);
        engineLines();
      });
      const before = treeStore.getState();

      const event = await modalShortcut(jotaiStore.get(keyMapAtom).PLAY_BEST_ENGINE_MOVE.keys, " ");

      expect(treeStore.getState().root).toBe(before.root);
      expect(treeStore.getState().position).toEqual(before.position);
      expect(treeStore.getState().dirty).toBe(false);
      expect(event.defaultPrevented).toBe(false);
      await engineKey("PLAY_BEST_ENGINE_MOVE");
      expect(treeStore.getState().root.children.map((child) => child.san)).toEqual(["d4", "e4"]);
    });

    test.each([
      "stale-key",
      "context",
      "failed",
      "disabled",
      "unloaded",
      "threat",
      "practice",
      "editing",
      "illegal",
      "prevented",
      "no-lines",
      "no-context",
    ] as const)("Space leaves the tree and native event alone for %s", async (reason) => {
      await act(async () => {
        await jotaiStore.set(enginesAtom, [{ ...displayEngine, loaded: reason !== "unloaded" }]);
        const setup = engineLines(
          displayEngine,
          reason === "illegal" ? "e2e5" : "e2e4",
          reason === "stale-key" ? "old-position" : undefined,
        );
        if (reason === "context") setup.memory.context = "old settings";
        if (reason === "no-context") setup.memory.context = null;
        if (reason === "no-lines") setup.memory.clear();
        if (reason === "disabled")
          jotaiStore.set(setup.settingsAtom, (s) => ({ ...s, enabled: false }));
        if (reason === "failed")
          jotaiStore.set(engineTerminalFamily({ tab: tabId, engine: displayEngine.id }), {
            type: "failed",
            context: setup.context,
            searchedKey: setup.searchedKey,
            retry: 0,
            engineIdentity: engineIdentity(displayEngine),
          });
        if (reason === "threat") jotaiStore.set(threatFamily(tabId), true);
        if (reason === "practice") {
          jotaiStore.set(tabFamily(tabId), "practice");
        }
        if (reason === "editing") {
          mocks.editingMode = true;
          root.render(
            <JotaiProvider store={jotaiStore}>
              <TreeStateContext.Provider value={treeStore}>
                <RetainedBoardHarness />
              </TreeStateContext.Provider>
            </JotaiProvider>,
          );
        }
      });
      const before = treeStore.getState();
      const event = await engineKey("PLAY_BEST_ENGINE_MOVE", reason === "prevented");
      expect(treeStore.getState()).toBe(before);
      expect(event.defaultPrevented).toBe(reason === "prevented");
    });

    test.each([false, true])(
      "Space chooses the first eligible engine in tab order with duplicate names and paths, first disabled=%s",
      async (disabled) => {
        const other = { ...displayEngine, id: "second-engine" };
        await act(async () => {
          await jotaiStore.set(enginesAtom, [displayEngine, other]);
          const first = engineLines();
          engineLines(other, "d2d4");
          if (disabled) jotaiStore.set(first.settingsAtom, (s) => ({ ...s, enabled: false }));
        });
        await engineKey("PLAY_BEST_ENGINE_MOVE");
        expect(treeStore.getState().currentNode().san).toBe(disabled ? "d4" : "e4");
      },
    );

    test("Space leaves the tree and native event alone when the only current line is PV2", async () => {
      await act(async () => {
        await jotaiStore.set(enginesAtom, [displayEngine]);
        const { memory, searchedKey } = engineLines();
        memory.set(searchedKey, [{ ...displayLines[0], multipv: 2, uciMoves: ["e2e4"] }]);
      });
      const before = treeStore.getState();
      const event = await engineKey("PLAY_BEST_ENGINE_MOVE");
      expect(treeStore.getState()).toBe(before);
      expect(event.defaultPrevented).toBe(false);
    });

    test("a failed terminal only blocks its matching retry and search key", async () => {
      await act(async () => {
        await jotaiStore.set(enginesAtom, [displayEngine]);
        const setup = engineLines();
        jotaiStore.set(engineTerminalFamily({ tab: tabId, engine: displayEngine.id }), {
          type: "failed",
          context: setup.context,
          searchedKey: setup.searchedKey,
          retry: 0,
          engineIdentity: engineIdentity(displayEngine),
        });
        jotaiStore.set(engineRetryFamily({ tab: tabId, engine: displayEngine.id }), 1);
      });
      await engineKey("PLAY_BEST_ENGINE_MOVE");
      expect(treeStore.getState().currentNode().san).toBe("e4");
    });

    test("X leaves threat off and the native event alone when the only enabled engine is unloaded", async () => {
      const engine = { ...displayEngine, loaded: false };
      await act(async () => {
        await jotaiStore.set(enginesAtom, [engine]);
        engineLines(engine);
      });
      const event = await engineKey("TOGGLE_THREAT_MODE");
      expect.soft(jotaiStore.get(threatFamily(tabId))).toBe(false);
      expect.soft(event.defaultPrevented).toBe(false);

      await act(async () => jotaiStore.set(threatFamily(tabId), true));
      expect((await engineKey("TOGGLE_THREAT_MODE")).defaultPrevented).toBe(true);
      expect(jotaiStore.get(threatFamily(tabId))).toBe(false);
    });

    test("X requires a loaded enabled engine to turn on and always permits turning off", async () => {
      expect((await engineKey("TOGGLE_THREAT_MODE")).defaultPrevented).toBe(false);
      await act(async () => {
        await jotaiStore.set(enginesAtom, [displayEngine]);
        engineLines();
      });
      expect((await engineKey("TOGGLE_THREAT_MODE")).defaultPrevented).toBe(true);
      expect(jotaiStore.get(threatFamily(tabId))).toBe(true);
      await act(async () => jotaiStore.set(enginesAtom, []));
      await engineKey("TOGGLE_THREAT_MODE");
      expect(jotaiStore.get(threatFamily(tabId))).toBe(false);
      await act(async () => {
        await jotaiStore.set(enginesAtom, [displayEngine]);
        jotaiStore.set(
          tabEngineSettingsFamily({ tab: tabId, engineId: displayEngine.id }),
          (s) => ({
            ...s,
            enabled: false,
          }),
        );
      });
      await engineKey("TOGGLE_THREAT_MODE");
      expect(jotaiStore.get(threatFamily(tabId))).toBe(false);
    });
  });

  test("annotation shortcut ignores a key from a focused blocking dialog button", async () => {
    await resetToFirstMove();
    const key = jotaiStore.get(keyMapAtom).ANNOTATION_BRILLIANT.keys;
    const binding = hotkeys.mock.calls
      .flatMap(([bindings]) => bindings)
      .findLast(([bound]) => bound === key)!;
    const before = treeStore.getState();

    const event = await modalShortcut(key, "1");

    expect(treeStore.getState().root).toBe(before.root);
    expect(treeStore.getState().currentNode().nags).toEqual([]);
    expect(treeStore.getState().dirty).toBe(false);
    expect(event.defaultPrevented).toBe(false);
    await act(async () => binding[1](new KeyboardEvent("keydown", { key })));
    expect(treeStore.getState().currentNode().nags).toEqual([3]);
    expect(treeStore.getState().dirty).toBe(true);
  });

  test("the undo and redo shortcuts step the tree history", async () => {
    await resetToFirstMove();
    const keyMap = jotaiStore.get(keyMapAtom);
    const press = (keys: string) => {
      const binding = hotkeys.mock.calls
        .flatMap(([bindings]) => bindings)
        .findLast(([bound]) => bound === keys)!;
      return act(async () => binding[1](new KeyboardEvent("keydown", { key: "z" })));
    };
    await act(async () => treeStore.getState().setComment("note"));

    await press(keyMap.UNDO.keys);
    expect(treeStore.getState().currentNode().comment).toBe("");
    await press(keyMap.REDO.keys);
    expect(treeStore.getState().currentNode().comment).toBe("note");
  });

  test("a starting practice drill closes the position editor, and nothing else does", async () => {
    await act(async () => treeStore.getState().goToStart());
    expect(mocks.toggleEditingMode).not.toHaveBeenCalled();

    await act(async () => treeStore.getState().setPracticePath([]));
    expect(mocks.toggleEditingMode).toHaveBeenCalledExactlyOnceWith(false);

    // The next card and the end of the drill leave the editor alone.
    await act(async () => treeStore.getState().setPracticePath([0]));
    await act(async () => treeStore.getState().setPracticePath(null));
    expect(mocks.toggleEditingMode).toHaveBeenCalledOnce();
  });

  test("annotation shortcuts preserve all six glyphs and block every active practice phase", async () => {
    const keyMap = jotaiStore.get(keyMapAtom);
    const annotations = [
      [keyMap.ANNOTATION_BRILLIANT.keys, 3],
      [keyMap.ANNOTATION_GOOD.keys, 1],
      [keyMap.ANNOTATION_INTERESTING.keys, 5],
      [keyMap.ANNOTATION_DUBIOUS.keys, 6],
      [keyMap.ANNOTATION_MISTAKE.keys, 2],
      [keyMap.ANNOTATION_BLUNDER.keys, 4],
    ] as const;
    for (const [panel, phase, blocked] of [
      ["info", "idle", false],
      ["practice", "correct", true],
      ["practice", "waiting", true],
      ["practice", "replaying", true],
      ["practice", "learning", true],
      ["practice", "retry", true],
      ["practice", "revealed", true],
      ["practice", "advancing", true],
      ["practice", "idle", false],
      ["info", "correct", false],
    ] as const) {
      await act(async () => {
        jotaiStore.set(tabFamily(tabId), panel);
        jotaiStore.set(practiceStateFamily(tabId), { phase });
      });
      for (const [keys, nag] of annotations) {
        await resetToFirstMove();
        const binding = hotkeys.mock.calls
          .flatMap(([bindings]) => bindings)
          .findLast(([bound]) => bound === keys);
        expect(binding).toBeDefined();
        await act(async () => binding![1](new KeyboardEvent("keydown")));
        expect(treeStore.getState().currentNode().nags).toEqual(blocked ? [] : [nag]);
        expect(treeStore.getState().dirty).toBe(!blocked);
      }
    }
  });

  test.each([false, true])(
    "real board tabs preserve heading order, panel layout, unmounting and special shortcuts, compact=%s",
    async (compact) => {
      mocks.realTabs = true;
      mocks.compactPanels = compact;
      vi.stubGlobal(
        "matchMedia",
        vi.fn(() => ({
          matches: false,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
      );
      await act(async () => {
        jotaiStore.set(tabFamily(tabId), "info");
        root.render(
          <MantineProvider>
            <JotaiProvider store={jotaiStore}>
              <TreeStateContext.Provider value={treeStore}>
                <RetainedBoardHarness />
              </TreeStateContext.Provider>
            </JotaiProvider>
          </MantineProvider>,
        );
      });
      const headings = () =>
        Array.from(container.querySelectorAll('[role="tab"]')).map(
          (heading) => heading.textContent,
        );
      expect(headings()).toEqual([
        "Board.Tabs.Analysis",
        "Board.Analysis.Report",
        "Board.Tabs.Database",
        "Board.Tabs.Annotate",
        "Board.Tabs.Info",
      ]);
      const shortcut = async (keys: string) => {
        const binding = hotkeys.mock.calls
          .flatMap(([bindings]) => bindings)
          .findLast(([bound]) => bound === keys);
        expect(binding).toBeDefined();
        const event = new KeyboardEvent("keydown", { cancelable: true });
        await act(async () => binding![1](event));
        return event;
      };
      const keys = jotaiStore.get(keyMapAtom);
      await shortcut(keys.PRACTICE_TAB.keys);
      expect(jotaiStore.get(tabFamily(tabId))).toBe("info");
      for (const [binding, panel] of [
        [keys.ANALYSIS_TAB.keys, "analysis"],
        [keys.DATABASE_TAB.keys, "database"],
        [keys.ANNOTATE_TAB.keys, "annotate"],
        [keys.INFO_TAB.keys, "info"],
      ] as const) {
        await shortcut(binding);
        expect(jotaiStore.get(tabFamily(tabId))).toBe(panel);
        expect(container.querySelector('[data-testid="add-game"]') !== null).toBe(panel === "info");
        for (const element of container.querySelectorAll<HTMLElement>('[role="tabpanel"]')) {
          expect(element.style.flex).toBe("1 1 0%");
          expect(element.style.overflowY).toBe("hidden");
        }
      }
      // Without moves the shortcut only shows the Report tab.
      await act(async () => jotaiStore.set(tabFamily(tabId), "info"));
      const emptyEvent = await shortcut(keys.GENERATE_REPORT.keys);
      expect(emptyEvent.defaultPrevented).toBe(true);
      expect(jotaiStore.get(tabFamily(tabId))).toBe("report");
      expect(jotaiStore.get(reportModalOpenFamily(tabId))).toBe(false);
      // With moves it opens the dialog, unless the tab already runs a report.
      await act(async () => treeStore.getState().makeMoves({ payload: ["e4"] }));
      await act(async () => {
        treeStore.getState().setReportOperationId("running-report");
        treeStore.getState().setReportInProgress(true);
      });
      await shortcut(keys.GENERATE_REPORT.keys);
      expect(jotaiStore.get(reportModalOpenFamily(tabId))).toBe(false);
      await act(async () => {
        treeStore.getState().setReportOperationId(null);
        treeStore.getState().setReportInProgress(false);
      });
      const reportEvent = await shortcut(keys.GENERATE_REPORT.keys);
      expect(reportEvent.defaultPrevented).toBe(true);
      expect(jotaiStore.get(tabFamily(tabId))).toBe("report");
      expect(jotaiStore.get(reportModalOpenFamily(tabId))).toBe(true);
      if (!isFileBackedTab(tab)) throw new Error("Expected file owner");
      await act(async () =>
        jotaiStore.set(
          tabsAtom,
          [
            {
              ...tab,
              gameOrigin: {
                ...tab.gameOrigin,
                file: {
                  ...tab.gameOrigin.file,
                  metadata: { type: "repertoire", tags: [] },
                },
              },
            },
          ],
          tabId,
        ),
      );
      // A repertoire board's strip starts with its Repertoire panel, then Practice.
      expect(headings()).toEqual([
        "Board.Tabs.Repertoire",
        "Board.Tabs.Practice",
        "Board.Tabs.Analysis",
        "Board.Analysis.Report",
        "Board.Tabs.Database",
        "Board.Tabs.Annotate",
        "Board.Tabs.Info",
      ]);
      const tabIcon = (label: string) =>
        Array.from(container.querySelectorAll('[role="tab"]'))
          .find((tab) => tab.textContent === label)
          ?.querySelector("[data-icon]")
          ?.getAttribute("data-icon");
      // Practice and Info have their own identities: Crosshair is the threat icon, Info the Guide's.
      expect(tabIcon("Board.Tabs.Practice")).toBe("Dumbbell");
      expect(tabIcon("Board.Tabs.Info")).toBe("Tags");
      await shortcut(keys.PRACTICE_TAB.keys);
      expect(jotaiStore.get(tabFamily(tabId))).toBe("practice");
      expect(container.querySelectorAll('[role="tabpanel"]')).toHaveLength(7);
      expect(jotaiStore.get(reportModalOpenFamily(tabId))).toBe(true);
    },
  );

  test("in a repertoire's tree the report shortcut opens the dialog in Edit and only shows the panel in Read", async () => {
    if (!isFileBackedTab(tab)) throw new Error("Expected file owner");
    const file = { ...tab.gameOrigin.file, metadata: { type: "repertoire" as const, tags: [] } };
    const treeTab: Tab = { ...tab, gameOrigin: { kind: "repertoireTree", file } };
    await act(async () => {
      treeStore.setState({ root: defaultTree().root, position: [], dirty: false });
      treeStore.getState().makeMove({ payload: "e4" });
      jotaiStore.set(tabsAtom, [treeTab], tabId);
    });
    const keys = jotaiStore.get(keyMapAtom).GENERATE_REPORT.keys;
    for (const mode of ["read", "edit"] as const) {
      await act(async () => {
        treeStore.setState({ editMode: mode });
        jotaiStore.set(tabFamily(tabId), "info");
        jotaiStore.set(reportModalOpenFamily(tabId), false);
      });
      const binding = hotkeys.mock.calls
        .flatMap(([bindings]) => bindings)
        .findLast(([bound]) => bound === keys)!;
      await act(async () => binding[1](new KeyboardEvent("keydown", { cancelable: true })));
      expect(jotaiStore.get(tabFamily(tabId))).toBe("report");
      expect(jotaiStore.get(reportModalOpenFamily(tabId))).toBe(mode === "edit");
    }
  });

  test("a repertoire's tree tab offers no Add game; a game tab of the same file keeps it", async () => {
    expect(mocks.addGameActivation).toBeTypeOf("function");
    if (!isFileBackedTab(tab)) throw new Error("Expected file owner");
    const file = { ...tab.gameOrigin.file, metadata: { type: "repertoire" as const, tags: [] } };
    const treeTab: Tab = { ...tab, gameOrigin: { kind: "repertoireTree", file } };
    await act(async () => jotaiStore.set(tabsAtom, [treeTab], tabId));
    expect(mocks.addGameActivation).toBeUndefined();
    const gameTab: Tab = { ...tab, gameOrigin: { ...tab.gameOrigin, file } };
    await act(async () => jotaiStore.set(tabsAtom, [gameTab], tabId));
    expect(mocks.addGameActivation).toBeTypeOf("function");
  });

  test("a position editor left open closes when the tab becomes a repertoire's tree tab", async () => {
    if (!isFileBackedTab(tab)) throw new Error("Expected file owner");
    const file = { ...tab.gameOrigin.file, metadata: { type: "repertoire" as const, tags: [] } };
    const gameTab: Tab = { ...tab, gameOrigin: { ...tab.gameOrigin, file } };
    mocks.editingMode = true;
    await act(async () => jotaiStore.set(tabsAtom, [gameTab], tabId));
    expect(board.mock.lastCall?.[0].editingMode).toBe(true);
    expect(mocks.toggleEditingMode).not.toHaveBeenCalled();
    const treeTab: Tab = { ...tab, gameOrigin: { kind: "repertoireTree", file } };
    await act(async () => jotaiStore.set(tabsAtom, [treeTab], tabId));
    expect(mocks.toggleEditingMode).toHaveBeenCalledExactlyOnceWith(false);
  });

  test("a clean tree tab opens in Read: no autosave, a command saves at once", async () => {
    if (!isFileBackedTab(tab)) throw new Error("Expected file owner");
    const file = { ...tab.gameOrigin.file, metadata: { type: "repertoire" as const, tags: [] } };
    const treeTab: Tab = { ...tab, gameOrigin: { kind: "repertoireTree", file } };
    await act(async () => jotaiStore.set(tabsAtom, [treeTab], tabId));
    await act(async () => {
      treeStore.getState().makeMove({ payload: "e4" });
      treeStore.getState().save();
    });
    // The board sets the mode of a tab without one: Read, since the tree is clean.
    await act(async () => treeStore.getState().setEditMode(null));
    expect(treeStore.getState().editMode).toBe("read");

    const save = vi.spyOn(tabs, "saveToFile").mockResolvedValue("saved");
    try {
      await act(async () => jotaiStore.set(autoSaveAtom, true));
      // An edit is refused in Read, so nothing changes and nothing is written.
      await act(async () => treeStore.getState().setComment("A comment"));
      expect(treeStore.getState().dirty).toBe(false);
      // A command is saved at once by the Read path, and autosave does not write it again.
      await act(async () => treeStore.getState().deleteMove([0]));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(save).toHaveBeenCalledOnce();
      expect(save.mock.calls[0][0]).toMatchObject({ store: treeStore, skipIfClean: true });
      expect(save.mock.calls[0][0].onUncertainWrite).toBeTypeOf("function");

      // The notation header switches to Edit; a refused move shows its notice there.
      const modeButton = () => container.querySelector<HTMLButtonElement>("[data-repertoire-mode]");
      expect(modeButton()?.dataset.repertoireMode).toBe("read");
      await act(async () => treeStore.getState().makeMove({ payload: "d4" }));
      // (Alert is mocked here, so the notice is found by its text.)
      expect(container.textContent).toContain("Repertoire.Mode.MoveNotHeld");
      await act(async () => modeButton()!.click());
      expect(treeStore.getState().editMode).toBe("edit");
      expect(container.textContent).not.toContain("Repertoire.Mode.MoveNotHeld");

      // Done saves the edited tree as a user save and returns to Read once it is clean.
      await act(async () => treeStore.getState().makeMove({ payload: "c4" }));
      save.mockClear();
      save.mockImplementation(async () => {
        treeStore.getState().save();
        return "saved";
      });
      await act(async () => modeButton()!.click());
      expect(save).toHaveBeenCalledOnce();
      expect(save.mock.calls[0][0]).toMatchObject({ isUserSave: true });
      expect(treeStore.getState().editMode).toBe("read");
    } finally {
      save.mockRestore();
    }
  });

  test("dirty Add Game asks first and Cancel keeps the edited tree without writing", async () => {
    const treeBefore = structuredClone(treeStore.getState().root);

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
    });

    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toEqual(tab.gameOrigin);
    expect(jotaiStore.get(tabsAtom)).toHaveLength(1);
    expect(treeStore.getState().root).toEqual(treeBefore);
    expect(reset).not.toHaveBeenCalled();
    expect(mocks.writeGame).not.toHaveBeenCalled();
    expect(container.querySelector('[role="dialog"]')?.getAttribute("data-intent")).toBe("addGame");

    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Cancel")!
        .click();
    });

    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(treeStore.getState().root).toEqual(treeBefore);
    expect(treeStore.getState().dirty).toBe(true);
    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toEqual(tab.gameOrigin);
    expect(mocks.writeGame).not.toHaveBeenCalled();
  });

  test("Add Game withholds the board during append and moves the origin only after success", async () => {
    let resolveWrite: (value: { stamp: string | null; revision: string | null }) => void = () =>
      undefined;
    mocks.writeGame.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveWrite = resolve;
      }),
    );

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
    });
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Save and add game")!
        .click();
    });

    expect(mocks.writeGame).toHaveBeenCalledWith(fileHandle, 3, defaultPGN(), { kind: "append" });
    expect(mocks.parsePGN).toHaveBeenCalledWith(defaultPGN());
    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toEqual(tab.gameOrigin);
    expect(reset).not.toHaveBeenCalled();
    expect(getFileFreshness(tabId).state).toBe("appending");

    await act(async () => resolveWrite({ stamp: "b".repeat(64), revision: "new-revision" }));

    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toMatchObject({
      kind: "file",
      gameNumber: 3,
      file: { numGames: 4 },
    });
    expect(reset).not.toHaveBeenCalled();
    expect(treeStore.getState()).toMatchObject({
      sourceStamp: "b".repeat(64),
      dirty: false,
      headers: { event: "?" },
    });
    expect(getFileFreshness(tabId)).toMatchObject({
      state: "verified",
      verifiedRevision: "new-revision",
    });
  });

  test("Add Game stops when the tab moved to another file after the prompt opened", async () => {
    const source = tab.gameOrigin;
    if (source.kind !== "file") throw new Error("expected file-backed test tab");
    const destinationTab: Tab = {
      ...tab,
      gameOrigin: {
        kind: "file",
        file: {
          ...source.file,
          handle: { id: { id: "save-as-destination" }, kind: "fileWorkspace" },
        },
        gameNumber: source.gameNumber,
      },
    };
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
    });
    await act(async () => {
      jotaiStore.set(tabsAtom, [destinationTab], tabId);
      setFileFreshness(tabId, "verified", { verifiedRevision: "save-as-revision" });
    });
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Save and add game")!
        .click();
    });

    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toEqual(destinationTab.gameOrigin);
    expect(mocks.parsePGN).not.toHaveBeenCalled();
    expect(mocks.writeGame).not.toHaveBeenCalled();
    expect(mocks.countPgnGames).not.toHaveBeenCalled();
    expect(getFileFreshness(tabId)).toMatchObject({
      state: "verified",
      verifiedRevision: "save-as-revision",
    });
  });

  test.each(["removed", "non-file", "page"] as const)(
    "Add Game refuses a %s owner after parsing before the native append",
    async (change) => {
      if (tab.gameOrigin.kind !== "file") throw new Error("expected file-backed test tab");
      let resolveParse!: (tree: ReturnType<typeof defaultTree>) => void;
      mocks.parsePGN.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveParse = resolve;
        }),
      );
      await act(async () => treeStore.setState({ dirty: false }));
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
      });
      expect(mocks.parsePGN).toHaveBeenCalledOnce();
      const next: Tab = {
        ...tab,
        value: change === "removed" ? "22222222-2222-4222-8222-222222222222" : tabId,
        gameOrigin: change === "non-file" ? { kind: "none" } : { ...tab.gameOrigin, gameNumber: 2 },
      };
      await act(async () => {
        jotaiStore.set(tabsAtom, [next], next.value);
        resolveParse(defaultTree());
      });
      expect(mocks.writeGame).not.toHaveBeenCalled();
      expect(mocks.countPgnGames).not.toHaveBeenCalled();
      expect(treeStore.getState().headers.event).toBe("Keep this tree");
    },
  );

  test.each(["removed", "non-file", "page"] as const)(
    "Add Game preserves the live tree when its %s owner supersedes the pending append",
    async (change) => {
      if (tab.gameOrigin.kind !== "file") throw new Error("expected file-backed test tab");
      let resolveWrite!: (written: { stamp: string; revision: string }) => void;
      mocks.writeGame.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveWrite = resolve;
        }),
      );
      await act(async () => treeStore.setState({ dirty: false }));
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
      });
      expect(mocks.writeGame).toHaveBeenCalledOnce();
      const next: Tab = {
        ...tab,
        value: change === "removed" ? "22222222-2222-4222-8222-222222222222" : tabId,
        gameOrigin: change === "non-file" ? { kind: "none" } : { ...tab.gameOrigin, gameNumber: 2 },
      };
      await act(async () => {
        jotaiStore.set(tabsAtom, [next], next.value);
        resolveWrite({ stamp: "b".repeat(64), revision: "appended" });
      });
      expect(jotaiStore.get(tabsAtom)).toEqual([next]);
      expect(treeStore.getState().headers.event).toBe("Keep this tree");
      expect(treeStore.getState().sourceStamp).toBe("a".repeat(64));
    },
  );

  test("Add Game refreshes a stale count and retries at the new end", async () => {
    mocks.writeGame.mockRejectedValueOnce({
      tag: "backend-error",
      category: "stale-game",
      message: "The game changed on disk",
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
    });
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Save and add game")!
        .click();
    });

    expect(mocks.countPgnGames).toHaveBeenCalledWith(fileHandle);
    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toMatchObject({
      kind: "file",
      gameNumber: 1,
      file: { numGames: 4 },
    });
    expectNotification({
      category: "validation",
      message: "FileFreshness.AddGameChanged",
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
    });
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Save and add game")!
        .click();
    });

    expect(mocks.writeGame).toHaveBeenNthCalledWith(2, fileHandle, 4, defaultPGN(), {
      kind: "append",
    });
    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toMatchObject({
      kind: "file",
      gameNumber: 4,
      file: { numGames: 5 },
    });
    expect(getFileFreshness(tabId)).toMatchObject({
      state: "verified",
      verifiedRevision: "new-revision",
    });
    expect(treeStore.getState()).toMatchObject({
      sourceStamp: "b".repeat(64),
      dirty: false,
      headers: { event: "?" },
    });
  });

  test("a null append stamp keeps the old origin and refreshes its game count", async () => {
    mocks.writeGame.mockResolvedValueOnce({ stamp: null, revision: null });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
    });
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Save and add game")!
        .click();
    });

    expect(mocks.countPgnGames).toHaveBeenCalledWith(fileHandle);
    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toMatchObject({
      kind: "file",
      gameNumber: 1,
      file: { numGames: 4 },
    });
    expectNotification({
      category: "applied-despite-error",
      message: "FileFreshness.AddGameMayHaveBeenAdded",
    });
    expect(getFileFreshness(tabId).state).toBe("unverified");
  });

  test("a null append stamp reports a failed game-count refresh", async () => {
    vi.spyOn(i18n, "t").mockImplementation(((key: string) => key) as typeof i18n.t);
    mocks.writeGame.mockResolvedValueOnce({ stamp: null, revision: null });
    mocks.countPgnGames.mockRejectedValueOnce({
      tag: "backend-error",
      category: "io",
      message: "Could not refresh the PGN game count",
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
    });
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Save and add game")!
        .click();
    });

    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toMatchObject({
      kind: "file",
      gameNumber: 1,
      file: { numGames: 3 },
    });
    expectNotification(
      {
        category: "unexpected",
        backendCategory: "io",
        message: "Could not refresh the PGN game count",
      },
      "Common.ConfirmationError.unexpected",
    );
    expectNotification({
      category: "applied-despite-error",
      message: "FileFreshness.AddGameMayHaveBeenAdded",
    });
  });

  test("a failed count refresh after StaleGame reports that typed error without changing count", async () => {
    vi.spyOn(i18n, "t").mockImplementation(((key: string) => key) as typeof i18n.t);
    mocks.writeGame.mockRejectedValueOnce({
      tag: "backend-error",
      category: "stale-game",
      message: "The game changed on disk",
    });
    mocks.countPgnGames.mockRejectedValueOnce({
      tag: "backend-error",
      category: "io",
      message: "Could not refresh the PGN game count",
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
    });
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Save and add game")!
        .click();
    });

    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toMatchObject({
      kind: "file",
      gameNumber: 1,
      file: { numGames: 3 },
    });
    expectNotification(
      {
        category: "unexpected",
        backendCategory: "io",
        message: "Could not refresh the PGN game count",
      },
      "Common.ConfirmationError.unexpected",
    );
    expect(mocks.showNotification).not.toHaveBeenCalledWith({
      color: "danger",
      title: "Common.Error",
      message: "FileFreshness.AddGameChanged",
    });
  });

  test("uncertain Add Game reports that it may have been added without moving origin", async () => {
    mocks.writeGame.mockRejectedValueOnce(new Error("durability uncertain"));
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click();
    });
    await act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((button) => button.textContent === "Save and add game")!
        .click();
    });

    expect(jotaiStore.get(currentTabAtom)?.gameOrigin).toMatchObject({
      kind: "file",
      gameNumber: tab.gameOrigin.kind === "file" ? tab.gameOrigin.gameNumber : -1,
      file: { numGames: 4 },
    });
    expectNotification({
      category: "unexpected",
      message: "FileFreshness.AddGameMayHaveBeenAdded durability uncertain",
      translated: true,
    });
  });

  function pressSave() {
    pressShortcut(jotaiStore.get(keyMapAtom).SAVE_FILE.keys);
  }

  test("a fileDraft tab does not auto-save", async () => {
    const save = vi.spyOn(tabs, "saveToFile");
    try {
      await act(async () => {
        updateTabById(
          (...args) => jotaiStore.set(tabsAtom, ...args),
          tabId,
          (previous) => ({
            ...previous,
            gameOrigin: {
              kind: "fileDraft",
              file: {
                type: "file",
                handle: fileHandle,
                name: "Weiß_Caro Kann.pgn",
                numGames: 0,
                metadata: { type: "repertoire", tags: [] },
                lastModified: 1,
              },
            },
          }),
        );
        jotaiStore.set(autoSaveAtom, true);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(save).not.toHaveBeenCalled();
      expect(mocks.writeGame).not.toHaveBeenCalled();
      expect(mocks.countPgnGames).not.toHaveBeenCalled();
      expect(mocks.writeDbGame).not.toHaveBeenCalled();
    } finally {
      save.mockRestore();
    }
  });

  describe("naming", () => {
    const repertoireFile: Extract<Tab["gameOrigin"], { kind: "fileDraft" }>["file"] = {
      type: "file",
      handle: fileHandle,
      name: "Weiß_Caro Kann.pgn",
      numGames: 8,
      metadata: { type: "repertoire", tags: [] },
      lastModified: 1,
    };

    async function setOrigin(gameOrigin: Tab["gameOrigin"], name = "New game") {
      await act(async () => {
        // A stored game needs a move, as on the real New game board.
        if (!treeStore.getState().root.children.length)
          treeStore.getState().makeMove({ payload: "e4" });
        updateTabById(
          (...args) => jotaiStore.set(tabsAtom, ...args),
          tabId,
          (previous) => ({ ...previous, name, gameOrigin }),
        );
      });
    }

    function nameModal() {
      return container.querySelector("[data-game-name-modal]");
    }

    test("a new repertoire line is a repertoire board before its first save", async () => {
      await setOrigin({ kind: "fileDraft", file: repertoireFile });
      expect(board.mock.lastCall?.[0].repertoire).toBe(true);
    });

    test("the first Save of a new line asks for its name before writing", async () => {
      await setOrigin({ kind: "fileDraft", file: repertoireFile });
      await act(async () => pressSave());

      expect(nameModal()?.getAttribute("data-game-name-modal")).toBe("GameNameModal.SaveLine");
      expect(mocks.gameNameModal?.repertoire).toBe(true);
      expect(mocks.gameNameModal?.confirmLabel).toBe("GameNameModal.SaveTo(Weiß_Caro Kann)");
      expect(mocks.countPgnGames).not.toHaveBeenCalled();
      expect(mocks.writeGame).not.toHaveBeenCalled();

      await act(async () =>
        mocks.gameNameModal!.onConfirm({
          ...treeStore.getState().headers,
          white: "Caro-Kann Two Knights",
          black: "3...Lg4",
        }),
      );

      expect(nameModal()).toBeNull();
      expect(treeStore.getState().headers.white).toBe("Caro-Kann Two Knights");
      expect(treeStore.getState().headers.black).toBe("3...Lg4");
      expect(jotaiStore.get(tabsAtom)[0]?.name).toBe("Caro-Kann Two Knights");
      await vi.waitFor(() => expect(mocks.countPgnGames).toHaveBeenCalledOnce());
    });

    test("cancelling the name dialog writes nothing and keeps the tab title", async () => {
      await setOrigin({ kind: "fileDraft", file: repertoireFile });
      await act(async () => pressSave());
      await act(async () => mocks.gameNameModal!.onClose());

      expect(nameModal()).toBeNull();
      expect(jotaiStore.get(tabsAtom)[0]?.name).toBe("New game");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(mocks.countPgnGames).not.toHaveBeenCalled();
    });

    test("a new line saved without a name keeps its New game title", async () => {
      await setOrigin({ kind: "fileDraft", file: repertoireFile });
      await act(async () => pressSave());
      await act(async () =>
        mocks.gameNameModal!.onConfirm({
          ...treeStore.getState().headers,
          white: "",
          black: "",
          event: "",
        }),
      );
      expect(jotaiStore.get(tabsAtom)[0]?.name).toBe("New game");
      await vi.waitFor(() => expect(mocks.countPgnGames).toHaveBeenCalledOnce());
    });

    test("a new database game is named by its players and saved with a plain Save", async () => {
      mocks.collectionForDatabase.mockReset().mockResolvedValue(null);
      mocks.writeDbGame.mockReset();
      mocks.insertDbGame.mockReset().mockResolvedValue({ id: 501, stamp: "c".repeat(64) });
      await setOrigin({
        kind: "databaseDraft",
        database: { id: { id: "database-token" }, kind: "database" },
      });
      await act(async () => pressSave());
      expect(mocks.gameNameModal?.title).toBe("GameNameModal.SaveGame");
      expect(mocks.gameNameModal?.repertoire).toBe(false);
      expect(mocks.gameNameModal?.confirmLabel).toBe("Common.Save");
      await act(async () =>
        mocks.gameNameModal!.onConfirm({
          ...treeStore.getState().headers,
          white: "Carlsen",
          black: "Nakamura",
        }),
      );
      expect(jotaiStore.get(tabsAtom)[0]?.name).toBe("Carlsen - Nakamura");
      await vi.waitFor(() => expect(mocks.insertDbGame).toHaveBeenCalledOnce());
      expect(mocks.insertDbGame.mock.calls[0]?.[1]).toContain('[White "Carlsen"]');
    });

    test("a stored game saves without asking", async () => {
      await act(async () => pressSave());
      expect(nameModal()).toBeNull();
      await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledOnce());
    });

    test("renaming a stored line from its title edits the names without saving", async () => {
      const headers = treeStore.getState().headers;
      await act(async () => treeStore.getState().setHeaders({ ...headers, white: "Old name" }));
      await setOrigin({ kind: "file", gameNumber: 1, file: repertoireFile }, "Old name");
      await act(async () => board.mock.lastCall![0].onRenameLine!());

      expect(mocks.gameNameModal?.title).toBe("GameNameModal.RenameLine");
      expect(mocks.gameNameModal?.confirmLabel).toBe("Files.Rename");
      await act(async () =>
        mocks.gameNameModal!.onConfirm({ ...treeStore.getState().headers, white: "New name" }),
      );

      expect(treeStore.getState().headers.white).toBe("New name");
      expect(treeStore.getState().dirty).toBe(true);
      expect(jotaiStore.get(tabsAtom)[0]?.name).toBe("New name");
      expect(mocks.writeGame).not.toHaveBeenCalled();
    });

    test.each([
      ["the board's Save button", () => mocks.boardControls!.saveFile!()],
      [
        "File → Save",
        () => {
          requestBoardCommand(jotaiStore, "save");
        },
      ],
    ])("%s on a new line asks for its name before writing", async (_label, save) => {
      await setOrigin({ kind: "fileDraft", file: repertoireFile });
      await act(async () => save());
      expect(mocks.gameNameModal?.title).toBe("GameNameModal.SaveLine");
      expect(mocks.countPgnGames).not.toHaveBeenCalled();
      await act(async () =>
        mocks.gameNameModal!.onConfirm({ ...treeStore.getState().headers, white: "Named" }),
      );
      await vi.waitFor(() => expect(mocks.countPgnGames).toHaveBeenCalledOnce());
    });
  });

  test("a database orientation flip autosaves its PGN tag and advances the row stamp", async () => {
    const database = { id: { id: "orientation-db" }, kind: "database" } as const;
    mocks.collectionForDatabase.mockReset().mockResolvedValue(null);
    mocks.writeDbGame.mockReset().mockResolvedValue("b".repeat(64));
    await act(async () => {
      treeStore.getState().setState({ ...defaultTree(), sourceStamp: "a".repeat(64) });
      updateTabById(
        (...args) => jotaiStore.set(tabsAtom, ...args),
        tabId,
        (previous) => ({
          ...previous,
          gameOrigin: { kind: "database", database, gameId: 812 },
        }),
      );
      jotaiStore.set(autoSaveAtom, true);
    });
    expect(mocks.writeDbGame).not.toHaveBeenCalled();
    await act(async () => {
      treeStore.getState().setHeaders({
        ...treeStore.getState().headers,
        fen: treeStore.getState().root.fen,
        orientation: "black",
      });
    });
    await vi.waitFor(() => expect(mocks.writeDbGame).toHaveBeenCalledOnce());
    expect(mocks.writeDbGame).toHaveBeenCalledWith(
      database,
      812,
      expect.stringContaining('[Orientation "black"]'),
      "a".repeat(64),
    );
    expect(treeStore.getState()).toMatchObject({ dirty: false, sourceStamp: "b".repeat(64) });
    expect(mocks.writeGame).not.toHaveBeenCalled();
  });

  test.each(["file", "database"] as const)(
    "a live engine score neither marks a %s-backed tab dirty nor autosaves it",
    async (origin) => {
      const database = { id: { id: "engine-score-db" }, kind: "database" } as const;
      mocks.collectionForDatabase.mockReset().mockResolvedValue(null);
      mocks.writeDbGame.mockReset();
      await act(async () => {
        treeStore.getState().setState({ ...defaultTree(), sourceStamp: "a".repeat(64) });
        if (origin === "database")
          updateTabById(
            (...args) => jotaiStore.set(tabsAtom, ...args),
            tabId,
            (previous) => ({
              ...previous,
              gameOrigin: { kind: "database", database, gameId: 813 },
            }),
          );
        jotaiStore.set(autoSaveAtom, true);
      });
      const before = serializeStoreTree(treeStore);
      await act(async () => {
        treeStore.getState().setEngineScore({ value: { type: "cp", value: 31 }, wdl: null });
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      const { root, engineScores } = treeStore.getState();
      expect(engineScores).toEqual({
        [root.fen]: { value: { type: "cp", value: 31 }, wdl: null },
      });
      expect(treeStore.getState().dirty).toBe(false);
      expect(serializeStoreTree(treeStore)).toBe(before);
      expect(mocks.writeGame).not.toHaveBeenCalled();
      expect(mocks.writeDbGame).not.toHaveBeenCalled();
    },
  );

  async function startAutosave() {
    const tree = defaultTree();
    tree.headers.event = "Captured autosave header";
    tree.root.comment = "Captured autosave comment";
    tree.sourceStamp = "a".repeat(64);
    tree.dirty = true;
    treeStore = createTreeStore(undefined, tree);
    await act(async () => {
      renderAutosaveBoard();
      jotaiStore.set(autoSaveAtom, true);
    });
  }

  function renderAutosaveBoard() {
    root.render(
      <JotaiProvider store={jotaiStore}>
        <TreeStateContext.Provider value={treeStore}>
          <WorkspaceTabScope tabId={tabId}>
            <BoardAnalysis />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>
      </JotaiProvider>,
    );
  }

  test("a conflict pauses autosave; Save still tries and ends a conflict the file does not have", async () => {
    await startAutosave();
    await vi.waitFor(() => expect(treeStore.getState().dirty).toBe(false));
    mocks.writeGame.mockClear();
    const stamp = treeStore.getState().sourceStamp;

    await act(async () => setFileFreshness(tabId, "conflict"));
    await act(async () => treeStore.getState().setComment("Edited in conflict"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(mocks.writeGame).not.toHaveBeenCalled();
    expect(treeStore.getState().dirty).toBe(true);

    // The stored game changed: the save refuses before writing and the conflict stays.
    mocks.readGame.mockResolvedValueOnce({ pgn: "", stamp: "f".repeat(64), revision: "x" });
    await act(async () => pressSave());
    await vi.waitFor(() => expect(getFileFreshness(tabId).conflictReason).toBe("save-refused"));
    expect(mocks.writeGame).not.toHaveBeenCalled();

    // The stored game is still the tab's: the save lands and autosave runs again.
    mocks.readGame.mockResolvedValue({ pgn: "", stamp, revision: "y" });
    await act(async () => pressSave());
    await vi.waitFor(() => expect(getFileFreshness(tabId).state).toBe("verified"));
    expect(mocks.writeGame).toHaveBeenCalledOnce();
    await act(async () => treeStore.getState().setComment("Edited afterwards"));
    await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledTimes(2));
  });

  test.each(["file", "database"] as const)(
    "an edit made during a successful %s autosave is written by a follow-up autosave",
    async (origin) => {
      const database = { id: { id: "follow-up-db" }, kind: "database" } as const;
      let resolveWrite!: (written: unknown) => void;
      const firstWrite = new Promise((resolve) => {
        resolveWrite = resolve;
      });
      mocks.collectionForDatabase.mockReset().mockResolvedValue(null);
      if (origin === "database") {
        mocks.writeDbGame
          .mockReset()
          .mockReturnValueOnce(firstWrite)
          .mockResolvedValue("c".repeat(64));
        jotaiStore.set(
          tabsAtom,
          [{ ...tab, gameOrigin: { kind: "database", database, gameId: 812 } }],
          tabId,
        );
      } else mocks.writeGame.mockReturnValueOnce(firstWrite);
      const write = origin === "database" ? mocks.writeDbGame : mocks.writeGame;
      await startAutosave();
      expect(write).toHaveBeenCalledOnce();
      await act(async () => {
        treeStore.getState().setComment("Edit during write");
        resolveWrite(
          origin === "database" ? "b".repeat(64) : { stamp: "b".repeat(64), revision: "r1" },
        );
      });
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
      expect(write.mock.calls[1]?.[2]).toContain("Edit during write");
      await vi.waitFor(() => expect(treeStore.getState().dirty).toBe(false));
      await act(async () => {
        treeStore.getState().setComment("Second edit");
      });
      await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(3));
      expect(write.mock.calls[2]?.[2]).toContain("Second edit");
    },
  );

  test.each(["io", "resource-limit", "cancellation"] as const)(
    "production autosave presents current-owner %s failures and preserves newer dirty edits",
    async (category) => {
      vi.spyOn(i18n, "t").mockImplementation(((key: string) => key) as typeof i18n.t);
      let rejectWrite!: (reason: unknown) => void;
      const failure = {
        tag: "backend-error",
        category,
        message: category === "cancellation" ? "Cancellation" : "Autosave failed",
      };
      mocks.writeGame
        .mockReturnValueOnce(
          new Promise((_resolve, reject) => {
            rejectWrite = reject;
          }),
        )
        .mockRejectedValue(failure);
      await startAutosave();
      const captured = serializeStoreTree(treeStore);
      expect(mocks.writeGame).toHaveBeenCalledOnce();
      expect(mocks.writeGame).toHaveBeenCalledWith(fileHandle, 1, captured, {
        kind: "game",
        stamp: "a".repeat(64),
      });
      expect(captured).toContain("Captured autosave comment");
      expect(captured).toContain("Captured autosave header");
      await act(async () => {
        treeStore.getState().setComment("Newer autosave comment");
        treeStore
          .getState()
          .setHeaders({ ...treeStore.getState().headers, event: "Newer autosave header" });
        rejectWrite(failure);
      });
      // The edits made during the failed write get one retry, which fails again silently.
      await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledTimes(2));
      expect(mocks.writeGame.mock.calls[1]?.[2]).toContain("Newer autosave comment");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(treeStore.getState().dirty).toBe(true);
      expect(serializeStoreTree(treeStore)).toContain("Newer autosave comment");
      expect(serializeStoreTree(treeStore)).toContain("Newer autosave header");
      expect(mocks.showNotification).toHaveBeenCalledTimes(category === "cancellation" ? 0 : 1);
      expect(mocks.showNotification.mock.calls).toEqual(
        category === "cancellation"
          ? []
          : [
              [
                {
                  color: "danger",
                  title: "Common.Error",
                  message:
                    category === "io" ? "Common.ConfirmationError.unexpected" : "Autosave failed",
                },
              ],
            ],
      );
      expect(mocks.writeGame).toHaveBeenCalledTimes(2);
      // A later header-only edit retries once more, still without a second notification.
      await act(async () => {
        treeStore
          .getState()
          .setHeaders({ ...treeStore.getState().headers, event: "Later autosave header" });
      });
      await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledTimes(3));
      expect(mocks.writeGame.mock.calls[2]?.[2]).toContain("Later autosave header");
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(mocks.writeGame).toHaveBeenCalledTimes(3);
      expect(mocks.showNotification).toHaveBeenCalledTimes(category === "cancellation" ? 0 : 1);
    },
  );

  test("a board remounted during a failing autosave streak neither rewrites the PGN nor reports it again", async () => {
    mocks.writeGame.mockRejectedValue({
      tag: "backend-error",
      category: "io",
      message: "Autosave failed",
    });
    await startAutosave();
    await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledOnce());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(mocks.showNotification).toHaveBeenCalledOnce();

    // A failed write can make the file-freshness gate unmount and remount the board.
    await act(async () => root.render(null));
    await act(async () => renderAutosaveBoard());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(mocks.writeGame).toHaveBeenCalledOnce();

    // A later edit is written once and fails silently: the streak survived the remount.
    await act(async () => treeStore.getState().setComment("Edit after remount"));
    await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledTimes(2));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(mocks.showNotification).toHaveBeenCalledOnce();
  });

  test("a follow-up autosave queued behind a manual save that cleaned the tree does not rewrite it", async () => {
    let resolveWrite!: (written: unknown) => void;
    mocks.writeGame.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveWrite = resolve;
      }),
    );
    await startAutosave();
    expect(mocks.writeGame).toHaveBeenCalledOnce();
    await act(async () => {
      treeStore.getState().setComment("Edit before the manual save");
      pressSave();
    });
    await act(async () => {
      resolveWrite({ stamp: "b".repeat(64), revision: "r1" });
    });
    await vi.waitFor(() => expect(treeStore.getState().dirty).toBe(false));
    expect(mocks.writeGame).toHaveBeenCalledTimes(2);
    expect(mocks.writeGame.mock.calls[1]?.[2]).toContain("Edit before the manual save");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(mocks.writeGame).toHaveBeenCalledTimes(2);
  });

  test("a manual save still reports its failure during an autosave failure streak", async () => {
    const failure = { tag: "backend-error", category: "io", message: "Autosave failed" };
    mocks.writeGame.mockRejectedValue(failure);
    await startAutosave();
    await vi.waitFor(() => expect(mocks.showNotification).toHaveBeenCalledOnce());
    await act(async () => {
      pressSave();
    });
    await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(mocks.showNotification).toHaveBeenCalledTimes(2));
  });

  test("a clean autosave ends a failure streak, so the next failure is reported again", async () => {
    const failure = { tag: "backend-error", category: "io", message: "Autosave failed" };
    mocks.writeGame
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce({ stamp: "b".repeat(64), revision: "r1" })
      .mockRejectedValueOnce(failure);
    await startAutosave();
    await vi.waitFor(() => expect(mocks.showNotification).toHaveBeenCalledOnce());
    await act(async () => {
      treeStore.getState().setComment("Saved after the failure");
    });
    await vi.waitFor(() => expect(treeStore.getState().dirty).toBe(false));
    await act(async () => {
      treeStore.getState().setComment("Fails again");
    });
    await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(mocks.showNotification).toHaveBeenCalledTimes(2));
  });

  test("dirty draft with autosave on shows Save, and autosave failure lifecycle survives remount and clears on success", async () => {
    mocks.realBoardControls = true;
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    const renderRealBoard = async () => {
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <JotaiProvider store={jotaiStore}>
              <TreeStateContext.Provider value={treeStore}>
                <WorkspaceTabScope tabId={tabId}>
                  <BoardAnalysis />
                </WorkspaceTabScope>
              </TreeStateContext.Provider>
            </JotaiProvider>
          </MantineProvider>,
        );
      });
    };
    const saveButton = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Board.Action.SavePGN"]');

    try {
      // 1. Dirty draft with autosave on still shows the real Save button.
      await act(async () => {
        jotaiStore.set(autoSaveAtom, true);
        jotaiStore.set(
          tabsAtom,
          [
            {
              ...tab,
              gameOrigin: {
                kind: "fileDraft",
                file: {
                  type: "file",
                  handle: fileHandle,
                  name: "draft.pgn",
                  numGames: 0,
                  metadata: { type: "game", tags: [] },
                  lastModified: 1,
                },
              },
            },
          ],
          tabId,
        );
      });
      await renderRealBoard();
      expect(saveButton()).not.toBeNull();
      await act(async () => root.render(null));

      // 2. Persistent file tab with autosave on hides Save while clean/succeeding, and shows Save when autosave fails.
      const failure = { tag: "backend-error", category: "io", message: "Autosave failed" };
      mocks.writeGame
        .mockRejectedValueOnce(failure)
        .mockResolvedValueOnce({ stamp: "b".repeat(64), revision: "r1" });

      const persistentTree = defaultTree();
      persistentTree.sourceStamp = "a".repeat(64);
      persistentTree.root.comment = "First edit";
      persistentTree.dirty = true;
      treeStore = createTreeStore(undefined, persistentTree);
      await act(async () => {
        jotaiStore.set(tabsAtom, [tab], tabId);
      });
      await renderRealBoard();
      await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(saveButton()).not.toBeNull());

      // 3. Unmounting and remounting BoardAnalysis with the same store preserves the Save button.
      await act(async () => root.render(null));
      await renderRealBoard();
      expect(saveButton()).not.toBeNull();

      // 4. A later edit triggers a successful autosave write, which clears the failure; a subsequent
      //    dirty edit keeps Save hidden while its autosave write is in flight.
      await act(async () => {
        treeStore.getState().setComment("Saved edit");
      });
      await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => expect(treeStore.getState().dirty).toBe(false));
      expect(saveButton()).toBeNull();

      const nextWrite = Promise.withResolvers<{ stamp: string; revision: string }>();
      mocks.writeGame.mockReturnValueOnce(nextWrite.promise);
      await act(async () => {
        treeStore.getState().setComment("New dirty edit");
      });
      expect(treeStore.getState().dirty).toBe(true);
      await vi.waitFor(() => expect(mocks.writeGame).toHaveBeenCalledTimes(3));
      expect(saveButton()).toBeNull();
      await act(async () => {
        nextWrite.resolve({ stamp: "c".repeat(64), revision: "r2" });
      });
    } finally {
      mocks.realBoardControls = false;
    }
  });

  test("Save button visibility on BoardAnalysis honors hasPersistentOrigin && autoSave", async () => {
    mocks.realBoardControls = true;
    vi.stubGlobal(
      "matchMedia",
      vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    );
    const renderRealBoard = async () => {
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <JotaiProvider store={jotaiStore}>
              <TreeStateContext.Provider value={treeStore}>
                <WorkspaceTabScope tabId={tabId}>
                  <BoardAnalysis />
                </WorkspaceTabScope>
              </TreeStateContext.Provider>
            </JotaiProvider>
          </MantineProvider>,
        );
      });
    };
    const saveButton = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Board.Action.SavePGN"]');

    try {
      // (a) Dirty persistent file tab with autoSaveAtom = false shows Save.
      await act(async () => {
        jotaiStore.set(autoSaveAtom, false);
        jotaiStore.set(tabsAtom, [tab], tabId);
      });
      await renderRealBoard();
      expect(treeStore.getState().dirty).toBe(true);
      expect(saveButton()).not.toBeNull();
      expect(container.textContent).not.toContain("Board.SaveStatus.Saving");
      expect(container.textContent).not.toContain("Board.SaveStatus.Saved");
      await act(async () => root.render(null));

      // (b) Dirty tab with gameOrigin.kind === "none" and autoSaveAtom = true shows Save.
      await act(async () => {
        jotaiStore.set(autoSaveAtom, true);
        jotaiStore.set(tabsAtom, [{ ...tab, gameOrigin: { kind: "none" } }], tabId);
      });
      await renderRealBoard();
      expect(treeStore.getState().dirty).toBe(true);
      expect(saveButton()).not.toBeNull();
      expect(container.textContent).not.toContain("Board.SaveStatus.Saving");
      expect(container.textContent).not.toContain("Board.SaveStatus.Saved");
      await act(async () => root.render(null));

      // (c) Dirty persistent file tab with autoSaveAtom = true and no failure hides Save and
      //     shows Saving while dirty, then Saved once the autosave write settles.
      const pendingWrite = Promise.withResolvers<{ stamp: string; revision: string }>();
      mocks.writeGame.mockReturnValueOnce(pendingWrite.promise);
      await act(async () => {
        jotaiStore.set(autoSaveAtom, true);
        jotaiStore.set(tabsAtom, [tab], tabId);
      });
      await renderRealBoard();
      expect(treeStore.getState().dirty).toBe(true);
      expect(saveButton()).toBeNull();
      expect(container.textContent).toContain("Board.SaveStatus.Saving");
      expect(container.textContent).not.toContain("Board.SaveStatus.Saved");
      await act(async () => {
        pendingWrite.resolve({ stamp: "b".repeat(64), revision: "r1" });
      });
      await vi.waitFor(() => expect(treeStore.getState().dirty).toBe(false));
      expect(saveButton()).toBeNull();
      expect(container.textContent).toContain("Board.SaveStatus.Saved");
      expect(container.textContent).not.toContain("Board.SaveStatus.Saving");
    } finally {
      mocks.realBoardControls = false;
    }
  });

  test.each(["failure", "success"] as const)(
    "production autosave remains silent after its physical owner is superseded before %s",
    async (outcome) => {
      let resolveWrite!: (written: { stamp: string; revision: string }) => void;
      let rejectWrite!: (reason: unknown) => void;
      mocks.writeGame.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          resolveWrite = resolve;
          rejectWrite = reject;
        }),
      );
      await startAutosave();
      expect(mocks.writeGame).toHaveBeenCalledOnce();
      await act(async () => {
        jotaiStore.set(autoSaveAtom, false);
        jotaiStore.set(tabsAtom, [{ ...tab, treeKey: crypto.randomUUID() }], tabId);
        treeStore.getState().setComment("Newer owner comment");
        treeStore
          .getState()
          .setHeaders({ ...treeStore.getState().headers, event: "Newer owner header" });
        if (outcome === "failure")
          rejectWrite({
            tag: "backend-error",
            category: "io",
            message: "Obsolete autosave failed",
          });
        else resolveWrite({ stamp: "b".repeat(64), revision: "obsolete" });
      });
      expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
      expect(mocks.showNotification).not.toHaveBeenCalled();
      expect(treeStore.getState().dirty).toBe(true);
      expect(treeStore.getState().sourceStamp).toBe("a".repeat(64));
      expect(serializeStoreTree(treeStore)).toContain("Newer owner comment");
      expect(serializeStoreTree(treeStore)).toContain("Newer owner header");
      expect(mocks.writeGame).toHaveBeenCalledOnce();
    },
  );

  test("a Save conflict on a file-backed tab leaves the notice to the freshness panel", async () => {
    mocks.writeGame.mockResolvedValueOnce({ stamp: null, revision: null });

    await act(async () => {
      pressSave();
      await vi.waitFor(() => expect(getFileFreshness(tabId).state).toBe("unverified"));
    });

    expect(jotaiStore.get(tabsAtom)[0]?.gameOrigin.kind).toBe("file");
    expect(mocks.showNotification).not.toHaveBeenCalledWith({
      color: "danger",
      title: "Common.Error",
      message: "Tab.SaveMayHaveBeenWritten",
    });
  });

  test("a refused database user save preserves dirty edits without the uncertain-write toast", async () => {
    mocks.collectionForDatabase.mockReset().mockResolvedValue(null);
    mocks.writeDbGame.mockReset().mockRejectedValueOnce({
      tag: "backend-error",
      category: "stale-game",
      message: "stale game",
    });
    await act(async () => {
      updateTabById(
        (...args) => jotaiStore.set(tabsAtom, ...args),
        tabId,
        (previous) => ({
          ...previous,
          gameOrigin: {
            kind: "database",
            database: { id: { id: "cas-database" }, kind: "database" },
            gameId: 812,
          },
        }),
      );
    });
    await act(async () => {
      pressSave();
      await vi.waitFor(() => expect(getFileFreshness(tabId).state).toBe("conflict"));
    });
    expect(mocks.writeDbGame).toHaveBeenCalledOnce();
    expect(treeStore.getState().dirty).toBe(true);
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  test("a fresh toolbar save with uncertain readback preserves dirty edits and durably refuses another append", async () => {
    await initializeI18n();
    const destination = { id: { id: "picked-token" }, kind: "fileWorkspace" } as const;
    mocks.issuePgnExportDestination.mockResolvedValueOnce({
      handle: destination,
      displayName: "picked.pgn",
    });
    mocks.countPgnGames.mockResolvedValueOnce(4);
    mocks.writeGame.mockResolvedValueOnce({ stamp: null, revision: null });
    await act(async () => {
      jotaiStore.set(tabsAtom, [{ ...tab, gameOrigin: { kind: "none" } }], tabId);
      treeStore.getState().setSourceStamp(null);
      treeStore.getState().setComment("Fresh unsaved toolbar comment");
    });
    const pgn = serializeStoreTree(treeStore);
    await act(async () => {
      pressSave();
      await vi.waitFor(() => expect(mocks.showNotification).toHaveBeenCalled());
    });

    expect(mocks.issuePgnExportDestination).toHaveBeenCalledOnce();
    expect(mocks.issuePgnWorkspace).not.toHaveBeenCalled();
    expect(mocks.countPgnGames).toHaveBeenCalledWith(destination);
    expect(mocks.readGame).not.toHaveBeenCalled();
    expect(mocks.writeGame).toHaveBeenCalledWith(destination, 4, pgn, {
      kind: "append",
    });
    expectNotification({
      category: "applied-despite-error",
      message: i18n.t("FileFreshness.AppendMayHaveBeenAddedCheckFile", {
        action: i18n.t("Board.Database.Save"),
      }),
    });
    expect(jotaiStore.get(tabsAtom)[0]?.gameOrigin).toEqual({ kind: "none" });
    expect(treeStore.getState()).toMatchObject({
      dirty: true,
      sourceStamp: null,
      appendAttempted: true,
    });
    expect(serializeStoreTree(treeStore)).toBe(pgn);
    expect(tabStorage.flush()).toEqual([]);
    expect(new TabStorageRepository().read(getTabTreeKey(tab))?.state).toMatchObject({
      dirty: true,
      appendAttempted: true,
    });
    await act(async () => pressSave());
    expect(mocks.writeGame).toHaveBeenCalledOnce();
    expect(mocks.issuePgnExportDestination).toHaveBeenCalledOnce();
    expect(serializeStoreTree(treeStore)).toBe(pgn);
  });

  const awayTab: Tab = {
    name: "Away",
    value: "22222222-2222-4222-8222-222222222222",
    type: "new",
    gameOrigin: { kind: "none" },
  };
  type Written = { stamp: string | null; revision: string | null };
  function held<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
      resolve = done;
      reject = fail;
    });
    return { promise, resolve, reject };
  }
  async function composed() {
    await act(async () => {
      treeStore.setState({ dirty: false });
      jotaiStore.set(tabsAtom, [tab, awayTab], tabId);
      root.render(
        <JotaiProvider store={jotaiStore}>
          <ComposedBoardHarness />
        </JotaiProvider>,
      );
    });
    expect(createTreeStore(tabId)).toBe(treeStore);
    expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
  }
  async function activate() {
    await act(async () => {
      const button = container.querySelector<HTMLButtonElement>('[data-testid="add-game"]');
      if (button) button.click();
      else mocks.addGameActivation?.();
    });
  }
  async function navigate(id: string) {
    await act(async () => {
      expect(jotaiStore.set(activeTabAtom, id)).toBe(true);
    });
    expect(container.querySelector("[data-file-freshness]") !== null).toBe(id !== awayTab.value);
    expect(container.querySelector('[data-testid="away"]') !== null).toBe(id === awayTab.value);
  }
  function expectPending() {
    expect(container.querySelector('[data-testid="add-game"]')).toBeNull();
    expect(container.textContent).toContain("FileFreshness.AddingGame");
    expect(container.querySelector('[data-file-freshness^="appending:"]')).not.toBeNull();
  }
  function expectCompleted() {
    expect(jotaiStore.get(tabsAtom)[0]?.gameOrigin).toMatchObject({
      kind: "file",
      gameNumber: 3,
      file: { numGames: 4 },
    });
    expect(treeStore.getState()).toMatchObject({
      dirty: false,
      sourceStamp: "b".repeat(64),
      headers: { event: "?" },
      root: { children: [], comment: "" },
    });
    expect(getFileFreshness(tabId)).toMatchObject({ state: "verified", verifiedRevision: "added" });
    expect(
      new TabStorageRepository().read(getTabTreeKey(jotaiStore.get(tabsAtom)[0]!))?.state,
    ).toMatchObject({ sourceStamp: "b".repeat(64), headers: { event: "?" } });
  }
  function startOrdinarySave() {
    return saveToFile({
      tab: jotaiStore.get(currentTabAtom),
      store: treeStore,
      getTab: (id) => jotaiStore.get(tabsAtom).find((owner) => owner.value === id),
      updateTab: (id, update) =>
        updateTabById((next) => jotaiStore.set(tabsAtom, next), id, update),
      isUserSave: true,
    });
  }
  async function replaceOwner() {
    const owner = jotaiStore.get(tabsAtom)[0]!;
    if (!isFileBackedTab(owner)) throw new Error("Expected file owner");
    const candidate = defaultTree();
    candidate.headers.event = "Replacement event";
    candidate.root.comment = "Replacement comment";
    candidate.sourceStamp = "c".repeat(64);
    await act(async () => {
      const replacement = replaceFileGame({
        store: jotaiStore,
        owner,
        treeStore,
        snapshot: treeStore.getState(),
        tree: candidate,
        page: 1,
        isCurrent: () => true,
      });
      expect(replacement.kind).toBe("committed");
      setFileFreshness(tabId, "verified", {
        verifiedRevision: "replacement",
        errorMessage: "replacement diagnostic",
      });
      expect(
        jotaiStore.set(tabsAtom, (owners) =>
          owners.map((live) =>
            live.value === tabId ? { ...live, name: "Replacement metadata" } : live,
          ),
        ),
      ).toBe(true);
    });
    const live = jotaiStore.get(tabsAtom)[0]!;
    expect(live.value).toBe(owner.value);
    expect(live.gameOrigin).toEqual(owner.gameOrigin);
    expect(getTabTreeKey(live)).not.toBe(getTabTreeKey(owner));
    expect(createTreeStore(tabId)).toBe(treeStore);
    expect(tabStorage.flush()).toEqual([]);
    return {
      state: treeStore.getState(),
      freshness: getFileFreshness(tabId),
      tabs: jotaiStore.get(tabsAtom),
      bytes: sessionStorage.getItem(getTabTreeKey(live)),
      workspace: sessionStorage.getItem(WORKSPACE_STORAGE_KEY),
      key: getTabTreeKey(live),
    };
  }
  function expectReplacement(replacement: Awaited<ReturnType<typeof replaceOwner>>) {
    expect(treeStore.getState()).toBe(replacement.state);
    expect(getFileFreshness(tabId)).toBe(replacement.freshness);
    expect(jotaiStore.get(tabsAtom)[0]?.gameOrigin).toEqual(replacement.tabs[0]?.gameOrigin);
    expect(jotaiStore.get(tabsAtom)).toBe(replacement.tabs);
    expect(sessionStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe(replacement.workspace);
    expect(replacement.bytes).not.toBeNull();
    expect(tabStorage.flush()).toEqual([]);
    expect(sessionStorage.getItem(replacement.key)).toBe(replacement.bytes);
    expect(new TabStorageRepository().read(replacement.key)?.state).toMatchObject({
      headers: { event: "Replacement event" },
      root: { comment: "Replacement comment" },
      sourceStamp: "c".repeat(64),
    });
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
    expect(mocks.showNotification).not.toHaveBeenCalled();
  }

  test("composed Add Game withholds its real board and completes its own blank tree", async () => {
    const write = held<Written>();
    mocks.writeGame.mockReturnValueOnce(write.promise);
    await composed();
    await activate();
    expectPending();
    expect(mocks.writeGame).toHaveBeenCalledWith(fileHandle, 3, defaultPGN(), { kind: "append" });
    await act(async () => write.resolve({ stamp: "b".repeat(64), revision: "added" }));
    expectCompleted();
    expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
    expect(mocks.showNotification).not.toHaveBeenCalled();
  });

  function coldPair() {
    const workspace = deserializeStorageValue<{ tabs: Tab[] }>(
      sessionStorage.getItem(WORKSPACE_STORAGE_KEY)!,
    )!;
    const owner = workspace.tabs.find((current) => current.value === tabId)!;
    return { owner, tree: new TabStorageRepository().read(getTabTreeKey(owner), true)?.state };
  }

  async function queuedCleanSave() {
    await composed();
    await act(async () => {
      treeStore.getState().setComment("Original durable dirty game");
      tabStorage.seed(tabId, treeStore.getState());
    });
    const bytes = sessionStorage.getItem(tabId);
    mocks.writeGame.mockResolvedValueOnce({ stamp: "d".repeat(64), revision: "saved" });
    await act(async () => expect(await startOrdinarySave()).toBe("saved"));
    expect(treeStore.getState()).toMatchObject({ dirty: false, sourceStamp: "d".repeat(64) });
    expect(sessionStorage.getItem(tabId)).toBe(bytes);
    expect(new TabStorageRepository().read(tabId)?.state).toMatchObject({
      dirty: true,
      root: { comment: "Original durable dirty game" },
      sourceStamp: "a".repeat(64),
    });
    expect(tabStorage.read(tabId)?.state).toMatchObject({
      dirty: false,
      sourceStamp: "d".repeat(64),
    });
    return { bytes, pending: tabStorage.read(tabId)?.state };
  }

  test("composed accepted Add Game has an immediate cold blank pair despite refused old pending writes", async () => {
    await queuedCleanSave();
    const write = held<Written>();
    mocks.writeGame.mockReturnValueOnce(write.promise);
    await activate();
    expectPending();
    await act(async () => write.resolve({ stamp: "b".repeat(64), revision: "added" }));
    const cold = coldPair();
    expect(cold.owner.gameOrigin).toMatchObject({
      kind: "file",
      gameNumber: 3,
      file: { numGames: 4 },
    });
    expect(cold.tree).toMatchObject({
      dirty: false,
      root: { children: [], comment: "" },
      headers: { event: "?" },
      sourceStamp: "b".repeat(64),
    });
    expectCompleted();
    expect(getTabTreeKey(cold.owner)).not.toBe(tabId);
    const originalSet = Storage.prototype.setItem;
    const refuseOld = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (key === tabId) throw new DOMException("Old writes refused", "QuotaExceededError");
        return originalSet.call(this, key, value);
      });
    try {
      expect(tabStorage.flush()).toEqual([]);
      expect(coldPair()).toMatchObject(cold);
      expect(mocks.showNotification).not.toHaveBeenCalled();
    } finally {
      refuseOld.mockRestore();
    }
  });

  test.each(["tree", "workspace"] as const)(
    "composed accepted Add Game refuses %s admission and retains the old pair and pending Save bytes",
    async (stage) => {
      const old = await queuedCleanSave();
      const owners = jotaiStore.get(tabsAtom);
      const workspace = sessionStorage.getItem(WORKSPACE_STORAGE_KEY);
      const state = treeStore.getState();
      const write = held<Written>();
      mocks.writeGame.mockReturnValueOnce(write.promise);
      await activate();
      const originalSet = Storage.prototype.setItem;
      const refused = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
          if (
            stage === "workspace"
              ? key === WORKSPACE_STORAGE_KEY
              : /^[0-9a-f-]{36}$/.test(key) && key !== tabId
          )
            throw new DOMException("Admission refused", "QuotaExceededError");
          return originalSet.call(this, key, value);
        });
      try {
        await act(async () => write.resolve({ stamp: "b".repeat(64), revision: "added" }));
        expect(coldPair().owner.gameOrigin).toEqual(tab.gameOrigin);
        expect(coldPair().tree).toMatchObject({
          dirty: true,
          root: { comment: "Original durable dirty game" },
          sourceStamp: "a".repeat(64),
        });
        expect(jotaiStore.get(tabsAtom)).toBe(owners);
        expect(sessionStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe(workspace);
        expect(sessionStorage.getItem(tabId)).toBe(old.bytes);
        expect(tabStorage.read(tabId)?.state).toEqual(old.pending);
        expect(treeStore.getState()).toBe(state);
        expect(getFileFreshness(tabId).state).toBe("unverified");
        expect(container.textContent).not.toContain("FileFreshness.AddingGame");
        expect(mocks.countPgnGames).not.toHaveBeenCalled();
        expect(mocks.showNotification).toHaveBeenCalledOnce();
      } finally {
        refused.mockRestore();
      }
      await act(async () => setFileFreshness(tabId, "verified", { verifiedRevision: "saved" }));
      await activate();
      expect(mocks.writeGame).toHaveBeenCalledTimes(3);
      expect(getFileFreshness(tabId).state).toBe("verified");
    },
  );

  test.each(["workspace", "tree"] as const)(
    "composed Add Game settles admitted successor after actual %s subscriber failure and completed reconciliation",
    async (subscriber) => {
      const old = await queuedCleanSave();
      mocks.countPgnGames.mockResolvedValueOnce(99);
      const write = held<Written>();
      mocks.writeGame.mockReturnValueOnce(write.promise);
      await activate();
      let threw = false;
      const listener = () => {
        if (threw || treeStore.getState().sourceStamp !== "b".repeat(64)) return;
        threw = true;
        expect(jotaiStore.get(tabsAtom)[0]?.gameOrigin).toMatchObject({ gameNumber: 3 });
        throw new Error("Retarget follow-up failed at /private/game.pgn token=secret");
      };
      const unsubscribe =
        subscriber === "workspace"
          ? jotaiStore.sub(tabsAtom, listener)
          : treeStore.subscribe(listener);
      const read = held<{ pgn: string; stamp: string; revision: string; present: boolean }>();
      const oldPgn = '[Event "Previous page"]\n\n1. e4 *';
      const admittedPgn = '[Event "Admitted page"]\n\n*';
      mocks.readGame.mockImplementation((_handle, page, options) => {
        if (page === 3) {
          options?.signal.addEventListener(
            "abort",
            () => read.reject({ category: "cancellation", message: "Cancellation" }),
            { once: true },
          );
          return read.promise;
        }
        return Promise.resolve({
          pgn: oldPgn,
          stamp: "c".repeat(64),
          revision: "wrong-page",
          present: true,
        });
      });
      mocks.parsePGN.mockImplementation(async (pgn) => {
        const tree = defaultTree();
        tree.headers.event =
          pgn === oldPgn ? "Previous page" : pgn === admittedPgn ? "Admitted page" : "?";
        tree.root.comment =
          pgn === oldPgn ? "Previous-page content must not reach admitted key" : "";
        return tree;
      });
      try {
        await act(async () => write.resolve({ stamp: "b".repeat(64), revision: "added" }));
        const cold = coldPair();
        expect(cold.owner.gameOrigin).toMatchObject({ gameNumber: 3, file: { numGames: 4 } });
        expect(cold.tree).toMatchObject({
          root: { children: [], comment: "" },
          headers: { event: "?" },
          sourceStamp: "b".repeat(64),
        });
        expect(sessionStorage.getItem(tabId)).toBe(old.bytes);
        expect(tabStorage.read(tabId)?.state).toEqual(old.pending);
        expect(threw).toBe(true);
        expect(jotaiStore.get(tabsAtom)[0]).toEqual(cold.owner);
        expect(treeStore.getState()).toMatchObject(cold.tree!);
        expect(mocks.countPgnGames).not.toHaveBeenCalled();
        expect(getFileFreshness(tabId).state).toBe("unverified");
        expect(container.textContent).not.toContain("FileFreshness.AddingGame");
        expect(mocks.showNotification).toHaveBeenCalledOnce();
        expect(mocks.showNotification.mock.calls[0]?.[0].message).toContain(
          "FileFreshness.AddGameMayHaveBeenAdded",
        );
        const cause = mocks.notifyUnlessCancelled.mock.calls[0]?.[1];
        expect(cause).toMatchObject({ category: "unexpected" });
        const message = `FileFreshness.AddGameMayHaveBeenAdded ${subscriber === "workspace" ? "Aggregate error: " : ""}Retarget follow-up failed at [path] token=[redacted]`;
        expect(normalizeError(cause).message).toBe(message);
        expect(mocks.showNotification.mock.calls[0]?.[0].message).toBe(message);
        expect(getAddGameLease(treeStore)).toBeNull();
        expect(mocks.readGame.mock.calls.map(([, page]) => page)).toEqual([1, 3]);
        await act(async () =>
          read.resolve({
            pgn: admittedPgn,
            stamp: "c".repeat(64),
            revision: "reconciled",
            present: true,
          }),
        );
        expect(getFileFreshness(tabId)).toMatchObject({
          state: "verified",
          verifiedRevision: "reconciled",
        });
        expect(tabStorage.flush()).toEqual([]);
        // The reconciled install carries the derived title over to the admitted game's headers.
        expect(coldPair()).toMatchObject({
          owner: { ...cold.owner, name: "Admitted page" },
          tree: {
            headers: { event: "Admitted page" },
            root: { comment: "", children: [] },
            sourceStamp: "c".repeat(64),
          },
        });
        await navigate(awayTab.value);
        await navigate(tabId);
        expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
        await activate();
        expect(getFileFreshness(tabId).state).toBe("verified");
      } finally {
        unsubscribe();
        await act(async () =>
          read.resolve({
            pgn: admittedPgn,
            stamp: "c".repeat(64),
            revision: "reconciled",
            present: true,
          }),
        );
      }
    },
  );

  test("composed reconciliation after an installed observer failure preserves the admitted cold page content", async () => {
    await queuedCleanSave();
    const oldPgn = '[Event "Previous page"]\n\n1. e4 *';
    const admittedPgn = '[Event "Admitted page"]\n\n*';
    mocks.readGame.mockImplementation(async (_handle, page) => ({
      pgn: page === 3 ? admittedPgn : oldPgn,
      stamp: "c".repeat(64),
      revision: "reconciled",
      present: true,
    }));
    mocks.parsePGN.mockImplementation(async (pgn) => {
      const tree = defaultTree();
      tree.headers.event =
        pgn === oldPgn ? "Previous page" : pgn === admittedPgn ? "Admitted page" : "?";
      tree.root.comment = pgn === oldPgn ? "Previous-page content" : "";
      return tree;
    });
    const write = held<Written>();
    mocks.writeGame.mockReturnValueOnce(write.promise);
    await activate();
    let threw = false;
    const unsubscribe = treeStore.subscribe(() => {
      if (threw || treeStore.getState().sourceStamp !== "b".repeat(64)) return;
      threw = true;
      throw new Error("Installed observer failed");
    });
    try {
      await act(async () => write.resolve({ stamp: "b".repeat(64), revision: "added" }));
      expect(threw).toBe(true);
      expect(tabStorage.flush()).toEqual([]);
      const cold = coldPair();
      expect((cold.tree as ReturnType<typeof defaultTree> | undefined)?.root.comment).toBe("");
      expect(cold.tree).toMatchObject({
        headers: { event: "Admitted page" },
        sourceStamp: "c".repeat(64),
        dirty: false,
      });
      expect(cold.owner.gameOrigin).toMatchObject({ gameNumber: 3, file: { numGames: 4 } });
      expect(treeStore.getState()).toMatchObject(cold.tree!);
      expect(jotaiStore.get(tabsAtom)[0]).toEqual(cold.owner);
      expect(getFileFreshness(tabId)).toMatchObject({
        state: "verified",
        verifiedRevision: "reconciled",
      });
      expect(mocks.showNotification).toHaveBeenCalledOnce();
    } finally {
      unsubscribe();
    }
  });

  test.each([
    "workspace-replacement",
    "tree-replacement",
    "workspace-removal",
    "tree-removal",
  ] as const)(
    "composed Add Game remains silent after reentrant %s subscriber failure",
    async (scenario) => {
      await queuedCleanSave();
      const write = held<Written>();
      mocks.writeGame.mockReturnValueOnce(write.promise);
      await activate();
      let reentered = false;
      let foreign: Tab | undefined;
      let replacementKind: string | undefined;
      const listener = () => {
        if (reentered || treeStore.getState().sourceStamp !== "b".repeat(64)) return;
        reentered = true;
        const admitted = jotaiStore.get(tabsAtom).find((current) => current.value === tabId)!;
        if (!isFileBackedTab(admitted)) throw new Error("Expected canonical admitted owner");
        if (scenario.endsWith("removal")) {
          jotaiStore.set(closeWorkspaceTabAtom, tabId);
        } else {
          const tree = defaultTree();
          tree.headers.event = "Foreign replacement";
          tree.sourceStamp = "f".repeat(64);
          replacementKind = replaceFileGame({
            store: jotaiStore,
            owner: admitted,
            treeStore,
            snapshot: treeStore.getState(),
            tree,
            page: 0,
            isCurrent: () => true,
          }).kind;
          foreign = jotaiStore.get(tabsAtom).find((current) => current.value === tabId);
        }
        setFileFreshness(tabId, "verified", { verifiedRevision: "foreign" });
        throw new Error("Foreign observer failed");
      };
      const unsubscribe = scenario.startsWith("workspace")
        ? jotaiStore.sub(tabsAtom, listener)
        : treeStore.subscribe(listener);
      try {
        await act(async () => write.resolve({ stamp: "b".repeat(64), revision: "added" }));
        expect(reentered).toBe(true);
        expect(replacementKind).toBe(scenario.endsWith("removal") ? undefined : "committed");
        expect(jotaiStore.get(tabsAtom).find((current) => current.value === tabId)).toEqual(
          foreign,
        );
        expect(getFileFreshness(tabId)).toMatchObject({
          state: "verified",
          verifiedRevision: "foreign",
        });
        expect(mocks.showNotification).not.toHaveBeenCalled();
        expect(mocks.countPgnGames).not.toHaveBeenCalled();
        expect(mocks.readGame).toHaveBeenCalledExactlyOnceWith(fileHandle, 1, undefined);
        expect(tabStorage.flush()).toEqual([]);
        const durable = deserializeStorageValue<{ tabs: Tab[] }>(
          sessionStorage.getItem(WORKSPACE_STORAGE_KEY)!,
        )!;
        expect(durable.tabs.find((current) => current.value === tabId)).toEqual(foreign);
        const foreignCold = foreign
          ? (coldPair().tree as ReturnType<typeof defaultTree>)
          : undefined;
        expect(foreignCold?.headers.event).toBe(foreign ? "Foreign replacement" : undefined);
        expect(foreignCold?.sourceStamp).toBe(foreign ? "f".repeat(64) : undefined);
      } finally {
        unsubscribe();
      }
    },
  );

  test.each(["stale-game", "unknown-fulfillment"] as const)(
    "composed %s count publication refusal preserves the old count and truthful notifications",
    async (outcome) => {
      await composed();
      const old = coldPair();
      const workspace = sessionStorage.getItem(WORKSPACE_STORAGE_KEY);
      const count = held<number>();
      mocks.countPgnGames.mockReturnValueOnce(count.promise);
      if (outcome === "stale-game")
        mocks.writeGame.mockRejectedValueOnce({
          tag: "backend-error",
          category: "stale-game",
          message: "Stale append index",
        });
      else mocks.writeGame.mockResolvedValueOnce({ stamp: null, revision: null });
      await activate();
      const originalSet = Storage.prototype.setItem;
      const refused = vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
          if (key === WORKSPACE_STORAGE_KEY)
            throw new DOMException("Count refused", "QuotaExceededError");
          return originalSet.call(this, key, value);
        });
      try {
        await act(async () => count.resolve(99));
        expect(jotaiStore.get(tabsAtom)[0]?.gameOrigin).toEqual(tab.gameOrigin);
        expect(sessionStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe(workspace);
        expect(coldPair()).toEqual(old);
        expect(getFileFreshness(tabId).state).toBe("unverified");
        expect(container.textContent).not.toContain("FileFreshness.AddingGame");
        const storageMessage = expect.stringContaining("session storage is full");
        expect(mocks.showNotification.mock.calls.map(([notice]) => notice.message)).toEqual(
          outcome === "stale-game"
            ? [storageMessage]
            : [storageMessage, "FileFreshness.AddGameMayHaveBeenAdded"],
        );
        expect(
          mocks.notifyUnlessCancelled.mock.calls.some(([, error]) => error === undefined),
        ).toBe(false);
        expect(mocks.countPgnGames).toHaveBeenCalledOnce();
      } finally {
        refused.mockRestore();
      }
    },
  );

  test("composed Add Game settles while its gate is absent and returns to the completed board", async () => {
    const write = held<Written>();
    mocks.writeGame.mockReturnValueOnce(write.promise);
    await composed();
    await activate();
    expectPending();
    await navigate(awayTab.value);
    await act(async () => write.resolve({ stamp: "b".repeat(64), revision: "added" }));
    expectCompleted();
    expect(container.textContent).toBe("away");
    expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
    await navigate(tabId);
    expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
    expectCompleted();
  });

  test("composed held parsing remains single-flight after navigation and remount", async () => {
    const parse = held<ReturnType<typeof defaultTree>>();
    mocks.parsePGN.mockReturnValueOnce(parse.promise);
    await composed();
    await activate();
    expectPending();
    await navigate(awayTab.value);
    await navigate(tabId);
    expectPending();
    await activate();
    expect(mocks.parsePGN).toHaveBeenCalledOnce();
    expect(mocks.writeGame).not.toHaveBeenCalled();
    await act(async () => parse.resolve(defaultTree()));
    expect(mocks.writeGame).toHaveBeenCalledOnce();
    expect(getFileFreshness(tabId).state).toBe("verified");
  });

  test("composed synchronous Add Game admission precedes parsing and rejects a second activation", async () => {
    const parse = held<ReturnType<typeof defaultTree>>();
    mocks.parsePGN.mockReturnValueOnce(parse.promise);
    await composed();
    await act(async () => {
      mocks.addGameActivation?.();
      mocks.addGameActivation?.();
    });
    expect(mocks.parsePGN).toHaveBeenCalledOnce();
    expectPending();
    await act(async () => parse.resolve(defaultTree()));
    expect(mocks.writeGame).toHaveBeenCalledOnce();
  });

  test("composed real Board Save hotkey preserves its stamp while pending Add Game survives remount", async () => {
    const save = held<Written>();
    const parse = held<ReturnType<typeof defaultTree>>();
    mocks.writeGame.mockReturnValueOnce(save.promise);
    mocks.parsePGN.mockReturnValueOnce(parse.promise);
    await composed();
    await act(async () => {
      pressSave();
    });
    expect(mocks.writeGame).toHaveBeenCalledOnce();
    await activate();
    await navigate(awayTab.value);
    await act(async () => save.resolve({ stamp: "d".repeat(64), revision: "hotkey-saved" }));
    expect(treeStore.getState()).toMatchObject({ dirty: false, sourceStamp: "d".repeat(64) });
    const saved = getFileFreshness(tabId);
    expect(saved).toMatchObject({ state: "verified", verifiedRevision: "hotkey-saved" });
    await navigate(tabId);
    expectPending();
    await activate();
    expect(mocks.parsePGN).toHaveBeenCalledOnce();
    expect(mocks.writeGame).toHaveBeenCalledOnce();
    expect(getFileFreshness(tabId)).toBe(saved);
    expect(treeStore.getState().sourceStamp).toBe("d".repeat(64));
    await act(async () => parse.resolve(defaultTree()));
    expect(mocks.writeGame).toHaveBeenCalledTimes(2);
    expect(treeStore.getState().sourceStamp).toBe("b".repeat(64));
    expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
  });

  test("composed active parse failure restores the board, reports its typed error and releases admission", async () => {
    mocks.parsePGN.mockRejectedValueOnce({
      tag: "backend-error",
      category: "invalid-input",
      message: "Blank parse failed",
    });
    await composed();
    await activate();
    expect(getFileFreshness(tabId)).toMatchObject({
      state: "verified",
      verifiedRevision: "original-revision",
    });
    expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
    expectNotification(
      normalizeError({
        tag: "backend-error",
        category: "invalid-input",
        message: "Blank parse failed",
      }),
    );
    expect(mocks.writeGame).not.toHaveBeenCalled();
    await activate();
    expect(mocks.parsePGN).toHaveBeenCalledTimes(2);
    expect(mocks.writeGame).toHaveBeenCalledOnce();
  });

  test("composed successful Add Game preserves current unrelated tab and file metadata", async () => {
    const write = held<Written>();
    mocks.writeGame.mockReturnValueOnce(write.promise);
    await composed();
    await activate();
    await act(async () => {
      expect(
        jotaiStore.set(tabsAtom, (owners) =>
          owners.map((owner) =>
            isFileBackedTab(owner)
              ? {
                  ...owner,
                  name: "Renamed while adding",
                  gameOrigin: {
                    ...owner.gameOrigin,
                    file: {
                      ...owner.gameOrigin.file,
                      name: "Current file name",
                      lastModified: 99,
                      metadata: { type: "repertoire", tags: ["current tag"] },
                    },
                  },
                }
              : owner,
          ),
        ),
      ).toBe(true);
      write.resolve({ stamp: "b".repeat(64), revision: "added" });
    });
    expectCompleted();
    expect(jotaiStore.get(tabsAtom)[0]).toMatchObject({
      name: "Current file name",
      gameOrigin: {
        file: {
          name: "Current file name",
          lastModified: 99,
          metadata: { type: "repertoire", tags: ["current tag"] },
        },
      },
    });
  });

  test("composed cached-store replacement defeats Add Game even when logical and physical references match", async () => {
    const parse = held<ReturnType<typeof defaultTree>>();
    mocks.parsePGN.mockReturnValueOnce(parse.promise);
    await composed();
    await activate();
    await navigate(awayTab.value);
    const retired = treeStore;
    expect(tabStorage.flush()).toEqual([]);
    closeTreeStore(tabId);
    const candidate = defaultTree();
    candidate.headers.event = "New cached owner";
    candidate.sourceStamp = "c".repeat(64);
    tabStorage.seed(tabId, candidate);
    treeStore = createTreeStore(tabId);
    setFileFreshness(tabId, "verified", { verifiedRevision: "new-cache" });
    expect(treeStore).not.toBe(retired);
    const state = treeStore.getState();
    const freshness = getFileFreshness(tabId);
    const owners = jotaiStore.get(tabsAtom);
    const bytes = sessionStorage.getItem(tabId);
    await act(async () => parse.resolve(defaultTree()));
    expect(mocks.writeGame).not.toHaveBeenCalled();
    expect(treeStore.getState()).toBe(state);
    expect(getFileFreshness(tabId)).toBe(freshness);
    expect(jotaiStore.get(tabsAtom)).toBe(owners);
    expect(tabStorage.flush()).toEqual([]);
    expect(sessionStorage.getItem(tabId)).toBe(bytes);
    await navigate(tabId);
    expect(treeStore.getState().headers.event).toBe("New cached owner");
    expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
  });

  test.each(["success", "conflict", "unavailable", "unknown-write", "io"] as const)(
    "composed competing Save %s cannot release admission and its result survives inactive parse failure",
    async (outcome) => {
      const save = held<Written>();
      const parse = held<ReturnType<typeof defaultTree>>();
      mocks.writeGame.mockReturnValueOnce(save.promise);
      mocks.parsePGN.mockReturnValueOnce(parse.promise);
      await composed();
      const saving = startOrdinarySave();
      await vi.waitFor(() =>
        expect(mocks.writeGame).toHaveBeenCalledWith(fileHandle, 1, expect.any(String), {
          kind: "game",
          stamp: "a".repeat(64),
        }),
      );
      await activate();
      await navigate(awayTab.value);
      let result: Awaited<ReturnType<typeof saveToFile>>;
      await act(async () => {
        if (outcome === "success") save.resolve({ stamp: "d".repeat(64), revision: "saved" });
        else if (outcome === "unknown-write") save.resolve({ stamp: null, revision: null });
        else
          save.reject({
            tag: "backend-error",
            category: outcome === "unavailable" ? "missing-resource" : outcome,
            message: "Competing Save diagnostic",
          });
        result = await saving;
      });
      const expectedFailure = expect.objectContaining({
        status: "failed",
        error: expect.objectContaining({ message: "Competing Save diagnostic" }),
      });
      expect(result!).toEqual(
        outcome === "success"
          ? "saved"
          : outcome === "unavailable" || outcome === "unknown-write"
            ? "conflict"
            : expectedFailure,
      );
      const savedTree = treeStore.getState();
      const savedFreshness = getFileFreshness(tabId);
      expect(savedTree.sourceStamp).toBe(
        outcome === "success"
          ? "d".repeat(64)
          : outcome === "unknown-write"
            ? null
            : "a".repeat(64),
      );
      expect(savedFreshness).toMatchObject({
        state:
          outcome === "success"
            ? "verified"
            : outcome === "unavailable"
              ? "unavailable"
              : outcome === "io"
                ? "appending"
                : "unverified",
        verifiedRevision: outcome === "success" ? "saved" : null,
        errorMessage: outcome === "conflict" ? "Competing Save diagnostic" : null,
      });
      await navigate(tabId);
      expectPending();
      await activate();
      expect(mocks.parsePGN).toHaveBeenCalledOnce();
      expect(mocks.writeGame).toHaveBeenCalledOnce();
      expect(mocks.readGame).toHaveBeenCalledExactlyOnceWith(fileHandle, 1, undefined);
      expect(treeStore.getState().sourceStamp).toBe(savedTree.sourceStamp);
      await navigate(awayTab.value);
      await act(async () => parse.reject(new Error("Inactive parse failure")));
      expect(treeStore.getState()).toBe(savedTree);
      expect(getFileFreshness(tabId).verifiedRevision).toBe(
        outcome === "io" ? "original-revision" : savedFreshness.verifiedRevision,
      );
      expect(getFileFreshness(tabId) === savedFreshness).toBe(outcome !== "io");
      expect(getFileFreshness(tabId)).toMatchObject(
        outcome === "io"
          ? { state: "verified", verifiedRevision: "original-revision" }
          : savedFreshness,
      );
      expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
      expect(mocks.showNotification).not.toHaveBeenCalled();
      await navigate(tabId);
      expect(container.textContent).not.toContain("FileFreshness.AddingGame");
      expect(container.textContent?.includes("Competing Save diagnostic")).toBe(
        outcome === "conflict",
      );
    },
  );

  test.each([
    "parse-failure",
    "unknown-stamp",
    "unknown-revision",
    "write-failure",
    "count-failure",
    "durable-refusal",
  ] as const)(
    "composed inactive %s reaches terminal freshness without obsolete view notifications",
    async (outcome) => {
      const parse = held<ReturnType<typeof defaultTree>>();
      const write = held<Written>();
      mocks.parsePGN.mockReturnValueOnce(parse.promise);
      mocks.writeGame.mockReturnValueOnce(write.promise);
      if (outcome === "count-failure")
        mocks.countPgnGames.mockRejectedValueOnce(new Error("Inactive count failure"));
      await composed();
      await activate();
      await navigate(awayTab.value);
      if (outcome === "parse-failure")
        await act(async () => parse.reject(new Error("Inactive parse failure")));
      else {
        await act(async () => parse.resolve(defaultTree()));
        const originalSet = Storage.prototype.setItem;
        const refuse =
          outcome === "durable-refusal"
            ? vi
                .spyOn(Storage.prototype, "setItem")
                .mockImplementation(function (this: Storage, key, value) {
                  if (key === WORKSPACE_STORAGE_KEY)
                    throw new DOMException("Workspace refused", "QuotaExceededError");
                  return originalSet.call(this, key, value);
                })
            : undefined;
        await act(async () => {
          if (outcome === "write-failure") write.reject(new Error("Inactive write failure"));
          else
            write.resolve({
              stamp:
                outcome === "unknown-stamp" || outcome === "count-failure" ? null : "b".repeat(64),
              revision: outcome === "unknown-revision" ? null : "added",
            });
        });
        refuse?.mockRestore();
      }
      expect(container.textContent).toBe("away");
      expect(getFileFreshness(tabId).state).toBe(
        outcome === "parse-failure" ? "verified" : "unverified",
      );
      expect(treeStore.getState()).toMatchObject({
        sourceStamp: "a".repeat(64),
        headers: { event: "Keep this tree" },
      });
      expect(jotaiStore.get(tabsAtom)[0]?.gameOrigin).toMatchObject({ gameNumber: 1 });
      // Workspace refusal retains the pre-existing global persistence diagnostic. The obsolete
      // Add Game view emits no operation notification of its own.
      expect(
        mocks.notifyUnlessCancelled.mock.calls.filter(([, error]) =>
          normalizeError(error).message.startsWith("FileFreshness."),
        ),
      ).toEqual([]);
      expect(mocks.showNotification).toHaveBeenCalledTimes(outcome === "durable-refusal" ? 1 : 0);
      await navigate(tabId);
      expect(container.textContent).not.toContain("FileFreshness.AddingGame");
      expect(container.querySelector('[data-testid="add-game"]') !== null).toBe(
        outcome === "parse-failure",
      );
    },
  );

  test.each([
    "parse-success",
    "parse-failure",
    "write-success",
    "write-unknown",
    "write-failure",
    "count-success",
    "count-failure",
  ] as const)(
    "composed durable physical-only replacement silences obsolete Add Game %s",
    async (boundary) => {
      const parse = held<ReturnType<typeof defaultTree>>();
      const write = held<Written>();
      const count = held<number>();
      if (boundary.startsWith("parse")) mocks.parsePGN.mockReturnValueOnce(parse.promise);
      else mocks.writeGame.mockReturnValueOnce(write.promise);
      if (boundary.startsWith("count")) mocks.countPgnGames.mockReturnValueOnce(count.promise);
      await composed();
      await activate();
      if (boundary.startsWith("count"))
        await act(async () => write.resolve({ stamp: null, revision: null }));
      const replacement = await replaceOwner();
      await act(async () => {
        if (boundary === "parse-success") parse.resolve(defaultTree());
        if (boundary === "parse-failure") parse.reject(new Error("Obsolete parse"));
        if (boundary === "write-success")
          write.resolve({ stamp: "b".repeat(64), revision: "obsolete" });
        if (boundary === "write-unknown") write.resolve({ stamp: null, revision: null });
        if (boundary === "write-failure") write.reject(new Error("Obsolete write"));
        if (boundary === "count-success") count.resolve(99);
        if (boundary === "count-failure") count.reject(new Error("Obsolete count"));
      });
      expectReplacement(replacement);
      expect(mocks.writeGame).toHaveBeenCalledTimes(boundary.startsWith("parse") ? 0 : 1);
      expect(mocks.countPgnGames).toHaveBeenCalledTimes(boundary.startsWith("count") ? 1 : 0);
      expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
    },
  );

  test.each(["parse", "write", "count"] as const)(
    "composed actual tab removal suppresses the held %s continuation",
    async (boundary) => {
      const parse = held<ReturnType<typeof defaultTree>>();
      const write = held<Written>();
      const count = held<number>();
      if (boundary === "parse") mocks.parsePGN.mockReturnValueOnce(parse.promise);
      else mocks.writeGame.mockReturnValueOnce(write.promise);
      if (boundary === "count") mocks.countPgnGames.mockReturnValueOnce(count.promise);
      await composed();
      await activate();
      if (boundary === "count")
        await act(async () => write.resolve({ stamp: null, revision: null }));
      await act(async () => {
        expect(jotaiStore.set(closeWorkspaceTabAtom, tabId)).toBe(true);
        closeTreeStore(tabId);
      });
      const owners = jotaiStore.get(tabsAtom);
      const bytes = sessionStorage.getItem(WORKSPACE_STORAGE_KEY);
      const state = treeStore.getState();
      const freshness = getFileFreshness(tabId);
      await act(async () => {
        if (boundary === "parse") parse.resolve(defaultTree());
        if (boundary === "write") write.reject(new Error("Removed owner write"));
        if (boundary === "count") count.resolve(99);
      });
      expect(jotaiStore.get(tabsAtom)).toBe(owners);
      expect(sessionStorage.getItem(WORKSPACE_STORAGE_KEY)).toBe(bytes);
      expect(treeStore.getState()).toBe(state);
      expect(getFileFreshness(tabId)).toBe(freshness);
      expect(sessionStorage.getItem(tabId)).toBeNull();
      expect(container.textContent).toBe("away");
      expect(mocks.notifyUnlessCancelled).not.toHaveBeenCalled();
      expect(mocks.showNotification).not.toHaveBeenCalled();
      expect(mocks.writeGame).toHaveBeenCalledTimes(boundary === "parse" ? 0 : 1);
      expect(mocks.countPgnGames).toHaveBeenCalledTimes(boundary === "count" ? 1 : 0);
    },
  );

  test("composed competing Save preserves the live and cold saved game while the original Add Game parse is pending", async () => {
    const save = held<Written>();
    const parse = held<ReturnType<typeof defaultTree>>();
    const blank = defaultTree();
    blank.headers.event = "?";
    mocks.writeGame
      .mockReturnValueOnce(save.promise)
      .mockResolvedValue({ stamp: "b".repeat(64), revision: "added" });
    mocks.parsePGN.mockReturnValueOnce(parse.promise);
    await composed();
    const saving = startOrdinarySave();
    try {
      await activate();
      expectPending();
      await act(async () => {
        save.resolve({ stamp: "d".repeat(64), revision: "saved" });
        expect(await saving).toBe("saved");
      });
      expect(getFileFreshness(tabId)).toMatchObject({
        state: "verified",
        verifiedRevision: "saved",
      });
      // Flush the completed original Save, before either Add Game can admit a candidate.
      expect(tabStorage.flush()).toEqual([]);
      const savedOwner = jotaiStore.get(tabsAtom)[0]!;
      const savedKey = getTabTreeKey(savedOwner);
      const savedTree = {
        dirty: false,
        sourceStamp: "d".repeat(64),
        headers: { event: "Keep this tree" },
        root: { children: [], comment: "" },
      };
      expect(savedOwner.gameOrigin).toMatchObject({
        kind: "file",
        gameNumber: 1,
        file: { numGames: 3 },
      });
      expect(coldPair()).toMatchObject({ owner: savedOwner, tree: savedTree });
      await navigate(awayTab.value);
      await navigate(tabId);
      await activate();
      expect(jotaiStore.get(tabsAtom)[0]).toEqual(savedOwner);
      expect(getTabTreeKey(jotaiStore.get(tabsAtom)[0]!)).toBe(savedKey);
      expect(treeStore.getState()).toMatchObject(savedTree);
      expect(coldPair()).toMatchObject({ owner: savedOwner, tree: savedTree });
      expectPending();
      await act(async () => parse.resolve(blank));
      expectCompleted();
      const completed = coldPair();
      expect(getTabTreeKey(completed.owner)).not.toBe(savedKey);
      expect(completed.owner).toEqual(jotaiStore.get(tabsAtom)[0]);
      expect(completed.tree).toMatchObject({
        dirty: false,
        sourceStamp: "b".repeat(64),
        headers: { event: "?" },
        root: { children: [], comment: "" },
      });
      expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
      expect(container.textContent).not.toContain("FileFreshness.AddingGame");
      expect(mocks.writeGame.mock.calls.map(([, page, , origin]) => ({ page, origin }))).toEqual([
        { page: 1, origin: { kind: "game", stamp: "a".repeat(64) } },
        { page: 3, origin: { kind: "append" } },
      ]);
      expect(mocks.showNotification.mock.calls).toEqual([]);
    } finally {
      await act(async () => {
        save.resolve({ stamp: "d".repeat(64), revision: "saved" });
        parse.resolve(blank);
        await saving;
      });
    }
  });

  test("composed replacement admits its own Add Game and retains pending presentation after the old parse settles", async () => {
    const oldParse = held<ReturnType<typeof defaultTree>>();
    const newParse = held<ReturnType<typeof defaultTree>>();
    const blank = defaultTree();
    blank.headers.event = "?";
    mocks.parsePGN.mockReturnValueOnce(oldParse.promise).mockReturnValueOnce(newParse.promise);
    mocks.writeGame.mockResolvedValue({ stamp: "b".repeat(64), revision: "added" });
    await composed();
    try {
      await activate();
      expectPending();
      const originalKey = getTabTreeKey(jotaiStore.get(tabsAtom)[0]!);
      await replaceOwner();
      const replacementOwner = jotaiStore.get(tabsAtom)[0]!;
      const replacementKey = getTabTreeKey(replacementOwner);
      expect(replacementKey).not.toBe(originalKey);
      expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
      await activate();
      expectPending();
      await act(async () => oldParse.resolve(defaultTree()));
      expectPending();
      expect(jotaiStore.get(tabsAtom)[0]).toEqual(replacementOwner);
      expect(treeStore.getState()).toMatchObject({
        headers: { event: "Replacement event" },
        root: { comment: "Replacement comment" },
        sourceStamp: "c".repeat(64),
      });
      expect(coldPair()).toMatchObject({
        owner: replacementOwner,
        tree: {
          headers: { event: "Replacement event" },
          root: { comment: "Replacement comment" },
          sourceStamp: "c".repeat(64),
        },
      });
      await act(async () => newParse.resolve(blank));
      expectCompleted();
      const completed = coldPair();
      expect(completed.owner).toEqual(jotaiStore.get(tabsAtom)[0]);
      expect(getTabTreeKey(completed.owner)).not.toBe(replacementKey);
      expect(completed.tree).toMatchObject({
        dirty: false,
        sourceStamp: "b".repeat(64),
        headers: { event: "?" },
        root: { children: [], comment: "" },
      });
      expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
      expect(container.textContent).not.toContain("FileFreshness.AddingGame");
      expect(mocks.writeGame.mock.calls.map(([, page, , origin]) => ({ page, origin }))).toEqual([
        { page: 3, origin: { kind: "append" } },
      ]);
      expect(mocks.showNotification.mock.calls).toEqual([]);
    } finally {
      await act(async () => {
        oldParse.resolve(defaultTree());
        newParse.resolve(blank);
      });
    }
  });

  test("composed obsolete release cannot release a newer physical generation's admission", async () => {
    const oldParse = held<ReturnType<typeof defaultTree>>();
    const newParse = held<ReturnType<typeof defaultTree>>();
    mocks.parsePGN.mockReturnValueOnce(oldParse.promise).mockReturnValueOnce(newParse.promise);
    await composed();
    await activate();
    await replaceOwner();
    await activate();
    expect(mocks.parsePGN).toHaveBeenCalledTimes(2);
    expectPending();
    await act(async () => oldParse.resolve(defaultTree()));
    expectPending();
    await act(async () => setFileFreshness(tabId, "verified", { verifiedRevision: "newer Save" }));
    await navigate(awayTab.value);
    await navigate(tabId);
    expectPending();
    await activate();
    expect(mocks.parsePGN).toHaveBeenCalledTimes(2);
    expect(mocks.writeGame).not.toHaveBeenCalled();
    await act(async () => newParse.resolve(defaultTree()));
    expect(mocks.writeGame).toHaveBeenCalledOnce();
    expect(container.querySelector('[data-testid="add-game"]')).not.toBeNull();
  });

  test("composed independent provider and cached-store owners admit and complete independently", async () => {
    const otherId = crypto.randomUUID();
    const other = { ...tab, value: otherId, name: "Independent owner" };
    const otherWorkspace = createJotaiStore();
    const otherTree = defaultTree();
    otherTree.headers.event = "Independent tree";
    otherTree.sourceStamp = "a".repeat(64);
    tabStorage.seed(otherId, otherTree);
    const independentStore = createTreeStore(otherId);
    expect(otherWorkspace.set(tabsAtom, [other], otherId)).toBe(true);
    otherWorkspace.set(autoSaveAtom, false);
    setFileFreshness(otherId, "verified", { verifiedRevision: "independent" });
    const parse = held<ReturnType<typeof defaultTree>>();
    const otherParse = held<ReturnType<typeof defaultTree>>();
    mocks.parsePGN.mockReturnValueOnce(parse.promise).mockReturnValueOnce(otherParse.promise);
    await composed();
    await activate();
    expectPending();
    const otherHost = document.createElement("div");
    document.body.append(otherHost);
    const otherRoot = createRoot(otherHost);
    try {
      await act(async () =>
        otherRoot.render(
          <JotaiProvider store={otherWorkspace}>
            <ComposedBoardHarness />
          </JotaiProvider>,
        ),
      );
      await act(async () =>
        otherHost.querySelector<HTMLButtonElement>('[data-testid="add-game"]')!.click(),
      );
      expect(mocks.parsePGN).toHaveBeenCalledTimes(2);
      expect(mocks.writeGame).not.toHaveBeenCalled();
      await act(async () => {
        setFileFreshness(tabId, "verified", { verifiedRevision: "first Save" });
        setFileFreshness(otherId, "verified", { verifiedRevision: "independent Save" });
      });
      expectPending();
      expect(otherHost.querySelector('[data-testid="add-game"]')).toBeNull();
      expect(otherHost.textContent).toContain("FileFreshness.AddingGame");
      const secondBlank = defaultTree();
      secondBlank.headers.event = "?";
      await act(async () => otherParse.resolve(secondBlank));
      expect(mocks.writeGame).toHaveBeenCalledOnce();
      expect(otherWorkspace.get(tabsAtom)[0]?.gameOrigin).toMatchObject({ gameNumber: 3 });
      expect(jotaiStore.get(tabsAtom)[0]?.gameOrigin).toMatchObject({ gameNumber: 1 });
      expect(independentStore.getState().headers.event).toBe("?");
      expect(treeStore.getState().headers.event).toBe("Keep this tree");
      expectPending();
      await act(async () => parse.resolve(defaultTree()));
      expect(mocks.writeGame).toHaveBeenCalledTimes(2);
      expect(getFileFreshness(tabId).state).toBe("verified");
      expect(getFileFreshness(otherId).state).toBe("verified");
    } finally {
      await act(async () => otherRoot.unmount());
      otherHost.remove();
      closeTreeStore(otherId);
      removeFileFreshness(otherId);
    }
  });

  test.each(["save", "saveTo", "print"] as const)(
    "the %s command first stores what is typed in the focused field",
    async (command) => {
      const host = document.createElement("div");
      document.body.append(host);
      const fieldRoot = createRoot(host);
      function Field() {
        const ref = useRef<HTMLInputElement>(null);
        useFocusedFieldCommit(ref, () => treeStore.getState().setComment("Typed so far"));
        return <input ref={ref} />;
      }
      try {
        await act(async () => fieldRoot.render(<Field />));
        const field = host.querySelector("input")!;
        field.focus();
        expect(treeStore.getState().currentNode().comment).not.toBe("Typed so far");
        await act(async () => void requestBoardCommand(jotaiStore, command));
        expect(treeStore.getState().currentNode().comment).toBe("Typed so far");
        expect(document.activeElement).toBe(field);
      } finally {
        await act(async () => fieldRoot.unmount());
        host.remove();
      }
    },
  );

  describe("print", () => {
    test.each([
      ["the board's ⋯ menu", () => mocks.boardControls!.onPrint!()],
      ["File → Print…", () => void requestBoardCommand(jotaiStore, "print")],
    ])("%s opens the Print dialog for this tab's game", async (_label, open) => {
      expect(mocks.printGame?.session).toBeNull();
      expect(mocks.printGame?.store).toBe(treeStore);
      await act(async () => open());
      const session = mocks.printGame?.session;
      expect(session).toEqual(expect.any(Number));

      // Asking again while it is open keeps the same dialog.
      await act(async () => open());
      expect(mocks.printGame?.session).toBe(session);

      await act(async () => mocks.printGame!.onClose());
      expect(mocks.printGame?.session).toBeNull();
      await act(async () => open());
      expect(mocks.printGame?.session).not.toBe(session);
    });

    test("Ctrl+P opens the Print dialog", async () => {
      await act(async () => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "p",
            code: "KeyP",
            ctrlKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(mocks.printGame?.session).toEqual(expect.any(Number));
    });

    test("where the native macOS menu carries Cmd+P, the board leaves the key to it", async () => {
      mocks.platformName = "macos";
      try {
        // A fresh board, as on a macOS start: the binding is decided when the board renders.
        await act(async () => root.unmount());
        root = createRoot(container);
        await act(async () => {
          root.render(
            <JotaiProvider store={jotaiStore}>
              <TreeStateContext.Provider value={treeStore}>
                <RetainedBoardHarness />
              </TreeStateContext.Provider>
            </JotaiProvider>,
          );
        });
        await act(async () => {
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "p",
              code: "KeyP",
              ctrlKey: true,
              bubbles: true,
              cancelable: true,
            }),
          );
        });
        expect(mocks.printGame?.session).toBeNull();
      } finally {
        mocks.platformName = "linux";
      }
    });

    test("a swapped tree store closes the Print dialog and hands the new store to it", async () => {
      await act(async () => mocks.boardControls!.onPrint!());
      expect(mocks.printGame?.session).toEqual(expect.any(Number));
      const otherId = "22222222-2222-4222-8222-222222222222";
      const other = createTreeStore(otherId);
      try {
        await act(async () => {
          root.render(
            <JotaiProvider store={jotaiStore}>
              <TreeStateContext.Provider value={other}>
                <RetainedBoardHarness />
              </TreeStateContext.Provider>
            </JotaiProvider>,
          );
        });
        expect(mocks.printGame?.store).toBe(other);
        expect(mocks.printGame?.session).toBeNull();
      } finally {
        closeTreeStore(otherId);
      }
    });
  });
});

describe("BoardAnalysis file position index sync", () => {
  const tabId = "44444444-4444-4444-8444-444444444444";
  const fileHandle = { id: { id: "index-file-1" }, kind: "fileWorkspace" } as const;
  const secondHandle = { id: { id: "index-file-2" }, kind: "fileWorkspace" } as const;
  const makeFileTab = (
    handle: typeof fileHandle | typeof secondHandle,
    name = "repertoire.pgn",
  ): Tab => ({
    name: "Chapter 1",
    value: tabId,
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: 0,
      file: {
        type: "file",
        handle,
        name,
        numGames: 2,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
      },
    },
  });

  let container: HTMLDivElement;
  let root: Root;
  let jotaiStore: ReturnType<typeof createJotaiStore>;
  let treeStore: TreeStore;

  beforeEach(async () => {
    mocks.releaseFilePositionIndex.mockReset();
    mocks.requestFilePositionIndex.mockReset().mockImplementation(() => ({
      release: mocks.releaseFilePositionIndex,
      finished: Promise.resolve("built" as const),
    }));
    sessionStorage.clear();
    localStorage.clear();
    removeFileFreshness(tabId);
    jotaiStore = createJotaiStore();
    jotaiStore.set(tabsAtom, [makeFileTab(fileHandle)], tabId);
    jotaiStore.set(activeTabAtom, tabId);
    jotaiStore.set(autoSaveAtom, false);
    treeStore = createTreeStore(tabId, defaultTree());
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    tabStorage.flush();
    closeTreeStore(tabId);
    removeFileFreshness(tabId);
  });

  const renderBoard = async () => {
    await act(async () => {
      root.render(
        <JotaiProvider store={jotaiStore}>
          <WorkspaceTabScope tabId={tabId}>
            <TreeStateContext.Provider value={treeStore}>
              <BoardAnalysis />
            </TreeStateContext.Provider>
          </WorkspaceTabScope>
        </JotaiProvider>,
      );
    });
  };

  test("does not request while verifiedRevision is null, then requests once verified", async () => {
    await renderBoard();
    expect(mocks.requestFilePositionIndex).not.toHaveBeenCalled();

    await act(async () => {
      setFileFreshness(tabId, "verified", { verifiedRevision: "rev-1" });
    });
    expect(mocks.requestFilePositionIndex).toHaveBeenCalledTimes(1);
    expect(mocks.requestFilePositionIndex).toHaveBeenCalledWith(
      expect.objectContaining({ handle: fileHandle, name: "repertoire.pgn" }),
      "rev-1",
    );
    expect(mocks.releaseFilePositionIndex).not.toHaveBeenCalled();
  });

  test("releases on revision change, leaving the file, and unmount", async () => {
    const releases: ReturnType<typeof vi.fn>[] = [];
    mocks.requestFilePositionIndex.mockImplementation(() => {
      const release = vi.fn();
      releases.push(release);
      return { release, finished: Promise.resolve("built" as const) };
    });
    setFileFreshness(tabId, "verified", { verifiedRevision: "rev-1" });
    await renderBoard();
    expect(mocks.requestFilePositionIndex).toHaveBeenCalledTimes(1);

    // Revision becomes unverified (null): releases rev-1 and issues no new request.
    await act(async () => {
      setFileFreshness(tabId, "unverified");
    });
    expect(releases[0]).toHaveBeenCalledTimes(1);
    expect(mocks.requestFilePositionIndex).toHaveBeenCalledTimes(1);

    // Verified at rev-2: requests rev-2 once.
    await act(async () => {
      setFileFreshness(tabId, "verified", { verifiedRevision: "rev-2" });
    });
    expect(mocks.requestFilePositionIndex).toHaveBeenCalledTimes(2);
    expect(mocks.requestFilePositionIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ handle: fileHandle }),
      "rev-2",
    );
    expect(releases[1]).not.toHaveBeenCalled();

    // Leaving the file (switching to a non-file origin) releases rev-2.
    await act(async () => {
      jotaiStore.set(
        tabsAtom,
        [{ name: "Scratch", value: tabId, type: "analysis", gameOrigin: { kind: "none" } }],
        tabId,
      );
    });
    expect(releases[1]).toHaveBeenCalledTimes(1);

    // Re-attaching a second file requests that file, and unmount releases it.
    await act(async () => {
      jotaiStore.set(tabsAtom, [makeFileTab(secondHandle, "second.pgn")], tabId);
    });
    expect(mocks.requestFilePositionIndex).toHaveBeenCalledTimes(3);
    expect(mocks.requestFilePositionIndex).toHaveBeenLastCalledWith(
      expect.objectContaining({ handle: secondHandle, name: "second.pgn" }),
      "rev-2",
    );
    await act(async () => root.unmount());
    expect(releases[2]).toHaveBeenCalledTimes(1);
  });
});

describe("BoardAnalysis preparation landing", () => {
  const tabId = "55555555-5555-4555-8555-555555555555";
  const fileHandle = { id: { id: "prep-file-1" }, kind: "fileWorkspace" } as const;
  const makeFileTab = (): Tab => ({
    name: "Sicilian",
    value: tabId,
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: 0,
      file: {
        type: "file",
        handle: fileHandle,
        name: "Black vs e4",
        numGames: 1,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
      },
    },
  });

  let container: HTMLDivElement;
  let root: Root;
  let jotaiStore: ReturnType<typeof createJotaiStore>;
  let treeStore: TreeStore;

  beforeEach(() => {
    installMatchMediaStub();
    mocks.showNotification.mockReset();
    sessionStorage.clear();
    localStorage.clear();
    removeFileFreshness(tabId);
    jotaiStore = createJotaiStore();
    jotaiStore.set(tabsAtom, [makeFileTab()], tabId);
    jotaiStore.set(activeTabAtom, tabId);
    jotaiStore.set(autoSaveAtom, false);
    const initial = defaultTree();
    treeStore = createTreeStore(tabId, initial);
    treeStore.getState().makeMove({ payload: { from: 12, to: 28 } }); // 1. e4
    treeStore.getState().makeMove({ payload: { from: 50, to: 34 } }); // 1... c5
    treeStore.getState().goToMove([]);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    tabStorage.flush();
    closeTreeStore(tabId);
    removeFileFreshness(tabId);
  });

  const renderBoard = async () => {
    await act(async () => {
      root.render(
        <JotaiProvider store={jotaiStore}>
          <WorkspaceTabScope tabId={tabId}>
            <TreeStateContext.Provider value={treeStore}>
              <BoardAnalysis />
            </TreeStateContext.Provider>
          </WorkspaceTabScope>
        </JotaiProvider>,
      );
    });
  };

  test("consumes the preparation landing once and moves the cursor without touching the tree", async () => {
    const targetBoardState = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";
    jotaiStore.set(tabPreparationViewFamily(tabId), {
      preparationId: "prep-1",
      landing: { path: [0, 0], boardState: targetBoardState },
      showAllLines: false,
    });

    await renderBoard();

    expect(treeStore.getState().position).toEqual([0, 0]);
    expect(jotaiStore.get(tabPreparationViewFamily(tabId))).toEqual({
      preparationId: "prep-1",
      landing: null,
      showAllLines: false,
    });
    expect(mocks.showNotification).not.toHaveBeenCalled();

    // Moving away and re-rendering does not snap back: landing was consumed once.
    await act(async () => {
      treeStore.getState().goToMove([]);
    });
    await renderBoard();
    expect(treeStore.getState().position).toEqual([]);
  });

  test("shows a notice and keeps the cursor where it is when the landing position is gone", async () => {
    treeStore.getState().goToMove([0]);
    jotaiStore.set(tabPreparationViewFamily(tabId), {
      preparationId: "prep-1",
      landing: {
        path: [0, 0, 0],
        boardState: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq -",
      },
      showAllLines: false,
    });

    await renderBoard();

    expect(treeStore.getState().position).toEqual([0]);
    expect(jotaiStore.get(tabPreparationViewFamily(tabId))?.landing).toBeNull();
    expect(mocks.showNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        color: "warning",
        message: "Databases.Preparation.PositionGone",
      }),
    );
  });

  test("shows the Photo tab only while scoresheetReview is active and falls back from photo to annotate otherwise", async () => {
    mocks.realTabs = true;
    try {
      jotaiStore.set(tabFamily(tabId), "photo");
      await act(async () => {
        root.render(
          <MantineProvider>
            <JotaiProvider store={jotaiStore}>
              <WorkspaceTabScope tabId={tabId}>
                <TreeStateContext.Provider value={treeStore}>
                  <BoardAnalysis />
                </TreeStateContext.Provider>
              </WorkspaceTabScope>
            </JotaiProvider>
          </MantineProvider>,
        );
      });
      expect(container.querySelector('[role="tab"][data-active="true"]')?.textContent).toContain(
        "Board.Tabs.Annotate",
      );
      expect(container.textContent).not.toContain("Board.Tabs.Photo");

      await act(async () => {
        treeStore.setState({ scoresheetReview: {} });
      });
      expect(container.textContent).toContain("Board.Tabs.Photo");
      expect(container.querySelector('[role="tab"][data-active="true"]')?.textContent).toContain(
        "Board.Tabs.Photo",
      );

      // The lazy Photo panel content actually mounts inside the Photo tab.
      await vi.waitFor(() => {
        expect(container.querySelector('[data-testid="scoresheet-photo-panel"]')).not.toBeNull();
      });

      // Removing scoresheetReview removes the Photo tab and falls back to Annotate.
      await act(async () => {
        treeStore.setState({ scoresheetReview: undefined });
      });
      expect(container.textContent).not.toContain("Board.Tabs.Photo");
      expect(container.querySelector('[data-testid="scoresheet-photo-panel"]')).toBeNull();
      expect(container.querySelector('[role="tab"][data-active="true"]')?.textContent).toContain(
        "Board.Tabs.Annotate",
      );
    } finally {
      mocks.realTabs = false;
    }
  });

  test("isolates a failed Photo panel lazy load to an in-place alert and recovers when Retry reloads the chunk", async () => {
    mocks.realTabs = true;
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const loadSpy = vi
      .spyOn(scoresheetPhotoPanelLoader, "load")
      .mockRejectedValueOnce(new Error("chunk failed"));
    try {
      treeStore.setState({ scoresheetReview: {} });
      jotaiStore.set(tabFamily(tabId), "photo");
      await act(async () => {
        root.render(
          <MantineProvider>
            <JotaiProvider store={jotaiStore}>
              <WorkspaceTabScope tabId={tabId}>
                <TreeStateContext.Provider value={treeStore}>
                  <BoardAnalysis />
                </TreeStateContext.Provider>
              </WorkspaceTabScope>
            </JotaiProvider>
          </MantineProvider>,
        );
      });

      await vi.waitFor(() => {
        expect(container.querySelector('[role="alert"]')?.textContent).toContain(
          "Scoresheet.LoadFailed",
        );
      });
      // The rest of the board remains rendered while the Photo panel is in its error state.
      expect(container.querySelector("[data-game-notation]")).not.toBeNull();
      expect(container.querySelector('[data-testid="scoresheet-photo-panel"]')).toBeNull();

      const retryButton = Array.from(container.querySelectorAll("button")).find((button) =>
        button.textContent?.includes("Common.Retry"),
      );
      expect(retryButton).toBeDefined();

      await act(async () => {
        retryButton!.click();
      });

      await vi.waitFor(() => {
        expect(container.querySelector('[data-testid="scoresheet-photo-panel"]')).not.toBeNull();
      });
      expect(container.querySelector('[role="alert"]')).toBeNull();
      expect(loadSpy).toHaveBeenCalledTimes(2);
    } finally {
      loadSpy.mockRestore();
      consoleError.mockRestore();
      mocks.realTabs = false;
    }
  });

  test("APPLY_LAYOUT_1/2/3 apply list entries 1–3 to the active analysis tab's kind and leave other kinds unchanged", async () => {
    const { LAYOUT_PRESETS } = await import("@/state/layoutPresets");
    await act(async () => {
      jotaiStore.set(
        tabsAtom,
        [
          {
            name: "Game",
            value: tabId,
            type: "analysis",
            gameOrigin: { kind: "none" },
          },
        ],
        tabId,
      );
      jotaiStore.set(enginesAtom, []);
      jotaiStore.set(boardLayoutFamily("repertoire"), {
        arrangement: LAYOUT_PRESETS[2].layout.arrangement,
        tabsHidden: true,
      });
    });

    await act(async () => {
      root.render(
        <MantineProvider>
          <JotaiProvider store={jotaiStore}>
            <WorkspaceTabScope tabId={tabId}>
              <TreeStateContext.Provider value={treeStore}>
                <BoardAnalysis />
              </TreeStateContext.Provider>
            </WorkspaceTabScope>
          </JotaiProvider>
        </MantineProvider>,
      );
    });
    const fire = async (keys: string) => {
      const binding = hotkeys.mock.calls
        .flatMap(([bindings]) => bindings)
        .findLast(([bound]) => bound === keys);
      expect(binding).toBeDefined();
      await act(async () => binding![1](new KeyboardEvent("keydown", { cancelable: true })));
    };
    const keyMap = jotaiStore.get(keyMapAtom);

    await fire(keyMap.APPLY_LAYOUT_1.keys);
    expect(jotaiStore.get(boardLayoutFamily("game"))).toEqual(LAYOUT_PRESETS[0].layout);
    expect(jotaiStore.get(boardLayoutFamily("repertoire")).tabsHidden).toBe(true);

    await fire(keyMap.APPLY_LAYOUT_2.keys);
    expect(jotaiStore.get(boardLayoutFamily("game"))).toEqual(LAYOUT_PRESETS[1].layout);

    await fire(keyMap.APPLY_LAYOUT_3.keys);
    expect(jotaiStore.get(boardLayoutFamily("game"))).toEqual(LAYOUT_PRESETS[2].layout);
    expect(jotaiStore.get(boardLayoutFamily("repertoire")).tabsHidden).toBe(true);
  });

  test("board commands and BoardControls layout callbacks open the layout modal for the tab's kind and apply layouts", async () => {
    const { LAYOUT_PRESETS } = await import("@/state/layoutPresets");
    const { boardLayoutsAtom } = await import("@/state/layoutStorage");

    await act(async () => {
      jotaiStore.set(
        tabsAtom,
        [
          {
            name: "Repertoire",
            value: tabId,
            type: "analysis",
            gameOrigin: {
              kind: "file",
              file: {
                type: "file",
                handle: { id: { id: "rep-file" }, kind: "fileWorkspace" },
                name: "rep.pgn",
                metadata: { type: "repertoire", tags: [] },
                numGames: 1,
                lastModified: 0,
              },
              gameNumber: 0,
            },
          },
        ],
        tabId,
      );
      jotaiStore.set(activeTabAtom, tabId);
      jotaiStore.set(enginesAtom, []);
      jotaiStore.set(boardLayoutFamily("repertoire"), {
        arrangement: LAYOUT_PRESETS[0].layout.arrangement,
        tabsHidden: true,
      });
      jotaiStore.set(boardLayoutFamily("game"), {
        arrangement: LAYOUT_PRESETS[1].layout.arrangement,
        tabsHidden: false,
      });
    });

    await act(async () => {
      root.render(
        <MantineProvider>
          <JotaiProvider store={jotaiStore}>
            <WorkspaceTabScope tabId={tabId}>
              <TreeStateContext.Provider value={treeStore}>
                <BoardAnalysis />
              </TreeStateContext.Provider>
            </WorkspaceTabScope>
          </JotaiProvider>
        </MantineProvider>,
      );
    });

    // Await the lazy modal module and flush effects inside act: the dialog's open effect resets the name field.
    const waitForLayoutModal = async (title: string) => {
      await act(async () => {
        await import("./BoardLayoutModal");
        await Promise.resolve();
      });
      expect(container.querySelector('[role="dialog"]')?.getAttribute("aria-label")).toBe(title);
    };
    const expectDialogClosed = () => {
      expect(container.querySelector('[role="dialog"]')).toBeNull();
    };

    // requestBoardCommand "saveLayoutAs" opens the dialog in save mode with the repertoire kind.
    await act(async () => {
      expect(requestBoardCommand(jotaiStore, "saveLayoutAs")).toBe(true);
    });
    await waitForLayoutModal("Board.Layout.SaveTitle");

    const input = container.querySelector<HTMLInputElement>('[role="dialog"] input')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    await act(async () => {
      setter.call(input, "Rep Snapshot");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveBtn = [
      ...container.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
    ].find((btn) => btn.textContent?.trim() === "Common.Save")!;
    await act(async () => saveBtn.click());

    expectDialogClosed();
    // Saved layout captured the repertoire kind's tabsHidden=true, not game's tabsHidden=false.
    const saved = jotaiStore.get(boardLayoutsAtom).saved.find((s) => s.name === "Rep Snapshot");
    expect(saved?.tabsHidden).toBe(true);

    // requestBoardCommand "manageLayouts" opens the dialog in manage mode.
    await act(async () => {
      expect(requestBoardCommand(jotaiStore, "manageLayouts")).toBe(true);
    });
    await waitForLayoutModal("Board.Layout.ManageTitle");
    const closeBtn = container.querySelector<HTMLButtonElement>('[aria-label="close-modal"]')!;
    await act(async () => closeBtn.click());
    expectDialogClosed();

    // BoardControls receives onApplyLayout, onSaveLayoutAs, and onManageLayouts.
    expect(mocks.boardControls?.onApplyLayout).toBeTypeOf("function");
    expect(mocks.boardControls?.onSaveLayoutAs).toBeTypeOf("function");
    expect(mocks.boardControls?.onManageLayouts).toBeTypeOf("function");
    expect(mocks.boardControls?.onShowTabs).toBeUndefined();
    expect(jotaiStore.get(boardTabsHiddenFamily(tabId))).toBe(false);

    await act(async () => {
      mocks.boardControls!.onApplyLayout!(LAYOUT_PRESETS[2].id);
    });
    expect(jotaiStore.get(boardLayoutFamily("repertoire"))).toEqual(LAYOUT_PRESETS[2].layout);
    expect(jotaiStore.get(boardLayoutFamily("game"))).toEqual(LAYOUT_PRESETS[1].layout);

    await act(async () => {
      mocks.boardControls!.onSaveLayoutAs!();
    });
    await waitForLayoutModal("Board.Layout.SaveTitle");
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="close-modal"]')!.click();
    });
    expectDialogClosed();

    await act(async () => {
      mocks.boardControls!.onManageLayouts!();
    });
    await waitForLayoutModal("Board.Layout.ManageTitle");
  });
});
