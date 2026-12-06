import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OpponentSettings } from "@/state/opponentSettings";
import { OpponentForm } from "./OpponentForm";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("lucide-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react")>()),
  Brain: () => null,
  User: () => null,
}));
const inputs = vi.hoisted(() => ({
  goMode: null as { timeDefault?: number; timeUnit?: string } | null,
  // TimeInput props by unit label: the clock's time field and its increment field.
  time: new Map<string, { setValue: (v: unknown) => void; onTypeChange?: (t: string) => void }>(),
}));
vi.mock("@/components/common/GoModeInput", () => ({
  default: (props: {
    goMode: unknown;
    help?: React.ReactNode;
    timeDefault?: number;
    timeUnit?: string;
  }) => {
    inputs.goMode = props;
    return (
      <>
        <div data-testid="go-mode">{JSON.stringify(props.goMode)}</div>
        <p data-testid="go-help">{props.help}</p>
      </>
    );
  },
}));
vi.mock("@/components/common/TimeInput", () => ({
  default: (props: {
    unitLabel: string;
    setValue: (v: unknown) => void;
    onTypeChange?: (t: string) => void;
  }) => {
    inputs.time.set(props.unitLabel, props);
    return null;
  },
}));
vi.mock("@/components/panels/analysis/EngineSettingsForm", () => ({ default: () => null }));
const picker = vi.hoisted(() => ({ setEngine: null as ((engine: unknown) => void) | null }));
vi.mock("./EnginesSelect", () => ({
  EnginesSelect: ({ setEngine }: { setEngine: (engine: unknown) => void }) => {
    picker.setEngine = setEngine;
    return null;
  },
}));
vi.mock("@mantine/core", () => ({
  Center: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Divider: () => null,
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  InputWrapper: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  SegmentedControl: ({
    data,
    onChange,
    value,
  }: {
    data: Array<{ value: string; label: React.ReactNode }>;
    onChange: (value: string) => void;
    value: string;
  }) => (
    <div data-value={value}>
      {data.map((item) => (
        <button
          key={item.value}
          type="button"
          data-option={item.value}
          onClick={() => onChange(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  ),
  Stack: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TextInput: () => null,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  inputs.goMode = null;
  inputs.time.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  root.unmount();
  host.remove();
});

const humanClock: OpponentSettings = {
  type: "human",
  name: "Ann",
  timeControl: { seconds: 1_800_000, increment: 0 },
  timeUnit: "m",
  incrementUnit: "s",
};

function renderOpponent(
  opponent: OpponentSettings,
  {
    other = humanClock,
    sameTimeControl = false,
  }: { other?: OpponentSettings; sameTimeControl?: boolean } = {},
) {
  let current = opponent;
  let currentOther = other;
  const setOpponent = vi.fn((update: React.SetStateAction<OpponentSettings>) => {
    current = typeof update === "function" ? update(current) : update;
  });
  const setOtherOpponent = vi.fn((update: React.SetStateAction<OpponentSettings>) => {
    currentOther = typeof update === "function" ? update(currentOther) : update;
  });
  const onTypeSwitch = vi.fn();
  act(() => {
    root.render(
      <OpponentForm
        sameTimeControl={sameTimeControl}
        opponent={opponent}
        otherOpponent={other}
        setOpponent={setOpponent}
        setOtherOpponent={setOtherOpponent}
        onTypeSwitch={onTypeSwitch}
        sideLabel="White"
      />,
    );
  });
  return {
    getCurrent: () => current,
    getOther: () => currentOther,
    setOpponent,
    setOtherOpponent,
    onTypeSwitch,
  };
}

const typeOption = (value: "human" | "engine") =>
  host.querySelector<HTMLButtonElement>(`[data-option="${value}"]`)!;

test("switching the type announces the switch before writing it", () => {
  const { getCurrent, setOpponent, onTypeSwitch } = renderOpponent({ type: "human", name: "Ann" });

  act(() => typeOption("engine").click());

  expect(onTypeSwitch).toHaveBeenCalledTimes(1);
  expect(onTypeSwitch.mock.invocationCallOrder[0]).toBeLessThan(
    setOpponent.mock.invocationCallOrder[0],
  );
  expect(getCurrent().type).toBe("engine");
});

test("choosing the current type is no switch and writes nothing", () => {
  const { setOpponent, onTypeSwitch } = renderOpponent({ type: "human", name: "Ann" });

  act(() => typeOption("human").click());

  expect(onTypeSwitch).not.toHaveBeenCalled();
  expect(setOpponent).not.toHaveBeenCalled();
});

test("the engine picker's own selection is no type switch", () => {
  const { setOpponent, onTypeSwitch } = renderOpponent({
    type: "engine",
    engine: null,
    go: { t: "Infinite" },
  });

  act(() => picker.setEngine!(null));

  expect(setOpponent).toHaveBeenCalled();
  expect(onTypeSwitch).not.toHaveBeenCalled();
});

test("an engine opponent without a clock shows Infinite go as the default move time", () => {
  renderOpponent({
    type: "engine",
    engine: null,
    go: { t: "Infinite" },
  });
  expect(host.querySelector("[data-testid='go-mode']")?.textContent).toBe('{"t":"Time","c":3000}');
});

test("the engine opponent explains its limit per move it plays", () => {
  renderOpponent({ type: "engine", engine: null, go: { t: "Nodes", c: 5000 } });
  expect(host.querySelector("[data-testid='go-help']")?.textContent).toBe(
    "GoMode.Help.Opponent.Nodes",
  );
  // An unlimited stored limit plays as the default move time, so the help line explains time.
  renderOpponent({ type: "engine", engine: null, go: { t: "Infinite" } });
  expect(host.querySelector("[data-testid='go-help']")?.textContent).toBe(
    "GoMode.Help.Opponent.Time",
  );
});

test("human to engine creates an engine that thinks a fixed time per move, without a clock", () => {
  const { getCurrent, setOpponent } = renderOpponent({
    type: "human",
    name: "Alice",
    timeControl: { seconds: 30, increment: 2 },
    timeUnit: "s",
    incrementUnit: "s",
  });

  host.querySelector<HTMLButtonElement>('[data-option="engine"]')?.click();

  expect(setOpponent).toHaveBeenCalledOnce();
  expect(getCurrent()).toEqual({
    type: "engine",
    engine: null,
    go: { t: "Time", c: 3_000 },
    timeUnit: "s",
    incrementUnit: "s",
  });
});

test("engine to human removes engine-owned fields while retaining shared time", () => {
  const { getCurrent, setOpponent } = renderOpponent({
    type: "engine",
    engine: null,
    go: { t: "Nodes", c: 1000 },
    engineSettings: [{ type: "string", name: "Threads", value: "2" }],
    timeControl: { seconds: 60, increment: 0 },
    timeUnit: "s",
    incrementUnit: "s",
  });

  host.querySelector<HTMLButtonElement>('[data-option="human"]')?.click();

  expect(setOpponent).toHaveBeenCalledOnce();
  expect(getCurrent()).toEqual({
    type: "human",
    name: "Player",
    timeControl: { seconds: 60, increment: 0 },
    timeUnit: "s",
    incrementUnit: "s",
  });
});

test("a refreshed record for the same engine keeps the per-game settings", () => {
  const selected = {
    type: "local" as const,
    id: "engine-a",
    name: "Engine A",
    version: "1",
    filename: "a",
    handle: { id: { id: "a" }, kind: "engine" as const },
    settings: [{ type: "string" as const, name: "Threads", value: "1" }],
  };
  const { getCurrent } = renderOpponent({
    type: "engine",
    engine: selected,
    go: { t: "Depth", c: 20 },
    engineSettings: [{ type: "string", name: "Threads", value: "8" }],
  });

  // Editing the engine's global settings must not silently discard this player's overrides.
  act(() => picker.setEngine?.({ ...selected, name: "Engine A renamed" }));
  expect(getCurrent()).toMatchObject({
    engine: { name: "Engine A renamed" },
    engineSettings: [{ type: "string", name: "Threads", value: "8" }],
  });

  // Choosing a different engine does replace them with that engine's own settings.
  act(() =>
    picker.setEngine?.({
      ...selected,
      id: "engine-b",
      settings: [{ type: "string", name: "Hash", value: "512" }],
    }),
  );
  expect(getCurrent()).toMatchObject({
    engineSettings: [{ type: "string", name: "Hash", value: "512" }],
  });

  // Clearing the selection clears the overrides with it.
  act(() => picker.setEngine?.(null));
  expect(getCurrent()).toMatchObject({ engine: null, engineSettings: undefined });
});

const perMoveEngine: OpponentSettings = {
  type: "engine",
  engine: null,
  go: { t: "Time", c: 3_000 },
};

test("an engine without a clock offers Per move and Clock and shows its move limit", () => {
  renderOpponent(perMoveEngine);
  const perMove = host.querySelector<HTMLButtonElement>('[data-option="perMove"]')!;
  expect(perMove.parentElement?.dataset.value).toBe("perMove");
  expect(host.querySelector('[data-option="clock"]')).not.toBeNull();
  expect(host.querySelector('[data-option="unlimited"]')).toBeNull();
  expect(host.querySelector("[data-testid='go-mode']")?.textContent).toBe('{"t":"Time","c":3000}');
});

test("an engine on a clock hides its move limit", () => {
  renderOpponent({ ...perMoveEngine, timeControl: { seconds: 180_000, increment: 2_000 } });
  expect(host.querySelector('[data-option="clock"]')?.parentElement?.dataset.value).toBe("clock");
  expect(host.querySelector("[data-testid='go-mode']")).toBeNull();
});

test("a linked human clock change leaves an engine that plays per move alone", () => {
  const { getCurrent, getOther } = renderOpponent(
    { ...humanClock, timeControl: undefined },
    { other: perMoveEngine, sameTimeControl: true },
  );

  act(() => host.querySelector<HTMLButtonElement>('[data-option="time"]')!.click());

  expect(getCurrent().timeControl).toEqual({ seconds: 180_000, increment: 2_000 });
  expect(getOther()).toEqual(perMoveEngine);
});

test("a linked human clock change reaches an engine on a clock", () => {
  const timedEngine: OpponentSettings = {
    ...perMoveEngine,
    timeControl: { seconds: 60_000, increment: 0 },
  };
  const { getOther } = renderOpponent(
    { ...humanClock, timeControl: undefined },
    { other: timedEngine, sameTimeControl: true },
  );

  act(() => host.querySelector<HTMLButtonElement>('[data-option="time"]')!.click());

  expect(getOther().timeControl).toEqual({ seconds: 180_000, increment: 2_000 });
});

test("a linked engine switching to Clock joins the other clock without changing it", () => {
  const { getCurrent, setOtherOpponent } = renderOpponent(perMoveEngine, {
    other: humanClock,
    sameTimeControl: true,
  });

  act(() => host.querySelector<HTMLButtonElement>('[data-option="clock"]')!.click());

  expect(getCurrent()).toMatchObject({
    timeControl: humanClock.timeControl,
    timeUnit: "m",
    incrementUnit: "s",
  });
  expect(setOtherOpponent).not.toHaveBeenCalled();
});

test("an unlinked engine switching to Clock takes the default clock", () => {
  const { getCurrent } = renderOpponent(perMoveEngine, { other: humanClock });

  act(() => host.querySelector<HTMLButtonElement>('[data-option="clock"]')!.click());

  expect(getCurrent().timeControl).toEqual({ seconds: 180_000, increment: 2_000 });
});

test("an engine switching to Per move drops its clock and leaves the other player alone", () => {
  const { getCurrent, setOtherOpponent } = renderOpponent(
    { ...perMoveEngine, timeControl: { seconds: 180_000, increment: 2_000 } },
    { other: humanClock, sameTimeControl: true },
  );

  act(() => host.querySelector<HTMLButtonElement>('[data-option="perMove"]')!.click());

  expect(getCurrent().timeControl).toBeUndefined();
  expect(setOtherOpponent).not.toHaveBeenCalled();
});

test("the engine's move limit starts at 3 s and is shown in seconds", () => {
  renderOpponent(perMoveEngine);
  expect(inputs.goMode).toMatchObject({ timeDefault: 3_000, timeUnit: "s" });
});

function editLinkedHumanClock(other: OpponentSettings) {
  const rendered = renderOpponent(humanClock, { other, sameTimeControl: true });
  act(() => inputs.time.get("Board.Opponent.TimeUnit")!.setValue({ t: "Time", c: 600_000 }));
  act(() => inputs.time.get("Board.Opponent.IncrementUnit")!.setValue({ t: "Time", c: 5_000 }));
  act(() => inputs.time.get("Board.Opponent.TimeUnit")!.onTypeChange!("s"));
  act(() => inputs.time.get("Board.Opponent.IncrementUnit")!.onTypeChange!("m"));
  // Each edit is computed from the rendered player, so the last one carries the unit change.
  expect(rendered.getCurrent().incrementUnit).toBe("m");
  return rendered;
}

test("linked clock edits never reach an engine that plays per move", () => {
  const { getOther } = editLinkedHumanClock(perMoveEngine);
  expect(getOther()).toEqual(perMoveEngine);
});

test("each linked clock edit reaches an engine on a clock", () => {
  const { getOther } = renderOpponent(humanClock, {
    other: { ...perMoveEngine, timeControl: { seconds: 60_000, increment: 0 } },
    sameTimeControl: true,
  });
  // The form is not re-rendered here, so each edit starts from the rendered human clock.
  act(() => inputs.time.get("Board.Opponent.TimeUnit")!.setValue({ t: "Time", c: 600_000 }));
  expect(getOther().timeControl).toEqual({ seconds: 600_000, increment: 0 });
  act(() => inputs.time.get("Board.Opponent.IncrementUnit")!.setValue({ t: "Time", c: 5_000 }));
  expect(getOther().timeControl).toEqual({ seconds: 1_800_000, increment: 5_000 });
  act(() => inputs.time.get("Board.Opponent.TimeUnit")!.onTypeChange!("s"));
  expect(getOther()).toMatchObject({ timeUnit: "s" });
  act(() => inputs.time.get("Board.Opponent.IncrementUnit")!.onTypeChange!("m"));
  expect(getOther()).toMatchObject({ timeUnit: "m", incrementUnit: "m" });
});

test("a linked human going Unlimited leaves an engine's clock as it is", () => {
  const timedEngine: OpponentSettings = {
    ...perMoveEngine,
    timeControl: { seconds: 60_000, increment: 0 },
  };
  const { getOther } = renderOpponent(humanClock, { other: timedEngine, sameTimeControl: true });

  act(() => host.querySelector<HTMLButtonElement>('[data-option="unlimited"]')!.click());

  expect(getOther()).toEqual(timedEngine);
});

test("a linked engine switching to Clock beside an Unlimited human takes the default clock", () => {
  const { getCurrent } = renderOpponent(perMoveEngine, {
    other: { type: "human", name: "Ann" },
    sameTimeControl: true,
  });

  act(() => host.querySelector<HTMLButtonElement>('[data-option="clock"]')!.click());

  expect(getCurrent().timeControl).toEqual({ seconds: 180_000, increment: 2_000 });
});

test("a linked engine switched back to a human takes the other human's clock", () => {
  const { getCurrent } = renderOpponent(perMoveEngine, {
    other: humanClock,
    sameTimeControl: true,
  });

  act(() => typeOption("human").click());

  expect(getCurrent()).toMatchObject({
    type: "human",
    timeControl: humanClock.timeControl,
    timeUnit: "m",
  });
});
