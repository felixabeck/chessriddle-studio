import { WorkspaceTabScope, EphemeralTabScope } from "@/state/tabScope";
import { parseUci } from "chessops";
import { act, useContext, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useStore } from "zustand";
import type { FollowTransposition, SwitchFileChapter } from "@/components/boards/gameSwitchContext";
import { removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import {
  requestFilePositionIndex,
  resetFilePositionIndexForTests,
} from "@/state/filePositionIndex";
import { createTreeStore } from "@/state/store/tree";
import * as sound from "@/utils/sound";
import { lex } from "@/state/tests/lexPgn";
import { buildLessonAnalysisTree } from "@/utils/coach/notebook";
import type { FileBackedTab } from "@/utils/tabs";
import {
  createNode,
  defaultTree,
  getBoardState,
  getNodeAtPath,
  type TreeNode,
} from "@/utils/treeReducer";
import { TreeStateContext } from "./TreeStateContext";
import { createNotationNodeIndex, type NotationNodeIndex } from "./notationRows";

const { currentTabAtom, moveCell, tab, playFromHere, setGameNoteRequest, mocks } = vi.hoisted(
  () => ({
    currentTabAtom: Symbol("current-tab"),
    moveCell: { useReal: false },
    tab: { value: "tab", type: undefined as string | undefined },
    playFromHere: vi.fn(),
    setGameNoteRequest: vi.fn(),
    mocks: {
      tabs: null as unknown[] | null,
      repertoireTab: true,
      switchChapter: null as SwitchFileChapter | null,
      followTransposition: null as FollowTransposition | null,
      countPgnGames: vi.fn(),
      readGames: vi.fn(),
      lexPgn: vi.fn(),
      clockTimes: {
        value: true,
        listeners: new Set<() => void>(),
        set(next: boolean) {
          this.value = next;
          for (const listener of this.listeners) listener();
        },
      },
    },
  }),
);

vi.mock("@/state/atoms", async () => {
  const { canAddTakeawayForMove } = await import("@/state/atoms/gameNoteTakeaway");
  return {
    tabsAtom: currentTabAtom,
    updateTabById: vi.fn(),
    canAddTakeawayForMove,
    showCommentsFamily: Object.assign((id: string) => `comments:${id}`, { remove: () => {} }),
    gameNoteRequestFamily: Object.assign((id: string) => `gameNote:${id}`, { remove: () => {} }),
    moveNotationTypeAtom: "type",
    showClockTimesAtom: "clock-times",
    showEngineMarksAtom: "engine-marks",
  };
});
vi.mock("jotai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("jotai")>()),
  // The clock-times switch is a subscribed store, like the real atom, so a change re-renders a
  // memoised cell whose props did not change.
  useAtomValue: (atom: unknown) => {
    const clockTimes = useSyncExternalStore(
      (listener) => {
        mocks.clockTimes.listeners.add(listener);
        return () => mocks.clockTimes.listeners.delete(listener);
      },
      () => mocks.clockTimes.value,
    );
    return atom === "clock-times" ? clockTimes : (mocks.tabs ?? [tab]);
  },
  useSetAtom: (atom: unknown) =>
    typeof atom === "string" && atom.startsWith("gameNote:") ? setGameNoteRequest : vi.fn(),
  useAtom: () => [true],
}));
vi.mock("@/components/boards/usePlayFromHere", () => ({
  usePlayFromHere: () => playFromHere,
}));
vi.mock("@/utils/tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/tabs")>()),
  isRepertoireTab: (tab: unknown) => !!tab && mocks.repertoireTab,
}));
vi.mock("@/components/boards/gameSwitchContext", () => ({
  useFileChapterSwitch: () => mocks.switchChapter,
  useFollowTransposition: () => mocks.followTransposition,
}));
vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      countPgnGames: mocks.countPgnGames,
      readGames: mocks.readGames,
      lexPgn: mocks.lexPgn,
    },
  };
});
vi.mock("@/platform/native", () => ({
  platform: () => "linux",
  warn: vi.fn().mockResolvedValue(undefined),
  error: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en-US" },
    t: (key: string, options?: { chapter?: string; context?: string }) =>
      options?.chapter !== undefined
        ? `${key}(${options.chapter})`
        : options?.context
          ? `${key}_${options.context}`
          : key,
  }),
}));
vi.mock("lucide-react", async (importOriginal) => {
  const Icon = () => null;
  return {
    ...(await importOriginal<typeof import("lucide-react")>()),
    Merge: Icon,
    ArrowUpRight: Icon,
    Check: Icon,
    Copy: Icon,
    FileText: Icon,
    Flag: Icon,
    Grid2x2: Icon,
    Target: Icon,
    Trash2: Icon,
  };
});
vi.mock("@/components/common/Comment", () => {
  const Comment = ({
    comment,
    annotatedNode,
    coach,
  }: {
    comment: string;
    annotatedNode?: TreeNode;
    coach?: boolean;
  }) => (
    <span
      data-comment="true"
      data-annotated-fen={annotatedNode?.fen}
      data-notation-coach-comment={coach ? "" : undefined}
    >
      {comment}
    </span>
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
vi.mock("@/components/common/IconAction", () => ({
  default: ({ children, label, onClick, ...props }: any) => (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      {...Object.fromEntries(Object.entries(props).filter(([key]) => key.startsWith("data-")))}
    >
      {children}
    </button>
  ),
}));
vi.mock("./MoveCell", async (importOriginal) => {
  const original = await importOriginal<typeof import("./MoveCell")>();
  return {
    releasePointerFocus: original.releasePointerFocus,
    default: (props: any) => {
      if (moveCell.useReal) return <original.default {...props} />;
      return (
        <button
          type="button"
          data-move={props.move}
          data-analysis={props.analysis ? "true" : undefined}
          data-notation-solution-mark={props.solutionMark}
          data-force-annotations={props.forceAnnotations ? "true" : undefined}
          onClick={props.onClick}
          onContextMenu={props.onContextMenu}
        >
          {props.move}
        </button>
      );
    },
  };
});
vi.mock("@mantine/core", () => {
  const Menu = ({ children }: any) => <div>{children}</div>;
  Menu.Target = ({ children }: any) => <>{children}</>;
  Menu.Dropdown = ({ children }: any) => <div data-menu="true">{children}</div>;
  Menu.Item = ({ children, onClick, disabled, ...props }: any) => (
    <button
      type="button"
      data-menu-item="true"
      disabled={disabled}
      data-tooltip={props["data-tooltip"]}
      aria-description={props["aria-description"]}
      onClick={onClick}
    >
      {children}
    </button>
  );
  Menu.Label = ({ children, ...props }: any) => <div {...props}>{children}</div>;
  return {
    Box: ({ component: Component = "span", children, ...props }: any) => (
      <Component {...props}>{children}</Component>
    ),
    Menu,
    Portal: ({ children }: any) => <>{children}</>,
    Text: ({ children }: any) => <span>{children}</span>,
    rgba: () => "transparent",
    useMantineTheme: () => ({
      colors: { gray: Array(10).fill("#888"), teal: Array(10).fill("#099") },
    }),
  };
});

import CompleteMoveCell, {
  NotationBinMoveContext,
  NotationFixedViewContext,
  NotationMoveActionsContext,
  NotationSolutionMarksContext,
  type NotationMoveActions,
} from "./CompleteMoveCell";
import { MoveDeletionContext } from "./MoveDeletionContext";
import styles from "./GameNotation.module.css";
import {
  RepertoireNotationContext,
  type RepertoireNotationActions,
} from "@/components/boards/useNotationFocus";

function CurrentGameMoves({
  first,
  second,
  root,
  nodeIndex,
}: {
  first: TreeNode;
  second: TreeNode;
  root: TreeNode;
  nodeIndex: NotationNodeIndex;
}) {
  const store = useContext(TreeStateContext)!;
  const current = useStore(store, (s) => s.currentNode());
  const cell = (node: TreeNode) => (
    <CompleteMoveCell
      node={node}
      nodeIndex={nodeIndex}
      root={root}
      halfMoves={node.halfMoves}
      move={node.san}
      fen={node.fen}
      comment=""
      annotations={[]}
      showComments={false}
      isCurrentVariation={node === current}
    />
  );
  return (
    <WorkspaceTabScope tabId="tab">
      {cell(first)}
      {cell(second)}
    </WorkspaceTabScope>
  );
}

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  moveCell.useReal = false;
  tab.type = undefined;
  playFromHere.mockReset();
  setGameNoteRequest.mockReset();
  mocks.tabs = null;
  mocks.repertoireTab = true;
  mocks.switchChapter = null;
  mocks.followTransposition = null;
  mocks.clockTimes.value = true;
  mocks.countPgnGames.mockReset();
  mocks.readGames.mockReset();
  mocks.lexPgn.mockReset().mockImplementation(async (pgn: string) => lex(pgn));
  resetFilePositionIndexForTests();
  removeFileFreshness("tab");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetFilePositionIndexForTests();
  removeFileFreshness("tab");
});

test("a move takes the solution mark the context keys by its own tree path", async () => {
  const tree = defaultTree();
  const e4 = createNode({ fen: "e4 b - - 0 1", move: parseUci("e2e4")!, san: "e4", halfMoves: 1 });
  const d4 = createNode({ fen: "d4 b - - 0 1", move: parseUci("d2d4")!, san: "d4", halfMoves: 1 });
  tree.root.children = [e4, d4];
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root });
  const index = createNotationNodeIndex(tree.root);
  const cell = (node: TreeNode) => (
    <CompleteMoveCell
      node={node}
      nodeIndex={index}
      root={tree.root}
      halfMoves={node.halfMoves}
      move={node.san}
      fen={node.fen}
      comment=""
      annotations={[]}
      showComments={false}
      isStart={false}
      isCurrentVariation={false}
    />
  );
  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <NotationSolutionMarksContext.Provider value={new Map([["1", "revealed" as const]])}>
            {cell(e4)}
            {cell(d4)}
          </NotationSolutionMarksContext.Provider>
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  expect(
    [...host.querySelectorAll("[data-move]")].map((move) => [
      move.getAttribute("data-move"),
      move.getAttribute("data-notation-solution-mark"),
    ]),
  ).toEqual([
    ["e4", null],
    ["d4", "revealed"],
  ]);
});

test("glyphs show regardless of Show comments only in a fixed view, not in a notation without edit actions", async () => {
  const tree = defaultTree();
  const e4 = createNode({ fen: "e4 b - - 0 1", move: parseUci("e2e4")!, san: "e4", halfMoves: 1 });
  tree.root.children = [e4];
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root });
  const index = createNotationNodeIndex(tree.root);
  const render = async (fixedView: boolean) =>
    act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="tab">
            <NotationMoveActionsContext.Provider value={false}>
              <NotationFixedViewContext.Provider value={fixedView}>
                <CompleteMoveCell
                  node={e4}
                  nodeIndex={index}
                  root={tree.root}
                  halfMoves={1}
                  move="e4"
                  fen={e4.fen}
                  comment=""
                  annotations={["!"]}
                  showComments={false}
                />
              </NotationFixedViewContext.Provider>
            </NotationMoveActionsContext.Provider>
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
  const forced = () => host.querySelector("[data-move]")?.getAttribute("data-force-annotations");
  await render(false);
  expect(forced()).toBeNull();
  await render(true);
  expect(forced()).toBe("true");
});

test("the bin deletes its move through the edit actions, and only the move the notation names has one", async () => {
  const tree = defaultTree();
  const e4 = createNode({ fen: "e4 b - - 0 1", move: parseUci("e2e4")!, san: "e4", halfMoves: 1 });
  tree.root.children = [e4];
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root });
  const index = createNotationNodeIndex(tree.root);
  const actions = { promote: vi.fn(), delete: vi.fn(), lineEndBin: true };
  const render = async (moveActions: NotationMoveActions, binMove: TreeNode | null) =>
    act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="tab">
            <NotationMoveActionsContext.Provider value={moveActions}>
              <NotationBinMoveContext.Provider value={binMove}>
                <CompleteMoveCell
                  node={e4}
                  nodeIndex={index}
                  root={tree.root}
                  halfMoves={1}
                  move="e4"
                  fen={e4.fen}
                  comment=""
                  annotations={[]}
                  showComments={false}
                />
              </NotationBinMoveContext.Provider>
            </NotationMoveActionsContext.Provider>
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
  const bin = () => host.querySelector<HTMLButtonElement>("[data-notation-bin]");
  await render(actions, e4);
  expect(bin()?.getAttribute("aria-label")).toBe("Menu.DeleteMove");
  await act(async () => bin()!.click());
  expect(actions.delete).toHaveBeenCalledExactlyOnceWith([0]);
  // Another move carries the bin, or the line is no longer edited: none here.
  await render(actions, null);
  expect(bin()).toBeNull();
  await render(false, e4);
  expect(bin()).toBeNull();
});

test("renders the starting comment before the move and updates it without changing the node", async () => {
  const tree = defaultTree();
  const node = createNode({
    fen: "first w - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  tree.root.children = [node];
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root });
  const index = createNotationNodeIndex(tree.root);
  const annotations: [] = [];
  const render = async (startingComment: string, showComments = true, tableLayout = false) => {
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="tab">
            <CompleteMoveCell
              node={node}
              nodeIndex={index}
              root={tree.root}
              halfMoves={node.halfMoves}
              move={node.san}
              fen={node.fen}
              comment="After the move"
              startingComment={startingComment}
              annotations={annotations}
              first
              showComments={showComments}
              tableLayout={tableLayout}
              isStart={false}
              isCurrentVariation={false}
            />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });
  };

  await render("Before the move");
  expect(host.textContent).toBe("Before the move1.e4After the move");
  // A cited game opens at the position the comment annotates: before the move, or after it.
  expect(
    [...host.querySelectorAll("[data-comment]")].map((comment) =>
      comment.getAttribute("data-annotated-fen"),
    ),
  ).toEqual([tree.root.fen, node.fen]);
  await render("Updated starting comment");
  expect(host.textContent).toBe("Updated starting comment1.e4After the move");
  await render("Updated starting comment", false);
  expect(host.querySelector("[data-comment]")).toBeNull();
  expect(host.textContent).toBe("1.e4");
  await render("Updated starting comment", true, true);
  expect(host.querySelector("[data-comment]")).toBeNull();
  expect(host.textContent).toBe("e4");
});

test.each([
  ["workspace", false],
  ["workspace", true],
  ["preview", false],
  ["preview", true],
] as const)(
  "%s (table layout: %s) opens one context menu and sends every action the identity-derived path",
  async (scope, tableLayout) => {
    const Scope = scope === "workspace" ? WorkspaceTabScope : EphemeralTabScope;
    const tree = defaultTree();
    const first = createNode({
      fen: "first w - - 0 1",
      move: { from: 12, to: 28 },
      san: "e4",
      halfMoves: 1,
    });
    const second = createNode({
      fen: "second b - - 0 1",
      move: { from: 51, to: 35 },
      san: "e5",
      halfMoves: 2,
    });
    tree.root.children = [first, second];
    const store = createTreeStore();
    const state = store.getState();
    const actions = {
      deleteMove: vi.fn(),
      promoteVariation: vi.fn(),
      promoteToMainline: vi.fn(),
      copyVariationPgn: vi.fn(),
      setStart: vi.fn(),
    };
    store.setState({ ...state, ...actions, root: tree.root });
    const index = createNotationNodeIndex(tree.root);

    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <Scope tabId="tab">
            <CompleteMoveCell
              node={first}
              nodeIndex={index}
              root={tree.root}
              halfMoves={first.halfMoves}
              move={first.san}
              fen={first.fen}
              comment=""
              annotations={[]}
              showComments={false}
              tableLayout={tableLayout}
              isStart={false}
              isCurrentVariation={false}
            />
            <CompleteMoveCell
              node={second}
              nodeIndex={index}
              root={tree.root}
              halfMoves={second.halfMoves}
              move={second.san}
              fen={second.fen}
              comment=""
              annotations={[]}
              showComments={false}
              tableLayout={tableLayout}
              isStart={false}
              isCurrentVariation={false}
            />
          </Scope>
        </TreeStateContext.Provider>,
      );
    });

    const moves = () => [...host.querySelectorAll<HTMLButtonElement>("[data-move]")];
    expect(host.querySelectorAll('[data-menu="true"]').length).toBe(0);
    await act(async () => {
      moves()[0].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(host.querySelectorAll('[data-menu="true"]').length).toBe(1);
    expect(host.querySelectorAll('[data-menu-item="true"]').length).toBe(
      scope === "workspace" ? 7 : 5,
    );

    const expectedPath = [0];
    const clickAction = async (label: string, action: ReturnType<typeof vi.fn>) => {
      await act(async () => {
        [...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]')]
          .find((button) => button.textContent === label)!
          .click();
      });
      expect(action).toHaveBeenCalledWith(expectedPath);
      expect(host.querySelectorAll('[data-menu="true"]').length).toBe(0);
      await act(async () => {
        moves()[0].dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
      });
    };

    expect(host.textContent?.includes("Menu.MarkAsStart")).toBe(scope === "workspace");
    if (scope === "workspace") {
      await clickAction("Menu.MarkAsStart", actions.setStart);
    }
    expect(actions.setStart).toHaveBeenCalledTimes(scope === "workspace" ? 1 : 0);
    await clickAction("Menu.PromoteToMainLine", actions.promoteToMainline);
    await clickAction("Menu.PromoteVariation", actions.promoteVariation);
    await clickAction("Menu.CopyVariationPGN", actions.copyVariationPgn);
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]')]
        .find((button) => button.textContent === "Menu.DeleteMove")!
        .click();
    });
    expect(actions.deleteMove).toHaveBeenCalledWith(expectedPath);
    expect(host.querySelectorAll('[data-menu="true"]').length).toBe(0);
    expect(actions.setStart).not.toHaveBeenCalledWith([1]);
  },
);

test("the move menu offers Delete variation in a side line and Delete following moves before a continuation", async () => {
  const tree = defaultTree();
  const mainMove = createNode({
    fen: "e4 w - - 0 1",
    move: { from: 12, to: 28 },
    san: "e4",
    halfMoves: 1,
  });
  const sideMove = createNode({
    fen: "d4 w - - 0 1",
    move: { from: 11, to: 27 },
    san: "d4",
    halfMoves: 1,
  });
  sideMove.children = [
    createNode({ fen: "d5 b - - 0 1", move: { from: 51, to: 35 }, san: "d5", halfMoves: 2 }),
  ];
  tree.root.children = [mainMove, sideMove];
  const store = createTreeStore();
  const actions = { deleteVariation: vi.fn(), deleteMovesAfter: vi.fn() };
  store.setState({ ...store.getState(), ...actions, root: tree.root });
  const index = createNotationNodeIndex(tree.root);
  const cell = (node: TreeNode) => (
    <CompleteMoveCell
      node={node}
      nodeIndex={index}
      root={tree.root}
      halfMoves={node.halfMoves}
      move={node.san}
      fen={node.fen}
      comment=""
      annotations={[]}
      showComments={false}
      isStart={false}
      isCurrentVariation={false}
    />
  );

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <EphemeralTabScope>
          {cell(mainMove)}
          {cell(sideMove)}
        </EphemeralTabScope>
      </TreeStateContext.Provider>,
    );
  });

  const moves = () => [...host.querySelectorAll<HTMLButtonElement>("[data-move]")];
  const openMenu = async (move: number) => {
    await act(async () => {
      moves()[move].dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    });
  };
  const items = () =>
    [...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]')].map(
      (button) => button.textContent,
    );

  await openMenu(0);
  expect(items()).not.toContain("Menu.DeleteVariation");
  expect(items()).not.toContain("Menu.DeleteMovesAfter");
  // A second right-click on the open menu's move closes it.
  await openMenu(0);
  expect(host.querySelectorAll('[data-menu="true"]').length).toBe(0);

  for (const [label, action] of [
    ["Menu.DeleteVariation", actions.deleteVariation],
    ["Menu.DeleteMovesAfter", actions.deleteMovesAfter],
  ] as const) {
    await openMenu(1);
    await act(async () => {
      [...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]')]
        .find((button) => button.textContent === label)!
        .click();
    });
    expect(action).toHaveBeenCalledExactlyOnceWith([1]);
  }

  // A live game's tree mirrors the native game, so neither entry is offered there.
  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <EphemeralTabScope>
          <MoveDeletionContext.Provider value={{ canDelete: () => true, delete: vi.fn() }}>
            {cell(mainMove)}
            {cell(sideMove)}
          </MoveDeletionContext.Provider>
        </EphemeralTabScope>
      </TreeStateContext.Provider>,
    );
  });
  await openMenu(1);
  expect(items()).toContain("Menu.DeleteMove");
  expect(items()).not.toContain("Menu.DeleteVariation");
  expect(items()).not.toContain("Menu.DeleteMovesAfter");
});

test.each(["training", "disabled", "default"] as const)(
  "%s capability exposes only its allowed move actions and routes callbacks",
  async (capability) => {
    const tree = defaultTree();
    const node = createNode({
      fen: "move b - - 0 1",
      move: parseUci("e2e4")!,
      san: "e4",
      halfMoves: 1,
    });
    tree.root.children = [node];
    const store = createTreeStore();
    const storeActions = {
      promoteVariation: vi.fn(),
      deleteMove: vi.fn(),
      promoteToMainline: vi.fn(),
      copyVariationPgn: vi.fn(),
      setStart: vi.fn(),
      setGameEnd: vi.fn(),
      toggleDiagram: vi.fn(),
    };
    store.setState({ root: tree.root, ...storeActions });
    const sessionActions = { promote: vi.fn(), delete: vi.fn() };
    const actions =
      capability === "training" ? sessionActions : capability === "disabled" ? false : undefined;
    const index = createNotationNodeIndex(tree.root);
    const render = async (moveActions: NotationMoveActions | undefined) => {
      await act(async () =>
        root.render(
          <TreeStateContext.Provider value={store}>
            <WorkspaceTabScope tabId="tab">
              <NotationMoveActionsContext.Provider value={moveActions}>
                <CompleteMoveCell
                  node={node}
                  nodeIndex={index}
                  root={tree.root}
                  halfMoves={1}
                  move="e4"
                  fen={node.fen}
                  comment=""
                  annotations={[]}
                  showComments={false}
                />
              </NotationMoveActionsContext.Provider>
            </WorkspaceTabScope>
          </TreeStateContext.Provider>,
        ),
      );
    };
    const openMenu = async () => {
      await act(async () =>
        host
          .querySelector("[data-move]")!
          .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
      );
    };
    const items = () => [...host.querySelectorAll<HTMLButtonElement>("[data-menu-item]")];
    await render(actions);
    await openMenu();
    const labels =
      capability === "disabled"
        ? []
        : capability === "training"
          ? ["Menu.PromoteVariation", "Menu.DeleteMove"]
          : [
              "Notation.AddDiagram",
              "Notation.MarkGameEndHere",
              "Menu.MarkAsStart",
              "Menu.PromoteToMainLine",
              "Menu.PromoteVariation",
              "Menu.CopyVariationPGN",
              "Menu.DeleteMove",
            ];
    expect(items().map((item) => item.textContent)).toEqual(labels);
    for (const label of labels) {
      await act(async () =>
        items()
          .find((item) => item.textContent === label)!
          .click(),
      );
      expect(items()).toHaveLength(0);
      await openMenu();
    }
    expect(sessionActions.promote.mock.calls).toEqual(capability === "training" ? [[[0]]] : []);
    expect(sessionActions.delete.mock.calls).toEqual(capability === "training" ? [[[0]]] : []);
    for (const action of Object.values(storeActions)) {
      expect(action.mock.calls).toEqual(capability === "default" ? [[[0]]] : []);
    }
    // Submitting or receiving a verdict disables an already-open solving menu too.
    await render(false);
    expect(items()).toHaveLength(0);
    await openMenu();
    expect(items()).toHaveLength(0);
  },
);

test("navigates to the first transposition in tree order", async () => {
  const tree = defaultTree();
  const move = parseUci("e2e4")!;
  const firstBranch = createNode({
    fen: "first-branch w - - 0 1",
    move,
    san: "first-branch",
    halfMoves: 1,
  });
  const firstTargetParent = createNode({
    fen: "first-parent w - - 0 1",
    move,
    san: "first-parent",
    halfMoves: 2,
  });
  const secondTargetParent = createNode({
    fen: "second-parent w - - 0 1",
    move,
    san: "second-parent",
    halfMoves: 2,
  });
  const firstTarget = createNode({
    fen: "shared w - - 0 1",
    move,
    san: "first-target",
    halfMoves: 3,
  });
  const secondTarget = createNode({
    fen: "shared w - - 0 1",
    move,
    san: "second-target",
    halfMoves: 3,
  });
  const current = createNode({
    fen: "shared w - - 0 1",
    move,
    san: "current",
    halfMoves: 1,
  });
  firstBranch.children = [firstTargetParent, secondTargetParent];
  firstTargetParent.children = [firstTarget];
  secondTargetParent.children = [secondTarget];
  tree.root.children = [firstBranch, current];

  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root });
  const index = createNotationNodeIndex(tree.root);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={current}
            nodeIndex={index}
            root={tree.root}
            halfMoves={current.halfMoves}
            move={current.san}
            fen={current.fen}
            comment=""
            annotations={[]}
            showComments={false}
            isStart={false}
            isCurrentVariation={false}
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  const transposition = host.querySelector<HTMLButtonElement>(
    '[aria-label="Notation.Transposition"]',
  )!;
  transposition.focus();
  await act(async () => {
    transposition.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });

  expect(store.getState().position).toEqual([0, 0, 0]);
  // A pointer click releases focus, so arrow-key navigation leaves no stale focus ring here.
  expect(document.activeElement).not.toBe(transposition);
});

test("updates transposition actions when another branch is added", async () => {
  const tree = defaultTree();
  const move = parseUci("e2e4")!;
  const branch = createNode({
    fen: "branch w - - 0 1",
    move,
    san: "branch",
    halfMoves: 1,
  });
  const current = createNode({
    fen: "shared w - - 0 1",
    move,
    san: "current",
    halfMoves: 1,
  });
  tree.root.children = [branch, current];
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root });
  const initialIndex = createNotationNodeIndex(tree.root);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={current}
            nodeIndex={initialIndex}
            root={tree.root}
            halfMoves={current.halfMoves}
            move={current.san}
            fen={current.fen}
            comment=""
            annotations={[]}
            showComments={false}
            isStart={false}
            isCurrentVariation={false}
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });
  expect(host.querySelector('[aria-label="Notation.Transposition"]')).toBeNull();

  const target = createNode({
    fen: current.fen,
    move,
    san: "target",
    halfMoves: 2,
  });
  const nextBranch = { ...branch, children: [target] };
  const nextRoot = { ...tree.root, children: [nextBranch, current] };
  const nextIndex = createNotationNodeIndex(nextRoot);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={current}
            nodeIndex={nextIndex}
            root={nextRoot}
            halfMoves={current.halfMoves}
            move={current.san}
            fen={current.fen}
            comment=""
            annotations={[]}
            showComments={false}
            isStart={false}
            isCurrentVariation={false}
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  expect(host.querySelector('[aria-label="Notation.Transposition"]')).not.toBeNull();
});

function positionNode(fen: string, children: TreeNode[] = [], clocks = "0 1"): TreeNode {
  const node = createNode({
    fen: `${fen} w - - ${clocks}`,
    move: parseUci("e2e4")!,
    san: fen,
    halfMoves: 1,
  });
  node.children = children;
  return node;
}

// Each case renders the move at `cell` and names the path its marker jumps to, or null for none.
test.each([
  [
    "a main-line move reached first elsewhere jumps to the analysed variation",
    () => [
      positionNode("shared"),
      positionNode("detour", [positionNode("shared", [positionNode("reply")])]),
    ],
    [0],
    [1, 0],
  ],
  [
    "an analysed variation move is marked as well and jumps to the main-line occurrence",
    () => [
      positionNode("shared"),
      positionNode("detour", [positionNode("shared", [positionNode("reply")])]),
    ],
    [1, 0],
    [0],
  ],
  [
    "an occurrence with a continuation wins over an earlier one without",
    () => [
      positionNode("shared"),
      positionNode("detour", [positionNode("shared", [positionNode("reply")])]),
      positionNode("shared"),
    ],
    [2],
    [1, 0],
  ],
  [
    "two analysed occurrences point at each other",
    () => [
      positionNode("shared", [positionNode("reply")]),
      positionNode("shared", [positionNode("other-reply")]),
    ],
    [0],
    [1],
  ],
  [
    "of several analysed occurrences the first in tree order wins",
    () => [
      positionNode("shared"),
      positionNode("detour", [positionNode("shared", [positionNode("reply")])]),
      positionNode("shared", [positionNode("other-reply")]),
    ],
    [0],
    [1, 0],
  ],
  [
    "move counters do not make the same position a different one",
    () => [
      positionNode("shared", [], "0 5"),
      positionNode("detour", [positionNode("shared", [positionNode("reply")], "2 9")]),
    ],
    [0],
    [1, 0],
  ],
  [
    "a repetition on the move's own line is not a transposition",
    () => [positionNode("shared", [positionNode("away", [positionNode("shared")])])],
    [0, 0, 0],
    null,
  ],
  [
    "a repetition is skipped in favour of an occurrence on another line",
    () => [
      positionNode("shared", [positionNode("away", [positionNode("shared")])]),
      positionNode("shared"),
    ],
    [0],
    [1],
  ],
] as const)("transposition marker: %s", async (_name, children, cell, expected) => {
  const tree = defaultTree();
  tree.root.children = children();
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root });
  const node = store.getState().getNode([...cell])!;

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={node}
            nodeIndex={createNotationNodeIndex(tree.root)}
            root={tree.root}
            halfMoves={node.halfMoves}
            move={node.san}
            fen={node.fen}
            comment=""
            annotations={[]}
            showComments={false}
            isStart={false}
            isCurrentVariation={false}
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  const marker = host.querySelector<HTMLButtonElement>('[aria-label="Notation.Transposition"]');
  await act(async () => {
    marker?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  // The cursor starts at the root, so a marker that jumps nowhere cannot pass as a jump.
  expect(marker === null ? null : store.getState().position).toEqual(expected);
});

test.each([
  ["workspace", false, false],
  ["workspace", true, false],
  ["workspace", false, true],
  ["preview", false, false],
  ["preview", true, false],
  ["tree tab", false, false],
  ["tree tab", true, false],
] as const)(
  "game-end menu visibility and calls for %s, marked %s, variation %s",
  async (scope, marked, variation) => {
    if (scope === "tree tab")
      mocks.tabs = [
        { value: "tab", name: "Rep", type: "analysis", gameOrigin: { kind: "repertoireTree" } },
      ];
    const tree = defaultTree();
    const node = createNode({
      fen: "end b - - 0 1",
      move: parseUci("e2e4")!,
      san: "e4",
      halfMoves: 1,
    });
    tree.root.children = variation
      ? [
          createNode({ fen: "main b - - 0 1", move: parseUci("d2d4")!, san: "d4", halfMoves: 1 }),
          node,
        ]
      : [node];
    if (marked) node.gameEnd = {};
    const store = createTreeStore();
    const setGameEnd = vi.fn();
    const clearGameEnd = vi.fn();
    store.setState({ root: tree.root, setGameEnd, clearGameEnd });
    const Scope = scope === "preview" ? EphemeralTabScope : WorkspaceTabScope;
    await act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <Scope tabId="tab">
            <CompleteMoveCell
              node={node}
              nodeIndex={createNotationNodeIndex(tree.root)}
              root={tree.root}
              halfMoves={1}
              move="e4"
              fen={node.fen}
              comment=""
              annotations={[]}
              showComments={false}
              analysis
            />
          </Scope>
        </TreeStateContext.Provider>,
      ),
    );
    await act(async () =>
      host
        .querySelector("button")!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const items = [...host.querySelectorAll<HTMLButtonElement>("[data-menu-item]")];
    const mark = items.find((item) => item.textContent === "Notation.MarkGameEndHere");
    const clear = items.find((item) => item.textContent === "Notation.ClearGameEnd");
    const editable = scope === "workspace" && !variation;
    expect(!!mark).toBe(editable && !marked);
    expect(!!clear).toBe(editable && marked);
    expect(host.querySelector("[data-move]")?.getAttribute("data-analysis")).toBe("true");
    const expectedMarkCalls = editable && !marked ? [[[0]]] : [];
    const expectedClearCalls = editable && marked ? [[]] : [];
    if (mark) await act(async () => mark.click());
    if (clear) await act(async () => clear.click());
    expect(setGameEnd.mock.calls).toEqual(expectedMarkCalls);
    expect(clearGameEnd.mock.calls).toEqual(expectedClearCalls);
  },
);

test("marks the current move for screen readers and follows goToMove", async () => {
  moveCell.useReal = true;
  const tree = defaultTree();
  const first = createNode({
    fen: "first w - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  const second = createNode({
    fen: "second b - - 0 1",
    move: parseUci("e7e5")!,
    san: "e5",
    halfMoves: 2,
  });
  first.children = [second];
  tree.root.children = [first];
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root, position: [0] });
  const nodeIndex = createNotationNodeIndex(tree.root);

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <CurrentGameMoves first={first} second={second} root={tree.root} nodeIndex={nodeIndex} />
      </TreeStateContext.Provider>,
    );
  });

  const moveButton = (name: string) => {
    const button = [...host.querySelectorAll("button")].find((el) => el.textContent === name);
    if (!button) throw new Error(`move ${name} not rendered`);
    return button;
  };

  expect(moveButton("e4").getAttribute("aria-current")).toBe("true");
  expect(moveButton("e5").hasAttribute("aria-current")).toBe(false);

  await act(async () => {
    store.getState().goToMove([0, 0]);
  });

  expect(moveButton("e5").getAttribute("aria-current")).toBe("true");
  expect(moveButton("e4").hasAttribute("aria-current")).toBe(false);
});

test("a clicked move goes there and plays its sound, as stepping forward does", async () => {
  const tree = defaultTree();
  const first = createNode({
    fen: "first w - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  const second = createNode({
    fen: "second b - - 0 1",
    move: parseUci("d8h4")!,
    san: "Qxh4+",
    halfMoves: 2,
  });
  first.children = [second];
  tree.root.children = [first];
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root, position: [] });
  const nodeIndex = createNotationNodeIndex(tree.root);
  const playSound = vi.spyOn(sound, "playSound").mockImplementation(() => undefined);
  try {
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <CurrentGameMoves first={first} second={second} root={tree.root} nodeIndex={nodeIndex} />
        </TreeStateContext.Provider>,
      );
    });
    const click = (name: string) =>
      act(async () => {
        const button = [...host.querySelectorAll("button")].find((el) => el.textContent === name);
        if (!button) throw new Error(`move ${name} not rendered`);
        button.click();
      });

    await click("Qxh4+");
    expect(store.getState().position).toEqual([0, 0]);
    expect(playSound).toHaveBeenLastCalledWith(true, true);
    await click("e4");
    expect(store.getState().position).toEqual([0]);
    expect(playSound).toHaveBeenLastCalledWith(false, false);
    // Clicking the move the board already shows makes no second sound.
    await click("e4");
    expect(playSound).toHaveBeenCalledTimes(2);
  } finally {
    playSound.mockRestore();
  }
});

test("a click on the move whose menu is open goes there with its sound", async () => {
  const tree = defaultTree();
  const mainMove = createNode({
    fen: "e4 w - - 0 1",
    move: { from: 12, to: 28 },
    san: "e4",
    halfMoves: 1,
  });
  const sideMove = createNode({
    fen: "d4 w - - 0 1",
    move: { from: 11, to: 27 },
    san: "Bxf7#",
    halfMoves: 1,
  });
  tree.root.children = [mainMove, sideMove];
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root, position: [] });
  const index = createNotationNodeIndex(tree.root);
  const playSound = vi.spyOn(sound, "playSound").mockImplementation(() => undefined);
  try {
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <EphemeralTabScope>
            {[mainMove, sideMove].map((node) => (
              <CompleteMoveCell
                key={node.san}
                node={node}
                nodeIndex={index}
                root={tree.root}
                halfMoves={node.halfMoves}
                move={node.san}
                fen={node.fen}
                comment=""
                annotations={[]}
                showComments={false}
                isStart={false}
                isCurrentVariation={false}
              />
            ))}
          </EphemeralTabScope>
        </TreeStateContext.Provider>,
      );
    });
    const sideCell = () => host.querySelector<HTMLButtonElement>('[data-move="Bxf7#"]')!;
    await act(async () => {
      sideCell().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(host.querySelectorAll('[data-menu="true"]').length).toBe(1);
    await act(async () => sideCell().click());
    expect(store.getState().position).toEqual([1]);
    // A checkmate sounds as a check.
    expect(playSound).toHaveBeenCalledExactlyOnceWith(true, true);
  } finally {
    playSound.mockRestore();
  }
});

test("the move menu offers to remove the diagram of a marked move", async () => {
  const tree = defaultTree();
  const node = createNode({
    fen: "move b - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  node.diagram = true;
  tree.root.children = [node];
  const store = createTreeStore();
  const toggleDiagram = vi.fn();
  store.setState({ root: tree.root, toggleDiagram });
  await act(async () =>
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={node}
            nodeIndex={createNotationNodeIndex(tree.root)}
            root={tree.root}
            halfMoves={1}
            move="e4"
            fen={node.fen}
            comment=""
            annotations={[]}
            showComments={false}
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    ),
  );
  await act(async () =>
    host
      .querySelector("[data-move]")!
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  const items = [...host.querySelectorAll<HTMLButtonElement>("[data-menu-item]")];
  expect(items.some((item) => item.textContent === "Notation.AddDiagram")).toBe(false);
  await act(async () =>
    items.find((item) => item.textContent === "Notation.RemoveDiagram")!.click(),
  );
  expect(toggleDiagram.mock.calls).toEqual([[[0]]]);
});

test.each([true, false])(
  "a provided move deletion decides the delete entry (deletable: %s) and the store stays untouched",
  async (deletable) => {
    const tree = defaultTree();
    const node = createNode({
      fen: "move b - - 0 1",
      move: parseUci("e2e4")!,
      san: "e4",
      halfMoves: 1,
    });
    tree.root.children = [node];
    const store = createTreeStore();
    const deleteMove = vi.fn();
    store.setState({ root: tree.root, deleteMove });
    const deletion = { canDelete: vi.fn(() => deletable), delete: vi.fn() };
    const index = createNotationNodeIndex(tree.root);
    await act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="tab">
            <MoveDeletionContext.Provider value={deletion}>
              <CompleteMoveCell
                node={node}
                nodeIndex={index}
                root={tree.root}
                halfMoves={1}
                move="e4"
                fen={node.fen}
                comment=""
                annotations={[]}
                showComments={false}
              />
            </MoveDeletionContext.Provider>
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
    await act(async () =>
      host
        .querySelector("[data-move]")!
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
    );
    const deleteItem = () =>
      [...host.querySelectorAll<HTMLButtonElement>("[data-menu-item]")].find(
        (item) => item.textContent === "Menu.DeleteMove",
      );

    expect(deletion.canDelete).toHaveBeenCalledWith([0]);
    expect(deleteItem() !== undefined).toBe(deletable);
    if (deletable) await act(async () => deleteItem()!.click());

    expect(deletion.delete.mock.calls).toEqual(deletable ? [[[0]]] : []);
    expect(deleteMove).not.toHaveBeenCalled();
  },
);

async function renderPlayFromHereLine(type: string) {
  tab.type = type;
  const tree = defaultTree();
  tree.headers.orientation = "black";
  const e4 = createNode({
    fen: "after-e4 b - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  const e5 = createNode({
    fen: "after-e5 w - - 0 1",
    move: parseUci("e7e5")!,
    san: "e5",
    halfMoves: 2,
  });
  const nf3 = createNode({
    fen: "after-nf3 b - - 1 2",
    move: parseUci("g1f3")!,
    san: "Nf3",
    halfMoves: 3,
  });
  e5.children = [nf3];
  e4.children = [e5];
  tree.root.children = [e4];
  const store = createTreeStore();
  store.setState({
    ...store.getState(),
    root: tree.root,
    headers: tree.headers,
    position: [0],
  });
  const nodeIndex = createNotationNodeIndex(tree.root);
  const cell = (node: TreeNode, isCurrent: boolean) => (
    <CompleteMoveCell
      node={node}
      nodeIndex={nodeIndex}
      root={tree.root}
      halfMoves={node.halfMoves}
      move={node.san}
      fen={node.fen}
      comment=""
      annotations={[]}
      showComments={false}
      isCurrentVariation={isCurrent}
    />
  );
  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          {cell(e4, true)}
          {cell(e5, false)}
          {cell(nf3, false)}
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });
  const moveButton = (san: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("[data-move]")].find(
      (button) => button.dataset.move === san,
    )!;
  return { store, analysisRoot: tree.root, moveButton };
}

test("an analysis tab offers Play from here on a non-current move and calls it with that path", async () => {
  const { store, analysisRoot, moveButton } = await renderPlayFromHereLine("analysis");
  expect(store.getState().position).toEqual([0]);

  await act(async () => {
    moveButton("e5").dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
  });

  const items = [...host.querySelectorAll<HTMLButtonElement>("[data-menu-item]")];
  expect(items[0]?.textContent).toBe("Board.Action.PlayFromHere");
  await act(async () => items[0]!.click());
  expect(playFromHere).toHaveBeenCalledExactlyOnceWith(analysisRoot, "black", [0, 0]);
});

test("Play from here does not fire after the tree root has been replaced", async () => {
  const { store, analysisRoot, moveButton } = await renderPlayFromHereLine("analysis");
  await act(async () => {
    moveButton("e5").dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
  });
  store.setState({ root: { ...analysisRoot } });
  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>("[data-menu-item]")]
      .find((item) => item.textContent === "Board.Action.PlayFromHere")!
      .click();
  });
  expect(playFromHere).not.toHaveBeenCalled();
});

test("a play tab omits Play from here from the move menu", async () => {
  const { moveButton } = await renderPlayFromHereLine("play");
  await act(async () => {
    moveButton("e5").dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
  });
  expect(
    [...host.querySelectorAll("[data-menu-item]")].map((item) => item.textContent),
  ).not.toContain("Board.Action.PlayFromHere");
});

test("the open-variation mark follows its flag on an unchanged node, also under the open move menu", async () => {
  moveCell.useReal = true;
  const tree = defaultTree();
  const mainMove = createNode({
    fen: "main b - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  const sideMove = createNode({
    fen: "side b - - 0 1",
    move: parseUci("d2d4")!,
    san: "d4",
    halfMoves: 1,
  });
  tree.root.children = [mainMove, sideMove];
  const store = createTreeStore();
  store.setState({ root: tree.root });
  const nodeIndex = createNotationNodeIndex(tree.root);
  const annotations: [] = [];
  const render = (openVariation: boolean) =>
    act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="tab">
            <CompleteMoveCell
              node={sideMove}
              nodeIndex={nodeIndex}
              root={tree.root}
              halfMoves={1}
              move="d4"
              fen={sideMove.fen}
              comment=""
              annotations={annotations}
              showComments={false}
              isStart={false}
              isCurrentVariation={false}
              openVariation={openVariation}
            />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
  const marked = () =>
    [...host.querySelectorAll("button")]
      .find((button) => button.textContent === "d4")
      ?.getAttribute("data-notation-open-variation");

  await render(false);
  expect(marked()).toBeNull();

  // Only the flag changes: the memo comparator must let the cell through.
  await render(true);
  expect(marked()).toBe("true");

  await act(async () =>
    host
      .querySelector("[data-notation-open-variation]")!
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  expect(host.querySelector("[data-menu]")).not.toBeNull();
  expect(marked()).toBe("true");

  await render(false);
  expect(marked()).toBeNull();
});

test("O0: matches four-field and Shredder-castling spellings with standard FENs in the open chapter", async () => {
  for (const [variantFen, standardFen] of [
    [
      "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -",
      "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    ],
    [
      "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b HAha - 0 1",
      "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 4 3",
    ],
  ] as const) {
    const tree = defaultTree(variantFen);
    const branchA = createNode({
      fen: variantFen,
      move: parseUci("e2e4")!,
      san: "e4",
      halfMoves: 1,
    });
    const branchB = createNode({
      fen: standardFen,
      move: parseUci("d2d4")!,
      san: "d4",
      halfMoves: 1,
    });
    tree.root.children = [branchA, branchB];
    const store = createTreeStore();
    store.setState({ ...store.getState(), root: tree.root });

    const { getMemoizedBoardStateMap } = await import("@/utils/treeReducer");
    const key = getBoardState(standardFen);
    expect(getMemoizedBoardStateMap(tree.root)[key].map(({ path }) => path)).toEqual([
      [],
      [0],
      [1],
    ]);

    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="tab">
            <CompleteMoveCell
              node={branchA}
              nodeIndex={createNotationNodeIndex(tree.root)}
              root={tree.root}
              halfMoves={branchA.halfMoves}
              move={branchA.san}
              fen={branchA.fen}
              comment=""
              annotations={[]}
              showComments={false}
            />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });

    const marker = host.querySelector<HTMLButtonElement>('[aria-label="Notation.Transposition"]');
    expect(marker).not.toBeNull();
    await act(async () => {
      marker!.click();
    });
    expect(store.getState().position).toEqual([1]);
  }
});

test("O3: file-wide transposition label, switch call, revision guard, and non-file/no-switcher fallback", async () => {
  const fileHandle = { id: { id: "repertoire-file" }, kind: "fileWorkspace" } as const;
  const fileTab: FileBackedTab = {
    value: "tab",
    name: "Chapter 2",
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: 1,
      file: {
        type: "file",
        handle: fileHandle,
        name: "openings.pgn",
        numGames: 2,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
      },
    },
  };
  const ch0 = '[White "Italian Base"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 *';
  // Chapter 1 on disk also holds the side line `2... c5 3. Nc3 Nc6`; its indexed occurrences must be
  // ignored while chapter 1 is the open chapter (the open tree is the sole authority for its own
  // chapter).
  const ch1 = '[White "Transposing Order"]\n\n1. Nf3 Nc6 2. e4 e5 (2... c5 3. Nc3 Nc6) *';
  mocks.countPgnGames.mockResolvedValue(2);
  mocks.readGames.mockResolvedValue([
    { pgn: ch0, stamp: "s0", revision: "rev-1", present: true, omission: null, linked: null },
    { pgn: ch1, stamp: "s1", revision: "rev-1", present: true, omission: null, linked: null },
  ]);

  const { finished } = requestFilePositionIndex(fileTab.gameOrigin.file, "rev-1");
  expect(await finished).toBe("built");

  const store = createTreeStore();
  const parsedCh1 = await (await import("@/utils/chess")).parsePGN(ch1);
  // Add an in-chapter transposition at another variation to test plain label precedence too.
  const altFirst = createNode({
    fen: "alt-only b - - 0 1",
    move: parseUci("d2d4")!,
    san: "d4",
    halfMoves: 1,
  });
  const sharedOpen = createNode({
    fen: "open-only w - - 0 1",
    move: parseUci("d7d5")!,
    san: "d5",
    halfMoves: 2,
  });
  const duplicateOpen = createNode({
    fen: "open-only w - - 0 1",
    move: parseUci("c2c4")!,
    san: "c4",
    halfMoves: 1,
  });
  altFirst.children = [sharedOpen];
  parsedCh1.root.children.push(altFirst, duplicateOpen);
  store.setState({ ...store.getState(), root: parsedCh1.root });

  const targetMove = store.getState().getNode([0, 0, 0, 0])!; // 2...e5 reaching 1.e4 e5 2.Nf3 Nc6
  const nodeIndex = createNotationNodeIndex(parsedCh1.root);
  const switchChapter = vi.fn().mockResolvedValue(undefined);
  const followTransposition = vi.fn().mockResolvedValue(undefined);
  mocks.tabs = [fileTab];
  mocks.switchChapter = switchChapter;
  mocks.followTransposition = followTransposition;
  setFileFreshness("tab", "verified", { verifiedRevision: "rev-1" });

  const renderMove = async (node: TreeNode) => {
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="tab">
            <CompleteMoveCell
              node={node}
              nodeIndex={nodeIndex}
              root={parsedCh1.root}
              halfMoves={node.halfMoves}
              move={node.san}
              fen={node.fen}
              comment=""
              annotations={[]}
              showComments={false}
            />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });
  };

  // 1. Verified file-backed analysis tab with switcher: names the other chapter and switches on click.
  await renderMove(targetMove);
  const fileMarker = host.querySelector<HTMLButtonElement>(
    '[aria-label="Notation.TranspositionInChapter(Italian Base)"]',
  );
  expect(fileMarker).not.toBeNull();
  await act(async () => {
    fileMarker!.click();
  });
  expect(switchChapter).not.toHaveBeenCalled();
  expect(followTransposition).toHaveBeenCalledTimes(1);
  expect(followTransposition).toHaveBeenCalledWith(0, {
    path: [0, 0, 0, 0],
    boardState: getBoardState(targetMove.fen),
  });

  // 2. Open-chapter target keeps the plain label, and same-chapter index entries are excluded.
  await renderMove(duplicateOpen);
  expect(host.querySelector('[aria-label="Notation.Transposition"]')).not.toBeNull();
  expect(host.querySelector('[aria-label^="Notation.TranspositionInChapter"]')).toBeNull();

  // Open tree edited to have 1. d4 without the indexed `c5/Nc3` variation: chapter 1 in index is excluded.
  const openOnlyD4 = createNode({
    fen: store.getState().getNode([0, 0, 0, 1, 0])!.fen,
    move: parseUci("d2d4")!,
    san: "d4",
    halfMoves: 1,
  });
  const prunedRoot = { ...parsedCh1.root, children: [openOnlyD4] };
  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={openOnlyD4}
            nodeIndex={createNotationNodeIndex(prunedRoot)}
            root={prunedRoot}
            halfMoves={openOnlyD4.halfMoves}
            move={openOnlyD4.san}
            fen={openOnlyD4.fen}
            comment=""
            annotations={[]}
            showComments={false}
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });
  expect(host.querySelector('[aria-label^="Notation.Transposition"]')).toBeNull();

  // 3. Revision null hides the file-wide marker.
  await renderMove(targetMove);
  expect(
    host.querySelector('[aria-label="Notation.TranspositionInChapter(Italian Base)"]'),
  ).not.toBeNull();
  await act(async () => {
    setFileFreshness("tab", "unverified");
  });
  expect(host.querySelector('[aria-label^="Notation.Transposition"]')).toBeNull();

  // 4. Mismatched verifiedRevision hides the file-wide marker.
  await act(async () => {
    setFileFreshness("tab", "verified", { verifiedRevision: "rev-2" });
  });
  expect(host.querySelector('[aria-label^="Notation.Transposition"]')).toBeNull();

  // 5. Restoring rev-1 brings it back, and removing switcher or leaving file-backed tab hides it.
  await act(async () => {
    setFileFreshness("tab", "verified", { verifiedRevision: "rev-1" });
  });
  expect(
    host.querySelector('[aria-label="Notation.TranspositionInChapter(Italian Base)"]'),
  ).not.toBeNull();

  // Remount with a fresh cell root when changing mocked non-reactive provider values.
  const remountMove = async (node: TreeNode) => {
    await act(async () => {
      root.render(null);
    });
    await renderMove(node);
  };

  mocks.switchChapter = null;
  mocks.followTransposition = null;
  await remountMove(targetMove);
  expect(host.querySelector('[aria-label^="Notation.Transposition"]')).toBeNull();

  mocks.switchChapter = switchChapter;
  mocks.followTransposition = followTransposition;
  mocks.tabs = [{ value: "tab", name: "Play", type: "play", gameOrigin: { kind: "none" } }];
  await remountMove(targetMove);
  expect(host.querySelector('[aria-label^="Notation.Transposition"]')).toBeNull();
});

test("O3: shared opening moves across chapters stay unmarked while different move orders mark, and stale-root clicks do not switch", async () => {
  const fileHandle = { id: { id: "shared-opening-file" }, kind: "fileWorkspace" } as const;
  const fileTab: FileBackedTab = {
    value: "tab",
    name: "Shared vs Detour",
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: 1,
      file: {
        type: "file",
        handle: fileHandle,
        name: "shared.pgn",
        numGames: 2,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
      },
    },
  };
  const ch0 = '[White "Italian Base"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 *';
  const ch1 = '[White "Main Plus Detour"]\n\n1. e4 e5 2. Nf3 Nc6 *';
  mocks.countPgnGames.mockResolvedValue(2);
  mocks.readGames.mockResolvedValue([
    { pgn: ch0, stamp: "s0", revision: "rev-shared", present: true, omission: null, linked: null },
    { pgn: ch1, stamp: "s1", revision: "rev-shared", present: true, omission: null, linked: null },
  ]);

  const { finished } = requestFilePositionIndex(fileTab.gameOrigin.file, "rev-shared");
  expect(await finished).toBe("built");

  const { parsePGN } = await import("@/utils/chess");
  const parsedCh1 = await parsePGN(ch1);

  const store = createTreeStore();
  store.setState({ ...store.getState(), root: parsedCh1.root });
  const nodeIndex = createNotationNodeIndex(parsedCh1.root);
  const sharedMove = store.getState().getNode([0, 0, 0, 0])!; // 1.e4 e5 2.Nf3 Nc6 (same move order as ch0)
  const switchChapter = vi.fn().mockResolvedValue(undefined);
  const followTransposition = vi.fn().mockResolvedValue(undefined);
  mocks.tabs = [fileTab];
  mocks.switchChapter = switchChapter;
  mocks.followTransposition = followTransposition;
  setFileFreshness("tab", "verified", { verifiedRevision: "rev-shared" });

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={sharedMove}
            nodeIndex={nodeIndex}
            root={parsedCh1.root}
            halfMoves={sharedMove.halfMoves}
            move={sharedMove.san}
            fen={sharedMove.fen}
            comment=""
            annotations={[]}
            showComments={false}
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });
  expect(host.querySelector('[aria-label^="Notation.Transposition"]')).toBeNull();

  // Different move order in chapter 1 keeps its marker, and clicking after store root change is ignored.
  const detourHandle = { id: { id: "detour-opening-file" }, kind: "fileWorkspace" } as const;
  const detourTab: FileBackedTab = {
    ...fileTab,
    gameOrigin: {
      kind: "file",
      gameNumber: 1,
      file: {
        type: "file",
        handle: detourHandle,
        name: "detour.pgn",
        numGames: 2,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
      },
    },
  };
  const detourCh1 = '[White "Detour"]\n\n1. Nf3 Nc6 2. e4 e5 *';
  mocks.readGames.mockResolvedValue([
    { pgn: ch0, stamp: "s0", revision: "rev-detour", present: true, omission: null, linked: null },
    {
      pgn: detourCh1,
      stamp: "s1",
      revision: "rev-detour",
      present: true,
      omission: null,
      linked: null,
    },
  ]);
  const { finished: detourFinished } = requestFilePositionIndex(
    detourTab.gameOrigin.file,
    "rev-detour",
  );
  expect(await detourFinished).toBe("built");

  const parsedDetour = await parsePGN(detourCh1);
  store.setState({ ...store.getState(), root: parsedDetour.root });
  const detourMove = store.getState().getNode([0, 0, 0, 0])!;
  mocks.tabs = [detourTab];

  await act(async () => {
    setFileFreshness("tab", "verified", { verifiedRevision: "rev-detour" });
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={detourMove}
            nodeIndex={createNotationNodeIndex(parsedDetour.root)}
            root={parsedDetour.root}
            halfMoves={detourMove.halfMoves}
            move={detourMove.san}
            fen={detourMove.fen}
            comment=""
            annotations={[]}
            showComments={false}
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  const marker = host.querySelector<HTMLButtonElement>(
    '[aria-label="Notation.TranspositionInChapter(Italian Base)"]',
  );
  expect(marker).not.toBeNull();

  // Clicking the marker after the store's root changed must not switch chapters.
  store.setState({ ...store.getState(), root: defaultTree().root });
  await act(async () => {
    marker!.click();
  });
  expect(followTransposition).not.toHaveBeenCalled();
});

test("O3: cell mounted before index build completes shows the file-wide marker once the build finishes without remount", async () => {
  const fileHandle = { id: { id: "pending-index-file" }, kind: "fileWorkspace" } as const;
  const fileTab: FileBackedTab = {
    value: "tab",
    name: "King Knight Detour",
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: 1,
      file: {
        type: "file",
        handle: fileHandle,
        name: "pending.pgn",
        numGames: 2,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
      },
    },
  };
  const ch0 = '[White "Italian Base"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 *';
  const ch1 = '[White "King Knight Detour"]\n\n1. Nf3 Nc6 2. e4 e5 *';

  let resolveReadGames!: (value: unknown) => void;
  mocks.countPgnGames.mockResolvedValue(2);
  mocks.readGames.mockReturnValue(
    new Promise((resolve) => {
      resolveReadGames = resolve;
    }),
  );

  const { parsePGN } = await import("@/utils/chess");
  const parsedCh1 = await parsePGN(ch1);
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: parsedCh1.root });
  const targetMove = store.getState().getNode([0, 0, 0, 0])!;
  const nodeIndex = createNotationNodeIndex(parsedCh1.root);

  mocks.tabs = [fileTab];
  mocks.switchChapter = vi.fn().mockResolvedValue(undefined);
  setFileFreshness("tab", "verified", { verifiedRevision: "rev-pending" });

  const { finished } = requestFilePositionIndex(fileTab.gameOrigin.file, "rev-pending");

  await act(async () => {
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={targetMove}
            nodeIndex={nodeIndex}
            root={parsedCh1.root}
            halfMoves={targetMove.halfMoves}
            move={targetMove.san}
            fen={targetMove.fen}
            comment=""
            annotations={[]}
            showComments={false}
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });

  expect(host.querySelector('[aria-label^="Notation.Transposition"]')).toBeNull();

  await act(async () => {
    resolveReadGames([
      {
        pgn: ch0,
        stamp: "s0",
        revision: "rev-pending",
        present: true,
        omission: null,
        linked: null,
      },
      {
        pgn: ch1,
        stamp: "s1",
        revision: "rev-pending",
        present: true,
        omission: null,
        linked: null,
      },
    ]);
    expect(await finished).toBe("built");
  });

  expect(
    host.querySelector('[aria-label="Notation.TranspositionInChapter(Italian Base)"]'),
  ).not.toBeNull();
});

test("forwards unsure to MoveCell (including inside OpenMoveMenu) and re-renders when only unsure changes", async () => {
  const tree = defaultTree();
  const e4 = createNode({
    fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  tree.root.children.push(e4);
  const store = createTreeStore(undefined, tree);
  const rootNode = store.getState().root;
  const nodeIndex = createNotationNodeIndex(rootNode);
  const annotations: never[] = [];

  moveCell.useReal = true;
  try {
    const renderWith = (unsure: boolean) =>
      act(async () => {
        root.render(
          <TreeStateContext.Provider value={store}>
            <WorkspaceTabScope tabId="tab">
              <CompleteMoveCell
                node={e4}
                nodeIndex={nodeIndex}
                root={rootNode}
                halfMoves={e4.halfMoves}
                move={e4.san}
                fen={e4.fen}
                comment=""
                annotations={annotations}
                showComments={false}
                unsure={unsure}
              />
            </WorkspaceTabScope>
          </TreeStateContext.Provider>,
        );
      });

    await renderWith(false);
    expect(host.querySelector("button")?.hasAttribute("data-notation-unsure")).toBe(false);

    // Changing only `unsure` must bypass memoization and mark the cell.
    await renderWith(true);
    const button = host.querySelector("button")!;
    expect(button.getAttribute("data-notation-unsure")).toBe("true");

    // Opening the context menu mounts OpenMoveMenu, which must also forward `unsure`.
    await act(async () => {
      button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('button[data-notation-unsure="true"]')).not.toBeNull();

    await renderWith(false);
    expect(host.querySelector('button[data-notation-unsure="true"]')).toBeNull();
  } finally {
    moveCell.useReal = false;
  }
});

test("G4 move context menu offers Add takeaway only on mainline moves of an analysis board and leaves tree untouched", async () => {
  const blackAt15 = "r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 b - - 3 15";
  const tree = buildLessonAnalysisTree({
    positionFen: blackAt15,
    orientation: "black",
    lineSan: ["Bd7", "a3"],
  })!;
  const sideMove = createNode({
    fen: "r1bq1rk1/pp2bppp/2n1pn2/3p4/2pP4/2PBPN2/PP1N1PPP/R1BQ1RK1 w - - 0 16",
    move: parseUci("c5c4")!,
    san: "c4",
    halfMoves: tree.root.halfMoves + 1,
  });
  tree.root.children.push(sideMove);
  const store = createTreeStore();
  store.setState({ root: tree.root, headers: tree.headers, dirty: false });

  const treeRoot = store.getState().root;
  const firstMain = treeRoot.children[0];
  const secondMain = firstMain.children[0];
  const index = createNotationNodeIndex(treeRoot);

  const renderCells = async (scope: "workspace" | "preview", tabType?: string) => {
    tab.type = tabType;
    const Scope = scope === "workspace" ? WorkspaceTabScope : EphemeralTabScope;
    const cell = (node: TreeNode) => (
      <CompleteMoveCell
        node={node}
        nodeIndex={index}
        root={treeRoot}
        halfMoves={node.halfMoves}
        move={node.san}
        fen={node.fen}
        comment=""
        annotations={[]}
        showComments={false}
        isStart={false}
        isCurrentVariation={false}
      />
    );
    await act(async () => {
      root.render(
        <TreeStateContext.Provider value={store}>
          <Scope tabId="tab">
            {cell(firstMain)}
            {cell(secondMain)}
            {cell(sideMove)}
          </Scope>
        </TreeStateContext.Provider>,
      );
    });
  };

  const openMenuOn = async (san: string) => {
    const button = host.querySelector<HTMLButtonElement>(`[data-move="${san}"]`)!;
    await act(async () => {
      button.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
  };
  const menuLabels = () =>
    [...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]')].map(
      (b) => b.textContent,
    );

  // 1. Analysis board: mainline moves have "Add takeaway"; side-line move does not.
  await renderCells("workspace", "analysis");

  // First mainline move (15... Bd7): anchored request carrying path [0], moveSan and beforeFen.
  await openMenuOn("Bd7");
  expect(menuLabels()).toContain("Coach.Notebook.GameNote.AddTakeaway");
  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]')]
      .find((b) => b.textContent === "Coach.Notebook.GameNote.AddTakeaway")!
      .click();
  });
  expect(setGameNoteRequest).toHaveBeenCalledTimes(1);
  expect(setGameNoteRequest.mock.calls[0][0]).toEqual({
    id: expect.any(String),
    takeaway: {
      path: [0],
      moveSan: "Bd7",
      beforeFen: treeRoot.fen,
    },
  });
  expect(store.getState().root).toBe(treeRoot);
  expect(store.getState().dirty).toBe(false);

  // Second mainline move (16. a3): anchored request carrying path [0, 0], moveSan and beforeFen.
  await openMenuOn("a3");
  await act(async () => {
    [...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]')]
      .find((b) => b.textContent === "Coach.Notebook.GameNote.AddTakeaway")!
      .click();
  });
  expect(setGameNoteRequest).toHaveBeenCalledTimes(2);
  expect(setGameNoteRequest.mock.calls[1][0]).toEqual({
    id: expect.any(String),
    takeaway: {
      path: [0, 0],
      moveSan: "a3",
      beforeFen: treeRoot.children[0].fen,
    },
  });
  expect(store.getState().dirty).toBe(false);

  // Side-line move (15... c4): no "Add takeaway".
  await openMenuOn("c4");
  expect(menuLabels()).not.toContain("Coach.Notebook.GameNote.AddTakeaway");
  await openMenuOn("c4"); // close

  // 2. Non-analysis boards (play, puzzles, preview): no "Add takeaway" even on mainline moves.
  for (const [scope, type] of [
    ["workspace", "play"],
    ["workspace", "puzzles"],
    ["preview", undefined],
  ] as const) {
    await renderCells(scope, type);
    await openMenuOn("Bd7");
    expect(menuLabels()).not.toContain("Coach.Notebook.GameNote.AddTakeaway");
    await openMenuOn("Bd7");
  }
});

describe("recorded clock times", () => {
  async function renderClockCell(options: {
    clock?: number;
    tableLayout?: boolean;
    scoreText?: string;
  }) {
    moveCell.useReal = true;
    const tree = defaultTree();
    const node = createNode({
      fen: "after-e4 b - - 0 1",
      move: parseUci("e2e4")!,
      san: "e4",
      halfMoves: 1,
    });
    if (options.clock !== undefined) node.clock = options.clock;
    tree.root.children = [node];
    const store = createTreeStore();
    store.setState({ root: tree.root });
    const nodeIndex = createNotationNodeIndex(tree.root);
    const annotations: [] = [];
    const render = () =>
      act(async () =>
        root.render(
          <TreeStateContext.Provider value={store}>
            <WorkspaceTabScope tabId="tab">
              <CompleteMoveCell
                node={node}
                nodeIndex={nodeIndex}
                root={tree.root}
                halfMoves={1}
                move="e4"
                fen={node.fen}
                comment=""
                annotations={annotations}
                showComments={false}
                isStart={false}
                isCurrentVariation={false}
                tableLayout={options.tableLayout}
                scoreText={options.scoreText}
              />
            </WorkspaceTabScope>
          </TreeStateContext.Provider>,
        ),
      );
    await render();
    return render;
  }

  const clockTime = () => host.querySelector<HTMLElement>("[data-notation-clock]");
  const moveButton = () => {
    const button = [...host.querySelectorAll("button")].find((el) =>
      el.textContent?.includes("e4"),
    );
    if (!button) throw new Error("move button not rendered");
    return button;
  };

  test("shows a recorded clock after the move, outside the move button", async () => {
    await renderClockCell({ clock: 5340 });
    expect(clockTime()?.textContent).toBe("1:29:00");
    expect(clockTime()?.getAttribute("aria-label")).toBe("Notation.ClockTime: 1:29:00");
    expect(moveButton().contains(clockTime())).toBe(false);
    expect(moveButton().textContent).toBe("e4");
  });

  test("keeps the clock outside the button in table layout, beside the score", async () => {
    await renderClockCell({ clock: 5340, tableLayout: true, scoreText: "+0.3" });
    expect(clockTime()?.textContent).toBe("1:29:00");
    expect(moveButton().contains(clockTime())).toBe(false);
    expect(moveButton().textContent).toContain("+0.3");
    expect(clockTime()?.parentElement).toBe(moveButton().parentElement);
    expect(clockTime()?.parentElement?.classList.contains(styles.tableMove)).toBe(true);
    expect(clockTime()?.parentElement?.classList.contains(styles.inlineMove)).toBe(false);
  });

  test("shows a recorded flag fall (0 seconds) like the board clock", async () => {
    await renderClockCell({ clock: 0 });
    expect(clockTime()?.textContent).toBe("00:00.0");
  });

  test("shows nothing for a move without a clock or with a corrupt one", async () => {
    await renderClockCell({});
    expect(clockTime()).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderClockCell({ clock: Number.NaN });
    expect(clockTime()).toBeNull();
    await act(async () => root.unmount());
    root = createRoot(host);
    await renderClockCell({ clock: -5 });
    expect(clockTime()).toBeNull();
  });

  test("follows the View-menu switch on a memoised cell with unchanged props", async () => {
    const render = await renderClockCell({ clock: 5340 });
    expect(clockTime()).not.toBeNull();
    await act(async () => mocks.clockTimes.set(false));
    await render();
    // The memo comparator ignores the switch; the cell reads it itself and re-renders on change.
    expect(clockTime()).toBeNull();
  });
});

test("a hidden comment shows as a marker whose tooltip holds it and whose click goes to the move (row 74)", async () => {
  const tree = defaultTree();
  const e4 = createNode({
    fen: "after-e4 b - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  e4.comment = "Centre";
  tree.root.children = [e4];
  const store = createTreeStore(undefined, tree);
  const nodeIndex = createNotationNodeIndex(store.getState().root);
  const render = (hiddenComment: string | undefined) =>
    act(async () =>
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="tab">
            <CompleteMoveCell
              node={e4}
              nodeIndex={nodeIndex}
              root={store.getState().root}
              halfMoves={1}
              move="e4"
              fen={e4.fen}
              comment=""
              annotations={[]}
              showComments
              hiddenComment={hiddenComment}
            />
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      ),
    );
  moveCell.useReal = true;
  try {
    await render("Centre");
    const marker = host.querySelector<HTMLButtonElement>("[data-notation-hidden-comment]");
    expect(marker?.getAttribute("aria-label")).toBe("Notation.HiddenComment");
    expect(host.textContent).not.toContain("Centre");
    expect(store.getState().position).toEqual([]);
    await act(async () => marker!.click());
    expect(store.getState().position).toEqual([0]);

    // The memoised cell follows the prop: no marker once the comment shows.
    await render(undefined);
    expect(host.querySelector("[data-notation-hidden-comment]")).toBeNull();
  } finally {
    moveCell.useReal = false;
  }
});

test("the repertoire view's move menu names, renames and removes names and shows lines from a move", async () => {
  const tree = defaultTree();
  const named = createNode({
    fen: "named b - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  named.positionName = "King's pawn";
  const plain = createNode({
    fen: "plain b - - 0 1",
    move: parseUci("d2d4")!,
    san: "d4",
    halfMoves: 1,
  });
  named.children.push(
    createNode({ fen: "reply w - - 0 2", move: parseUci("e7e5")!, san: "e5", halfMoves: 2 }),
  );
  tree.root.children.push(named, plain);
  const store = createTreeStore(undefined, tree);
  const actions = { focusAt: vi.fn(), editName: vi.fn(), trainFrom: vi.fn() };

  moveCell.useReal = true;
  try {
    const render = (repertoireView: boolean, view: RepertoireNotationActions = actions) =>
      act(async () => {
        const rootNode = store.getState().root;
        const nodeIndex = createNotationNodeIndex(rootNode);
        const cells = rootNode.children.map((node) => (
          <CompleteMoveCell
            key={node.fen}
            node={node}
            nodeIndex={nodeIndex}
            root={rootNode}
            halfMoves={node.halfMoves}
            move={node.san}
            fen={node.fen}
            comment=""
            annotations={[]}
            showComments={false}
            positionName={node.positionName}
          />
        ));
        root.render(
          <TreeStateContext.Provider value={store}>
            <WorkspaceTabScope tabId="tab">
              <RepertoireNotationContext.Provider value={repertoireView ? view : null}>
                {cells}
              </RepertoireNotationContext.Provider>
            </WorkspaceTabScope>
          </TreeStateContext.Provider>,
        );
      });
    const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button[class]")];
    const openMenu = (index: number) =>
      act(async () => {
        buttons()[index].dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
      });
    const items = () =>
      [...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]')].map(
        (item) => item.textContent,
      );
    const click = (label: string) =>
      act(async () =>
        [...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]')]
          .find((item) => item.textContent === label)!
          .click(),
      );

    await render(true);
    // The name shows beside the move, outside the move button.
    const label = host.querySelector("[data-notation-position-name]");
    expect(label?.textContent).toBe("King's pawn");
    expect(buttons()[0].contains(label)).toBe(false);

    await openMenu(1);
    expect(items()).toEqual(
      expect.arrayContaining(["Notation.Focus.ShowLinesFromHere", "Notation.Name.NamePosition"]),
    );
    expect(items()).not.toContain("Notation.Name.Rename");
    // Nothing follows this move, so there is nothing to train from it.
    expect(items()).not.toContain("Notation.TrainFromHere");
    await click("Notation.Name.NamePosition");
    expect(actions.editName).toHaveBeenCalledWith([1]);

    await openMenu(0);
    await click("Notation.TrainFromHere");
    expect(actions.trainFrom).toHaveBeenCalledWith([0]);

    await openMenu(0);
    expect(items()).toEqual(
      expect.arrayContaining(["Notation.Name.Rename", "Notation.Name.Remove"]),
    );
    expect(items()).not.toContain("Notation.Name.NamePosition");
    await click("Notation.Focus.ShowLinesFromHere");
    expect(actions.focusAt).toHaveBeenCalledWith([0]);
    await openMenu(0);
    await click("Notation.Name.Remove");
    expect(store.getState().root.children[0].positionName).toBeUndefined();

    // The pause stands right below "Train from here"; a paused move offers only to resume.
    await render(true);
    await openMenu(0);
    const active = items();
    expect(active.indexOf("Notation.PauseFromHere")).toBe(
      active.indexOf("Notation.TrainFromHere") + 1,
    );
    expect(active).not.toContain("Files.TrainingPause.Resume");
    expect(host.querySelector("[data-notation-training-paused]")).toBeNull();
    await click("Notation.PauseFromHere");
    expect(store.getState().root.children[0].trainingPaused).toBe(true);
    await render(true);
    expect(host.querySelectorAll("[data-notation-training-paused]")).toHaveLength(1);
    expect(buttons().map((button) => button.dataset.notationPaused)).toEqual(["true", undefined]);
    await openMenu(0);
    expect(items()).toContain("Files.TrainingPause.Resume");
    expect(items()).not.toContain("Notation.PauseFromHere");
    expect(items()).not.toContain("Notation.TrainFromHere");

    // A repertoire without a stored file is not trained: nothing to lift, so nothing looks paused.
    await render(true, { focusAt: actions.focusAt, editName: actions.editName });
    expect(host.querySelector("[data-notation-training-paused]")).toBeNull();
    expect(buttons()[0].dataset.notationPaused).toBeUndefined();

    // Outside the repertoire view the menu offers none of these, and nothing looks paused.
    await render(false);
    expect(host.querySelector("[data-notation-training-paused]")).toBeNull();
    expect(buttons()[0].dataset.notationPaused).toBeUndefined();
    await openMenu(1);
    expect(items()).not.toContain("Notation.Focus.ShowLinesFromHere");
    expect(items()).not.toContain("Notation.Name.NamePosition");
    expect(items()).not.toContain("Notation.PauseFromHere");
  } finally {
    moveCell.useReal = false;
  }
});

// Every own reply counts in practice, so a second one needs no step to keep it and no review.
test("the repertoire view offers no keep or review step for a second own reply", async () => {
  // White's repertoire: 1. e4 e5, then 2. Nf3 (the card's answer) and 2. Bc4.
  const tree = defaultTree();
  const node = (fen: string, san: string, halfMoves: number) =>
    createNode({ fen, move: parseUci("e2e4")!, san, halfMoves });
  const e4 = node("after-e4 b - - 0 1", "e4", 1);
  const e5 = node("after-e5 w - - 0 2", "e5", 2);
  const nf3 = node("after-nf3 b - - 0 2", "Nf3", 3);
  const bc4 = node("after-bc4 b - - 0 2", "Bc4", 3);
  e5.children = [nf3, bc4];
  e4.children = [e5];
  tree.root.children = [e4];
  const store = createTreeStore(undefined, tree);
  const actions = { focusAt: vi.fn(), editName: vi.fn() };

  moveCell.useReal = true;
  try {
    const render = () =>
      act(async () => {
        const rootNode = store.getState().root;
        const nodeIndex = createNotationNodeIndex(rootNode);
        root.render(
          <TreeStateContext.Provider value={store}>
            <WorkspaceTabScope tabId="tab">
              <RepertoireNotationContext.Provider value={actions}>
                {getNodeAtPath(rootNode, [0, 0]).children.map((node) => (
                  <CompleteMoveCell
                    key={node.fen}
                    node={node}
                    nodeIndex={nodeIndex}
                    root={rootNode}
                    halfMoves={node.halfMoves}
                    move={node.san}
                    fen={node.fen}
                    comment=""
                    annotations={[]}
                    showComments={false}
                  />
                ))}
              </RepertoireNotationContext.Provider>
            </WorkspaceTabScope>
          </TreeStateContext.Provider>,
        );
      });
    const buttons = () => [...host.querySelectorAll<HTMLButtonElement>("button[class]")];
    const openMenu = (index: number) =>
      act(async () => {
        buttons()[index].dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
      });
    const closeMenu = openMenu;
    const items = () =>
      [...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]')].map(
        (item) => item.textContent,
      );
    await render();
    for (const index of [0, 1]) {
      await openMenu(index);
      expect(items()).toContain("Notation.Focus.ShowLinesFromHere");
      expect(items()).not.toEqual(expect.arrayContaining([expect.stringMatching(/Keep|Review/)]));
      await closeMenu(index);
    }
  } finally {
    moveCell.useReal = false;
  }
});

test("the Coach's comment follows the player's in its own look, and a Coach variation carries an icon", async () => {
  const tree = defaultTree();
  const main = createNode({
    fen: "main b - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  main.comment = "My plan.";
  main.coachComment = "The centre holds.";
  const line = createNode({
    fen: "line b - - 0 1",
    move: parseUci("d2d4")!,
    san: "d4",
    halfMoves: 1,
  });
  line.coachLine = true;
  tree.root.children.push(main, line);
  const store = createTreeStore(undefined, tree);
  const render = (showComments: boolean) =>
    act(async () => {
      const rootNode = store.getState().root;
      const nodeIndex = createNotationNodeIndex(rootNode);
      root.render(
        <TreeStateContext.Provider value={store}>
          <WorkspaceTabScope tabId="tab">
            {rootNode.children.map((node) => (
              <CompleteMoveCell
                key={node.fen}
                node={node}
                nodeIndex={nodeIndex}
                root={rootNode}
                halfMoves={node.halfMoves}
                move={node.san}
                fen={node.fen}
                comment={node.comment}
                coachComment={node.coachComment}
                annotations={[]}
                showComments={showComments}
              />
            ))}
          </WorkspaceTabScope>
        </TreeStateContext.Provider>,
      );
    });

  await render(true);
  const coach = host.querySelector("[data-notation-coach-comment]");
  expect(coach?.textContent).toBe("The centre holds.");
  // The player's comment comes first and stays the player's own.
  expect(host.textContent!.indexOf("My plan.")).toBeLessThan(
    host.textContent!.indexOf("The centre holds."),
  );
  const tags = host.querySelectorAll("[data-notation-coach-line]");
  expect(tags).toHaveLength(1);
  // A small icon, named for assistive technology, instead of a word.
  expect(tags[0].textContent).toBe("");
  expect(tags[0].getAttribute("aria-label")).toBe("Notation.CoachLineHint");

  await render(false);
  expect(host.querySelector("[data-notation-coach-comment]")).toBeNull();

  // In table view a comment row shows it, never the cell.
  await act(async () => {
    const rootNode = store.getState().root;
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={main}
            nodeIndex={createNotationNodeIndex(rootNode)}
            root={rootNode}
            halfMoves={main.halfMoves}
            move={main.san}
            fen={main.fen}
            comment=""
            coachComment={main.coachComment}
            annotations={[]}
            showComments
            tableLayout
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });
  expect(host.querySelector("[data-notation-coach-comment]")).toBeNull();
});

test("in Read the move menu replaces ShowLinesFromHere with EditLinesFromHere, disables tree edits with the reason, and enables them in Edit", async () => {
  const tree = defaultTree();
  const e4 = createNode({
    fen: "after-e4 b - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  tree.root.children = [e4];
  const store = createTreeStore(undefined, tree);
  store.getState().setEditMode("read");
  const actions = { focusAt: vi.fn(), editName: vi.fn() };

  moveCell.useReal = true;
  try {
    const render = () =>
      act(async () => {
        const rootNode = store.getState().root;
        root.render(
          <TreeStateContext.Provider value={store}>
            <WorkspaceTabScope tabId="tab">
              <RepertoireNotationContext.Provider value={actions}>
                <CompleteMoveCell
                  node={e4}
                  nodeIndex={createNotationNodeIndex(rootNode)}
                  root={rootNode}
                  halfMoves={e4.halfMoves}
                  move={e4.san}
                  fen={e4.fen}
                  comment=""
                  annotations={[]}
                  showComments={false}
                />
              </RepertoireNotationContext.Provider>
            </WorkspaceTabScope>
          </TreeStateContext.Provider>,
        );
      });
    const openMenu = () =>
      act(async () => {
        host
          .querySelector<HTMLButtonElement>("button[class]")!
          .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
      });
    const menuItems = () => [
      ...host.querySelectorAll<HTMLButtonElement>('[data-menu-item="true"]'),
    ];
    const findItem = (label: string) => menuItems().find((item) => item.textContent === label);

    await render();
    await openMenu();

    expect(findItem("Repertoire.Mode.EditLinesFromHere")).toBeDefined();
    expect(findItem("Notation.Focus.ShowLinesFromHere")).toBeUndefined();
    for (const label of [
      "Menu.PromoteVariation",
      "Menu.PromoteToMainLine",
      "Notation.AddDiagram",
      "Notation.MarkGameEndHere",
      "Menu.MarkAsStart",
    ]) {
      const item = findItem(label);
      expect(item).toBeDefined();
      expect(item!.disabled).toBe(true);
      expect(item!.dataset.tooltip).toBe("Repertoire.Mode.SwitchToEdit");
      expect(item!.getAttribute("aria-description")).toBe("Repertoire.Mode.SwitchToEdit");
    }
    expect(host.querySelector("[data-read-reason]")?.textContent).toBe(
      "Repertoire.Mode.SwitchToEdit",
    );

    await act(async () => {
      findItem("Repertoire.Mode.EditLinesFromHere")!.click();
    });
    expect(store.getState().editMode).toBe("edit");
    expect(actions.focusAt).toHaveBeenCalledExactlyOnceWith([0]);

    await openMenu();
    expect(findItem("Notation.Focus.ShowLinesFromHere")).toBeDefined();
    expect(findItem("Repertoire.Mode.EditLinesFromHere")).toBeUndefined();
    expect(host.querySelector("[data-read-reason]")).toBeNull();
    for (const label of [
      "Menu.PromoteVariation",
      "Menu.PromoteToMainLine",
      "Notation.AddDiagram",
      "Notation.MarkGameEndHere",
      "Menu.MarkAsStart",
    ]) {
      const item = findItem(label);
      expect(item).toBeDefined();
      expect(item!.disabled).toBe(false);
    }
  } finally {
    moveCell.useReal = false;
  }
});

test("a position in several games: the marker lists them and each row opens its own game", async () => {
  const fileTab: FileBackedTab = {
    value: "tab",
    name: "Game 2",
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: 1,
      file: {
        type: "file",
        handle: { id: { id: "games-file" }, kind: "fileWorkspace" },
        name: "games.pgn",
        numGames: 4,
        metadata: { type: "game", tags: [] },
        lastModified: 1,
      },
    },
  };
  mocks.repertoireTab = false;
  const own = '[White "Open"]\n\n1. Nf3 Nc6 2. e4 e5 (2... d6) (2... e6) *';
  const pgns = [
    '[White "Same"]\n\n1. Nf3 Nc6 2. e4 e5 3. Bb5 *',
    own,
    '[White "Italian"]\n[Date "2024.05.??"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 1-0',
    '[White "Scotch"]\n\n1. e4 Nc6 2. Nf3 e5 3. d4 *',
  ];
  mocks.countPgnGames.mockResolvedValue(pgns.length);
  mocks.readGames.mockResolvedValue(
    pgns.map((pgn, i) => ({
      pgn,
      stamp: `s${i}`,
      revision: "rev-1",
      present: true,
      omission: null,
      linked: null,
    })),
  );
  expect(await requestFilePositionIndex(fileTab.gameOrigin.file, "rev-1").finished).toBe("built");
  const tree = await (await import("@/utils/chess")).parsePGN(own);
  const store = createTreeStore();
  store.setState({ ...store.getState(), root: tree.root });
  const followTransposition = vi.fn().mockResolvedValue(undefined);
  mocks.tabs = [fileTab];
  mocks.switchChapter = vi.fn();
  mocks.followTransposition = followTransposition;
  setFileFreshness("tab", "verified", { verifiedRevision: "rev-1" });
  const node = store.getState().getNode([0, 0, 0, 0])!;
  const renderCell = () =>
    root.render(
      <TreeStateContext.Provider value={store}>
        <WorkspaceTabScope tabId="tab">
          <CompleteMoveCell
            node={node}
            nodeIndex={createNotationNodeIndex(tree.root)}
            root={tree.root}
            halfMoves={node.halfMoves}
            move={node.san}
            fen={node.fen}
            comment=""
            annotations={[]}
            showComments={false}
          />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  await act(async () => renderCell());

  expect(host.querySelector('[aria-label="Notation.PositionGames"]')).not.toBeNull();
  const rows = [...host.querySelectorAll<HTMLButtonElement>("[data-menu-item]")];
  expect(rows).toHaveLength(3);
  expect(rows[0].textContent).toContain("Italian");
  expect(rows[0].textContent).toContain("2024.05 · 1-0");
  expect(rows[1].textContent).toContain("Scotch");
  expect(rows[2].textContent).toContain("Same");
  await act(async () => rows[1].click());
  expect(followTransposition).toHaveBeenCalledExactlyOnceWith(3, {
    path: [0, 0, 0, 0],
    boardState: getBoardState(node.fen),
  });

  // A tree replaced since the menu was drawn is not left through a stale row.
  await act(async () => {
    store.setState({ ...store.getState(), root: { ...tree.root } });
  });
  await act(async () => rows[0].click());
  expect(followTransposition).toHaveBeenCalledTimes(1);

  // In a repertoire the marker speaks of chapters.
  mocks.repertoireTab = true;
  await act(async () => root.render(null));
  await act(async () => renderCell());
  expect(host.querySelector('[aria-label="Notation.PositionGames_chapter"]')).not.toBeNull();
});
