import type { EngineConfig, EngineOption } from "@/bindings";

const LIMIT_STRENGTH = "uci_limitstrength";
const ELO = "uci_elo";

/** The UCI strength options an engine advertises, with the names it spells them in. */
export interface EngineStrengthRange {
    limitName: string;
    /** Whether the engine limits its strength when no value is stored. */
    limitDefault: boolean;
    eloName: string;
    min: number;
    max: number;
    default: number;
}

/** Whether the engine plays at full strength or at about `elo`. */
export interface EngineStrength {
    limited: boolean;
    elo: number;
}

function toFiniteNumber(value: bigint | number | null | undefined): number | null {
    if (value === null || value === undefined) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * The engine's strength range when it advertises both standard UCI strength options
 * (`UCI_LimitStrength` and a bounded `UCI_Elo`); null otherwise, so an engine without them shows
 * no strength control.
 */
export function engineStrengthRange(config: EngineConfig | undefined): EngineStrengthRange | null {
    if (!config) return null;
    let limit: Extract<EngineConfig["options"][number], { type: "check" }> | null = null;
    let elo: Extract<EngineConfig["options"][number], { type: "spin" }> | null = null;
    for (const option of config.options) {
        const name = option.value.name.toLowerCase();
        if (option.type === "check" && name === LIMIT_STRENGTH) limit = option;
        if (option.type === "spin" && name === ELO) elo = option;
    }
    if (limit === null || elo === null) return null;
    const min = toFiniteNumber(elo.value.min);
    const max = toFiniteNumber(elo.value.max);
    if (min === null || max === null || min >= max) return null;
    return {
        limitName: limit.value.name,
        limitDefault: limit.value.default === true,
        eloName: elo.value.name,
        min,
        max,
        default: clamp(toFiniteNumber(elo.value.default) ?? min, min, max),
    };
}

function storedValue(settings: readonly EngineOption[], name: string): string | undefined {
    const lower = name.toLowerCase();
    const option = settings.findLast((setting) => setting.name.toLowerCase() === lower);
    return option?.type === "string" ? option.value : undefined;
}

/** The strength the given option values ask for, with the Elo kept inside the engine's range. */
export function readEngineStrength(
    settings: readonly EngineOption[],
    range: EngineStrengthRange,
): EngineStrength {
    const elo = Number.parseInt(storedValue(settings, range.eloName) ?? "", 10);
    const limit = storedValue(settings, range.limitName);
    return {
        // The Engines page stores nothing for a value equal to the engine's default.
        limited: limit === undefined ? range.limitDefault : limit.toLowerCase() === "true",
        elo: Number.isFinite(elo) ? clamp(elo, range.min, range.max) : range.default,
    };
}

/** `settings` with both strength options set to `strength`, every other option kept as it was. */
export function withEngineStrength(
    settings: readonly EngineOption[],
    range: EngineStrengthRange,
    strength: EngineStrength,
): EngineOption[] {
    const replaced = new Set([range.limitName.toLowerCase(), range.eloName.toLowerCase()]);
    return [
        ...settings.filter((setting) => !replaced.has(setting.name.toLowerCase())),
        { type: "string", name: range.limitName, value: strength.limited ? "true" : "false" },
        {
            type: "string",
            name: range.eloName,
            value: String(clamp(strength.elo, range.min, range.max)),
        },
    ];
}
