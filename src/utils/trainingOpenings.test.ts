import { expect, test } from "vitest";
import { trainingOpenings as openings } from "@/tests/trainingFixtures";
import { findOpening, openingsNamed, searchOpenings } from "./trainingOpenings";

const names = (entries: { name: string }[]) => entries.map(({ name }) => name);

test("a search finds openings and variations by the start of every word, most puzzles first", () => {
    expect(names(searchOpenings(openings, "sicilian"))).toEqual([
        "Sicilian Defense",
        "Sicilian Defense: Najdorf Variation",
        "Sicilian Defense: Najdorf Variation, English Attack",
        "Sicilian Defense: O'Kelly Variation",
    ]);
    expect(names(searchOpenings(openings, "naj sicil"))).toEqual([
        "Sicilian Defense: Najdorf Variation",
        "Sicilian Defense: Najdorf Variation, English Attack",
    ]);
    expect(searchOpenings(openings, "jdorf")).toEqual([]);
    expect(searchOpenings(openings, " - ")).toEqual([]);
});

test.each([
    ["Grünfeld", "Grünfeld Defense"],
    ["grunfeld", "Grünfeld Defense"],
    ["Gruenfeld", "Grünfeld Defense"],
    ["Kelly", "Sicilian Defense: O'Kelly Variation"],
    ["OKelly", "Sicilian Defense: O'Kelly Variation"],
    ["O’Kelly", "Sicilian Defense: O'Kelly Variation"],
])("%s finds %s", (query, name) => {
    expect(names(searchOpenings(openings, query))).toEqual([name]);
});

test("a recognised opening offers the closest entry and the wider ones it belongs to", () => {
    const wider = [
        "Sicilian Defense: Najdorf Variation, English Attack",
        "Sicilian Defense: Najdorf Variation",
        "Sicilian Defense",
    ];
    expect(names(openingsNamed(openings, wider[0]))).toEqual(wider);
    // The website has no puzzles for this line, so the variation it belongs to comes first.
    expect(
        names(openingsNamed(openings, "Sicilian Defense: Najdorf Variation, Adams Attack")),
    ).toEqual(wider.slice(1));
    expect(names(openingsNamed(openings, "Sicilian Defense: Unknown"))).toEqual(wider.slice(2));
    expect(openingsNamed(openings, "Unknown Opening")).toEqual([]);
});

test("a spelling that several variations share means what they all belong to", () => {
    // Studio's own name; the website lists it as a variation of the Queen's Gambit.
    expect(names(openingsNamed(openings, "Queen's Gambit Declined"))).toEqual([
        "Queen's Gambit: Declined",
        "Queen's Gambit",
    ]);
    expect(names(openingsNamed(openings, "Queen's Gambit Declined: Exchange Variation"))).toEqual([
        "Queen's Gambit: Declined, Exchange Variation",
        "Queen's Gambit: Declined",
        "Queen's Gambit",
    ]);
});

test("a chosen opening the catalogue no longer has is not found", () => {
    expect(findOpening(openings, { opening: "sicilian-defense", variation: "gone" })).toBeNull();
});
