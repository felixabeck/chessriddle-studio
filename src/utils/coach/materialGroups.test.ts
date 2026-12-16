import { describe, expect, test } from "vitest";
import type { TrainingMaterial } from "@/bindings";
import {
    countByStatus,
    groupMaterials,
    type MaterialEntry,
    type MaterialGroup,
    materialOptionGroups,
} from "./materialGroups";

function material(id: string, overrides: Partial<TrainingMaterial> = {}): TrainingMaterial {
    return {
        id,
        title: id,
        kind: null,
        areaId: null,
        location: null,
        note: "",
        source: null,
        series: null,
        status: null,
        createdAt: 1,
        updatedAt: 1,
        ...overrides,
    };
}

/** "Name[entries]" for a group and the id for a single material. */
function outline(entries: readonly MaterialEntry[]): string[] {
    return entries.map((entry) =>
        entry.type === "material"
            ? entry.material.id
            : `${entry.label ?? "unsorted"}[${outline(entry.entries).join(" ")}]`,
    );
}

const asGroup = (entry: MaterialEntry) => entry as MaterialGroup;

describe("groupMaterials", () => {
    test("folds by source and series without regard to case, a group of one as a plain row, the unsorted last", () => {
        const entries = groupMaterials([
            material("loose-2"),
            material("loose-1"),
            material("minds-10", { title: "Part 10", source: "ChessMood", series: "Minds" }),
            material("minds-2", { title: "Part 2", source: "chessmood ", series: "MINDS" }),
            material("single", { source: "ChessMood", series: "Attack" }),
            material("plain", { title: "A plain one", source: "ChessMood" }),
            material("book", { source: "Quality Chess", series: "Tactics" }),
            material("own-1", { series: "Own notes" }),
            material("own-2", { series: "Own notes" }),
        ]);
        expect(outline(entries)).toEqual([
            "Own notes[own-1 own-2]",
            "ChessMood[Minds[minds-2 minds-10] plain single]",
            "book",
            "unsorted[loose-2 loose-1]",
        ]);
        expect(asGroup(entries[1]).materials).toHaveLength(4);
    });

    test("keys tell a source, a series and the unsorted group apart, whatever their names", () => {
        const pair = (overrides: Partial<TrainingMaterial>, id: string) => [
            material(`${id}1`, overrides),
            material(`${id}2`, overrides),
        ];
        const keys = groupMaterials([
            ...pair({ source: "unsorted" }, "a"),
            ...pair({ series: "unsorted" }, "b"),
            ...pair({}, "c"),
        ]).map((entry) => asGroup(entry).key);
        expect(new Set(keys).size).toBe(3);
        const respelled = groupMaterials(pair({ source: "UNSORTED" }, "a"));
        expect(keys).toContain(asGroup(respelled[0]).key);
    });

    test("a long list opens on its overview: groups that hold groups are open, the others folded", () => {
        const series = (name: string) =>
            Array.from({ length: 8 }, (_, i) =>
                material(`${name}-${i}`, { source: "ChessMood", series: name }),
            );
        const loose = [material("x"), material("y")];
        const entries = groupMaterials([...series("Minds"), ...series("Endgames"), ...loose]);
        expect(asGroup(entries[0]).openByDefault).toBe(true);
        expect(asGroup(asGroup(entries[0]).entries[0]).openByDefault).toBe(false);
        expect(asGroup(entries[1]).openByDefault).toBe(false);

        // Little to fold, or nothing but one group: open.
        expect(asGroup(groupMaterials(loose)[0]).openByDefault).toBe(true);
        const unsorted = Array.from({ length: 99 }, (_, i) => material(`m-${i}`));
        expect(groupMaterials(unsorted)).toHaveLength(1);
        expect(asGroup(groupMaterials(unsorted)[0]).openByDefault).toBe(true);
    });
});

test("countByStatus counts each status and leaves out materials without one", () => {
    expect(
        countByStatus([
            material("a", { status: "active" }),
            material("b", { status: "library" }),
            material("c", { status: "library" }),
            material("d"),
        ]),
    ).toEqual({ active: 1, library: 2, completed: 0 });
});

test("materialOptionGroups offers active materials first and leaves completed ones out except the chosen", () => {
    const materials = [
        material("loose"),
        material("done", { source: "ChessMood", status: "completed" }),
        material("chosen", { source: "ChessMood", status: "completed" }),
        material("course", { source: "ChessMood", series: "Minds", status: "library" }),
        material("now", { source: "ChessMood", series: "Minds", status: "active" }),
    ];
    const labels = { active: "Active", unsorted: "Not sorted" };
    const shown = materialOptionGroups(materials, labels, "chosen").map(
        ({ group, items }) => `${group}: ${items.map((item) => item.value).join(" ")}`,
    );
    expect(shown).toEqual([
        "Active: now",
        "ChessMood: chosen",
        "ChessMood › Minds: course",
        "Not sorted: loose",
    ]);
    const values = materialOptionGroups(materials, labels, null).flatMap((group) =>
        group.items.map((item) => item.value),
    );
    expect(values).toEqual(["now", "course", "loose"]);
});
