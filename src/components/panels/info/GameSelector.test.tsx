import { notifications } from "@mantine/notifications";
import { getDefaultStore } from "jotai";
import { act, useReducer, useState, type ComponentProps } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle, StampedGame } from "@/bindings";
import { cancellationError } from "@/platform/tauri";
import { catalogueI18n } from "@/tests/catalogues";
import { drag, pointer, stubElementFromPoint } from "@/tests/pointer";
import { registerDatabaseDropTargets } from "@/components/library/dropTargets";
import { fontSizeAtom } from "@/state/atoms";
import GameSelector, { type GameSelectorRow } from "./GameSelector";
import classes from "./GameSelector.module.css";

const translation = vi.hoisted(() => ({
  t: (value: string) => value,
  i18n: { language: "en-US" },
}));
const mocks = vi.hoisted(() => ({
  useVirtualPageLoader: vi.fn(),
  readGames: vi.fn(),
  parsePGN: vi.fn(),
  visibleIndices: [0],
  measure: vi.fn(),
  getOffsetForIndex: vi.fn((_index: number, _align: string) => [240, "auto"]),
  scrollToOffset: vi.fn(),
  estimateSize: (() => 0) as (index: number) => number,
  modelMeasurements: false,
  remeasure: false,
  notify: () => {},
  virtualizer: {
    measurementsCache: [] as { index: number; start: number; size: number }[],
    getTotalSize: vi.fn(() => 30),
    measure: () => {
      mocks.measure();
      if (mocks.modelMeasurements) {
        mocks.remeasure = true;
        mocks.notify();
      }
    },
    getOffsetForIndex: (index: number, align: string) => mocks.getOffsetForIndex(index, align),
    scrollToOffset: (...args: unknown[]) => mocks.scrollToOffset(...args),
    getVirtualItems: () =>
      mocks.visibleIndices.map(
        (index) =>
          mocks.virtualizer.measurementsCache[index] ?? { index, size: 30, start: index * 30 },
      ),
  },
}));

vi.mock("react-i18next", () => ({ useTranslation: () => translation }));
vi.mock("@/hooks/useVirtualPageLoader", () => ({
  useVirtualPageLoader: mocks.useVirtualPageLoader,
}));
vi.mock("@/platform/tauri", async () => {
  const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
  return {
    ...actual,
    tauri: { ...actual.tauri, readGames: mocks.readGames },
  };
});
vi.mock("@/utils/chess", () => ({ parsePGN: mocks.parsePGN }));
vi.mock("@mantine/notifications", () => ({
  notifications: { show: vi.fn() },
}));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: (options: { count: number; estimateSize: (index: number) => number }) => {
    const [, notify] = useReducer((value: number) => value + 1, 0);
    mocks.notify = notify;
    mocks.estimateSize = options.estimateSize;
    if (mocks.modelMeasurements && mocks.remeasure) {
      mocks.remeasure = false;
      let start = 0;
      mocks.virtualizer.measurementsCache = Array.from({ length: options.count }, (_, index) => {
        const item = { index, start, size: options.estimateSize(index) };
        start += item.size;
        return item;
      });
      mocks.virtualizer.getTotalSize.mockReturnValue(start);
    }
    return mocks.virtualizer;
  },
}));
vi.mock("@mantine/core", () => ({
  ActionIcon: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Box: ({ children, ...props }: any) => <div {...props}>{children}</div>,
  Button: ({ children, loading, ...props }: any) => (
    <button {...props} disabled={loading || props.disabled}>
      {children}
    </button>
  ),
  Checkbox: ({ size: _size, ml: _ml, ...props }: any) => <input type="checkbox" {...props} />,
  Group: ({ children, ...props }: any) => <div {...props}>{children}</div>,
  Loader: () => null,
  Modal: ({ opened, title, children }: any) =>
    opened ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
  ScrollArea: ({ children, viewportRef, h, mah, ...props }: any) => (
    <div ref={viewportRef} style={{ height: h, maxHeight: mah }} {...props}>
      {children}
    </div>
  ),
  Stack: ({ children }: any) => <div>{children}</div>,
  Text: ({
    component: Component = "p",
    children,
    inherit: _inherit,
    truncate: _truncate,
    fz: _fz,
    flex: _flex,
    lh: _lh,
    c,
    style,
    opacity,
    ...props
  }: any) => (
    <Component
      {...props}
      c={c}
      style={{
        ...style,
        ...(c === "dimmed" ? { color: "var(--mantine-color-dimmed)" } : {}),
        ...(opacity !== undefined ? { opacity } : {}),
      }}
    >
      {children}
    </Component>
  ),
  Tooltip: ({ children }: any) => <>{children}</>,
}));

vi.mock("./LineSectionEditor", () => ({
  default: ({
    target,
    onSaved,
    onRefresh,
    onRename,
    onTrain,
    onTrainingSaved,
  }: {
    target: { index: number; trainingPaused?: boolean };
    onSaved: (index: number, section: string | undefined, written: object) => void;
    onRefresh: () => void;
    onRename?: () => void;
    onTrain?: (kind: "chapter" | "section") => void;
    onTrainingSaved?: (index: number, paused: boolean, written: object) => void;
  }) => (
    <div>
      {onRename && <button data-testid="rename" onClick={onRename} />}
      {onTrainingSaved && (
        <button
          data-testid="training-saved"
          onClick={() =>
            onTrainingSaved(target.index, !target.trainingPaused, { stamp: "s2", revision: "r2" })
          }
        />
      )}
      <div data-testid="section-editor">{JSON.stringify(target)}</div>
      <button
        data-testid="saved"
        onClick={() => onSaved(target.index, "Neu", { stamp: "s2", revision: "r2" })}
      />
      <button
        data-testid="saved-unconfirmed"
        onClick={() => onSaved(target.index, "Neu", { stamp: null, revision: null })}
      />
      <button data-testid="refresh" onClick={onRefresh} />
      <button data-testid="train-section" onClick={() => onTrain?.("section")} />
    </div>
  ),
}));

vi.mock("./LineRenameModal", () => ({
  default: ({
    target,
    onSaved,
    onRefresh,
  }: {
    target: { index: number };
    onSaved: (index: number, headers: object, written: object) => void;
    onRefresh: () => void;
  }) => {
    const headers = { white: "Neuer Name", black: "Idee", event: "?" };
    return (
      <div>
        <div data-testid="rename-modal">{JSON.stringify(target)}</div>
        <button
          data-testid="renamed"
          onClick={() => onSaved(target.index, headers, { stamp: "s2", revision: "r2" })}
        />
        <button
          data-testid="renamed-unconfirmed"
          onClick={() => onSaved(target.index, headers, { stamp: null, revision: null })}
        />
        <button data-testid="rename-refresh" onClick={onRefresh} />
      </div>
    );
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (cause: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  void promise.catch(() => undefined);
  return { promise, resolve, reject };
}

const path: FileWorkspaceHandle = {
  id: { id: "test-file" },
  kind: "fileWorkspace",
};

const firstGame: StampedGame = {
  pgn: '[Event "First"]\n\n1. e4 *',
  stamp: "stamp-first",
  revision: "revision-first",
  present: true,
};

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  const instance = await catalogueI18n("de-DE");
  translation.t = instance.t.bind(instance);
  const { useVirtualPageLoader } = await vi.importActual<
    typeof import("@/hooks/useVirtualPageLoader")
  >("@/hooks/useVirtualPageLoader");
  mocks.useVirtualPageLoader.mockReset().mockImplementation(useVirtualPageLoader);
  mocks.readGames.mockReset().mockResolvedValue([firstGame]);
  mocks.parsePGN.mockReset().mockResolvedValue({ headers: { event: "Loaded game" } });
  vi.mocked(notifications.show).mockReset();
  mocks.visibleIndices = [0];
  mocks.modelMeasurements = false;
  mocks.remeasure = false;
  mocks.virtualizer.measurementsCache = [];
  mocks.measure.mockReset();
  mocks.getOffsetForIndex.mockReset().mockReturnValue([240, "auto"]);
  getDefaultStore().set(fontSizeAtom, 100);
  mocks.virtualizer.getTotalSize.mockReset().mockReturnValue(30);
  mocks.getOffsetForIndex.mockClear();
  mocks.scrollToOffset.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root?.unmount());
  host?.remove();
});

function renderSelector(
  games: Map<number, GameSelectorRow>,
  deleteGame: (
    snapshots: {
      index: number;
      stamp: string;
      revision: string;
    }[],
  ) => void | Promise<void>,
) {
  root.render(
    <GameSelector
      games={games}
      setGames={vi.fn()}
      setPage={vi.fn()}
      total={1}
      path={path}
      activePage={0}
      deleteGames={deleteGame}
    />,
  );
}

test.each([0, 60, 400])(
  "capped mode follows the virtualizer's %s px content height and updates with its geometry",
  async (contentHeight) => {
    const render = () =>
      root.render(
        <GameSelector
          games={new Map([[0, { name: "First" }]])}
          setGames={vi.fn()}
          setPage={vi.fn()}
          total={1}
          path={path}
          activePage={0}
          maxHeight="16rem"
        />,
      );
    mocks.virtualizer.getTotalSize.mockReturnValue(contentHeight);
    await act(async () => render());
    const viewport = host.firstElementChild as HTMLElement;
    expect(viewport.style.height).toBe(`${contentHeight}px`);
    expect(viewport.style.maxHeight).toBe("16rem");
    mocks.virtualizer.getTotalSize.mockReturnValue(contentHeight + 38);
    await act(async () => render());
    expect(viewport.style.height).toBe(`${contentHeight + 38}px`);
    expect(viewport.style.maxHeight).toBe("16rem");
  },
);

test("default mode fills its parent regardless of the virtualizer's content height", async () => {
  for (const contentHeight of [60, 400]) {
    mocks.virtualizer.getTotalSize.mockReturnValue(contentHeight);
    await act(async () => renderSelector(new Map([[0, { name: "First" }]]), vi.fn()));
    const viewport = host.firstElementChild as HTMLElement;
    expect(viewport.style.height).toBe("100%");
    expect(viewport.style.maxHeight).toBe("");
  }
});

test("a reload retains rows and scroll until an atomic swap and stale page reads cannot refill it", async () => {
  const oldPage = deferred<StampedGame[]>();
  const newPage = deferred<StampedGame[]>();
  mocks.visibleIndices = [0, 1];
  mocks.readGames.mockReturnValueOnce(oldPage.promise).mockReturnValueOnce(newPage.promise);
  mocks.parsePGN.mockImplementation(async (pgn: string) => ({ headers: { event: pgn } }));
  function List({ generation }: { generation: number }) {
    const [games, setGames] = useState(new Map([[0, { name: "Old first" }]]));
    return (
      <GameSelector
        games={games}
        setGames={setGames}
        setPage={vi.fn()}
        total={2}
        path={path}
        activePage={0}
        reloadGeneration={generation}
      />
    );
  }
  await act(async () => root.render(<List generation={0} />));
  const viewport = host.firstElementChild!;
  viewport.scrollTop = 80;
  await act(async () => root.render(<List generation={1} />));
  expect(host.textContent).toContain("Old first");
  await act(async () => {
    oldPage.resolve([
      { ...firstGame, pgn: "Stale first" },
      { ...firstGame, pgn: "Stale second" },
    ]);
  });
  expect(host.textContent).not.toContain("Stale");
  expect(host.textContent).toContain("Old first");
  await act(async () => {
    newPage.resolve([
      { ...firstGame, pgn: "Fresh first" },
      { ...firstGame, pgn: "Fresh second" },
    ]);
  });
  expect(host.textContent).toContain("Fresh first");
  expect(host.textContent).toContain("Fresh second");
  expect(host.textContent).not.toContain("Old first");
  expect(viewport.scrollTop).toBe(80);
});

test.each([
  { repertoire: true, black: "6...Dc7", name: "Dragon", idea: "6...Dc7" },
  { repertoire: true, black: "?", name: "Dragon", idea: undefined },
  { repertoire: true, black: "?", white: "?", name: "Unbenanntes Kapitel", idea: undefined },
])(
  "repertoire rows show a line name and optional dimmed idea for %j",
  async ({ repertoire, black, white, name, idea }) => {
    mocks.parsePGN.mockResolvedValue({ headers: { white: white ?? "Dragon", black, event: "?" } });
    let observed = new Map<number, GameSelectorRow>();
    function List() {
      const [games, setGames] = useState(new Map<number, GameSelectorRow>());
      observed = games;
      return (
        <GameSelector
          games={games}
          setGames={setGames}
          setPage={vi.fn()}
          total={1}
          path={path}
          activePage={0}
          repertoire={repertoire}
        />
      );
    }
    await act(async () => root.render(<List />));
    await vi.waitFor(() => expect(observed.size).toBe(1));
    const row = host.querySelector('[data-line-index] [role="button"]')!;
    expect(row.textContent).toContain(name);
    expect(row.textContent).not.toContain("?");
    expect(row.textContent).not.toContain(" - ");
    expect(observed.get(0)?.idea).toBe(idea);
    const dimmed = [...row.querySelectorAll('[c="dimmed"]')].find(
      (el) => !el.classList.contains(classes.index),
    );
    expect(dimmed?.textContent).toBe(idea ?? (white === "?" ? name : undefined));
  },
);

test.each([
  { black: "?", name: "Dragon - ?" },
  { black: "Opponent", name: "Dragon - Opponent" },
])("game rows keep player titles for %j", async ({ black, name }) => {
  mocks.parsePGN.mockResolvedValue({ headers: { white: "Dragon", black, event: "?" } });
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(vi.fn());
  });
  await vi.waitFor(() => expect(observed.games.size).toBe(1));
  const row = host.querySelector('[data-line-index] [role="button"]')!;
  expect(row.textContent).toContain(name);
});

test.each([false, true])(
  "changing repertoire from %s reloads cached row titles",
  async (initial) => {
    mocks.parsePGN.mockResolvedValue({ headers: { white: "Dragon", black: "?", event: "?" } });
    let observed = new Map<number, GameSelectorRow>();
    function List({ repertoire }: { repertoire: boolean }) {
      const [games, setGames] = useState(new Map<number, GameSelectorRow>());
      observed = games;
      return (
        <GameSelector
          games={games}
          setGames={setGames}
          setPage={vi.fn()}
          total={1}
          path={path}
          activePage={0}
          repertoire={repertoire}
        />
      );
    }
    const expectTitle = (repertoire: boolean) => {
      const name = repertoire ? "Dragon" : "Dragon - ?";
      expect(observed.get(0)?.name).toBe(name);
      expect(host.querySelector('[data-line-index] [role="button"]')?.textContent).toBe(`1${name}`);
    };
    await act(async () => root.render(<List repertoire={initial} />));
    expectTitle(initial);
    const stale = deferred<StampedGame[]>();
    const reread = deferred<StampedGame[]>();
    mocks.readGames.mockReturnValueOnce(stale.promise).mockReturnValueOnce(reread.promise);
    let pending!: Promise<void>;
    await act(async () => {
      pending = pendingRange(0, 0);
    });
    const staleSignal = mocks.readGames.mock.calls[1][3].signal;
    await act(async () => root.render(<List repertoire={!initial} />));
    expect(staleSignal.aborted).toBe(true);
    expect(observed.size).toBe(0);
    expect(mocks.readGames).toHaveBeenCalledTimes(3);
    await act(async () => reread.resolve([firstGame]));
    expectTitle(!initial);
    await act(async () => {
      stale.resolve([firstGame]);
      await pending;
    });
    expectTitle(!initial);
  },
);

test("the active title renders from headers without writing into the disk cache", async () => {
  const read = deferred<StampedGame[]>();
  mocks.readGames.mockReturnValue(read.promise);
  const row: GameSelectorRow = {
    name: "Old line",
    idea: "Old idea",
    section: "Section",
    identity: { stamp: "s1", revision: "r1" },
    omission: "tooLarge",
  };
  let observed = new Map<number, GameSelectorRow>();
  function List() {
    const [games, setGames] = useState(new Map<number, GameSelectorRow>());
    observed = games;
    return (
      <GameSelector
        games={games}
        setGames={setGames}
        setPage={vi.fn()}
        total={1}
        path={path}
        activePage={0}
        repertoire
        activeTitle={{ name: "Dragon", idea: "6...Dc7" }}
      />
    );
  }
  await act(async () => root.render(<List />));
  expect(observed.size).toBe(0);
  expect(host.querySelector('[data-line-index] [role="button"]')?.textContent).toContain("Dragon");
  const merge = mocks.useVirtualPageLoader.mock.calls.at(-1)![2];
  await act(async () => merge(0, [[0, row]]));
  expect(observed.get(0)).toEqual(row);
  expect(host.querySelector('[data-line-index] [role="button"]')?.textContent).toContain("Dragon");
  expect(host.querySelector('[data-line-index] [role="button"]')?.textContent).not.toContain(
    "Old line",
  );
});

test("a revision change hides cached titles and aborts old reads before switching lines", async () => {
  const oldPage = deferred<StampedGame[]>();
  const newPage = deferred<StampedGame[]>();
  mocks.visibleIndices = [0, 1];
  mocks.readGames.mockReturnValueOnce(oldPage.promise).mockReturnValueOnce(newPage.promise);
  mocks.parsePGN.mockImplementation(async (pgn: string) => ({ headers: { event: pgn } }));
  const diskRow = {
    name: "Old first",
    identity: { stamp: "s1", revision: "r1" },
  };
  let observed = new Map<number, GameSelectorRow>();
  function List({ revision, activePage }: { revision: string; activePage: number }) {
    const [games, setGames] = useState<Map<number, GameSelectorRow>>(new Map([[0, diskRow]]));
    observed = games;
    return (
      <GameSelector
        games={games}
        setGames={setGames}
        setPage={vi.fn()}
        total={2}
        path={path}
        activePage={activePage}
        activeTitle={{ name: activePage === 0 ? "Saved first" : "Second" }}
        verifiedRevision={revision}
      />
    );
  }
  await act(async () => root.render(<List revision="r1" activePage={0} />));
  const oldSignal = mocks.readGames.mock.calls[0][3].signal;
  await act(async () => root.render(<List revision="r2" activePage={0} />));
  expect(oldSignal.aborted).toBe(true);
  expect(mocks.readGames).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("Saved first");
  expect(observed.get(0)).toBe(diskRow);
  await act(async () => root.render(<List revision="r2" activePage={1} />));
  const firstRow = () => host.querySelector('[data-line-index="0"] [role="button"]')!;
  expect(firstRow().textContent).toBe("1...");
  await act(async () => oldPage.resolve([{ ...firstGame, pgn: "Stale first", revision: "r1" }]));
  expect(firstRow().textContent).toBe("1...");
  await act(async () =>
    newPage.resolve([
      { ...firstGame, pgn: "Saved first", revision: "r2" },
      { ...firstGame, pgn: "Second", revision: "r2" },
    ]),
  );
  expect(firstRow().textContent).toBe("1Saved first");
  expect(observed.get(0)?.identity?.revision).toBe("r2");
  expect(host.textContent).not.toContain("Stale");
  expect(host.textContent).not.toContain("Old first");
});

test.each(["tooLarge", "unreadable"] as const)(
  "%s disk rows retain their revision without repeated reads and recover at the next revision",
  async (failure) => {
    mocks.readGames.mockResolvedValueOnce([
      {
        ...firstGame,
        revision: "r1",
        omission: failure === "tooLarge" ? "tooLarge" : undefined,
      },
    ]);
    mocks.parsePGN.mockRejectedValueOnce(new Error("Unreadable headers"));
    function List({ revision }: { revision: string }) {
      const [games, setGames] = useState(new Map<number, GameSelectorRow>());
      return (
        <GameSelector
          games={games}
          setGames={setGames}
          setPage={vi.fn()}
          total={1}
          path={path}
          activePage={0}
          verifiedRevision={revision}
          deleteGames={vi.fn()}
          editableSections
        />
      );
    }
    await act(async () => root.render(<List revision="r1" />));
    expect(host.querySelector('[data-line-index] [role="button"]')?.textContent).toBe(
      `1${translation.t(failure === "tooLarge" ? "Files.GameTooLarge" : "Files.GameUnreadable")}`,
    );
    // An unreadable game can be removed (f-20261212-07); one over the read limit cannot.
    expect(host.querySelector("button[aria-label]")?.hasAttribute("disabled")).toBe(
      failure === "tooLarge",
    );
    expect(host.querySelectorAll("button[aria-label]")).toHaveLength(1);
    expect(mocks.readGames).toHaveBeenCalledOnce();

    mocks.readGames.mockResolvedValue([{ ...firstGame, revision: "r2" }]);
    mocks.parsePGN.mockReset().mockResolvedValue({ headers: { event: "Recovered" } });
    await act(async () => root.render(<List revision="r2" />));
    expect(host.querySelector('[data-line-index] [role="button"]')?.textContent).toBe("1Recovered");
    expect(mocks.readGames).toHaveBeenCalledTimes(2);
  },
);

async function renderReveal(
  games: Map<number, GameSelectorRow>,
  revealActivePage = true,
  setPage = vi.fn(),
  total = 10,
) {
  await act(async () =>
    root.render(
      <GameSelector
        games={games}
        setGames={vi.fn()}
        setPage={setPage}
        total={total}
        path={path}
        activePage={8}
        revealActivePage={revealActivePage}
      />,
    ),
  );
}

test("reveal stays off when revealActivePage is omitted", async () => {
  await act(async () =>
    root.render(
      <GameSelector
        games={new Map([[0, { name: "First" }]])}
        setGames={vi.fn()}
        setPage={vi.fn()}
        total={10}
        path={path}
        activePage={8}
      />,
    ),
  );
  expect(mocks.scrollToOffset).not.toHaveBeenCalled();
});

test("reveal is opt-in and repeats after section heights or the visible range change", async () => {
  const games = new Map<number, GameSelectorRow>([[0, { name: "First" }]]);
  await renderReveal(games, false);
  expect(mocks.scrollToOffset).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  await renderReveal(games);
  expect(mocks.getOffsetForIndex).toHaveBeenLastCalledWith(8, "auto");
  expect(mocks.scrollToOffset).toHaveBeenCalledWith(240);
  mocks.scrollToOffset.mockClear();
  await renderReveal(new Map([...games, [8, { name: "Late", section: "Loaded heading" }]]));
  expect(mocks.scrollToOffset).toHaveBeenCalledOnce();
  mocks.scrollToOffset.mockClear();
  mocks.visibleIndices = [7, 8, 9];
  await renderReveal(new Map([...games, [8, { name: "Late", section: "Loaded heading" }]]));
  expect(mocks.scrollToOffset).toHaveBeenCalledOnce();
});

test.each(["wheel", "touchmove", "pointerdown", "keydown", "focusin"])(
  "%s ends the reveal so late headings do not pull the list back",
  async (type) => {
    const games = new Map<number, GameSelectorRow>([[0, { name: "First" }]]);
    await renderReveal(games);
    expect(mocks.scrollToOffset).toHaveBeenCalled();
    const viewport = host.querySelector('[role="list"]')!.parentElement!;
    await act(async () =>
      viewport.dispatchEvent(
        type === "keydown"
          ? new KeyboardEvent(type, { key: "a", bubbles: true })
          : new Event(type, { bubbles: true }),
      ),
    );
    mocks.scrollToOffset.mockClear();
    mocks.visibleIndices = [7, 8, 9];
    await renderReveal(new Map([...games, [8, { name: "Late", section: "Loaded heading" }]]));
    expect(mocks.scrollToOffset).not.toHaveBeenCalled();
  },
);

test("a failed row read during reveal adds no read and never changes the selected position", async () => {
  mocks.visibleIndices = [8];
  mocks.readGames.mockRejectedValue(new Error("Remembered row unavailable"));
  const setPage = vi.fn();
  await renderReveal(new Map([[0, { name: "First" }]]), true, setPage);
  await act(async () => {});
  expect(mocks.readGames).toHaveBeenCalledExactlyOnceWith(path, 8, 8, {
    signal: expect.any(AbortSignal),
  });
  expect(setPage).not.toHaveBeenCalled();
  expect(
    host.querySelector('[data-line-index] [role="button"]')?.getAttribute("aria-current"),
  ).toBe("true");
  expect(notifications.show).toHaveBeenCalledOnce();
});

function renderPageLoader(
  deleteGame: (
    snapshots: {
      index: number;
      stamp: string;
      revision: string;
    }[],
  ) => void | Promise<void>,
  total = 1,
  initialGames = new Map<number, GameSelectorRow>(),
  setPage = vi.fn(),
  onActivate = vi.fn(),
) {
  const observed = { games: initialGames };
  function Harness() {
    const [games, setGames] = useState(initialGames);
    observed.games = games;
    return (
      <GameSelector
        games={games}
        setGames={setGames}
        setPage={setPage}
        onActivate={onActivate}
        total={total}
        path={path}
        activePage={0}
        deleteGames={deleteGame}
      />
    );
  }
  root.render(<Harness />);
  return observed;
}

function deleteButton(): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>('button[aria-label="Partie entfernen"]')!;
}

function confirmButton(): HTMLButtonElement {
  return [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Löschen",
  )! as HTMLButtonElement;
}

test("loads the stamped page through the page callback and submits its identity", async () => {
  const deleteGame = vi.fn().mockResolvedValue(undefined);
  await act(async () => renderPageLoader(deleteGame));

  expect(mocks.readGames).toHaveBeenCalledWith(path, 0, 0, {
    signal: expect.any(AbortSignal),
  });
  expect(host.textContent).toContain("Loaded game");
  await act(async () => deleteButton().click());
  await act(async () => confirmButton().click());

  expect(deleteGame).toHaveBeenCalledWith([
    {
      index: 0,
      stamp: "stamp-first",
      revision: "revision-first",
    },
  ]);
});

const secondGame: StampedGame = {
  ...firstGame,
  pgn: '[Event "Second"]\n\n1. d4 *',
  stamp: "stamp-second",
  revision: "revision-second",
};

function pendingRange(start: number, end: number): Promise<void> {
  const request = mocks.useVirtualPageLoader.mock.results.at(-1)!.value;
  return request(start, end);
}

test("single click selects, non-first double-click and row Enter activate explicit indices", async () => {
  mocks.visibleIndices = [0, 1];
  const setPage = vi.fn();
  const activate = vi.fn();
  await act(async () =>
    root.render(
      <GameSelector
        games={
          new Map([
            [0, { name: "First" }],
            [1, { name: "Second" }],
          ])
        }
        setGames={vi.fn()}
        setPage={setPage}
        onActivate={activate}
        total={2}
        path={path}
        activePage={0}
        deleteGames={vi.fn()}
      />,
    ),
  );
  const rows = host.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]');
  expect(rows).toHaveLength(2);
  expect(rows[1].tabIndex).toBe(0);
  expect(rows[1].hasAttribute("data-move-key-releases-focus")).toBe(true);
  expect(rows[0].getAttribute("aria-current")).toBe("true");
  await act(async () => rows[1].click());
  expect(setPage).toHaveBeenCalledExactlyOnceWith(1);
  expect(activate).not.toHaveBeenCalled();
  await act(async () => {
    rows[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    rows[1].dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }),
    );
    rows[1]
      .parentElement!.querySelector("button")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    rows[1]
      .parentElement!.querySelector("button")!
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(activate.mock.calls).toEqual([[1]]);
  await act(async () => {
    rows[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(activate.mock.calls).toEqual([[1], [1]]);
  expect(setPage).toHaveBeenCalledOnce();
});

test("continues a short page at the next index and merges the whole inclusive range", async () => {
  mocks.visibleIndices = [5, 6, 7];
  mocks.readGames.mockResolvedValueOnce([firstGame, secondGame]).mockResolvedValueOnce([firstGame]);
  const initial = new Map([[0, { name: "Already loaded" }]]);
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(vi.fn(), 8, initial);
  });

  expect(mocks.readGames).toHaveBeenCalledTimes(2);
  expect(mocks.readGames).toHaveBeenNthCalledWith(1, path, 5, 7, expect.anything());
  expect(mocks.readGames).toHaveBeenNthCalledWith(2, path, 7, 7, expect.anything());
  expect([...observed.games.keys()]).toEqual([0, 5, 6, 7]);
  expect(observed.games.get(5)?.identity).toEqual({
    stamp: "stamp-first",
    revision: "revision-first",
  });
  expect(observed.games.get(6)?.identity).toEqual({
    stamp: "stamp-second",
    revision: "revision-second",
  });
  expect(observed.games.get(7)?.identity).toEqual(observed.games.get(5)?.identity);
});

test("stores a middle omission without parsing, notifying, retrying or activating it", async () => {
  mocks.visibleIndices = [0, 1, 2];
  const omitted: StampedGame = {
    pgn: "",
    stamp: "",
    revision: "revision-first",
    present: true,
    omission: "tooLarge",
  };
  mocks.readGames
    .mockResolvedValueOnce([firstGame])
    .mockResolvedValueOnce([omitted])
    .mockResolvedValueOnce([secondGame]);
  mocks.parsePGN
    .mockResolvedValueOnce({ headers: { event: "Readable before" } })
    .mockResolvedValueOnce({ headers: { event: "Readable after" } });
  const setPage = vi.fn();
  const onActivate = vi.fn();
  const deleteGame = vi.fn();
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(deleteGame, 3, new Map(), setPage, onActivate);
  });
  await act(async () => {});

  expect(mocks.readGames.mock.calls.map((call) => call.slice(1, 3))).toEqual([
    [0, 2],
    [1, 2],
    [2, 2],
  ]);
  expect(mocks.parsePGN.mock.calls.map((call) => call[0])).toEqual([firstGame.pgn, secondGame.pgn]);
  expect([...observed.games.keys()]).toEqual([0, 1, 2]);
  expect(observed.games.get(1)).toEqual({
    name: translation.t("Files.GameTooLarge"),
    omission: "tooLarge",
    identity: { stamp: "", revision: "revision-first" },
  });
  expect(host.textContent).toContain("Readable before");
  expect(host.textContent).toContain("Readable after");
  const row = host.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]')[1];
  expect(row.textContent).toBe(`2${translation.t("Files.GameTooLarge")}`);
  expect(row.closest('[data-line-part="line"]')!.querySelector("button")?.disabled).toBe(true);
  await act(async () => {
    row.click();
    row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(setPage).not.toHaveBeenCalled();
  expect(onActivate).not.toHaveBeenCalled();
  expect(deleteGame).not.toHaveBeenCalled();
  expect(notifications.show).not.toHaveBeenCalled();
  expect(mocks.readGames).toHaveBeenCalledTimes(3);
});

test("maps readable and omitted games individually within one returned array", async () => {
  mocks.visibleIndices = [0, 1, 2];
  mocks.readGames.mockResolvedValueOnce([
    firstGame,
    { ...firstGame, pgn: "", stamp: "", omission: "tooLarge" },
    secondGame,
  ]);
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(vi.fn(), 3);
  });
  expect([...observed.games.keys()]).toEqual([0, 1, 2]);
  expect(observed.games.get(1)?.identity).toEqual({ stamp: "", revision: "revision-first" });
  expect(mocks.parsePGN.mock.calls.map((call) => call[0])).toEqual([firstGame.pgn, secondGame.pgn]);
  expect(mocks.readGames).toHaveBeenCalledOnce();
  expect(notifications.show).not.toHaveBeenCalled();
});

test("awaits every header parse in a page before reading the continuation", async () => {
  const headers = deferred<{ headers: { event: string } }>();
  mocks.visibleIndices = [0, 1, 2];
  mocks.readGames.mockResolvedValueOnce([firstGame, secondGame]).mockResolvedValueOnce([firstGame]);
  mocks.parsePGN.mockResolvedValueOnce({ headers: { event: "First parsed" } });
  mocks.parsePGN.mockReturnValueOnce(headers.promise);
  await act(async () => renderPageLoader(vi.fn(), 3));
  const request = pendingRange(0, 2);

  expect(mocks.parsePGN).toHaveBeenCalledTimes(2);
  expect(mocks.readGames).toHaveBeenCalledTimes(1);
  await act(async () => {
    headers.resolve({ headers: { event: "Second parsed" } });
    await request;
  });
  expect(mocks.readGames).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("First parsed");
  expect(host.textContent).toContain("Second parsed");
});

test("passes the same load options and signal to every read and header parse", async () => {
  mocks.visibleIndices = [0, 1, 2];
  mocks.readGames.mockResolvedValueOnce([firstGame]).mockResolvedValueOnce([secondGame, firstGame]);
  await act(async () => renderPageLoader(vi.fn(), 3));

  expect(mocks.readGames).toHaveBeenCalledTimes(2);
  expect(mocks.parsePGN).toHaveBeenCalledTimes(3);
  const options = mocks.readGames.mock.calls[0][3];
  expect(options.signal).toBeInstanceOf(AbortSignal);
  expect(options.signal.aborted).toBe(false);
  for (const call of mocks.readGames.mock.calls) expect(call[3]).toBe(options);
  for (const call of mocks.parsePGN.mock.calls) {
    expect(call[1]).toBeUndefined();
    expect(call[2]).toBe(options);
  }
});

test("stops continuation when the load aborts between pages", async () => {
  const headers = deferred<{ headers: { event: string } }>();
  mocks.visibleIndices = [0, 1, 2];
  mocks.parsePGN.mockReturnValueOnce(headers.promise);
  await act(async () => renderPageLoader(vi.fn(), 3));
  const request = pendingRange(0, 2);
  const signal = mocks.readGames.mock.calls[0][3].signal;
  expect(mocks.parsePGN).toHaveBeenCalledTimes(1);

  await act(async () => root.unmount());
  expect(signal.aborted).toBe(true);
  await act(async () => {
    headers.resolve({ headers: { event: "Late headers" } });
    await expect(request).resolves.toBeUndefined();
  });
  expect(mocks.readGames).toHaveBeenCalledTimes(1);
  expect(notifications.show).not.toHaveBeenCalled();
});

test("stops at an empty continuation page and keeps the preceding rows", async () => {
  mocks.visibleIndices = [];
  mocks.readGames
    .mockResolvedValueOnce([firstGame])
    .mockResolvedValueOnce([])
    .mockRejectedValue(new Error("Unexpected continuation"));
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(vi.fn(), 3);
  });

  expect(mocks.readGames).toHaveBeenCalledTimes(2);
  expect(mocks.readGames).toHaveBeenNthCalledWith(2, path, 1, 2, expect.anything());
  expect([...observed.games.keys()]).toEqual([0]);
});

test("an empty load preserves games identity and does not trigger another load", async () => {
  const unexpectedRetry = deferred<StampedGame[]>();
  mocks.readGames.mockResolvedValueOnce([]).mockReturnValue(unexpectedRetry.promise);
  const initial = new Map<number, GameSelectorRow>();
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(vi.fn(), 1, initial);
  });
  await act(async () => {});

  expect(observed.games).toBe(initial);
  expect(mocks.readGames).toHaveBeenCalledTimes(1);
  expect(mocks.parsePGN).not.toHaveBeenCalled();
});

test.each([
  { label: "ordinary failure", error: new Error("Page read failed"), notifies: true },
  { label: "cancellation", error: cancellationError(), notifies: false },
])(
  "a later page $label discards all rows and resolves the shared promise",
  async ({ error, notifies }) => {
    const expected = notifies
      ? [[{ color: "danger", title: translation.t("Common.Error"), message: error.message }]]
      : [];
    const laterPage = deferred<StampedGame[]>();
    mocks.visibleIndices = [0, 1, 2];
    mocks.readGames.mockResolvedValueOnce([firstGame]).mockReturnValueOnce(laterPage.promise);
    const initial = new Map<number, GameSelectorRow>();
    let observed!: ReturnType<typeof renderPageLoader>;
    await act(async () => {
      observed = renderPageLoader(vi.fn(), 3, initial);
    });
    const request = pendingRange(0, 2);
    expect(mocks.readGames).toHaveBeenCalledTimes(2);
    expect(observed.games).toBe(initial);

    await act(async () => {
      laterPage.reject(error);
      await expect(request).resolves.toBeUndefined();
    });
    expect(observed.games).toBe(initial);
    expect(mocks.readGames).toHaveBeenCalledTimes(2);
    expect(vi.mocked(notifications.show).mock.calls).toEqual(expected);
  },
);

test("a header parse failure keeps sibling rows and marks the failed games unreadable", async () => {
  mocks.visibleIndices = [0, 1, 2];
  const invalidInput = {
    tag: "backend-error",
    category: "invalid-input",
    message: "PGN contains more than one game",
  };
  const generic = new Error("Headers failed");
  mocks.readGames.mockResolvedValueOnce([firstGame, secondGame, firstGame]);
  mocks.parsePGN
    .mockResolvedValueOnce({
      headers: {
        event: "Readable name",
        date: "2027.01.02",
        result: "0-1",
        time_control: "900+10",
      },
    })
    .mockRejectedValueOnce(invalidInput)
    .mockRejectedValueOnce(generic);
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(vi.fn(), 3);
  });

  expect([...observed.games.keys()]).toEqual([0, 1, 2]);
  expect(observed.games.get(0)).toEqual({
    name: "Readable name",
    identity: { stamp: "stamp-first", revision: "revision-first" },
    details: { date: "2027.01.02", result: "0-1", time_control: "900+10" },
  });
  expect(observed.games.get(1)).toEqual({
    name: translation.t("Files.GameUnreadable"),
    omission: "unreadable",
    identity: { stamp: secondGame.stamp, revision: secondGame.revision },
  });
  expect(observed.games.get(2)).toEqual({
    name: translation.t("Files.GameUnreadable"),
    omission: "unreadable",
    identity: { stamp: firstGame.stamp, revision: firstGame.revision },
  });
  expect(host.textContent).toContain("Readable name");
  expect(host.textContent).toContain(translation.t("Files.GameUnreadable"));
  expect(notifications.show).not.toHaveBeenCalled();
});

test("a header parse cancellation discards the page without an unreadable row", async () => {
  mocks.visibleIndices = [0, 1];
  mocks.readGames.mockResolvedValueOnce([firstGame, secondGame]);
  mocks.parsePGN
    .mockResolvedValueOnce({ headers: { event: "First parsed" } })
    .mockRejectedValueOnce(cancellationError());
  const initial = new Map<number, GameSelectorRow>();
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(vi.fn(), 2, initial);
  });

  expect(observed.games).toBe(initial);
  expect(host.textContent).not.toContain(translation.t("Files.GameUnreadable"));
  expect(notifications.show).not.toHaveBeenCalled();
});

test("a header parse failure after abort is silent and returns no unreadable row", async () => {
  const headers = deferred<{ headers: { event: string } }>();
  mocks.visibleIndices = [0, 1];
  mocks.readGames.mockResolvedValueOnce([firstGame, secondGame]);
  mocks.parsePGN.mockReturnValueOnce(headers.promise).mockResolvedValue({
    headers: { event: "Late headers" },
  });
  const initial = new Map<number, GameSelectorRow>();
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(vi.fn(), 2, initial);
  });
  const request = pendingRange(0, 1);
  const signal = mocks.readGames.mock.calls[0][3].signal;
  await act(async () => root.unmount());
  expect(signal.aborted).toBe(true);

  await act(async () => {
    headers.reject(new Error("Headers failed"));
    await expect(request).resolves.toBeUndefined();
  });
  expect(observed.games).toBe(initial);
  expect(notifications.show).not.toHaveBeenCalled();
});

test("an unreadable row selects, activates, and can be deleted (f-20261212-07)", async () => {
  mocks.visibleIndices = [0, 1, 2];
  mocks.readGames.mockResolvedValueOnce([firstGame, secondGame, firstGame]);
  mocks.parsePGN
    .mockResolvedValueOnce({ headers: { event: "Readable before" } })
    .mockRejectedValueOnce({
      tag: "backend-error",
      category: "invalid-input",
      message: "PGN contains more than one game",
    })
    .mockResolvedValueOnce({ headers: { event: "Readable after" } });
  const setPage = vi.fn();
  const onActivate = vi.fn();
  const deleteGame = vi.fn();
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(deleteGame, 3, new Map(), setPage, onActivate);
  });

  expect(observed.games.get(1)).toEqual({
    name: translation.t("Files.GameUnreadable"),
    omission: "unreadable",
    identity: { stamp: secondGame.stamp, revision: secondGame.revision },
  });
  const rows = host.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]');
  expect(rows).toHaveLength(3);
  const unreadable = rows[1];
  expect(unreadable.textContent).toContain(translation.t("Files.GameUnreadable"));
  expect(unreadable.closest('[data-line-part="line"]')!.querySelector("button")?.disabled).toBe(
    false,
  );

  await act(async () => unreadable.click());
  expect(setPage).toHaveBeenCalledExactlyOnceWith(1);
  expect(onActivate).not.toHaveBeenCalled();
  await act(async () => {
    unreadable.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(onActivate.mock.calls).toEqual([[1]]);
  await act(async () => {
    unreadable.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(onActivate.mock.calls).toEqual([[1], [1]]);
  expect(deleteGame).not.toHaveBeenCalled();
  expect(notifications.show).not.toHaveBeenCalled();
});

test("both one-row call sites share a failed load with exactly one notification", async () => {
  const read = deferred<StampedGame[]>();
  const unexpectedRetry = deferred<StampedGame[]>();
  const error = new Error("Single row failed");
  mocks.readGames.mockReturnValueOnce(read.promise).mockReturnValue(unexpectedRetry.promise);
  await act(async () => renderPageLoader(vi.fn()));
  const request = pendingRange(0, 0);
  expect(pendingRange(0, 0)).toBe(request);
  expect(mocks.readGames).toHaveBeenCalledTimes(1);

  await act(async () => {
    read.reject(error);
    await expect(request).resolves.toBeUndefined();
  });
  expect(mocks.readGames).toHaveBeenCalledTimes(1);
  expect(notifications.show).toHaveBeenCalledExactlyOnceWith({
    color: "danger",
    title: translation.t("Common.Error"),
    message: error.message,
  });
});

test("an ordinary read failure after abort is silent and resolves without merging", async () => {
  const read = deferred<StampedGame[]>();
  mocks.readGames.mockReturnValue(read.promise);
  const initial = new Map<number, GameSelectorRow>();
  let observed!: ReturnType<typeof renderPageLoader>;
  await act(async () => {
    observed = renderPageLoader(vi.fn(), 1, initial);
  });
  const request = pendingRange(0, 0);
  const signal = mocks.readGames.mock.calls[0][3].signal;
  await act(async () => root.unmount());
  expect(signal.aborted).toBe(true);

  await act(async () => {
    read.reject(new Error("Native read failed"));
    await expect(request).resolves.toBeUndefined();
  });
  expect(observed.games).toBe(initial);
  expect(mocks.readGames).toHaveBeenCalledTimes(1);
  expect(mocks.parsePGN).not.toHaveBeenCalled();
  expect(notifications.show).not.toHaveBeenCalled();
});

test("keeps the confirmation snapshot when the displayed row changes", async () => {
  const deleteGame = vi.fn().mockResolvedValue(undefined);
  const original = {
    name: "Original row",
    identity: { stamp: "stamp-original", revision: "revision-original" },
  };
  await act(async () => renderSelector(new Map([[0, original]]), deleteGame));
  await act(async () => deleteButton().click());

  await act(async () =>
    renderSelector(
      new Map([
        [
          0,
          {
            name: "Updated row",
            identity: { stamp: "stamp-updated", revision: "revision-updated" },
          },
        ],
      ]),
      deleteGame,
    ),
  );
  expect(host.textContent).toContain("Updated row");
  await act(async () => confirmButton().click());

  expect(deleteGame).toHaveBeenCalledWith([
    {
      index: 0,
      stamp: "stamp-original",
      revision: "revision-original",
    },
  ]);
});

test("an unloaded row cannot open a delete confirmation", async () => {
  const read = deferred<StampedGame[]>();
  mocks.readGames.mockReturnValue(read.promise);
  const deleteGame = vi.fn();
  await act(async () => renderPageLoader(deleteGame));

  expect(deleteButton().disabled).toBe(true);
  expect(host.querySelector('[role="dialog"]')).toBeNull();
  expect(deleteGame).not.toHaveBeenCalled();

  await act(async () => read.resolve([firstGame]));
});

test("keeps an ordinary failure retryable and closes after retry", async () => {
  const firstAttempt = deferred<void>();
  const secondAttempt = deferred<void>();
  const deleteGame = vi
    .fn<(snapshots: { index: number; stamp: string; revision: string }[]) => Promise<void>>()
    .mockReturnValueOnce(firstAttempt.promise)
    .mockReturnValueOnce(secondAttempt.promise);
  const row = {
    name: "Test game",
    identity: { stamp: "stamp-test", revision: "revision-test" },
  };

  try {
    await act(async () => renderSelector(new Map([[0, row]]), deleteGame));
    await act(async () => deleteButton().click());

    const button = confirmButton();
    await act(async () => {
      button.click();
      button.click();
    });
    expect(deleteGame).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(button.disabled).toBe(true);

    await act(async () => firstAttempt.reject(new Error("native rejected at /private/file.pgn")));
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain(
      "Die Aktion konnte nicht abgeschlossen werden. Bitte versuche es erneut.",
    );
    expect(host.textContent).not.toContain("native rejected");
    expect(host.textContent).not.toContain("/private/file.pgn");
    expect(button.disabled).toBe(false);

    await act(async () => confirmButton().click());
    expect(deleteGame).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(confirmButton().disabled).toBe(true);

    await act(async () => secondAttempt.resolve());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    firstAttempt.resolve();
    secondAttempt.resolve();
  }
});

function SectionHarness({
  initial,
  editableSections,
  renamable = false,
  onFileChanged,
}: {
  initial: [number, GameSelectorRow][];
  editableSections: boolean;
  renamable?: boolean;
  onFileChanged?: () => void;
}) {
  const [games, setGames] = useState(new Map(initial));
  return (
    <GameSelector
      games={games}
      setGames={setGames}
      setPage={() => undefined}
      total={initial.length}
      path={path}
      activePage={0}
      editableSections={editableSections}
      renamable={renamable}
      repertoire={renamable}
      onFileChanged={onFileChanged}
    />
  );
}

async function renderSections(
  initial: [number, GameSelectorRow][],
  editableSections = true,
  renamable = false,
  onFileChanged?: () => void,
) {
  await act(async () => {
    root.render(
      <SectionHarness
        initial={initial}
        editableSections={editableSections}
        renamable={renamable}
        onFileChanged={onFileChanged}
      />,
    );
  });
}

const identity = { stamp: "s1", revision: "r1" };

test.each(["reload", "file change", "list reset", "disabled", "unmount"])(
  "%s cancels an active line drag",
  async (reason) => {
    const move = vi.fn().mockResolvedValue(undefined);
    const rows = new Map([[0, { name: "First", identity }]]);
    const render = (changed = false) =>
      root.render(
        reason === "unmount" && changed ? null : (
          <GameSelector
            games={changed && reason === "list reset" ? new Map() : rows}
            setGames={vi.fn()}
            setPage={vi.fn()}
            total={1}
            path={
              changed && reason === "file change" ? { ...path, id: { id: "another-file" } } : path
            }
            activePage={0}
            reloadGeneration={changed && reason === "reload" ? 1 : 0}
            onMoveLines={changed && reason === "disabled" ? undefined : move}
          />
        ),
      );
    await act(async () => render());
    const list = host.querySelector<HTMLElement>('[role="list"]')!;
    list.setPointerCapture = vi.fn();
    list.hasPointerCapture = () => false;
    pointer(list.querySelector('[data-line-index] [role="button"]')!, "pointerdown", 10, 10);
    pointer(window, "pointermove", 20, 10);
    expect(document.querySelector("[data-line-drag-preview]")).not.toBeNull();
    await act(async () => render(true));
    expect(document.querySelector("[data-line-drag-preview]")).toBeNull();
    expect(document.querySelector("[data-line-drop-marker]")).toBeNull();
    pointer(window, "pointerup", 20, 10);
    expect(move).not.toHaveBeenCalled();
  },
);

test("a named section shows its heading above the line that starts it", async () => {
  mocks.visibleIndices = [0, 1];
  await renderSections([
    [0, { name: "First", identity }],
    [1, { name: "Second", section: "mit g3", identity }],
  ]);
  const [first, second] = Array.from(host.querySelectorAll<HTMLElement>('[role="listitem"]'));
  expect(first.textContent).not.toContain("mit g3");
  expect(second.textContent?.startsWith("mit g3")).toBe(true);
  const option = second.querySelector<HTMLElement>('[data-line-index] [role="button"]');
  expect(option?.getAttribute("aria-description")).toBe("mit g3");
});

test("reads the section from the line's headers", async () => {
  mocks.parsePGN.mockResolvedValue({
    headers: { event: "Loaded game", other: { Section: "Aus der Datei" } },
  });
  mocks.readGames.mockResolvedValue([firstGame]);
  await act(async () => {
    renderPageLoader(vi.fn());
  });
  expect(host.textContent).toContain("Aus der Datei");
});

test("training from the menu names the picked chapter or section and closes the menu", async () => {
  mocks.visibleIndices = [0, 1];
  const onTrain = vi.fn();
  await act(async () =>
    root.render(
      <GameSelector
        games={
          new Map([
            [0, { name: "First", identity }],
            [1, { name: "Second", section: "1.d4", identity: { stamp: "s9", revision: "r1" } }],
          ])
        }
        setGames={vi.fn()}
        setPage={vi.fn()}
        total={2}
        path={path}
        activePage={0}
        repertoire
        editableSections
        onTrain={onTrain}
      />,
    ),
  );
  await act(async () =>
    host
      .querySelectorAll('[role="listitem"]')[1]
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="train-section"]')!.click(),
  );
  expect(onTrain).toHaveBeenCalledExactlyOnceWith({ kind: "section", index: 1, stamp: "s9" });
  expect(host.querySelector('[data-testid="section-editor"]')).toBeNull();
});

test("right-clicking a loaded line opens the section editor where allowed", async () => {
  mocks.visibleIndices = [1];
  await renderSections([
    [0, { name: "First", identity }],
    [1, { name: "Second", section: "", identity }],
  ]);
  const slot = host.querySelector<HTMLElement>('[role="listitem"]')!;
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: 40,
    clientY: 50,
  });
  await act(async () => slot.dispatchEvent(event));
  expect(event.defaultPrevented).toBe(true);
  expect(JSON.parse(host.querySelector('[data-testid="section-editor"]')!.textContent!)).toEqual({
    index: 1,
    section: "",
    stamp: "s1",
    revision: "r1",
    x: 40,
    y: 50,
    nameFirst: false,
    sections: true,
  });
});

test("a repertoire's paused chapter is marked and its menu offers to resume it", async () => {
  mocks.visibleIndices = [0, 1];
  // `renamable` makes the harness a repertoire's list.
  await renderSections(
    [
      [0, { name: "First", identity }],
      [1, { name: "Second", identity, trainingPaused: true }],
    ],
    true,
    true,
  );
  const [first, second] = Array.from(host.querySelectorAll<HTMLElement>('[role="listitem"]'));
  expect(first.querySelector("[data-training-paused]")).toBeNull();
  expect(second.querySelector('[data-training-paused="all"]')).not.toBeNull();
  await act(async () =>
    second.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  expect(editorTarget()).toMatchObject({ index: 1, trainingPaused: true });
  // Resumed: the row loses its mark and takes the written stamp.
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="training-saved"]')!.click(),
  );
  const resumed = host.querySelectorAll<HTMLElement>('[role="listitem"]')[1];
  expect(resumed.querySelector("[data-training-paused]")).toBeNull();
  // Paused again from the menu: the mark comes back.
  await act(async () =>
    resumed.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  expect(editorTarget()).toMatchObject({ index: 1, trainingPaused: false, stamp: "s2" });
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-testid="training-saved"]')!.click(),
  );
  expect(
    host
      .querySelectorAll<HTMLElement>('[role="listitem"]')[1]
      .querySelector('[data-training-paused="all"]'),
  ).not.toBeNull();
});

test("a repertoire's list reads a chapter's pause from its tags", async () => {
  mocks.parsePGN.mockResolvedValue({
    headers: { event: "Loaded game", other: { Training: " Paused " } },
  });
  mocks.readGames.mockResolvedValue([firstGame]);
  const observed = { games: new Map<number, GameSelectorRow>() };
  function Harness() {
    const [games, setGames] = useState(new Map<number, GameSelectorRow>());
    observed.games = games;
    return (
      <GameSelector
        games={games}
        setGames={setGames}
        setPage={vi.fn()}
        total={1}
        path={path}
        activePage={0}
        repertoire
      />
    );
  }
  await act(async () => root.render(<Harness />));
  await vi.waitFor(() => expect(observed.games.get(0)?.trainingPaused).toBe(true));
});

test("a games file's rows carry no pause, even with the tag", async () => {
  mocks.parsePGN.mockResolvedValue({
    headers: { event: "Loaded game", other: { Training: "paused" } },
  });
  mocks.readGames.mockResolvedValue([firstGame]);
  const observed = await act(async () => renderPageLoader(vi.fn()));
  expect(observed.games.get(0)?.trainingPaused).toBeUndefined();
});

function sectionButton() {
  return host.querySelector<HTMLButtonElement>('[data-line-part="line"] button');
}

test.each([
  ["without a section goes straight to naming", undefined, "Abschnitt hier beginnen", true],
  ["that starts a section opens the choices", "mit g3", "Abschnitt", false],
])("the icon on a line %s", async (_name, section, label, nameFirst) => {
  await renderSections([[0, { name: "First", section, identity }]]);
  const button = sectionButton()!;
  expect(button.getAttribute("aria-label")).toBe(label);
  button.getBoundingClientRect = () => ({ left: 11, bottom: 22 }) as DOMRect;
  await act(async () => button.click());
  expect(editorTarget()).toMatchObject({ index: 0, x: 11, y: 22, nameFirst });
  expect(editorTarget().section).toBe(section);
});

test("clicking the icon does not select or open the line", async () => {
  const setPage = vi.fn();
  const activate = vi.fn();
  await act(async () => {
    root.render(
      <GameSelector
        games={new Map([[0, { name: "First", identity }]])}
        setGames={vi.fn()}
        setPage={setPage}
        onActivate={activate}
        total={1}
        path={path}
        activePage={0}
        editableSections
      />,
    );
  });
  const button = sectionButton()!;
  await act(async () => {
    button.click();
    button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(setPage).not.toHaveBeenCalled();
  expect(activate).not.toHaveBeenCalled();
});

test("the row actions sit beside the row control, never inside it", async () => {
  await act(async () => {
    root.render(
      <GameSelector
        games={new Map([[0, { name: "First", identity }]])}
        setGames={vi.fn()}
        setPage={vi.fn()}
        deleteGames={vi.fn()}
        total={1}
        path={path}
        activePage={0}
        editableSections
      />,
    );
  });
  expect(host.querySelector('[role="list"] > [role="listitem"]')).not.toBeNull();
  const control = host.querySelector<HTMLElement>('[data-line-index="0"] [role="button"]')!;
  expect(control.getAttribute("aria-current")).toBe("true");
  expect(control.querySelector("button, [role='button']")).toBeNull();
  const actions = [...host.querySelectorAll<HTMLButtonElement>('[data-line-part="line"] button')];
  expect(actions.map((button) => button.getAttribute("aria-label"))).toEqual([
    "Partie entfernen",
    "Abschnitt hier beginnen",
  ]);
  for (const action of actions) expect(control.contains(action)).toBe(false);
});

test("Space selects the row like a click and Enter opens it", async () => {
  const setPage = vi.fn();
  const activate = vi.fn();
  await act(async () => {
    root.render(
      <GameSelector
        games={new Map([[0, { name: "First", identity }]])}
        setGames={vi.fn()}
        setPage={setPage}
        onActivate={activate}
        total={1}
        path={path}
        activePage={1}
      />,
    );
  });
  const control = host.querySelector<HTMLElement>('[data-line-index="0"] [role="button"]')!;
  expect(control.getAttribute("aria-current")).toBeNull();
  const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
  await act(async () => control.dispatchEvent(space));
  expect(space.defaultPrevented).toBe(true);
  expect(setPage).toHaveBeenCalledWith(0);
  expect(activate).not.toHaveBeenCalled();
  await act(async () =>
    control.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(activate).toHaveBeenCalledWith(0);
  expect(setPage).toHaveBeenCalledTimes(1);
});

test.each([
  ["a list without section editing", { name: "First", identity }, false],
  ["a line that has no identity yet", { name: "First" }, true],
])("%s shows no section icon", async (_name, row, editable) => {
  await renderSections([[0, row as GameSelectorRow]], editable as boolean);
  expect(sectionButton()).toBeNull();
});

test.each([
  ["a list without section editing", { name: "First", identity }, false],
  ["a line that has no identity yet", { name: "First" }, true],
])("right-clicking %s opens nothing", async (_name, row, editable) => {
  await renderSections([[0, row as GameSelectorRow]], editable as boolean);
  const slot = host.querySelector<HTMLElement>('[role="listitem"]')!;
  await act(async () =>
    slot.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  expect(host.querySelector('[data-testid="section-editor"]')).toBeNull();
});

test("a section reserves its space, and only a change of that space re-measures", async () => {
  mocks.visibleIndices = [0, 1, 2, 3];
  await renderSections([
    [0, { name: "First", section: "", identity }],
    [1, { name: "Second", section: "", identity }],
    [2, { name: "Third", section: "Benannt", identity }],
    [3, { name: "Fourth", identity }],
  ]);
  const [unnamedFirst, gap, named, plain] = [0, 1, 2, 3].map(mocks.estimateSize);
  expect(unnamedFirst).toBe(plain);
  expect(gap).toBeGreaterThan(plain);
  expect(named).toBeGreaterThan(gap);
  expect(mocks.measure).toHaveBeenCalled();
});

async function renderAnchor(
  sections: [number, string][] = [],
  revealActivePage = false,
  total = 10,
) {
  await renderReveal(
    new Map(
      Array.from({ length: total }, (_, index) => [
        index,
        { name: `Game ${index}`, section: new Map(sections).get(index) },
      ]),
    ),
    revealActivePage,
    vi.fn(),
    total,
  );
}

function anchorViewport() {
  return host.querySelector<HTMLElement>('[role="list"]')!.parentElement!;
}

test.each([
  ["above, straddling and below", 45, 109],
  ["at the top boundary without batch over-correction", 30, 56],
])("section anchor counts pre-batch starts %s", async (_name, offset, target) => {
  mocks.modelMeasurements = true;
  await renderAnchor();
  anchorViewport().scrollTop = offset;
  mocks.scrollToOffset.mockClear();
  mocks.scrollToOffset.mockImplementationOnce(() => {
    // The write must see the committed height, rather than the old 300px maximum.
    expect(host.querySelector<HTMLElement>('[role="list"]')!.style.height).toBe("402px");
  });
  await renderAnchor([
    [0, "First"],
    [1, "Second"],
    [2, "Third"],
  ]);
  expect(mocks.scrollToOffset).toHaveBeenCalledExactlyOnceWith(target);
});

test("section anchor commits its correction before a queued page can render with the remeasure", async () => {
  mocks.modelMeasurements = true;
  await renderAnchor();
  anchorViewport().scrollTop = 150;
  mocks.scrollToOffset.mockClear();
  mocks.scrollToOffset.mockImplementation((offset: number) => {
    anchorViewport().scrollTop = offset;
  });
  const batch = (sections: number) =>
    new Map<number, GameSelectorRow>(
      Array.from({ length: 10 }, (_, index) => [
        index,
        { name: `Game ${index}`, section: index < sections ? `Section ${index}` : undefined },
      ]),
    );
  const growth = (index: number) => mocks.estimateSize(index) - 30;
  const selector = (games: Map<number, GameSelectorRow>) => (
    <GameSelector
      games={games}
      setGames={vi.fn()}
      setPage={vi.fn()}
      total={10}
      path={path}
      activePage={8}
      revealActivePage={false}
    />
  );
  act(() => {
    // Once the section commit returns, a page already queued behind it may render next; the
    // correction must be in place by then, or that page renders together with the remeasure.
    flushSync(() => root.render(selector(batch(1))));
    expect(anchorViewport().scrollTop).toBe(150 + growth(0));
    root.render(selector(batch(2)));
  });
  await act(async () => {});
  expect(anchorViewport().scrollTop).toBe(150 + growth(0) + growth(1));
  expect(growth(0) + growth(1)).toBeGreaterThan(0);
});

test("section anchor leaves changes at or below the viewport offset alone", async () => {
  mocks.modelMeasurements = true;
  await renderAnchor();
  anchorViewport().scrollTop = 30;
  await renderAnchor([
    [1, "At the top"],
    [2, "Below"],
  ]);
  expect(mocks.scrollToOffset).not.toHaveBeenCalled();
});

test.each([false, true])(
  "section anchor handles a lost section, removed row: %s",
  async (removed) => {
    mocks.modelMeasurements = true;
    await renderAnchor([[1, "Heading"]]);
    anchorViewport().scrollTop = 100;
    mocks.scrollToOffset.mockClear();
    if (removed) {
      await renderReveal(new Map([[0, { name: "First" }]]), false);
    } else await renderAnchor();
    expect(mocks.scrollToOffset).toHaveBeenCalledExactlyOnceWith(62);
  },
);

test.each(["wheel", "touchmove", "pointerdown", "keydown", "focusin"])(
  "section anchor drops a pending correction on %s before the height commits",
  async (type) => {
    mocks.modelMeasurements = true;
    await renderAnchor();
    anchorViewport().scrollTop = 45;
    mocks.measure.mockImplementationOnce(() => {
      expect(host.querySelector<HTMLElement>('[role="list"]')!.style.height).toBe("300px");
      expect(mocks.scrollToOffset).not.toHaveBeenCalled();
      anchorViewport().dispatchEvent(new Event(type, { bubbles: true }));
    });
    await renderAnchor([[0, "Heading"]]);
    expect(mocks.scrollToOffset).not.toHaveBeenCalled();
  },
);

test("section anchor yields to reveal, which repeats with committed geometry and an unchanged range", async () => {
  mocks.modelMeasurements = true;
  await renderAnchor([], true);
  anchorViewport().scrollTop = 45;
  mocks.scrollToOffset.mockClear();
  mocks.getOffsetForIndex.mockImplementation(() => [
    Number.parseFloat(host.querySelector<HTMLElement>('[role="list"]')!.style.height) - 60,
    "auto",
  ]);
  await renderAnchor([[0, "Heading"]], true);
  expect(mocks.scrollToOffset.mock.calls.map(([offset]) => offset)).toEqual([240, 266]);
  expect(mocks.visibleIndices).toEqual([0]);
});

test.each([false, true])(
  "section anchor skips font changes, simultaneous section change: %s",
  async (section) => {
    mocks.modelMeasurements = true;
    await renderAnchor();
    anchorViewport().scrollTop = 45;
    mocks.measure.mockClear();
    await act(async () => {
      getDefaultStore().set(fontSizeAtom, 125);
      await renderAnchor(section ? [[0, "Heading"]] : []);
    });
    expect(mocks.measure).toHaveBeenCalledOnce();
    expect(mocks.scrollToOffset).not.toHaveBeenCalled();
  },
);

test("section anchor skips a total change in the same commit", async () => {
  mocks.modelMeasurements = true;
  await renderAnchor();
  anchorViewport().scrollTop = 45;
  await renderAnchor([[0, "Heading"]], false, 11);
  expect(mocks.scrollToOffset).not.toHaveBeenCalled();
});

async function openEditor(index: number) {
  const slot = host.querySelectorAll<HTMLElement>('[role="listitem"]')[index];
  await act(async () =>
    slot.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
}

async function click(testId: string) {
  await act(async () => host.querySelector<HTMLElement>(`[data-testid="${testId}"]`)!.click());
}

function editorTarget() {
  return JSON.parse(host.querySelector('[data-testid="section-editor"]')!.textContent!);
}

test("a renamable list offers renaming without the section items where sections are fixed", async () => {
  mocks.visibleIndices = [0];
  await renderSections([[0, { name: "First", identity }]], false, true);
  // A filtered list has no section icon, but its rows still open the menu.
  expect(sectionButton()).toBeNull();
  await openEditor(0);
  expect(editorTarget()).toMatchObject({ index: 0, sections: false });
  expect(host.querySelector('[data-testid="rename"]')).not.toBeNull();
});

test("a list without renaming or sections opens no menu", async () => {
  mocks.visibleIndices = [0];
  await renderSections([[0, { name: "First", identity }]], false, false);
  await openEditor(0);
  expect(host.querySelector('[data-testid="section-editor"]')).toBeNull();
});

test("a renamed chapter shows its new name and idea at once", async () => {
  mocks.visibleIndices = [0, 1];
  await renderSections(
    [
      [0, { name: "First", identity }],
      [1, { name: "Second", idea: "Alt", identity }],
    ],
    true,
    true,
  );
  await openEditor(1);
  await click("rename");
  expect(host.querySelector('[data-testid="section-editor"]')).toBeNull();
  expect(JSON.parse(host.querySelector('[data-testid="rename-modal"]')!.textContent!)).toEqual({
    index: 1,
    stamp: "s1",
    revision: "r1",
  });
  await click("renamed");
  expect(host.textContent).toContain("Neuer Name");
  expect(host.textContent).toContain("Idee");
  expect(host.textContent).not.toContain("Alt");
  // The other line takes the file's new revision, as after a section write.
  await openEditor(0);
  expect(editorTarget()).toMatchObject({ index: 0, stamp: "s1", revision: "r2" });
});

test.each(["renamed-unconfirmed", "rename-refresh"])(
  "%s tells the owner and reloads the list from the file",
  async (button) => {
    mocks.visibleIndices = [0];
    mocks.readGames.mockResolvedValue([firstGame]);
    const fileChanged = vi.fn();
    await renderSections([[0, { name: "First", identity }]], true, true, fileChanged);
    await openEditor(0);
    await click("rename");
    mocks.readGames.mockClear();
    await click(button);
    expect(fileChanged).toHaveBeenCalledOnce();
    expect(mocks.readGames).toHaveBeenCalled();
  },
);

test("a confirmed rename tells the owner the file changed", async () => {
  mocks.visibleIndices = [0];
  const fileChanged = vi.fn();
  await renderSections([[0, { name: "First", identity }]], true, true, fileChanged);
  await openEditor(0);
  await click("rename");
  await click("renamed");
  expect(fileChanged).toHaveBeenCalledOnce();
});

test("a plain game list offers no renaming", async () => {
  mocks.visibleIndices = [0];
  await act(async () => {
    root.render(
      <GameSelector
        games={new Map([[0, { name: "First", identity }]])}
        setGames={vi.fn()}
        setPage={vi.fn()}
        total={1}
        path={path}
        activePage={0}
        editableSections
        renamable
      />,
    );
  });
  await openEditor(0);
  expect(host.querySelector('[data-testid="rename"]')).toBeNull();
});

test("a saved section appears at once and every line takes the file's new revision", async () => {
  mocks.visibleIndices = [0, 1];
  await renderSections([
    [0, { name: "First", identity }],
    [1, { name: "Second", identity }],
  ]);
  await openEditor(1);
  mocks.measure.mockClear();
  await click("saved");
  expect(mocks.measure).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Neu");
  expect(editorTarget()).toMatchObject({ index: 1, stamp: "s1", revision: "r1" });

  await openEditor(1);
  expect(mocks.measure).toHaveBeenCalledOnce();
  expect(editorTarget()).toMatchObject({ index: 1, section: "Neu", stamp: "s2", revision: "r2" });
  await openEditor(0);
  expect(editorTarget()).toMatchObject({ index: 0, stamp: "s1", revision: "r2" });
});

test("a line read at an older revision does not advance with a save", async () => {
  mocks.visibleIndices = [0, 1];
  await renderSections([
    [0, { name: "Old", identity: { stamp: "s0", revision: "r0" } }],
    [1, { name: "Second", identity }],
  ]);
  await openEditor(1);
  await click("saved");
  await openEditor(0);
  expect(editorTarget()).toMatchObject({ index: 0, stamp: "s0", revision: "r0" });
});

test.each(["saved-unconfirmed", "refresh"])("%s reloads the list from the file", async (button) => {
  mocks.visibleIndices = [0];
  mocks.readGames.mockResolvedValue([firstGame]);
  await renderSections([[0, { name: "First", identity }]]);
  await openEditor(0);
  await click(button);
  expect(mocks.readGames).toHaveBeenCalled();
  expect(host.textContent).toContain("Loaded game");
});

test("row index uses the index CSS module class with dimmed colour and no opacity dimming", async () => {
  await act(async () => renderSelector(new Map([[0, { name: "First" }]]), vi.fn()));
  const row = host.querySelector('[data-line-index] [role="button"]')!;
  const indexEl = row.querySelector("p")!;
  expect(indexEl.textContent).toBe("1");
  expect(indexEl.classList.contains(classes.index)).toBe(true);
  expect(indexEl.style.opacity).toBe("");
  expect(indexEl.style.color).toBe("var(--mantine-color-dimmed)");
  expect(getComputedStyle(indexEl).opacity).not.toBe("0.5");
});

describe("line drag to a database", () => {
  const database = {
    key: "db",
    database: { id: { id: "db" }, kind: "database" as const },
    title: "Games",
    eligible: true,
  };
  const dragRows = new Map<number, GameSelectorRow>([
    [0, { name: "First", section: "Opening", identity }],
    [1, { name: "Second", identity }],
    [2, { name: "Huge", omission: "tooLarge", identity }],
    [3, { name: "Unreadable", omission: "unreadable", identity }],
    [4, { name: "Absent" }],
  ]);
  let databaseRow: HTMLElement;
  let hit: Element | null;
  let restore: () => void;
  let unregister: () => void;

  beforeEach(() => {
    mocks.visibleIndices = [0, 1, 2, 3, 4, 5];
    // Row 5 is never loaded.
    mocks.readGames.mockImplementation(() => new Promise(() => {}));
    databaseRow = document.createElement("div");
    databaseRow.dataset.databaseDrop = "db";
    document.body.append(databaseRow);
    hit = null;
    restore = stubElementFromPoint(() => hit);
    unregister = registerDatabaseDropTargets([database]);
  });
  afterEach(() => {
    unregister();
    restore();
    databaseRow.remove();
  });

  async function renderList(props: Partial<ComponentProps<typeof GameSelector>>) {
    await act(async () =>
      root.render(
        <GameSelector
          games={dragRows}
          setGames={vi.fn()}
          setPage={vi.fn()}
          total={6}
          path={path}
          activePage={0}
          {...props}
        />,
      ),
    );
    const viewport = host.firstElementChild as HTMLElement;
    viewport.getBoundingClientRect = () => DOMRect.fromRect({ width: 300, height: 400 });
  }
  const line = (index: number) =>
    host.querySelector<HTMLElement>(`[data-line-index="${index}"] [data-line-part="line"]`)!;
  const preview = () => document.querySelector("[data-line-drag-preview]");
  const marker = () => document.querySelector<HTMLElement>("[data-line-drop-marker]");
  const highlighted = () => databaseRow.hasAttribute("data-drop-highlight");

  async function dragTo(source: Element, target: Element | null, x: number) {
    hit = target;
    const seen = await drag(
      source,
      () => ({
        preview: preview() !== null,
        marker: marker() !== null && !marker()!.hidden,
        highlighted: highlighted(),
      }),
      x,
    );
    expect(preview()).toBeNull();
    expect(highlighted()).toBe(false);
    return seen;
  }

  test("without either callback no controller is attached", async () => {
    const added = vi.spyOn(HTMLElement.prototype, "addEventListener");
    await renderList({});
    expect(added.mock.calls.filter(([type]) => type === "pointerdown")).toEqual([]);
    added.mockRestore();
    expect(await dragTo(line(1), databaseRow, 500)).toEqual({
      preview: false,
      marker: false,
      highlighted: false,
    });
  });

  test("a list that cannot reorder copies over a database and does nothing inside the list", async () => {
    const onCopyGame = vi.fn();
    await renderList({ onCopyGame });
    expect(await dragTo(line(1), line(0), 50)).toEqual({
      preview: true,
      marker: false,
      highlighted: false,
    });
    expect(onCopyGame).not.toHaveBeenCalled();
    expect((await dragTo(line(1), databaseRow, 500)).highlighted).toBe(true);
    expect(onCopyGame).toHaveBeenCalledExactlyOnceWith(
      { index: 1, stamp: "s1", revision: "r1" },
      database,
    );
  });

  test("a repertoire line copies over a database and moves inside the list, never both", async () => {
    const onCopyGame = vi.fn();
    const onMoveLines = vi.fn().mockResolvedValue(undefined);
    await renderList({ onCopyGame, onMoveLines });
    expect(await dragTo(line(1), databaseRow, 500)).toEqual({
      preview: true,
      marker: false,
      highlighted: true,
    });
    expect(onCopyGame).toHaveBeenCalledOnce();
    expect(onMoveLines).not.toHaveBeenCalled();

    onCopyGame.mockClear();
    const slot = line(0).parentElement!;
    expect(await dragTo(line(1), slot, 50)).toMatchObject({ marker: true, highlighted: false });
    expect(onMoveLines).toHaveBeenCalledOnce();
    expect(onCopyGame).not.toHaveBeenCalled();
  });

  test("a section heading never targets a database", async () => {
    const onCopyGame = vi.fn();
    const onMoveLines = vi.fn().mockResolvedValue(undefined);
    await renderList({ onCopyGame, onMoveLines });
    const heading = host.querySelector('[data-line-part="section"]')!;
    expect(await dragTo(heading, databaseRow, 500)).toEqual({
      preview: true,
      marker: false,
      highlighted: false,
    });
    expect(onCopyGame).not.toHaveBeenCalled();
    expect(onMoveLines).not.toHaveBeenCalled();
    // Without reordering a heading starts no drag at all.
    await renderList({ onCopyGame });
    expect(
      await dragTo(host.querySelector('[data-line-part="section"]')!, databaseRow, 500),
    ).toEqual({
      preview: false,
      marker: false,
      highlighted: false,
    });
  });

  test("an ineligible database takes no line", async () => {
    unregister();
    unregister = registerDatabaseDropTargets([{ ...database, eligible: false }]);
    const onCopyGame = vi.fn();
    await renderList({ onCopyGame });
    expect(await dragTo(line(1), databaseRow, 500)).toEqual({
      preview: true,
      marker: false,
      highlighted: false,
    });
    expect(onCopyGame).not.toHaveBeenCalled();
  });

  test.each([
    ["an oversized", 2],
    ["an unreadable", 3],
    ["an absent", 4],
    ["an unloaded", 5],
  ])("%s row starts no database drag", async (_label, index) => {
    const onCopyGame = vi.fn();
    await renderList({ onCopyGame });
    expect((await dragTo(line(index), databaseRow, 500)).preview).toBe(false);
    expect(onCopyGame).not.toHaveBeenCalled();
  });
});

describe("the list stays within the native read limit", () => {
  const manyGames = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      ...firstGame,
      pgn: `Game ${index}`,
      stamp: `stamp-${index}`,
    }));
  // Page reads and row-title parses are both native reads; count them together.
  const native = { inFlight: 0, max: 0 };
  const parseSignals: AbortSignal[] = [];
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  async function counted<T>(work: () => T): Promise<T> {
    native.inFlight += 1;
    native.max = Math.max(native.max, native.inFlight);
    try {
      await tick();
      return work();
    } finally {
      native.inFlight -= 1;
    }
  }

  function trackNativeReads(games: StampedGame[]) {
    native.inFlight = 0;
    native.max = 0;
    parseSignals.length = 0;
    mocks.readGames
      .mockReset()
      .mockImplementation((_path, start: number, end: number) =>
        counted(() => games.slice(start, end + 1)),
      );
    mocks.parsePGN
      .mockReset()
      .mockImplementation((pgn: string, _fen: undefined, options?: { signal?: AbortSignal }) => {
        if (options?.signal) parseSignals.push(options.signal);
        return counted(() => ({ headers: { event: pgn } }));
      });
  }

  async function settle() {
    await act(async () => {
      for (let round = 0; round < 1000; round += 1) {
        await tick();
        if (native.inFlight === 0 && round > 5) break;
      }
    });
  }

  function List({
    total,
    generation = 0,
    initial = new Map<number, GameSelectorRow>(),
  }: {
    total: number;
    generation?: number;
    initial?: Map<number, GameSelectorRow>;
  }) {
    const [rows, setRows] = useState(initial);
    return (
      <GameSelector
        games={rows}
        setGames={setRows}
        setPage={vi.fn()}
        total={total}
        path={path}
        activePage={0}
        reloadGeneration={generation}
      />
    );
  }

  test("a first load of many rows reads a few at a time and finishes every row", async () => {
    const games = manyGames(40);
    trackNativeReads(games);
    mocks.visibleIndices = games.map((_, index) => index);
    await act(async () => root.render(<List total={40} />));
    await settle();
    expect(native.inFlight).toBe(0);
    expect(native.max).toBeGreaterThan(1);
    expect(native.max).toBeLessThanOrEqual(4);
    expect(host.textContent).toContain("Game 0");
    expect(host.textContent).toContain("Game 39");
  });

  test("scrolling across many ranges shares one limit, and ranges scrolled past still finish", async () => {
    const games = manyGames(300);
    trackNativeReads(games);
    mocks.visibleIndices = Array.from({ length: 10 }, (_, index) => index);
    await act(async () => root.render(<List total={300} />));
    // A fast drag: a new visible range every frame while earlier ranges are still loading.
    for (let window = 1; window < 30; window += 1) {
      mocks.visibleIndices = Array.from({ length: 10 }, (_, index) => window * 10 + index);
      await act(async () => mocks.notify());
    }
    await settle();
    expect(native.inFlight).toBe(0);
    expect(native.max).toBeLessThanOrEqual(4);
    const starts = new Set(mocks.readGames.mock.calls.map((call) => call[1]));
    for (let window = 0; window < 30; window += 1) expect(starts).toContain(window * 10);
    expect(mocks.parsePGN).toHaveBeenCalledWith("Game 5", undefined, expect.anything());
    expect(mocks.parsePGN).toHaveBeenCalledWith("Game 295", undefined, expect.anything());
  });

  test("a reload re-reads every loaded row a few at a time", async () => {
    const games = manyGames(40);
    trackNativeReads(games);
    mocks.visibleIndices = games.map((_, index) => index);
    const loaded = new Map(games.map((_, index) => [index, { name: `Old ${index}` }]));
    await act(async () => root.render(<List total={40} initial={loaded} />));
    expect(mocks.parsePGN).not.toHaveBeenCalled();
    await act(async () => root.render(<List total={40} initial={loaded} generation={1} />));
    await settle();
    expect(mocks.parsePGN).toHaveBeenCalledTimes(40);
    expect(native.max).toBeGreaterThan(1);
    expect(native.max).toBeLessThanOrEqual(4);
    expect(host.textContent).toContain("Game 39");
    expect(host.textContent).not.toContain("Old 39");
  });

  test("row parses still waiting when the list closes start already cancelled", async () => {
    const games = manyGames(40);
    trackNativeReads(games);
    // The first parses hold their places until the list has closed, so the later ones are still
    // waiting then whatever the timer order; a parse that finished freed its place for the next,
    // which made the count started before the close vary (f-20261206-02).
    const held = deferred<void>();
    mocks.parsePGN.mockImplementation(
      async (pgn: string, _fen: undefined, options?: { signal?: AbortSignal }) => {
        if (options?.signal) parseSignals.push(options.signal);
        native.inFlight += 1;
        native.max = Math.max(native.max, native.inFlight);
        try {
          await held.promise;
          return { headers: { event: pgn } };
        } finally {
          native.inFlight -= 1;
        }
      },
    );
    mocks.visibleIndices = games.map((_, index) => index);
    await act(async () => root.render(<List total={40} />));
    // Let the page reads finish and the parses fill the limit, then close the list.
    for (let round = 0; round < 100 && parseSignals.length < 4; round += 1) {
      await act(async () => tick());
    }
    const startedOpen = parseSignals.length;
    expect(startedOpen).toBe(4);
    await act(async () => root.unmount());
    held.resolve();
    await settle();
    expect(native.max).toBeLessThanOrEqual(4);
    const startedAfterClose = parseSignals.slice(startedOpen);
    expect(startedAfterClose.length).toBeGreaterThan(0);
    expect(startedAfterClose.every((signal) => signal.aborted)).toBe(true);
    root = createRoot(host);
  });
});

test("a filtered list reads, sizes and reveals its games by their place in the file", async () => {
  mocks.visibleIndices = [0, 1, 2];
  mocks.readGames.mockImplementation(async (_path, start: number, end: number) =>
    Array.from({ length: end - start + 1 }, () => firstGame),
  );
  await act(async () =>
    root.render(
      <GameSelector
        games={new Map([[2, { name: "Filtered out", section: "Heading" }]])}
        setGames={vi.fn()}
        setPage={vi.fn()}
        total={100}
        shown={[20, 60, 61]}
        path={path}
        activePage={60}
        revealActivePage
      />,
    ),
  );
  expect(
    [...host.querySelectorAll("[data-line-index]")].map((row) =>
      row.getAttribute("data-line-index"),
    ),
  ).toEqual(["20", "60", "61"]);
  // One read per run of neighbours, not the whole stretch between them.
  expect(mocks.readGames.mock.calls.map(([, start, end]) => [start, end])).toEqual([
    [20, 20],
    [60, 61],
  ]);
  expect(mocks.getOffsetForIndex).toHaveBeenLastCalledWith(1, "auto");
  // Row 2 is game 61: the heading of game 2 takes no space there.
  expect(mocks.estimateSize(2)).toBe(30);
});

test("an ordered list shows its games in that order and reads them in runs of the file", async () => {
  mocks.visibleIndices = [0, 1, 2, 3];
  mocks.readGames.mockImplementation(async (_path, start: number, end: number) =>
    Array.from({ length: end - start + 1 }, () => firstGame),
  );
  await act(async () =>
    root.render(
      <GameSelector
        games={new Map()}
        setGames={vi.fn()}
        setPage={vi.fn()}
        total={100}
        shown={[99, 98, 40, 97]}
        path={path}
        activePage={99}
      />,
    ),
  );
  expect(
    [...host.querySelectorAll("[data-line-index]")].map((row) =>
      row.getAttribute("data-line-index"),
    ),
  ).toEqual(["99", "98", "40", "97"]);
  const reads = new Set(
    mocks.readGames.mock.calls.map(([, start, end]) => `${String(start)}-${String(end)}`),
  );
  expect(reads).toEqual(new Set(["40-40", "97-99"]));
});

test("Shift+click selects what stands between two rows of an ordered list", async () => {
  mocks.visibleIndices = [0, 1, 2, 3];
  const identity = { stamp: "s", revision: "r" };
  const order = [9, 2, 7, 5];
  await act(async () =>
    root.render(
      <GameSelector
        games={new Map(order.map((index) => [index, { name: `Game ${index}`, identity }]))}
        setGames={vi.fn()}
        setPage={vi.fn()}
        total={10}
        shown={order}
        path={path}
        activePage={0}
        selectable
      />,
    ),
  );
  const click = (index: number, shiftKey: boolean) =>
    act(async () =>
      host
        .querySelector(`[data-line-index="${index}"] [role="button"]`)!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: !shiftKey, shiftKey })),
    );
  await click(9, false);
  await click(7, true);
  const selected = [...host.querySelectorAll("[data-line-index]")]
    .filter((row) => row.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked)
    .map((row) => row.getAttribute("data-line-index"));
  expect(selected).toEqual(["9", "2", "7"]);
});

test("details show the result, the time control and the known part of the date, when asked for", async () => {
  mocks.visibleIndices = [0, 1];
  const games = new Map<number, GameSelectorRow>([
    [
      0,
      { name: "A - B", details: { date: "2027.01.02", result: "1/2-1/2", time_control: "900+10" } },
    ],
    [1, { name: "C - D", details: { date: "2026.??.??", result: "*" } }],
  ]);
  const render = (showDetails: boolean) =>
    act(async () =>
      root.render(
        <GameSelector
          games={games}
          setGames={vi.fn()}
          setPage={vi.fn()}
          total={2}
          path={path}
          activePage={0}
          showDetails={showDetails}
        />,
      ),
    );
  const cells = () =>
    [...host.querySelectorAll(`.${classes.details}`)].map((details) =>
      [...details.children].map((cell) => cell.textContent),
    );
  await render(true);
  expect(cells()).toEqual([
    ["½-½", "15+10", "2027.01.02"],
    ["", "", "2026"],
  ]);
  await render(false);
  expect(cells()).toEqual([]);
});
