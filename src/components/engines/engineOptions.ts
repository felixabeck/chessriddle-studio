import type { EngineOption } from "@/bindings";

/** The whole-number options Studio itself edits and stores for every engine. */
export const requiredEngineSettings = ["MultiPV", "Threads", "Hash"];

/**
 * The launch payload for stored engine options. An empty string value has no UCI meaning and the
 * native launch refuses it, so it is dropped (the engine keeps its default); settings saved empty
 * by older builds therefore stop blocking every analysis, report and game with that engine.
 * Older builds also stored a fractional Hash, which Stockfish ignores without a message, so the
 * whole-number options Studio edits are cut to their integer part. Any other option keeps its text.
 */
export function normalizeEngineOptions(options: readonly EngineOption[]): EngineOption[] {
    return options.flatMap((option): EngineOption[] => {
        if (option.type === "resource") return [option];
        const text = option.value.toString();
        const value = requiredEngineSettings.includes(option.name)
            ? text.replace(/^(\d+)\.\d+$/, "$1")
            : text;
        return value === "" ? [] : [{ ...option, value }];
    });
}
