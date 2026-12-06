/**
 * Returns a runner that lets at most `limit` of the tasks given to it run at once; later tasks wait
 * in arrival order. One runner shared by several callers bounds all of them together.
 */
export function createConcurrencyLimit(limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
        throw new RangeError(`A concurrency limit must be a positive whole number, got ${limit}`);
    }
    let active = 0;
    const waiting: Array<() => void> = [];
    return async function run<T>(task: () => Promise<T>): Promise<T> {
        if (active < limit) {
            active += 1;
        } else {
            // A finishing task hands its place straight to the next waiter, so `active` stays.
            await new Promise<void>((resume) => waiting.push(resume));
        }
        try {
            return await task();
        } finally {
            const next = waiting.shift();
            if (next) next();
            else active -= 1;
        }
    };
}
