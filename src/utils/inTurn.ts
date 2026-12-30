/** The last turn of each key, running or waiting; the promises never reject. */
export type Turns = Map<string, Promise<void>>;

/**
 * Runs `task` after every earlier task of `key`, in the order of the calls, whether those succeed
 * or fail. With none before it, `task` starts within the call. The turn is taken before `task`
 * starts, so a call for the same key from inside `task` waits; `task` must not await that call.
 */
export async function inTurn<T>(turns: Turns, key: string, task: () => Promise<T>): Promise<T> {
    const before = turns.get(key);
    let end!: () => void;
    const turn = new Promise<void>((resolve) => (end = resolve));
    turns.set(key, turn);
    try {
        if (before) await before;
        return await task();
    } finally {
        if (turns.get(key) === turn) turns.delete(key);
        end();
    }
}
