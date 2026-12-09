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
 *   is the first node in pre-order with that position and a continuation, the rule the right arrow
 *   follows) and whose leaf lies in a named part. Leaves inside the name's own part are ignored.
 * - A name nesting that would form a cycle (only possible through repetitions) falls back to the
 *   top level. The root's name is never listed and never counts.
 *
 * The list is depth-first, siblings in tree order. Linear apart from the walk up from each
 * top-level name.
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

    // Where a line continues after a leaf: the first node of its position with a continuation.
    const firstContinuation = new Map<string, number>();
    for (let index = 0; index < count; index += 1) {
        const node = nodes[index];
        if (node.hasContinuation && !firstContinuation.has(node.boardState)) {
            firstContinuation.set(node.boardState, index);
        }
    }
    const leavesInto = new Map<number, number[]>();
    for (let index = 1; index < count; index += 1) {
        const node = nodes[index];
        if (node.hasContinuation) continue;
        const target = firstContinuation.get(node.boardState);
        if (target === undefined || target === index) continue;
        const leaves = leavesInto.get(target);
        if (leaves) leaves.push(index);
        else leavesInto.set(target, [index]);
    }

    const transposedParent = (namedIndex: number): number => {
        for (let at = namedIndex; at > 0; at = nodes[at].parent) {
            for (const leaf of leavesInto.get(at) ?? []) {
                if (leaf >= namedIndex && leaf <= subtreeEnd[namedIndex]) continue;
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
