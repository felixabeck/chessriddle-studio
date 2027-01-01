import i18n from "i18next";
import LanguageDetector from "i18next-browser-languagedetector";
import { initReactI18next } from "react-i18next";
import enUSCatalogue from "./translation/en-US.json";

export const supportedLocales = [
    "be-BY",
    "de-DE",
    "en-GB",
    "en-US",
    "es-ES",
    "fr-FR",
    "hi-IN",
    "id-ID",
    "it-IT",
    "ja-JP",
    "ko-KR",
    "nb-NO",
    "nl-NL",
    "pl-PL",
    "pt-PT",
    "ru-RU",
    "tr-TR",
    "uk-UA",
    "zh-CN",
    "zh-TW",
] as const;

export type SupportedLocale = (typeof supportedLocales)[number];

export const fallbackLocale: SupportedLocale = "en-US";

const localeLoaders: Record<SupportedLocale, () => Promise<{ default: unknown }>> = {
    "be-BY": () => import("./translation/be-BY.json"),
    "de-DE": () => import("./translation/de-DE.json"),
    "en-GB": () => import("./translation/en-GB.json"),
    "en-US": () => import("./translation/en-US.json"),
    "es-ES": () => import("./translation/es-ES.json"),
    "fr-FR": () => import("./translation/fr-FR.json"),
    "hi-IN": () => import("./translation/hi-IN.json"),
    "id-ID": () => import("./translation/id-ID.json"),
    "it-IT": () => import("./translation/it-IT.json"),
    "ja-JP": () => import("./translation/ja-JP.json"),
    "ko-KR": () => import("./translation/ko-KR.json"),
    "nb-NO": () => import("./translation/nb-NO.json"),
    "nl-NL": () => import("./translation/nl-NL.json"),
    "pl-PL": () => import("./translation/pl-PL.json"),
    "pt-PT": () => import("./translation/pt-PT.json"),
    "ru-RU": () => import("./translation/ru-RU.json"),
    "tr-TR": () => import("./translation/tr-TR.json"),
    "uk-UA": () => import("./translation/uk-UA.json"),
    "zh-CN": () => import("./translation/zh-CN.json"),
    "zh-TW": () => import("./translation/zh-TW.json"),
};
const loadedLocales = new Set<SupportedLocale>();

/**
 * Catalogue for a script or region subtag that has no catalogue of its own, keyed
 * `<language>-<subtag>` in lower case. An explicit script wins over the region, so
 * `zh-Hans-HK` stays Simplified.
 */
const variantDefaults: Readonly<Partial<Record<string, SupportedLocale>>> = {
    "zh-hans": "zh-CN",
    "zh-hant": "zh-TW",
    "zh-hk": "zh-TW",
    "zh-mo": "zh-TW",
};

/**
 * Catalogue for language subtags with multiple catalogues or related/macrolanguage codes
 * that have no catalogue of their own (e.g. Norwegian `no`/`nn` -> `nb-NO`).
 */
const languageDefaults: Readonly<Partial<Record<string, SupportedLocale>>> = {
    en: fallbackLocale,
    nn: "nb-NO",
    no: "nb-NO",
    zh: "zh-CN",
};

const SCRIPT_SUBTAG = /^[a-z]{4}$/i;
const REGION_SUBTAG = /^(?:[a-z]{2}|\d{3})$/i;

/** Resolve browser and persisted language aliases to a catalogue shipped by this release. */
export function resolveSupportedLocale(language?: string | null): SupportedLocale {
    if (!language) return fallbackLocale;

    const [first, ...subtags] = language.replace(/_/g, "-").split("-");
    const languageCode = first.toLowerCase();
    const script = subtags.find((subtag) => SCRIPT_SUBTAG.test(subtag))?.toLowerCase();
    const region = subtags.find((subtag) => REGION_SUBTAG.test(subtag))?.toUpperCase();

    const scriptDefault = script ? variantDefaults[`${languageCode}-${script}`] : undefined;
    if (scriptDefault) return scriptDefault;

    if (region) {
        const exact = supportedLocales.find((locale) => locale === `${languageCode}-${region}`);
        if (exact) return exact;
        const regionDefault = variantDefaults[`${languageCode}-${region.toLowerCase()}`];
        if (regionDefault) return regionDefault;
    }

    return (
        languageDefaults[languageCode] ??
        supportedLocales.find((locale) => locale.split("-")[0] === languageCode) ??
        fallbackLocale
    );
}

async function loadLocale(locale: SupportedLocale): Promise<void> {
    if (loadedLocales.has(locale)) return;

    const module = await localeLoaders[locale]();
    const catalogue = module.default as { translation?: unknown };
    i18n.addResourceBundle(locale, "translation", catalogue.translation ?? catalogue, true, true);
    loadedLocales.add(locale);
}

/** The key the language detector keeps the chosen language under. */
const LOCALE_STORAGE_KEY = "i18nextLng";

/** The language stored for the next start, or `null` when none is. */
export function storedLocale(): string | null {
    return window.localStorage.getItem(LOCALE_STORAGE_KEY);
}

/** The app's language now. */
export function currentLocale(): SupportedLocale {
    return resolveSupportedLocale(i18n.resolvedLanguage || i18n.language);
}

function detectedLocale(): SupportedLocale {
    if (typeof window === "undefined") return fallbackLocale;

    return resolveSupportedLocale(storedLocale() ?? navigator.language);
}

/**
 * Loads exactly the requested release catalogue and the deterministic en-US fallback.
 * The modules remain individual Vite chunks, so languages that were not selected are not
 * downloaded by the renderer. `signal` stops the change while the catalogues load.
 */
export async function changeLocale(
    language?: string | null,
    signal?: AbortSignal,
): Promise<SupportedLocale> {
    const locale = resolveSupportedLocale(language);
    await Promise.all([loadLocale(fallbackLocale), loadLocale(locale)]);
    signal?.throwIfAborted();
    await i18n.changeLanguage(locale);
    return locale;
}

/**
 * The translations of another language than the app's, loaded without switching the app: the Coach
 * voice speaks an answer's words in the answer's language.
 */
export async function translationFor(language: string) {
    const locale = resolveSupportedLocale(language);
    await Promise.all([loadLocale(fallbackLocale), loadLocale(locale)]);
    return i18n.getFixedT(locale);
}

export async function initializeI18n(): Promise<void> {
    loadedLocales.add(fallbackLocale);
    // Passing `lng` keeps the detector from matching the raw tag itself: i18next would take
    // the first `supportedLngs` entry with the same language (en-AU -> en-GB) and cache it,
    // so `resolveSupportedLocale` would never see the tag. The detector still caches picks.
    const locale = detectedLocale();
    await i18n
        .use(LanguageDetector)
        .use(initReactI18next)
        .init({
            lng: locale,
            resources: { [fallbackLocale]: { translation: enUSCatalogue.translation } },
            fallbackLng: fallbackLocale,
            ns: ["translation"],
            defaultNS: "translation",
            supportedLngs: supportedLocales,
            load: "currentOnly",
            detection: {
                order: ["localStorage", "navigator"],
                caches: ["localStorage"],
                lookupLocalStorage: LOCALE_STORAGE_KEY,
            },
            returnEmptyString: false,
            interpolation: { escapeValue: false },
        });

    await changeLocale(locale);
}

export default i18n;
