/** The task of each key that runs now; the promises never reject. */
export type Turns = Map<string, Promise<unknown>>;

/**
 * Runs `task` once no other task of `key` runs. `task` starts right after that check, so what it
 * reads before its first `await` still holds when its own turn is claimed.
 */
export async function inTurn<T>(turns: Turns, key: string, task: () => Promise<T>): Promise<T> {
    // Another task may have started while one was waited for.
    for (let other = turns.get(key); other; other = turns.get(key)) await other;
    const run = task();
    turns.set(
        key,
        run.then(
            () => undefined,
            () => undefined,
        ),
    );
    try {
        return await run;
    } finally {
        turns.delete(key);
    }
}
