import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, test, vi } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import { activeTabAtom, tabFamily, tabsAtom } from "@/state/atoms";
import { buildDocument } from "@/state/repertoireDocument";
import { createTreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { Tab } from "@/utils/tabs";
import type { ReadyDocument } from "./fileDeckSources";
import type { OpeningsRunFile, TrainOpeningsLaunch } from "./startOpeningsRun";
import { useTrainFromHere } from "./useTrainFromHere";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const run = vi.hoisted(() => ({ start: vi.fn(), launch: null as unknown }));
vi.mock("./useOpeningsRun", () => ({
  useOpeningsRun: (launch: unknown) => {
    run.launch = launch;
    return { start: run.start };
  },
}));

const file: FileMetadata = {
  type: "file",
  handle: { kind: "fileWorkspace", id: { id: "dutch" } },
  name: "Dutch",
  numGames: 3,
  lastModified: 0,
  metadata: { type: "repertoire", tags: [] },
};

const chapterTab: Tab = {
  value: "board",
  name: "Dutch",
  type: "analysis",
  gameOrigin: { kind: "file", file, gameNumber: 2 },
};

beforeEach(() => run.start.mockReset());

async function trainFromIn(tab: Tab, start?: number[]) {
  const store = createStore();
  store.set(tabsAtom, [tab]);
  store.set(activeTabAtom, tab.value);
  const tree = createTreeStore();
  tree.getState().makeMoves({ payload: ["d4", "f5", "g3", "Nf6"] });
  tree.getState().setHeaders({ ...tree.getState().headers, orientation: "black", start });
  let trainFrom: ReturnType<typeof useTrainFromHere>;
  function Probe() {
    trainFrom = useTrainFromHere(tree);
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () =>
    root.render(
      <Provider store={store}>
        <WorkspaceTabScope tabId={tab.value}>
          <Probe />
        </WorkspaceTabScope>
      </Provider>,
    ),
  );
  return { store, trainFrom, unmount: () => act(async () => root.unmount()) };
}

test("trains the cards from the move on in the chapter's own tab, with Practice shown", async () => {
  const { store, trainFrom, unmount } = await trainFromIn(chapterTab);
  trainFrom!([0, 0, 0]);
  const [files] = run.start.mock.calls[0] as [OpeningsRunFile[]];
  expect(files[0]).toMatchObject({ key: fileWorkspaceKey(file.handle), metadata: file });
  const parts = files[0].picked!("file", buildDocument("r1", [], null) as ReadyDocument, [])!;
  // After 2.g3 Black answers 2...Nf6; 1...f5 lies before the move.
  expect(parts.map(({ game, positions }) => [game, positions.map((card) => card.answer)])).toEqual([
    [2, ["Nf6"]],
  ]);
  const launch = run.launch as Extract<TrainOpeningsLaunch, { kind: "fromBoard" }>;
  expect(launch.kind).toBe("fromBoard");
  launch.prepare();
  expect(store.get(tabFamily("board"))).toBe("practice");
  await unmount();
});

test("a tree tab trains in the tree, from its Start on", async () => {
  const { trainFrom, unmount } = await trainFromIn(
    { ...chapterTab, gameOrigin: { kind: "repertoireTree", file } },
    [0, 0],
  );
  trainFrom!([0]);
  const [files] = run.start.mock.calls[0] as [OpeningsRunFile[]];
  const [part] = files[0].picked!("file", buildDocument("r1", [], null) as ReadyDocument, [])!;
  expect(part.game).toBe("tree");
  // The Start stands after 1.d4 f5, so 1...f5 itself is not asked.
  expect(part.positions.map((card) => card.answer)).toEqual(["Nf6"]);
  await unmount();
});

test("is not offered without a repertoire file", async () => {
  const game: Tab = {
    ...chapterTab,
    gameOrigin: {
      kind: "file",
      gameNumber: 0,
      file: { ...file, metadata: { type: "game", tags: [] } },
    },
  };
  const { trainFrom, unmount } = await trainFromIn(game);
  expect(trainFrom).toBeUndefined();
  await unmount();
});
