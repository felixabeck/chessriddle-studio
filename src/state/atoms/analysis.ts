/** Engine analysis: score display, per-tab engine results and settings, and best-move arrows. */
import { atom, type Getter } from "jotai";
import { atomFamily } from "jotai/utils";
import { z } from "zod";
import type { BestMoves, EngineTerminalSnapshot } from "@/bindings";
import { analysisSearch } from "@/utils/analysisSearch";
import { AnalysisLineMemory } from "@/utils/analysisLineMemory";
import { getWinChance, normalizeScore } from "@/utils/score";
import { projectAnalysisSettings, type AnalysisSettings } from "../analysisSettings";
import { createZodStorage } from "../utils";
import { enginesAtom } from "./engineOwners";
import { documentPreferences } from "./rendererState";
import { tabAtomFamily, tabEngineAtomFamily } from "./tabFamilies";

export const scoreTypeFamily = atomFamily((_engine: string) => atom<"cp" | "wdl">("cp"));

export const threatFamily = tabAtomFamily((_tab: string) => atom(false));

export const expandedEnginesFamily = tabAtomFamily((_tab: string) =>
    atom<string[] | undefined>(undefined),
);

export const engineMovesFamily = tabEngineAtomFamily("engine", () =>
    atom<Map<string, BestMoves[]>>(new AnalysisLineMemory()),
);

export const engineProgressFamily = tabEngineAtomFamily("engine", () => atom<number>(0));

export type AnalysisTerminal = {
    searchedKey: string;
    context: string;
    fingerprint: string;
    engineIdentity: string;
    generation: string | null;
    retry: number;
} & (
    | { type: "completed-without-lines" }
    | { type: "not-in-database" }
    | { type: "no-cloud-eval" }
    | {
          type: "failed";
          snapshot?: EngineTerminalSnapshot;
          message?: string;
          cleanupFailed?: boolean;
          /** The engine's program file is missing or replaced: another one has to be chosen. */
          programUnavailable?: true;
      }
);

/** One ephemeral terminal outcome for the owned engine's current attempt. */
export const engineTerminalFamily = tabEngineAtomFamily("engine", () =>
    atom<AnalysisTerminal | null>(null),
);

export const engineRetryFamily = tabEngineAtomFamily("engine", () => atom(0));

const BEST_MOVE_ARROW_MAX_WIN_CHANCE_LOSS = 10; // win-chance percentage points

type BestMoveArrows = Map<number, { pv: string[]; winChance: number }[]>;

function equalBestMoveArrows(previous: BestMoveArrows, next: BestMoveArrows): boolean {
    if (previous.size !== next.size) return false;
    const entries = previous.entries();
    for (const [key, lines] of next) {
        const entry = entries.next().value;
        if (!entry || entry[0] !== key || entry[1].length !== lines.length) return false;
        for (let i = 0; i < lines.length; i++) {
            const before = entry[1][i];
            const after = lines[i];
            if (
                before.winChance !== after.winChance ||
                before.pv.length !== after.pv.length ||
                !before.pv.every((move, index) => move === after.pv[index])
            )
                return false;
        }
    }
    return true;
}

/** Returns each engine's best moves for the current position. Callers must memoize the result. */
export const createBestMovesAtom = (tab: string, fen: string, gameMoves: string[]) => {
    let previous: BestMoveArrows = new Map();
    const reuse = (next: BestMoveArrows) => {
        if (!equalBestMoveArrows(previous, next)) previous = next;
        return previous;
    };
    return atom<BestMoveArrows>((get) => {
        const engines = get(enginesAtom);
        if (!engines) return reuse(new Map());
        const bestMoves: BestMoveArrows = new Map();
        const search = analysisSearch(fen, gameMoves, get(threatFamily(tab)));
        if (!search.available) return reuse(bestMoves);
        const { searchingTurn, key } = search;
        let n = 0;
        for (const engine of engines.filter((e) => e.loaded)) {
            const engineMoves = get(engineMovesFamily({ tab, engine: engine.id }));
            const moves = engineMoves.get(key);
            if (moves && moves.length > 0) {
                const bestWinChange = getWinChance(
                    normalizeScore(moves[0].score.value, searchingTurn),
                );
                bestMoves.set(
                    n,
                    moves.reduce<{ pv: string[]; winChance: number }[]>((acc, m) => {
                        const winChance = getWinChance(
                            normalizeScore(m.score.value, searchingTurn),
                        );
                        if (bestWinChange - winChance < BEST_MOVE_ARROW_MAX_WIN_CHANCE_LOSS) {
                            acc.push({ pv: m.uciMoves, winChance });
                        }
                        return acc;
                    }, []),
                );
            }
            n++;
        }
        return reuse(bestMoves);
    });
};

/**
 * A tab's analysis settings for one engine. While `synced`, reads project the engine's own settings
 * and go mode, so the stored defaults matter only once the tab unsyncs, and the unsync write copies
 * the projected value in.
 */
export const tabEngineSettingsFamily = tabEngineAtomFamily("engineId", ({ engineId }) => {
    const local = atom<AnalysisSettings>({
        enabled: false,
        settings: [],
        go: { t: "Infinite" },
        synced: true,
    });
    const effective = atom(
        (get) => {
            const settings = get(local);
            const engine = get(enginesAtom)?.find((item) => item.id === engineId);
            return projectAnalysisSettings(settings, engine);
        },
        (
            get,
            set,
            update: AnalysisSettings | ((current: AnalysisSettings) => AnalysisSettings),
        ) => {
            set(local, typeof update === "function" ? update(get(effective)) : update);
        },
    );
    return effective;
});

/**
 * Gives tab `to` the analysis settings tab `from` holds for every configured engine, and passes on
 * whether `from` already had its automatic start.
 */
export const copyTabEngineSettingsAtom = atom(
    null,
    (get, set, { from, to }: { from: string; to: string }) => {
        for (const engine of get(enginesAtom) ?? []) {
            const source = tabEngineSettingsFamily({ tab: from, engineId: engine.id });
            set(tabEngineSettingsFamily({ tab: to, engineId: engine.id }), get(source));
        }
        // A replaced board that already had its automatic start passes that on, so the successor
        // keeps the engines as they were; one never shown still starts them when it is shown.
        if (get(engineStartDoneFamily(from))) set(engineStartDoneFamily(to), true);
    },
);

/** Which engines an analysis board starts by itself the first time it is shown. */
export const ENGINE_START_MODES = ["lastUsed", "off", "allLoaded"] as const;
export type EngineStartMode = (typeof ENGINE_START_MODES)[number];

export const engineStartModeAtom = documentPreferences.atomWithStorage<EngineStartMode>(
    "engine-start-mode",
    "lastUsed",
    createZodStorage(z.enum(ENGINE_START_MODES), localStorage),
);

/** The most engine ids remembered; more than anyone runs side by side. */
const MAX_LAST_USED_ENGINES = 32;

/**
 * The ids of the engines last running after the player started, stopped or switched engines by
 * hand. Turning every engine off leaves it as it was, so a pause does not forget the choice.
 */
export const lastUsedEnginesAtom = documentPreferences.atomWithStorage<string[]>(
    "last-used-engines",
    [],
    createZodStorage(z.array(z.string().min(1)).max(MAX_LAST_USED_ENGINES), localStorage),
);

/** Whether this tab already had its one automatic start (or the player chose before it came). */
const engineStartDoneFamily = tabAtomFamily((_tab: string) => atom(false));

function runningEngineIds(get: Getter, tab: string): string[] {
    return (get(enginesAtom) ?? [])
        .filter(
            (engine) =>
                engine.loaded && get(tabEngineSettingsFamily({ tab, engineId: engine.id })).enabled,
        )
        .map((engine) => engine.id);
}

/**
 * Records the player's own start, stop or switch of engines in `tab`: it ends the tab's automatic
 * start (a choice made before the board's first showing wins) and remembers the engines now
 * running for the next boards. Call it only for the player's own choice, never after an automatic
 * start.
 */
export const rememberTabEnginesAtom = atom(null, (get, set, tab: string) => {
    set(engineStartDoneFamily(tab), true);
    const running = runningEngineIds(get, tab);
    if (running.length === 0) return;
    const previous = get(lastUsedEnginesAtom);
    if (running.length === previous.length && running.every((id, i) => id === previous[i])) return;
    set(lastUsedEnginesAtom, running.slice(0, MAX_LAST_USED_ENGINES));
});

/**
 * Starts the engines of the player's setting in `tab`, once per tab: the remembered engines that are
 * still loaded (Last used), every loaded engine (All loaded), or none (Off). Waits while the engine
 * list is not read yet; a tab that already runs an engine is left as it is.
 */
export const startTabEnginesOnceAtom = atom(null, (get, set, tab: string) => {
    if (get(engineStartDoneFamily(tab))) return;
    const engines = get(enginesAtom);
    if (!engines) return;
    set(engineStartDoneFamily(tab), true);
    if (runningEngineIds(get, tab).length > 0) return;
    const mode = get(engineStartModeAtom);
    if (mode === "off") return;
    const loaded = engines.filter((engine) => engine.loaded).map((engine) => engine.id);
    const remembered = new Set(get(lastUsedEnginesAtom));
    const chosen = mode === "allLoaded" ? loaded : loaded.filter((id) => remembered.has(id));
    for (const engineId of chosen) {
        set(tabEngineSettingsFamily({ tab, engineId }), (settings) => ({
            ...settings,
            enabled: true,
        }));
    }
});

export const allEnabledFamily = tabAtomFamily((tab: string) =>
    atom((get) => {
        const engines = get(enginesAtom);
        if (!engines) return false;

        const v = engines
            .filter((e) => e.loaded)
            .every((engine) => {
                const atom = tabEngineSettingsFamily({ tab, engineId: engine.id });
                return get(atom).enabled;
            });

        return v;
    }),
);

/**
 * Starts or stops every loaded engine in `tab` without remembering it, for automatic starts such
 * as training's. The player's own play/pause goes through `enableAllByHandFamily`.
 */
export const enableAllFamily = tabAtomFamily((tab: string) =>
    atom(null, (get, set, value: boolean) => {
        const engines = get(enginesAtom);
        if (!engines) return;

        for (const engine of engines.filter((e) => e.loaded)) {
            const atom = tabEngineSettingsFamily({ tab, engineId: engine.id });
            set(atom, { ...get(atom), enabled: value });
        }
    }),
);

/** The player's play/pause of every engine in `tab`, remembered for the next boards. */
export const enableAllByHandFamily = tabAtomFamily((tab: string) =>
    atom(null, (_get, set, value: boolean) => {
        set(enableAllFamily(tab), value);
        set(rememberTabEnginesAtom, tab);
    }),
);
