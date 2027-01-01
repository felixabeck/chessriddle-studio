import { describe, expect, test } from "vitest";
import { checkCatalogues, supportedLocales } from "./i18n-completeness.mjs";

function completeCatalogues() {
  return Object.fromEntries(
    supportedLocales.map((locale) => [
      locale,
      { translation: { "Common.Cancel": locale === "en-US" ? "Cancel" : "Abbrechen" } },
    ]),
  );
}

describe("i18n completeness gate", () => {
  test("accepts an exact, populated release contract", () => {
    expect(checkCatalogues(completeCatalogues())).toEqual([]);
  });

  test("fails when a shipped locale loses one extracted key", () => {
    const catalogues = completeCatalogues();
    delete catalogues["de-DE"].translation["Common.Cancel"];

    expect(checkCatalogues(catalogues)).toContain("de-DE:Common.Cancel: missing translation");
  });

  test("accepts a word a language shares with English only where it is listed", () => {
    const catalogues = Object.fromEntries(
      supportedLocales.map((locale) => [
        locale,
        { translation: { "CoachVoice.Speech.Minus": locale === "en-US" ? "minus" : "moins" } },
      ]),
    );
    catalogues["de-DE"].translation["CoachVoice.Speech.Minus"] = "minus";
    catalogues["it-IT"].translation["CoachVoice.Speech.Minus"] = "minus";

    expect(checkCatalogues(catalogues)).toEqual([
      "it-IT:CoachVoice.Speech.Minus: untranslated English fallback",
    ]);
  });

  test("fails when a locale loses interpolation or rich-text contracts", () => {
    const catalogues = Object.fromEntries(
      supportedLocales.map((locale) => [
        locale,
        {
          translation: {
            "Common.Count_one": "{{count}} <1>item</1>",
            "Common.Count_other": "{{count}} <1>items</1>",
          },
        },
      ]),
    );
    catalogues["de-DE"].translation["Common.Count_one"] = "Eintrag";

    expect(checkCatalogues(catalogues)).toContain(
      "de-DE:Common.Count_one: placeholder/tag contract differs from en-US:Common.Count_one",
    );
  });

  test("uses the en-US plural stem contract for locale-specific plural categories", () => {
    const catalogues = Object.fromEntries(
      supportedLocales.map((locale) => [
        locale,
        {
          translation: {
            "Common.Count_one": "{{count}} item",
            "Common.Count_other": "{{count}} items",
            ...(locale === "pl-PL" ? { "Common.Count_few": "kilka" } : {}),
          },
        },
      ]),
    );

    expect(checkCatalogues(catalogues)).toContain(
      "pl-PL:Common.Count_few: placeholder/tag contract differs from en-US:Common.Count_other",
    );
  });

  test("keeps the plural forms of a context variant beside those of its base key", () => {
    const catalogues = Object.fromEntries(
      supportedLocales.map((locale) => {
        const forms = new Intl.PluralRules(locale).resolvedOptions().pluralCategories;
        const keys = ["Files.Remove", "Files.Remove_chapter"].flatMap((base) =>
          forms.map((form) => [`${base}_${form}`, `${locale === "en-US" ? "" : "x"} {{count}}`]),
        );
        return [locale, { translation: Object.fromEntries(keys) }];
      }),
    );

    expect(checkCatalogues(catalogues)).toEqual([]);

    delete catalogues["pl-PL"].translation["Files.Remove_chapter_few"];
    expect(checkCatalogues(catalogues)).toEqual([
      "pl-PL:Files.Remove_chapter_few: missing translation",
    ]);
  });

  test("fails when zh-TW contains Simplified-only characters, including Big5-present ones", () => {
    const catalogues = completeCatalogues();
    catalogues["zh-TW"].translation["Common.Cancel"] = "恢复网络确认于气氛惊喜干扰着法开局库";
    catalogues["zh-CN"].translation["Common.Cancel"] = "恢复网络确认于气氛惊喜干扰着法开局库";

    expect(checkCatalogues(catalogues)).toEqual([
      "zh-TW:Common.Cancel: simplified Chinese character(s) (复网络确认于气惊扰着开库)",
    ]);
  });

  test("accepts Traditional Chinese characters in zh-TW, including valid shared characters", () => {
    const catalogues = completeCatalogues();
    catalogues["zh-TW"].translation["Common.Cancel"] =
      "后翼占比了結干擾厘兵限制意志宿舍風采人云亦云茶几范氏拮据批准沉默";

    expect(checkCatalogues(catalogues)).toEqual([]);
  });
});
