import i18n from "@/i18n";
import enUSCatalogue from "@/translation/en-US.json";

/**
 * The translated text, or the English one while i18next is not initialized yet: state modules can
 * report a failure before `index.tsx` has loaded a catalogue. `values` fill the `{{name}}`
 * placeholders in both cases. Wrap the key in `i18nKey` so the extraction keeps it.
 */
export function translateOrEnglish(
    key: keyof typeof enUSCatalogue.translation,
    values: Readonly<Record<string, string>> = {},
): string {
    return (
        i18n.t(key, values) ||
        enUSCatalogue.translation[key].replace(
            /\{\{(\w+)\}\}/g,
            (placeholder, name: string) => values[name] ?? placeholder,
        )
    );
}
