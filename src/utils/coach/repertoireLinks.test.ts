import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { describe, expect, test } from "vitest";
import type {
    IndexedRepertoireChapter,
    IndexedRepertoireFile,
    RepertoireChapterNode,
} from "@/state/repertoireIndex";
import { getBoardState } from "@/utils/treeReducer";
import { chapterLabel, repertoireMark, repertoirePlaceOf } from "./repertoireLinks";

/** A chapter whose main line is the first of `lines`; each further line branches from the start. */
function chapter(
    index: number,
    lines: string[],
    headers: Partial<IndexedRepertoireChapter["headers"]> = {},
    fen?: string,
): IndexedRepertoireChapter {
    const start = fen ? Chess.fromSetup(parseFen(fen).unwrap()).unwrap() : Chess.default();
    const halfMoves = (start.fullmoves - 1) * 2 + (start.turn === "black" ? 1 : 0);
    const nodes: RepertoireChapterNode[] = [
        {
            boardState: getBoardState(makeFen(start.toSetup())),
            parent: -1,
            san: null,
            path: [],
            halfMoves,
            hasContinuation: lines.length > 0,
        },
    ];
    lines.forEach((line, branch) => {
        const position = start.clone();
        let parent = 0;
        line.split(" ").forEach((san, ply, all) => {
            position.play(parseSan(position, san)!);
            nodes.push({
                boardState: getBoardState(makeFen(position.toSetup())),
                parent,
                san,
                path: [branch, ...Array(ply).fill(0)],
                halfMoves: halfMoves + ply + 1,
                hasContinuation: ply < all.length - 1,
            });
            parent = nodes.length - 1;
        });
    });
    return { chapter: index, headers: headers as IndexedRepertoireChapter["headers"], nodes };
}

function file(workspaceKey: string, chapters: IndexedRepertoireChapter[]): IndexedRepertoireFile {
    return {
        workspaceKey,
        file: { name: workspaceKey } as never,
        label: workspaceKey,
        path: workspaceKey,
        chapters,
        partial: false,
    };
}

/** A mark's code, as Rust hands it back. */
const codeOf = (mark: string) => /^\[\[rep:(.+)\]\]$/.exec(mark)![1];

const DUTCH = { white: "1.d4 mit g3", black: "6.c4, 7.Sc3", event: "fertig" };

describe("chapterLabel", () => {
    test("names a chapter as the app does: White and Black before the event, else its number", () => {
        expect(chapterLabel(chapter(0, [], DUTCH))).toBe("1.d4 mit g3 – 6.c4, 7.Sc3");
        expect(chapterLabel(chapter(0, [], { white: "?", event: "Najdorf" }))).toBe("Najdorf");
        expect(chapterLabel(chapter(4, [], { white: "?", event: "?", black: "?" }))).toBe(
            "Chapter 5",
        );
    });
});

describe("repertoire codes", () => {
    const dutch = chapter(4, ["d4 f5 g3 Nf6", "c4 f5"], DUTCH);
    const holland = file("holland", [chapter(0, ["e4 e5"]), dutch]);
    const files = [file("other", [chapter(4, ["d4 f5 g3 Nf6"], DUTCH)]), holland];

    test("a file, a chapter and a position are found again by their marks", () => {
        expect(repertoirePlaceOf(files, codeOf(repertoireMark("holland")))).toEqual({
            file: holland,
        });
        expect(repertoirePlaceOf(files, codeOf(repertoireMark("holland", dutch)))).toEqual({
            file: holland,
            chapter: { indexed: dutch, nodeIndex: 0 },
        });
        expect(repertoirePlaceOf(files, codeOf(repertoireMark("holland", dutch, 4)))).toEqual({
            file: holland,
            chapter: { indexed: dutch, nodeIndex: 4 },
        });
    });

    test("a position a chapter reaches twice keeps the place that was meant", () => {
        const twice = chapter(0, ["d4 Nf6 c4 e6", "c4 e6 d4 Nf6"]);
        expect(twice.nodes[4].boardState).toBe(twice.nodes[8].boardState);
        const found = [4, 8].map((node) =>
            repertoirePlaceOf([file("f", [twice])], codeOf(repertoireMark("f", twice, node))),
        );
        expect(found.map((place) => place?.chapter?.nodeIndex)).toEqual([4, 8]);
    });

    test("a chapter from a set-up position has codes of its own start", () => {
        const fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";
        const ending = chapter(0, ["e4"], {}, fen);
        const code = codeOf(repertoireMark("f", ending, 1));
        expect(repertoirePlaceOf([file("f", [ending])], code)).not.toBeNull();
        expect(repertoirePlaceOf([file("f", [chapter(0, ["e4"])])], code)).toBeNull();
    });

    test.each<[string, IndexedRepertoireChapter[]]>([
        ["the chapter moved", [chapter(0, ["e4 e5"]), chapter(3, ["d4 f5 g3 Nf6"], DUTCH)]],
        ["another chapter took its number", [chapter(4, ["d4 f5 g3 Nf6"], { white: "1.d4" })]],
        ["a move before it changed", [chapter(4, ["d4 f5 Nf3 Nf6"], DUTCH)]],
        ["a line inserted before it", [chapter(4, ["e4", "d4 f5 g3 Nf6"], DUTCH)]],
        ["the line was shortened", [chapter(4, ["d4 f5"], DUTCH)]],
    ])("after an edit a code names nothing instead of another place: %s", (_, chapters) => {
        const code = codeOf(repertoireMark("holland", dutch, 4));
        expect(repertoirePlaceOf([file("holland", chapters)], code)).toBeNull();
    });

    test("an unknown file, a file part two files share and a broken code name nothing", () => {
        const code = codeOf(repertoireMark("holland", dutch, 4));
        expect(repertoirePlaceOf([files[0]], code)).toBeNull();
        expect(repertoirePlaceOf([holland, holland], code)).toBeNull();
        for (const broken of ["", ":", `${code}:1`, code.replace(/\w$/, "_"), code.slice(0, -5)]) {
            expect(repertoirePlaceOf(files, broken)).toBeNull();
        }
    });
});
