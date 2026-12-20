import { expect, test } from "vitest";
import type { ConnectionSummary, ModelInfo } from "@/bindings";
import { coachModelCatalog } from "./modelCatalog";

function connection(kind: ConnectionSummary["kind"], address: string | null): ConnectionSummary {
    return { handle: "c", kind, label: "c", address, hasKey: true, account: null, status: "ready" };
}

const gemini = connection("api", "https://generativelanguage.googleapis.com/v1beta/openai");

function model(id: string, extra: Partial<ModelInfo> = {}): ModelInfo {
    return { id, name: id, effortLevels: [], defaultEffort: null, supportsTools: null, ...extra };
}

const ids = (models: readonly ModelInfo[]) => models.map((entry) => entry.id);

test("a Gemini list keeps only chat models and puts Helium first as the default", () => {
    const listed = [
        model("models/gemini-2.5-flash"),
        model("models/gemini-3.8-flash"),
        model("models/text-embedding-004"),
        model("models/gemini-embedding-001"),
        model("models/imagen-4.0-generate"),
        model("models/veo-3.0-generate"),
        model("models/gemini-2.5-flash-preview-tts"),
        model("models/gemini-2.5-flash-image"),
        model("models/gemini-4-live"),
        model("models/gemma-3-27b-it"),
        model("models/aqa"),
        model("models/gemini-4-hydrogen"),
        model("models/gemini-helium"),
    ];
    const catalog = coachModelCatalog(gemini, listed);

    expect(ids(catalog.models)).toEqual([
        "models/gemini-2.5-flash",
        "models/gemini-3.8-flash",
        "models/gemini-4-hydrogen",
        "models/gemini-helium",
    ]);
    expect(catalog.recommended.map((entry) => [entry.model.id, entry.note])).toEqual([
        ["models/gemini-helium", "freePlan"],
        ["models/gemini-4-hydrogen", "ownDailyLimit"],
        ["models/gemini-3.8-flash", "ownDailyLimit"],
    ]);
    expect(catalog.defaultModel).toBe("models/gemini-helium");
    expect(catalog.startingEffort).toBe("medium");
});

test("a recommended model the provider does not list is left out, and the next one is the default", () => {
    const catalog = coachModelCatalog(gemini, [
        model("models/gemini-3.8-flash"),
        model("models/gemini-4-hydrogen"),
    ]);
    expect(catalog.recommended.map((entry) => entry.model.id)).toEqual([
        "models/gemini-4-hydrogen",
        "models/gemini-3.8-flash",
    ]);
    expect(catalog.defaultModel).toBe("models/gemini-4-hydrogen");

    const none = coachModelCatalog(gemini, [model("models/gemini-2.5-flash")]);
    expect(none.recommended).toEqual([]);
    expect(none.defaultModel).toBeNull();
});

test("sign-ins get their recommended model, other connections none", () => {
    const plan = [model("gpt-5.4"), model("gpt-6.2-sol"), model("gpt-6.3-astra")];
    const chatGpt = coachModelCatalog(connection("chatGpt", null), plan);
    expect(chatGpt.defaultModel).toBe("gpt-6.3-astra");
    expect(ids(chatGpt.recommended.map((entry) => entry.model))).toEqual([
        "gpt-6.3-astra",
        "gpt-6.2-sol",
    ]);
    // An account that does not have Astra yet starts with Sol.
    expect(coachModelCatalog(connection("chatGpt", null), plan.slice(0, 2)).defaultModel).toBe(
        "gpt-6.2-sol",
    );
    expect(
        coachModelCatalog(connection("grok", null), [model("grok-4.6"), model("grok-3")])
            .defaultModel,
    ).toBe("grok-4.6");

    // The same ids under another address recommend nothing: the address decides the provider.
    for (const other of [
        connection("api", "https://openrouter.ai/api/v1"),
        connection("api", "http://localhost:11434/v1"),
        connection("api", "not a url"),
        connection("api", null),
        null,
    ]) {
        const catalog = coachModelCatalog(other, [...plan, model("models/gemini-4-hydrogen")]);
        expect(catalog.recommended).toEqual([]);
        expect(catalog.models).toHaveLength(4);
    }
});

test("a recommended model without reported levels takes the common three at medium", () => {
    const catalog = coachModelCatalog(gemini, [
        model("models/gemini-4-hydrogen"),
        model("models/gemini-2.5-flash"),
    ]);
    expect(catalog.models[0]).toMatchObject({
        effortLevels: ["low", "medium", "high"],
        defaultEffort: "medium",
    });
    // Other models keep what the provider reported, so the selector keeps "Provider default".
    expect(catalog.models[1]).toMatchObject({ effortLevels: [], defaultEffort: null });

    // Levels the provider reports for a recommended model are kept as they are.
    const reported = coachModelCatalog(connection("grok", null), [
        model("grok-4.6", { effortLevels: ["low", "high"], defaultEffort: "high" }),
    ]);
    expect(reported.models[0]).toMatchObject({
        effortLevels: ["low", "high"],
        defaultEffort: "high",
    });
});

test("only whole parts of an id mark a model that cannot chat; a model without tools stays", () => {
    const catalog = coachModelCatalog(connection("api", "https://openrouter.ai/api/v1"), [
        model("author/vision-no-tools", { supportsTools: false }),
        model("author/liveliness-7b"),
        model("author/imagery-chat"),
        model("text-moderation-latest"),
        model("whisper-1"),
        model("gpt-realtime"),
    ]);
    expect(ids(catalog.models)).toEqual([
        "author/vision-no-tools",
        "author/liveliness-7b",
        "author/imagery-chat",
    ]);
});
