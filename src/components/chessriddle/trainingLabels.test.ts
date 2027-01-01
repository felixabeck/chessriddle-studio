import { createInstance } from "i18next";
import { expect, test } from "vitest";
import type { TrainingFeedback } from "@/bindings";
import {
    difficultyOptions,
    groupedMotifOptions,
    motifCategoryLabels,
    motifContextLabel,
    motifDescription,
    motifLabel,
    trainingFeedbackMessage,
} from "./trainingLabels";
import { catalogueI18n } from "@/tests/catalogues";
import { CATEGORY_ORDER, motifMeta } from "./motifCatalog";

const catalogues = import.meta.glob<{ translation: Record<string, string> }>(
    "../../translation/*.json",
    { eager: true, import: "default" },
);

// Added since 44d7e34e0 by phases 1 and 2 of the training tree plan.
const phaseKeys = [
    "Training.InputLimit",
    "Training.OnlyOneMoveAllowed",
    "Training.Settings.Categories.All",
    "Training.Settings.Categories.Tactics",
    "Training.Settings.Categories.Mates",
    "Training.Settings.Categories.Endgames",
    "Training.Settings.Categories.Phases",
    "Training.Settings.Categories.Position",
    "Training.Settings.Categories.Other",
    "Training.Settings.ShowSolutionLength",
];

test.each(Object.entries(catalogues))(
    "all phase 1 and 2 strings resolve without fallback in %s",
    async (_path, catalogue) => {
        const instance = createInstance();
        await instance.init({
            lng: "test",
            fallbackLng: false,
            keySeparator: false,
            resources: { test: catalogue },
        });
        for (const key of phaseKeys) {
            expect({
                key,
                value: catalogue.translation[key],
                exists: instance.exists(key),
                resolved: instance.t(key),
            }).toEqual({
                key,
                value: expect.stringMatching(/\S/),
                exists: true,
                resolved: catalogue.translation[key],
            });
        }
        expect(Object.keys(motifCategoryLabels(instance.t))).toEqual(["all", ...CATEGORY_ORDER]);
        expect(difficultyOptions(instance.t).map((option) => option.glyph)).toEqual([
            "♙",
            "♘",
            "♗",
            "♖",
            "♕",
        ]);
    },
);

test("copied motif categories and icons include safe unknown-key fallbacks", () => {
    expect(motifMeta("fork")).toEqual({ category: "tactics", icon: "🔱" });
    expect(motifMeta("mateIn2")).toEqual({ category: "mates", icon: "#2" });
    expect(motifMeta("bishopEndgame").category).toBe("endgames");
    expect(motifMeta("opening").category).toBe("phases");
    expect(motifMeta("promotion").category).toBe("position");
    expect(motifMeta("veryLong")).toEqual({ category: "other", icon: "🔢" });
    for (const name of ["futureMotif42", "constructor", "__proto__"]) {
        expect(motifMeta(name)).toEqual({ category: "other", icon: "•" });
    }
});
test.each(Object.entries(catalogues))(
    "all 62 motif names and descriptions resolve without fallback in %s",
    async (_path, catalogue) => {
        const instance = createInstance();
        await instance.init({
            lng: "test",
            fallbackLng: false,
            keySeparator: false,
            resources: { test: catalogue },
        });
        const names = Object.keys(catalogue.translation)
            .filter((key) => key.startsWith("Training.Motif."))
            .map((key) => key.slice("Training.Motif.".length));
        expect(names).toHaveLength(62);
        for (const name of names) {
            const label = motifLabel(name, instance.t);
            expect(label).toBe(catalogue.translation[`Training.Motif.${name}`]);
            expect(label).not.toContain("Training.Motif.");
            const description = motifDescription(name, instance.t);
            expect(description).toBe(catalogue.translation[`Training.MotifDescription.${name}`]);
            expect(description).toMatch(/\S/);
        }
        expect(motifLabel("futureMotif42", instance.t)).toBe("Future Motif 42");
        for (const name of ["futureMotif42", "constructor"]) {
            expect(motifDescription(name, instance.t)).toBeNull();
            expect(motifLabel(name, instance.t)).toEqual(expect.any(String));
        }
    },
);

// Every worded verdict feedback, with the move parameters it interpolates.
const feedbackCases: [TrainingFeedback, string[]][] = [
    [{ code: "noMistakes" }, []],
    [{ code: "playerMoveNotBest", san: "Nf3" }, ["[Nf3]"]],
    [{ code: "illegalMove", san: "e8=Q" }, ["[e8=Q]"]],
    [{ code: "playerMated" }, []],
    [{ code: "draw", detail: null }, []],
    [{ code: "draw", detail: { kind: "stalemate", san: "Qg6" } }, ["[Qg6]"]],
    [{ code: "draw", detail: { kind: "insufficientMaterial", san: "Bxf7" } }, ["[Bxf7]"]],
    [{ code: "draw", detail: { kind: "threefoldRepetition", san: "Kh1" } }, ["[Kh1]"]],
    [{ code: "draw", detail: { kind: "fiftyMoves", san: "Rd8" } }, ["[Rd8]"]],
    [{ code: "opponentDefenseWeak", sans: ["Qc7", "Nd4"] }, ["[Qc7]", "[Nd4]"]],
    [{ code: "opponentResponseMissing" }, []],
    [{ code: "lineTooShort" }, []],
    [{ code: "misclassified" }, []],
    [
        {
            code: "wrongPosition",
            actual: 4,
            selected: 7,
            moveNumber: 5,
            black: false,
            san: "Nxe5",
        },
        ["4", "7", "5.[Nxe5]"],
    ],
    [
        {
            code: "wrongPosition",
            actual: 4,
            selected: 4,
            moveNumber: 4,
            black: true,
            san: "Nxe4",
        },
        ["4...[Nxe4]"],
    ],
];

test.each(Object.entries(catalogues))(
    "every verdict feedback resolves with its moves and without fallback in %s",
    async (path, catalogue) => {
        const instance = createInstance();
        await instance.init({
            lng: "test",
            fallbackLng: false,
            keySeparator: false,
            interpolation: { escapeValue: false },
            resources: { test: catalogue },
        });
        const locale = path.replace(/^.*\/|\.json$/g, "");
        const messages = new Set<string>();
        for (const [feedback, moves] of feedbackCases) {
            const message = trainingFeedbackMessage(
                feedback,
                instance.t,
                (san) => `[${san}]`,
                locale,
            );
            // A resolved sentence: no raw key, no unfilled placeholder, every move in it.
            expect({
                feedback,
                resolved: /\S/.test(message ?? "") && !/Training\.|\{\{/.test(message ?? ""),
                missing: moves.filter((move) => !message?.includes(move)),
            }).toEqual({ feedback, resolved: true, missing: [] });
            messages.add(message!);
        }
        expect(messages.size).toBe(feedbackCases.length);
        for (const code of ["correct", "incorrect"] as const)
            expect(trainingFeedbackMessage({ code }, instance.t, (san) => san, locale)).toBeNull();
        for (const key of [
            "Training.Start",
            "Training.Hint",
            "Training.HintUsed",
            "Training.NoHint",
        ])
            expect({ key, value: catalogue.translation[key] }).toEqual({
                key,
                value: expect.stringMatching(/\S/),
            });
    },
);

test("the weak-defence alternatives read as a list in the reader's language", async () => {
    const instance = createInstance();
    await instance.init({
        lng: "en",
        keySeparator: false,
        interpolation: { escapeValue: false },
        resources: {
            en: { translation: { "Training.Feedback.OpponentDefenseWeak": "{{moves}} x" } },
        },
    });
    const weak = (locale: string) =>
        trainingFeedbackMessage(
            { code: "opponentDefenseWeak", sans: ["Qc7", "Nd4", "Kh8"] },
            instance.t,
            (san) => san,
            locale,
        );
    expect(weak("en-US")).toBe("Qc7, Nd4, and Kh8 x");
    expect(weak("de-DE")).toBe("Qc7, Nd4 und Kh8 x");
    expect(weak("not a locale!")).toBe("Qc7, Nd4, and Kh8 x");
});

test("motifContextLabel prefixes endgame and mate motifs without repeating Checkmate", async () => {
    const en = await catalogueI18n("en-US");
    const de = await catalogueI18n("de-DE");

    expect(motifContextLabel("fork", en.t)).toBe("Fork");
    expect(motifContextLabel("fork", de.t)).toBe("Gabel");
    expect(motifContextLabel("queenEndgame", en.t)).toBe("Endgames: Queen");
    expect(motifContextLabel("queenEndgame", de.t)).toBe("Endspiele: Dame");
    expect(motifContextLabel("smotheredMate", en.t)).toBe("Checkmates: Smothered");
    expect(motifContextLabel("smotheredMate", de.t)).toBe("Mattbilder: Ersticktes Matt");
    expect(motifContextLabel("mate", en.t)).toBe("Checkmate");
    expect(motifContextLabel("mate", de.t)).toBe("Schachmatt");
    expect(motifContextLabel("custom_theme", de.t)).toBe("Custom Theme");
});

test("groupedMotifOptions groups by category, sorts by shown label, and guards malformed locales", async () => {
    const de = await catalogueI18n("de-DE");
    const groups = groupedMotifOptions(
        ["fork", "pin", "bishopEndgame", "queenEndgame", "custom_theme", "fork"],
        de.t,
        "de-DE",
    );
    expect(groups).toEqual([
        {
            group: "Taktik",
            items: [
                { value: "pin", label: "Fesselung" },
                { value: "fork", label: "Gabel" },
            ],
        },
        {
            group: "Endspiele",
            items: [
                { value: "queenEndgame", label: "Endspiele: Dame" },
                { value: "bishopEndgame", label: "Endspiele: Läufer" },
            ],
        },
        {
            group: "Sonstige",
            items: [{ value: "custom_theme", label: "Custom Theme" }],
        },
    ]);

    const en = await catalogueI18n("en-US");
    expect(
        groupedMotifOptions(["queenEndgame", "fork"], en.t, "not_a_valid_locale_tag!!!"),
    ).toEqual([
        { group: "Tactics", items: [{ value: "fork", label: "Fork" }] },
        { group: "Endgames", items: [{ value: "queenEndgame", label: "Endgames: Queen" }] },
    ]);
});
