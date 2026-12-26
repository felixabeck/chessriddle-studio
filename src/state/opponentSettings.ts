import { z } from "zod";
import type { EngineConfig, EngineOption } from "@/bindings";
import type { TimeType } from "@/components/common/TimeInput";
import type { TimeControlField } from "@/utils/timeControl";
import {
    DEFAULT_GAME_ENGINE_GO,
    engineSettingsSchema,
    goModeSchema,
    localEngineSchema,
    type EngineSettings,
    type LocalEngine,
    advertisedEngineSettings,
} from "@/utils/engines";

const timeControlSchema: z.ZodType<TimeControlField> = z.object({
    seconds: z.number(),
    increment: z.number().optional(),
});
const timeTypeSchema: z.ZodType<TimeType> = z.enum(["ms", "s", "m", "h"]);

export type OpponentSettings =
    | {
          type: "human";
          timeControl?: TimeControlField;
          name?: string;
          timeUnit?: TimeType;
          incrementUnit?: TimeType;
      }
    | {
          type: "engine";
          timeControl?: TimeControlField;
          engine: LocalEngine | null;
          go: import("@/bindings").GoMode;
          /**
           * What this player changed in Play, laid over the engine's own settings by
           * `gameEngineSettings`. Older builds stored a copy of all the engine's settings here,
           * so read it only through that helper.
           */
          engineSettings?: EngineSettings;
          timeUnit?: TimeType;
          incrementUnit?: TimeType;
      };

export const opponentSettingsSchema = z.discriminatedUnion("type", [
    z.object({
        type: z.literal("human"),
        timeControl: timeControlSchema.optional(),
        name: z.string().optional(),
        timeUnit: timeTypeSchema.optional(),
        incrementUnit: timeTypeSchema.optional(),
    }),
    z.object({
        type: z.literal("engine"),
        timeControl: timeControlSchema.optional(),
        engine: localEngineSchema.nullable(),
        go: goModeSchema,
        engineSettings: engineSettingsSchema.optional(),
        timeUnit: timeTypeSchema.optional(),
        incrementUnit: timeTypeSchema.optional(),
    }),
]) as z.ZodType<OpponentSettings, z.ZodTypeDef, unknown>;

export const DEFAULT_TIME_CONTROL: TimeControlField = {
    seconds: 180_000,
    increment: 2_000,
};

export const defaultPlayerSettings: OpponentSettings = {
    type: "human",
    name: "Player",
    timeControl: DEFAULT_TIME_CONTROL,
    timeUnit: "m",
    incrementUnit: "s",
};

/** The options the Play form can write, in lower case (UCI option names ignore case). */
const PLAY_OPTION_NAMES = new Set(["threads", "hash", "uci_limitstrength", "uci_elo"]);

function playOverrides(settings: readonly EngineOption[] | null | undefined): EngineOption[] {
    return (settings ?? []).filter(
        (option) => option.type === "string" && PLAY_OPTION_NAMES.has(option.name.toLowerCase()),
    );
}

function findOption(settings: readonly EngineOption[], name: string): EngineOption | undefined {
    const lower = name.toLowerCase();
    return settings.findLast((option) => option.name.toLowerCase() === lower);
}

/** The settings a game starts the engine with: the engine's own, with the player's changes on top. */
export function gameEngineSettings(
    ownSettings: readonly EngineOption[] | null | undefined,
    playerSettings: readonly EngineOption[] | null | undefined,
): EngineOption[] {
    const overrides = playOverrides(playerSettings);
    return [
        ...(ownSettings ?? []).filter((option) => !findOption(overrides, option.name)),
        ...overrides,
    ];
}

/**
 * Applies a change made in Play to the settings the game would start with, and stores only what
 * the player has changed, so every other setting keeps following the engine.
 */
export function updateGameEngineSettings(
    opponent: Extract<OpponentSettings, { type: "engine" }>,
    update: (prev: EngineOption[]) => EngineOption[],
): OpponentSettings {
    const before = gameEngineSettings(opponent.engine?.settings, opponent.engineSettings);
    const overridden = playOverrides(opponent.engineSettings);
    const engineSettings = playOverrides(update(before)).filter((option) => {
        if (findOption(overridden, option.name)) return true;
        const previous = findOption(before, option.name);
        return (
            option.type === "string" &&
            (previous?.type !== "string" || previous.value !== option.value)
        );
    });
    return { ...opponent, engineSettings };
}

/**
 * Moves a player's copy of the engine to its new program, which offers the options in `config`.
 * `name` is the one in the engine list: a rename there does not reach the copy, so the copy cannot
 * tell whether the user edited it.
 */
export function upgradeOpponentEngine(
    opponent: OpponentSettings,
    engineId: string,
    name: string,
    config: EngineConfig,
    upgrade: (engine: LocalEngine) => LocalEngine,
): OpponentSettings {
    if (opponent.type !== "engine" || opponent.engine?.id !== engineId) return opponent;
    return {
        ...opponent,
        engine: { ...upgrade(opponent.engine), name },
        ...(opponent.engineSettings == null
            ? {}
            : {
                  engineSettings: advertisedEngineSettings(
                      playOverrides(opponent.engineSettings),
                      config,
                  ),
              }),
    };
}

/**
 * Whether the "Same clock for both sides" link reaches this player. A human always has a clock setting
 * (a time or Unlimited); an engine without a clock plays each move within its own search limit,
 * which no human clock overwrites.
 */
function sharesTimeControl(opponent: OpponentSettings): boolean {
    return opponent.type === "human" || opponent.timeControl !== undefined;
}

/**
 * Whether "Same clock for both sides" changes anything for this pair of players: only when both take part
 * in the link. An engine thinking a fixed time per move takes no part, so the option is not shown.
 */
export function timeControlLinkApplies(a: OpponentSettings, b: OpponentSettings): boolean {
    return sharesTimeControl(a) && sharesTimeControl(b);
}

/**
 * Copies `source`'s clock onto `target` under "Same clock for both sides", when both take part in it.
 * An engine has no Unlimited: an Unlimited human leaves an engine's clock as it is, since a timed
 * engine against an untimed human is a valid game (d-20261109-07).
 */
export function withLinkedTimeControl(
    target: OpponentSettings,
    source: OpponentSettings,
): OpponentSettings {
    if (!timeControlLinkApplies(target, source)) return target;
    if (target.type === "engine" && source.timeControl === undefined) return target;
    return {
        ...target,
        timeControl: source.timeControl,
        timeUnit: source.timeUnit,
        incrementUnit: source.incrementUnit,
    };
}

/**
 * Switches discriminated branches without carrying fields owned by the previous branch. A new
 * engine starts without a clock, thinking a fixed time per move; a new human gets a clock again.
 */
export function switchOpponentType(
    opponent: OpponentSettings,
    type: "engine" | "human",
): OpponentSettings {
    const units = {
        ...(opponent.timeUnit ? { timeUnit: opponent.timeUnit } : {}),
        ...(opponent.incrementUnit ? { incrementUnit: opponent.incrementUnit } : {}),
    };
    if (type === "human") {
        return {
            type: "human",
            timeControl: opponent.timeControl ?? DEFAULT_TIME_CONTROL,
            ...units,
            name: "Player",
        };
    }
    return {
        type: "engine",
        ...units,
        engine: null,
        go: opponent.type === "engine" ? opponent.go : { ...DEFAULT_GAME_ENGINE_GO },
    };
}
