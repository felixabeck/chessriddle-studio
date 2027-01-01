import { offeredPanelTabs, type DefaultPanelTab } from "@/state/atoms";
import type { ThemeChoice } from "@/state/themeChoice";
import {
    formatPieceLetters,
    localePieceLetters,
    type MoveNotationType,
    offersEnglishLetters,
} from "@/utils/moveNotation";
import { reviewMarksOptions } from "./reviewMarksOptions";
import { reviewStrengthOptions } from "./reviewStrengthOptions";
import type { SettingId } from "./settingsDescription";

type Translator = (key: string, options?: Record<string, unknown>) => string;

export interface SettingOption<Value extends string = string> {
    readonly value: Value;
    readonly label: string;
}

const LANGUAGE_COLLATOR = new Intl.Collator("en", { sensitivity: "base" });

const LANGUAGE_OPTIONS: SettingOption[] = [
    { value: "be_BY", label: "Беларуская" },
    { value: "id_ID", label: "Bahasa Indonesia" },
    { value: "zh_CN", label: "简体中文" },
    { value: "zh_TW", label: "繁體中文" },
    { value: "nl_NL", label: "Nederlands" },
    { value: "en_GB", label: "English (UK)" },
    { value: "en_US", label: "English (US)" },
    { value: "fr_FR", label: "Français" },
    { value: "pl_PL", label: "Polski" },
    { value: "nb_NO", label: "Norsk bokmål" },
    { value: "pt_PT", label: "Português" },
    { value: "ru_RU", label: "Русский" },
    { value: "es_ES", label: "Español" },
    { value: "it_IT", label: "Italiano" },
    { value: "uk_UA", label: "Українська" },
    { value: "tr_TR", label: "Türkçe" },
    { value: "hi_IN", label: "हिन्दी" },
    { value: "ko_KR", label: "한국어" },
    { value: "ja_JP", label: "日本語" },
    { value: "de_DE", label: "Deutsch" },
].sort((a, b) => LANGUAGE_COLLATOR.compare(a.label, b.label));

export function themeOptions(t: Translator): SettingOption<ThemeChoice>[] {
    return [
        { value: "auto", label: t("Settings.Appearance.Theme.Auto") },
        { value: "light", label: t("Settings.Appearance.Theme.Light") },
        { value: "dark", label: t("Settings.Appearance.Theme.Dark") },
        { value: "dim", label: t("Settings.Appearance.Theme.Dim") },
    ];
}

export interface SettingOptionFacts {
    /** The interface language, as i18next names it. */
    language: string;
    /** The stored notation: English letters stay on offer while they are the current choice. */
    moveNotationType: MoveNotationType;
    coachEnabled: boolean;
}

/**
 * The choices of every setting with a fixed list of translated or named options. The controls of
 * the Settings page offer them and its search finds a setting by them.
 */
export function settingOptions(
    t: Translator,
    { language, moveNotationType, coachEnabled }: SettingOptionFacts,
) {
    const panelLabels: Record<DefaultPanelTab, string> = {
        info: t("Board.Tabs.Info"),
        analysis: t("Board.Tabs.Analysis"),
        report: t("Board.Analysis.Report"),
        database: t("Board.Tabs.Database"),
        annotate: t("Board.Tabs.Annotate"),
        coach: t("Board.Tabs.Coach"),
    };
    const panels = offeredPanelTabs(coachEnabled).map((value) => ({
        value,
        label: panelLabels[value],
    }));
    return {
        "move-notation": [
            {
                value: "letters",
                label: t("Settings.MoveNotation.Letters", {
                    letters: formatPieceLetters(localePieceLetters(language)),
                }),
            },
            ...(offersEnglishLetters(language, moveNotationType)
                ? [{ value: "english", label: t("Settings.MoveNotation.EnglishLetters") }]
                : []),
            { value: "symbols", label: t("Settings.MoveNotation.Symbols") },
        ],
        "move-method": [
            { value: "drag", label: t("Settings.MoveMethod.Drag") },
            { value: "select", label: t("Settings.MoveMethod.Click") },
            { value: "both", label: t("Settings.MoveMethod.Both") },
        ],
        coordinates: [
            { value: "no", label: t("Settings.Coordinates.None") },
            { value: "edge", label: t("Settings.Coordinates.Edge") },
            { value: "all", label: t("Settings.Coordinates.All") },
            { value: "outside", label: t("Settings.Coordinates.Outside") },
        ],
        "animation-speed": [
            { value: "off", label: t("Settings.AnimationSpeed.Off") },
            { value: "fast", label: t("Settings.AnimationSpeed.Fast") },
            { value: "normal", label: t("Settings.AnimationSpeed.Normal") },
            { value: "slow", label: t("Settings.AnimationSpeed.Slow") },
        ],
        "material-display": [
            { value: "diff", label: t("Settings.MaterialDisplay.Diff") },
            { value: "all", label: t("Settings.MaterialDisplay.All") },
            { value: "none", label: t("Settings.MaterialDisplay.None") },
        ],
        "default-panel-tab": panels,
        "default-repertoire-panel-tab": [
            { value: "repertoire", label: t("Board.Tabs.Repertoire") },
            ...panels,
        ],
        "engine-start": [
            { value: "lastUsed", label: t("Settings.EngineStart.LastUsed") },
            { value: "off", label: t("Settings.EngineStart.Off") },
            { value: "allLoaded", label: t("Settings.EngineStart.AllLoaded") },
        ],
        "review-marks": reviewMarksOptions(t),
        "background-review-strength": reviewStrengthOptions(t),
        theme: themeOptions(t),
        language: LANGUAGE_OPTIONS,
        "title-bar": [
            { value: "Native", label: t("Settings.Appearance.TitleBar.Native") },
            { value: "Custom", label: t("Settings.Appearance.TitleBar.Custom") },
        ],
        "practice-grading": [
            { value: "auto", label: t("Settings.Repertoire.Grading.Automatic") },
            { value: "manual", label: t("Settings.Repertoire.Grading.Manual") },
        ],
    } satisfies Partial<Record<SettingId, readonly SettingOption[]>>;
}
