import { type Chess, makeUci, parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import type {
    PracticeOpening,
    PracticePuzzleRecord,
    TrainingPuzzle,
    TrainingPuzzleType,
    TrainingTreeNode,
    TrainingVerdict,
} from "@/bindings";
import { makeMove } from "@/state/store/tree";
import { canonicalMove, type MoveSquares, moveSquares, positionFromFen } from "./chessops";
import { type SolutionMark, type SolutionMarks, solutionMarkKey } from "./solutionMarks";
import { defaultTree, getBoardState, type TreeNode, type TreeState } from "./treeReducer";
import { trainingGameSteps } from "./trainingVisualization";
import { uciMove as move, uciNode, uciPosition as position } from "./uciLine";

// Mirrors the native submission bound from the server contract.
export const MAX_TRAINING_SUBMISSION_PLIES = 7;
export const MAX_TRAINING_CHILDREN = 10;
// Mirrors the native duration bound from the server contract.
export const MAX_TRAINING_DURATION_MS = 86_400_000;
// Mirrors the native exclusion bound from the server contract.
export const MAX_TRAINING_EXCLUSIONS = 50;

/** Whether the type is answered with exactly one move (ChessRiddle product decision p-20260817-01). */
export function isOneDecision(kind: TrainingPuzzleType | null | undefined): boolean {
    return kind === "positional" || kind === "conversion" || kind === "resistance";
}

/**
 * Replay the opponent's entrance, anchored to the supplied root position. An evaluation puzzle has
 * none and starts at its position.
 */
export function trainingDecision(puzzle: TrainingPuzzle): Chess {
    const pos = position(puzzle.preEntranceFen);
    if (puzzle.entranceMove) pos.play(move(pos, puzzle.entranceMove));
    const expected = position(puzzle.decisionFen);
    if (
        getBoardState(makeFen(pos.toSetup())) !== getBoardState(makeFen(expected.toSetup())) ||
        pos.turn !== puzzle.sideToMove
    )
        throw new Error("Inconsistent training position");
    return pos;
}

/** The squares of the opponent's entrance move, or `undefined` for a puzzle without one. */
export function trainingEntranceSquares(
    puzzle: Pick<TrainingPuzzle, "preEntranceFen" | "entranceMove">,
): MoveSquares | undefined {
    if (!puzzle.entranceMove) return undefined;
    const pos = position(puzzle.preEntranceFen);
    return moveSquares(pos, move(pos, puzzle.entranceMove));
}

export function trainingDepth(node: TreeNode): number {
    return node.children.length ? 1 + Math.max(...node.children.map(trainingDepth)) : 0;
}

/** The server uses a move-bearing root, Studio uses a decision-position root. */
export function trainingSubmissionTree(root: TreeNode): TrainingTreeNode {
    const encode = (node: TreeNode, parentFen: string): TrainingTreeNode =>
        Object.freeze({
            move: node.move ? makeUci(canonicalMove(position(parentFen), node.move)) : "",
            children: Object.freeze(
                node.children.map((child) => encode(child, node.fen)),
            ) as TrainingTreeNode[],
        });
    return encode(root.children[0] ?? root, root.fen);
}

/** The UCI moves from the decision position to the current position, castling as the king moves. */
export function trainingLine(tree: Pick<TreeState, "root" | "position">): string[] {
    const line: string[] = [];
    let node = tree.root;
    for (const index of tree.position) {
        const child = node.children[index];
        if (!child?.move) break;
        line.push(makeUci(canonicalMove(position(node.fen), child.move)));
        node = child;
    }
    return line;
}

export function trainingNeedsConfirmation(root: TreeNode, depth = 0): boolean {
    return root.children.length
        ? root.children.some((child) => trainingNeedsConfirmation(child, depth + 1))
        : depth > 0 && depth % 2 === 0;
}

export function canSubmitTraining(
    tree: Pick<TreeState, "root" | "position">,
    threshold: number,
): boolean {
    let node = tree.root;
    for (const index of tree.position) node = node.children[index];
    return (
        tree.root.children.length > 0 &&
        (trainingDepth(tree.root) >= threshold || position(node.fen).isEnd())
    );
}

export function trainingMoveNotice(
    tree: Pick<TreeState, "root" | "position">,
    token: string,
    cap: number,
) {
    let node = tree.root;
    for (const index of tree.position) node = node.children[index];
    const pos = position(node.fen);
    const parsed = move(pos, token);
    const uci = makeUci(parsed);
    const existing = node.children.findIndex(
        (child) => child.move && makeUci(canonicalMove(pos, child.move)) === uci,
    );
    if (existing >= 0) return { existing };
    if (tree.position.length % 2 === 0 && node.children.length)
        return { notice: "oneSolverMove" as const };
    if (tree.position.length >= cap || node.children.length >= MAX_TRAINING_CHILDREN)
        return { notice: "inputLimit" as const };
    return { move: parsed };
}

/**
 * The path in Studio's tree (rooted at the decision position) of the move the verdict calls wrong:
 * the server's path counts from the first submitted move, and `[-1]` is that move itself.
 */
export function verdictWrongMovePath(serverPath: readonly number[]): number[] {
    return serverPath.length === 1 && serverPath[0] === -1 ? [0] : [0, ...serverPath];
}

/**
 * The verdict's notation: the submitted tree with a solution mark per move (`SolutionMark`), the
 * server's correction of a wrong move, and, only after "Show solution", the stored solution line.
 * That line is one of possibly many solutions, so it is not shown against a solver's own line, as
 * on the website. Marks degrade independently of the already committed verdict: a server path or
 * move that does not fit the tree leaves those moves unmarked.
 */
export function trainingVerdictTree(
    puzzle: Pick<TrainingPuzzle, "decisionFen" | "sideToMove">,
    submittedRoot: TreeNode,
    verdict: TrainingVerdict,
    solutionShown: boolean,
): MarkedTree {
    const tree = defaultTree(puzzle.decisionFen);
    tree.headers.orientation = puzzle.sideToMove;
    tree.root = structuredClone(submittedRoot);
    const marks = new Map<string, SolutionMark>();
    const mark = (path: readonly number[], value: SolutionMark) =>
        marks.set(solutionMarkKey(path), value);
    const follow = (path: number[]) => {
        let node: TreeNode | undefined = tree.root;
        for (const index of path) node = node?.children[index];
        return node;
    };
    // An accepted submission makes every entered move correct, the opponent's replies included.
    if (verdict.isCorrect) {
        const visit = (node: TreeNode, path: number[]) =>
            node.children.forEach((child, index) => {
                const childPath = [...path, index];
                mark(childPath, "correct");
                visit(child, childPath);
            });
        visit(tree.root, []);
    }
    /** Plays `token` after `path`; `added` is false when the move was already in the tree. */
    const add = (path: number[], token: string) => {
        const parent = follow(path);
        if (!parent) return;
        const parsed = parseUci(token);
        const [pos] = positionFromFen(parent.fen);
        if (!parsed || !pos?.isLegal(parsed)) return;
        const before = parent.children.length;
        tree.position = path;
        makeMove({
            state: tree,
            move: canonicalMove(pos, parsed),
            last: false,
            sound: false,
            changeHeaders: false,
        });
        return { path: [...tree.position], added: parent.children.length > before };
    };
    const serverPath = verdict.incorrectMovePath;
    if (!verdict.isCorrect && serverPath && verdict.incorrectMove && verdict.correctMove) {
        const path = verdictWrongMovePath(serverPath);
        const wrong = follow(path);
        const parent = follow(path.slice(0, -1));
        const parsed = parseUci(verdict.incorrectMove);
        const [pos] = positionFromFen(parent?.fen ?? "");
        if (
            wrong?.move &&
            parsed &&
            pos?.isLegal(parsed) &&
            makeUci(canonicalMove(pos, wrong.move)) === makeUci(canonicalMove(pos, parsed))
        ) {
            // Only the moves leading to the mistake were checked before it.
            for (let length = 1; length < path.length; length++)
                mark(path.slice(0, length), "correct");
            mark(path, "incorrect");
            const correction = add(path.slice(0, -1), verdict.correctMove);
            if (correction?.added) mark(correction.path, "correction");
        }
    }
    // The revealed solution line: a move already in the tree matches the solution and so is
    // correct; from the first move the solver did not enter, the rest of the line is revealed.
    let path: number[] = [];
    let revealed = false;
    for (const token of solutionShown ? verdict.correctVariation : []) {
        const step = add(path, token);
        if (!step) break;
        path = step.path;
        const key = solutionMarkKey(path);
        if (step.added || revealed) {
            revealed = true;
            if (!marks.has(key)) mark(path, "revealed");
        } else if (marks.get(key) !== "incorrect") {
            if (marks.get(key) === "correction") revealed = true;
            else mark(path, "correct");
        }
    }
    tree.position = [];
    return { tree, marks };
}

/**
 * How the explained move relates to the answer: the solver's own accepted move, another solution
 * beside it, or, without an accepted answer, one solution. `root` is the verdict's tree, whose first
 * move is the submitted one.
 */
export function explainedAnswer(
    { isCorrect, feedback, explanation }: TrainingVerdict,
    root: TreeNode,
): "own" | "alternative" | "solution" {
    // Only the type guess was wrong.
    if (!isCorrect && feedback.code !== "misclassified") return "solution";
    const [answered] = trainingLine({ root, position: [0] });
    return answered === explanation?.referenceMove ? "own" : "alternative";
}

/** The verdict's tree or, for an opening blunder, the opening with everything attached to it. */
export type MarkedTree = { tree: TreeState; marks: SolutionMarks };

/**
 * An opening blunder's verdict: the game from its first move up to the later of the blunder and the
 * chosen half-move, with the submitted line after the chosen half-move and the correction, or the
 * revealed solution, after the blunder, where the tree opens. A line entered after another move than
 * the blunder was not checked, so it stays unmarked. A move the game also played joins the game.
 */
export function openingVerdictTree(
    { game, selectedPly }: PracticeOpening,
    submittedRoot: TreeNode,
    verdict: TrainingVerdict,
    solutionShown: boolean,
): MarkedTree {
    const steps = trainingGameSteps(game.moves.slice(0, Math.max(game.ply, selectedPly ?? 0)));
    const solverSide = position(steps[game.ply].fen).turn;
    const tree = defaultTree(steps[0].fen);
    tree.headers.orientation = solverSide;
    let parent = tree.root;
    for (const step of steps.slice(1)) {
        const child: TreeNode = { ...defaultTree(step.fen).root, move: step.move, san: step.san };
        parent.children.push(child);
        parent = child;
    }
    const marks = new Map<string, SolutionMark>();
    const join = (
        target: TreeNode,
        at: number[],
        source: TreeNode,
        from: number[],
        own: SolutionMarks,
    ) =>
        source.children.forEach((child, index) => {
            let place = target.children.findIndex((known) => known.san === child.san);
            if (place < 0) place = target.children.push({ ...child, children: [] }) - 1;
            const path = [...at, place];
            const origin = [...from, index];
            const value = own.get(solutionMarkKey(origin));
            if (value) marks.set(solutionMarkKey(path), value);
            join(target.children[place], path, child, origin, own);
        });
    /** Joins `line` to the game after half-move `ply`. */
    const attach = (ply: number, line: TreeNode, own: SolutionMarks) => {
        const path = Array.from({ length: ply }, () => 0);
        let node = tree.root;
        for (const index of path) node = node.children[index];
        join(node, path, line, [], own);
    };
    const decision = { decisionFen: steps[game.ply].fen, sideToMove: solverSide };
    const found = selectedPly === game.ply;
    // Without a half-move nothing was entered, and the solver's tree may stand anywhere.
    if (!found && selectedPly !== null) attach(selectedPly, submittedRoot, new Map());
    const judged = trainingVerdictTree(
        decision,
        found ? submittedRoot : defaultTree(decision.decisionFen).root,
        verdict,
        solutionShown,
    );
    attach(game.ply, judged.tree.root, judged.marks);
    if (!found && !solutionShown && verdict.correctMove) {
        const { tree: correction } = trainingVerdictTree(
            decision,
            defaultTree(decision.decisionFen).root,
            { ...verdict, correctVariation: [verdict.correctMove] },
            true,
        );
        attach(game.ply, correction.root, new Map([[solutionMarkKey([0]), "correction"]]));
    }
    tree.position = Array.from({ length: game.ply }, () => 0);
    return { tree, marks };
}

/**
 * A recorded puzzle as an analysis tree: everything that was submitted, the correction of a wrong
 * move and the reference solution, with `words` as comments where the puzzle starts, on the correction and
 * where the solution leaves the submitted moves. A submission that was only too short gets no
 * solution: its puzzle may still be open.
 */
export function recordedPuzzleTree(
    { fen, puzzle }: PracticePuzzleRecord,
    words: { start: string; correctMove: string; solution: string },
): TreeState {
    const root = defaultTree(fen).root;
    const enter = (parent: TreeNode, entered: TrainingTreeNode) => {
        const child = uciNode(parent.fen, entered.move);
        parent.children.push(child);
        entered.children.forEach((next) => enter(child, next));
    };
    // With the solution shown, nothing may have been entered.
    if (puzzle.tree.move) enter(root, puzzle.tree);
    const { tree, marks } = puzzle.opening
        ? openingVerdictTree(puzzle.opening, root, puzzle.verdict, !puzzle.verdict.tooShort)
        : trainingVerdictTree(
              { decisionFen: fen, sideToMove: position(fen).turn },
              root,
              puzzle.verdict,
              !puzzle.verdict.tooShort,
          );
    let start = tree.root;
    for (const index of tree.position) start = start.children[index];
    start.comment = words.start;
    const visit = (node: TreeNode, path: number[], entered: boolean) =>
        node.children.forEach((child, index) => {
            const childPath = [...path, index];
            const mark = marks.get(solutionMarkKey(childPath));
            const added = mark === "correction" || mark === "revealed";
            if (added && entered)
                child.comment = mark === "correction" ? words.correctMove : words.solution;
            visit(child, childPath, !added);
        });
    visit(tree.root, [], true);
    return tree;
}
