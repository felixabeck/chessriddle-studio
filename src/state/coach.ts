import { atom } from "jotai";
import { atomWithStorage } from "jotai/utils";
import { z } from "zod";
import type { CoachError, ConnectionSummary, ModelInfo } from "@/bindings";
import { coachErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { warn } from "@/platform/native";
import { tauri } from "@/platform/tauri";
import type { Engine, LocalEngine } from "@/utils/engines";
import { coachEnabledAtom, refreshAssistantAvailabilityAtom } from "./coachAvailability";
import {
    createNoticeAcceptedAtom,
    createZodStorage,
    MAX_COACH_HANDLE_CHARS,
    withNoticeAccepted,
} from "./utils";

export { createNoticeAcceptedAtom, withNoticeAccepted };

export { coachEnabledAtom };

export type CoachConnectionsState =
    | { status: "loading" }
    /** `retrying`: the keyring did not answer, and the list is read again by itself. */
    | { status: "ready"; connections: ConnectionSummary[]; retrying?: true }
    | { status: "failed"; error: CoachError; retrying?: true };

/**
 * When a read the keyring did not answer is made again by itself. A keyring that is busy for a
 * moment (the start of the app) then needs no click; after the last one the player retries.
 */
export const KEYRING_RETRY_DELAYS_MS = [1_000, 4_000] as const;

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function keyringDidNotAnswer(
    state: Exclude<CoachConnectionsState, { status: "loading" }>,
): boolean {
    return state.status === "ready"
        ? state.connections.some((connection) => connection.status === "storageUnavailable")
        : state.error === "storage";
}

async function readConnections(): Promise<Exclude<CoachConnectionsState, { status: "loading" }>> {
    try {
        return { status: "ready", connections: await tauri.coachConnections() };
    } catch (cause) {
        return { status: "failed", error: coachErrorCode(cause) };
    }
}

const connectionsStateAtom = atom<CoachConnectionsState>({ status: "loading" });
const connectionsRequestAtom = atom(0);

/**
 * The native connection list. It is the only source: nothing about a connection is persisted
 * here. Mounting reads it, writing re-reads it (after a save or removal); the list shown stays in
 * place while a re-read runs, and only the newest read is accepted. A list with a connection the
 * keyring did not answer for shows at once and is read again (`KEYRING_RETRY_DELAYS_MS`); the
 * returned promise settles after the last of these reads.
 */
export const coachConnectionsAtom = atom(
    (get) => get(connectionsStateAtom),
    async (get, set) => {
        const request = get(connectionsRequestAtom) + 1;
        set(connectionsRequestAtom, request);
        const isNewest = () => get(connectionsRequestAtom) === request;
        for (const delay of [...KEYRING_RETRY_DELAYS_MS, null]) {
            const next = await readConnections();
            const retry = delay !== null && keyringDidNotAnswer(next);
            if (isNewest()) set(connectionsStateAtom, retry ? { ...next, retrying: true } : next);
            if (get(coachEnabledAtom)) void set(refreshAssistantAvailabilityAtom);
            if (!retry || !isNewest()) return;
            await pause(delay);
            if (!isNewest()) return;
        }
    },
);
coachConnectionsAtom.onMount = (reload) => {
    void reload();
};

export type CoachModelsState =
    | { connection: string | null; status: "idle" | "loading" }
    | { connection: string; status: "ready"; models: ModelInfo[]; truncated: boolean }
    | { connection: string; status: "failed"; error: CoachError };

async function readModelList(
    connection: string,
): Promise<Extract<CoachModelsState, { status: "ready" | "failed" }>> {
    try {
        const list = await tauri.coachModels(connection);
        return { connection, status: "ready", models: list.models, truncated: list.truncated };
    } catch (cause) {
        return { connection, status: "failed", error: coachErrorCode(cause) };
    }
}

const modelsStateAtom = atom<CoachModelsState>({ connection: null, status: "idle" });
const modelsRequestAtom = atom(0);

/**
 * The model list of one connection, as the provider reports it now. Writing a connection handle
 * loads its list (again); only the answer to the newest request is accepted, also when an older
 * request for the same connection answers later. A list that is ready for the same connection
 * stays in place while it is read again, and a failed re-read keeps it (the failure is logged):
 * every panel mounts with a re-read, and a known list that vanished for that moment made a start
 * request read "no model" (plan 13, T1). `"loading"` is set only when there is no ready list for
 * that connection. This read is what finds out that a sign-in has ended, so that answer reads the
 * connection list again, which then says so. A list the keyring kept from being read stays `"loading"` while it is read
 * again (`KEYRING_RETRY_DELAYS_MS`), unless a known one is shown. The returned promise settles once
 * this request has answered, also when a newer request made its answer irrelevant.
 */
export const coachModelsAtom = atom(
    (get) => get(modelsStateAtom),
    async (get, set, connection: string | null) => {
        const request = get(modelsRequestAtom) + 1;
        set(modelsRequestAtom, request);
        if (connection === null) {
            set(modelsStateAtom, { connection: null, status: "idle" });
            return;
        }
        const current = get(modelsStateAtom);
        const known = current.status === "ready" && current.connection === connection;
        if (!known) set(modelsStateAtom, { connection, status: "loading" });
        const isNewest = () => get(modelsRequestAtom) === request;
        let next = await readModelList(connection);
        for (const delay of KEYRING_RETRY_DELAYS_MS) {
            if (known || next.status === "ready" || next.error !== "storage") break;
            if (!isNewest()) return;
            await pause(delay);
            if (!isNewest()) return;
            next = await readModelList(connection);
        }
        if (!isNewest()) return;
        if (next.status === "failed" && next.error === "signInAgain") {
            void set(coachConnectionsAtom);
        }
        // Every other write of the state comes with a newer request (`rereadCoachModelsAtom` too),
        // so while this is the newest one the known list is still the one shown.
        if (next.status === "failed" && known) {
            warnSafely(
                `Coach: reading the model list again failed; the known list stays (${next.error})`,
            );
            return;
        }
        set(modelsStateAtom, next);
    },
);

/**
 * After a save that kept a connection's handle: drops its model list and reads it again, if that is
 * the list held. A list read with the old key is not a known one, so a key that is refused now shows
 * its error. Another connection's list stays: the one held belongs to the chosen connection.
 */
export const rereadCoachModelsAtom = atom(null, async (get, set, connection: string) => {
    if (get(modelsStateAtom).connection !== connection) return;
    set(modelsStateAtom, { connection, status: "loading" });
    await set(coachModelsAtom, connection);
});

/** The native bounds of a model id and an effort level. */
const MAX_MODEL_CHARS = 200;
const MAX_EFFORT_CHARS = 32;
/** An engine's immutable id. */
const MAX_ENGINE_ID_CHARS = 128;

/**
 * The connections for which the user accepted the notice before a picture is sent (a board
 * picture in the lesson dialog; plan 5c's document pictures). Per connection handle, newest last.
 */
export const pictureNoticeAcceptedAtom = createNoticeAcceptedAtom("picture-notice-accepted", {
    getOnInit: true,
});

/**
 * The connections for which the user accepted the notice before the position of a picture
 * attached to a Coach or Assistant question is read. Per connection handle, newest last; its own
 * text says that Studio does not keep the picture, unlike the lesson picture's notice.
 */
export const chatPictureNoticeAcceptedAtom = createNoticeAcceptedAtom(
    "chat-picture-notice-accepted",
    { getOnInit: true },
);

/**
 * The connections for which the user accepted the notice before a chess book's picture is sent (a
 * diagram from the Book panel, or book pages for the book's moves). Per connection handle, newest
 * last; separate from the lesson picture's notice, which says something else.
 */
export const bookPictureNoticeAcceptedAtom = createNoticeAcceptedAtom(
    "book-picture-notice-accepted",
    { getOnInit: true },
);

/** Opens the provider's page where the usage of a ChatGPT plan is managed, in the system browser. */
export function openCoachUsage() {
    tauri.coachOpenUsage().catch((cause: unknown) => {
        void warn(`The usage page could not be opened: ${String(cause)}`);
    });
}

/**
 * Whether the user has seen, once, that a ChatGPT sign-in means requests use their ChatGPT plan.
 * The provider asks for that notice at the first sign-in and not again.
 */
export const coachPlanNoticeSeenAtom = atomWithStorage<boolean>(
    "coach-plan-notice-seen",
    false,
    createZodStorage(z.boolean(), localStorage),
);

/** `null` effort means "provider default": no effort level is sent. */
const selectionSchema = z.object({
    connection: z.string().max(MAX_COACH_HANDLE_CHARS).nullable(),
    model: z.string().max(MAX_MODEL_CHARS).nullable(),
    effort: z.string().max(MAX_EFFORT_CHARS).nullable(),
});

export type CoachSelection = z.output<typeof selectionSchema>;

const NO_SELECTION: CoachSelection = { connection: null, model: null, effort: null };

/** What the user last chose. It names native things, so every read goes through `effectiveCoachSelection`. */
export const coachSelectionAtom = atomWithStorage<CoachSelection>(
    "coach-selection",
    NO_SELECTION,
    createZodStorage(selectionSchema, localStorage),
    { getOnInit: true },
);

export const COACH_EFFORT_LEVELS = ["low", "medium", "high"] as const;

/** The effort levels the selector offers for a model: the provider's own list, or the common three. */
export function coachEffortLevels(model: ModelInfo | null): readonly string[] {
    return model && model.effortLevels.length > 0 ? model.effortLevels : COACH_EFFORT_LEVELS;
}

/**
 * The native question limit of every turn kind (`MAX_QUESTION_CHARS`, step 19, C), and the most
 * characters of the profile's chess background (`MAX_BACKGROUND_CHARS`, the same limit).
 */
export const MAX_QUESTION_CHARS = 32_000;

/** The level a panel prefers when the user chose none (step 19, D: the personal Coach, `high`). */
export const DEFAULT_COACH_EFFORT = "medium";

/**
 * The effort that applies when the user chose none: for a model whose provider reports its levels,
 * an explicit level (`preferred` if offered, else `medium` if offered, else the provider's stated
 * default, else the first); for every other model nothing is sent.
 */
export function defaultCoachEffort(
    model: ModelInfo | null,
    preferred: string = DEFAULT_COACH_EFFORT,
): string | null {
    if (!model || model.effortLevels.length === 0) return null;
    if (model.effortLevels.includes(preferred)) return preferred;
    if (model.effortLevels.includes(DEFAULT_COACH_EFFORT)) return DEFAULT_COACH_EFFORT;
    return model.defaultEffort ?? model.effortLevels[0];
}

export type EffectiveCoachSelection = {
    connection: ConnectionSummary | null;
    model: ModelInfo | null;
    effort: string | null;
};

/** Builds a persisted selection for switching to `connection`, clearing model and effort. */
export function selectCoachConnection(connection: string | null): CoachSelection {
    return { connection, model: null, effort: null };
}

/**
 * The connection the Coach uses: the stored one while it is ready, otherwise the only ready
 * connection when there is exactly one, otherwise none. A stored one that is listed but not ready
 * (its sign-in ended, it needs repair, or the keyring did not answer) is never replaced: a question
 * must not go to a provider the player did not choose. With several ready connections a removed one
 * is not replaced by a guess either. A connection that was not chosen explicitly still has its own
 * notice, so nothing is sent to it before the user accepted that.
 */
export function effectiveCoachConnection(
    stored: string | null,
    connections: readonly ConnectionSummary[],
): ConnectionSummary | null {
    const found = connections.find((candidate) => candidate.handle === stored);
    if (found) return found.status === "ready" ? found : null;
    const ready = connections.filter((candidate) => candidate.status === "ready");
    return ready.length === 1 ? ready[0] : null;
}

/** Why a connection that is not ready cannot answer; `null` for a ready one. */
export function coachConnectionProblem(connection: ConnectionSummary): CoachError | null {
    switch (connection.status) {
        case "ready":
            return null;
        case "storageUnavailable":
            return "storage";
        case "signInAgain":
        case "needsRepair":
            return connection.status;
    }
}

/**
 * The stored selection checked against what exists now (connection: `effectiveCoachConnection`).
 * A stored model and effort belong to the stored connection: on a connection used without being
 * chosen they count as "none selected", so a model is never carried over to another provider.
 * While no model is chosen for the connection, `defaultModel` (the connection's recommended model)
 * applies, at its default effort. A chosen model that is gone yields "none selected"; it is never
 * replaced by another one. `models` is the list of the effective connection, `null` while it is
 * not loaded, which leaves the stored model and effort undecided rather than cleared.
 */
export function effectiveCoachSelection(
    selection: CoachSelection,
    connections: readonly ConnectionSummary[],
    models: readonly ModelInfo[] | null,
    preferredEffort: string = DEFAULT_COACH_EFFORT,
    defaultModel: string | null = null,
): EffectiveCoachSelection {
    const connection = effectiveCoachConnection(selection.connection, connections);
    if (!connection || !models) return { connection, model: null, effort: null };
    const chosen = connection.handle === selection.connection ? selection.model : null;
    const model = models.find((candidate) => candidate.id === (chosen ?? defaultModel)) ?? null;
    if (!model) return { connection, model: null, effort: null };
    const reported = model.effortLevels.length > 0;
    const offered = coachEffortLevels(model);
    const stored = chosen === null ? null : selection.effort;
    const effort =
        stored !== null && offered.includes(stored)
            ? stored
            : reported
              ? defaultCoachEffort(model, preferredEffort)
              : null;
    return { connection, model, effort };
}

/** The engine the user picked for the Coach, by its immutable id. */
export const coachEngineAtom = atomWithStorage<string | null>(
    "coach-engine",
    null,
    createZodStorage(z.string().max(MAX_ENGINE_ID_CHARS).nullable(), localStorage),
    { getOnInit: true },
);

function usable(engine: Engine): engine is LocalEngine {
    return engine.type === "local" && engine.loaded === true;
}

/** The loaded local engines the Coach can run. */
export function coachEngines(engines: readonly Engine[] | undefined): LocalEngine[] {
    return engines?.filter(usable) ?? [];
}

/** The picked engine while it is still a loaded local engine, otherwise the first one, otherwise none. */
export function effectiveCoachEngine(
    engines: readonly Engine[] | undefined,
    picked: string | null,
): LocalEngine | null {
    const candidates = coachEngines(engines);
    return candidates.find((engine) => engine.id === picked) ?? candidates[0] ?? null;
}
