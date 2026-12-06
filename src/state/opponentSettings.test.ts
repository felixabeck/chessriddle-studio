import { expect, test } from "vitest";
import { DEFAULT_GAME_ENGINE_GO, effectiveGameGo } from "@/utils/engines";
import {
    opponentSettingsSchema,
    withLinkedTimeControl,
    type OpponentSettings,
} from "./opponentSettings";

test("stored Infinite engine go still parses unchanged", () => {
    expect(
        opponentSettingsSchema.parse({ type: "engine", engine: null, go: { t: "Infinite" } }),
    ).toEqual({ type: "engine", engine: null, go: { t: "Infinite" } });
});

test("stored Nodes engine go still parses unchanged", () => {
    expect(
        opponentSettingsSchema.parse({
            type: "engine",
            engine: null,
            go: { t: "Nodes", c: 100_000_000 },
        }),
    ).toEqual({ type: "engine", engine: null, go: { t: "Nodes", c: 100_000_000 } });
});

test("effectiveGameGo keeps a valid node limit and falls back out of range", () => {
    expect(effectiveGameGo({ t: "Infinite" })).toEqual(DEFAULT_GAME_ENGINE_GO);
    expect(effectiveGameGo({ t: "Nodes", c: 100_000_000 })).toEqual({
        t: "Nodes",
        c: 100_000_000,
    });
    expect(effectiveGameGo({ t: "Time", c: 86_400_001 })).toEqual(DEFAULT_GAME_ENGINE_GO);
    expect(effectiveGameGo({ t: "Depth", c: 1.5 })).toEqual(DEFAULT_GAME_ENGINE_GO);
});

const clockHuman: OpponentSettings = {
    type: "human",
    name: "Ann",
    timeControl: { seconds: 1_800_000, increment: 0 },
    timeUnit: "m",
};
const perMoveEngine: OpponentSettings = {
    type: "engine",
    engine: null,
    go: { t: "Time", c: 3_000 },
};

test("a linked clock never overwrites an engine that plays per move, in either direction", () => {
    expect(withLinkedTimeControl(perMoveEngine, clockHuman)).toBe(perMoveEngine);
    expect(withLinkedTimeControl(clockHuman, perMoveEngine)).toBe(clockHuman);
});

test("an Unlimited human leaves a timed engine's clock but makes a linked human Unlimited", () => {
    const unlimitedHuman: OpponentSettings = { type: "human", name: "Ann" };
    const timedEngine: OpponentSettings = {
        ...perMoveEngine,
        timeControl: { seconds: 180_000, increment: 2_000 },
    };
    expect(withLinkedTimeControl(timedEngine, unlimitedHuman)).toBe(timedEngine);
    expect(withLinkedTimeControl(clockHuman, unlimitedHuman).timeControl).toBeUndefined();
});

test("a linked clock copies time and units between players that both have one", () => {
    const timedEngine: OpponentSettings = {
        ...perMoveEngine,
        timeControl: { seconds: 180_000, increment: 2_000 },
        timeUnit: "s",
        incrementUnit: "s",
    };
    expect(withLinkedTimeControl(timedEngine, clockHuman)).toEqual({
        ...perMoveEngine,
        timeControl: clockHuman.timeControl,
        timeUnit: "m",
        incrementUnit: undefined,
    });
});
