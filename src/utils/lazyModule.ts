/**
 * Caches a dynamic module import so concurrent events await the same load and apply in arrival
 * order. A failed import clears the cache so the next event retries.
 */
export function createLazyModuleLoader<Module>(load: () => Promise<Module>): () => Promise<Module> {
    let pending: Promise<Module> | undefined;
    return () => {
        pending ??= load().catch((cause: unknown) => {
            pending = undefined;
            throw cause;
        });
        return pending;
    };
}
