import { act, Suspense } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getDefaultStore } from "jotai";
import { MantineProvider } from "@mantine/core";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { activeTabAtom, gameStateFamily, tabsAtom } from "@/state/atoms";
import { getFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import { getUnsavedScoresheetPhotos, setUnsavedScoresheetPhotos } from "@/state/scoresheetPhotos";
import { tabStorage } from "@/state/store/tabStorage";
import type { Tab } from "@/state/workspaceTypes";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { defaultTree } from "@/utils/treeReducer";

// The real workspace, tree storage, freshness and gates: only the board, the next tab's page and
// the native side are stand-ins.
const fixtures = vi.hoisted(() => ({ nextReady: false, nextPage: Promise.withResolvers<void>() }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: "/", href: "/" } }),
}));
vi.mock("@/platform/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/native")>()),
  platform: () => "linux",
}));
vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return { ...actual, tauri: { ...actual.tauri, killEngines: vi.fn(async () => undefined) } };
});
vi.mock("@/utils/files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/files")>()),
  readFileGame: () => new Promise(() => undefined),
}));
vi.mock("../boards/BoardAnalysis", () => ({ default: () => <div data-testid="board" /> }));
vi.mock("./BoardTabLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock("./NewTabHome", () => ({
  default: () => {
    if (!fixtures.nextReady) throw fixtures.nextPage.promise;
    return <div data-testid="next" />;
  },
}));
vi.mock("./ConfirmChangesModal", () => ({ default: () => null }));
vi.mock("@/components/panels/practice/TimedRunOwner", () => ({ default: () => null }));

import BoardsPage from "./BoardsPage";
import { TabCommandsProvider, useTabCommands } from "./TabCommands";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const closedId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const nextId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const store = getDefaultStore();
const fileOrigin: Tab["gameOrigin"] = {
  kind: "file",
  gameNumber: 0,
  file: {
    type: "file",
    handle: { id: { id: "closing" }, kind: "fileWorkspace" },
    name: "closing.pgn",
    numGames: 1,
    lastModified: 1,
    metadata: { type: "game", tags: [] },
  },
};

let host: HTMLDivElement;
let root: Root;
let commands: ReturnType<typeof useTabCommands>;

function Commands() {
  commands = useTabCommands();
  return null;
}

const shown = (testId: string) => host.querySelector(`[data-testid="${testId}"]`) !== null;

async function open(gameOrigin: Tab["gameOrigin"]) {
  tabStorage.seed(closedId, defaultTree());
  store.set(
    tabsAtom,
    [
      { value: closedId, name: "Closed", type: "analysis", gameOrigin },
      { value: nextId, name: "Next", type: "new", gameOrigin: { kind: "none" } },
    ],
    closedId,
  );
  setFileFreshness(closedId, "verified", { verifiedRevision: "1" });
  setUnsavedScoresheetPhotos(closedId, ["data:image/jpeg;base64,AAAA"], "photoStorage");
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Suspense fallback={<div data-testid="fallback" />}>
          <TabCommandsProvider>
            <Commands />
            <BoardsPage />
          </TabCommandsProvider>
        </Suspense>
      </MantineProvider>,
    ),
  );
  expect(shown("board")).toBe(true);
}

beforeEach(() => {
  sessionStorage.clear();
  installMatchMediaStub();
  installResizeObserverStub();
  fixtures.nextReady = false;
  fixtures.nextPage = Promise.withResolvers<void>();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  store.set(tabsAtom, []);
});

test.each<[string, Tab["gameOrigin"]]>([
  ["a board without a file", { kind: "none" }],
  ["a file's game", fileOrigin],
])("closing %s keeps it on screen until the next tab is drawn", async (_name, gameOrigin) => {
  await open(gameOrigin);
  const board = host.querySelector('[data-testid="board"]');
  const atomBefore = gameStateFamily(closedId);

  await act(async () => commands.closeTab(closedId));

  // The close is stored, the next tab is not drawn yet: the same board, no message in its place.
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual([nextId]);
  expect(store.get(activeTabAtom)).toBe(nextId);
  expect(shown("next")).toBe(false);
  expect(host.querySelector("[data-tree-recovery]")).toBeNull();
  expect(host.querySelector('[data-testid="board"]')).toBe(board);

  expect(getUnsavedScoresheetPhotos(closedId)).toHaveLength(1);

  await act(async () => {
    fixtures.nextReady = true;
    fixtures.nextPage.resolve();
  });

  expect(shown("next")).toBe(true);
  expect(shown("board")).toBe(false);
  expect(getUnsavedScoresheetPhotos(closedId)).toEqual([]);
  expect(sessionStorage.getItem(closedId)).toBeNull();
  expect(tabStorage.getStatus(closedId).kind).toBe("not-read");
  expect(getFileFreshness(closedId).state).toBe("unverified");
  expect(gameStateFamily(closedId)).not.toBe(atomBefore);
});

test("closing a tab that is not shown gives back its state at once", async () => {
  await open({ kind: "none" });
  fixtures.nextReady = true;
  await act(async () => commands.selectTab(nextId));
  expect(sessionStorage.getItem(closedId)).not.toBeNull();

  await act(async () => commands.closeTab(closedId));

  expect(sessionStorage.getItem(closedId)).toBeNull();
  expect(shown("next")).toBe(true);
});

test("leaving the board page before the next tab is drawn gives back the closed tab's state", async () => {
  await open(fileOrigin);
  await act(async () => commands.closeTab(closedId));
  expect(sessionStorage.getItem(closedId)).not.toBeNull();

  await act(async () => root.render(null));

  expect(sessionStorage.getItem(closedId)).toBeNull();
  expect(getFileFreshness(closedId).state).toBe("unverified");
});

test("an open tab whose stored board is gone still shows the message and Retry", async () => {
  await open({ kind: "none" });
  await act(async () => tabStorage.remove(closedId));
  const message = host.querySelector('[data-tree-recovery="unavailable"]');
  expect(message?.querySelector("button")?.textContent).toBe("TreeRecovery.Retry");
});
