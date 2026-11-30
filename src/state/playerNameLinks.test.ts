import { describe, expect, test } from "vitest";
import {
    findByPlayerName,
    isStorablePlayerName,
    normalizePlayerName,
    parsePlayerNameEntries,
    withEntryReplaced,
} from "./playerNameLinks";

type Entry = { playerName: string; id: string };

function parseEntry(item: unknown): Entry | null {
    if (typeof item !== "object" || item === null) return null;
    const { playerName, id } = item as Record<string, unknown>;
    return typeof playerName === "string" && typeof id === "string" ? { playerName, id } : null;
}

describe("player name entries", () => {
    test("names compare without surrounding blanks, composition or case", () => {
        expect(normalizePlayerName("  Müller, Thomas ")).toBe(
            normalizePlayerName("müller, THOMAS"),
        );
    });

    test("a storable name is trimmed, not empty and at most 200 characters", () => {
        expect(isStorablePlayerName("Carlsen")).toBe(true);
        expect(isStorablePlayerName("?")).toBe(true);
        expect(isStorablePlayerName(" ")).toBe(false);
        expect(isStorablePlayerName(null)).toBe(false);
        expect(isStorablePlayerName("x".repeat(200))).toBe(true);
        expect(isStorablePlayerName("x".repeat(201))).toBe(false);
    });

    test("reading drops rejected elements, repeated names and repeated identities", () => {
        const parsed = parsePlayerNameEntries(
            [
                { playerName: "A", id: "1" },
                { playerName: 1, id: "2" },
                { playerName: " a ", id: "3" },
                { playerName: "B", id: "1" },
                { playerName: "", id: "4" },
                { playerName: "C", id: "5" },
            ],
            parseEntry,
            10,
            (entry) => entry.id,
        );
        expect(parsed).toEqual([
            { playerName: "A", id: "1" },
            { playerName: "C", id: "5" },
        ]);
    });

    test("reading keeps only the last entries within the bound and rejects a non-list", () => {
        const items = ["A", "B", "C"].map((playerName, index) => ({
            playerName,
            id: String(index),
        }));
        expect(parsePlayerNameEntries(items, parseEntry, 2).map((e) => e.playerName)).toEqual([
            "B",
            "C",
        ]);
        expect(parsePlayerNameEntries("nope", parseEntry, 2)).toEqual([]);
    });

    test("lookup finds the entry by normalised name and nothing for an empty name", () => {
        const entries = [{ playerName: "Carlsen, Magnus", id: "1" }];
        expect(findByPlayerName(entries, " carlsen, MAGNUS")).toBe(entries[0]);
        expect(findByPlayerName(entries, "  ")).toBeUndefined();
        expect(findByPlayerName(entries, undefined)).toBeUndefined();
    });

    test("replacing moves the entry to the end and drops the oldest beyond the bound", () => {
        const entries = [
            { playerName: "A", id: "1" },
            { playerName: "B", id: "2" },
        ];
        const next = { playerName: "A", id: "9" };
        expect(withEntryReplaced(entries, next, (other) => other.playerName === "A", 5)).toEqual([
            { playerName: "B", id: "2" },
            next,
        ]);
        expect(withEntryReplaced(entries, { playerName: "C", id: "3" }, () => false, 2)).toEqual([
            { playerName: "B", id: "2" },
            { playerName: "C", id: "3" },
        ]);
    });
});
