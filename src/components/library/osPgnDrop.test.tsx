import { act } from "react";
import { createStore, Provider } from "jotai";
import { createRoot, type Root } from "react-dom/client";
import useSWR, { SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileWorkspaceDescriptor, PgnFileDrag } from "@/bindings";
import { databaseConversionRefreshFailedAtom, databaseConversionStateAtom } from "@/state/atoms";
import { stubElementFromPoint } from "@/tests/pointer";
import { type DatabaseDropTarget, registerDatabaseDropTargets } from "./dropTargets";
import { useOsPgnDrop } from "./osPgnDrop";

const mocks = vi.hoisted(() => ({
  subscribe: vi.fn(),
  unlisten: vi.fn(),
  convertPgn: vi.fn(),
  countPgnGames: vi.fn(),
  openFile: vi.fn(),
  publishDatabaseList: vi.fn(),
  navigate: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  // The key followed by its values shows which message was written with what.
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      const { defaultValue: _, ...values } = options ?? {};
      return [key, ...Object.values(values)].join(" ");
    },
  }),
}));
vi.mock("@/platform/native", () => ({
  error: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/utils/openFile", () => ({ openFile: mocks.openFile }));
vi.mock("@/hooks/useDatabaseList", () => ({ publishDatabaseList: mocks.publishDatabaseList }));
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      convertPgn: mocks.convertPgn,
      countPgnGames: mocks.countPgnGames,
    },
    tauriSubscriptions: { ...actual.tauriSubscriptions, pgnFileDrag: mocks.subscribe },
    withConversionTicket: (run: (ticket: string) => unknown) => run("ticket"),
  };
});

const descriptor = (name: string): FileWorkspaceDescriptor => ({
  handle: { id: { id: name }, kind: "fileWorkspace" },
  displayName: `${name}.pgn`,
  availability: "available",
});

const target = (id: string, eligible = true): DatabaseDropTarget => ({
  key: id,
  database: { id: { id }, kind: "database" },
  title: `Title ${id}`,
  eligible,
});

/** Points the tests drop at: two eligible rows, an ineligible one and no row at all. */
const points = { first: 1, second: 2, busy: 3, elsewhere: 9 };
const at = (x: number) => ({ window: "main" as const, x, y: 0 });

const enter = (x: number, carriesPgn = true): PgnFileDrag => ({
  kind: "enter",
  carriesPgn,
  carriesPictures: false,
  position: at(x),
});
const over = (x: number): PgnFileDrag => ({ kind: "over", position: at(x) });
const leave: PgnFileDrag = { kind: "leave" };
const releasing = (x: number, drop: number): PgnFileDrag => ({
  kind: "dropping",
  drop,
  position: at(x),
});
const arriving = (
  x: number,
  drop: number,
  files: FileWorkspaceDescriptor[],
  { skipped = 0, failed = 0 } = {},
): PgnFileDrag => ({ kind: "drop", drop, position: at(x), files, skipped, failed });

let drops = 0;
/** A drop as the native side reports it: the release, then the granted files. */
function dropOn(
  x: number,
  files: FileWorkspaceDescriptor[],
  counts?: { skipped?: number; failed?: number },
): [PgnFileDrag, PgnFileDrag] {
  drops += 1;
  return [releasing(x, drops), arriving(x, drops, files, counts)];
}

let frames: Map<number, FrameRequestCallback>;
let requested: number;
let listener: (event: { payload: PgnFileDrag }) => void;
let rows: Record<"first" | "second" | "busy", HTMLElement>;
let store: ReturnType<typeof createStore>;
let root: Root | null;
let unregister: () => void;
let restoreHitTest: () => void;

function Router() {
  useOsPgnDrop();
  return null;
}

async function mount() {
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root!.render(
      <Provider store={store}>
        <Router />
      </Provider>,
    ),
  );
}

async function unmount() {
  await act(async () => root?.unmount());
  root = null;
}

async function emit(...events: PgnFileDrag[]) {
  await act(async () => {
    for (const payload of events) listener({ payload });
    // A drop first loads the routing module, so wait for that import.
    await vi.dynamicImportSettled();
  });
}

async function runFrames() {
  await act(async () => {
    const due = [...frames.values()];
    frames.clear();
    for (const callback of due) callback(0);
  });
}

const highlighted = () =>
  Object.entries(rows).flatMap(([name, row]) =>
    row.hasAttribute("data-drop-highlight") ? [name] : [],
  );
const messages = () => mocks.notify.mock.calls.map(([notification]) => notification.message);
const converted = () => mocks.convertPgn.mock.calls.map((call) => [call[1], call[2]]);
const opened = () => mocks.openFile.mock.calls.map(([file]) => file.name);
const counted = () => mocks.countPgnGames.mock.calls.map(([handle]) => handle.id.id);
const into = (database: string, ...files: string[]) => [
  files.map((name) => descriptor(name).handle),
  target(database).database,
];

/** Holds the next call of `mock` until the returned function lets it answer `value`. */
function hold<T>(mock: ReturnType<typeof vi.fn>, value: T): () => Promise<void> {
  let answer!: (value: T) => void;
  mock.mockReturnValueOnce(new Promise<T>((resolve) => (answer = resolve)));
  return () => act(async () => answer(value));
}

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.clearAllMocks();
  frames = new Map();
  requested = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++requested, callback);
    return requested;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => void frames.delete(id));
  mocks.subscribe.mockImplementation(async (handler: typeof listener) => {
    listener = handler;
    return mocks.unlisten;
  });
  mocks.convertPgn.mockResolvedValue({ skipped_games: 0 });
  mocks.countPgnGames.mockResolvedValue(3);
  mocks.openFile.mockResolvedValue("tab");
  mocks.publishDatabaseList.mockResolvedValue(undefined);
  rows = {
    first: document.createElement("div"),
    second: document.createElement("div"),
    busy: document.createElement("div"),
  };
  for (const [name, row] of Object.entries(rows)) {
    row.dataset.databaseDrop = name;
    document.body.append(row);
  }
  unregister = registerDatabaseDropTargets([
    target("first"),
    target("second"),
    target("busy", false),
  ]);
  restoreHitTest = stubElementFromPoint(
    (x) =>
      Object.entries(rows).find(([name]) => points[name as keyof typeof rows] === x)?.[1] ??
      document.body,
  );
  store = createStore();
  await mount();
});

afterEach(async () => {
  await unmount();
  unregister();
  restoreHitTest();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

test("a drag carrying PGN highlights the eligible database row under it", async () => {
  await emit(enter(points.first));
  expect(highlighted()).toEqual(["first"]);

  // Several moves within one frame are applied once, at the latest position.
  await emit(over(points.elsewhere), over(points.second));
  expect(highlighted()).toEqual(["first"]);
  expect(requested).toBe(1);
  await runFrames();
  expect(highlighted()).toEqual(["second"]);

  await emit(over(points.busy));
  await runFrames();
  expect(highlighted()).toEqual([]);

  await emit(over(points.first));
  await runFrames();
  await emit(leave);
  expect(highlighted()).toEqual([]);
});

test("a leave cancels the pending frame", async () => {
  await emit(enter(points.elsewhere), over(points.first), leave);
  expect(requested).toBe(1);
  expect(frames.size).toBe(0);
  await runFrames();
  expect(highlighted()).toEqual([]);
  // The drag is over: a late move highlights nothing.
  await emit(over(points.first));
  await runFrames();
  expect(highlighted()).toEqual([]);
});

test("a drag without PGN highlights nothing", async () => {
  await emit(enter(points.first, false), over(points.first));
  await runFrames();
  expect(requested).toBe(0);
  expect(highlighted()).toEqual([]);
});

test("a release ends the drag with its highlight and pending frame", async () => {
  await emit(enter(points.first), over(points.second));
  expect(frames.size).toBe(1);
  await emit(releasing(points.second, 1));
  expect(frames.size).toBe(0);
  expect(highlighted()).toEqual([]);
  await emit(over(points.first));
  await runFrames();
  expect(highlighted()).toEqual([]);
});

test("the files of an earlier drop leave the highlight of a newer drag alone", async () => {
  await emit(enter(points.first), releasing(points.first, 1));
  await emit(enter(points.second), over(points.second));
  await emit(arriving(points.first, 1, [descriptor("a")]));
  expect(highlighted()).toEqual(["second"]);
  expect(frames.size).toBe(1);
  expect(converted()).toEqual([into("first", "a")]);
});

test("the target is what lay under the release, whatever is there when the files arrive", async () => {
  await emit(releasing(points.first, 1), releasing(points.elsewhere, 2));
  // The rows have changed and moved: the first one is busy now and lies elsewhere.
  unregister();
  unregister = registerDatabaseDropTargets([target("first", false), target("second")]);
  restoreHitTest();
  restoreHitTest = stubElementFromPoint(() => rows.second);

  await emit(arriving(points.first, 1, [descriptor("a")]));
  await emit(arriving(points.elsewhere, 2, [descriptor("b")]));
  expect(converted()).toEqual([into("first", "a")]);
  expect(opened()).toEqual(["b"]);
});

test("drops whose files arrive out of order each go to their own target", async () => {
  await emit(
    releasing(points.first, 1),
    releasing(points.second, 2),
    releasing(points.elsewhere, 3),
  );
  // The positions are all the same here, so only the ids can tell the drops apart.
  await emit(arriving(points.busy, 3, [descriptor("c")]));
  await emit(arriving(points.busy, 2, [descriptor("b")]));
  await emit(arriving(points.busy, 1, [descriptor("a")]));
  expect(opened()).toEqual(["c"]);
  expect(converted()).toEqual([into("second", "b"), into("first", "a")]);
  expect(messages()).toEqual([]);
});

test("without a stored release the position decides, and a target is forgotten with its drop", async () => {
  // The listener was registered after the release.
  await emit(arriving(points.second, 7, [descriptor("a")]));
  await emit(releasing(points.first, 8), arriving(points.first, 8, [descriptor("b")]));
  await emit(arriving(points.second, 8, [descriptor("c")]));
  expect(converted()).toEqual([into("second", "a"), into("first", "b"), into("second", "c")]);
});

test("releases whose files never arrive are forgotten, oldest first", async () => {
  // Drop 1 lands on the first row; seventeen later releases push it out of the waiting list.
  await emit(releasing(points.first, 1));
  for (let id = 2; id <= 18; id += 1) await emit(releasing(points.elsewhere, id));
  // Its late files now go by their own position, the second row.
  await emit(arriving(points.second, 1, [descriptor("a")]));
  expect(converted()).toEqual([into("second", "a")]);
});

test("unmounting removes the listener, the pending frame and the highlight", async () => {
  await emit(enter(points.first), over(points.second));
  await unmount();
  expect(mocks.unlisten).toHaveBeenCalledOnce();
  expect(frames.size).toBe(0);
  expect(highlighted()).toEqual([]);
});

test("a drop without files only reports the counts, each in its own sentence", async () => {
  await emit(...dropOn(points.first, [], { skipped: 3, failed: 2 }));
  expect(messages()).toEqual([
    "Library.DragDrop.FilesSkipped 3 Library.DragDrop.FilesUnreadable 2",
  ]);
  expect(mocks.convertPgn).not.toHaveBeenCalled();
  expect(mocks.openFile).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

test("a drop onto an eligible database adds all files in one conversion", async () => {
  let finish!: () => void;
  mocks.convertPgn.mockReturnValue(
    new Promise((resolve) => (finish = () => resolve({ skipped_games: 0 }))),
  );
  await emit(...dropOn(points.first, [descriptor("a"), descriptor("b")], { failed: 1 }));

  expect(messages()).toEqual(["Library.DragDrop.FilesUnreadable 1"]);
  expect(converted()).toEqual([
    [[descriptor("a").handle, descriptor("b").handle], target("first").database],
  ]);
  expect(store.get(databaseConversionStateAtom)).toEqual([
    expect.objectContaining({
      targetDatabase: target("first").database,
      targetDatabaseTitle: "Title first",
      sourceFileName: "a",
      cancel: expect.any(Function),
    }),
  ]);
  expect(mocks.publishDatabaseList).not.toHaveBeenCalled();

  await act(async () => finish());
  expect(mocks.publishDatabaseList).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
  expect(store.get(databaseConversionStateAtom)).toEqual([]);
  expect(mocks.openFile).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

test("an open view of the database reads its games again after the dropped files are in", async () => {
  await unmount();
  const fetchGames = vi.fn(async () => ["rows"]);
  function GamesReader() {
    useSWR(["games", target("first").database, { page: 1 }], fetchGames);
    return null;
  }
  root = createRoot(document.createElement("div"));
  await act(async () =>
    root!.render(
      <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
        <Provider store={store}>
          <Router />
          <GamesReader />
        </Provider>
      </SWRConfig>,
    ),
  );
  await vi.waitFor(() => expect(fetchGames).toHaveBeenCalledTimes(1));
  let finish!: () => void;
  mocks.convertPgn.mockReturnValue(
    new Promise((resolve) => (finish = () => resolve({ skipped_games: 0 }))),
  );
  await emit(...dropOn(points.first, [descriptor("a")]));

  await act(async () => finish());
  await vi.waitFor(() => expect(fetchGames).toHaveBeenCalledTimes(2));
});

test("the list is published although the Library unmounted during the import", async () => {
  let finish!: () => void;
  mocks.convertPgn.mockReturnValue(
    new Promise((resolve) => (finish = () => resolve({ skipped_games: 0 }))),
  );
  await emit(...dropOn(points.first, [descriptor("a")]));
  unregister();
  document.body.replaceChildren();

  await act(async () => finish());
  expect(mocks.publishDatabaseList).toHaveBeenCalledOnce();
});

test("a failed import is reported and the next drop is still handled", async () => {
  mocks.convertPgn.mockRejectedValueOnce(new Error("import refused"));
  await emit(...dropOn(points.first, [descriptor("a"), descriptor("b")]));
  expect(messages()).toEqual(["import refused"]);

  await emit(...dropOn(points.elsewhere, [descriptor("c")]));
  expect(mocks.openFile).toHaveBeenCalledOnce();
});

test("a drop onto a database that cannot take games imports nothing and says so", async () => {
  await emit(...dropOn(points.busy, [descriptor("a")]));
  expect(messages()).toEqual(["Library.DragDrop.DatabaseUnavailable Title busy"]);
  expect(mocks.convertPgn).not.toHaveBeenCalled();
  expect(mocks.openFile).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

test("a drop elsewhere opens each file at its first game; one failure does not stop the rest", async () => {
  mocks.countPgnGames.mockImplementation(async (handle) => {
    if (handle.id.id === "b") throw new Error("unreadable");
    return 3;
  });
  await emit(
    ...dropOn(points.elsewhere, [descriptor("a"), descriptor("b"), descriptor("c")], {
      skipped: 1,
    }),
  );

  // One tab per file, in drop order, so the last one opened is the active one.
  expect(mocks.openFile.mock.calls).toEqual(
    ["a", "c"].map((name) => [
      expect.objectContaining({ handle: descriptor(name).handle, name, numGames: 3 }),
      expect.any(Function),
    ]),
  );
  expect(mocks.notify.mock.calls.map(([notification]) => notification)).toEqual([
    { color: "warning", message: "Library.DragDrop.FilesSkipped 1" },
    expect.objectContaining({
      title: "Library.DragDrop.OpenFailed b.pgn",
      message: "unreadable",
    }),
  ]);
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
  expect(mocks.convertPgn).not.toHaveBeenCalled();
});

test("the board is not shown when no tab opened", async () => {
  mocks.openFile.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("no room"));
  await emit(...dropOn(points.elsewhere, [descriptor("a"), descriptor("b")]));
  expect(mocks.openFile).toHaveBeenCalledTimes(2);
  expect(messages()).toEqual(["no room"]);
  expect(mocks.navigate).not.toHaveBeenCalled();
});

test("a running import holds back no later drop", async () => {
  const finish = hold(mocks.convertPgn, { skipped_games: 0 });
  await emit(...dropOn(points.first, [descriptor("a")]));

  await emit(...dropOn(points.busy, [descriptor("b")], { skipped: 2 }));
  expect(messages()).toEqual([
    "Library.DragDrop.FilesSkipped 2",
    "Library.DragDrop.DatabaseUnavailable Title busy",
  ]);
  await emit(...dropOn(points.elsewhere, [descriptor("c")]));
  expect(opened()).toEqual(["c"]);
  await emit(...dropOn(points.second, [descriptor("d")]));
  expect(converted()).toEqual([into("first", "a"), into("second", "d")]);
  expect(mocks.publishDatabaseList).toHaveBeenCalledOnce();

  await finish();
  expect(mocks.publishDatabaseList).toHaveBeenCalledTimes(2);
});

test("board drops open their tabs one drop after another; an import does not wait", async () => {
  const finish = hold(mocks.countPgnGames, 3);
  await emit(...dropOn(points.elsewhere, [descriptor("a"), descriptor("b")]));
  await emit(...dropOn(points.elsewhere, [descriptor("c")], { failed: 1 }));
  // The second drop has not started opening, but its counts are already reported.
  expect(counted()).toEqual(["a"]);
  expect(opened()).toEqual([]);
  expect(messages()).toEqual(["Library.DragDrop.FilesUnreadable 1"]);

  await emit(...dropOn(points.first, [descriptor("d")]));
  expect(converted()).toEqual([into("first", "d")]);
  expect(counted()).toEqual(["a"]);

  await finish();
  expect(counted()).toEqual(["a", "b", "c"]);
  expect(opened()).toEqual(["a", "b", "c"]);
});

test("a board that cannot be shown is reported and the next drop is still opened", async () => {
  mocks.navigate.mockRejectedValueOnce(new Error("no route"));
  await emit(
    ...dropOn(points.elsewhere, [descriptor("a")]),
    ...dropOn(points.elsewhere, [descriptor("b")]),
  );
  expect(mocks.notify.mock.calls.map(([notification]) => notification)).toEqual([
    expect.objectContaining({ color: "danger", title: "Common.Error", message: "no route" }),
  ]);
  expect(opened()).toEqual(["a", "b"]);
  expect(mocks.navigate).toHaveBeenCalledTimes(2);
});

test("a list that cannot be reloaded after an import is marked and reported", async () => {
  mocks.publishDatabaseList.mockRejectedValueOnce(new Error("listing refused"));
  await emit(...dropOn(points.first, [descriptor("a")]));

  expect(converted()).toEqual([into("first", "a")]);
  expect(store.get(databaseConversionRefreshFailedAtom)).toBe(true);
  expect(mocks.notify.mock.calls.map(([notification]) => notification)).toEqual([
    expect.objectContaining({
      color: "danger",
      title: "Common.Error",
      message: "listing refused",
    }),
  ]);
  // The import itself succeeded: its progress entry is gone.
  expect(store.get(databaseConversionStateAtom)).toEqual([]);
});

test("a listener that cannot be registered is reported", async () => {
  await unmount();
  mocks.subscribe.mockRejectedValueOnce(new Error("listen refused"));
  await mount();
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ color: "danger", message: "listen refused" }),
  );
});
