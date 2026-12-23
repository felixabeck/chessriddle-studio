/** In-flight database conversions and their cancellable runner. */
import { atom } from "jotai";
import type { DatabaseHandle, WorkPhase } from "@/bindings";
import { cancellationError, tauri, withConversionTicket } from "@/platform/tauri";

export type DatabaseConversionEntry = {
    id: string;
    totalGames: number;
    elapsedSeconds: number;
    targetDatabase: DatabaseHandle | null;
    targetDatabaseTitle: string | null;
    sourceFileName: string | null;
    /**
     * Set when the entry builds a database out of other databases (the reference database)
     * rather than converting a PGN: the row names the database being built, and its progress
     * counts towards `expectedGames`, the games of all its sources.
     */
    build?: { expectedGames: number };
    /** Set when the entry removes duplicate games from a database instead of adding games to it. */
    removesDuplicates?: true;
    /**
     * Set once the games are in and the conversion builds the new database's search index; it
     * stays until the entry is removed (f-20261209-05).
     */
    phase?: WorkPhase;
    /** While `phase` is "cleaning": steps done and steps in all of the duplicate removal. */
    cleaning?: { done: number; total: number };
    cancel?: () => Promise<void>;
    cancelPending?: boolean;
};

export type DatabaseConversionOperation = {
    id: string;
    ticket: string | null;
    throwIfCancelled: () => void;
    setTarget: (handle: DatabaseHandle) => void;
};

/** In-memory only: one entry per in-flight conversion, removed by its owning route; never persisted or restored. */
export const databaseConversionStateAtom = atom<DatabaseConversionEntry[]>([]);
/** A failed post-import reload keeps the library's existing retry action available across navigation. */
export const databaseConversionRefreshFailedAtom = atom(false);

/** Retains one entry per active owner, in start order, until that owner's work settles. */
export async function runDatabaseConversion<T>(
    setState: (update: (previous: DatabaseConversionEntry[]) => DatabaseConversionEntry[]) => void,
    target: Pick<
        DatabaseConversionEntry,
        "targetDatabase" | "targetDatabaseTitle" | "sourceFileName" | "build" | "removesDuplicates"
    >,
    run: (operation: DatabaseConversionOperation) => Promise<T>,
    local?: { onCancelError: (cause: unknown) => void },
): Promise<T> {
    const id = `conversion:${crypto.randomUUID()}`;
    let live = true;
    let ticket: string | null = null;
    let cancelRequested = false;
    let pending: Promise<void> | undefined;
    const updatePending = (cancelPending: boolean) =>
        setState((previous) =>
            previous.map((entry) => (entry.id === id ? { ...entry, cancelPending } : entry)),
        );
    const cancel = (): Promise<void> => {
        if (!live) return Promise.resolve();
        if (pending) return pending;
        cancelRequested = true;
        if (!ticket) return Promise.resolve();
        updatePending(true);
        pending = (async () => {
            try {
                await tauri.cancelConversion(ticket);
            } catch (cause) {
                cancelRequested = false;
                local?.onCancelError(cause);
            } finally {
                pending = undefined;
                if (live) updatePending(false);
            }
        })();
        return pending;
    };
    setState((previous) => [
        ...previous,
        {
            ...target,
            id,
            totalGames: 0,
            elapsedSeconds: 0,
            ...(local ? { cancel, cancelPending: false } : {}),
        },
    ]);
    try {
        const execute = async (preparedTicket: string | null) => {
            ticket = preparedTicket;
            if (local && cancelRequested) throw cancellationError();
            return run({
                id,
                ticket,
                throwIfCancelled: () => {
                    if (local && cancelRequested) throw cancellationError();
                },
                setTarget: (handle) => {
                    setState((previous) =>
                        previous.some((entry) => entry.id === id)
                            ? previous.map((entry) =>
                                  entry.id === id ? { ...entry, targetDatabase: handle } : entry,
                              )
                            : previous,
                    );
                },
            });
        };
        return await (local ? withConversionTicket(execute) : execute(null));
    } finally {
        if (pending) await pending;
        live = false;
        setState((previous) =>
            previous.some((entry) => entry.id === id)
                ? previous.filter((entry) => entry.id !== id)
                : previous,
        );
    }
}
