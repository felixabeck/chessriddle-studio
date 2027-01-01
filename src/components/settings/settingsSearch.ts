import type { TFunction } from "i18next";
import { keybindLabel, type KeybindActionId } from "@/state/keybinds";
import {
    drawingColorNames,
    groupedKeybindActions,
    keybindGroupTitle,
    type KeybindGroupId,
} from "./keybindGroups";
import {
    settingCategoryTitle,
    settingContentGroupTitle,
    type SettingDescription,
    type SettingId,
} from "./settingsDescription";
import type { SettingOption } from "./settingsOptions";

/** English words for the parts of the page that are no setting rows, as rows carry `keywords`. */
const SHORTCUT_KEYWORDS = ["keybinds", "shortcuts", "keyboard", "hotkeys"];
const DRAWING_KEYWORDS = ["drawing", "arrows", "modifiers", "mouse"];
const CONNECTION_KEYWORDS = [
    "coach",
    "connections",
    "providers",
    "accounts",
    "api",
    "key",
    "local",
    "model",
];

/**
 * Text as the search compares it: without case and without the accents of Latin, Greek and
 * Cyrillic letters. Only U+0300 to U+036F go: Hindi vowel signs and Japanese voicing marks are
 * combining marks too, but make another letter. The Turkish dotless ı has no accent to remove and
 * its capital is a plain I, so it is compared as i.
 */
function foldSearchText(text: string): string {
    return text
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replaceAll("ı", "i");
}

export interface SettingsSearchResults {
    readonly settings: readonly SettingDescription[];
    readonly keybindGroups: readonly {
        readonly id: KeybindGroupId;
        readonly actions: readonly KeybindActionId[];
    }[];
    /** The table of drawing modifiers below the shortcuts. */
    readonly drawing: boolean;
    /** The Coach's connections above the AI rows. */
    readonly connections: boolean;
    readonly count: number;
}

/**
 * What the Settings search finds, or null without a word to look for. Every word must occur
 * somewhere in the texts of a result, in any order. Shortcuts and connections are results of their
 * own and no rows of `describeSettings`, which the Guide's links and the Coach's list are made of.
 */
export function searchSettings(
    t: TFunction,
    {
        query,
        settings,
        options,
        coachEnabled,
    }: {
        query: string;
        settings: readonly SettingDescription[];
        options: Partial<Record<SettingId, readonly SettingOption[]>>;
        coachEnabled: boolean;
    },
): SettingsSearchResults | null {
    const words = foldSearchText(query).split(/\s+/).filter(Boolean);
    if (words.length === 0) return null;
    const matches = (...texts: string[]) => {
        const text = foldSearchText(texts.join("\n"));
        return words.every((word) => text.includes(word));
    };

    const foundSettings = settings.filter((setting) =>
        matches(
            setting.id,
            setting.title,
            setting.description,
            settingCategoryTitle(t, setting.category),
            setting.group ? settingContentGroupTitle(t, setting.group) : "",
            ...setting.keywords,
            ...(options[setting.id] ?? []).map((option) => option.label),
        ),
    );

    const shortcutsTitle = settingCategoryTitle(t, "keybinds");
    const keybindGroups = groupedKeybindActions(coachEnabled)
        .map(({ id, actions }) => ({
            id,
            actions: actions.filter((action) =>
                matches(
                    shortcutsTitle,
                    keybindGroupTitle(t, id),
                    keybindLabel(t, action),
                    ...SHORTCUT_KEYWORDS,
                ),
            ),
        }))
        .filter(({ actions }) => actions.length > 0);
    const drawing = matches(
        shortcutsTitle,
        t("Settings.Drawing"),
        t("Settings.Drawing.Desc"),
        ...Object.values(drawingColorNames(t)),
        ...SHORTCUT_KEYWORDS,
        ...DRAWING_KEYWORDS,
    );

    const connections =
        coachEnabled &&
        matches(
            settingCategoryTitle(t, "coach"),
            t("Settings.Coach.Connections"),
            t("Settings.Coach.Connections.Desc"),
            t("Settings.Coach.Connections.Add"),
            t("Settings.Coach.SignIn.ChatGpt"),
            t("Settings.Coach.SignIn.Grok"),
            ...CONNECTION_KEYWORDS,
        );

    return {
        settings: foundSettings,
        keybindGroups,
        drawing,
        connections,
        count:
            foundSettings.length +
            keybindGroups.reduce((sum, { actions }) => sum + actions.length, 0) +
            Number(drawing) +
            Number(connections),
    };
}
