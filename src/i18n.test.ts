import { beforeEach, describe, expect, test, vi } from "vitest";
import extractorConfig from "../i18next.config.ts?raw";
import { supportedLocales as checkedLocales } from "../scripts/i18n-completeness.mjs";
import { resolveSupportedLocale, supportedLocales } from "./i18n";

const catalogues = import.meta.glob<{ translation: Record<string, string> }>(
    "./translation/*.json",
    { eager: true, import: "default" },
);

const { init, changeLanguage, addResourceBundle, hasResourceBundle } = vi.hoisted(() => ({
    init: vi.fn().mockResolvedValue(undefined),
    changeLanguage: vi.fn().mockResolvedValue(undefined),
    addResourceBundle: vi.fn(),
    hasResourceBundle: vi.fn().mockReturnValue(false),
}));

vi.mock("i18next", () => ({
    default: {
        use: vi.fn().mockReturnThis(),
        init,
        changeLanguage,
        addResourceBundle,
        hasResourceBundle,
    },
}));

describe("i18n catalogue loading", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        hasResourceBundle.mockReturnValue(false);
        window.localStorage.clear();
        vi.resetModules();
    });

    test("loads the selected catalogue and en-US fallback only", async () => {
        const { changeLocale } = await import("./i18n");

        await expect(changeLocale("de-DE")).resolves.toBe("de-DE");

        expect(addResourceBundle).toHaveBeenCalledTimes(2);
        expect(addResourceBundle.mock.calls.map(([locale]) => locale).sort()).toEqual([
            "de-DE",
            "en-US",
        ]);
        expect(
            addResourceBundle.mock.calls.every(
                ([, , catalogue]) => "Home.Card.AnalysisBoard.Title" in catalogue,
            ),
        ).toBe(true);
        expect(changeLanguage).toHaveBeenCalledWith("de-DE");
    });

    test.each(supportedLocales)("%s loads its own catalogue", async (locale) => {
        const { changeLocale } = await import("./i18n");

        await expect(changeLocale(locale)).resolves.toBe(locale);

        const loaded = addResourceBundle.mock.calls.find(([name]) => name === locale)!;
        expect(loaded[2]).toEqual(catalogues[`./translation/${locale}.json`].translation);
    });

    test("the extractor, the completeness check and the app cover the same languages", () => {
        const expected = [...supportedLocales].sort();
        expect(Object.keys(catalogues).sort()).toEqual(
            expected.map((locale) => `./translation/${locale}.json`),
        );
        expect([...checkedLocales].sort()).toEqual(expected);
        const extracted = extractorConfig.match(/locales: \[([^\]]*)\]/)![1];
        expect([...extracted.matchAll(/"([^"]+)"/g)].map(([, locale]) => locale).sort()).toEqual(
            expected,
        );
    });

    test("normalizes aliases and falls back deterministically", async () => {
        expect(resolveSupportedLocale("de_DE")).toBe("de-DE");
        expect(resolveSupportedLocale("fr-CA")).toBe("fr-FR");
        expect(resolveSupportedLocale("nl-BE")).toBe("nl-NL");
        expect(resolveSupportedLocale("unsupported")).toBe("en-US");
    });

    test.each([
        ["en", "en-US"],
        ["en-AU", "en-US"],
        ["en_IN", "en-US"],
        ["en-GB", "en-GB"],
        ["en-gb", "en-GB"],
        ["zh", "zh-CN"],
        ["zh-SG", "zh-CN"],
        ["zh-HK", "zh-TW"],
        ["zh_MO", "zh-TW"],
        ["zh-Hant", "zh-TW"],
        ["zh-Hant-HK", "zh-TW"],
        ["zh-Hans-HK", "zh-CN"],
        ["zh-Hant-CN", "zh-TW"],
        ["zh-Hans-TW", "zh-CN"],
        ["zh-TW", "zh-TW"],
        ["pt-BR", "pt-PT"],
        ["nn", "nb-NO"],
        ["nn-NO", "nb-NO"],
        ["nn_NO", "nb-NO"],
        ["no", "nb-NO"],
        ["no-NO", "nb-NO"],
    ])("resolves %s to the language's chosen catalogue %s", (tag, expected) => {
        expect(resolveSupportedLocale(tag)).toBe(expected);
    });

    test("initialization honors the persisted language", async () => {
        window.localStorage.setItem("i18nextLng", "zh-TW");
        const { initializeI18n } = await import("./i18n");

        await initializeI18n();

        expect(init).toHaveBeenCalledTimes(1);
        expect(changeLanguage).toHaveBeenCalledWith("zh-TW");
    });

    test.each([
        ["en-AU", "en-US"],
        ["zh-HK", "zh-TW"],
        ["nn-NO", "nb-NO"],
    ])(
        "first launch on an OS language of %s initializes i18next with %s",
        async (osLanguage, expected) => {
            const languageSpy = vi.spyOn(navigator, "language", "get").mockReturnValue(osLanguage);
            try {
                const { initializeI18n } = await import("./i18n");

                await initializeI18n();

                expect(init).toHaveBeenCalledWith(expect.objectContaining({ lng: expected }));
                expect(changeLanguage).toHaveBeenCalledWith(expected);
            } finally {
                languageSpy.mockRestore();
            }
        },
    );

    test("zh-TW, zh-CN and tr-TR each use one consistent name for Studio's Library", () => {
        const en = catalogues["./translation/en-US.json"].translation;
        const zhTw = catalogues["./translation/zh-TW.json"].translation;
        const zhCn = catalogues["./translation/zh-CN.json"].translation;
        const trTr = catalogues["./translation/tr-TR.json"].translation;

        expect(zhTw["SideBar.Library"]).toBe("棋庫");
        expect(zhTw["Library.Title"]).toBe("棋庫");
        expect(zhTw["SideBar.Library"]).not.toBe(zhTw["Board.Tabs.Database"]);
        expect(zhCn["SideBar.Library"]).toBe("资料库");
        expect(zhCn["Library.Title"]).toBe("资料库");
        expect(trTr["SideBar.Library"]).toBe("Kütüphane");
        expect(trTr["Library.Title"]).toBe("Kütüphane");

        const problems: string[] = [];
        // f-20261230-96: Coach.Training.MaterialStatus.Library is a training-material status
        // (Active / Library / Completed), not Studio's Library page, so it is not held to the page name.
        const libraryKeys = Object.entries(en)
            .filter(
                ([key, value]) =>
                    key !== "Coach.Training.MaterialStatus.Library" && /\blibrary\b/i.test(value),
            )
            .map(([key]) => key);
        // Guards against a filter that selects nothing, which would make the loop below pass vacuously.
        expect(libraryKeys.length).toBeGreaterThanOrEqual(55);

        for (const key of libraryKeys) {
            if (key in zhTw) {
                if (!zhTw[key].includes("棋庫")) problems.push(`zh-TW ${key}: missing 棋庫`);
                if (!/database/i.test(en[key]) && zhTw[key].includes("資料庫")) {
                    problems.push(`zh-TW ${key}: calls Library 資料庫`);
                }
                if (key === "Library.Sync.Off.Overview") {
                    if (!zhTw[key].includes("棋譜庫"))
                        problems.push(`zh-TW ${key}: missing 棋譜庫`);
                } else if (zhTw[key].includes("棋譜庫")) {
                    problems.push(`zh-TW ${key}: unexpected 棋譜庫`);
                }
            }
            if (key in zhCn) {
                if (!zhCn[key].includes("资料库")) problems.push(`zh-CN ${key}: missing 资料库`);
                if (key === "Library.Sync.Off.Overview") {
                    if (!zhCn[key].includes("棋谱库"))
                        problems.push(`zh-CN ${key}: missing 棋谱库`);
                } else if (/棋库|棋谱库/.test(zhCn[key])) {
                    problems.push(`zh-CN ${key}: unexpected 棋库/棋谱库`);
                }
            }
            if (key in trTr) {
                if (!/kütüphane/i.test(trTr[key])) problems.push(`tr-TR ${key}: missing Kütüphane`);
                if (/kitaplı[kğ]/i.test(trTr[key]))
                    problems.push(`tr-TR ${key}: contains Kitaplık`);
            }
        }
        expect(problems).toEqual([]);
        expect(zhTw["Coach.Training.MaterialStatus.Library"]).toBe("收藏");
        expect(trTr["Coach.Training.MaterialStatus.Library"]).not.toMatch(/kitaplı[kğ]/i);
    });

    test("de-DE, fr-FR, es-ES, it-IT and pt-PT call the AI Coach 'Coach' and keep trainer words only for non-AI trainers", () => {
        const en = catalogues["./translation/en-US.json"].translation;
        const fiveLocaleKeys = [
            "PersonalCoach.Setup.Button",
            "PersonalCoach.Setup.CardTitle",
            "PersonalCoach.Setup.CardBody",
            "PersonalCoach.Setup.CheckFailed",
            "PersonalCoach.Setup.FirstMessage",
            "PersonalCoach.Proposal.EditorBanner",
            "PersonalCoach.Proposal.ReplaceUnsavedBody",
        ] as const;
        const esPtExtraKeys = [
            "Coach.Notebook.Badge.ChangedByCoach",
            "Coach.Notebook.Badge.WrittenByCoach",
            "Coach.Notebook.Changes.Empty",
            "Coach.Notebook.EmptyKind.CoachNotes",
            "Coach.Notebook.KindDescription.CoachNote",
            "Coach.Notebook.Tab.CoachNotes",
            "Notation.CoachCommentHint",
            "PersonalCoach.Changes.LoadFailed",
        ] as const;
        // Exact non-AI-Coach keys where a human coach or exercise trainer is meant
        // (after stripping {{...}} placeholders so {{trainer}} does not match).
        const allowedTrainerKeys = new Set([
            "Coach.Notebook.Dialog.SourcePlaceholder",
            "Coach.Training.Activity.Coordinates",
            "Coach.Training.Activity.Endgames",
            "Coach.Training.AutoLog.Description",
            "Coach.Training.Today.StartFailed",
            "PersonalCoach.Notice.LookUp.PracticeSessions",
        ]);

        for (const key of [...fiveLocaleKeys, ...esPtExtraKeys, ...allowedTrainerKeys]) {
            expect(en).toHaveProperty(key);
        }

        const locales = [
            {
                code: "de-DE",
                catalogue: catalogues["./translation/de-DE.json"].translation,
                trainerStem: /trainer/i,
                coachKeys: fiveLocaleKeys,
            },
            {
                code: "fr-FR",
                catalogue: catalogues["./translation/fr-FR.json"].translation,
                trainerStem: /entra[îi]neur/i,
                coachKeys: fiveLocaleKeys,
            },
            {
                code: "es-ES",
                catalogue: catalogues["./translation/es-ES.json"].translation,
                trainerStem: /entrenador/i,
                coachKeys: [...fiveLocaleKeys, ...esPtExtraKeys],
            },
            {
                code: "it-IT",
                catalogue: catalogues["./translation/it-IT.json"].translation,
                trainerStem: /allenator/i,
                coachKeys: fiveLocaleKeys,
            },
            {
                code: "pt-PT",
                catalogue: catalogues["./translation/pt-PT.json"].translation,
                trainerStem: /treinador/i,
                coachKeys: [...fiveLocaleKeys, ...esPtExtraKeys],
            },
        ] as const;

        const problems: string[] = [];
        for (const { code, catalogue, trainerStem, coachKeys } of locales) {
            expect(coachKeys.length).toBeGreaterThanOrEqual(7);
            for (const key of coachKeys) {
                const value = catalogue[key];
                if (!value || !value.includes("Coach")) {
                    problems.push(`${code} ${key}: missing Coach`);
                }
            }
            for (const [key, value] of Object.entries(catalogue)) {
                const withoutPlaceholders = value.replace(/\{\{[^}]+\}\}/g, "");
                if (trainerStem.test(withoutPlaceholders) && !allowedTrainerKeys.has(key)) {
                    problems.push(`${code} ${key}: unexpected trainer word (${value})`);
                }
            }
        }
        expect(problems).toEqual([]);
    });

    test("fr-FR UI catalogue addresses the player with 'vous' outside player-to-Coach messages", () => {
        const fr = catalogues["./translation/fr-FR.json"].translation;
        expect(Object.keys(fr).length).toBeGreaterThan(400);

        // Messages spoken by the player to the Coach intentionally keep 'tu'.
        const playerToCoachAllowlist = new Set([
            "Coach.Training.Setup.CoachMessage",
            "PersonalCoach.Debrief.FirstMessage",
            "PersonalCoach.PracticeFeedback.FirstMessage",
            "PersonalCoach.Setup.FirstMessage",
        ]);
        for (const key of playerToCoachAllowlist) {
            expect(fr).toHaveProperty(key);
        }

        const informalPronoun =
            /(?<![\p{L}\p{N}_])(?:tu|ton|ta|tes|toi|te|tien|tienne|tiens|tiennes)(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])t['’][aeiouyàâäéèêëîïôöùûüh]/iu;
        const sentenceInitial2sg = /(?:^|[.!?\n]\s+)(?:Choisis|Clique)(?![\p{L}\p{N}_])/u;

        const problems: string[] = [];
        for (const [key, value] of Object.entries(fr)) {
            if (playerToCoachAllowlist.has(key)) continue;
            if (informalPronoun.test(value)) {
                problems.push(`fr-FR ${key}: informal pronoun (${value})`);
            }
            if (sentenceInitial2sg.test(value)) {
                problems.push(`fr-FR ${key}: 2sg imperative (${value})`);
            }
        }
        expect(problems).toEqual([]);

        // Explicit assertions for standalone 2sg imperatives and pronoun+imperative keys.
        const vousImperativeChecks: readonly [string, RegExp, RegExp][] = [
            ["Coach.Import.Save.Over_one", /Désactivez/, /Désactive(?![\p{L}])/u],
            ["Coach.Import.Save.Over_many", /Désactivez/, /Désactive(?![\p{L}])/u],
            ["Coach.Import.Save.Over_other", /Désactivez/, /Désactive(?![\p{L}])/u],
            ["Coach.Notebook.Changes.UndoAllGamesFailed", /Réessayez/, /Réessaie(?![\p{L}])/u],
            ["Coach.SheetImport.ChooseFailed", /Choisissez/, /Choisis(?![\p{L}])/u],
            ["Coach.SheetImport.ChooseGame", /Choisissez/, /Choisis(?![\p{L}])/u],
            ["Coach.SheetImport.Intro", /^Importez\b/, /^Importe(?![\p{L}])/u],
            ["Coach.SheetImport.SaveFailedAfter", /Enregistrez/, /Enregistre(?![\p{L}])/u],
            [
                "Coach.SheetImport.SeveralUndated",
                /Ajoutez.*relisez-la/,
                /Ajoute(?![\p{L}])|relis-la/u,
            ],
            ["Engines.Options.EvalFile.Description", /Gardez-le/, /Garde-le/],
            ["Engines.Options.EvalFileSmall.Description", /Gardez-le/, /Garde-le/],
            ["Engines.Options.Hash.Description", /restez/, /(?<![\p{L}])reste(?![\p{L}])/u],
            ["Engines.Options.nodestime.Description", /Laissez 0/, /Laisse 0/],
            ["Engines.Options.NumaPolicy.Description", /Gardez « auto »/, /Garde « auto »/],
            ["Engines.Options.SyzygyProbeDepth.Description", /Augmentez-la/, /Augmente-la/],
            [
                "PersonalCoach.Debrief.MovesChanged",
                /Affichez.*lancez/,
                /Affiche(?![\p{L}])|(?<![\p{L}])lance(?![\p{L}])/u,
            ],
            ["PersonalCoach.Start.NotReadyInTime", /Réessayez/, /Réessaie(?![\p{L}])/u],
            [
                "PersonalCoach.Start.Question.Body",
                /Commencez.*continuez/,
                /Commence(?![\p{L}])|(?<![\p{L}])continue(?![\p{L}])/u,
            ],
            ["Settings.Inputs.TextInput.Desc", /^Saisissez/, /Permets/],
        ];

        const imperativeProblems: string[] = [];
        for (const [key, expectedVous, forbiddenTu] of vousImperativeChecks) {
            const value = fr[key];
            if (!expectedVous.test(value)) {
                imperativeProblems.push(`${key}: missing vous form (${value})`);
            }
            if (forbiddenTu.test(value)) {
                imperativeProblems.push(`${key}: leftover tu form (${value})`);
            }
        }
        expect(imperativeProblems).toEqual([]);
    });
});
