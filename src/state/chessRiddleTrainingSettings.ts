import type {
    AccountError,
    OpeningFilter,
    TrainingOpening,
    TrainingSettingField,
    TrainingSettings,
} from "@/bindings";
import { ChessRiddleCommandError, requiresChessRiddleConnection } from "@/platform/chessriddle";
import { tauri } from "@/platform/tauri";

/** Mirrors the server's mixed positional share: 10 to 90 percent in steps of 10, default 50. */
export const POSITIONAL_PERCENTAGE = { min: 10, max: 90, step: 10, default: 50 } as const;

/** Mirror the server's ranges of the visualization modes: announced half-moves, and pieces. */
export const PRE_MOVES = { min: 1, max: 10, default: 3 } as const;
export const PIECES = { min: 4, max: 10, default: 6 } as const;
/**
 * The opening's length in full moves as the website offers it. The server also takes 4 and 5, so a
 * saved length may lie below `min`.
 */
export const OFFERED_OPENING_MOVES = { min: 6, max: 20, default: 8 } as const;

/** Mirrors the website's speeds of the voice output, in percent of its normal one. */
export const VOICE_SPEEDS = { offered: [50, 75, 100, 125, 150], default: 100 } as const;

export const defaultTrainingSettings: TrainingSettings = {
    difficulty: 0,
    motif: null,
    showTimer: false,
    showMoveCounter: false,
    timerMode: "up",
    timerDuration: 300,
    ratedDefault: true,
    // The website's default: the board stays still while solving.
    showMoves: false,
    // The website's default: the opponent's move into the puzzle is shown.
    showEntranceMove: true,
    // The website's default positional share of mixed puzzles.
    positionalPercentage: POSITIONAL_PERCENTAGE.default,
    preMoves: PRE_MOVES.default,
    pieces: PIECES.default,
    openingMoves: OFFERED_OPENING_MOVES.default,
    showOpeningMoves: false,
    voiceOutput: false,
    voiceSpeed: VOICE_SPEEDS.default,
};
type Api = Pick<
    typeof tauri,
    | "chessriddleTrainingSettings"
    | "chessriddleSaveTrainingSettings"
    | "chessriddleTrainingMotifs"
    | "chessriddleTrainingOpenings"
>;
type State = {
    status: "idle" | "loading" | "ready" | "unavailable";
    values: TrainingSettings;
    motifs: string[];
    error: AccountError | null;
    motifError: AccountError | null;
    /** The website's catalogue of openings; null until it has been read. */
    openings: TrainingOpening[] | null;
    openingsError: AccountError | null;
    /**
     * The opening the opening blunders come from; null for all. The website keeps it for the visit
     * and not with the account, so Studio keeps it while it runs.
     */
    opening: OpeningFilter | null;
    saveError: AccountError | null;
    saving: boolean;
    reconciling: boolean;
};

/**
 * One account-scoped, memory-only settings owner. Reset retires every pending response.
 * The account holds the settings: a save sends only the fields the user changed, and `refresh`
 * picks up a change made on the website.
 */
export function createTrainingSettingsStore(api: Api) {
    const initial = (): State => ({
        status: "idle",
        values: { ...defaultTrainingSettings },
        motifs: [],
        error: null,
        motifError: null,
        openings: null,
        openingsError: null,
        opening: null,
        saveError: null,
        saving: false,
        reconciling: false,
    });
    let state = initial();
    let confirmed = { ...defaultTrainingSettings };
    let generation = Symbol();
    let loading: Promise<void> | null = null;
    let motifRequest: symbol | null = null;
    let openingsRequest: Promise<void> | null = null;
    let desired: TrainingSettings = { ...defaultTrainingSettings };
    // The fields changed here and not yet sent; the server's value wins for every other field.
    const pending = new Set<TrainingSettingField>();
    let refreshRequest: symbol | null = null;
    const listeners = new Set<() => void>();
    const publish = (patch: Partial<State>) => {
        state = { ...state, ...patch };
        listeners.forEach((listener) => listener());
    };
    /**
     * The defaults stand in only for settings that the website does not open to this Studio, which is
     * no error, or whose account is gone. On any other failure the last confirmed values stay, and
     * nothing may be served with them until a read succeeds (`readError`).
     */
    const unavailable = (code: AccountError) => {
        if (code === "updateRequired" || requiresChessRiddleConnection(code))
            confirmed = { ...defaultTrainingSettings };
        publish({
            status: "unavailable",
            values: { ...confirmed },
            error: code === "updateRequired" ? null : code,
        });
    };
    /** The error of a failed read while no later one succeeded. */
    const readError = () => (state.status === "unavailable" ? state.error : null);
    const readSettings = async (identity: symbol) => {
        try {
            const values = await api.chessriddleTrainingSettings();
            if (generation === identity) {
                confirmed = values;
                publish({ values, status: "ready", error: null });
            }
        } catch (cause) {
            if (generation === identity) unavailable(new ChessRiddleCommandError(cause).code);
        }
    };
    const readMotifs = async () => {
        const identity = generation;
        const request = Symbol();
        motifRequest = request;
        try {
            const motifs = await api.chessriddleTrainingMotifs();
            if (generation === identity && motifRequest === request)
                publish({ motifs, motifError: null });
        } catch (cause) {
            if (generation === identity && motifRequest === request)
                publish({ motifs: [], motifError: new ChessRiddleCommandError(cause).code });
        } finally {
            if (motifRequest === request) motifRequest = null;
        }
    };
    const readOpenings = async () => {
        const identity = generation;
        publish({ openingsError: null });
        try {
            const openings = await api.chessriddleTrainingOpenings();
            if (generation === identity) publish({ openings });
        } catch (cause) {
            if (generation !== identity) return;
            const code = new ChessRiddleCommandError(cause).code;
            publish({ openingsError: code });
            // A lost connection shows in the panel, which offers to connect again.
            if (requiresChessRiddleConnection(code)) unavailable(code);
        }
    };
    /** Reads the openings when they are first needed; after a failed read, again. */
    const loadOpenings = (): Promise<void> => {
        if (state.openings) return Promise.resolve();
        if (openingsRequest) return openingsRequest;
        const request = readOpenings().finally(() => {
            if (openingsRequest === request) openingsRequest = null;
        });
        openingsRequest = request;
        return request;
    };
    const load = (force = false): Promise<void> => {
        if (loading) return loading;
        if (!force && state.status !== "idle" && !readError()) return Promise.resolve();
        // A fresh read supersedes a refresh still running.
        refreshRequest = null;
        const identity = generation;
        publish({ status: "loading", error: null });
        const promise = Promise.all([readSettings(identity), readMotifs()])
            .then(() => {})
            .finally(() => {
                if (loading === promise) loading = null;
            });
        loading = promise;
        return promise;
    };
    // The saved values with the changes still waiting to be sent laid over them.
    const withPending = (saved: TrainingSettings): TrainingSettings => ({
        ...saved,
        ...Object.fromEntries([...pending].map((field) => [field, desired[field]])),
    });
    const drain = async () => {
        if (state.saving || state.reconciling || pending.size === 0) return;
        const identity = generation;
        publish({ saving: true, saveError: null });
        try {
            while (pending.size > 0 && generation === identity) {
                const settings = desired;
                const fields = [...pending];
                pending.clear();
                const saved = await api.chessriddleSaveTrainingSettings({ settings, fields });
                if (generation === identity) {
                    confirmed = saved;
                    publish({ values: withPending(saved) });
                }
            }
        } catch (cause) {
            if (generation !== identity) return;
            pending.clear();
            publish({ saveError: new ChessRiddleCommandError(cause).code, reconciling: true });
            await readSettings(identity);
        } finally {
            if (generation === identity) publish({ saving: false, reconciling: false });
        }
    };
    return {
        get: () => state,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        /** Reads the account's settings once; after a failed read, again. */
        load,
        readError,
        async settled() {
            while (state.saving || state.reconciling) {
                await new Promise<void>((resolve) => {
                    const listener = () => {
                        if (state.saving || state.reconciling) return;
                        listeners.delete(listener);
                        resolve();
                    };
                    listeners.add(listener);
                });
            }
        },
        retryMotifs: readMotifs,
        loadOpenings,
        chooseOpening(opening: OpeningFilter | null) {
            publish({ opening });
        },
        /** Reads the account again, for a change made on the website. Local changes win. */
        async refresh() {
            if (readError()) return load();
            if (state.status !== "ready" || state.saving || state.reconciling || pending.size > 0)
                return;
            const identity = generation;
            const request = Symbol();
            refreshRequest = request;
            try {
                const values = await api.chessriddleTrainingSettings();
                if (
                    generation === identity &&
                    refreshRequest === request &&
                    !state.saving &&
                    !state.reconciling &&
                    pending.size === 0
                ) {
                    confirmed = values;
                    publish({ values });
                }
            } catch (cause) {
                // A lost connection forgets the account's settings and shows why, as a failed read
                // does. On any other failure the settings shown stay, and the next refresh tries
                // again.
                const code = new ChessRiddleCommandError(cause).code;
                if (
                    generation === identity &&
                    refreshRequest === request &&
                    requiresChessRiddleConnection(code)
                )
                    unavailable(code);
            } finally {
                if (refreshRequest === request) refreshRequest = null;
            }
        },
        effective: (snapshot = state) => ({
            ...confirmed,
            motif:
                confirmed.motif && snapshot.motifs.includes(confirmed.motif)
                    ? confirmed.motif
                    : null,
        }),
        change(patch: Partial<TrainingSettings>) {
            if (state.status !== "ready" || state.reconciling) return;
            refreshRequest = null;
            desired = { ...state.values, ...patch };
            for (const field of Object.keys(patch) as TrainingSettingField[]) pending.add(field);
            publish({ values: desired });
            void drain();
        },
        reset() {
            generation = Symbol();
            loading = null;
            motifRequest = null;
            openingsRequest = null;
            refreshRequest = null;
            desired = { ...defaultTrainingSettings };
            pending.clear();
            confirmed = { ...defaultTrainingSettings };
            state = initial();
            listeners.forEach((listener) => listener());
        },
    };
}

export const trainingSettings = createTrainingSettingsStore({
    chessriddleTrainingSettings: () => tauri.chessriddleTrainingSettings(),
    chessriddleSaveTrainingSettings: (change) => tauri.chessriddleSaveTrainingSettings(change),
    chessriddleTrainingMotifs: () => tauri.chessriddleTrainingMotifs(),
    chessriddleTrainingOpenings: () => tauri.chessriddleTrainingOpenings(),
});
