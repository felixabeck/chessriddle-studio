import { expect, test, vi } from "vitest";

vi.mock("@/platform/native", () => ({
    platform: () => "linux",
    warn: vi.fn(),
    error: vi.fn(),
}));

import { KEYBIND_ACTION_IDS } from "@/state/keybinds";
import { groupedKeybindActions, KEYBIND_GROUPS } from "./keybindGroups";

test("every default keymap action is in exactly one keybind group and no group names an unknown action", () => {
    const seen = new Map<string, string>();
    const unknown: string[] = [];
    const duplicates: string[] = [];

    for (const group of KEYBIND_GROUPS) {
        for (const action of group.actions) {
            if (!(KEYBIND_ACTION_IDS as readonly string[]).includes(action)) {
                unknown.push(`${group.id}:${action}`);
            }
            const previous = seen.get(action);
            if (previous) duplicates.push(`${action} in ${previous} and ${group.id}`);
            else seen.set(action, group.id);
        }
    }

    const missing = KEYBIND_ACTION_IDS.filter((action) => !seen.has(action));
    expect({ unknown, duplicates, missing }).toEqual({ unknown: [], duplicates: [], missing: [] });
    expect(seen.size).toBe(KEYBIND_ACTION_IDS.length);
});

test("groupedKeybindActions lists every action and hides only COACH_TAB while the Coach is off", () => {
    const listed = (coachEnabled: boolean) =>
        groupedKeybindActions(coachEnabled).flatMap((group) => group.actions);
    expect(listed(true).sort()).toEqual([...KEYBIND_ACTION_IDS].sort());
    expect(listed(false).sort()).toEqual(
        KEYBIND_ACTION_IDS.filter((action) => action !== "COACH_TAB").sort(),
    );
});

test("EDIT_GAME_DATA is listed in the tabsFiles shortcut group", () => {
    const tabsFiles = KEYBIND_GROUPS.find((group) => group.id === "tabsFiles");
    expect(tabsFiles?.actions).toContain("EDIT_GAME_DATA");
});
