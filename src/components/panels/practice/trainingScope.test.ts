import { expect, test } from "vitest";
import { buildFromTree } from "@/components/files/opening";
import { buildDocument } from "@/state/repertoireDocument";
import { createTreeStore } from "@/state/store/tree";
import type { Position } from "@/utils/practicePosition";
import { getBoardState, type TreeState } from "@/utils/treeReducer";
import type { ReadyDocument } from "./fileDeckSources";
import {
    ALL_CHAPTERS,
    chapterCards,
    chapterScopeData,
    partCards,
    type PickedCards,
} from "./trainingScope";

const t = ((key: string) => key) as never;

function chapter(
    moves: string[],
    { white, black, ...other }: Record<string, string> = {},
): TreeState {
    const builder = createTreeStore();
    expect(builder.getState().makeMoves({ payload: moves }).success).toBe(true);
    const state = builder.getState();
    return {
        ...state,
        headers: {
            ...state.headers,
            orientation: "white",
            white: white ?? "",
            black: black ?? "",
            other,
        },
    };
}

function documentOf(chapters: TreeState[]): ReadyDocument {
    return buildDocument(
        "r1",
        chapters.map((tree, index) => ({
            index,
            stamp: `s${index}`,
            parsed: { tree, losses: [] },
        })),
        null,
    );
}

const deckOf = (document: ReadyDocument): Position[] => {
    const seen = new Set<string>();
    return document.games
        .flatMap((game) => buildFromTree(game.tree!.root, "white", []))
        .filter(({ fen }) => {
            const key = getBoardState(fen);
            return !seen.has(key) && seen.add(key);
        });
};

// After 1.e4 both share the position after 1...e5; the second goes its own way after 2.Nf3 Nf6.
const italian = ["e4", "e5", "Nf3", "Nc6", "Bc4"];
const petrov = ["e4", "e5", "Nf3", "Nf6", "Nxe5"];
const sicilian = ["e4", "c5", "Nf3"];

const answers = (parts: ReturnType<PickedCards>) =>
    parts?.map(({ game, positions }) => [game, positions.map(({ answer }) => answer)]);

test("a chapter's cards are all trained in its own tab, also those another chapter shares", () => {
    const document = documentOf([chapter(italian), chapter(petrov), chapter(sicilian)]);
    const pick = chapterCards({ kind: "chapter", index: 1, stamp: "s1" });
    expect(answers(pick("file", document, deckOf(document)))).toEqual([[1, ["Nf3", "Nxe5"]]]);
});

test("a section ends where the next one starts, and a shared card is asked once", () => {
    const document = documentOf([
        chapter(italian, { Section: "Open" }),
        chapter(petrov),
        chapter(sicilian, { Section: "Sicilian" }),
    ]);
    const pick = chapterCards({ kind: "section", index: 0, stamp: "s0" });
    expect(answers(pick("file", document, deckOf(document)))).toEqual([
        [0, ["Nf3", "Bc4"]],
        [1, ["Nxe5"]],
    ]);
    const last = chapterCards({ kind: "section", index: 2, stamp: "s2" });
    expect(answers(last("file", document, deckOf(document)))).toEqual([[2, ["Nf3"]]]);
});

test("a file never practised gives its cards as new, and known cards keep their schedule", () => {
    const document = documentOf([chapter(italian), chapter(petrov)]);
    const pick = chapterCards({ kind: "chapter", index: 1, stamp: "s1" });
    const reps = (deck: Position[]) =>
        pick("file", document, deck)!.flatMap(({ positions }) =>
            positions.map(({ answer, card }) => [answer, card.reps]),
        );
    expect(reps([])).toEqual([
        ["Nf3", 0],
        ["Nxe5", 0],
    ]);
    const [shared] = deckOf(document);
    expect(reps([{ ...shared, card: { ...shared.card, reps: 5 } }])).toEqual([
        ["Nf3", 5],
        ["Nxe5", 0],
    ]);
});

test("a paused chapter gives no cards, and a chapter that was replaced is not trained", () => {
    const document = documentOf([chapter(italian), chapter(petrov, { Training: "paused" })]);
    const deck = deckOf(document);
    expect(
        chapterCards({ kind: "chapter", index: 1, stamp: "s1" })("file", document, deck),
    ).toEqual([]);
    expect(
        chapterCards({ kind: "chapter", index: 0, stamp: "old" })("file", document, deck),
    ).toBeNull();
    expect(
        chapterCards({ kind: "chapter", index: 7, stamp: "s7" })("file", document, deck),
    ).toBeNull();
});

test("a section asks a shared position with the reply of its unpaused chapter", () => {
    const document = documentOf([
        chapter(["e4", "e5", "Nc3"], { Section: "Open", Training: "paused" }),
        chapter(petrov),
    ]);
    const pick = chapterCards({ kind: "section", index: 0, stamp: "s0" });
    expect(answers(pick("file", document, []))).toEqual([[1, ["Nf3", "Nxe5"]]]);
});

test("a part keeps the deck's schedules and takes a line the deck does not know yet as new", () => {
    const document = documentOf([chapter(italian)]);
    const deck = deckOf(document).map((position) => ({
        ...position,
        weight: 0.4,
        card: { ...position.card, reps: 3 },
    }));
    const longer = chapter([...italian, "Bc5", "c3"]);
    const part = (path: number[]) =>
        partCards({
            root: longer.root,
            orientation: undefined,
            start: [],
            path,
            target: "tree",
        })("file", document, deck);
    // From 2...Nc6: the known 3.Bc4 and the new 4.c3, not 2.Nf3 above it.
    const [cards] = part([0, 0, 0, 0])!;
    expect(cards.game).toBe("tree");
    expect(cards.positions.map(({ answer, card, weight }) => [answer, card.reps, weight])).toEqual([
        ["Bc4", 3, 0.4],
        ["c3", 0, undefined],
    ]);
    expect(answers(part([0]))).toEqual([["tree", ["Nf3", "Bc4", "c3"]]]);
    // A paused chapter still trains from a move of its own tab.
    const paused = documentOf([chapter(italian, { Training: "paused" })]);
    const { root } = paused.games[0].tree!;
    const pick = partCards({ root, orientation: "white", start: [], path: [0], target: 0 });
    expect(answers(pick("file", paused, []))).toEqual([[0, ["Nf3", "Bc4"]]]);
});

test("a part keeps the positions an earlier branch of the tree reaches first", () => {
    const line = ["d4", "Nf6", "c4", "e6", "Nc3", "d5", "Nf3", "Be7", "Bg5", "O-O", "e3"];
    const otherOrder = ["c4", "Nf6", "d4", "e6", "Nc3", "d5"];
    const document = documentOf([
        chapter([...line]),
        chapter([...otherOrder, "Nf3", "Be7", "Bg5", "O-O", "e3"]),
    ]);
    const { root } = document.tree!;
    const from = (path: number[]) =>
        answers(
            partCards({ root, orientation: undefined, start: [], path, target: "tree" })(
                "file",
                document,
                [],
            ),
        );
    // After 3...d5 in both branches: the cards stand in the first one.
    const first = [0, 0, 0, 0, 0, 0];
    const second = [1, 0, 0, 0, 0, 0];
    expect(from(first)).toEqual([["tree", ["Nf3", "Bg5", "e3"]]]);
    expect(from(second)).toEqual([["tree", ["Nf3", "Bg5", "e3"]]]);
    // With a Start in the first branch, the other one lies outside what practice asks.
    const startInFirst = partCards({
        root,
        orientation: undefined,
        start: first,
        path: second,
        target: "tree",
    });
    expect(answers(startInFirst("file", document, []))).toEqual([["tree", []]]);
    // A shared position the player reaches below an own mistake is not part of it.
    root.children[1].children[0].children[0].children[0].children[0].nags = [2];
    expect(from([1, 0, 0, 0])).toEqual([["tree", ["Nc3"]]]);
    // Nor one below a move whose training is paused.
    root.children[1].children[0].children[0].children[0].children[0].nags = [];
    root.children[1].children[0].children[0].children[0].children[0].trainingPaused = true;
    expect(from([1, 0, 0, 0])).toEqual([["tree", ["Nc3"]]]);
});

test("the choice lists sections and numbered chapters, without paused ones", () => {
    const document = documentOf([
        chapter(italian, { white: "Italian", black: "3.Bc4", Section: "Open" }),
        chapter(petrov, { Training: "paused", Section: "Resting" }),
        chapter(sicilian, { Section: "" }),
    ]);
    const choice = chapterScopeData(t, document)!;
    expect(choice.data).toEqual([
        { value: ALL_CHAPTERS, label: "Home.TrainOpenings.AllChapters" },
        {
            group: "Home.TrainOpenings.Sections",
            items: [{ value: "section:0:s0", label: "Open" }],
        },
        {
            group: "Repertoire.View.Games",
            items: [
                { value: "chapter:0:s0", label: "1. Italian – 3.Bc4" },
                { value: "chapter:2:s2", label: "3. GameInfo.UntitledLine" },
            ],
        },
    ]);
    expect(choice.scopes.get("chapter:2:s2")).toEqual({ kind: "chapter", index: 2, stamp: "s2" });
    expect(chapterScopeData(t, documentOf([chapter(italian)]))).toBeNull();
});

test("a section stays while one of its chapters trains, and a file without sections shows none", () => {
    const paused = { Training: "paused" };
    const groups = (chapters: TreeState[]) =>
        chapterScopeData(t, documentOf(chapters))!.data.map((entry) =>
            typeof entry === "object" && "group" in entry ? entry.group : entry,
        );
    const section = documentOf([
        chapter(italian, { ...paused, Section: "Open" }),
        chapter(petrov),
        chapter(sicilian),
    ]);
    expect([...chapterScopeData(t, section)!.scopes.keys()]).toEqual([
        "section:0:s0",
        "chapter:1:s1",
        "chapter:2:s2",
    ]);
    expect(groups([chapter(italian), chapter(petrov)])).toEqual([
        { value: ALL_CHAPTERS, label: "Home.TrainOpenings.AllChapters" },
        "Repertoire.View.Games",
    ]);
});
