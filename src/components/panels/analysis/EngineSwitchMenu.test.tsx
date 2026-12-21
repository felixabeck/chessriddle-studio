import { useAtomValue } from "jotai";
import { act, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BoardArrangementContext } from "@/components/tabs/BoardTabLayout";
import {
  enginesAtom,
  expandedEnginesFamily,
  lastUsedEnginesAtom,
  tabEngineSettingsFamily,
} from "@/state/atoms";
import { engineAreaId } from "@/state/boardArrangement";
import { displayEngine, engineDisplayHarness } from "@/tests/engineDisplay";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import type { Engine } from "@/utils/engines";
import { EngineSwitchMenu } from "./EngineSwitchMenu";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { engine?: string }) =>
      values?.engine ? `${key} ${values.engine}` : key,
  }),
}));
const native = vi.hoisted(() => ({ reconcile: vi.fn() }));
vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: { ...actual.tauri, reconcileEngineAttachments: native.reconcile },
  };
});

const TAB = "display-tab";
const cloud: Engine = {
  type: "lichess",
  id: "cloud",
  name: "Lichess Cloud",
  url: "https://lichess.org",
  loaded: true,
};
const [from, to] = [engineAreaId(displayEngine.id), engineAreaId(cloud.id)];
const switchEngine = vi.fn();
let h: ReturnType<typeof engineDisplayHarness>;

beforeEach(() => {
  native.reconcile.mockReset().mockResolvedValue(undefined);
  switchEngine.mockReset();
  installResizeObserverStub();
  h = engineDisplayHarness();
});
afterEach(() => h.close());

type Arrangement = ComponentProps<typeof BoardArrangementContext.Provider>["value"];

function Window({
  shown,
  inWindow = [],
}: {
  shown: ReturnType<typeof engineAreaId>[];
  inWindow?: ReturnType<typeof engineAreaId>[];
}) {
  const engines = useAtomValue(enginesAtom) ?? [];
  const arrangement = {
    shownEngineAreas: new Set(shown),
    windowAreas: new Set(inWindow),
    switchEngine,
  } as unknown as Arrangement;
  return (
    <BoardArrangementContext.Provider value={arrangement}>
      <EngineSwitchMenu engine={displayEngine} engines={engines} />
    </BoardArrangementContext.Provider>
  );
}

const settings = (engineId: string) => tabEngineSettingsFamily({ tab: TAB, engineId });
const enabled = (engineId: string) => h.store.get(settings(engineId)).enabled;
const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];

async function pick(name: string) {
  await act(async () => h.host.querySelector<HTMLElement>("[data-engine-switch]")!.click());
  await act(async () =>
    items()
      .find((item) => item.textContent === name)!
      .click(),
  );
}

test("the name lists every installed engine, unloaded ones too, and marks the current one", async () => {
  await h.store.set(enginesAtom, [displayEngine, { ...cloud, loaded: false }]);
  await h.render(<Window shown={[from]} />);
  const target = h.host.querySelector<HTMLElement>("[data-engine-switch]")!;
  expect(target.dataset.engineSwitch).toBe(from);
  expect(target.getAttribute("aria-label")).toBe("Board.Analysis.SwitchEngine Stockfish");
  await act(async () => target.click());
  expect(items().map((item) => [item.textContent, item.getAttribute("aria-current")])).toEqual([
    ["Stockfish", "true"],
    ["Lichess Cloud", null],
  ]);
  // The picture must not add its own text to the item's name.
  expect(
    items()[1].querySelector("svg")!.parentElement!.closest('[aria-hidden="true"]'),
  ).not.toBeNull();
  await act(async () => items()[0].click());
  expect(switchEngine).not.toHaveBeenCalled();
  expect(enabled(displayEngine.id)).toBe(true);
});

test.each([true, false])(
  "the new engine takes over a window whose running state is %s, and the previous one stops",
  async (running) => {
    await h.store.set(enginesAtom, [displayEngine, cloud]);
    h.store.set(settings(displayEngine.id), (current) => ({ ...current, enabled: running }));
    h.store.set(settings(cloud.id), (current) => ({ ...current, enabled: !running }));
    h.store.set(expandedEnginesFamily(TAB), [displayEngine.id]);
    h.store.set(lastUsedEnginesAtom, ["earlier-engine"]);
    await h.render(<Window shown={[from]} />);
    await pick("Lichess Cloud");
    expect(switchEngine).toHaveBeenCalledExactlyOnceWith(from, to, false);
    expect(enabled(cloud.id)).toBe(running);
    expect(enabled(displayEngine.id)).toBe(false);
    // The switch is the player's choice: a running engine becomes the next boards' engine, while
    // a switch with nothing running keeps the engines remembered before.
    expect(h.store.get(lastUsedEnginesAtom)).toEqual(running ? [cloud.id] : ["earlier-engine"]);
    expect(h.store.get(expandedEnginesFamily(TAB))).toEqual([displayEngine.id, cloud.id]);
  },
);

test.each([
  { before: undefined, after: undefined },
  { before: [cloud.id], after: [] },
])("the window stays as open or collapsed as it was: $before", async ({ before, after }) => {
  await h.store.set(enginesAtom, [displayEngine, cloud]);
  h.store.set(expandedEnginesFamily(TAB), before);
  await h.render(<Window shown={[from]} />);
  await pick("Lichess Cloud");
  expect(h.store.get(expandedEnginesFamily(TAB))).toEqual(after);
});

test("each engine keeps its own settings", async () => {
  const own = (go: number, lines: string) => ({
    enabled: true,
    synced: false,
    go: { t: "Depth" as const, c: go },
    settings: [{ type: "string" as const, name: "MultiPV", value: lines }],
  });
  await h.store.set(enginesAtom, [displayEngine, cloud]);
  h.store.set(settings(displayEngine.id), own(12, "2"));
  h.store.set(settings(cloud.id), own(30, "5"));
  await h.render(<Window shown={[from]} />);
  await pick("Lichess Cloud");
  expect(h.store.get(settings(displayEngine.id))).toEqual({ ...own(12, "2"), enabled: false });
  expect(h.store.get(settings(cloud.id))).toEqual(own(30, "5"));
});

test("an engine removed while the menu was open changes nothing", async () => {
  await h.store.set(enginesAtom, [displayEngine]);
  const arrangement = {
    shownEngineAreas: new Set([from]),
    windowAreas: new Set(),
    switchEngine,
  } as unknown as Arrangement;
  await h.render(
    <BoardArrangementContext.Provider value={arrangement}>
      <EngineSwitchMenu engine={displayEngine} engines={[displayEngine, cloud]} />
    </BoardArrangementContext.Provider>,
  );
  await pick("Lichess Cloud");
  expect(switchEngine).not.toHaveBeenCalled();
  expect(enabled(displayEngine.id)).toBe(true);
});

test("a second pick waits until the first engine is loaded", async () => {
  const third: Engine = { ...cloud, id: "third", name: "Third" };
  await h.store.set(enginesAtom, [displayEngine, { ...cloud, loaded: false }, third]);
  await h.render(<Window shown={[from]} />);
  let release!: () => void;
  native.reconcile.mockImplementationOnce(
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  await pick("Lichess Cloud");
  await pick("Third");
  expect(switchEngine).not.toHaveBeenCalled();
  await act(async () => release());
  await vi.waitFor(() => expect(switchEngine).toHaveBeenCalledExactlyOnceWith(from, to, false));
  expect(enabled(third.id)).toBe(false);
});

test("an engine in another window trades places and both keep running as they were", async () => {
  await h.store.set(enginesAtom, [displayEngine, cloud]);
  await h.render(<Window shown={[from, to]} />);
  await pick("Lichess Cloud");
  expect(switchEngine).toHaveBeenCalledExactlyOnceWith(from, to, true);
  expect(enabled(displayEngine.id)).toBe(true);
  expect(enabled(cloud.id)).toBe(false);
});

test("an unloaded engine is loaded before it takes over", async () => {
  await h.store.set(enginesAtom, [displayEngine, { ...cloud, loaded: false }]);
  await h.render(<Window shown={[from]} />);
  let release!: () => void;
  native.reconcile.mockImplementationOnce(
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  await pick("Lichess Cloud");
  expect(switchEngine).not.toHaveBeenCalled();
  expect(enabled(displayEngine.id)).toBe(true);
  await act(async () => release());
  await vi.waitFor(() => expect(switchEngine).toHaveBeenCalledWith(from, to, false));
  expect(h.store.get(enginesAtom)?.map((engine) => engine.loaded)).toEqual([true, true]);
  expect(enabled(cloud.id)).toBe(true);
});

test("a refused save leaves the window and its engine as they were", async () => {
  await h.store.set(enginesAtom, [displayEngine, { ...cloud, loaded: false }]);
  await h.render(<Window shown={[from]} />);
  native.reconcile.mockRejectedValue(new Error("refused"));
  await pick("Lichess Cloud");
  await act(async () => undefined);
  expect(switchEngine).not.toHaveBeenCalled();
  expect(enabled(displayEngine.id)).toBe(true);
  expect(enabled(cloud.id)).toBe(false);
});

test("a window closed while the engine loads changes nothing more", async () => {
  await h.store.set(enginesAtom, [displayEngine, { ...cloud, loaded: false }]);
  await h.render(<Window shown={[from]} />);
  let release!: () => void;
  native.reconcile.mockImplementationOnce(
    () => new Promise<void>((resolve) => (release = resolve)),
  );
  await pick("Lichess Cloud");
  await h.render(null);
  await act(async () => release());
  await vi.waitFor(() => expect(h.store.get(enginesAtom)?.[1].loaded).toBe(true));
  expect(switchEngine).not.toHaveBeenCalled();
  expect(enabled(displayEngine.id)).toBe(true);
});

test("an engine with a card in the second window trades places with this one", async () => {
  await h.store.set(enginesAtom, [displayEngine, cloud]);
  await h.render(<Window shown={[from]} inWindow={[to]} />);
  await pick("Lichess Cloud");
  expect(switchEngine).toHaveBeenCalledExactlyOnceWith(from, to, true);
});
