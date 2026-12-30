import { WorkspaceTabScope } from "@/state/tabScope";
import { parseUci } from "chessops";
import { createInstance } from "i18next";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useHotkeys } from "@/hooks/useHotkeys";
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from "vitest";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import type { FileOccurrenceLookup } from "@/state/transpositionTarget";
import { TreeStateContext } from "./TreeStateContext";
import { createNode, defaultTree, getBoardState, type TreeNode } from "@/utils/treeReducer";
import { buildPreparationGraph } from "@/utils/preparationGraph";
import { moveKey } from "@/utils/preparationNotation";
import { openingLine } from "@/utils/tests/openingLine";
import { removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import {
  buildNotationRows,
  NOTATION_ROW_MAX_MOVES,
  pathForNotationNode,
  variationCollapseKey,
} from "./notationRows";

const atoms = vi.hoisted(() => ({
  invisible: Symbol("invisible"),
  comments: Symbol("comments"),
  variations: Symbol("variations"),
  diagrams: Symbol("diagrams"),
  moveHighlight: Symbol("move-highlight"),
  opponentPreparation: Symbol("opponent-preparation"),
  preparationView: Symbol("preparation-view"),
  table: Symbol("table"),
  clockTimes: Symbol("clock-times"),
  evaluations: Symbol("evaluations"),
  engineLines: Symbol("engine-lines"),
  engineMarks: Symbol("engine-marks"),
  currentCommentOnly: Symbol("current-comment-only"),
  keyMap: Symbol("key-map"),
  focus: Symbol("notation-focus"),
  focusShownInRead: Symbol("focus-shown-in-read"),
}));
const focusState = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    value: null as import("@/state/atoms/boardPanels").NotationFocus | null,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    set: (updater: any) => {
      state.value = typeof updater === "function" ? updater(state.value) : updater;
      for (const listener of listeners) listener();
    },
  };
  return state;
});
const prepState = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = {
    preparation: null as import("@/state/atoms/preparation").StoredOpponentPreparation | null,
    view: null as import("@/state/atoms/preparation").TabPreparationView | null,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    notify: () => {
      for (const listener of listeners) listener();
    },
    setView: vi.fn((updater: any) => {
      state.view = typeof updater === "function" ? updater(state.view) : updater;
      state.notify();
    }),
  };
  return state;
});
const virtualizerMock = vi.hoisted(() => ({
  current: null as null | { count: number; getScrollElement?: () => Element | null },
  scrollCalls: [] as { index: number; options: unknown }[],
  // Raw offsets in call order, and the index targets requested, for the follow-scroll tests.
  offsetCalls: [] as number[],
  indexRequests: [] as { index: number; align: "center" | "start" }[],
  measured: [] as Element[],
}));
const notationSettings = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const apply = (
    key:
      | "showComments"
      | "showVariations"
      | "showDiagrams"
      | "tableView"
      | "clockTimes"
      | "evaluations"
      | "engineLines"
      | "currentCommentOnly",
    updater: boolean | ((prev: boolean) => boolean),
  ) => {
    state[key] = typeof updater === "function" ? updater(state[key]) : updater;
    notify();
  };
  const state = {
    showComments: false,
    showVariations: true,
    showDiagrams: true,
    tableView: false,
    clockTimes: true,
    evaluations: true,
    engineLines: true,
    // Read shows every comment here unless a test asks for the current move's only.
    currentCommentOnly: false,
    invisible: false,
    // The opening tree switch: off here, so tests of the notation alone keep their rows.
    realMenu: false,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setShowComments: vi.fn((updater: boolean | ((prev: boolean) => boolean)) =>
      apply("showComments", updater),
    ),
    setShowVariations: vi.fn((updater: boolean | ((prev: boolean) => boolean)) =>
      apply("showVariations", updater),
    ),
    setShowDiagrams: vi.fn((updater: boolean | ((prev: boolean) => boolean)) =>
      apply("showDiagrams", updater),
    ),
    setTableView: vi.fn((updater: boolean | ((prev: boolean) => boolean)) =>
      apply("tableView", updater),
    ),
    setClockTimes: vi.fn((updater: boolean | ((prev: boolean) => boolean)) =>
      apply("clockTimes", updater),
    ),
    setEvaluations: vi.fn((updater: boolean | ((prev: boolean) => boolean)) =>
      apply("evaluations", updater),
    ),
    setEngineLines: vi.fn((updater: boolean | ((prev: boolean) => boolean)) =>
      apply("engineLines", updater),
    ),
    setCurrentCommentOnly: vi.fn((updater: boolean | ((prev: boolean) => boolean)) =>
      apply("currentCommentOnly", updater),
    ),
    setInvisible: vi.fn(),
  };
  return state;
});

vi.mock("@/state/atoms", () => ({
  invisibleFamily: () => atoms.invisible,
  showCommentsFamily: () => atoms.comments,
  showVariationsFamily: () => atoms.variations,
  showDiagramsFamily: () => atoms.diagrams,
  moveHighlightAtom: atoms.moveHighlight,
  opponentPreparationAtom: atoms.opponentPreparation,
  tabPreparationViewFamily: () => atoms.preparationView,
  tableViewAtom: atoms.table,
  showClockTimesAtom: atoms.clockTimes,
  showEvaluationsAtom: atoms.evaluations,
  showEngineLinesAtom: atoms.engineLines,
  showEngineMarksAtom: atoms.engineMarks,
  readCurrentCommentOnlyAtom: atoms.currentCommentOnly,
  notationFocusFamily: () => atoms.focus,
  focusShownInReadFamily: () => atoms.focusShownInRead,
}));
vi.mock("@/state/keybinds", () => ({ keyMapAtom: atoms.keyMap }));
// No owner tab unless a test names one: a preparation's missing chapter colour is then looked up
// from the owner tab's repertoire file.
const ownerTabState = vi.hoisted(() => ({
  tab: undefined as unknown,
  fileColor: vi.fn(async (_file: unknown): Promise<"white" | "black"> => "white"),
}));
vi.mock("@/state/tabScope", async (original) => ({
  ...(await original<typeof import("@/state/tabScope")>()),
  useOwnerTab: () => [ownerTabState.tab, () => false],
}));
// The document of a tree tab's file, as a test sets it (f-20261212-07, G4).
const lineDocument = vi.hoisted(() => ({ value: null as unknown }));
const trainFrom = vi.hoisted(() => vi.fn());
vi.mock("@/components/panels/practice/useTrainFromHere", () => ({
  useTrainFromHere: () => trainFrom,
}));
vi.mock("@/components/panels/practice/useRepertoireDocument", () => ({
  useTabRepertoireDocument: (handle: unknown) => (handle ? lineDocument.value : null),
}));
vi.mock("@/components/files/repertoireColor", async (original) => ({
  ...(await original<typeof import("@/components/files/repertoireColor")>()),
  repertoireFileColor: ownerTabState.fileColor,
}));
vi.mock("jotai", async () => {
  const { useSyncExternalStore } = await import("react");
  const ignoreWrite = () => undefined;
  return {
    // Only the "focus shown in Read" flag is written this way; GameNotation.focusInRead.test.tsx
    // covers it with the real atoms.
    useSetAtom: () => ignoreWrite,
    useAtom: (atom: symbol) => {
      const prepView = useSyncExternalStore(prepState.subscribe, () => prepState.view);
      const tableView = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.tableView,
      );
      const showComments = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.showComments,
      );
      const showVariations = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.showVariations,
      );
      const showDiagrams = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.showDiagrams,
      );
      const clockTimes = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.clockTimes,
      );
      const evaluations = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.evaluations,
      );
      const engineLines = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.engineLines,
      );
      const currentCommentOnly = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.currentCommentOnly,
      );
      const focus = useSyncExternalStore(focusState.subscribe, () => focusState.value);
      if (atom === atoms.focus) return [focus, focusState.set];
      if (atom === atoms.currentCommentOnly)
        return [currentCommentOnly, notationSettings.setCurrentCommentOnly];
      if (atom === atoms.table) return [tableView, notationSettings.setTableView];
      if (atom === atoms.clockTimes) return [clockTimes, notationSettings.setClockTimes];
      if (atom === atoms.evaluations) return [evaluations, notationSettings.setEvaluations];
      if (atom === atoms.comments) return [showComments, notationSettings.setShowComments];
      if (atom === atoms.variations) return [showVariations, notationSettings.setShowVariations];
      if (atom === atoms.diagrams) return [showDiagrams, notationSettings.setShowDiagrams];
      if (atom === atoms.invisible)
        return [notationSettings.invisible, notationSettings.setInvisible];
      if (atom === atoms.preparationView) return [prepView, prepState.setView];
      if (atom === atoms.engineLines) return [engineLines, notationSettings.setEngineLines];
      if (atom === atoms.engineMarks) return [true, vi.fn()];
      return [false, vi.fn()];
    },
    useAtomValue: (atom: symbol) => {
      const prep = useSyncExternalStore(prepState.subscribe, () => prepState.preparation);
      const evaluations = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.evaluations,
      );
      const engineLines = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.engineLines,
      );
      const currentCommentOnly = useSyncExternalStore(
        notationSettings.subscribe,
        () => notationSettings.currentCommentOnly,
      );
      if (atom === atoms.currentCommentOnly) return currentCommentOnly;
      if (atom === atoms.variations) return notationSettings.showVariations;
      if (atom === atoms.diagrams) return notationSettings.showDiagrams;
      if (atom === atoms.evaluations) return evaluations;
      if (atom === atoms.comments) return notationSettings.showComments;
      if (atom === atoms.opponentPreparation) return prep;
      if (atom === atoms.keyMap) {
        return { TOGGLE_BLUR: { keys: "ctrl+b" }, COPY_PGN: { keys: "ctrl+k" } };
      }
      if (atom === atoms.engineLines) return engineLines;
      if (atom === atoms.engineMarks) return true;
      return false;
    },
  };
});
vi.mock("@/hooks/useHotkeys", () => ({ useHotkeys: vi.fn() }));
// The file's other chapters need the file index (Tauri): the test publishes a lookup in its place,
// as the real index does once its build settles. The rule itself is the real one.
const otherChapters = vi.hoisted(() => ({
  value: null as FileOccurrenceLookup | null,
  listeners: new Set<() => void>(),
  publish(next: FileOccurrenceLookup | null) {
    this.value = next;
    for (const listener of this.listeners) listener();
  },
}));
vi.mock("@/hooks/openVariationHooks", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  const { createOpenVariationCheck } = await import("@/state/openVariations");
  const useFileOccurrences = () =>
    useSyncExternalStore(
      (listener) => {
        otherChapters.listeners.add(listener);
        return () => otherChapters.listeners.delete(listener);
      },
      () => otherChapters.value,
    );
  return {
    useFileOccurrences,
    // Stable per tree and lookup, like the real hook: a new check rebuilds the rows. As the
    // real hook, it puts the open game's colour on the lookup only when given the tab's store.
    useOpenVariationCheck: (root: TreeNode, store?: TreeStore) => {
      const lookup = useFileOccurrences();
      const file = useMemo(() => {
        if (!lookup || store) return lookup;
        const { color: _color, ...uncoloured } = lookup;
        return uncoloured;
      }, [lookup, store]);
      return useMemo(() => createOpenVariationCheck(root, file), [root, file]);
    },
    useVariationJump: (store: TreeStore) => () => store.getState().goToNextOpenVariation(),
  };
});
vi.mock("@/hooks/useFormatSan", () => ({ useFormatSan: () => (san: string) => san }));
const naming = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@/components/boards/PositionNameModal", () => ({
  usePositionNameDialog: () => ({ open: naming.open, dialog: <div data-name-dialog /> }),
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("lucide-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("lucide-react")>();
  const Icon = () => null;
  return {
    ...actual,
    Check: Icon,
    Split: Icon,
    MessageSquare: Icon,
    Eye: Icon,
    EyeOff: Icon,
    Grid2x2: Icon,
    GripVertical: Icon,
    ListOrdered: Icon,
    SlidersHorizontal: Icon,
    TableProperties: Icon,
    Timer: Icon,
    Minus: Icon,
    Plus: Icon,
  };
});
vi.mock("@/components/common/Comment", () => {
  const Comment = ({
    comment,
    annotatedNode,
    coach,
  }: {
    comment: string;
    annotatedNode?: { fen: string };
    coach?: boolean;
  }) => (
    <span
      data-comment={comment}
      data-annotated-fen={annotatedNode?.fen}
      data-coach={coach ? "" : undefined}
    />
  );
  return {
    default: Comment,
    MoveComments: ({
      comment,
      coachComment,
      annotatedNode,
    }: {
      comment?: string;
      coachComment?: string;
      annotatedNode?: any;
    }) => (
      <>
        {comment && <Comment comment={comment} annotatedNode={annotatedNode} />}
        {coachComment && <Comment comment={coachComment} annotatedNode={annotatedNode} coach />}
      </>
    ),
  };
});
vi.mock("./GameReference", () => ({
  GameReferenceProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/common/IconAction", () => ({
  default: ({ children, label, ...props }: any) => (
    <button type="button" aria-label={label} {...props}>
      {children}
    </button>
  ),
}));
// The book opening name: none by default; a test sets a text (or "" for an empty name).
const openingNameMock = vi.hoisted(() => ({ name: null as string | null }));
vi.mock("./OpeningName", () => ({
  default: () =>
    openingNameMock.name === null ? null : <p data-opening-name>{openingNameMock.name}</p>,
}));
vi.mock("@/components/common/MiniBoard", () => ({ MiniBoard: () => null }));
const fixedViewContext = vi.hoisted(() => ({ current: null as React.Context<boolean> | null }));
const binMoveContext = vi.hoisted(() => ({
  current: null as React.Context<import("@/utils/treeReducer").TreeNode | null> | null,
}));
// A trial move's cell (TrialMoveCell) renders a MoveCell: a plain button here, like the mock above.
vi.mock("./MoveCell", () => ({
  default: (props: { move: string; onClick: () => void }) => (
    <button type="button" data-move-cell="true" onClick={props.onClick}>
      {props.move}
    </button>
  ),
  releasePointerFocus: () => undefined,
}));
vi.mock("./CompleteMoveCell", async () => ({
  NotationMoveActionsContext: (await import("react")).createContext<
    import("./CompleteMoveCell").NotationMoveActions | undefined
  >(undefined),
  NotationClockTimingContext: (await import("react")).createContext(undefined),
  NotationFixedViewContext: (fixedViewContext.current = (await import("react")).createContext(
    false,
  )),
  NotationBinMoveContext: (binMoveContext.current = (await import("react")).createContext<
    import("@/utils/treeReducer").TreeNode | null
  >(null)),
  default: (props: any) => {
    const store = React.useContext(TreeStateContext)!;
    const fixedView = React.useContext(fixedViewContext.current!);
    const binMove = React.useContext(binMoveContext.current!);
    const repertoireView = React.useContext(RepertoireNotationContext);
    const path = pathForNotationNode(props.nodeIndex, props.node)!;
    return (
      <span data-notation-current={props.isCurrentVariation ? "true" : undefined}>
        {repertoireView && (
          <button
            type="button"
            data-edit-name={props.node.san}
            onClick={() => repertoireView.editName(path)}
            onDoubleClick={() => repertoireView.trainFrom?.(path)}
          />
        )}
        <button
          type="button"
          data-move-cell="true"
          data-fixed-view={fixedView ? "true" : undefined}
          data-bin={props.node === binMove ? "true" : undefined}
          data-node={props.node.san}
          data-current={props.isCurrentVariation ? "true" : "false"}
          data-starting-comment={props.startingComment}
          data-cell-comment={props.comment}
          data-coach-comment={props.coachComment}
          data-score-text={props.scoreText}
          data-analysis={props.analysis ? "true" : "false"}
          data-open-variation={props.openVariation ? "true" : "false"}
          data-unsure={props.unsure ? "true" : "false"}
          data-position-name={props.positionName}
          data-hidden-comment={props.hiddenComment}
          data-line-start={props.lineStart ? "true" : undefined}
          onClick={() => store.getState().goToMove(path)}
        >
          {props.move}
        </button>
      </span>
    );
  },
}));
vi.mock("@mantine/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mantine/core")>();
  const element = ({ children, ...props }: any) => <div {...props}>{children}</div>;
  const table = ({ children, ...props }: any) => <table {...props}>{children}</table>;
  table.Tbody = element;
  table.Tr = ({ children, ...props }: any) => <tr {...props}>{children}</tr>;
  table.Td = ({ children, ...props }: any) => <td {...props}>{children}</td>;
  const Menu = Object.assign(
    (props: any) =>
      notationSettings.realMenu ? <actual.Menu {...props} /> : <div>{props.children}</div>,
    {
      Target: (props: any) =>
        notationSettings.realMenu ? <actual.Menu.Target {...props} /> : <>{props.children}</>,
      Dropdown: (props: any) =>
        notationSettings.realMenu ? (
          <actual.Menu.Dropdown {...props} />
        ) : (
          <div role="menu">{props.children}</div>
        ),
      Item: (props: any) =>
        notationSettings.realMenu ? (
          <actual.Menu.Item {...props} />
        ) : (
          (props.renderRoot ?? ((root: any) => <button {...root} />))({
            type: "button",
            role: "menuitem",
            "aria-checked": props["aria-checked"],
            disabled: props.disabled,
            onClick: props.onClick,
            children: props.children,
          })
        ),
    },
  );
  return {
    MantineProvider: actual.MantineProvider,
    Box: element,
    Divider: element,
    Group: element,
    Menu,
    Overlay: element,
    Button: ({ children, ...props }: any) => (
      <button type="button" {...props}>
        {children}
      </button>
    ),
    Paper: element,
    ScrollArea: ({ children, viewportRef, viewportProps }: any) => (
      <div ref={viewportRef} {...viewportProps}>
        {children}
      </div>
    ),
    SegmentedControl: ({ data, value, onChange, "aria-label": ariaLabel }: any) => (
      <div role="radiogroup" aria-label={ariaLabel}>
        {data.map((item: any) => (
          <button
            key={item.value}
            type="button"
            role="radio"
            aria-checked={value === item.value}
            onClick={() => onChange(item.value)}
          >
            {item.label}
          </button>
        ))}
      </div>
    ),
    Stack: element,
    Table: table,
    Text: ({ children, ...props }: any) => <span {...props}>{children}</span>,
    UnstyledButton: ({ children, ...props }: any) => (
      <button type="button" {...props}>
        {children}
      </button>
    ),
    useComputedColorScheme: () => "light",
  };
});
vi.mock("@tanstack/react-virtual", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-virtual")>()),
  // One instance per mounted component, as the real hook returns, so an effect that lists the
  // virtualizer as a dependency does not re-run merely because the component rendered again.
  useVirtualizer: (latest: { count: number; getScrollElement?: () => Element | null }) => {
    virtualizerMock.current = latest;
    const instance = React.useRef<{ options: typeof latest; virtualizer: unknown } | null>(null);
    if (instance.current) {
      instance.current.options = latest;
      return instance.current.virtualizer;
    }
    const holder = { options: latest, virtualizer: undefined as unknown };
    instance.current = holder;
    let target: { index: number; align: "center" | "start" } | undefined;
    const options = {
      get count() {
        return holder.options.count;
      },
      getScrollElement: () => holder.options.getScrollElement?.() ?? null,
    };
    const virtualizer = {
      scrollOffset: 0,
      getTotalSize: () => options.count * 30,
      getVirtualItems: () =>
        Array.from({ length: Math.min(options.count, 20) }, (_, index) => ({
          index,
          size: 30,
          start: index * 30,
        })),
      measureElement: (element: Element | null) => {
        if (element) virtualizerMock.measured.push(element);
      },
      getOffsetForIndex: (index: number, align: "center" | "start") => {
        target = { index, align };
        virtualizerMock.indexRequests.push(target);
        return [index * 30, align];
      },
      scrollToOffset: (offset: number) => {
        virtualizer.scrollOffset = offset;
        virtualizerMock.offsetCalls.push(offset);
        const element = options.getScrollElement?.();
        if (element) element.scrollTop = offset;
        virtualizerMock.scrollCalls.push({ index: offset / 30, options: { align: target?.align } });
      },
    };
    holder.virtualizer = virtualizer;
    return virtualizer;
  },
}));

import React from "react";
import { MantineProvider } from "@mantine/core";
import { elementScroll, Virtualizer } from "@tanstack/react-virtual";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import panelStyles from "@/components/boards/PanelArea.module.css";
import GameNotation from "./GameNotation";
import { holdToggledRow, scrollNotationToIndex } from "./useNotationScroll";
import { RepertoireNotationContext } from "@/components/boards/useNotationFocus";
import styles from "./GameNotation.module.css";
import { deferTreeView, releaseTreeView } from "@/state/deferredTreeView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let store: TreeStore;

beforeEach(() => {
  otherChapters.publish(null);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createTreeStore();
  virtualizerMock.current = null;
  virtualizerMock.scrollCalls.length = 0;
  virtualizerMock.offsetCalls.length = 0;
  virtualizerMock.indexRequests.length = 0;
  virtualizerMock.measured.length = 0;
  notationSettings.showComments = false;
  notationSettings.showVariations = true;
  notationSettings.showDiagrams = true;
  notationSettings.tableView = false;
  notationSettings.clockTimes = true;
  notationSettings.evaluations = true;
  notationSettings.engineLines = true;
  notationSettings.currentCommentOnly = false;
  notationSettings.invisible = false;
  notationSettings.realMenu = false;
  notationSettings.setShowComments.mockClear();
  notationSettings.setShowVariations.mockClear();
  notationSettings.setShowDiagrams.mockClear();
  notationSettings.setTableView.mockClear();
  notationSettings.setEvaluations.mockClear();
  notationSettings.setClockTimes.mockClear();
  notationSettings.setEngineLines.mockClear();
  notationSettings.setCurrentCommentOnly.mockClear();
  prepState.preparation = null;
  prepState.view = null;
  prepState.setView.mockClear();
  ownerTabState.tab = undefined;
  ownerTabState.fileColor.mockClear();
  focusState.value = null;
  openingNameMock.name = null;
});

test.each([false, true])(
  "renders and measures the inline end, forwards analysis, and removes the bottom result (tableView: %s)",
  async (tableView) => {
    notationSettings.tableView = tableView;
    const state = defaultTree();
    state.headers.result = "0-1";
    const end = createNode({
      fen: "end b - - 0 1",
      move: parseUci("e2e4")!,
      san: "e4",
      halfMoves: 1,
    });
    const analysis = createNode({
      fen: "analysis w - - 0 2",
      move: parseUci("e7e5")!,
      san: "e5",
      halfMoves: 2,
    });
    end.gameEnd = { termination: "Abandoned" };
    end.children = [analysis];
    state.root.children = [end];
    store.getState().setState(state);
    await act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
    const boundary = host.querySelector("[data-notation-game-end]")!;
    expect(boundary.textContent).toBe(
      "0-1 · Board.Analysis.Tablebase.BlackWins · AbandonedNotation.AnalysisAfterGame",
    );
    expect(virtualizerMock.measured).toContain(boundary.closest("[data-index]"));
    expect(host.textContent?.match(/Board.Analysis.Tablebase.BlackWins/g)).toHaveLength(1);
    expect(host.querySelector('[data-node="e4"]')?.getAttribute("data-analysis")).toBe("false");
    expect(host.querySelector('[data-node="e5"]')?.getAttribute("data-analysis")).toBe("true");
  },
);

test.each([
  ["Normal", "1-0", "Board.Analysis.Tablebase.WhiteWins"],
  ["Unterminated", "1/2-1/2", "Board.Analysis.Tablebase.Draw"],
  [undefined, "*", undefined],
] as const)(
  "a leaf end hides the analysis label and suppresses termination %s",
  async (termination, result, resultText) => {
    const state = defaultTree();
    state.headers.result = result;
    const end = createNode({
      fen: "end b - - 0 1",
      move: parseUci("e2e4")!,
      san: "e4",
      halfMoves: 1,
    });
    end.gameEnd = { termination };
    state.root.children = [end];
    store.getState().setState(state);
    await act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
    const boundary = host.querySelector("[data-notation-game-end]")!;
    // "*" means "no result": the row stays as the boundary but shows no token.
    expect(boundary.textContent).toBe(resultText ? `${result} · ${resultText}` : "");
    expect(host.textContent).not.toContain("Notation.AnalysisAfterGame");
  },
);

test("without an end it retains the bottom result and emits no gameEnd row", async () => {
  const state = defaultTree();
  state.headers.result = "1-0";
  state.root.children = [
    createNode({ fen: "end b - - 0 1", move: parseUci("e2e4")!, san: "e4", halfMoves: 1 }),
  ];
  store.getState().setState(state);
  await act(async () =>
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    ),
  );
  expect(host.querySelector("[data-notation-game-end]")).toBeNull();
  expect(host.textContent).toContain("1-0Board.Analysis.Tablebase.WhiteWins");
});

test("the notation binds no Copy PGN key: boards and previews own it, puzzle surfaces copy nothing", async () => {
  const bindHotkeys = useHotkeys as unknown as Mock;
  bindHotkeys.mockClear();
  await act(async () =>
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    ),
  );
  const boundKeys = bindHotkeys.mock.calls.map(([keys]) => keys);
  expect(boundKeys).toContain("ctrl+b");
  expect(boundKeys).not.toContain("ctrl+k");
});

test("the hide-moves key is left alone while a dialog owns the keyboard", async () => {
  const bindHotkeys = useHotkeys as unknown as Mock;
  bindHotkeys.mockClear();
  await act(async () =>
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    ),
  );
  const call = bindHotkeys.mock.calls.find(([keys]) => keys === "ctrl+b");
  const options = call?.[2] as
    | { ignoreEventWhen?: (event: KeyboardEvent) => boolean; preventDefault?: boolean }
    | undefined;
  expect(options?.preventDefault).toBe(true);

  const press = () => {
    let ignored: boolean | undefined;
    const listener = (event: KeyboardEvent) => {
      ignored = options?.ignoreEventWhen?.(event);
    };
    document.addEventListener("keydown", listener);
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true }),
    );
    document.removeEventListener("keydown", listener);
    return ignored;
  };
  expect(press()).toBe(false);

  const dialog = document.createElement("div");
  dialog.setAttribute("aria-modal", "true");
  document.body.append(dialog);
  try {
    expect(press()).toBe(true);
  } finally {
    dialog.remove();
  }
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const catalogues = import.meta.glob<{ translation: Record<string, string> }>(
  "../../translation/*.json",
  { eager: true, import: "default" },
);
test.each(Object.entries(catalogues))(
  "ships game-end and View menu copy in %s with fallback disabled",
  async (path, catalogue) => {
    const locale = path.split("/").at(-1)!.replace(".json", "");
    const i18n = createInstance();
    await i18n.init({
      lng: locale,
      fallbackLng: false,
      keySeparator: false,
      resources: { [locale]: catalogue },
    });
    for (const key of [
      "Notation.AnalysisAfterGame",
      "Notation.MarkGameEndHere",
      "Notation.ClearGameEnd",
      "GameInfo.Termination",
      "Notation.ShowEvaluations",
    ]) {
      expect(catalogue.translation[key]?.trim()).toBeTruthy();
      expect(i18n.t(key)).toBe(catalogue.translation[key]);
      expect(i18n.t(key)).not.toBe(key);
    }
  },
);

function queueAnimationFrames() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextId = 0;
  const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++nextId, callback);
    return nextId;
  });
  const cancel = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  const flushOne = () => {
    const [id, callback] = frames.entries().next().value!;
    frames.delete(id);
    callback(0);
  };
  return {
    frames,
    flushOne,
    flush: () => {
      while (frames.size) flushOne();
    },
    restore: () => {
      request.mockRestore();
      cancel.mockRestore();
    },
  };
}

function mountRealVirtualizer() {
  const viewport = document.createElement("div");
  Object.defineProperties(viewport, {
    clientHeight: { value: 100 },
    scrollHeight: { value: 3200 },
  });
  const offsets: number[] = [];
  const virtualizer = new Virtualizer<HTMLDivElement, Element>({
    count: 100,
    estimateSize: () => 32,
    getScrollElement: () => viewport,
    observeElementRect: (_instance, callback) => callback({ width: 300, height: 100 }),
    observeElementOffset: () => undefined,
    scrollToFn: elementScroll,
  });
  Object.defineProperty(viewport, "scrollTo", {
    value: ({ top }: ScrollToOptions) => {
      offsets.push(top!);
      virtualizer.scrollOffset = top!;
    },
  });
  // As Mantine's ScrollArea: a root holding the viewport and its scrollbar.
  const area = document.createElement("div");
  const scrollbar = document.createElement("div");
  const content = document.createElement("div");
  viewport.append(content);
  area.append(viewport, scrollbar);
  const cleanup = virtualizer._didMount();
  virtualizer._willUpdate();
  virtualizer.elementsCache.set(2, viewport);
  offsets.length = 0;
  return { virtualizer, offsets, cleanup, area, scrollbar, content };
}

/** Records the listeners added to and removed from `element`, by type and capture flag. */
function trackListeners(element: Element) {
  const active = new Map<string, number>();
  const key = (type: string, options?: boolean | AddEventListenerOptions) =>
    `${type}:${typeof options === "boolean" ? options : options?.capture === true}`;
  const add = vi
    .spyOn(element, "addEventListener")
    .mockImplementation(function (this: Element, type, listener, options) {
      active.set(key(type, options), (active.get(key(type, options)) ?? 0) + 1);
      EventTarget.prototype.addEventListener.call(this, type, listener, options);
    });
  const remove = vi
    .spyOn(element, "removeEventListener")
    .mockImplementation(function (this: Element, type, listener, options) {
      active.set(key(type, options), (active.get(key(type, options)) ?? 0) - 1);
      EventTarget.prototype.removeEventListener.call(this, type, listener, options);
    });
  return {
    added: () => [...active.keys()].sort(),
    open: () => [...active.entries()].filter(([, count]) => count !== 0).map(([name]) => name),
    restore: () => {
      add.mockRestore();
      remove.mockRestore();
    },
  };
}

test.each([false, true])(
  "cancels owned index verification after real virtualizer unmount (verify queued: %s)",
  (verifyQueued) => {
    const queue = queueAnimationFrames();
    const { virtualizer, offsets, cleanup } = mountRealVirtualizer();
    const getOffset = vi.spyOn(virtualizer, "getOffsetForIndex");
    try {
      const cancel = scrollNotationToIndex(virtualizer, 2, "center");
      expect(offsets).toEqual([30]);
      if (verifyQueued) queue.flushOne();
      const queuedCallback = queue.frames.values().next().value!;
      cleanup();
      virtualizer.scrollOffset = 1000;
      getOffset.mockClear();
      cancel();
      expect(queue.frames.size).toBe(0);
      expect(() => queue.flush()).not.toThrow();
      // A callback already dispatched before cancellation must also leave its owner alone.
      expect(() => queuedCallback(0)).not.toThrow();
      expect(getOffset).not.toHaveBeenCalled();
      expect(queue.frames.size).toBe(0);
      expect(offsets).toEqual([30]);
    } finally {
      cleanup();
      getOffset.mockRestore();
      queue.restore();
    }
  },
);

test("the library's unowned dynamic index frame throws after real virtualizer unmount", () => {
  const queue = queueAnimationFrames();
  const { virtualizer, cleanup } = mountRealVirtualizer();
  try {
    virtualizer.scrollToIndex(2, { align: "center" });
    cleanup();
    expect(() => queue.flush()).toThrow(TypeError);
  } finally {
    cleanup();
    queue.restore();
  }
});

test("owned index verification corrects a changed offset and cancellation stops retries", () => {
  const queue = queueAnimationFrames();
  const { virtualizer, offsets, cleanup } = mountRealVirtualizer();
  try {
    const cancel = scrollNotationToIndex(virtualizer, 2, "center");
    virtualizer.scrollOffset = 1000;
    queue.flushOne();
    expect(offsets).toEqual([30]);
    queue.flushOne();
    expect(offsets).toEqual([30, 30]);
    expect(virtualizer.scrollOffset).toBe(30);
    virtualizer.scrollOffset = 1000;
    queue.flushOne();
    cancel();
    queue.flush();
    expect(offsets).toEqual([30, 30]);
  } finally {
    cleanup();
    queue.restore();
  }
});

const USER_INPUT_EVENTS = ["wheel", "pointerdown", "touchstart"];

test("a key in the list does not end the owned index verification (row 68)", () => {
  const queue = queueAnimationFrames();
  const mounted = mountRealVirtualizer();
  const { virtualizer, offsets, cleanup } = mounted;
  try {
    scrollNotationToIndex(virtualizer, 2, "center");
    expect(offsets).toEqual([30]);
    // A key that moves nothing (an arrow at the end of a line, a lone Shift) while a control in
    // the list has focus: the verification still brings the list back to its target.
    mounted.content.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
    virtualizer.scrollOffset = 1000;
    queue.flush();
    expect(offsets).toEqual([30, 30]);
  } finally {
    cleanup();
    queue.restore();
  }
});

test.each(
  USER_INPUT_EVENTS.flatMap((type) => [
    [type, "scrollbar"],
    [type, "content"],
  ]),
)("the user's %s on the list's %s ends the owned index verification", (type, where) => {
  const queue = queueAnimationFrames();
  const mounted = mountRealVirtualizer();
  const { virtualizer, offsets, cleanup } = mounted;
  try {
    scrollNotationToIndex(virtualizer, 2, "center");
    expect(offsets).toEqual([30]);
    // The user scrolls elsewhere: a non-bubbling event on the scrollbar beside the viewport, or on
    // the content inside it, reaches only a capture listener on the scroll area.
    mounted[where as "scrollbar" | "content"].dispatchEvent(new Event(type));
    virtualizer.scrollOffset = 1000;
    queue.flush();
    expect(offsets).toEqual([30]);
    expect(queue.frames.size).toBe(0);
  } finally {
    cleanup();
    queue.restore();
  }
});

test.each([
  ["the cleanup", "cleanup"],
  ["its natural end", "end"],
  ["its last attempt", "attempts"],
  ["the user's input", "input"],
])("the owned index verification removes its listeners at %s", (_name, exit) => {
  const queue = queueAnimationFrames();
  const { virtualizer, offsets, cleanup, area } = mountRealVirtualizer();
  const listeners = trackListeners(area);
  try {
    const cancel = scrollNotationToIndex(virtualizer, 2, "center");
    expect(listeners.added()).toEqual(USER_INPUT_EVENTS.map((type) => `${type}:true`).sort());
    if (exit === "cleanup") cancel();
    else if (exit === "input") area.dispatchEvent(new Event("wheel"));
    else if (exit === "attempts") {
      // Something keeps moving the list off its target, so every check corrects it until the last.
      while (queue.frames.size > 0) {
        virtualizer.scrollOffset = 1000;
        queue.flushOne();
      }
    } else queue.flush();
    // Only the last-attempt case corrects the list after the first scroll.
    expect(offsets.length > 1).toBe(exit === "attempts");
    expect(queue.frames.size).toBe(0);
    expect(listeners.open()).toEqual([]);
  } finally {
    listeners.restore();
    cleanup();
    queue.restore();
  }
});

test("owned index verification scrolls to the updated target after a row is measured", () => {
  const queue = queueAnimationFrames();
  const { virtualizer, offsets, cleanup } = mountRealVirtualizer();
  try {
    const initialTarget = virtualizer.getOffsetForIndex(2, "center")![0];
    const cancel = scrollNotationToIndex(virtualizer, 2, "center");
    expect(offsets).toEqual([initialTarget]);

    virtualizer.resizeItem(2, 64);
    expect(virtualizer.getVirtualItems().find((item) => item.index === 2)?.size).toBe(64);
    const updatedTarget = virtualizer.getOffsetForIndex(2, "center")![0];
    expect(updatedTarget).not.toBe(initialTarget);
    // Measuring the target row changes its centered offset without a scroll correction.
    expect(offsets).toEqual([initialTarget]);

    queue.flushOne();
    queue.flushOne();
    expect(offsets).toEqual([initialTarget, updatedTarget]);
    expect(virtualizer.scrollOffset).toBe(updatedTarget);

    cancel();
    expect(queue.frames.size).toBe(0);
  } finally {
    cleanup();
    queue.restore();
  }
});

test("owned index verification follows a row measured after its first check", () => {
  const queue = queueAnimationFrames();
  const { virtualizer, offsets, cleanup } = mountRealVirtualizer();
  try {
    const initialTarget = virtualizer.getOffsetForIndex(2, "center")![0];
    const cancel = scrollNotationToIndex(virtualizer, 2, "center");
    // The first check finds the target reached before any row is measured (a slow machine).
    queue.flushOne();
    queue.flushOne();
    expect(offsets).toEqual([initialTarget]);

    // The row is measured taller only now, as after a switch to table view.
    const measuredSize = virtualizer.getVirtualItems().find((item) => item.index === 2)!.size;
    virtualizer.resizeItem(2, measuredSize + 40);
    // No render refreshes the virtualizer's measurements here: the very next check must read the
    // new height itself and scroll in the same check.
    queue.flushOne();
    queue.flushOne();
    const updatedTarget = virtualizer.getOffsetForIndex(2, "center")![0];
    expect(updatedTarget).not.toBe(initialTarget);
    expect(offsets).toEqual([initialTarget, updatedTarget]);
    expect(virtualizer.scrollOffset).toBe(updatedTarget);

    cancel();
    expect(queue.frames.size).toBe(0);
  } finally {
    cleanup();
    queue.restore();
  }
});

test("owned index verification settles once the list height holds still", () => {
  const queue = queueAnimationFrames();
  const { virtualizer, offsets, cleanup } = mountRealVirtualizer();
  try {
    scrollNotationToIndex(virtualizer, 2, "center");
    // Each check takes two frames; the target matches from the start, so only the three checks
    // with an unchanged list height run.
    for (let frame = 0; frame < 5; frame++) queue.flushOne();
    expect(queue.frames.size).toBe(1);
    queue.flushOne();
    expect(queue.frames.size).toBe(0);
    expect(offsets).toHaveLength(1);
  } finally {
    cleanup();
    queue.restore();
  }
});

test("owned index verification restarts the settle count when the height changes", () => {
  const queue = queueAnimationFrames();
  const { virtualizer, offsets, cleanup } = mountRealVirtualizer();
  try {
    scrollNotationToIndex(virtualizer, 50, "start");
    const lastItem = 99;
    // Two settled checks, then a row far below the target grows: the count starts over.
    for (let frame = 0; frame < 4; frame++) queue.flushOne();
    const size = virtualizer.getVirtualItems().at(-1)?.size ?? 32;
    virtualizer.resizeItem(lastItem, size + 40);
    for (let frame = 0; frame < 5; frame++) queue.flushOne();
    expect(queue.frames.size).toBe(1);
    queue.flushOne();
    queue.flushOne();
    expect(queue.frames.size).toBe(1);
    // The third check after the change finds the height settled and schedules nothing more.
    queue.flushOne();
    expect(queue.frames.size).toBe(0);
    expect(offsets).toHaveLength(1);
  } finally {
    cleanup();
    queue.restore();
  }
});

test("owned index verification stops re-checking a growing list after ten attempts", () => {
  const queue = queueAnimationFrames();
  const { virtualizer, offsets, cleanup } = mountRealVirtualizer();
  try {
    scrollNotationToIndex(virtualizer, 2, "start");
    let checks = 0;
    while (queue.frames.size) {
      queue.flushOne();
      if (queue.frames.size) queue.flushOne();
      checks++;
      // A row below the target grows before every check, so the height never holds still.
      virtualizer.resizeItem(99, 32 + checks * 8);
      expect(checks).toBeLessThanOrEqual(10);
    }
    // The tenth check finds the attempt budget spent and schedules nothing more.
    expect(checks).toBe(10);
    expect(offsets).toHaveLength(1);
  } finally {
    cleanup();
    queue.restore();
  }
});

test("owned index verification bounds unsuccessful scrolling to ten attempts", () => {
  const queue = queueAnimationFrames();
  const { virtualizer, offsets, cleanup } = mountRealVirtualizer();
  try {
    scrollNotationToIndex(virtualizer, 2, "center");
    while (queue.frames.size) {
      virtualizer.scrollOffset = 1000;
      queue.flushOne();
    }
    expect(offsets).toEqual(Array(10).fill(30));
  } finally {
    cleanup();
    queue.restore();
  }
});

test.each([false, true])(
  "notation cleanup cancels its owned index frames (started inside reveal: %s)",
  async (insideReveal) => {
    const queue = queueAnimationFrames();
    const height = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(insideReveal ? 100 : 0);
    const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      height: 200,
    } as DOMRect);
    try {
      const state = defaultTree();
      state.root.children = [
        createNode({ fen: "e4 b - - 0 1", move: parseUci("e2e4")!, san: "e4", halfMoves: 1 }),
      ];
      store.getState().setState({ ...state, position: [0] });
      await act(async () => {
        root.render(
          <TreeStateContext.Provider value={store}>
            <WorkspaceTabScope tabId="notation-test">
              <GameNotation />
            </WorkspaceTabScope>
          </TreeStateContext.Provider>,
        );
      });
      expect(virtualizerMock.scrollCalls).toHaveLength(insideReveal ? 0 : 1);
      if (insideReveal) {
        bounds.mockReturnValue({ height: 30 } as DOMRect);
        queue.flushOne();
        queue.flushOne();
      }
      expect(virtualizerMock.scrollCalls).toEqual([{ index: 0, options: { align: "center" } }]);
      expect(queue.frames.size).toBe(1);
      await act(async () => root.render(null));
      expect(queue.frames.size).toBe(0);
      queue.flush();
      expect(virtualizerMock.scrollCalls).toHaveLength(1);
    } finally {
      await act(async () => root.render(null));
      height.mockRestore();
      bounds.mockRestore();
      queue.restore();
    }
  },
);

// Follow-scroll harness: ply k's cell spans [(k - 1) * 30, (k - 1) * 30 + 24] in scroll-content
// coordinates, the viewport starts at client y 0, and rows are 30 px tall unless a test widens them.
const FOLLOW_PLY_PX = 30;
const FOLLOW_CELL_PX = 24;

async function renderFollowGame({
  height = 600,
  moves = 40,
  start,
  reducedMotion = true,
  viewportTop = 0,
  tableView = false,
  resizeObserver = false,
  view = {},
}: {
  height?: number;
  moves?: number;
  start: number;
  reducedMotion?: boolean;
  viewportTop?: number;
  tableView?: boolean;
  /** Installs a ResizeObserver whose records a test delivers through `resize`. */
  resizeObserver?: boolean;
  /** `readMode`: a repertoire in Read, whose list is the line to the current move. */
  view?: { readMode?: boolean; fixedView?: boolean };
}) {
  notationSettings.tableView = tableView;
  const queue = queueAnimationFrames();
  installMatchMediaStub({ matches: (query) => reducedMotion && query.includes("reduced-motion") });
  let clock = 0;
  const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
  let rowHeight = FOLLOW_PLY_PX;
  let cellHeight = FOLLOW_CELL_PX;
  // Added to every cell's position, as when rows above it are measured taller than estimated.
  let shift = 0;
  let viewport: HTMLElement | null = null;
  const observers: { callback: () => void; observed: Element[]; disconnected: boolean }[] = [];
  const originalResizeObserver = window.ResizeObserver;
  if (resizeObserver) {
    Object.defineProperty(window, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class {
        record: (typeof observers)[number];
        constructor(callback: () => void) {
          this.record = { callback, observed: [], disconnected: false };
          observers.push(this.record);
        }
        observe(element: Element) {
          this.record.observed.push(element);
        }
        unobserve() {}
        disconnect() {
          this.record.disconnected = true;
        }
      },
    });
  }
  const clientHeight = vi
    .spyOn(HTMLElement.prototype, "clientHeight", "get")
    .mockImplementation(() => height);
  const scrollHeight = vi
    .spyOn(HTMLElement.prototype, "scrollHeight", "get")
    .mockReturnValue(moves * FOLLOW_PLY_PX);
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      if (this.dataset.notationCurrent === "true") {
        const ply = Number(this.querySelector("[data-node]")!.getAttribute("data-node")!.slice(1));
        const top = viewportTop + (ply - 1) * FOLLOW_PLY_PX + shift - (viewport?.scrollTop ?? 0);
        return { top, bottom: top + cellHeight, height: cellHeight } as DOMRect;
      }
      if (this.hasAttribute("data-index")) {
        return { top: 0, bottom: rowHeight, height: rowHeight } as DOMRect;
      }
      return { top: viewportTop, bottom: viewportTop + height, height } as DOMRect;
    });

  const state = defaultTree();
  let parent = state.root;
  for (let ply = 1; ply <= moves; ply += 1) {
    const child = createNode({
      fen: `follow${ply} w - - 0 1`,
      move: parseUci("e2e4")!,
      san: `m${ply}`,
      halfMoves: ply,
    });
    parent.children = [child];
    parent = child;
  }
  store.getState().setState({ ...state, position: Array(start).fill(0) });
  if (view.readMode) store.getState().setEditMode("read");
  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation repertoireView={view.readMode} fixedView={view.fixedView} />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });
  viewport = virtualizerMock.current!.getScrollElement!() as HTMLElement;
  const scrollTo = (top: number) => {
    viewport!.scrollTop = top;
  };
  const reset = () => {
    virtualizerMock.offsetCalls.length = 0;
    virtualizerMock.indexRequests.length = 0;
  };
  return {
    queue,
    viewport,
    scrollTo,
    reset,
    goTo: async (ply: number) => {
      await act(async () => store.getState().goToMove(Array(ply).fill(0)));
    },
    // Hide or reveal the moves, as a preview's hidden prop or a tab's hide-moves state does.
    setHidden: async (hidden: boolean) => {
      await act(async () => {
        root.render(
          <TreeStateContext.Provider value={store}>
            <WorkspaceTabScope tabId="notation-test">
              <GameNotation hidden={hidden} />
            </WorkspaceTabScope>
          </TreeStateContext.Provider>,
        );
      });
    },
    // A real click on the ply's move button inside the notation (the cell mock navigates on click).
    // Each click is its own event task: the next action waits for the tasks it queued.
    clickMove: async (ply: number) => {
      await act(async () => {
        viewport!.querySelector<HTMLElement>(`[data-node="m${ply}"]`)!.click();
        await new Promise((resolve) => setTimeout(resolve));
      });
    },
    // A click on a notation descendant that stops propagation and navigates nowhere (as a game
    // reference in a comment does).
    clickStoppedChild: async () => {
      const child = document.createElement("button");
      child.addEventListener("click", (event) => event.stopPropagation());
      viewport!.append(child);
      await act(async () => {
        child.click();
        await new Promise((resolve) => setTimeout(resolve));
      });
      child.remove();
    },
    advanceClock: (ms: number) => {
      clock += ms;
    },
    setRowHeight: (value: number) => {
      rowHeight = value;
    },
    setCellHeight: (value: number) => {
      cellHeight = value;
    },
    setShift: (value: number) => {
      shift = value;
    },
    setHeight: (value: number) => {
      height = value;
    },
    // The observers of the notation's viewport, live or disconnected.
    viewportObservers: () => observers.filter((record) => record.observed.includes(viewport!)),
    // Delivers a ResizeObserver record to every live observer of the viewport.
    resize: async () => {
      await act(async () => {
        for (const record of observers) {
          if (!record.disconnected && record.observed.includes(viewport!)) record.callback();
        }
      });
    },
    restore: async () => {
      await act(async () => root.render(null));
      if (resizeObserver) {
        Object.defineProperty(window, "ResizeObserver", {
          configurable: true,
          writable: true,
          value: originalResizeObserver,
        });
      }
      queue.restore();
      now.mockRestore();
      clientHeight.mockRestore();
      scrollHeight.mockRestore();
      bounds.mockRestore();
    },
  };
}

describe("notation follow-scroll", () => {
  // Arrange a settled list: the first render's centring is the open path, not the one under test.
  async function settled(options: Parameters<typeof renderFollowGame>[0], top: number) {
    const game = await renderFollowGame(options);
    expect(virtualizerMock.indexRequests.some((request) => request.align === "center")).toBe(true);
    game.scrollTo(top);
    game.reset();
    return game;
  }

  test("hidden moves scroll nothing, and revealing centres the current move", async () => {
    const game = await settled({ start: 5 }, 0);
    try {
      await game.setHidden(true);
      game.reset();
      // A one-ply step to a mounted, fully visible row: while shown, the follow path would leave
      // the list still, so only the reveal's new-model path can produce the centring below.
      await game.goTo(6);
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(virtualizerMock.indexRequests).toEqual([]);
      await game.setHidden(false);
      // The harness's first inline row holds ply 6.
      expect(virtualizerMock.indexRequests).toEqual([{ index: 0, align: "center" }]);
    } finally {
      await game.restore();
    }
  });

  test("a step inside the band leaves the list still", async () => {
    const game = await settled({ start: 5 }, 0);
    try {
      await game.goTo(6);
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(virtualizerMock.indexRequests).toEqual([]);
    } finally {
      await game.restore();
    }
  });

  test("a forward step into the bottom margin turns the page to the margin below the top", async () => {
    const game = await settled({ start: 17 }, 0);
    try {
      await game.goTo(18);
      // Cell 18 spans 510-534, past the band's bottom at 600 - 96; it lands 96 px below the top.
      expect(virtualizerMock.offsetCalls).toEqual([414]);
      expect(virtualizerMock.indexRequests).toEqual([]);
    } finally {
      await game.restore();
    }
  });

  test("a backward step into the top margin turns the page to the margin above the bottom", async () => {
    const game = await settled({ start: 21 }, 500);
    try {
      await game.goTo(20);
      // Cell 20 spans 570-594 against a band from 596; its bottom lands 96 px above the bottom.
      expect(virtualizerMock.offsetCalls).toEqual([90]);
    } finally {
      await game.restore();
    }
  });

  test.each([
    ["the end of the list", 500, 33, 34, 600],
    ["the start of the list", 100, 7, 6, 0],
  ])("a page turn is clamped to %s", async (_name, top, start, next, expected) => {
    const game = await settled({ start }, top);
    try {
      await game.goTo(next);
      expect(virtualizerMock.offsetCalls).toEqual([expected]);
    } finally {
      await game.restore();
    }
  });

  test("a small panel narrows the margin to a quarter of its height", async () => {
    const game = await settled({ start: 5, height: 200 }, 0);
    try {
      await game.goTo(6);
      expect(virtualizerMock.offsetCalls).toEqual([100]);
    } finally {
      await game.restore();
    }
  });

  test("a page turn animates, and the next step snaps it to its end before deciding", async () => {
    const game = await settled({ start: 17, reducedMotion: false }, 0);
    try {
      await game.goTo(18);
      expect(virtualizerMock.offsetCalls).toEqual([]);
      game.queue.flushOne();
      game.advanceClock(75);
      game.queue.flushOne();
      expect(virtualizerMock.offsetCalls).toEqual([0, 362.25]);
      const [staleFrame] = [...game.queue.frames.values()];
      game.reset();

      await game.goTo(19);
      // Snapped to 414, cell 19 (540-564) is inside the band 510-918: no further scroll.
      expect(virtualizerMock.offsetCalls).toEqual([414]);
      expect(game.queue.frames.size).toBe(0);
      game.advanceClock(200);
      staleFrame(0);
      expect(virtualizerMock.offsetCalls).toEqual([414]);
    } finally {
      await game.restore();
    }
  });

  test("an uninterrupted page turn ends exactly on its target and then settles", async () => {
    const game = await settled({ start: 17, reducedMotion: false }, 0);
    try {
      await game.goTo(18);
      game.queue.flushOne();
      game.advanceClock(150);
      game.queue.flushOne();
      expect(virtualizerMock.offsetCalls).toEqual([0, 414]);
      game.queue.flush();
      expect(virtualizerMock.offsetCalls).toEqual([0, 414]);
      expect(game.queue.frames.size).toBe(0);
    } finally {
      await game.restore();
    }
  });

  test("rows measured during a page turn move its target with the cell", async () => {
    const game = await settled({ start: 21, reducedMotion: false }, 500);
    try {
      await game.goTo(20);
      game.queue.flushOne();
      // Rows above were measured 50 px taller: the cell moved down, and the turn follows it.
      game.setShift(50);
      game.advanceClock(150);
      game.queue.flushOne();
      expect(virtualizerMock.offsetCalls).toEqual([500, 140]);
      game.setShift(80);
      game.queue.flushOne();
      expect(virtualizerMock.offsetCalls).toEqual([500, 140, 170]);
      game.queue.flush();
      expect(virtualizerMock.offsetCalls).toEqual([500, 140, 170]);
    } finally {
      await game.restore();
    }
  });

  test("a page turn follows the cell mid-way, and an interruption carries the moved target", async () => {
    const game = await settled({ start: 17, reducedMotion: false }, 0);
    try {
      await game.goTo(18);
      game.queue.flushOne();
      game.setShift(40);
      game.advanceClock(75);
      game.queue.flushOne();
      // Target 454 (cell 550 - 96), distance 414 from the start: 454 - 414 * 0.125.
      expect(virtualizerMock.offsetCalls).toEqual([0, 402.25]);
      game.reset();
      await game.goTo(19);
      expect(virtualizerMock.offsetCalls).toEqual([454]);
    } finally {
      await game.restore();
    }
  });

  test("the settle check corrects late measurements and stops once the target holds", async () => {
    const game = await settled({ start: 17 }, 0);
    try {
      await game.goTo(18);
      expect(virtualizerMock.offsetCalls).toEqual([414]);
      game.queue.flushOne(); // stable 1
      game.setShift(20);
      game.queue.flushOne(); // corrected, stable count restarts
      expect(virtualizerMock.offsetCalls).toEqual([414, 434]);
      game.queue.flushOne();
      game.queue.flushOne();
      expect(game.queue.frames.size).toBe(1);
      game.queue.flushOne(); // third stable check in a row ends it
      expect(game.queue.frames.size).toBe(0);
      expect(virtualizerMock.offsetCalls).toEqual([414, 434]);
    } finally {
      await game.restore();
    }
  });

  test("the settle check gives up after ten attempts on a list that keeps moving", async () => {
    const game = await settled({ start: 17 }, 0);
    try {
      await game.goTo(18);
      let checks = 0;
      while (game.queue.frames.size > 0) {
        game.setShift(++checks);
        game.queue.flushOne();
      }
      expect(checks).toBe(10);
    } finally {
      await game.restore();
    }
  });

  test("unmounting while a finished turn settles stops the checks", async () => {
    const game = await settled({ start: 17 }, 0);
    try {
      await game.goTo(18);
      expect(game.queue.frames.size).toBe(1);
      await act(async () => root.render(null));
      expect(game.queue.frames.size).toBe(0);
    } finally {
      await game.restore();
    }
  });

  test("a jump during a page turn does not snap to the interrupted target", async () => {
    const game = await settled({ start: 17, reducedMotion: false }, 0);
    try {
      await game.goTo(18);
      game.queue.flushOne();
      game.advanceClock(75);
      game.queue.flushOne();
      game.reset();
      // Cell 25 (720-744) is visible at 362.25: the jump neither snaps nor scrolls.
      await game.goTo(25);
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(game.viewport.scrollTop).toBe(362.25);
    } finally {
      await game.restore();
    }
  });

  test("a click that navigates nowhere leaves nothing for the next step", async () => {
    const game = await settled({ start: 17 }, 0);
    try {
      // Clicking the current move changes nothing; the next step (a button or wheel, no key) turns.
      await game.clickMove(17);
      expect(virtualizerMock.offsetCalls).toEqual([]);
      await game.goTo(18);
      expect(virtualizerMock.offsetCalls).toEqual([414]);
    } finally {
      await game.restore();
    }
  });

  test("a click on a child that stops propagation leaves nothing for the next step", async () => {
    const game = await settled({ start: 17 }, 0);
    try {
      await game.clickStoppedChild();
      await game.goTo(18);
      expect(virtualizerMock.offsetCalls).toEqual([414]);
    } finally {
      await game.restore();
    }
  });

  test("a cell taller than the band shrinks the margin so it stays whole", async () => {
    const game = await settled({ start: 2, height: 80 }, 0);
    try {
      game.setCellHeight(64);
      await game.goTo(3);
      // Cell 3 spans 60-124; a margin of 8 ((80 - 64) / 2) keeps it inside 52-132.
      expect(virtualizerMock.offsetCalls).toEqual([52]);
    } finally {
      await game.restore();
    }
  });

  test("a viewport below other content measures the cell from its own top", async () => {
    const game = await settled({ start: 17, viewportTop: 120 }, 0);
    try {
      await game.goTo(18);
      expect(virtualizerMock.offsetCalls).toEqual([414]);
    } finally {
      await game.restore();
    }
  });

  test("a jump to an unmounted row takes the existing mount-then-reveal path", async () => {
    const game = await settled({ start: 5, moves: 60, tableView: true }, 0);
    try {
      await game.goTo(55);
      // Table row 27 is outside the 20 mounted rows: it is mounted at its start offset first.
      expect(virtualizerMock.indexRequests).toEqual([{ index: 27, align: "start" }]);
      expect(virtualizerMock.offsetCalls).toEqual([27 * 30]);
    } finally {
      await game.restore();
    }
  });

  test("a click on a visible move in the margin does not scroll, and the next key step does", async () => {
    const game = await settled({ start: 17 }, 0);
    try {
      await game.clickMove(18);
      expect(store.getState().position).toHaveLength(18);
      expect(virtualizerMock.offsetCalls).toEqual([]);
      await game.goTo(19);
      expect(virtualizerMock.offsetCalls).toEqual([444]);
    } finally {
      await game.restore();
    }
  });

  test("a key that moves nothing during a page turn lets the turn finish (row 68)", async () => {
    const game = await settled({ start: 17, reducedMotion: false }, 0);
    try {
      await game.goTo(18);
      game.queue.flushOne();
      game.advanceClock(75);
      game.queue.flushOne();
      expect(virtualizerMock.offsetCalls).toEqual([0, 362.25]);
      game.reset();
      // A control in the list has focus, so the key starts there; it moves nothing.
      game.viewport.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
      game.advanceClock(200);
      game.queue.flush();
      expect(virtualizerMock.offsetCalls).toEqual([414]);
    } finally {
      await game.restore();
    }
  });

  test("a viewport that shrinks during a backward page turn ends with the move in view (row 68)", async () => {
    const game = await settled({ start: 21, reducedMotion: false }, 500);
    try {
      await game.goTo(20);
      game.queue.flushOne();
      // The header above the list grows: the viewport is 300 px tall from here on.
      game.setHeight(300);
      game.advanceClock(200);
      game.queue.flush();
      // Cell 20 spans 570-594; its bottom lands one 75 px margin (a quarter of 300) above the
      // bottom edge, not where the 600 px viewport would have put it (90).
      expect(virtualizerMock.offsetCalls.at(-1)).toBe(369);
    } finally {
      await game.restore();
    }
  });

  test("a viewport that shrinks keeps a current move in view, and one scrolled away stays away (row 68)", async () => {
    const game = await settled({ start: 17, resizeObserver: true }, 0);
    try {
      expect(game.viewportObservers()).toHaveLength(1);
      // The observer's first record, at an unchanged height, scrolls nothing.
      await game.resize();
      expect(virtualizerMock.offsetCalls).toEqual([]);
      // The header above the list grows by 110 px: cell 17 (480-504) now ends below the bottom
      // edge, and the list scrolls the least that shows it whole.
      game.setHeight(490);
      await game.resize();
      expect(virtualizerMock.offsetCalls).toEqual([14]);

      // The player scrolls the current move out of view; a further shrink leaves the list there.
      game.scrollTo(700);
      game.reset();
      game.setHeight(400);
      await game.resize();
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(virtualizerMock.indexRequests).toEqual([]);
    } finally {
      await game.restore();
    }
  });

  test("a viewport shown again from a height of zero centres the current move (row 68)", async () => {
    const game = await renderFollowGame({ start: 17, height: 0, resizeObserver: true });
    try {
      const opening = virtualizerMock.indexRequests.at(-1)!;
      expect(opening.align).toBe("center");
      game.reset();
      const framesBefore = new Set(game.queue.frames.keys());
      game.setHeight(600);
      await game.resize();
      expect(virtualizerMock.indexRequests).toEqual([{ index: opening.index, align: "center" }]);
      const centring = [...game.queue.frames.keys()].filter((id) => !framesBefore.has(id));
      expect(centring.length).toBeGreaterThan(0);
      // The next record ends that centring's verification before deciding anew.
      game.setHeight(590);
      await game.resize();
      for (const id of centring) expect(game.queue.frames.has(id)).toBe(false);
    } finally {
      await game.restore();
    }
  });

  test("the viewport's observer is disconnected when the moves are hidden and on unmount", async () => {
    const game = await settled({ start: 17, height: 0, resizeObserver: true }, 0);
    try {
      const [first] = game.viewportObservers();
      await game.setHidden(true);
      expect(first.disconnected).toBe(true);
      await game.setHidden(false);
      const live = game.viewportObservers().filter((record) => !record.disconnected);
      expect(live).toHaveLength(1);
      // A centring started by a record is cancelled with the observer on unmount.
      game.setHeight(600);
      await game.resize();
      const pending = [...game.queue.frames.keys()];
      expect(pending.length).toBeGreaterThan(0);
      await act(async () => root.render(null));
      expect(live[0].disconnected).toBe(true);
      for (const id of pending) expect(game.queue.frames.has(id)).toBe(false);
    } finally {
      await game.restore();
    }
  });

  test("the user's wheel during a page turn stops it and leaves no target to snap to", async () => {
    const game = await settled({ start: 17, reducedMotion: false }, 0);
    try {
      await game.goTo(18);
      game.queue.flushOne();
      game.advanceClock(75);
      game.queue.flushOne();
      expect(virtualizerMock.offsetCalls).toEqual([0, 362.25]);
      game.reset();
      game.viewport.dispatchEvent(new Event("wheel"));
      game.advanceClock(200);
      game.queue.flush();
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(game.queue.frames.size).toBe(0);
      // The next step starts from where the user left the list, not from the abandoned turn's end
      // (without the wheel it snaps to 414 first).
      await game.goTo(19);
      expect(virtualizerMock.offsetCalls).not.toContain(414);
    } finally {
      await game.restore();
    }
  });

  // The engine's live score changes the store, but neither the tree, the cursor nor the view.
  async function writeEngineScore(value: number) {
    await act(async () =>
      store.getState().setEngineScore({ value: { type: "cp" as const, value }, wdl: null }),
    );
  }

  test("an engine score leaves a list the user scrolled away from where it is (row 71)", async () => {
    // The cursor sits on the last move; the user has scrolled up to the start of the game.
    const game = await settled({ start: 40 }, 600);
    try {
      // The opening's centring has settled; the user then scrolled to the top.
      game.queue.flush();
      game.reset();
      game.scrollTo(0);
      await writeEngineScore(31);
      await writeEngineScore(32);
      game.queue.flush();
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(virtualizerMock.indexRequests).toEqual([]);
      expect(game.viewport.scrollTop).toBe(0);
    } finally {
      await game.restore();
    }
  });

  test("an engine score during a page turn lets the turn finish", async () => {
    const game = await settled({ start: 17, reducedMotion: false }, 0);
    try {
      await game.goTo(18);
      game.queue.flushOne();
      game.advanceClock(75);
      game.queue.flushOne();
      expect(virtualizerMock.offsetCalls).toEqual([0, 362.25]);
      game.reset();
      await writeEngineScore(20);
      game.advanceClock(100);
      game.queue.flush();
      // The turn runs on to its target and settles there; nothing centres.
      expect(virtualizerMock.offsetCalls[0]).toBe(414);
      expect(new Set(virtualizerMock.offsetCalls)).toEqual(new Set([414]));
      expect(virtualizerMock.indexRequests).toEqual([]);
    } finally {
      await game.restore();
    }
  });

  test("a step after an engine score still follows instead of centring", async () => {
    const game = await settled({ start: 17 }, 0);
    try {
      await writeEngineScore(20);
      await game.goTo(18);
      expect(virtualizerMock.offsetCalls).toEqual([414]);
      expect(virtualizerMock.indexRequests).toEqual([]);
    } finally {
      await game.restore();
    }
  });

  test("an engine score right after a click that navigated nowhere leaves the next step a key step", async () => {
    const game = await settled({ start: 17 }, 0);
    const child = document.createElement("button");
    child.addEventListener("click", (event) => event.stopPropagation());
    game.viewport.append(child);
    try {
      // The score lands before the task that drops the click.
      await act(async () => {
        child.click();
        store.getState().setEngineScore({ value: { type: "cp" as const, value: 12 }, wdl: null });
        await new Promise((resolve) => setTimeout(resolve));
      });
      // A key step into the bottom margin turns the page; an inherited click would keep it still.
      await game.goTo(18);
      expect(virtualizerMock.offsetCalls).toEqual([414]);
    } finally {
      child.remove();
      await game.restore();
    }
  });

  test.each<[string, () => void, { readMode?: boolean }]>([
    ["Show variations", () => notationSettings.setShowVariations((value) => !value), {}],
    ["Show diagrams", () => notationSettings.setShowDiagrams((value) => !value), {}],
    ["Show engine lines", () => notationSettings.setEngineLines((value) => !value), {}],
    [
      "Only the current move's comment",
      () => notationSettings.setCurrentCommentOnly((value) => !value),
      { readMode: true },
    ],
  ])("%s centres instead of following", async (_name, toggle, view) => {
    notationSettings.showComments = true;
    const game = await settled({ start: 10, view }, 0);
    try {
      await act(async () => toggle());
      expect(virtualizerMock.indexRequests).toContainEqual(
        expect.objectContaining({ align: "center" }),
      );
    } finally {
      await game.restore();
    }
  });

  test.each<[string, () => void, () => void, { readMode?: boolean; fixedView?: boolean }]>([
    [
      "Only the current move's comment outside a Read line",
      () => undefined,
      () => notationSettings.setCurrentCommentOnly((value) => !value),
      {},
    ],
    [
      "Only the current move's comment while comments are hidden",
      () => notationSettings.setShowComments(false),
      () => notationSettings.setCurrentCommentOnly((value) => !value),
      { readMode: true },
    ],
    [
      "Show engine lines while variations are hidden",
      () => notationSettings.setShowVariations(false),
      () => notationSettings.setEngineLines((value) => !value),
      {},
    ],
    [
      "Show engine lines in a fixed view",
      () => undefined,
      () => notationSettings.setEngineLines((value) => !value),
      { fixedView: true },
    ],
    [
      "Show variations on a Read line",
      () => undefined,
      () => notationSettings.setShowVariations((value) => !value),
      { readMode: true },
    ],
    [
      "Show engine lines on a Read line",
      () => undefined,
      () => notationSettings.setEngineLines((value) => !value),
      { readMode: true },
    ],
  ])("%s has no effect and moves no list", async (_name, arrange, toggle, view) => {
    notationSettings.showComments = true;
    arrange();
    const game = await settled({ start: 10, view }, 0);
    try {
      await act(async () => toggle());
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(virtualizerMock.indexRequests).toEqual([]);
    } finally {
      await game.restore();
    }
  });

  test("another tree in the same tab centres even with an equal cursor path", async () => {
    const game = await settled({ start: 10 }, 0);
    const replace = () =>
      act(async () =>
        store.getState().setState({
          ...defaultTree(),
          root: structuredClone(store.getState().root),
          position: Array(10).fill(0),
        }),
      );
    try {
      // The first replacement also drops the first document's fold memory; the second changes
      // nothing but the document.
      await replace();
      game.queue.flush();
      game.scrollTo(0);
      game.reset();
      await replace();
      expect(virtualizerMock.indexRequests).toContainEqual(
        expect.objectContaining({ align: "center" }),
      );
    } finally {
      await game.restore();
    }
  });

  test("a file install scrolls nothing over the previous rows and centres once it releases the view", async () => {
    const game = await settled({ start: 5 }, 0);
    try {
      game.queue.flush();
      game.reset();
      // As the file freshness gate installs a reloaded file: the view keeps the previous tree's
      // rows while the store already holds the new document and cursor.
      deferTreeView(store);
      await act(async () =>
        store.getState().setState({
          ...defaultTree(),
          root: store.getState().root,
          position: Array(30).fill(0),
        }),
      );
      game.queue.flush();
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(virtualizerMock.indexRequests).toEqual([]);
      await act(async () => releaseTreeView(store));
      expect(virtualizerMock.indexRequests).toContainEqual(
        expect.objectContaining({ align: "center" }),
      );
    } finally {
      await game.restore();
    }
  });

  test("a page turn removes its listeners when it settles", async () => {
    const game = await settled({ start: 17, reducedMotion: false }, 0);
    const listeners = trackListeners(game.viewport.parentElement!);
    try {
      await game.goTo(18);
      expect(listeners.added()).toEqual(USER_INPUT_EVENTS.map((type) => `${type}:true`).sort());
      game.queue.flushOne();
      game.advanceClock(150);
      game.queue.flush();
      expect(game.queue.frames.size).toBe(0);
      expect(listeners.open()).toEqual([]);
    } finally {
      listeners.restore();
      await game.restore();
    }
  });

  test("a click during a page turn stops the list where it is", async () => {
    const game = await settled({ start: 17, reducedMotion: false }, 0);
    try {
      await game.goTo(18);
      game.queue.flushOne();
      game.advanceClock(75);
      game.queue.flushOne();
      game.reset();
      await game.clickMove(17);
      expect(store.getState().position).toHaveLength(17);
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(game.viewport.scrollTop).toBe(362.25);
      expect(game.queue.frames.size).toBe(0);
    } finally {
      await game.restore();
    }
  });

  test.each([
    ["forward onto a visible move in the top margin", 400, 14, 15, []],
    ["backward onto a visible move in the bottom margin", 0, 19, 18, []],
    ["forward onto a move above the viewport", 600, 4, 5, [24]],
    ["backward onto a move below the viewport", 0, 30, 29, [360]],
  ])("a step %s", async (_name, top, start, next, expected) => {
    const game = await settled({ start }, top);
    try {
      await game.goTo(next);
      expect(virtualizerMock.offsetCalls).toEqual(expected);
    } finally {
      await game.restore();
    }
  });

  test("a jump to a visible move stays, a jump out of view centres", async () => {
    const game = await settled({ start: 5 }, 0);
    try {
      await game.goTo(15);
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(virtualizerMock.indexRequests).toEqual([]);
      await game.goTo(35);
      expect(virtualizerMock.indexRequests).toContainEqual(
        expect.objectContaining({ align: "center" }),
      );
    } finally {
      await game.restore();
    }
  });

  test("a view switch centres instead of following", async () => {
    const game = await settled({ start: 10 }, 0);
    try {
      await act(async () => notationSettings.setTableView(true));
      expect(virtualizerMock.indexRequests).toContainEqual(
        expect.objectContaining({ align: "center" }),
      );
    } finally {
      await game.restore();
    }
  });

  test("a row taller than the panel keeps the reveal path", async () => {
    const game = await settled({ start: 20 }, 0);
    try {
      game.setRowHeight(700);
      await game.goTo(21);
      // The follow step stays out; the reveal path waits a frame, then scrolls cell 21 (600-624)
      // just into view instead of turning the page to 504.
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(game.queue.frames.size).toBe(1);
      game.queue.flushOne();
      game.queue.flushOne();
      expect(virtualizerMock.offsetCalls).toEqual([24]);
    } finally {
      await game.restore();
    }
  });

  test.each([
    ["the row mounting", "mount"],
    ["its last attempt", "attempts"],
    ["the cleanup", "cleanup"],
  ])("the tall-row reveal removes its listeners at %s", async (_name, exit) => {
    const game = await settled({ start: 20 }, 0);
    const listeners = trackListeners(game.viewport.parentElement!);
    try {
      game.setRowHeight(700);
      await game.goTo(21);
      expect(listeners.open()).toHaveLength(USER_INPUT_EVENTS.length);
      if (exit === "cleanup") {
        await act(async () => root.render(null));
      } else {
        // Without its row the reveal keeps looking until its last attempt, then gives up.
        if (exit === "attempts")
          game.viewport.querySelectorAll("[data-index]").forEach((row) => row.remove());
        game.queue.flush();
      }
      // Only a mounted row is scrolled into view.
      expect(virtualizerMock.offsetCalls).toEqual(exit === "mount" ? [24] : []);
      expect(game.queue.frames.size).toBe(0);
      expect(listeners.open()).toEqual([]);
    } finally {
      listeners.restore();
      await game.restore();
    }
  });

  test("the user's wheel while a tall row is revealed ends the reveal", async () => {
    const game = await settled({ start: 20 }, 0);
    const listeners = trackListeners(game.viewport.parentElement!);
    try {
      game.setRowHeight(700);
      await game.goTo(21);
      expect(listeners.added()).toEqual(USER_INPUT_EVENTS.map((type) => `${type}:true`).sort());
      game.viewport.dispatchEvent(new Event("wheel"));
      game.queue.flush();
      // Without the wheel the reveal scrolls cell 21 into view (24).
      expect(virtualizerMock.offsetCalls).toEqual([]);
      expect(listeners.open()).toEqual([]);
    } finally {
      listeners.restore();
      await game.restore();
    }
  });

  test("unmounting during a page turn stops it and removes its listeners", async () => {
    const game = await settled({ start: 17, reducedMotion: false }, 0);
    const listeners = trackListeners(game.viewport.parentElement!);
    try {
      await game.goTo(18);
      game.queue.flushOne();
      expect(game.queue.frames.size).toBe(1);
      expect(listeners.open()).toHaveLength(USER_INPUT_EVENTS.length);
      await act(async () => root.render(null));
      expect(game.queue.frames.size).toBe(0);
      expect(listeners.open()).toEqual([]);
      game.reset();
      game.queue.flush();
      expect(virtualizerMock.offsetCalls).toEqual([]);
    } finally {
      listeners.restore();
      await game.restore();
    }
  });
});

test("table notation shows the live engine score ahead of the saved one", async () => {
  notationSettings.showComments = true;
  notationSettings.tableView = true;
  const state = defaultTree();
  const e4 = createNode({ fen: "e4 b - - 0 1", move: parseUci("e2e4")!, san: "e4", halfMoves: 1 });
  e4.score = { value: { type: "cp", value: 30 }, wdl: null };
  const e5 = createNode({ fen: "e5 w - - 0 2", move: parseUci("e7e5")!, san: "e5", halfMoves: 2 });
  e5.score = { value: { type: "cp", value: 20 }, wdl: null };
  e4.children = [e5];
  state.root.children = [e4];
  store.getState().setState({ ...state, position: [0, 0] });

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });
  expect(host.querySelector('[data-node="e5"]')?.getAttribute("data-score-text")).toBe("+0.2");
  await act(async () =>
    store.getState().setEngineScore({ value: { type: "cp", value: -150 }, wdl: null }),
  );

  expect(host.querySelector('[data-node="e4"]')?.getAttribute("data-score-text")).toBe("+0.3");
  expect(host.querySelector('[data-node="e5"]')?.getAttribute("data-score-text")).toBe("-1.5");
});

test.each([false, true])(
  "the Coach's comment follows the player's in comment rows and under a diagram (table view: %s)",
  async (tableView) => {
    notationSettings.showComments = true;
    notationSettings.showDiagrams = true;
    notationSettings.tableView = tableView;
    const state = defaultTree();
    const e4 = createNode({
      fen: "e4 b - - 0 1",
      move: parseUci("e2e4")!,
      san: "e4",
      halfMoves: 1,
    });
    e4.comment = "Mine.";
    e4.coachComment = "The Coach's.";
    e4.diagram = true;
    const e5 = createNode({
      fen: "e5 w - - 0 2",
      move: parseUci("e7e5")!,
      san: "e5",
      halfMoves: 2,
    });
    const nf3 = createNode({
      fen: "nf3 b - - 1 2",
      move: parseUci("g1f3")!,
      san: "Nf3",
      halfMoves: 3,
    });
    nf3.coachComment = "Develops.";
    // A diagram move with only the Coach's comment still shows it under its board.
    e5.diagram = true;
    e5.coachComment = "Only the Coach.";
    e5.children = [nf3];
    e4.children = [e5];
    state.root.children = [e4];
    store.getState().setState(state);
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });

    const diagrams = [...host.querySelectorAll("[data-notation-diagram]")];
    expect(diagrams).toHaveLength(2);
    expect(diagrams[1].querySelector("[data-comment]")?.getAttribute("data-comment")).toBe(
      "Only the Coach.",
    );
    // The diagram row carries both comments; the move cell leaves its Coach comment to it.
    const diagram = diagrams[0];
    const shown = [...diagram.querySelectorAll("[data-comment]")].map((node) => [
      node.getAttribute("data-comment"),
      node.getAttribute("data-coach"),
    ]);
    expect(shown).toEqual([
      ["Mine.", null],
      ["The Coach's.", ""],
    ]);
    // Inline, the cell leaves it to the diagram row (a table cell never shows comments). Without a
    // diagram the cell shows it inline; in table view a comment row does.
    const e4Cell = host.querySelector('[data-node="e4"]');
    const nf3Cell = host.querySelector('[data-node="Nf3"]');
    const rowComment = host.querySelector('[data-comment="Develops."]');
    expect({
      e4Inline: tableView ? null : e4Cell?.getAttribute("data-coach-comment"),
      nf3Cell: tableView ? null : nf3Cell?.getAttribute("data-coach-comment"),
      row: rowComment?.getAttribute("data-coach") ?? null,
    }).toEqual({
      e4Inline: null,
      nf3Cell: tableView ? null : "Develops.",
      row: tableView ? "" : null,
    });
  },
);

describe("fixed view", () => {
  // 1.e4 (1.d4) 1...e5, with a comment before the first move (its own row in every layout).
  const renderNotation = async (props: React.ComponentProps<typeof GameNotation>) => {
    const state = defaultTree();
    const e4 = createNode({
      fen: "e4 b - - 0 1",
      move: parseUci("e2e4")!,
      san: "e4",
      halfMoves: 1,
    });
    const d4 = createNode({
      fen: "d4 b - - 0 1",
      move: parseUci("d2d4")!,
      san: "d4",
      halfMoves: 1,
    });
    const e5 = createNode({
      fen: "e5 w - - 0 2",
      move: parseUci("e7e5")!,
      san: "e5",
      halfMoves: 2,
    });
    e4.children = [e5];
    state.root.children = [e4, d4];
    state.root.comment = "The main move.";
    store.getState().setState(state);
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation {...props} />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });
  };

  test("a notation without edit actions follows the table view and Show variations (the endgame trainer)", async () => {
    notationSettings.tableView = true;
    notationSettings.showVariations = false;
    await renderNotation({ moveActions: false });
    expect(host.querySelector("table")).not.toBeNull();
    expect(host.querySelector('[data-node="d4"]')).toBeNull();
    expect(host.querySelector("[data-fixed-view]")).toBeNull();
  });

  test("a fixed view stays an inline list with every variation (a puzzle's variation tree)", async () => {
    notationSettings.tableView = true;
    notationSettings.showVariations = false;
    await renderNotation({ moveActions: false, fixedView: true });
    expect(host.querySelector("table")).toBeNull();
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();
    // Its cells learn the view is fixed, so they show glyphs with comments off.
    expect(host.querySelector('[data-node="e4"]')?.getAttribute("data-fixed-view")).toBe("true");
    // MoveCell.module.css: a puzzle's tree keeps the website's quiet current move.
    const rows = () =>
      host.querySelector("[data-notation-rows]")?.getAttribute("data-notation-rows");
    expect(rows()).toBe("puzzle");
    // GameNotation.module.css: only a list that shows the table takes its text edge.
    expect(host.querySelector("[data-notation-table]")).toBeNull();
    await renderNotation({ moveActions: false });
    expect(rows()).toBe("game");
    expect(host.querySelector("[data-notation-table]")).not.toBeNull();
  });

  test("a fixed table layout shows the table whatever the View setting, every variation still", async () => {
    notationSettings.tableView = false;
    notationSettings.showVariations = false;
    await renderNotation({ moveActions: false, fixedView: true, alwaysTable: true });
    expect(host.querySelector("table")).not.toBeNull();
    expect(host.querySelector("[data-notation-table]")).not.toBeNull();
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();
    // Without it a fixed view stays the inline list.
    await renderNotation({ moveActions: false, fixedView: true });
    expect(host.querySelector("table")).toBeNull();
  });

  test("a frameless notation draws no border of its own", async () => {
    // The theme borders every Paper (styles/Paper.module.css); only an inline style lifts it.
    const border = () => host.querySelector<HTMLElement>('[style*="border"]')?.style.borderStyle;
    await renderNotation({ moveActions: false, fixedView: true });
    expect(border()).toBeUndefined();
    await renderNotation({ moveActions: false, fixedView: true, frameless: true });
    expect(border()).toBe("none");
  });

  test("the bin sits on the last move of the line through the cursor, only where it is offered", async () => {
    const actions = { promote: vi.fn(), delete: vi.fn() };
    const binOn = () =>
      [...host.querySelectorAll('[data-bin="true"]')].map((cell) => cell.getAttribute("data-node"));
    await renderNotation({ moveActions: { ...actions, lineEndBin: true }, fixedView: true });
    // At the start the line is the main line: 1.e4 e5.
    expect(binOn()).toEqual(["e5"]);
    await act(async () => store.getState().goToMove([0]));
    expect(binOn()).toEqual(["e5"]);
    await act(async () => store.getState().goToMove([1]));
    expect(binOn()).toEqual(["d4"]);
    await renderNotation({ moveActions: actions, fixedView: true });
    expect(binOn()).toEqual([]);
    await renderNotation({ moveActions: false, fixedView: true });
    expect(binOn()).toEqual([]);
  });

  test("a fixed view's comment rows stay inline too", async () => {
    notationSettings.tableView = true;
    notationSettings.showComments = true;
    await renderNotation({ moveActions: false, fixedView: true });
    expect(host.querySelector('[data-comment="The main move."]')).not.toBeNull();
    expect(host.querySelector("table")).toBeNull();
  });
});

test("Show evaluations alone decides the table's evaluation numbers, not Show comments", async () => {
  notationSettings.tableView = true;
  notationSettings.showComments = false;
  const state = defaultTree();
  const e4 = createNode({ fen: "e4 b - - 0 1", move: parseUci("e2e4")!, san: "e4", halfMoves: 1 });
  e4.score = { value: { type: "cp", value: 30 }, wdl: null };
  const e5 = createNode({ fen: "e5 w - - 0 2", move: parseUci("e7e5")!, san: "e5", halfMoves: 2 });
  e5.score = { value: { type: "cp", value: 40 }, wdl: null };
  e4.children = [e5];
  state.root.children = [e4];
  store.getState().setState(state);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });
  const scoreText = (san: string) =>
    host.querySelector(`[data-node="${san}"]`)?.getAttribute("data-score-text");
  // Comments off, evaluations on: the numbers stay, White's and Black's.
  expect(scoreText("e4")).toBe("+0.3");
  expect(scoreText("e5")).toBe("+0.4");

  // Evaluations off: the number goes, whether comments are shown or not.
  await act(async () => notationSettings.setEvaluations(false));
  expect(scoreText("e4")).toBeNull();
  expect(scoreText("e5")).toBeNull();
  await act(async () => notationSettings.setShowComments(true));
  expect(scoreText("e4")).toBeNull();
  expect(scoreText("e5")).toBeNull();

  await act(async () => notationSettings.setEvaluations(true));
  expect(scoreText("e4")).toBe("+0.3");
  expect(scoreText("e5")).toBe("+0.4");
});

test("table comments annotate their move's position, or before it for a pre-move comment", async () => {
  notationSettings.showComments = true;
  notationSettings.tableView = true;
  const state = defaultTree();
  const e4 = createNode({ fen: "e4 b - - 0 1", move: parseUci("e2e4")!, san: "e4", halfMoves: 1 });
  const e5 = createNode({ fen: "e5 w - - 0 2", move: parseUci("e7e5")!, san: "e5", halfMoves: 2 });
  e4.comment = "After e4";
  e5.startingComment = "Before e5";
  e4.children = [e5];
  state.root.children = [e4];
  store.getState().setState(state);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  const annotated = (comment: string) =>
    host.querySelector(`[data-comment="${comment}"]`)?.getAttribute("data-annotated-fen");
  expect(annotated("After e4")).toBe(e4.fen);
  expect(annotated("Before e5")).toBe(e4.fen);
});

test("a diagram's comment annotates the diagram's position", async () => {
  notationSettings.showComments = true;
  const state = defaultTree();
  const e4 = createNode({
    fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  e4.diagram = true;
  e4.comment = "Diagram note";
  state.root.children = [e4];
  store.getState().setState(state);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  expect(host.querySelector("[data-notation-diagram]")).not.toBeNull();
  expect(
    host.querySelector('[data-comment="Diagram note"]')?.getAttribute("data-annotated-fen"),
  ).toBe(e4.fen);
});

test("forwards a variation's starting comment prose to its mounted move cell", async () => {
  notationSettings.showComments = true;
  const state = defaultTree();
  const mainline = createNode({
    fen: "mainline b - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  const variation = createNode({
    fen: "variation b - - 0 1",
    move: parseUci("d2d4")!,
    san: "d4",
    halfMoves: 1,
  });
  variation.startingComment = "Another opening [%evp 0,34]";
  state.root.children = [mainline, variation];
  store.getState().setState(state);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  expect(host.querySelector('[data-node="d4"]')?.getAttribute("data-starting-comment")).toBe(
    "Another opening",
  );
});

test("virtualizes a 20,000-node line and navigates/highlights mounted moves", async () => {
  const state = defaultTree();
  let parent = state.root;
  const sharedMove = parseUci("e2e4")!;
  const sharedNags: [] = [];
  const sharedShapes: [] = [];
  for (let index = 1; index <= 20_000; index += 1) {
    const child: TreeNode = {
      fen: "line w - - 0 1",
      move: sharedMove,
      san: `m${index}`,
      children: [],
      score: null,
      depth: null,
      halfMoves: index,
      shapes: sharedShapes,
      nags: sharedNags,
      comment: "",
    };
    parent.children = [child];
    parent = child;
  }
  store.getState().setState(state);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId={"notation-test"}>
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  const mounted = () => [...host.querySelectorAll<HTMLButtonElement>("[data-move-cell]")];
  expect(virtualizerMock.current?.count).toBeGreaterThan(600);
  expect(mounted().length).toBeLessThanOrEqual(20 * NOTATION_ROW_MAX_MOVES);
  expect(host.querySelector('[data-node="m1"][data-current="false"]')).not.toBeNull();

  await act(async () => mounted()[1].click());
  expect(store.getState().position).toEqual([0, 0]);
  expect(host.querySelector('[data-node="m2"][data-current="true"]')).not.toBeNull();
});

test("scrolls to a deep current node row after navigation", async () => {
  const state = defaultTree();
  let parent = state.root;
  const targetPath: number[] = [];
  let target: TreeNode = state.root;
  for (let index = 1; index <= 20_000; index += 1) {
    const child = createNode({
      fen: "line w - - 0 1",
      move: parseUci("e2e4")!,
      san: `m${index}`,
      halfMoves: index,
    });
    parent.children = [child];
    parent = child;
    targetPath.push(0);
    target = child;
  }
  store.getState().setState(state);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId={"notation-test"}>
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  const model = buildNotationRows(state.root, {
    showVariations: true,
    showComments: false,
    showDiagrams: true,
    tableView: false,
  });
  const targetRow = model.rowForNode.get(target);
  expect(targetRow).toBeDefined();
  expect(targetRow).toBeGreaterThan(20);
  virtualizerMock.scrollCalls.length = 0;

  await act(async () => {
    store.getState().goToMove(targetPath);
  });

  expect(virtualizerMock.scrollCalls).toContainEqual({
    index: targetRow,
    options: { align: "center" },
  });
});

test("scrolls to the nearest listed ancestor inside a collapsed variation", async () => {
  const state = defaultTree();
  const move = parseUci("e2e4")!;
  const mainline = createNode({
    fen: "mainline w - - 0 1",
    move,
    san: "mainline",
    halfMoves: 1,
  });
  const mainlineContinuation = createNode({
    fen: "continuation b - - 0 1",
    move,
    san: "continuation",
    halfMoves: 2,
  });
  const variation = createNode({
    fen: "variation b - - 0 1",
    move,
    san: "variation",
    halfMoves: 2,
  });
  const deepVariation = createNode({
    fen: "deep-variation w - - 0 1",
    move,
    san: "deep-variation",
    halfMoves: 3,
  });
  state.root.children = [mainline];
  mainline.children = [mainlineContinuation, variation];
  variation.children = [deepVariation];
  const past = ["m4", "m5", "m6"].map((san, index) =>
    createNode({ fen: `${san} w - - 0 1`, move, san, halfMoves: 4 + index }),
  );
  deepVariation.children = [past[0]];
  past[0].children = [past[1]];
  past[1].children = [past[2]];
  store.getState().setState(state);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId={"notation-test"}>
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  const toggle = host.querySelector<HTMLButtonElement>('[aria-label="Notation.ToggleVariation"]');
  expect(toggle).not.toBeNull();
  await act(async () => toggle!.click());
  virtualizerMock.scrollCalls.length = 0;

  const collapsedModel = buildNotationRows(state.root, {
    showVariations: true,
    showComments: false,
    showDiagrams: true,
    tableView: false,
    lineFolds: { states: new Map([[variationCollapseKey(state.root, [0, 1]), true]]) },
  });
  // The folded line still lists its first moves; the deeper one is hidden behind them.
  expect(collapsedModel.rowForNode.has(past[2])).toBe(false);
  const ancestorRow = collapsedModel.rowForNode.get(past[0]);
  expect(ancestorRow).toBeDefined();

  await act(async () => {
    store.getState().goToMove([0, 1, 0, 0, 0, 0]);
  });

  expect(virtualizerMock.scrollCalls).toContainEqual({
    index: ancestorRow,
    options: { align: "center" },
  });
});

/** The row component inside a mounted virtual row, after its guide lines. */
function rowSurface(element: Element | null | undefined): HTMLElement | null {
  return (element?.querySelector(":scope > :not([data-notation-guide])") as HTMLElement) ?? null;
}

test.each([false, true])(
  "places the side-line look, the depth and one guide per level on every row (tableView: %s)",
  async (tableView) => {
    notationSettings.showComments = true;
    notationSettings.tableView = tableView;

    const state = defaultTree();
    state.root.comment = "root comment";
    const move = parseUci("e2e4")!;
    const e4 = createNode({
      fen: "e4 b - - 0 1",
      move,
      san: "e4",
      halfMoves: 1,
    });
    e4.comment = "main comment";
    const e5 = createNode({
      fen: "e5 w - - 0 1",
      move,
      san: "e5",
      halfMoves: 2,
    });
    const d4 = createNode({
      fen: "d4 b - - 0 1",
      move,
      san: "d4",
      halfMoves: 1,
    });
    const d5 = createNode({
      fen: "d5 w - - 0 1",
      move,
      san: "d5",
      halfMoves: 2,
    });
    const nf6 = createNode({
      fen: "nf6 b - - 0 1",
      move,
      san: "Nf6",
      halfMoves: 2,
    });
    state.root.children = [e4, d4];
    e4.children = [e5];
    d4.children = [d5, nf6];
    store.getState().setState(state);

    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });

    const model = buildNotationRows(state.root, {
      showVariations: true,
      showComments: true,
      showDiagrams: true,
      tableView,
    });
    expect(model.rows.some((row) => row.type === "comment")).toBe(true);
    expect(model.rows.some((row) => row.type === "table")).toBe(tableView);
    expect(model.rows.some((row) => row.type === "moves" && row.depth === 0)).toBe(!tableView);

    const mounted = [...host.querySelectorAll("[data-index]")];
    expect(mounted.length).toBe(model.rows.length);
    for (const element of mounted) {
      const row = model.rows[Number(element.getAttribute("data-index"))];
      const surface = rowSurface(element);
      const sideLine = "sideLine" in row && row.sideLine;
      expect(surface?.classList.contains(styles.sideLine) ?? false).toBe(sideLine);
      // Comment, table and boundary rows are not indented. Down to the fourth level a row has as
      // many columns as levels.
      const columns = "guides" in row ? String(row.depth) : "";
      expect(surface?.style.getPropertyValue("--notation-columns")).toBe(columns);
      const guides = [...element.querySelectorAll(":scope > [data-notation-guide]")];
      const expected = "guides" in row ? row.guides : [];
      expect(guides.length).toBe(expected.length);
      guides.forEach((guide, level) => {
        expect(guide.hasAttribute("data-guide-start")).toBe(expected[level].start);
        expect(guide.hasAttribute("data-guide-end")).toBe(expected[level].end);
      });
    }

    // The side line's first row carries its toggle on its own guide line.
    const headIndex = model.rows.findIndex(
      (row) => row.type === "moves" && row.lineHead?.node === d4,
    );
    const headElement = host.querySelector(`[data-index="${headIndex}"]`);
    const toggle = headElement?.querySelector('[aria-label="Notation.ToggleVariation"]');
    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    const guides = [...headElement!.querySelectorAll(":scope > [data-notation-guide]")];
    expect(guides.map((guide) => guide.hasAttribute("data-guide-toggle"))).toEqual([true]);
    // 1...Nf6 is one move without a note: no toggle, its guide line runs the whole row.
    const leafIndex = model.rows.findIndex(
      (row) => row.type === "moves" && row.lineHead?.node === nf6,
    );
    const leafElement = host.querySelector(`[data-index="${leafIndex}"]`);
    expect(leafElement?.querySelector('[aria-label="Notation.ToggleVariation"]')).toBeNull();
    expect(leafElement?.querySelector("[data-guide-toggle]")).toBeNull();
  },
);

/** 1.e4 e5 with the side line 1.d4 d5 2.c4 e6 3.Nc3: long enough to fold behind its first moves. */
function queensPawnSideLine() {
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  store.getState().goToStart();
  store.getState().makeMoves({ payload: ["d4", "d5", "c4", "e6", "Nc3"] });
  store.getState().goToMove([0]);
}
const lineToggles = () => [
  ...host.querySelectorAll<HTMLButtonElement>('[aria-label="Notation.ToggleVariation"]'),
];

test("a folded side line keeps its first moves and its size on one row, and the size opens it", async () => {
  queensPawnSideLine();
  await renderNotation();
  expect(host.querySelector('[data-node="Nc3"]')).not.toBeNull();
  expect(host.querySelector("[data-notation-line-summary]")).toBeNull();

  await act(async () => lineToggles()[0].click());

  for (const san of ["d4", "d5", "c4"])
    expect(host.querySelector(`[data-node="${san}"]`)).not.toBeNull();
  for (const san of ["e6", "Nc3"]) expect(host.querySelector(`[data-node="${san}"]`)).toBeNull();
  expect(lineToggles()[0].getAttribute("aria-expanded")).toBe("false");
  const row = lineToggles()[0].closest("[data-index]");
  expect(rowSurface(row)?.classList.contains(styles.sideLine)).toBe(true);
  const summary = host.querySelector<HTMLButtonElement>("[data-notation-line-summary]")!;
  expect(summary.textContent).toContain("Board.Repertoire.Lines.MoveCount");
  // One line only: the number of lines says nothing.
  expect(summary.textContent).not.toContain("Notation.Focus.Lines");

  await act(async () => summary.click());
  expect(host.querySelector('[data-node="Nc3"]')).not.toBeNull();
});

test("only the first move of a side line is marked as its start, open and folded", async () => {
  queensPawnSideLine();
  await renderNotation();
  const starts = () =>
    [...host.querySelectorAll("[data-line-start]")].map((cell) => cell.textContent);
  expect(starts()).toEqual(["d4"]);
  await act(async () => lineToggles()[0].click());
  expect(starts()).toEqual(["d4"]);
});

test("a folded line names its lines when it has several, and no size when only notes are hidden", async () => {
  queensPawnSideLine();
  store.getState().goToMove([1, 0]);
  store.getState().makeMove({ payload: "Nf3" });
  store.getState().goToStart();
  store.getState().makeMove({ payload: "c4" });
  store.getState().setComment("The English");
  store.getState().goToMove([0]);
  notationSettings.showComments = true;
  await renderNotation();
  await act(async () => lineToggles()[0].click());
  await act(async () => lineToggles()[1].click());
  const [branched, noted] = host.querySelectorAll("[data-notation-line-summary]");
  expect(branched.textContent).toBe("… (Board.Repertoire.Lines.MoveCount, Notation.Focus.Lines)");
  expect(branched.getAttribute("aria-label")).toBeNull();
  // 1.c4 is all there is of its line: only its comment is hidden.
  expect(noted.textContent).toBe("…");
  expect(noted.getAttribute("aria-label")).toBe("Notation.ToggleVariation");
});

test("each side line at a branch folds on its own", async () => {
  queensPawnSideLine();
  store.getState().goToStart();
  store.getState().makeMoves({ payload: ["c4", "c5", "g3", "g6", "Bg2"] });
  store.getState().goToMove([0]);
  await renderNotation();
  expect(lineToggles()).toHaveLength(2);
  await act(async () => lineToggles()[0].click());
  expect(host.querySelector('[data-node="Nc3"]')).toBeNull();
  expect(host.querySelector('[data-node="Bg2"]')).not.toBeNull();
});

test("from the fifth level on a side line is set in by half a column, its guides and toggle with it", async () => {
  // Each alternative is played inside the one before it: six side lines deep.
  const choices = [
    ["e4", "d4"],
    ["e5", "d5"],
    ["Nc3", "c4"],
    ["Nc6", "e6"],
    ["a3", "Nc3"],
    ["a6", "Nf6"],
  ];
  const path: number[] = [];
  for (const [main, alternative] of choices) {
    store.getState().goToMove([...path]);
    store.getState().makeMove({ payload: main });
    store.getState().goToMove([...path]);
    store.getState().makeMove({ payload: alternative });
    path.push(1);
  }
  store.getState().makeMoves({ payload: ["Bg5", "Be7", "e3", "O-O"] });
  await renderNotation();

  const row = host.querySelector('[data-node="Nf6"]')!.closest("[data-index]")!;
  expect(rowSurface(row)?.style.getPropertyValue("--notation-columns")).toBe("5");
  const column = (element: Element) =>
    (element as HTMLElement).style.getPropertyValue("--notation-guide-column");
  expect([...row.querySelectorAll("[data-notation-guide]")].map(column)).toEqual([
    "0",
    "1",
    "2",
    "3",
    "4",
    "4.5",
  ]);
  expect(column(row.querySelector('[aria-label="Notation.ToggleVariation"]')!)).toBe("4.5");
});

test("the guide lines of the side lines around the current move are marked", async () => {
  queensPawnSideLine();
  await renderNotation();
  const marked = () => host.querySelectorAll("[data-guide-current]").length;
  expect(marked()).toBe(0);
  await act(async () => store.getState().goToMove([1, 0, 0]));
  expect(marked()).toBe(1);
  // Folded around the current move, the line still shows that it holds it.
  await act(async () => store.getState().goToMove([1, 0, 0, 0, 0]));
  await act(async () => lineToggles()[0].click());
  expect(host.querySelector('[data-node="Nc3"]')).toBeNull();
  expect(marked()).toBe(1);
});

test("keeps a collapsed variation hidden after a comment and a mainline move", async () => {
  queensPawnSideLine();

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  expect(host.querySelector('[data-node="Nc3"]')).not.toBeNull();
  const toggle = host.querySelector<HTMLButtonElement>('[aria-label="Notation.ToggleVariation"]');
  expect(toggle).not.toBeNull();
  await act(async () => toggle!.click());
  expect(host.querySelector('[data-node="Nc3"]')).toBeNull();

  await act(async () => {
    store.getState().goToMove([0]);
    store.getState().setComment("note on e4");
    store.getState().goToMove([0, 0]);
    store.getState().makeMove({ payload: "Nf3" });
  });

  expect(host.querySelector('[data-node="e4"]')).not.toBeNull();
  expect(host.querySelector('[data-node="Nf3"]')).not.toBeNull();
  expect(host.querySelector('[data-node="Nc3"]')).toBeNull();
  expect(store.getState().root.children[0].comment).toBe("note on e4");
});

test("keeps a collapsed variation on its move sequence after promoting a sibling", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  store.getState().goToMove([0]);
  store.getState().makeMoves({ payload: ["c5", "Nf3", "d6", "d4"] });

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  expect(host.querySelector('[data-node="d4"]')).not.toBeNull();
  const toggle = host.querySelector<HTMLButtonElement>('[aria-label="Notation.ToggleVariation"]');
  expect(toggle).not.toBeNull();
  await act(async () => toggle!.click());
  expect(host.querySelector('[data-node="d4"]')).toBeNull();

  await act(async () => {
    store.getState().goToStart();
    store.getState().makeMove({ payload: "c4" });
    store.getState().promoteVariation([1]);
  });

  expect(store.getState().root.children.map((node) => node.san)).toEqual(["c4", "e4"]);
  expect(host.querySelector('[data-node="c4"]')).not.toBeNull();
  expect(host.querySelector('[data-node="e4"]')).not.toBeNull();
  expect(host.querySelector('[data-node="e5"]')).not.toBeNull();
  expect(host.querySelector('[data-node="d4"]')).toBeNull();
  // 1.e4 is a side line now, and 1...c5 stays folded inside it.
  expect(lineToggles().map((button) => button.getAttribute("aria-expanded"))).toEqual([
    "true",
    "false",
  ]);
});

test.each([false, true])(
  "hidden notation renders none of its moves (invisible: %s)",
  async (invisible) => {
    notationSettings.invisible = invisible;
    store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] });
    store.getState().goToMove([0, 0]);
    store.getState().setPracticePath([0, 0]);

    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation topBar />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });

    // f-20261119-15 (Tab + Enter on a hidden drill answer) and sheet row 26 (a blurred "!!"
    // colour marked the key move): hidden moves are not in the DOM at all, only a placeholder.
    expect(host.querySelector('[data-node="Nf3"]') === null).toBe(invisible);
    expect(host.querySelector("[data-notation-rows]") === null).toBe(invisible);
    expect(host.querySelectorAll('[data-notation-placeholder][aria-hidden="true"]')).toHaveLength(
      invisible ? 1 : 0,
    );
    // The reveal toggle in the header stays operable while the moves are hidden.
    const toggle = host.querySelector<HTMLButtonElement>(
      `[aria-label="${invisible ? "Notation.ShowMoves" : "Notation.HideMoves"}"]`,
    );
    expect(toggle).not.toBeNull();
    notationSettings.setInvisible.mockClear();
    await act(async () => toggle!.click());
    expect(notationSettings.setInvisible).toHaveBeenCalledOnce();
    const toggled = notationSettings.setInvisible.mock.calls[0][0];
    expect(typeof toggled === "function" ? toggled(invisible) : toggled).toBe(!invisible);
    expect(
      [...host.querySelectorAll("button")].find(
        (button) => button.textContent === "Notation.ShowMoves",
      ),
    ).toBeUndefined();
  },
);

test("a hidden prop without topBar shows the placeholder and reveals from the overlay", async () => {
  const onReveal = vi.fn();
  store.getState().makeMoves({ payload: ["e4", "e5"] });

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation hidden onReveal={onReveal} />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  expect(host.querySelector("[data-node]")).toBeNull();
  expect(host.querySelector("[data-notation-placeholder]")).not.toBeNull();
  const reveal = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Notation.ShowMoves",
  );
  expect(reveal).toBeDefined();
  await act(async () => reveal!.click());
  expect(onReveal).toHaveBeenCalledOnce();
});

test("hidden notation looks the same for every game", async () => {
  // Sheet row 26: anything taken from the game (a "!!" colour, a comment, a variation, the number
  // of rows, the result) shows through any covering. The mocked cells drop NAG and comment text,
  // so the proof is structural: any game-derived node or size makes the two views differ.
  const hiddenView = async (hidden: boolean) => {
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation hidden={hidden} onReveal={() => {}} />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });
    return (virtualizerMock.current!.getScrollElement!() as HTMLElement).innerHTML;
  };

  notationSettings.showComments = true;
  store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"] });
  store.getState().goToMove([0]);
  store.getState().makeMoves({ payload: ["d4"] });
  store.getState().goToMove([0, 0, 0]);
  store.getState().setAnnotation("!!");
  store.getState().setComment("The key move.");
  store.getState().setHeaders({ ...store.getState().headers, result: "1-0" });
  const annotated = await hiddenView(true);

  await act(async () => root.render(null));
  store = createTreeStore();
  store.getState().makeMoves({ payload: ["a3"] });
  const plain = await hiddenView(true);

  expect(annotated).toBe(plain);
  // Not vacuous: revealed, the game's moves are there.
  await hiddenView(false);
  expect(host.querySelector('[data-node="a3"]')).not.toBeNull();
});

test("an omitted hidden prop without topBar leaves the moves reachable", async () => {
  store.getState().makeMoves({ payload: ["e4"] });

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  const answer = host.querySelector('[data-node="e4"]');
  expect(answer).not.toBeNull();
  expect(answer!.closest("[inert]")).toBeNull();
  expect(
    [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Notation.ShowMoves",
    ),
  ).toBeUndefined();
});

const renderNotation = (markOpenVariations = false) =>
  act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="notation-test">
          <GameNotation markOpenVariations={markOpenVariations} />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

const cellAttribute = (san: string, name: string) =>
  host.querySelector(`[data-node="${san}"]`)?.getAttribute(name);

test.each([false, true])(
  "hands each move its open-variation flag and drops it with the second move (tableView: %s)",
  async (tableView) => {
    notationSettings.tableView = tableView;
    // 1.e4 (1.d4) e5 (1...c5 2.Nf3)
    store.getState().makeMoves({ payload: ["e4", "e5"] });
    store.getState().goToMove([0]);
    store.getState().makeMoves({ payload: ["c5", "Nf3"] });
    store.getState().goToStart();
    store.getState().makeMove({ payload: "d4" });

    // Only a notation that asks for the mark hands it on.
    await renderNotation();
    expect(cellAttribute("d4", "data-open-variation")).toBe("false");

    await renderNotation(true);

    expect(cellAttribute("d4", "data-open-variation")).toBe("true");
    expect(cellAttribute("c5", "data-open-variation")).toBe("false");
    expect(cellAttribute("Nf3", "data-open-variation")).toBe("false");
    expect(cellAttribute("e5", "data-open-variation")).toBe("false");

    await act(async () => store.getState().makeMove({ payload: "d5" }));

    expect(cellAttribute("d4", "data-open-variation")).toBe("false");
  },
);

test("a side line that transposes into a line that goes on carries no frame", async () => {
  // 1.e4 e5 2.Nf3 Nc6 3.Bb5, 1.Nf3 Nc6 2.e4 d5 (2...e5) and 1.d4: 2...e5 reaches the position
  // after 2...Nc6 of the main line, which goes on; 1.d4 is the only open variation.
  store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"] });
  store.getState().goToStart();
  store.getState().makeMoves({ payload: ["Nf3", "Nc6", "e4", "d5"] });
  store.getState().goToMove([1, 0, 0]);
  store.getState().makeMove({ payload: "e5" });
  store.getState().goToStart();
  store.getState().makeMove({ payload: "d4" });
  const framed = () =>
    [...host.querySelectorAll('[data-open-variation="true"]')].map((cell) =>
      cell.getAttribute("data-node"),
    );

  await renderNotation(true);
  expect(framed()).toEqual(["d4"]);

  // Without the continuation in the other move order, 2...e5 is framed again.
  await act(async () => store.getState().deleteMove([0, 0, 0, 0, 0]));
  expect(framed()).toEqual(["e5", "d4"]);
});

test("the frame follows the file's other chapters once their index is in", async () => {
  // 1.e4 e5 (1...c5) and 1.d4: two side lines one move long.
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  store.getState().goToMove([0]);
  store.getState().makeMove({ payload: "c5" });
  store.getState().goToStart();
  store.getState().makeMove({ payload: "d4" });
  const framed = () =>
    [...host.querySelectorAll('[data-open-variation="true"]')].map((cell) =>
      cell.getAttribute("data-node"),
    );
  await renderNotation(true);
  expect(framed()).toEqual(["d4", "c5"]);

  // Chapter 1 reaches the position after 1.e4 c5 by 1.c4 c5 2.e4 and goes on from there.
  const tree = store.getState().root;
  const sicilian = getBoardState(tree.children[0].children[1].fen);
  await act(async () =>
    otherChapters.publish({
      chapter: 0,
      occurrences: (boardState) =>
        boardState === sicilian
          ? [
              {
                chapter: 1,
                chapterName: "English",
                path: [0, 0, 0],
                hasContinuation: true,
                rootKey: getBoardState(tree.fen),
                moveOrder: "c4 c5 e4",
                color: "white",
              },
            ]
          : [],
    }),
  );
  expect(framed()).toEqual(["d4"]);
});

test("the frame reads the open game's colour: the notation gives its store (f-20261212-07)", async () => {
  // 1.e4 e5 (1...c5) and 1.d4; another black game plays 1.e4 c5 and goes on.
  store.getState().makeMoves({ payload: ["e4", "e5"] });
  store.getState().goToMove([0]);
  store.getState().makeMove({ payload: "c5" });
  store.getState().goToStart();
  store.getState().makeMove({ payload: "d4" });
  const framed = () =>
    [...host.querySelectorAll('[data-open-variation="true"]')].map((cell) =>
      cell.getAttribute("data-node"),
    );
  const tree = store.getState().root;
  const sicilian = getBoardState(tree.children[0].children[1].fen);
  await act(async () =>
    otherChapters.publish({
      chapter: 0,
      color: "black",
      occurrences: (boardState) =>
        boardState === sicilian
          ? [
              {
                chapter: 1,
                chapterName: "Black",
                path: [0, 1],
                hasContinuation: true,
                rootKey: getBoardState(tree.fen),
                moveOrder: "e4 c5",
                color: "black",
              },
            ]
          : [],
    }),
  );
  await renderNotation(true);
  expect(framed()).toEqual(["d4"]);
});

test("a cursor that lands inside a collapsed variation opens it", async () => {
  // 1.e4 (1.d4 d5 2.c4 e6 3.Nc3 (3.Nf3)) e5: the open variation 3.Nf3 sits inside the 1.d4 line.
  queensPawnSideLine();
  store.getState().goToMove([1, 0, 0, 0]);
  store.getState().makeMove({ payload: "Nf3" });
  store.getState().goToMove([0]);
  await renderNotation();
  await act(async () => lineToggles()[0].click());
  expect(cellAttribute("Nf3", "data-current")).toBeUndefined();

  await act(async () => store.getState().goToNextOpenVariation());

  expect(store.getState().position).toEqual([1, 0, 0, 0, 1]);
  expect(cellAttribute("Nf3", "data-current")).toBe("true");
  expect(cellAttribute("e6", "data-current")).toBe("false");
});

test("a variation collapsed around the current move stays closed while that move is edited", async () => {
  queensPawnSideLine();
  store.getState().goToMove([1, 0, 0, 0, 0]);
  await renderNotation();
  await act(async () => lineToggles()[0].click());
  expect(host.querySelector('[data-node="Nc3"]')).toBeNull();

  // An edit replaces the current node; the cursor has not moved.
  await act(async () => store.getState().setComment("still to analyse"));

  expect(store.getState().currentNode().comment).toBe("still to analyse");
  expect(host.querySelector('[data-node="Nc3"]')).toBeNull();

  // Leaving and coming back is a cursor move and opens it.
  await act(async () => store.getState().goToMove([0]));
  expect(host.querySelector('[data-node="Nc3"]')).toBeNull();
  await act(async () => store.getState().goToMove([1, 0, 0, 0, 0]));
  expect(cellAttribute("Nc3", "data-current")).toBe("true");
});

describe("collapse and expand all side lines", () => {
  const foldAllButton = () =>
    host.querySelector<HTMLButtonElement>("[data-notation-fold-all]") ?? undefined;
  async function renderBoardNotation() {
    await act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation topBar />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
  }
  const linePathParts = () =>
    [...host.querySelectorAll('nav[aria-label="Notation.LinePath"] > span')].map((part) =>
      part.textContent?.replace("›", ""),
    );

  test("one button folds every side line of a game, then opens them all again", async () => {
    queensPawnSideLine();
    await renderBoardNotation();
    expect(foldAllButton()?.getAttribute("aria-label")).toBe("Notation.CollapseLines");
    await act(async () => foldAllButton()!.click());
    expect(host.querySelector('[data-node="Nc3"]')).toBeNull();
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();
    expect(foldAllButton()?.getAttribute("aria-label")).toBe("Notation.ExpandLines");
    await act(async () => foldAllButton()!.click());
    expect(host.querySelector('[data-node="Nc3"]')).not.toBeNull();
    expect(foldAllButton()?.getAttribute("data-notation-fold-all")).toBe("collapseLines");
  });

  test("collapsing goes to the top of the list, expanding centres the current move", async () => {
    queensPawnSideLine();
    await renderBoardNotation();
    const settle = async () => act(async () => new Promise((r) => setTimeout(r, 30)));
    await settle();
    virtualizerMock.indexRequests.length = 0;
    await act(async () => foldAllButton()!.click());
    await settle();
    expect(virtualizerMock.indexRequests.at(-1)).toEqual({ index: 0, align: "start" });
    expect(virtualizerMock.indexRequests.filter((r) => r.align === "center")).toEqual([]);
    virtualizerMock.indexRequests.length = 0;
    await act(async () => foldAllButton()!.click());
    await settle();
    expect(virtualizerMock.indexRequests.at(-1)?.align).toBe("center");
  });

  test("stepping into a folded line opens that one, and the button folds again", async () => {
    queensPawnSideLine();
    store.getState().goToStart();
    store.getState().makeMoves({ payload: ["c4", "c5", "g3", "g6", "Bg2"] });
    store.getState().goToMove([0]);
    await renderBoardNotation();
    await act(async () => foldAllButton()!.click());
    await act(async () => store.getState().goToMove([1]));
    expect(host.querySelector('[data-node="Nc3"]')).not.toBeNull();
    expect(host.querySelector('[data-node="Bg2"]')).toBeNull();
    expect(foldAllButton()?.getAttribute("data-notation-fold-all")).toBe("collapseLines");
  });

  test("a game without a side line to fold has no button", async () => {
    store.getState().makeMoves({ payload: ["e4", "e5"] });
    await renderBoardNotation();
    expect(foldAllButton()).toBeUndefined();
  });

  test("the row above the moves names the side lines on the way, and each part goes there", async () => {
    queensPawnSideLine();
    store.getState().goToMove([1, 0, 0]);
    store.getState().makeMoves({ payload: ["c6", "Nf3"] });
    await renderBoardNotation();
    expect(store.getState().position).toEqual([1, 0, 0, 1, 0]);
    expect(linePathParts()).toEqual(["Notation.MainLine", "1. d4", "2... c6"]);

    const part = (text: string) =>
      [
        ...host.querySelectorAll<HTMLButtonElement>('nav[aria-label="Notation.LinePath"] button'),
      ].find((button) => button.textContent === text);
    await act(async () => part("2... c6")!.click());
    expect(store.getState().position).toEqual([1, 0, 0, 1]);
    expect(host.querySelector('[aria-current="location"]')?.textContent).toBe("2... c6");
    // The first move of the outer line has the main-line part's depth and is told apart from it.
    await act(async () => part("1. d4")!.click());
    expect(store.getState().position).toEqual([1]);
    expect(host.querySelector('[aria-current="location"]')?.textContent).toBe("1. d4");
    await act(async () => part("Notation.MainLine")!.click());
    expect(store.getState().position).toEqual([0]);
    // On the main line the row stays, so the list does not move under the pointer.
    expect(linePathParts()).toEqual(["Notation.MainLine"]);
    expect(host.querySelector('[aria-current="location"]')?.textContent).toBe("Notation.MainLine");
  });

  test("a game without side lines shows no path", async () => {
    store.getState().makeMoves({ payload: ["e4", "e5"] });
    await renderBoardNotation();
    expect(linePathParts()).toEqual([]);
  });

  test("the path hides with the moves and in a drill", async () => {
    queensPawnSideLine();
    store.getState().goToMove([1, 0]);
    await renderBoardNotation();
    expect(linePathParts()).toHaveLength(2);
    await act(async () => store.getState().setPracticePath([1, 0]));
    expect(linePathParts()).toEqual([]);
    expect(foldAllButton()).toBeUndefined();
    await act(async () => store.getState().setPracticePath(null));
    expect(linePathParts()).toHaveLength(2);
    notationSettings.invisible = true;
    await renderBoardNotation();
    await act(async () => store.getState().goToMove([1, 0, 0]));
    expect(linePathParts()).toEqual([]);
    expect(foldAllButton()).toBeUndefined();
  });
});

/** The parts of a preparation view the notation does not read beyond the removed moves. */
function emptyModel(removedMoves: ReadonlySet<string> = new Set()) {
  return {
    graph: { ...buildPreparationGraph([], "white"), removedMoves },
    reach: new Map<string, number>(),
    groups: [],
    oldGroups: new Set<string>(),
    transposed: new Map(),
  };
}

describe("opponent preparation notation filtering", () => {
  function makePrep(
    played: string[],
    overrides: Partial<import("@/state/atoms/preparation").StoredOpponentPreparation> = {},
  ): import("@/state/atoms/preparation").StoredOpponentPreparation {
    const emptyView = {
      lines: [],
      gaps: [],
      total: 10,
      playedPositions: new Set(played),
      ...emptyModel(),
    };
    return {
      id: "prep-1",
      identityKey: "id-1",
      inputs: { repertoireSignature: null, databases: null },
      cardDatabaseKey: "db-1",
      playerId: 1,
      opponentName: "Karpov",
      opponentColor: "white",
      period: 3,
      source: "otb",
      minGames: 1,
      scope: "all",
      requestedPeriod: 3,
      minutes: 30,
      choices: {},
      ticks: { groups: {}, lines: {} },
      reference: { status: "none" },
      stats: { otb: new Map(), online: null },
      games: { otb: [], online: null },
      views: { otb: emptyView, online: null, both: null },
      files: [],
      partial: false,
      onlineFailed: false,
      ...overrides,
    };
  }

  function setupVariedTree() {
    // Black repertoire against White: 1. e4 (1. d4, 1. c4) c5 (1... e5) 2. Nf3 d6
    store.getState().makeMoves({ payload: ["e4", "c5", "Nf3", "d6"] });
    store.getState().goToStart();
    store.getState().makeMove({ payload: "d4" });
    store.getState().goToStart();
    store.getState().makeMove({ payload: "c4" });
    store.getState().goToMove([0]);
    store.getState().makeMove({ payload: "e5" });
    store.getState().goToMove([0]);
    store.getState().setHeaders({
      ...store.getState().headers,
      orientation: "black",
    });

    const s = store.getState().root;
    const e4 = s.children[0];
    const c5 = e4.children[0];
    const e5 = e4.children[1];
    const nf3 = c5.children[0];
    const d6 = nf3.children[0];
    const d4 = s.children[1];
    const c4 = s.children[2];
    return { root: s, e4, c5, e5, nf3, d6, d4, c4 };
  }

  const renderTopBar = () =>
    act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation topBar />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });

  test("shows unfiltered notation and no header control without matching preparation or chapter", async () => {
    const { e4, c5 } = setupVariedTree();
    const played = [e4, c5].map((n) => getBoardState(n.fen));

    // No preparation view
    await renderTopBar();
    expect(host.querySelector("[data-notation-preparation-header]")).toBeNull();
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();

    // View names a different preparation id
    prepState.preparation = makePrep(played, { id: "prep-2" });
    prepState.view = { preparationId: "prep-1", landing: null, showAllLines: false };
    await renderTopBar();
    expect(host.querySelector("[data-notation-preparation-header]")).toBeNull();
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();

    // Matching id, wrong chapter orientation (white instead of black)
    prepState.preparation = makePrep(played, { id: "prep-1", opponentColor: "white" });
    await act(async () => {
      store.getState().setHeaders({ ...store.getState().headers, orientation: "white" });
    });
    expect(host.querySelector("[data-notation-preparation-header]")).toBeNull();
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();

    // Matching orientation, but chapter has no played node
    await act(async () => {
      store.getState().setHeaders({ ...store.getState().headers, orientation: "black" });
      prepState.preparation = makePrep(["nonexistent/fen w - -"], { id: "prep-1" });
      prepState.notify();
    });
    expect(host.querySelector("[data-notation-preparation-header]")).toBeNull();
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();
  });

  test("a chapter without its own colour takes its repertoire file's colour for the preparation", async () => {
    const { e4, c5 } = setupVariedTree();
    store.getState().setHeaders({ ...store.getState().headers, orientation: undefined });
    const file = {
      type: "file",
      handle: { id: { id: "black-repertoire" }, kind: "fileWorkspace" },
      name: "Black.pgn",
      numGames: 2,
      metadata: { type: "repertoire", tags: [] },
      lastModified: 1,
    };
    ownerTabState.tab = {
      value: "notation-test",
      name: "Sicilian",
      type: "analysis",
      gameOrigin: { kind: "file", file, gameNumber: 1 },
    };
    ownerTabState.fileColor.mockResolvedValue("black");
    prepState.preparation = makePrep([getBoardState(e4.fen), getBoardState(c5.fen)]);
    prepState.view = { preparationId: "prep-1", landing: null, showAllLines: false };
    await renderTopBar();
    // Read as the Black repertoire against White, the opponent's other first moves are hidden.
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(host.querySelector("[data-notation-preparation-header]")).not.toBeNull();
    });
    expect(ownerTabState.fileColor).toHaveBeenCalledWith(file);
    expect(host.querySelector('[data-notation-reveal-variations="2"]')).not.toBeNull();

    // Read as White, the chapter is not the preparation's: nothing is hidden.
    ownerTabState.fileColor.mockResolvedValue("white");
    ownerTabState.tab = {
      ...(ownerTabState.tab as object),
      gameOrigin: {
        kind: "file",
        file: { ...file, handle: { id: { id: "white-repertoire" }, kind: "fileWorkspace" } },
        gameNumber: 1,
      },
    };
    // A fresh mount: the notation reads its owner tab when it mounts.
    await act(async () => root.render(<></>));
    await renderTopBar();
    await vi.waitFor(async () => {
      await act(async () => undefined);
      expect(ownerTabState.fileColor).toHaveBeenCalledTimes(2);
    });
    await act(async () => undefined);
    expect(host.querySelector("[data-notation-preparation-header]")).toBeNull();
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();
  });

  test("a tree tab in Read shows the preparation's filtered tree, not only the line (f-20261212-08)", async () => {
    const { e4, c5 } = setupVariedTree();
    store.getState().goToMove([0, 0]);
    store.getState().setEditMode("read");
    prepState.preparation = makePrep([getBoardState(e4.fen), getBoardState(c5.fen)]);
    prepState.view = { preparationId: "prep-1", landing: null, showAllLines: false };
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation topBar repertoireView />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });
    expect(host.querySelector("[data-notation-preparation-header]")).not.toBeNull();
    // The opponent's other first moves are hidden behind their toggle, and the line goes on past
    // the current move: the preparation's view, not Read's line.
    expect(host.querySelector('[data-notation-reveal-variations="2"]')).not.toBeNull();
    expect(host.querySelector('[data-node="d6"]')).not.toBeNull();
    // Without the preparation, Read shows the line to the current move only.
    await act(async () => {
      prepState.view = null;
      prepState.notify();
    });
    expect(host.querySelector('[data-notation-reveal-variations="2"]')).toBeNull();
    expect(host.querySelector('[data-node="d6"]')).toBeNull();
  });

  test("hides irrelevant side lines behind their count, and the count or the cursor reveals them", async () => {
    const { e4, c5 } = setupVariedTree();
    // Played: e4, c5 -> d4 & c4 are irrelevant (2 hidden at root); after c5 (Black), White is to move,
    // so 2. Nc3 (irrelevant) and 2. Bc4 (relevant) test mixed siblings under c5.
    store.getState().goToMove([0, 0]); // c5
    store.getState().makeMove({ payload: "Nc3" });
    store.getState().goToMove([0, 0]);
    store.getState().makeMove({ payload: "Bc4" });
    store.getState().goToMove([0]);
    const bc4 = store.getState().root.children[0].children[0].children[2];

    prepState.preparation = makePrep([
      getBoardState(e4.fen),
      getBoardState(c5.fen),
      getBoardState(bc4.fen),
    ]);
    prepState.view = { preparationId: "prep-1", landing: null, showAllLines: false };

    await renderTopBar();

    // Root has 2 irrelevant side lines (d4, c4); c5 has 1 irrelevant side line (Nc3) and 1 relevant side line (Bc4).
    expect(host.querySelector('[data-node="d4"]')).toBeNull();
    expect(host.querySelector('[data-node="c4"]')).toBeNull();
    expect(host.querySelector('[data-node="Nc3"]')).toBeNull();
    expect(host.querySelector('[data-node="Bc4"]')).not.toBeNull();

    const rootReveal = host.querySelector<HTMLButtonElement>(
      '[data-notation-reveal-variations="2"]',
    );
    const c5Reveal = host.querySelector<HTMLButtonElement>('[data-notation-reveal-variations="1"]');
    expect(rootReveal).not.toBeNull();
    expect(c5Reveal).not.toBeNull();

    // Clicking root's reveal button reveals only root's hidden side lines (d4, c4), leaving Nc3 hidden.
    await act(async () => rootReveal!.click());
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();
    expect(host.querySelector('[data-node="c4"]')).not.toBeNull();
    expect(host.querySelector('[data-node="Nc3"]')).toBeNull();

    // Cursor landing inside already-relevant Bc4 ([0, 0, 2]) does NOT reveal sibling Nc3.
    await act(async () => {
      store.getState().goToMove([0, 0, 2]);
    });
    expect(host.querySelector('[data-node="Nc3"]')).toBeNull();

    // Cursor landing inside hidden Nc3 ([0, 0, 1]) reveals c5's hidden side lines.
    await act(async () => {
      store.getState().goToMove([0, 0, 1]);
    });
    expect(host.querySelector('[data-node="Nc3"]')).not.toBeNull();
    expect(host.querySelector("[data-notation-reveal-variations]")).toBeNull();
  });

  test.each([false, true])(
    "keeps an excluded main line visible as one thread while hiding its side lines (tableView: %s)",
    async (tableView) => {
      notationSettings.tableView = tableView;
      const { e4, c5 } = setupVariedTree();
      // Continue main line with 3. d4 and add an irrelevant side line 3. Bb5+ off d6 (excluded).
      store.getState().goToMove([0, 0, 0, 0]); // d6
      store.getState().makeMove({ payload: "d4" });
      store.getState().goToMove([0, 0, 0, 0]);
      store.getState().makeMove({ payload: "Bb5+" });
      store.getState().goToMove([0]);

      // Only e4 and c5 are played; after c5 (White/opponent to move), Nf3 -> d6 -> d4 is excluded,
      // and side line Bb5+ is excluded.
      prepState.preparation = makePrep([getBoardState(e4.fen), getBoardState(c5.fen)]);
      prepState.view = { preparationId: "prep-1", landing: null, showAllLines: false };

      await renderTopBar();

      // Main continuation e4 -> c5 -> Nf3 -> d6 -> d4 stays visible as one thread, while Bb5+ is hidden.
      expect(host.querySelector('[data-node="e4"]')).not.toBeNull();
      expect(host.querySelector('[data-node="c5"]')).not.toBeNull();
      expect(host.querySelector('[data-node="Nf3"]')).not.toBeNull();
      expect(host.querySelector('[data-node="d6"]')).not.toBeNull();
      expect(host.querySelector('[data-node="d4"]')).not.toBeNull();
      expect(host.querySelector('[data-node="Bb5+"]')).toBeNull();
      expect(host.querySelector('[data-notation-reveal-variations="1"]')).not.toBeNull();
    },
  );

  test("below his games the notation follows the repertoire only in the widest scope, and never a defence taken out", async () => {
    // Black repertoire: 1. e4 c5 (1... e5 2. Nf3 Nc6 (2... d6)) 2. Nf3
    store.getState().makeMoves({ payload: ["e4", "c5", "Nf3"] });
    store.getState().goToMove([0]);
    store.getState().makeMoves({ payload: ["e5", "Nf3", "Nc6"] });
    store.getState().goToMove([0, 1, 0]);
    store.getState().makeMoves({ payload: ["d6"] });
    store.getState().goToStart();
    await act(async () => {
      store.getState().setHeaders({ ...store.getState().headers, orientation: "black" });
    });
    const { root: start } = store.getState();
    const e4 = start.children[0];
    const played = [start, e4].map((node) => getBoardState(node.fen));
    prepState.view = { preparationId: "prep-1", landing: null, showAllLines: false };
    const show = async (
      scope: import("@/utils/preparationRun").PreparationScope,
      removed: string[] = [],
    ) => {
      const prep = makePrep(played, { scope });
      const otb = { ...prep.views.otb, ...emptyModel(new Set(removed)) };
      await act(async () => {
        prepState.preparation = { ...prep, views: { ...prep.views, otb } };
        prepState.notify();
      });
    };
    await show("all");
    await renderTopBar();
    expect(host.querySelector('[data-node="e5"]')).not.toBeNull();
    expect(host.querySelector('[data-node="d6"]')).not.toBeNull();

    for (const scope of ["fill", "strict"] as const) {
      await show(scope);
      expect(host.querySelector('[data-node="e5"]')).not.toBeNull();
      expect(host.querySelector('[data-node="d6"]')).toBeNull();
    }

    await show("all", [moveKey(getBoardState(e4.fen), "e5")]);
    expect(host.querySelector('[data-node="e5"]')).toBeNull();
  });

  test("follows live tree edits without a new search", async () => {
    const { e4, c5 } = setupVariedTree();
    prepState.preparation = makePrep([getBoardState(e4.fen), getBoardState(c5.fen)]);
    prepState.view = { preparationId: "prep-1", landing: null, showAllLines: false };

    await renderTopBar();
    expect(host.querySelector('[data-node="d4"]')).toBeNull();

    // Edit the tree so 1. d4 gains a move reaching the already-played 1. e4 c5 position (e.g. a played FEN).
    const nextRoot = structuredClone(store.getState().root);
    nextRoot.children[1].children.push(
      createNode({
        fen: c5.fen,
        move: parseUci("c7c5")!,
        san: "c5",
        halfMoves: 2,
      }),
    );
    await act(async () => {
      store.getState().setState({
        ...defaultTree(),
        root: nextRoot,
        position: store.getState().position,
        headers: store.getState().headers,
      });
    });

    // Now d4 has a relevant descendant and becomes visible immediately without clicking reveal.
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();
    expect(host.querySelector('[data-notation-reveal-variations="2"]')).toBeNull();
    expect(host.querySelector('[data-notation-reveal-variations="1"]')).not.toBeNull();
  });

  test.each([
    ["the source", { source: "both" as const }, false, true],
    ["the least number of games", { minGames: 2 as const }, false, true],
    ["the lines to prepare", { scope: "fill" as const }, false, true],
    ["the chosen defence", { choices: { "position w - -": "c5" } }, false, true],
    ["the least number of games while all lines show", { minGames: 2 as const }, true, false],
    ["the same defences read again", { choices: {} }, false, false],
    [
      "reference counts loading in the background",
      { reference: { status: "failed" as const } },
      false,
      false,
    ],
  ])(
    "a changed setting of the same preparation centres when it filters: %s",
    async (_name, change, showAllLines, centres) => {
      const { e4, c5 } = setupVariedTree();
      const played = [getBoardState(e4.fen), getBoardState(c5.fen)];
      const preparation = makePrep(played);
      prepState.preparation = preparation;
      prepState.view = { preparationId: "prep-1", landing: null, showAllLines };
      await renderTopBar();
      virtualizerMock.indexRequests.length = 0;
      await act(async () => {
        // New view objects each time, as a recomputed preparation brings them.
        prepState.preparation = { ...preparation, views: makePrep(played).views, ...change };
        prepState.notify();
      });
      expect(virtualizerMock.indexRequests.some(({ align }) => align === "center")).toBe(centres);
    },
  );

  test("header names the opponent, switches between opponent lines and all lines, and persists showAllLines on the tab", async () => {
    const { e4, c5 } = setupVariedTree();
    prepState.preparation = makePrep([getBoardState(e4.fen), getBoardState(c5.fen)]);
    prepState.view = { preparationId: "prep-1", landing: null, showAllLines: false };

    await renderTopBar();

    const header = host.querySelector("[data-notation-preparation-header]")!;
    expect(header.textContent).toContain("Notation.PreparationFor");
    expect(host.querySelector('[data-node="d4"]')).toBeNull();

    const allButton = [...header.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (btn) => btn.textContent === "Notation.PreparationAllLines",
    )!;
    virtualizerMock.indexRequests.length = 0;
    await act(async () => allButton.click());
    expect(prepState.view?.showAllLines).toBe(true);
    // Showing all lines is a view change with the cursor in place: it centres the current move.
    expect(virtualizerMock.indexRequests).toContainEqual(
      expect.objectContaining({ align: "center" }),
    );

    // Re-render / remount keeps showAllLines from tabPreparationViewFamily.
    await act(async () => root.render(null));
    await renderTopBar();
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();

    const relevantButton = [
      ...host
        .querySelector("[data-notation-preparation-header]")!
        .querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ].find((btn) => btn.textContent === "Notation.PreparationOpponentLines")!;
    await act(async () => relevantButton.click());
    expect(prepState.view?.showAllLines).toBe(false);
    await renderTopBar();
    expect(host.querySelector('[data-node="d4"]')).toBeNull();
  });

  test("filters by online or both view playedPositions and falls back to otb when that view is null", async () => {
    const { e4, c5 } = setupVariedTree();
    store.getState().goToMove([0, 0]);
    store.getState().makeMove({ payload: "Nc3" });
    store.getState().goToMove([0, 0]);
    store.getState().makeMove({ payload: "Bc4" });
    store.getState().goToMove([0]);
    const nc3 = store.getState().root.children[0].children[0].children[1];
    const bc4 = store.getState().root.children[0].children[0].children[2];

    const viewOf = (nodes: TreeNode[]) => {
      const keys = nodes.map((n) => getBoardState(n.fen));
      return {
        lines: [],
        gaps: [],
        total: 10,
        playedPositions: new Set(keys),
        ...emptyModel(),
      };
    };

    const otbView = viewOf([e4, c5]);
    const onlineView = viewOf([e4, c5, bc4]);
    const bothView = viewOf([e4, c5, nc3]);

    prepState.preparation = makePrep([], {
      source: "online",
      views: { otb: otbView, online: onlineView, both: bothView },
    });
    prepState.view = { preparationId: "prep-1", landing: null, showAllLines: false };
    await renderTopBar();
    expect(host.querySelector('[data-node="Bc4"]')).not.toBeNull();
    expect(host.querySelector('[data-node="Nc3"]')).toBeNull();

    await act(async () => {
      prepState.preparation = makePrep([], {
        source: "both",
        views: { otb: otbView, online: onlineView, both: bothView },
      });
      prepState.notify();
    });
    expect(host.querySelector('[data-node="Nc3"]')).not.toBeNull();
    expect(host.querySelector('[data-node="Bc4"]')).toBeNull();

    await act(async () => {
      prepState.preparation = makePrep([], {
        source: "online",
        views: { otb: otbView, online: null, both: null },
      });
      prepState.notify();
    });
    expect(host.querySelector('[data-node="Bc4"]')).toBeNull();
    expect(host.querySelector('[data-node="Nc3"]')).toBeNull();

    await act(async () => {
      prepState.preparation = makePrep([], {
        source: "both",
        views: { otb: otbView, online: null, both: null },
      });
      prepState.notify();
    });
    expect(host.querySelector('[data-node="Bc4"]')).toBeNull();
    expect(host.querySelector('[data-node="Nc3"]')).toBeNull();
  });

  test("re-hides previously revealed side lines when a new preparation becomes current", async () => {
    const { e4, c5 } = setupVariedTree();
    const played = [getBoardState(e4.fen), getBoardState(c5.fen)];
    prepState.preparation = makePrep(played, { id: "prep-1" });
    prepState.view = { preparationId: "prep-1", landing: null, showAllLines: false };
    await renderTopBar();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-notation-reveal-variations="2"]')!.click();
    });
    expect(host.querySelector('[data-node="d4"]')).not.toBeNull();
    expect(host.querySelector('[data-node="c4"]')).not.toBeNull();

    await act(async () => {
      prepState.preparation = makePrep(played, { id: "prep-2" });
      prepState.view = { preparationId: "prep-2", landing: null, showAllLines: false };
      prepState.notify();
    });
    expect(host.querySelector('[data-node="d4"]')).toBeNull();
    expect(host.querySelector('[data-node="c4"]')).toBeNull();
    expect(host.querySelector('[data-notation-reveal-variations="2"]')).not.toBeNull();
  });

  test.each(Object.entries(catalogues))(
    "ships preparation notation copy in %s with fallback disabled",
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
        ["Notation.PreparationFor", { name: "Karpov" }],
        ["Notation.PreparationLinesFilter", undefined],
        ["Notation.PreparationOpponentLines", undefined],
        ["Notation.PreparationAllLines", undefined],
        ["Notation.HiddenVariations", { count: 1 }],
        ["Notation.HiddenVariations", { count: 2 }],
      ];
      for (const [key, opts] of cases) {
        const value = String(opts ? i18n.t(key, opts) : i18n.t(key));
        expect(value.trim()).toBeTruthy();
        expect(value).not.toBe(key);
      }
    },
  );
});

describe("scoresheet unsure marks in notation", () => {
  test("draws unsure only on main-line moves while scoresheetReview is active, never without one", async () => {
    const initial = defaultTree();
    const store = createTreeStore(undefined, { ...initial, scoresheetReview: {} });
    store.getState().makeMove({ payload: parseUci("e2e4")! });
    store.getState().makeMove({ payload: parseUci("e7e5")! });
    store.getState().goToMove([0]);
    store.getState().makeMove({ payload: parseUci("c7c5")! });

    const clonedRoot = structuredClone(store.getState().root);
    clonedRoot.children[0].unsure = true; // main-line e4
    clonedRoot.children[0].children[1].unsure = true; // variation c5
    const reviewStore = createTreeStore(undefined, {
      ...defaultTree(),
      root: clonedRoot,
      scoresheetReview: {},
    });

    await act(async () => {
      root.render(
        <WorkspaceTabScope tabId="scoresheet-tab">
          <TreeStateContext.Provider value={reviewStore}>
            <GameNotation />
          </TreeStateContext.Provider>
        </WorkspaceTabScope>,
      );
    });

    expect(host.querySelector('[data-node="e4"]')?.getAttribute("data-unsure")).toBe("true");
    expect(host.querySelector('[data-node="e5"]')?.getAttribute("data-unsure")).toBe("false");
    // Variations never draw unsure marks.
    expect(host.querySelector('[data-node="c5"]')?.getAttribute("data-unsure")).toBe("false");

    // Make an edit, clear review, then undo: node still has unsure in memory, but review is gone.
    await act(async () => {
      reviewStore.getState().goToMove([0, 0]);
      reviewStore.getState().makeMove({ payload: parseUci("g1f3")! });
      reviewStore.setState({ scoresheetReview: undefined });
      reviewStore.getState().undo();
    });
    expect(reviewStore.getState().root.children[0].unsure).toBe(true);
    expect(reviewStore.getState().scoresheetReview).toBeUndefined();
    expect(host.querySelector('[data-node="e4"]')?.getAttribute("data-unsure")).toBe("false");
  });

  test("table view draws unsure on both White and Black main-line cells only while scoresheetReview is active", async () => {
    const store = createTreeStore();
    store.getState().makeMove({ payload: parseUci("e2e4")! });
    store.getState().makeMove({ payload: parseUci("e7e5")! });
    const clonedRoot = structuredClone(store.getState().root);
    clonedRoot.children[0].unsure = true; // White: e4
    clonedRoot.children[0].children[0].unsure = true; // Black: e5

    const reviewStore = createTreeStore(undefined, {
      ...defaultTree(),
      root: clonedRoot,
      scoresheetReview: {},
    });

    notationSettings.tableView = true;
    try {
      await act(async () => {
        root.render(
          <WorkspaceTabScope tabId="scoresheet-table-tab">
            <TreeStateContext.Provider value={reviewStore}>
              <GameNotation />
            </TreeStateContext.Provider>
          </WorkspaceTabScope>,
        );
      });

      expect(host.querySelector('[data-node="e4"]')?.getAttribute("data-unsure")).toBe("true");
      expect(host.querySelector('[data-node="e5"]')?.getAttribute("data-unsure")).toBe("true");

      await act(async () => {
        reviewStore.setState({ scoresheetReview: undefined });
      });

      expect(host.querySelector('[data-node="e4"]')?.getAttribute("data-unsure")).toBe("false");
      expect(host.querySelector('[data-node="e5"]')?.getAttribute("data-unsure")).toBe("false");
    } finally {
      notationSettings.tableView = false;
    }
  });
});

describe("notation header frame and View menu", () => {
  test("renders shared header title without close button, shows grip only when arrangeable, and enforces drag exclusions", async () => {
    const onDragStart = vi.fn();
    const onSuppressClick = vi.fn();
    const onStartPlacing = vi.fn();

    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-header-test">
            <GameNotation topBar />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });

    const header = () => host.querySelector<HTMLElement>('[data-panel-header="bottomRight"]')!;
    expect(header()).not.toBeNull();
    expect(header().textContent).toContain("Board.Area.Notation");
    expect(host.querySelector('button[aria-label="Board.Area.ReturnToTabs"]')).toBeNull();
    expect(host.querySelector('[data-arrange-grip="bottomRight"]')).toBeNull();
    expect(header().className).not.toContain(panelStyles.headerDraggable);

    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-header-test">
            <GameNotation
              topBar
              arrange={{ onDragStart, onSuppressClick, onStartPlacing }}
              headerActions={
                <button type="button" aria-label="Board.Arrange.ShowTabs" data-no-drag="true">
                  show
                </button>
              }
            />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });

    expect(host.querySelector('[data-arrange-grip="bottomRight"]')).not.toBeNull();
    expect(header().className).toContain(panelStyles.headerDraggable);

    for (const selector of [
      'button[aria-label="Notation.HideMoves"]',
      'button[aria-label="Notation.ViewOptions"]',
      'button[aria-label="Board.Arrange.ShowTabs"]',
    ]) {
      const control = host.querySelector<HTMLButtonElement>(selector)!;
      expect(control).not.toBeNull();
      await act(async () => {
        control.dispatchEvent(
          new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
        );
      });
      expect(onDragStart).not.toHaveBeenCalled();
    }

    await act(async () => {
      header().dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }),
      );
    });
    expect(onDragStart).toHaveBeenCalledOnce();

    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-arrange-grip="bottomRight"]')!.click();
    });
    expect(onStartPlacing).toHaveBeenCalledOnce();
    expect(onSuppressClick).toHaveBeenCalledOnce();

    await act(async () => {
      header().click();
    });
    expect(onSuppressClick).toHaveBeenCalledTimes(2);
  });

  test("View menu stays open across toggling multiple options", async () => {
    installMatchMediaStub();
    installResizeObserverStub();
    notationSettings.realMenu = true;
    try {
      await act(async () => {
        root.render(
          <MantineProvider env="test">
            <TreeStateContext.Provider value={store}>
              <WorkspaceTabScope tabId="notation-view-menu-test">
                <GameNotation topBar />
              </WorkspaceTabScope>
            </TreeStateContext.Provider>
          </MantineProvider>,
        );
      });

      const viewTrigger = host.querySelector<HTMLButtonElement>(
        'button[aria-label="Notation.ViewOptions"]',
      )!;
      await act(async () => viewTrigger.click());

      const findItem = (label: string) =>
        [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find((el) =>
          el.textContent?.includes(label),
        );

      await vi.waitFor(() => expect(findItem("Notation.ShowComments")).toBeDefined());
      // Every entry is a toggle, so none is a plain menu item without a checked state.
      expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0);
      expect(document.querySelectorAll('[role="menuitemcheckbox"]')).toHaveLength(8);
      expect(findItem("Notation.TableView")!.getAttribute("aria-checked")).toBe("false");
      expect(findItem("Notation.ShowComments")!.getAttribute("aria-checked")).toBe("false");
      expect(findItem("Notation.ShowVariations")!.getAttribute("aria-checked")).toBe("true");

      await act(async () => findItem("Notation.ShowComments")!.click());
      expect(notationSettings.setShowComments).toHaveBeenCalledOnce();
      expect(findItem("Notation.ShowComments")!.getAttribute("aria-checked")).toBe("true");
      // Menu remains open after first toggle so variations and table view can be toggled in the same pass.
      expect(findItem("Notation.ShowVariations")).toBeDefined();

      await act(async () => findItem("Notation.ShowVariations")!.click());
      expect(notationSettings.setShowVariations).toHaveBeenCalledOnce();
      expect(findItem("Notation.ShowVariations")!.getAttribute("aria-checked")).toBe("false");
      expect(findItem("Notation.TableView")).toBeDefined();

      await act(async () => findItem("Notation.TableView")!.click());
      expect(notationSettings.setTableView).toHaveBeenCalledOnce();
      expect(findItem("Notation.TableView")!.getAttribute("aria-checked")).toBe("true");

      expect(findItem("Notation.ShowClockTimes")!.getAttribute("aria-checked")).toBe("true");
      await act(async () => findItem("Notation.ShowClockTimes")!.click());
      expect(notationSettings.setClockTimes).toHaveBeenCalledOnce();
      expect(findItem("Notation.ShowClockTimes")!.getAttribute("aria-checked")).toBe("false");

      expect(findItem("Notation.ShowEvaluations")!.getAttribute("aria-checked")).toBe("true");
      await act(async () => findItem("Notation.ShowEvaluations")!.click());
      expect(notationSettings.setEvaluations).toHaveBeenCalledOnce();
      expect(findItem("Notation.ShowEvaluations")!.getAttribute("aria-checked")).toBe("false");
    } finally {
      notationSettings.realMenu = false;
    }
  });
});

describe("repertoire view: focus and folding", () => {
  /** 1. e4 e5 (1... c5) 2. Nf3 Nc6, with "Open game" on e5 and "Sicilian" on c5. */
  function repertoire() {
    const state = defaultTree();
    const node = (san: string, ply: number, ...children: TreeNode[]) => {
      const created = createNode({
        fen: `${san} ${ply % 2 ? "b" : "w"} - - 0 1`,
        move: parseUci("e2e4")!,
        san,
        halfMoves: ply,
      });
      created.children = children;
      return created;
    };
    const nc6 = node("Nc6", 4);
    const nf3 = node("Nf3", 3, nc6);
    const e5 = node("e5", 2, nf3);
    e5.positionName = "Open game";
    const c5 = node("c5", 2, node("Nc3", 3));
    c5.positionName = "Sicilian";
    state.root.children = [node("e4", 1, e5, c5)];
    store.getState().setState(state);
    return state;
  }

  async function renderNotation(repertoireView = true) {
    await act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation topBar repertoireView={repertoireView} />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
  }

  const shown = () =>
    [...host.querySelectorAll("[data-move-cell]")].map((cell) => cell.textContent);

  test("in Read moves played beside the repertoire follow the line, marked, and a click shows one (row 75)", async () => {
    store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] });
    store.getState().goToMove([0, 0]);
    store.getState().save();
    store.getState().setEditMode("read");
    await renderNotation();
    await act(async () => store.getState().makeMoves({ payload: ["Qh5", "Nc6"] }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(shown()).toEqual(["e4", "e5", "Qh5", "Nc6"]);
    const trial = [...host.querySelectorAll<HTMLElement>("[data-trial-move]")];
    expect(trial.map((cell) => cell.dataset.trialMove)).toEqual(["1", "2"]);
    expect(trial[1].dataset.notationCurrent).toBe("true");
    await act(async () => trial[0].querySelector<HTMLElement>("[data-move-cell]")!.click());
    expect(store.getState().readLine?.ply).toBe(1);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    // The line ends at the shown move.
    expect(shown()).toEqual(["e4", "e5", "Qh5"]);
  });

  test("in Read only the line to the current move shows and follows the cursor; Edit shows the tree", async () => {
    repertoire();
    store.getState().goToMove([0, 1]);
    store.getState().setEditMode("read");
    // A focus of the tab stays for Edit; Read shows no focus header.
    focusState.value = { documentId: store.getState().documentId, tokens: ["e4", "e5"] };
    try {
      await renderNotation();
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(shown()).toEqual(["e4", "c5"]);
      expect(host.querySelector("[data-notation-fold]")).toBeNull();
      expect(host.querySelector("[data-notation-focus-header]")).toBeNull();
      // The line has no headings, so there is nothing to collapse.
      expect(host.querySelector('[aria-label="Notation.CollapseAll"]')).toBeNull();

      // Stepping while mounted rebuilds the line.
      await act(async () => store.getState().goToMove([0, 0, 0]));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(shown()).toEqual(["e4", "e5", "Nf3"]);

      // Switching to Edit with the cursor and the (now empty) focus in place is a view change of
      // its own: it centres the current move.
      await act(async () => focusState.set(null));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      virtualizerMock.indexRequests.length = 0;
      await act(async () => store.getState().setEditMode("edit"));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(shown()).toEqual(["e4", "e5", "Nf3", "Nc6", "c5", "Nc3"]);
      expect(virtualizerMock.indexRequests).toContainEqual(
        expect.objectContaining({ align: "center" }),
      );
      expect(host.querySelector('[aria-label="Notation.CollapseAll"]')).not.toBeNull();

      // Back to Read with the cursor in place: folds end, nothing else changes, and the switch
      // alone centres the current move.
      virtualizerMock.indexRequests.length = 0;
      await act(async () => store.getState().setEditMode("read"));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(shown()).toEqual(["e4", "e5", "Nf3"]);
      expect(virtualizerMock.indexRequests).toContainEqual(
        expect.objectContaining({ align: "center" }),
      );

      // In Edit the tab's focus shows again.
      await act(async () => store.getState().setEditMode("edit"));
      await act(async () =>
        focusState.set({ documentId: store.getState().documentId, tokens: ["e4", "e5"] }),
      );
      expect(host.querySelector("[data-notation-focus-header]")).not.toBeNull();
    } finally {
      await act(async () => store.getState().setEditMode(null));
    }
  });

  test("Read shows only the current move's comment unless the View menu shows them all (row 74)", async () => {
    const state = repertoire();
    const e4 = state.root.children[0];
    const nf3 = e4.children[0].children[0];
    e4.comment = "Centre";
    e4.coachComment = "Coach on e4";
    // A comment of commands only: hidden like the others, and with no prose for a marker.
    e4.children[0].comment = "[%clk 0:05:00]";
    nf3.comment = "Develops";
    nf3.children[0].comment = "Defends";
    store.getState().goToMove([0, 0, 0]);
    store.getState().setEditMode("read");
    notationSettings.showComments = true;
    notationSettings.currentCommentOnly = true;
    const cell = (san: string) => host.querySelector(`[data-node="${san}"]`)!;
    const viewItem = () =>
      [...host.querySelectorAll('[role="menuitemcheckbox"]')].find((item) =>
        item.textContent?.includes("Notation.CurrentCommentOnly"),
      );
    try {
      await renderNotation();
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(cell("e4").getAttribute("data-cell-comment")).toBe("");
      // The Coach's comment of an earlier move is hidden with the player's.
      expect(cell("e4").hasAttribute("data-coach-comment")).toBe(false);
      expect(cell("e4").getAttribute("data-hidden-comment")).toBe("Centre Coach on e4");
      expect(cell("e5").getAttribute("data-cell-comment")).toBe("");
      expect(cell("e5").hasAttribute("data-hidden-comment")).toBe(false);
      expect(cell("Nf3").getAttribute("data-cell-comment")).toBe("Develops");
      expect(cell("Nf3").hasAttribute("data-hidden-comment")).toBe(false);
      expect(viewItem()?.getAttribute("aria-checked")).toBe("true");
      expect((viewItem() as HTMLButtonElement).disabled).toBe(false);

      // With comments off the item has nothing to choose between.
      await act(async () => notationSettings.setShowComments(false));
      expect((viewItem() as HTMLButtonElement).disabled).toBe(true);
      await act(async () => notationSettings.setShowComments(true));
      notationSettings.setShowComments.mockClear();

      // A step on: the next move's comment shows, Nf3's becomes a marker.
      await act(async () => store.getState().goToMove([0, 0, 0, 0]));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(cell("Nf3").getAttribute("data-hidden-comment")).toBe("Develops");
      expect(cell("Nc6").getAttribute("data-cell-comment")).toBe("Defends");

      // The View menu item switches every comment back on.
      await act(async () => (viewItem() as HTMLElement).click());
      expect(notationSettings.setCurrentCommentOnly).toHaveBeenCalledOnce();
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(cell("e4").getAttribute("data-cell-comment")).toBe("Centre");
      expect(cell("e4").getAttribute("data-coach-comment")).toBe("Coach on e4");
      expect(cell("e4").hasAttribute("data-hidden-comment")).toBe(false);
      expect(viewItem()?.getAttribute("aria-checked")).toBe("false");

      // Edit shows every comment and offers no such item.
      notationSettings.currentCommentOnly = true;
      await act(async () => store.getState().setEditMode("edit"));
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      expect(cell("e4").getAttribute("data-cell-comment")).toBe("Centre");
      expect(cell("e4").hasAttribute("data-hidden-comment")).toBe(false);
      expect(viewItem()).toBeUndefined();
    } finally {
      notationSettings.showComments = false;
      notationSettings.currentCommentOnly = false;
      notationSettings.setCurrentCommentOnly.mockClear();
      await act(async () => store.getState().setEditMode(null));
    }
  });

  test("a notation that is not the repertoire view shows the whole tree in Read too", async () => {
    repertoire();
    store.getState().goToMove([0, 1]);
    store.getState().setEditMode("read");
    try {
      await renderNotation(false);
      await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
      // Without the repertoire view's headings the side line 1...c5 follows its move.
      expect(shown()).toEqual(["e4", "e5", "c5", "Nc3", "Nf3", "Nc6"]);
    } finally {
      await act(async () => store.getState().setEditMode(null));
    }
  });

  test("a notice shows between the header and the moves", async () => {
    repertoire();
    await act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation topBar repertoireView notice={<div data-test-notice>Notice</div>} />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
    const notice = host.querySelector("[data-test-notice]");
    expect(notice).not.toBeNull();
    const header = host.querySelector("[data-notation-opening-row]")!;
    expect(header.compareDocumentPosition(notice!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const firstMove = host.querySelector("[data-move-cell]")!;
    expect(
      notice!.compareDocumentPosition(firstMove) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("the lines under a heading are indented but keep the main line's look", async () => {
    repertoire();
    await renderNotation();
    const nf3Row = host.querySelector('[data-node="Nf3"]')?.closest("[data-index]");
    const surface = rowSurface(nf3Row);
    expect(surface?.classList.contains(styles.indented)).toBe(true);
    expect(surface?.classList.contains(styles.sideLine)).toBe(false);
    expect(nf3Row?.querySelectorAll(":scope > [data-notation-guide]").length).toBe(1);
  });

  test("table view: a main-line heading and a side-line toggle keep the view too", async () => {
    const state = repertoire();
    const nc3 = state.root.children[0].children[1].children[0];
    nc3.comment = "Closed";
    state.root.children[0].children[1].positionName = undefined;
    store.getState().setState(state);
    notationSettings.showComments = true;
    store.getState().goToMove([0, 0, 0, 0]);
    await act(async () => notationSettings.setTableView(true));
    await renderNotation();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    virtualizerMock.offsetCalls.length = 0;
    virtualizerMock.indexRequests.length = 0;
    const openGame = [
      ...host.querySelectorAll<HTMLButtonElement>("[data-notation-fold] button"),
    ].find((button) => button.textContent?.includes("Open game"))!;
    await act(async () => openGame.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(shown()).not.toContain("Nf3");
    const toggle = host.querySelector<HTMLButtonElement>(
      '[aria-label="Notation.ToggleVariation"]',
    )!;
    await act(async () => toggle.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("[data-notation-line-summary]")).not.toBeNull();
    expect(virtualizerMock.offsetCalls).toEqual([]);
    expect(virtualizerMock.indexRequests.filter((request) => request.align === "center")).toEqual(
      [],
    );
    await act(async () => notationSettings.setTableView(false));
  });

  test("folding the heading around the cursor keeps it folded and does not scroll", async () => {
    const state = repertoire();
    state.root.children[0].children[0].children[0].children[0].gameEnd = {};
    store.getState().setState(state);
    // The cursor on 2.Nc3 of the Sicilian, inside the block its heading folds.
    store.getState().goToMove([0, 1, 0]);
    await renderNotation();
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    // A game end inside the "Open game" block stands in that block: indented, with its line.
    const endRow = host.querySelector("[data-notation-game-end]")?.closest("[data-index]");
    expect(rowSurface(endRow)?.classList.contains(styles.indented)).toBe(true);
    expect(endRow?.querySelectorAll(":scope > [data-notation-guide]").length).toBe(1);
    virtualizerMock.offsetCalls.length = 0;
    virtualizerMock.indexRequests.length = 0;
    const sicilian = [
      ...host.querySelectorAll<HTMLButtonElement>("[data-notation-fold] button"),
    ].find((button) => button.textContent?.includes("Sicilian"))!;
    await act(async () => sicilian.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    expect(host.querySelector('[data-notation-fold="folded"]')?.textContent).toContain("Sicilian");
    expect(shown()).not.toContain("Nc3");
    expect(virtualizerMock.offsetCalls).toEqual([]);
    expect(virtualizerMock.indexRequests.filter((request) => request.align === "center")).toEqual(
      [],
    );
  });

  test("a heading or side-line toggle keeps the view; a view setting still centres the current move", async () => {
    const state = repertoire();
    // A side line under 2.Nf3 so the variation toggle has something to collapse.
    const nf3 = state.root.children[0].children[0].children[0];
    let last = nf3;
    for (const [index, san] of ["a6", "a4", "b6", "b4"].entries()) {
      const next = createNode({
        fen: `${san} w - - 0 1`,
        move: parseUci("e2e4")!,
        san,
        halfMoves: 4 + index,
      });
      last.children.push(next);
      last = next;
    }
    store.getState().setState(state);
    store.getState().goToMove([0, 0, 0, 0]);
    await renderNotation();
    const settle = async () => act(async () => new Promise((r) => setTimeout(r, 30)));
    await settle();

    virtualizerMock.offsetCalls.length = 0;
    virtualizerMock.indexRequests.length = 0;
    const sicilian = [
      ...host.querySelectorAll<HTMLButtonElement>("[data-notation-fold] button"),
    ].find((button) => button.textContent?.includes("Sicilian"))!;
    await act(async () => sicilian.click());
    await settle();
    expect(host.querySelector('[data-notation-fold="folded"]')).not.toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>(
      '[aria-label="Notation.ToggleVariation"]',
    )!;
    await act(async () => toggle.click());
    await settle();
    expect(shown()).toContain("a6");
    expect(shown()).not.toContain("b4");
    // Neither toggle centred or scrolled: the clicked row stays where it was.
    expect(virtualizerMock.offsetCalls).toEqual([]);
    expect(virtualizerMock.indexRequests.filter((request) => request.align === "center")).toEqual(
      [],
    );

    await act(async () => notationSettings.setShowComments((value) => !value));
    await settle();
    expect(virtualizerMock.indexRequests.some((request) => request.align === "center")).toBe(true);
  });

  test("a focus shows the lead-in and the part below; Show whole repertoire clears it", async () => {
    repertoire();
    store.getState().goToMove([0, 0]);
    focusState.value = { documentId: store.getState().documentId, tokens: ["e4", "e5"] };
    await renderNotation();
    expect(shown()).toEqual(["e4", "e5", "Nf3", "Nc6"]);
    const header = host.querySelector("[data-notation-focus-header]")!;
    expect(header.textContent).toContain("Notation.Focus.Showing");
    virtualizerMock.indexRequests.length = 0;
    await act(async () => {
      [...header.querySelectorAll("button")]
        .find((button) => button.textContent === "Notation.Focus.ShowWhole")!
        .click();
    });
    expect(focusState.value).toBeNull();
    // Clearing the focus is a view change with the cursor in place: it centres the current move.
    expect(virtualizerMock.indexRequests).toContainEqual(
      expect.objectContaining({ align: "center" }),
    );
    expect(host.querySelector("[data-notation-focus-header]")).toBeNull();
    // "Open game" titles its continuation, which comes before the alternative 1...c5.
    expect(shown()).toEqual(["e4", "e5", "Nf3", "Nc6", "c5", "Nc3"]);
  });

  test("a focus stored for another document of the tab is ignored", async () => {
    repertoire();
    focusState.value = { documentId: store.getState().documentId, tokens: ["e4", "e5"] };
    await renderNotation();
    expect(host.querySelector("[data-notation-focus-header]")).not.toBeNull();
    // Another document in the same tab (a chapter switch, a reload from disk).
    await act(async () => repertoire());
    expect(host.querySelector("[data-notation-focus-header]")).toBeNull();
  });

  test("a notation outside the repertoire view ignores the tab's focus and folds nothing", async () => {
    repertoire();
    focusState.value = { documentId: store.getState().documentId, tokens: ["e4", "e5"] };
    await renderNotation(false);
    expect(host.querySelector("[data-notation-focus-header]")).toBeNull();
    expect(host.querySelector("[data-notation-fold]")).toBeNull();
    expect(host.querySelector('[data-node="e5"]')?.getAttribute("data-position-name")).toBe(
      "Open game",
    );
  });

  test("a cursor leaving the focused part widens the focus to the common ancestor", async () => {
    repertoire();
    store.getState().goToMove([0, 0, 0]);
    focusState.value = { documentId: store.getState().documentId, tokens: ["e4", "e5", "Nf3"] };
    await renderNotation();
    await act(async () => store.getState().goToMove([0, 0]));
    expect(focusState.value?.tokens).toEqual(["e4", "e5", "Nf3"]);
    await act(async () => store.getState().goToMove([0, 1, 0]));
    expect(focusState.value?.tokens).toEqual(["e4"]);
  });

  test("the header carries the whole line and the way back as hover hints", async () => {
    repertoire();
    store.getState().goToMove([0, 0, 0]);
    focusState.value = { documentId: store.getState().documentId, tokens: ["e4", "e5", "Nf3"] };
    await renderNotation();
    const header = host.querySelector("[data-notation-focus-header]")!;
    expect(header.querySelector("[data-tooltip]")?.getAttribute("data-tooltip")).toBe(
      "1. e4 e5 2. Nf3",
    );
    expect(header.querySelector("button")?.getAttribute("data-tooltip")).toBe(
      "Notation.Focus.ShowWholeHint",
    );
  });

  test("an opponent preparation view in the tab switches folding off", async () => {
    repertoire();
    const played = new Set<string>();
    prepState.preparation = {
      id: "prep-1",
      identityKey: "id-1",
      inputs: { repertoireSignature: null, databases: null },
      cardDatabaseKey: "db-1",
      playerId: 1,
      opponentName: "Karpov",
      opponentColor: "black",
      period: 3,
      source: "otb",
      minGames: 1,
      scope: "all",
      requestedPeriod: 3,
      minutes: 30,
      choices: {},
      ticks: { groups: {}, lines: {} },
      reference: { status: "none" },
      stats: { otb: new Map(), online: null },
      games: { otb: [], online: null },
      views: {
        otb: {
          lines: [],
          gaps: [],
          total: 10,
          playedPositions: played,
          ...emptyModel(),
        },
        online: null,
        both: null,
      },
      files: [],
      partial: false,
      onlineFailed: false,
    };
    prepState.view = { preparationId: "prep-1", landing: null, showAllLines: true };
    await renderNotation();
    expect(host.querySelector("[data-notation-fold]")).toBeNull();
    expect(host.querySelector("[data-notation-fold-all]")).toBeNull();
    expect(host.querySelector('[data-node="e5"]')?.getAttribute("data-position-name")).toBe(
      "Open game",
    );
  });

  test("clearing the focus over a large tree keeps the cursor's fold points open", async () => {
    const state = repertoire();
    // Over 400 nodes below the root, so fold points start folded.
    let tail = state.root.children[0].children[0].children[0].children[0];
    for (let ply = 5; ply <= 410; ply += 1) {
      const next = createNode({
        fen: `tail${ply} ${ply % 2 ? "b" : "w"} - - 0 1`,
        move: parseUci("e2e4")!,
        san: `t${ply}`,
        halfMoves: ply,
      });
      tail.children = [next];
      tail = next;
    }
    store.getState().setState(state);
    store.getState().goToMove([0, 0, 0]);
    focusState.value = { documentId: store.getState().documentId, tokens: ["e4", "e5"] };
    await renderNotation();
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>("[data-notation-focus-header] button")]
        .find((button) => button.textContent === "Notation.Focus.ShowWhole")!
        .click();
    });
    const openGame = [...host.querySelectorAll("[data-notation-fold]")].find((row) =>
      row.textContent?.includes("Open game"),
    );
    expect(openGame?.getAttribute("data-notation-fold")).toBe("open");
    expect(host.querySelector('[data-node="Nf3"]')?.getAttribute("data-current")).toBe("true");
    // A fold point off the cursor's path starts folded.
    const sicilian = [...host.querySelectorAll("[data-notation-fold]")].find((row) =>
      row.textContent?.includes("Sicilian"),
    );
    expect(sicilian?.getAttribute("data-notation-fold")).toBe("folded");
  });

  test("a toggled fold belongs to its document: another document starts from the default", async () => {
    repertoire();
    await renderNotation();
    const sicilian = () =>
      [...host.querySelectorAll("[data-notation-fold]")].find((row) =>
        row.textContent?.includes("Sicilian"),
      )!;
    await act(async () => sicilian().querySelector("button")!.click());
    expect(sicilian().getAttribute("data-notation-fold")).toBe("folded");
    await act(async () => repertoire());
    expect(sicilian().getAttribute("data-notation-fold")).toBe("open");
  });

  test("a move menu's name request reaches the notation's naming dialog", async () => {
    repertoire();
    naming.open.mockClear();
    await renderNotation();
    expect(host.querySelector("[data-name-dialog]")).not.toBeNull();
    await act(async () =>
      host
        .querySelector('[data-edit-name="e5"]')!
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
    expect(trainFrom).toHaveBeenCalledWith([0, 0]);
    await act(async () => host.querySelector<HTMLButtonElement>('[data-edit-name="e5"]')!.click());
    expect(naming.open).toHaveBeenCalledWith([0, 0]);
  });

  test("fold rows toggle in place, and a cursor below a folded point unfolds it", async () => {
    repertoire();
    await renderNotation();
    // A small tree opens unfolded.
    const foldOf = (name: string) =>
      [...host.querySelectorAll("[data-notation-fold]")].find((row) =>
        row.textContent?.includes(name),
      )!;
    expect(foldOf("Open game").getAttribute("data-notation-fold")).toBe("open");
    expect(foldOf("Open game").textContent).toContain("Notation.Focus.Lines");
    await act(async () => foldOf("Open game").querySelector("button")!.click());
    expect(foldOf("Open game").getAttribute("data-notation-fold")).toBe("folded");
    expect(shown()).toEqual(["e4", "e5", "c5", "Nc3"]);
    await act(async () => store.getState().goToMove([0, 0, 0, 0]));
    expect(foldOf("Open game").getAttribute("data-notation-fold")).toBe("open");
    expect(shown()).toContain("Nc6");
  });

  test("a repertoire board's notation has no opening tree table and no menu entry for it", async () => {
    repertoire();
    store.getState().goToMove([0]);
    await renderNotation();
    expect(host.querySelector("[data-notation-rows]")).not.toBeNull();
    expect(host.querySelector("[data-opening-tree]")).toBeNull();
    expect(host.textContent).not.toContain("Notation.Tree.Show");
  });

  describe("the path of names", () => {
    /** "King's pawn" on 1.e4, "Open game" on 1...e5, "Knight" on 2.Nf3 (2...Nc6 below it). */
    function named() {
      const state = repertoire();
      const e4 = state.root.children[0];
      e4.positionName = "King's pawn";
      e4.children[0].children[0].positionName = "Knight";
      store.getState().setState(state);
      return state;
    }
    const pathRow = () => host.querySelector("[data-notation-name-path]");
    const links = () =>
      [...(pathRow()?.querySelectorAll("nav button") ?? [])].map((button) => button.textContent);
    const current = () => pathRow()?.querySelector('[aria-current="location"]')?.textContent;

    test("below three names shows them outermost first, then the book name, on one row", async () => {
      named();
      openingNameMock.name = "Ruy Lopez";
      store.getState().goToMove([0, 0, 0, 0]);
      await renderNotation();
      // 2...Nc6 lies below all three names and is unnamed itself: every name is a way back.
      expect(links()).toEqual(["King's pawn", "Open game", "Knight"]);
      expect(current()).toBeUndefined();
      expect(pathRow()?.getAttribute("data-tooltip")).toBe("King's pawn › Open game › Knight");
      expect(pathRow()?.querySelector("[data-opening-name]")?.textContent).toBe("Ruy Lopez");
      // One row for path and book name, no second opening row.
      expect(host.querySelectorAll("[data-notation-opening-row]").length).toBe(1);
      expect(pathRow()?.textContent).not.toContain("·");
    });

    test("in a side line the row keeps to the user's names, and stays empty above them", async () => {
      const state = named();
      const knight = createNode({
        fen: "Nf6 w - - 0 1",
        move: parseUci("e2e4")!,
        san: "Nf6",
        halfMoves: 2,
      });
      state.root.children[0].children.push(knight);
      const d4 = createNode({
        fen: "d4 b - - 0 1",
        move: parseUci("e2e4")!,
        san: "d4",
        halfMoves: 1,
      });
      state.root.children.push(d4);
      store.getState().setState(state);
      store.getState().goToMove([0, 2]);
      await renderNotation();
      expect(pathRow()?.querySelector("nav")?.getAttribute("aria-label")).toBe("Notation.NamePath");
      expect(links()).toEqual(["King's pawn"]);
      await act(async () => store.getState().goToMove([1]));
      // Neither here nor on the main line above the names: the row never comes with a side line.
      expect(pathRow()).toBeNull();
      await act(async () => store.getState().goToMove([]));
      expect(pathRow()).toBeNull();
      // Nor where no heading folds: the tree's only name is on a leaf beside a side line that folds.
      const leaf = defaultTree();
      let last = leaf.root;
      for (const [index, san] of ["c4", "c5", "g3", "g6"].entries()) {
        const next = createNode({
          fen: `${san} w - - 0 1`,
          move: parseUci("e2e4")!,
          san,
          halfMoves: index + 1,
        });
        last.children = [next];
        last = next;
      }
      const e4 = createNode({
        fen: "e4 b - - 0 1",
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves: 1,
      });
      e4.positionName = "King's pawn";
      leaf.root.children.unshift(e4);
      await act(async () => store.getState().setState(leaf));
      await act(async () => store.getState().goToMove([1, 0]));
      expect(host.querySelector("[data-notation-fold-all]")?.getAttribute("aria-label")).toBe(
        "Notation.CollapseLines",
      );
      expect(pathRow()).toBeNull();
    });

    test("the side lines entered are not named in Read or while a file install defers the view", async () => {
      store.getState().makeMoves({ payload: ["e4"] });
      store.getState().goToStart();
      store.getState().makeMoves({ payload: ["d4", "d5"] });
      await renderNotation();
      const linePathRow = () => host.querySelector('nav[aria-label="Notation.LinePath"]');
      expect(linePathRow()).not.toBeNull();
      await act(async () => store.getState().setEditMode("read"));
      expect(linePathRow()).toBeNull();
      await act(async () => store.getState().setEditMode("edit"));
      expect(linePathRow()).not.toBeNull();
      deferTreeView(store);
      await act(async () => store.getState().goToMove([1]));
      expect(linePathRow()).toBeNull();
      await act(async () => releaseTreeView(store));
      expect(linePathRow()).not.toBeNull();
    });

    test("without a book name the path still shows, with nothing after it", async () => {
      named();
      openingNameMock.name = "";
      store.getState().goToMove([0, 0]);
      await renderNotation();
      expect(links()).toEqual(["King's pawn"]);
      // On a named move its own name is the current part, plain text.
      expect(current()).toBe("Open game");
      expect(pathRow()?.textContent).toBe("King's pawn›Open game");
    });

    test("above every name the row is today's book name alone", async () => {
      named();
      openingNameMock.name = "King's Pawn Game";
      await renderNotation();
      expect(pathRow()).toBeNull();
      const row = host.querySelector("[data-notation-opening-row]");
      expect(row?.textContent).toBe("King's Pawn Game");
      expect(row?.querySelector("nav")).toBeNull();
    });

    test("a click goes to that position and opens its heading, also after Collapse all", async () => {
      named();
      store.getState().goToMove([0, 0, 0, 0]);
      await renderNotation();
      const rootBefore = store.getState().root;
      await act(async () =>
        host.querySelector<HTMLButtonElement>("[data-notation-fold-all]")!.click(),
      );
      const foldState = (name: string) =>
        [...host.querySelectorAll("[data-notation-fold]")]
          .find((row) => row.textContent?.includes(name))
          ?.getAttribute("data-notation-fold");
      expect(foldState("King's pawn")).toBe("folded");
      await act(async () =>
        [...pathRow()!.querySelectorAll<HTMLButtonElement>("nav button")]
          .find((button) => button.textContent === "Open game")!
          .click(),
      );
      expect(store.getState().position).toEqual([0, 0]);
      expect(store.getState().root).toBe(rootBefore);
      expect(foldState("King's pawn")).toBe("open");
      expect(foldState("Open game")).toBe("open");
      // Below it, "Knight" keeps its folded state.
      expect(foldState("Knight")).toBe("folded");
      expect(current()).toBe("Open game");
    });

    test("is absent outside the repertoire view, with the moves hidden, in a drill and while deferred", async () => {
      named();
      store.getState().goToMove([0, 0, 0]);
      await renderNotation(false);
      expect(host.querySelector('nav[aria-label="Notation.NamePath"]')).toBeNull();

      await renderNotation();
      expect(pathRow()).not.toBeNull();
      await act(async () => store.getState().setPracticePath([0, 0, 0]));
      expect(pathRow()).toBeNull();
      await act(async () => store.getState().setPracticePath(null));
      expect(pathRow()).not.toBeNull();

      notationSettings.invisible = true;
      await renderNotation();
      await act(async () => store.getState().goToMove([0, 0]));
      expect(pathRow()).toBeNull();
      notationSettings.invisible = false;

      await renderNotation();
      deferTreeView(store);
      await act(async () => store.getState().goToMove([0, 0, 0]));
      expect(pathRow()).toBeNull();
      await act(async () => releaseTreeView(store));
      expect(pathRow()).not.toBeNull();
    });
  });

  describe("Collapse all", () => {
    /** The repertoire with "King's pawn" on 1.e4, "Knight" on 2.Nf3 and an unnamed 1.d4 d5. */
    function nested() {
      const state = repertoire();
      const e4 = state.root.children[0];
      e4.positionName = "King's pawn";
      e4.children[0].children[0].positionName = "Knight";
      const d5 = createNode({
        fen: "d5 w - - 0 1",
        move: parseUci("e2e4")!,
        san: "d5",
        halfMoves: 2,
      });
      const d4 = createNode({
        fen: "d4 b - - 0 1",
        move: parseUci("e2e4")!,
        san: "d4",
        halfMoves: 1,
      });
      d4.children = [d5];
      state.root.children.push(d4);
      store.getState().setState(state);
      return state;
    }
    const collapseButton = () => host.querySelector<HTMLButtonElement>("[data-notation-fold-all]");
    const foldState = (name: string) =>
      [...host.querySelectorAll("[data-notation-fold]")]
        .find((row) => row.textContent?.includes(name))
        ?.getAttribute("data-notation-fold");
    const settle = async () => act(async () => new Promise((r) => setTimeout(r, 30)));

    test("folds every heading with the cursor three headings deep, keeps the board and scrolls to the top", async () => {
      nested();
      // 2...Nc6 lies below "King's pawn", "Open game" and "Knight".
      store.getState().goToMove([0, 0, 0, 0]);
      await renderNotation();
      await settle();
      expect(shown()).toContain("Nc6");
      const rootBefore = store.getState().root;
      virtualizerMock.current!.getScrollElement!()!.scrollTop = 240;
      virtualizerMock.indexRequests.length = 0;
      virtualizerMock.offsetCalls.length = 0;
      await act(async () => collapseButton()!.click());
      await settle();
      // Only the outer heading is left in view; the unnamed side line 1.d4 stays open.
      expect(foldState("King's pawn")).toBe("folded");
      expect(shown()).toEqual(["e4", "d4", "d5"]);
      // The board stays: same cursor, same tree.
      expect(store.getState().position).toEqual([0, 0, 0, 0]);
      expect(store.getState().root).toBe(rootBefore);
      expect(virtualizerMock.offsetCalls.at(-1)).toBe(0);
      // The list goes to its top and nothing centres the cursor's nearest visible row.
      expect(virtualizerMock.indexRequests.at(-1)).toEqual({ index: 0, align: "start" });
      expect(virtualizerMock.indexRequests.filter((r) => r.align === "center")).toEqual([]);
      // It stays folded after the effects run again.
      await settle();
      expect(foldState("King's pawn")).toBe("folded");

      // A cursor move opens the headings above the new cursor, not the one it lands on.
      await act(async () => store.getState().goToMove([0, 0, 0]));
      expect(foldState("King's pawn")).toBe("open");
      expect(foldState("Open game")).toBe("open");
      expect(foldState("Knight")).toBe("folded");
      expect(shown()).not.toContain("Nc6");
    });

    test("opening one heading afterwards opens only that one, also in a small tree", async () => {
      nested();
      await renderNotation();
      await act(async () => collapseButton()!.click());
      await act(async () =>
        [...host.querySelectorAll("[data-notation-fold]")]
          .find((row) => row.textContent?.includes("King's pawn"))!
          .querySelector("button")!
          .click(),
      );
      expect(foldState("King's pawn")).toBe("open");
      expect(foldState("Open game")).toBe("folded");
      expect(foldState("Sicilian")).toBe("folded");
    });

    test("a second click with everything folded scrolls a scrolled-down list to the top again", async () => {
      nested();
      store.getState().goToMove([0, 0, 0, 0]);
      await renderNotation();
      await act(async () => collapseButton()!.click());
      await settle();
      const scroller = virtualizerMock.current!.getScrollElement!()!;
      scroller.scrollTop = 240;
      virtualizerMock.indexRequests.length = 0;
      virtualizerMock.offsetCalls.length = 0;
      await act(async () => collapseButton()!.click());
      await settle();
      expect(virtualizerMock.indexRequests).toContainEqual({ index: 0, align: "start" });
      expect(virtualizerMock.offsetCalls).toContain(0);
      expect(scroller.scrollTop).toBe(0);
      expect(virtualizerMock.indexRequests.filter((r) => r.align === "center")).toEqual([]);
    });

    test("folds headings only: a side line keeps its state and has no button of its own here", async () => {
      const state = nested();
      const d5 = state.root.children[1].children[0];
      let last = d5;
      for (const [index, san] of ["c4", "e6", "Nf3"].entries()) {
        const next = createNode({
          fen: `${san} b - - 0 1`,
          move: parseUci("e2e4")!,
          san,
          halfMoves: 3 + index,
        });
        last.children = [next];
        last = next;
      }
      await act(async () => store.getState().setState(state));
      await renderNotation();
      expect(collapseButton()!.getAttribute("aria-label")).toBe("Notation.CollapseAll");
      await act(async () => collapseButton()!.click());
      expect(foldState("King's pawn")).toBe("folded");
      expect(shown()).toEqual(["e4", "d4", "d5", "c4", "e6", "Nf3"]);
      expect(collapseButton()!.getAttribute("aria-label")).toBe("Notation.CollapseAll");
    });

    test("is absent in a focus whose part has no heading to fold, though the whole tree has", async () => {
      nested();
      // "Sicilian" (1...c5 2.Nc3): the focus node is the end of the lead-in, 2.Nc3 is unnamed.
      focusState.value = { documentId: store.getState().documentId, tokens: ["e4", "c5"] };
      store.getState().goToMove([0, 1]);
      await renderNotation();
      expect(host.querySelector("[data-notation-focus-header]")).not.toBeNull();
      expect(collapseButton()).toBeNull();
    });

    test("another document starts from the default again", async () => {
      nested();
      await renderNotation();
      await act(async () => collapseButton()!.click());
      expect(foldState("King's pawn")).toBe("folded");
      await act(async () => nested());
      expect(foldState("King's pawn")).toBe("open");
    });

    test("is offered in a small tree with open headings and absent where nothing folds or the moves are hidden", async () => {
      nested();
      await renderNotation();
      expect(foldState("King's pawn")).toBe("open");
      expect(collapseButton()).not.toBeNull();
      expect(collapseButton()!.getAttribute("data-no-drag")).toBe("true");

      await renderNotation(false);
      expect(collapseButton()).toBeNull();

      // A tree without a named move with a continuation.
      const plain = defaultTree();
      plain.root.children = [
        createNode({ fen: "e4 b - - 0 1", move: parseUci("e2e4")!, san: "e4", halfMoves: 1 }),
      ];
      await act(async () => store.getState().setState(plain));
      await renderNotation();
      expect(collapseButton()).toBeNull();

      nested();
      await act(async () => store.getState().setPracticePath([0]));
      await renderNotation();
      expect(collapseButton()).toBeNull();
      await act(async () => store.getState().setPracticePath(null));
      expect(collapseButton()).not.toBeNull();

      notationSettings.invisible = true;
      await renderNotation();
      await act(async () => store.getState().goToMove([0]));
      expect(collapseButton()).toBeNull();
      notationSettings.invisible = false;

      deferTreeView(store);
      await act(async () => store.getState().goToMove([1]));
      await renderNotation();
      expect(collapseButton()).toBeNull();
      await act(async () => releaseTreeView(store));
      expect(collapseButton()).not.toBeNull();
    });
  });
});

describe("holdToggledRow", () => {
  const frames = () => new Promise((resolve) => setTimeout(resolve, 120));

  function fixture(rowTop: () => number | null) {
    const viewport = document.createElement("div");
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue({ top: 0 } as DOMRect);
    const row = document.createElement("div");
    row.setAttribute("data-index", "7");
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(
      () => ({ top: rowTop() ?? 0 }) as DOMRect,
    );
    if (rowTop() !== null) viewport.appendChild(row);
    const area = document.createElement("div");
    const scrollbar = document.createElement("div");
    area.append(viewport, scrollbar);
    const offsets: number[] = [];
    const virtualizer = {
      scrollToOffset: (offset: number) => {
        offsets.push(offset);
        viewport.scrollTop = offset;
      },
      getOffsetForIndex: () => [600, "start"],
    } as unknown as Parameters<typeof holdToggledRow>[0];
    return { viewport, virtualizer, offsets, area, scrollbar };
  }

  test("a row that moved takes the scroll offset by the difference, then holds still", async () => {
    let scroll = 0;
    const { viewport, virtualizer, offsets } = fixture(() => 150 - scroll);
    Object.defineProperty(viewport, "scrollTop", {
      get: () => scroll,
      set: (value: number) => (scroll = value),
    });
    const cancel = holdToggledRow(virtualizer, viewport, 7, 100);
    await frames();
    cancel();
    expect(offsets).toEqual([50]);
  });

  test("an unmounted row is placed from the virtualizer's offset", async () => {
    let scroll = 500;
    const { viewport, virtualizer, offsets } = fixture(() => null);
    Object.defineProperty(viewport, "scrollTop", {
      get: () => scroll,
      set: (value: number) => (scroll = value),
    });
    const cancel = holdToggledRow(virtualizer, viewport, 7, 80);
    await frames();
    cancel();
    // The row starts at 600, 100 below the viewport top; it belongs 80 below it.
    expect(offsets[0]).toBe(520);
  });

  test.each(USER_INPUT_EVENTS)(
    "the user's %s on the list's scrollbar ends the hold",
    async (type) => {
      let drift = 0;
      const { viewport, virtualizer, offsets, scrollbar } = fixture(() => 100 + (drift += 10));
      holdToggledRow(virtualizer, viewport, 7, 100);
      const after = offsets.length;
      scrollbar.dispatchEvent(new Event(type));
      await frames();
      expect(offsets.length).toBe(after);
    },
  );

  test.each([
    ["the cleanup", "cleanup"],
    ["its natural end", "end"],
  ])("the hold removes its listeners at %s", async (_name, exit) => {
    const { viewport, virtualizer, area } = fixture(() => 100);
    const listeners = trackListeners(area);
    try {
      const cancel = holdToggledRow(virtualizer, viewport, 7, 100);
      expect(listeners.added()).toHaveLength(USER_INPUT_EVENTS.length);
      if (exit === "cleanup") cancel();
      else await frames();
      expect(listeners.open()).toEqual([]);
    } finally {
      listeners.restore();
    }
  });

  test("the cleanup stops the hold", async () => {
    let drift = 0;
    const { viewport, virtualizer, offsets } = fixture(() => 100 + (drift += 10));
    const cancel = holdToggledRow(virtualizer, viewport, 7, 100);
    cancel();
    const after = offsets.length;
    await frames();
    expect(offsets.length).toBe(after);
  });
});

describe("Read on a tree tab shows the comments of the line's game (f-20261212-07, G4)", () => {
  const TREE_TAB = "line-comments-tree";
  const handle = { id: { id: "repertoire" }, kind: "fileWorkspace" };

  /** One game of the file: `sans` from the start, `comment` on its first move. */
  function gameTree(sans: string[], comment: string) {
    const tree = defaultTree();
    tree.root = openingLine(sans);
    tree.root.children[0].comment = comment;
    return tree;
  }

  /** The tab's tree 1. Nf3 d5 2. c4 (2. g3), merged from a game with 2. g3 and one with 2. c4. */
  function setUp() {
    store.getState().makeMoves({ payload: ["Nf3", "d5", "c4"] });
    store.getState().goToMove([0, 0]);
    store.getState().makeMoves({ payload: ["g3"] });
    store.getState().goToMove([0]);
    store.getState().setComment("Merged Nf3");
    store.setState({ dirty: false });
    const merged = store.getState().root;
    const [nf3] = merged.children;
    const [d5] = nf3.children;
    const [c4, g3] = d5.children;
    lineDocument.value = {
      status: "ready",
      revision: "r1",
      complete: true,
      gameCount: 2,
      bytes: 0,
      color: "white",
      tree: { ...store.getState(), root: merged },
      games: [
        { index: 0, inTree: true, usable: true, tree: gameTree(["Nf3", "d5", "g3"], "First Nf3") },
        { index: 1, inTree: true, usable: true, tree: gameTree(["Nf3", "d5", "c4"], "Second Nf3") },
      ],
      membership: new Map([
        [merged, []],
        [nf3, [0, 1]],
        [d5, [0, 1]],
        [c4, [1]],
        [g3, [0]],
      ]),
    };
    ownerTabState.tab = {
      value: TREE_TAB,
      name: "Tree",
      type: "analysis",
      gameOrigin: { kind: "repertoireTree", file: { handle, name: "rep", metadata: {} } },
    };
    setFileFreshness(TREE_TAB, "verified", { verifiedRevision: "r1" });
  }

  async function show(path: number[]) {
    await act(async () => store.getState().goToMove(path));
    await act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="notation-test">
            <GameNotation topBar repertoireView />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
    await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
    return host.querySelector('[data-node="Nf3"]')?.getAttribute("data-cell-comment");
  }

  afterEach(async () => {
    await act(async () => store.getState().setEditMode(null));
    ownerTabState.tab = undefined;
    lineDocument.value = null;
    removeFileFreshness(TREE_TAB);
  });

  test("the cursor's game decides; Edit, a dirty tab and an unverified tab show the merged comment", async () => {
    setUp();
    store.getState().setEditMode("read");
    // 2. c4 is only in the second game, 2. g3 only in the first.
    expect(await show([0, 0, 0])).toBe("Second Nf3");
    expect(await show([0, 0, 1])).toBe("First Nf3");
    // A move both games hold: the first game in file order.
    expect(await show([0])).toBe("First Nf3");

    await act(async () => store.getState().setEditMode("edit"));
    expect(await show([0, 0, 0])).toBe("Merged Nf3");
    // Edit's table view puts comments on rows of their own: the merged one there too.
    notationSettings.showComments = true;
    notationSettings.tableView = true;
    try {
      await show([0, 0, 0]);
      expect(host.querySelector('[data-comment="Merged Nf3"]')).not.toBeNull();
      expect(host.querySelector('[data-comment="Second Nf3"]')).toBeNull();
    } finally {
      notationSettings.tableView = false;
    }

    await act(async () => store.getState().setEditMode("read"));
    expect(await show([0, 0, 0])).toBe("Second Nf3");
    setFileFreshness(TREE_TAB, "verified", { verifiedRevision: "r0" });
    expect(await show([0, 0, 0])).toBe("Merged Nf3");
    setFileFreshness(TREE_TAB, "verified", { verifiedRevision: "r1" });
    await act(async () => store.setState({ dirty: true }));
    expect(await show([0, 0, 0])).toBe("Merged Nf3");
  });

  test("a document with one game in the tree, and a game tab, show the merged comment", async () => {
    setUp();
    store.getState().setEditMode("read");
    const both = lineDocument.value as { games: { inTree: boolean }[] };
    const [first, second] = both.games;
    lineDocument.value = { ...both, games: [{ ...first, inTree: false }, second] };
    expect(await show([0, 0, 0])).toBe("Merged Nf3");

    lineDocument.value = both;
    expect(await show([0, 0, 0])).toBe("Second Nf3");
    ownerTabState.tab = {
      value: TREE_TAB,
      name: "Game",
      type: "analysis",
      gameOrigin: { kind: "file", gameNumber: 1, file: { handle, name: "rep", metadata: {} } },
    };
    expect(await show([0, 0, 0])).toBe("Merged Nf3");
  });
});
