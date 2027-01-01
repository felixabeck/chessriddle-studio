import { expect, test, vi } from "vitest";

vi.mock("@/platform/native", () => ({
    platform: () => "linux",
    warn: vi.fn(),
    error: vi.fn(),
}));

import type { SupportedLocale } from "@/i18n";
import { keybindLabel } from "@/state/keybinds";
import { catalogueI18n, shippedCatalogues } from "@/tests/catalogues";
import { drawingColorNames, KEYBIND_GROUPS } from "./keybindGroups";
import {
    describeSettings,
    settingCategoryTitle,
    SETTING_CATEGORIES,
    type SettingCategory,
} from "./settingsDescription";
import { settingOptions, themeOptions } from "./settingsOptions";
import { searchSettings } from "./settingsSearch";

async function searchIn(locale: string, { coachEnabled = true } = {}) {
    const { t } = await catalogueI18n(locale as SupportedLocale);
    const settings = describeSettings((key) => t(key), { platform: "linux", coachEnabled }).filter(
        (setting) => setting.shown,
    );
    const options = settingOptions(t, {
        language: locale,
        moveNotationType: "symbols",
        coachEnabled,
    });
    const search = (query: string) => searchSettings(t, { query, settings, options, coachEnabled });
    return {
        t,
        settings,
        search,
        ids: (query: string) => search(query)!.settings.map((setting) => setting.id),
        actions: (query: string) =>
            search(query)!.keybindGroups.flatMap((group) => [...group.actions]),
    };
}

const locales = shippedCatalogues().map(({ locale }) => locale);

test.each(locales)("%s: names shown on the page find what they name", async (locale) => {
    const { t, settings, search, ids, actions } = await searchIn(locale);

    const title = (category: SettingCategory) => settingCategoryTitle((key) => t(key), category);
    for (const category of SETTING_CATEGORIES) {
        const own = settings.filter((setting) => setting.category === category);
        const found = search(title(category))!.settings;
        expect(found.filter((setting) => setting.category === category)).toEqual(own);
    }
    expect(actions(title("keybinds"))).toEqual(
        KEYBIND_GROUPS.flatMap((group) => [...group.actions]),
    );
    expect(search(title("keybinds"))!.drawing).toBe(true);
    expect(search(title("coach"))!.connections).toBe(true);
    for (const { label } of themeOptions(t)) expect(ids(label)).toContain("theme");
    for (const setting of settings) {
        expect(ids(setting.title)).toContain(setting.id);
        // Unaccented as well: a title typed without its accents finds the same rows.
        const unaccented = setting.title.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
        expect(ids(unaccented)).toEqual(ids(setting.title));
    }
    for (const action of KEYBIND_GROUPS.flatMap((group) => [...group.actions])) {
        expect(actions(keybindLabel(t, action))).toContain(action);
    }
    for (const name of [t("Settings.Drawing"), ...Object.values(drawingColorNames(t))]) {
        expect(search(name)!.drawing).toBe(true);
    }
    // The English words find these parts in every language.
    expect(actions("shortcuts").length).toBeGreaterThan(0);
    expect(search("coach connections")!.connections).toBe(true);
    for (const key of ["Settings.Coach.Connections", "Settings.Coach.Connections.Add"] as const) {
        expect(search(t(key))!.connections).toBe(true);
    }

    expect(search("qzxqzx")).toEqual({
        settings: [],
        keybindGroups: [],
        drawing: false,
        connections: false,
        count: 0,
    });
});

test("English words are found in any order, apart from each other and with spaces around", async () => {
    const { search, ids, actions } = await searchIn("en-US");
    expect(ids("dark mode")).toEqual(["theme"]);
    expect(ids("  theme ")).toEqual(ids("theme"));
    expect(ids("clear data")).toContain("clear-saved-data");
    expect(ids("data  clear")).toEqual(ids("clear data"));
    expect(ids("board color")).toEqual(
        expect.arrayContaining(["board-image", "board-border-color"]),
    );
    expect(actions("shortcuts").length).toBeGreaterThan(0);
    expect(actions("keyboard shortcut new tab")).toContain("NEW_TAB");
    expect(search("chatgpt")).toMatchObject({ settings: [], connections: true, count: 1 });
    // Every word has to occur.
    expect(search("theme qzxqzx")!.count).toBe(0);
    expect(search("   ")).toBeNull();
});

test("the count adds rows, shortcuts, drawing and connections", async () => {
    const { search, actions, ids } = await searchIn("en-US");
    const found = search("a")!;
    expect(found.drawing && found.connections).toBe(true);
    expect(found.count).toBe(ids("a").length + actions("a").length + 2);
});

test("accents do not count, marks that make another letter do", async () => {
    const french = await searchIn("fr-FR");
    expect(french.ids("echiquier").length).toBeGreaterThan(0);
    expect(french.ids("echiquier")).toEqual(french.ids("échiquier"));

    // The capital of the Turkish ı is a plain I.
    const turkish = await searchIn("tr-TR");
    expect(turkish.actions("KISAYOLLAR")).toEqual(turkish.actions("kısayollar"));
    expect(turkish.actions("kısayollar").length).toBeGreaterThan(0);

    // Hindi "board" without its vowel sign and Japanese "dark" without its voicing mark.
    const hindi = await searchIn("hi-IN");
    expect(hindi.ids("बोर्ड").length).toBeGreaterThan(0);
    expect(hindi.ids("बरड")).toEqual([]);
    const japanese = await searchIn("ja-JP");
    expect(japanese.ids("ダーク")).toContain("theme");
    expect(japanese.ids("ターク")).toEqual([]);
});

test("without the Coach neither its shortcut nor its connections are found", async () => {
    const { t, search } = await searchIn("en-US", { coachEnabled: false });
    expect(search(t("Settings.Coach.Connections.Add"))!.connections).toBe(false);
    const shortcuts = search("shortcuts")!.keybindGroups.flatMap((group) => [...group.actions]);
    expect(shortcuts).toContain("ANNOTATE_TAB");
    expect(shortcuts).not.toContain("COACH_TAB");
});
