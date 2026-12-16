import { expect, test } from "vitest";
import type { SavedConversationEntry } from "@/bindings";
import { groupConversations, matchingConversations } from "./savedConversationGroups";

function entry(id: string, at: Date, name: string | null = null): SavedConversationEntry {
    const time = at.getTime();
    return { id, title: `Question ${id}`, name, createdAt: time, updatedAt: time, messages: 2 };
}

test("groups by the local day of the last change, whatever the hours between", () => {
    const now = new Date(2026, 11, 16, 0, 30).getTime();
    const groups = groupConversations(
        [
            entry("future", new Date(2026, 11, 17, 9)),
            entry("today", new Date(2026, 11, 16, 0, 5)),
            entry("yesterday", new Date(2026, 11, 15, 23, 55)),
            entry("early yesterday", new Date(2026, 11, 15, 0, 1)),
            entry("sixth day back", new Date(2026, 11, 10, 0, 1)),
            entry("seventh day back", new Date(2026, 11, 9, 23, 59)),
        ],
        now,
    );
    expect(
        groups.map(({ period, conversations }) => [period, conversations.map((c) => c.id)]),
    ).toEqual([
        ["today", ["future", "today"]],
        ["yesterday", ["yesterday", "early yesterday"]],
        ["lastSevenDays", ["sixth day back"]],
        ["older", ["seventh day back"]],
    ]);
});

test("matches a name or the title below it in any letter case; a blank query matches all", () => {
    const at = new Date(2026, 11, 16);
    const all = [entry("A", at, "Rook endings"), entry("B", at)];
    expect(matchingConversations(all, " rook ")).toEqual([all[0]]);
    expect(matchingConversations(all, "question a")).toEqual([all[0]]);
    expect(matchingConversations(all, "question")).toEqual(all);
    expect(matchingConversations(all, "  ")).toEqual(all);
    expect(matchingConversations(all, "pawn")).toEqual([]);
});
