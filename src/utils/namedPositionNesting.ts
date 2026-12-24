import { getBoardState, type TreeNode } from "./treeReducer";

/** One node of a tree in pre-order, as the named-position nesting needs it. */
export type NestingNode = {
    /** Index of the parent node, or `-1` for the root (index 0). */
    parent: number;
    /** `getBoardState` key of the node's position. */
    boardState: string;
    /** Whether the node has at least one child. */
    hasContinuation: boolean;
    /** The node's position name, absent when it has none. */
    name?: string;
    /** The rank of its name among its siblings in the list (`[%crorder]`), absent when none. */
    order?: number;
};

/** A named node in list order: its index in the input and its indent. */
export type NestedName = { index: number; depth: number };

/**
 * The named nodes of a pre-order tree (`nodes[0]` the root, every parent before its children) in
 * list order, each indented below the named position it belongs to (decision d-20261209-15):
 *
 * - A name with a named ancestor on its own path sits below the nearest one, as before.
 * - A name without one sits below the named part whose line transposes into its own line: going up
 *   from the name, the first position that a leaf elsewhere continues at (the leaf's continuation
 *   is the first node in pre-order with that position and a continuation outside the leaf's own
 *   line, the rule the right arrow follows, `nextContinuation`) and whose leaf lies in a named part.
 * - A name nesting that would form a cycle (only possible through repetitions) falls back to the
 *   top level. The root's name is never listed and never counts.
 *
 * The list is depth-first. Siblings with a rank come first by rank (equal ranks in tree order),
 * then the others in tree order. Linear apart from the walk up from each top-level name and the
 * sort of each sibling group.
 */
export function nestNamedPositions(nodes: readonly NestingNode[]): NestedName[] {
    const count = nodes.length;
    const isNamed = (index: number) => index > 0 && nodes[index].name !== undefined;

    // Nearest named strict ancestor, and the last node of each subtree.
    const namedAbove = new Array<number>(count).fill(-1);
    for (let index = 1; index < count; index += 1) {
        const parent = nodes[index].parent;
        if (parent >= 0) namedAbove[index] = isNamed(parent) ? parent : namedAbove[parent];
    }
    const subtreeEnd = Array.from({ length: count }, (_, index) => index);
    for (let index = count - 1; index > 0; index -= 1) {
        const parent = nodes[index].parent;
        if (parent >= 0 && subtreeEnd[index] > subtreeEnd[parent]) {
            subtreeEnd[parent] = subtreeEnd[index];
        }
    }

    // Where a line continues after a leaf: the first node of its position with a continuation that
    // is not on the leaf's own line, where it would be a repetition.
    const continuations = new Map<string, number[]>();
    for (let index = 0; index < count; index += 1) {
        const node = nodes[index];
        if (!node.hasContinuation) continue;
        const same = continuations.get(node.boardState);
        if (same) same.push(index);
        else continuations.set(node.boardState, [index]);
    }
    const leavesInto = new Map<number, number[]>();
    for (let index = 1; index < count; index += 1) {
        const node = nodes[index];
        if (node.hasContinuation) continue;
        const target = continuations
            .get(node.boardState)
            ?.find((candidate) => index < candidate || index > subtreeEnd[candidate]);
        if (target === undefined) continue;
        const leaves = leavesInto.get(target);
        if (leaves) leaves.push(index);
        else leavesInto.set(target, [index]);
    }

    const transposedParent = (namedIndex: number): number => {
        for (let at = namedIndex; at > 0; at = nodes[at].parent) {
            for (const leaf of leavesInto.get(at) ?? []) {
                const part = isNamed(leaf) ? leaf : namedAbove[leaf];
                if (part >= 0) return part;
            }
        }
        return -1;
    };

    const named: number[] = [];
    const parentOf = new Map<number, number>();
    for (let index = 1; index < count; index += 1) {
        if (!isNamed(index)) continue;
        named.push(index);
        parentOf.set(index, namedAbove[index] >= 0 ? namedAbove[index] : transposedParent(index));
    }

    breakCycles(named, parentOf);

    const children = new Map<number, number[]>();
    for (const index of named) {
        const parent = parentOf.get(index) ?? -1;
        const siblings = children.get(parent);
        if (siblings) siblings.push(index);
        else children.set(parent, [index]);
    }
    for (const siblings of children.values()) siblings.sort((a, b) => compareSiblings(nodes, a, b));
    const listed: NestedName[] = [];
    const stack: NestedName[] = [];
    const pushChildren = (parent: number, depth: number) => {
        const siblings = children.get(parent) ?? [];
        for (let at = siblings.length - 1; at >= 0; at -= 1) {
            stack.push({ index: siblings[at], depth });
        }
    };
    pushChildren(-1, 0);
    while (stack.length > 0) {
        const entry = stack.pop();
        if (!entry) break;
        listed.push(entry);
        pushChildren(entry.index, entry.depth + 1);
    }
    return listed;
}

/** Two siblings in list order: ranked before unranked, ranks ascending, then tree order. */
function compareSiblings(nodes: readonly NestingNode[], a: number, b: number): number {
    const rankA = nodes[a].order;
    const rankB = nodes[b].order;
    if (rankA !== undefined && rankB !== undefined && rankA !== rankB) return rankA - rankB;
    if (rankA !== undefined && rankB === undefined) return -1;
    if (rankA === undefined && rankB !== undefined) return 1;
    return a - b;
}

/**
 * Cuts every cycle of `parentOf` by moving its member latest in tree order to the top level. Path
 * parents always point to an earlier node, so only a transposed parent can close a cycle.
 */
function breakCycles(named: readonly number[], parentOf: Map<number, number>): void {
    const settled = new Set<number>();
    for (const start of named) {
        const chain: number[] = [];
        const onChain = new Set<number>();
        let at = start;
        while (at >= 0 && !settled.has(at)) {
            if (onChain.has(at)) {
                const cycle = chain.slice(chain.indexOf(at));
                parentOf.set(Math.max(...cycle), -1);
                // Re-walk this start: the cut may leave another cycle on the same chain.
                chain.length = 0;
                onChain.clear();
                at = start;
                continue;
            }
            chain.push(at);
            onChain.add(at);
            at = parentOf.get(at) ?? -1;
        }
        for (const index of chain) settled.add(index);
    }
}

/** A named position of the tree, for the named-position list. */
export type NamedPosition = {
    node: TreeNode;
    path: number[];
    name: string;
    /** Named positions it is listed below: its indent in the list. */
    depth: number;
};

/**
 * Every named position of `root` in list order, each indented below the named position it belongs
 * to, by its own path or by a line that transposes into it (`nestNamedPositions`).
 */
export function collectNamedPositions(root: TreeNode): NamedPosition[] {
    const flat: { node: TreeNode; path: number[] }[] = [];
    const nodes: NestingNode[] = [];
    const stack: { node: TreeNode; path: number[]; parent: number }[] = [
        { node: root, path: [], parent: -1 },
    ];
    while (stack.length > 0) {
        const frame = stack.pop();
        if (!frame) break;
        const { node, path, parent } = frame;
        const index = nodes.length;
        flat.push({ node, path });
        nodes.push({
            parent,
            boardState: getBoardState(node.fen),
            hasContinuation: node.children.length > 0,
            name: node.positionName,
            order: node.positionOrder,
        });
        for (let child = node.children.length - 1; child >= 0; child -= 1) {
            stack.push({ node: node.children[child], path: [...path, child], parent: index });
        }
    }
    return nestNamedPositions(nodes).map(({ index, depth }) => ({
        node: flat[index].node,
        path: flat[index].path,
        name: nodes[index].name!,
        depth,
    }));
}

/**
 * For each entry of a nested list (each entry's `depth` at most one more than the entry before
 * it, as `nestNamedPositions` lists them), the index of the entry it is listed below, or `-1` at
 * the top level. Entries with the same parent are one sibling group: the entries that can be put
 * in an order among themselves.
 */
export function listParents(entries: readonly { depth: number }[]): number[] {
    const above: number[] = [];
    return entries.map(({ depth }, index) => {
        above.length = depth;
        const parent = depth === 0 ? -1 : (above[depth - 1] ?? -1);
        above[depth] = index;
        return parent;
    });
}

/**
 * The paths of the entries `keys` names (each an entry's path joined by "."), in that order, when
 * they are exactly one sibling group of `root`'s named-position list with two or more members;
 * `null` otherwise (a key missing or repeated, entries of different levels, part of a group).
 */
export function siblingGroupPaths(root: TreeNode, keys: readonly string[]): number[][] | null {
    if (keys.length < 2) return null;
    const listed = collectNamedPositions(root);
    const parents = listParents(listed);
    const at = new Map(listed.map((entry, index) => [entry.path.join("."), index]));
    const members: number[] = [];
    for (const key of keys) {
        const index = at.get(key);
        if (index === undefined || members.includes(index)) return null;
        members.push(index);
    }
    const parent = parents[members[0]];
    if (members.some((index) => parents[index] !== parent)) return null;
    if (parents.filter((candidate) => candidate === parent).length !== members.length) return null;
    return members.map((index) => listed[index].path);
}
