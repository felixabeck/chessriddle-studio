import type { TrainingMaterial, TrainingMaterialStatus } from "@/bindings";

/** The statuses in the order the page and the pickers show them. */
export const MATERIAL_STATUSES: readonly TrainingMaterialStatus[] = [
    "active",
    "library",
    "completed",
];

/** At most this many shown materials need no folding: every group starts open. */
const SMALL_LIST = 12;

export type MaterialGroup = {
    type: "group";
    /**
     * Identity of the group across reloads and spellings: its kind, then the source and series
     * without regard to case. The separator is a line break, which neither name can hold.
     */
    key: string;
    kind: "source" | "series" | "unsorted";
    /** The source or series as the first material spells it; `null` for the unsorted ones. */
    label: string | null;
    /** Every material below this group, at any depth. */
    materials: TrainingMaterial[];
    entries: MaterialEntry[];
    openByDefault: boolean;
};

export type MaterialEntry = { type: "material"; material: TrainingMaterial } | MaterialGroup;

function fold(name: string | null): string {
    return (name ?? "").trim().toLowerCase();
}

function compareNames(left: string, right: string): number {
    return left.localeCompare(right, undefined, { numeric: true, sensitivity: "base" });
}

/** Materials by their folded name, each with the spelling of its first material. */
function byName(
    materials: readonly TrainingMaterial[],
    nameOf: (material: TrainingMaterial) => string | null,
): { folded: string; label: string; materials: TrainingMaterial[] }[] {
    const groups = new Map<
        string,
        { folded: string; label: string; materials: TrainingMaterial[] }
    >();
    for (const material of materials) {
        const label = nameOf(material)?.trim() ?? "";
        const folded = fold(label);
        const group = groups.get(folded);
        if (group) group.materials.push(material);
        else groups.set(folded, { folded, label, materials: [material] });
    }
    return [...groups.values()].sort((a, b) => compareNames(a.label, b.label));
}

function single(material: TrainingMaterial): MaterialEntry {
    return { type: "material", material };
}

/** Groups first, then single materials by title. */
function groupsFirst(entries: MaterialEntry[]): MaterialEntry[] {
    const groups = entries.filter((entry) => entry.type === "group");
    const singles = entries
        .filter((entry) => entry.type === "material")
        .sort((a, b) => compareNames(a.material.title, b.material.title));
    return [...groups, ...singles];
}

function seriesEntries(
    materials: readonly TrainingMaterial[],
    foldedSource: string,
): MaterialEntry[] {
    return groupsFirst(
        byName(materials, (material) => material.series).flatMap((series): MaterialEntry[] => {
            if (series.folded === "" || series.materials.length === 1) {
                return series.materials.map(single);
            }
            return [
                {
                    type: "group",
                    key: `series\n${foldedSource}\n${series.folded}`,
                    kind: "series",
                    label: series.label,
                    materials: series.materials,
                    entries: groupsFirst(series.materials.map(single)),
                    openByDefault: false,
                },
            ];
        }),
    );
}

/**
 * The materials by source, inside it by series: what the Materials page folds. Names are compared
 * without regard to case. A source or series with one material is that material's plain row, so a
 * group always folds something. Materials with neither field come last, in the order given.
 */
export function groupMaterials(materials: readonly TrainingMaterial[]): MaterialEntry[] {
    const unsorted = materials.filter((m) => fold(m.source) === "" && fold(m.series) === "");
    const named = materials.filter((m) => fold(m.source) !== "" || fold(m.series) !== "");
    const entries = groupsFirst(
        byName(named, (material) => material.source).flatMap((source): MaterialEntry[] => {
            if (source.folded === "") return seriesEntries(source.materials, "");
            if (source.materials.length === 1) return source.materials.map(single);
            return [
                {
                    type: "group",
                    key: `source\n${source.folded}`,
                    kind: "source",
                    label: source.label,
                    materials: source.materials,
                    entries: seriesEntries(source.materials, source.folded),
                    openByDefault: false,
                },
            ];
        }),
    );
    if (unsorted.length === 1) entries.push(single(unsorted[0]));
    else if (unsorted.length > 1) {
        entries.push({
            type: "group",
            key: "unsorted",
            kind: "unsorted",
            label: null,
            materials: unsorted,
            entries: unsorted.map(single),
            openByDefault: false,
        });
    }
    return entries.map((entry) => withDefaultOpen(entry, materials.length, entries.length));
}

/**
 * A group starts open when there is little to fold, when it is all there is, or when it holds
 * groups itself: those are the overview.
 */
function withDefaultOpen(entry: MaterialEntry, shown: number, siblings: number): MaterialEntry {
    if (entry.type === "material") return entry;
    return {
        ...entry,
        entries: entry.entries.map((inner) => withDefaultOpen(inner, shown, entry.entries.length)),
        openByDefault:
            shown <= SMALL_LIST ||
            siblings === 1 ||
            entry.entries.some((inner) => inner.type === "group"),
    };
}

/** How many of `materials` have each status. */
export function countByStatus(
    materials: readonly TrainingMaterial[],
): Record<TrainingMaterialStatus, number> {
    const counts = { active: 0, library: 0, completed: 0 };
    for (const { status } of materials) if (status) counts[status] += 1;
    return counts;
}

export type MaterialOptionGroup = { group: string; items: { value: string; label: string }[] };

/**
 * The pickers' choices: the active materials first, then the others by source and series, the
 * unsorted ones last. Completed materials are left out, except `keepId`, the one already chosen.
 */
export function materialOptionGroups(
    materials: readonly TrainingMaterial[],
    labels: { active: string; unsorted: string },
    keepId: string | null,
): MaterialOptionGroup[] {
    const offered = materials.filter((m) => m.status !== "completed" || m.id === keepId);
    const option = (material: TrainingMaterial) => ({ value: material.id, label: material.title });
    const groups: MaterialOptionGroup[] = [];
    const active = offered.filter((m) => m.status === "active");
    if (active.length > 0) groups.push({ group: labels.active, items: active.map(option) });

    const groupName = (material: TrainingMaterial) =>
        [material.source, material.series].filter((name) => fold(name) !== "").join(" › ");
    const others = offered.filter((m) => m.status !== "active");
    const named = byName(
        others.filter((m) => groupName(m) !== ""),
        groupName,
    );
    for (const group of named) {
        groups.push({
            group: group.label,
            items: [...group.materials].sort((a, b) => compareNames(a.title, b.title)).map(option),
        });
    }
    const unsorted = others.filter((m) => groupName(m) === "");
    if (unsorted.length > 0) {
        groups.push({ group: labels.unsorted, items: unsorted.map(option) });
    }
    return groups;
}
