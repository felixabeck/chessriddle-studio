import { beforeAll, expect, test } from "vitest";
import i18n, { changeLocale, initializeI18n, supportedLocales } from "@/i18n";
import sameGameSource from "../../../../src-tauri/src/db/same_game.rs?raw";
import { FEDERATION_REGIONS, federationName } from "./fideFederations";

// The federations Studio knows, read from the Rust list, so the two cannot drift apart.
const codes = sameGameSource
    .match(/const FEDERATION_CODES: &str = "([^"]+)"/)![1]
    .split(/[\s\\]+/)
    .filter((code) => code !== "FID");

beforeAll(async () => {
    await initializeI18n();
});

test.each(supportedLocales)("every federation has a name in %s", async (locale) => {
    await changeLocale(locale);
    expect(codes.length).toBeGreaterThan(200);
    const unnamed = codes.filter((code) => {
        const name = federationName(i18n.t, code, i18n.language);
        // What a missing entry, a missing Intl name and a missing translation would show.
        const unresolved = FEDERATION_REGIONS[code] ?? code;
        return !name || name === unresolved || name.startsWith("Databases.");
    });
    expect(unnamed).toEqual([]);
});

test.each([
    ["NOR", "Norwegen"],
    ["KOS", "Kosovo"],
    ["MNE", "Montenegro"],
    ["ENG", "England"],
    ["SCO", "Schottland"],
    ["WLS", "Wales"],
    ["AHO", "Niederländische Antillen"],
    ["XYZ", "XYZ"],
    ["FID", undefined],
    ["", undefined],
    [null, undefined],
])("%s is named %s in German", async (code, expected) => {
    await changeLocale("de-DE");
    expect(federationName(i18n.t, code, i18n.language)).toBe(expected);
});

test("without an app language the name comes in the system's", () => {
    const systemName = new Intl.DisplayNames(undefined, { type: "region" }).of("NO");
    expect(federationName(i18n.t, "NOR", undefined)).toBe(systemName);
});
