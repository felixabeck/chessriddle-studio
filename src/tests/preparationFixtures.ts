import { makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import type { FileWorkspaceHandle, PositionStats } from "@/bindings";
import type { FileMetadata } from "@/components/files/file";
import type {
    IndexedRepertoireChapter,
    IndexedRepertoireFile,
    RepertoireChapterHeaders,
    RepertoireChapterNode,
} from "@/state/repertoireIndex";
import { hasMistakeNag } from "@/utils/annotation";
import { positionFromFen } from "@/utils/chessops";
import { defaultTree, getBoardState, type TreeNode } from "@/utils/treeReducer";

/** A single line of moves as nested specs. */
export function line(...sans: string[]): MoveSpec[] {
    return sans.reduceRight<MoveSpec[]>((children, san) => [{ san, children }], []);
}

/** The opponent's games as full move lists: statistics per position like the native search. */
export function statsOfGames(
    games: readonly { moves: string; year?: number; count?: number }[],
): Map<string, PositionStats[]> {
    const stats = new Map<string, Map<string, PositionStats>>();
    for (const { moves, year, count = 1 } of games) {
        const sans = moves.split(" ");
        for (let ply = 0; ply <= sans.length; ply++) {
            const key = boardAfter(sans.slice(0, ply));
            const san = sans[ply] ?? "*";
            let rows = stats.get(key);
            if (!rows) stats.set(key, (rows = new Map()));
            let row = rows.get(san);
            if (!row) rows.set(san, (row = statRow(san, {})));
            row.white += count;
            if (year === undefined) continue;
            const known = row.year_counts.find((entry) => entry.year === year);
            if (known) known.count += count;
            else row.year_counts.push({ year, count });
            const date = `${year}.01.01`;
            if (row.last_played === null || date > row.last_played) row.last_played = date;
        }
    }
    return new Map([...stats].map(([key, rows]) => [key, [...rows.values()]]));
}

export function makeFileMetadata(name: string, numGames = 1): FileMetadata {
    return {
        type: "file",
        handle: { id: { id: name }, kind: "file" } as unknown as FileWorkspaceHandle,
        name,
        numGames,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
    };
}

export type MoveSpec = {
    san: string;
    nags?: number[];
    /** Training is paused from this move on. */
    paused?: true;
    children?: MoveSpec[];
};

/** Builds a real chess tree and its matching `IndexedRepertoireChapter` from SAN specs. */
export function buildChapter(options: {
    chapter?: number;
    fen?: string;
    headers?: Partial<RepertoireChapterHeaders>;
    moves?: MoveSpec[];
}): { chapter: IndexedRepertoireChapter; root: TreeNode } {
    const tree = defaultTree(options.fen);
    const root = tree.root;

    function attach(parent: TreeNode, specs: MoveSpec[]) {
        for (const spec of specs) {
            const [pos, err] = positionFromFen(parent.fen);
            if (!pos || err) throw new Error(`Invalid test FEN: ${parent.fen}`);
            const move = parseSan(pos, spec.san);
            if (!move) throw new Error(`Illegal test SAN "${spec.san}" from ${parent.fen}`);
            pos.play(move);
            const child: TreeNode = {
                fen: makeFen(pos.toSetup()),
                move,
                san: spec.san,
                children: [],
                score: null,
                depth: null,
                halfMoves: parent.halfMoves + 1,
                shapes: [],
                nags: (spec.nags ?? []) as TreeNode["nags"],
                ...(spec.paused ? { trainingPaused: true as const } : {}),
                comment: "",
            };
            parent.children.push(child);
            if (spec.children) attach(child, spec.children);
        }
    }

    if (options.moves) attach(root, options.moves);

    const nodes: RepertoireChapterNode[] = [];
    function flatten(node: TreeNode, parentIndex: number, path: number[]) {
        const index = nodes.length;
        nodes.push({
            boardState: getBoardState(node.fen),
            parent: parentIndex,
            san: node.san,
            path,
            halfMoves: node.halfMoves,
            hasContinuation: node.children.length > 0,
            ...(hasMistakeNag(node.nags) ? { mistake: true as const } : {}),
            ...(node.trainingPaused ? { paused: true as const } : {}),
        });
        for (let i = 0; i < node.children.length; i++) {
            flatten(node.children[i], index, [...path, i]);
        }
    }
    flatten(root, -1, []);

    const headers: RepertoireChapterHeaders = {
        white: "",
        black: "",
        event: "",
        ...options.headers,
    };
    return {
        chapter: { chapter: options.chapter ?? 0, headers, nodes },
        root,
    };
}

export function makeFile(
    name: string,
    chapters: IndexedRepertoireChapter[],
    label = name,
): IndexedRepertoireFile {
    return {
        workspaceKey: `file:${label}`,
        label,
        path: label,
        file: makeFileMetadata(name, chapters.length),
        chapters,
        partial: false,
    };
}

export function statRow(
    move: string,
    counts: Partial<Pick<PositionStats, "white" | "draw" | "black" | "unknown">>,
    lastPlayed: string | null = null,
    yearCounts: { year: number; count: number }[] = [],
): PositionStats {
    return {
        move,
        white: counts.white ?? 0,
        draw: counts.draw ?? 0,
        black: counts.black ?? 0,
        unknown: counts.unknown ?? 0,
        last_played: lastPlayed,
        rating_bands: [],
        year_counts: yearCounts,
        recent: [],
    };
}

export function boardAfter(moves: string[], startFen?: string): string {
    const { chapter } = buildChapter({
        fen: startFen,
        moves: line(...moves),
    });
    return chapter.nodes[chapter.nodes.length - 1].boardState;
}
