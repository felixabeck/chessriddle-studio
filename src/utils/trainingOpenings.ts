import type { OpeningFilter, OpeningVariation, TrainingOpening } from "@/bindings";

/** An opening of the website's catalogue, or one of its variations, as the picker lists it. */
export type OpeningEntry = {
    filter: OpeningFilter;
    /** "Sicilian Defense: Najdorf Variation", as Studio names openings everywhere. */
    name: string;
    count: number;
};

type IndexedEntry = OpeningEntry & {
    /** The comparable words a search looks at. */
    words: string[];
    /** The comparable spellings of the whole name. */
    names: string[];
};

/** How many openings a search lists; more words find the rest. */
const MAX_OPENING_RESULTS = 100;

/** Between the parts of a variation's key: "najdorf-variation--english-attack". */
const VARIATION_SEPARATOR = "--";

const APOSTROPHES = /['’‘ʼ`´]/g;
const UMLAUT_SPELLINGS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue" };

/** Lower case, without accents and with one space for every other sign. */
function comparable(text: string, apostrophe = ""): string {
    return text
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .replace(APOSTROPHES, apostrophe)
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
}

function indexed(entry: OpeningEntry, spellings: string[]): IndexedEntry {
    const texts = [entry.name, ...spellings];
    const forms = texts.flatMap((text) => [
        comparable(text),
        // "Kelly" finds "O'Kelly", and "Gruenfeld" finds "Grünfeld".
        comparable(text, " "),
        comparable(text.toLowerCase().replace(/[äöü]/g, (letter) => UMLAUT_SPELLINGS[letter])),
    ]);
    return {
        ...entry,
        words: [...new Set(forms.flatMap((form) => form.split(" ")))],
        names: texts.map((text) => comparable(text)),
    };
}

/** An opening alone, the one its variations belong to. */
export function openingEntry({ key, name, count }: TrainingOpening): OpeningEntry {
    return { filter: { opening: key, variation: null }, name, count };
}

const indexes = new WeakMap<readonly TrainingOpening[], IndexedEntry[]>();

/** Every opening and variation with what finds it; the catalogue never changes once it is read. */
function openingIndex(openings: readonly TrainingOpening[]): IndexedEntry[] {
    const known = indexes.get(openings);
    if (known) return known;
    const index = openings.flatMap((opening) => [
        indexed(openingEntry(opening), []),
        ...opening.variations.map((variation) =>
            indexed(
                {
                    filter: { opening: opening.key, variation: variation.key },
                    name: `${opening.name}: ${variation.name}`,
                    count: variation.count,
                },
                variation.aliases,
            ),
        ),
    ]);
    indexes.set(openings, index);
    return index;
}

export function sameOpening(a: OpeningFilter | null, b: OpeningFilter | null): boolean {
    return a?.opening === b?.opening && a?.variation === b?.variation;
}

export function findOpening(
    openings: readonly TrainingOpening[],
    filter: OpeningFilter,
): OpeningEntry | null {
    return openingIndex(openings).find((entry) => sameOpening(entry.filter, filter)) ?? null;
}

/** The openings in whose names every word of `query` starts a word, those with most puzzles first. */
export function searchOpenings(openings: readonly TrainingOpening[], query: string) {
    const wanted = comparable(query).split(" ").filter(Boolean);
    if (wanted.length === 0) return [];
    return openingIndex(openings)
        .filter((entry) =>
            wanted.every((word) => entry.words.some((candidate) => candidate.startsWith(word))),
        )
        .sort((a, b) => b.count - a.count)
        .slice(0, MAX_OPENING_RESULTS);
}

const variationParts = ({ variation }: OpeningFilter) =>
    variation?.split(VARIATION_SEPARATOR) ?? [];

/** The variations an opening divides into first, without what these divide into. */
export function mainVariations({ variations }: TrainingOpening): OpeningVariation[] {
    return variations.filter(({ key }) => !key.includes(VARIATION_SEPARATOR));
}

/** `name` and what is left of it without its last parts: "A: B, C", "A: B", "A". */
function broaderNames(name: string): string[] {
    const names = [name];
    const colon = name.indexOf(":");
    for (let end = name.lastIndexOf(","); end > colon; end = name.lastIndexOf(",", end - 1))
        names.push(name.slice(0, end));
    if (colon >= 0) names.push(name.slice(0, colon));
    return names;
}

/**
 * The entries for an opening Studio recognised by its moves: the closest one the website has
 * puzzles for, then the wider ones it belongs to.
 */
export function openingsNamed(openings: readonly TrainingOpening[], name: string): OpeningEntry[] {
    const index = openingIndex(openings);
    for (const candidate of broaderNames(name).map((text) => comparable(text))) {
        const found = index.filter((entry) => entry.names.includes(candidate));
        if (found.length === 0) continue;
        const { opening } = found[0].filter;
        // Variations that share a spelling have it from what they all belong to.
        const parts = found
            .filter(({ filter }) => filter.opening === opening)
            .map(({ filter }) => variationParts(filter))
            .reduce((shared, other) => {
                const end = shared.findIndex((part, at) => part !== other[at]);
                return end < 0 ? shared : shared.slice(0, end);
            });
        const keys = parts.map((_, dropped) =>
            parts.slice(0, parts.length - dropped).join(VARIATION_SEPARATOR),
        );
        return [...keys, null].flatMap((key) => {
            const entry = findOpening(openings, { opening, variation: key });
            return entry ? [entry] : [];
        });
    }
    return [];
}
