import type { ConnectionSummary, ModelInfo } from "@/bindings";
import { COACH_EFFORT_LEVELS, DEFAULT_COACH_EFFORT } from "@/state/coach";

/**
 * Which model list a selector shows, and which model it starts with (Felix, 2026-12-07: a short
 * recommended list first, the rest behind "Show all models", and a model already chosen for a new
 * connection). Providers list every model they have, including ones that cannot chat at all; a
 * newcomer should not have to find the right one among thirty.
 */

/** The providers with a recommendation. Every other connection shows its usable models only. */
type CatalogProvider = "gemini" | "chatGpt" | "grok";

/** The short line under a recommended model in the selector. */
export type ModelNote = "recommended" | "freePlan" | "ownDailyLimit";

type Recommendation = { id: string; note: ModelNote };

/**
 * Recommended models per provider, best first; the first one present is the default. Ids are the
 * provider's own, as its model list gives them (seen in Felix's profile on 2026-12-07). A
 * recommendation the provider does not list is left out, so an old entry never offers a missing
 * model. Gemini 4 Hydrogen (2026-12-07), GPT-6.2 Sol and Grok 4.6 (step 8 and Grok runs) answered
 * real Coach turns at effort medium. GPT-6.3 Astra is Felix's choice of 2026-12-16; GPT-6.2 Sol
 * stays behind it for accounts that do not have Astra yet and as the switch after a limit. Gemini
 * Helium is Felix's choice of 2026-12-20, with Hydrogen behind it in the same way.
 */
const RECOMMENDATIONS: Record<CatalogProvider, readonly Recommendation[]> = {
    gemini: [
        // All three work with the free plan. Hydrogen and 3.8 Flash: 5 requests a minute and 20 a
        // day each (AI Studio, 2026-12-07); Google's documentation gives no number for Helium.
        { id: "models/gemini-helium", note: "freePlan" },
        { id: "models/gemini-4-hydrogen", note: "ownDailyLimit" },
        { id: "models/gemini-3.8-flash", note: "ownDailyLimit" },
    ],
    chatGpt: [
        { id: "gpt-6.3-astra", note: "recommended" },
        { id: "gpt-6.2-sol", note: "recommended" },
    ],
    grok: [{ id: "grok-4.6", note: "recommended" }],
};

/**
 * The effort a provider's models start at in every panel, before a panel's own preference (the
 * personal Coach's `high`). ChatGPT: medium (Felix, 2026-12-16). Gemini: medium (Felix, 2026-12-20).
 */
const STARTING_EFFORT: Partial<Record<CatalogProvider, string>> = {
    chatGpt: "medium",
    gemini: "medium",
};

/** The host of the Gemini preset's address (`COACH_PRESETS`). */
const GEMINI_HOST = "generativelanguage.googleapis.com";

function catalogProvider(connection: ConnectionSummary): CatalogProvider | null {
    if (connection.kind === "chatGpt" || connection.kind === "grok") return connection.kind;
    if (!connection.address) return null;
    try {
        return new URL(connection.address).hostname === GEMINI_HOST ? "gemini" : null;
    } catch {
        return null;
    }
}

/**
 * Words in a model id that mark a model which cannot hold a chat: embeddings, pictures, video,
 * speech, live audio and moderation. Matched as whole parts of the id, so `gpt-6.2-sol` is
 * never caught by a word inside another one.
 */
const NOT_CHAT_PARTS: ReadonlySet<string> = new Set([
    "aqa",
    "audio",
    "dall",
    "embed",
    "embedding",
    "embeddings",
    "image",
    "imagen",
    "live",
    "lyria",
    "moderation",
    "realtime",
    "transcribe",
    "tts",
    "veo",
    "whisper",
]);

/**
 * Whether a model holds a chat. A model that calls no tools stays: the same selector serves the
 * scoresheet photo and picture readers, which call none, and a Coach turn refuses such a model with
 * its own error (`noFunctionCalling`). Gemma models on the Gemini service are left out: they call
 * no tools there and are older, smaller models than the Gemini ones beside them.
 */
function holdsChat(model: ModelInfo, provider: CatalogProvider | null): boolean {
    const parts = model.id.toLowerCase().split(/[^a-z0-9]+/);
    if (parts.some((part) => NOT_CHAT_PARTS.has(part))) return false;
    return !(provider === "gemini" && parts.includes("gemma"));
}

type RecommendedModel = { model: ModelInfo; note: ModelNote };

export type ModelCatalog = {
    /** The models the selector offers, in the provider's order. */
    models: ModelInfo[];
    /** The recommended ones among them, best first; empty for a provider without a recommendation. */
    recommended: RecommendedModel[];
    /** The model a connection starts with while none is chosen for it. */
    defaultModel: string | null;
    /** The effort this connection starts at in every panel; `null` leaves it to the panel. */
    startingEffort: string | null;
};

/**
 * The selector's view of a connection's model list. A recommended model whose provider reports no
 * effort levels gets the common three with `medium` as its default: it is known to take them, and
 * the selector then starts it at that level instead of sending none.
 */
export function coachModelCatalog(
    connection: ConnectionSummary | null,
    listed: readonly ModelInfo[],
): ModelCatalog {
    const provider = connection ? catalogProvider(connection) : null;
    const recommendations = provider ? RECOMMENDATIONS[provider] : [];
    const recommendedIds = new Set(recommendations.map((entry) => entry.id));
    const models = listed
        .filter((model) => recommendedIds.has(model.id) || holdsChat(model, provider))
        .map((model) =>
            recommendedIds.has(model.id) && model.effortLevels.length === 0
                ? {
                      ...model,
                      effortLevels: [...COACH_EFFORT_LEVELS],
                      defaultEffort: DEFAULT_COACH_EFFORT,
                  }
                : model,
        );
    const recommended = recommendations.flatMap((entry) => {
        const model = models.find((candidate) => candidate.id === entry.id);
        return model ? [{ model, note: entry.note }] : [];
    });
    return {
        models,
        recommended,
        defaultModel: recommended[0]?.model.id ?? null,
        startingEffort: (provider && STARTING_EFFORT[provider]) ?? null,
    };
}
