import type { Atom, WritableAtom } from "jotai";
import type { Atoms } from "@/state/aiTurnController";
import { preferenceSaveFailures } from "@/state/utils";

/** A preference's stored value: read while subscribed, so an atom no view holds reads its store. */
export function readStored<T>(atoms: Atoms, atom: Atom<T>): T {
    const stop = atoms.sub(atom, () => {});
    try {
        return atoms.get(atom);
    } finally {
        stop();
    }
}

/** A setting's value before and after a change, as stored. */
export type StoredChange<T = unknown> = { before: T; after: T };

/**
 * Writes a stored preference and reads it back: its value before and after, or `null` when it was
 * not stored as given, and the preference holds its stored value again.
 */
export function storePreference<T>(
    atoms: Atoms,
    atom: WritableAtom<T, [T], unknown>,
    value: T,
): StoredChange<T> | null {
    const before = readStored(atoms, atom);
    // The preference's storage keeps a failed write to itself, and a preference a view holds reads
    // back from memory: the write's own failure is what says it was not stored.
    const failures = preferenceSaveFailures();
    atoms.set(atom, value);
    const after = preferenceSaveFailures() === failures ? readStored(atoms, atom) : undefined;
    if (after === undefined || JSON.stringify(after) !== JSON.stringify(value)) {
        // The atom takes the value in memory before its storage refuses it: it goes back to the
        // stored value, so Studio shows what the answer says, that nothing was changed.
        atoms.set(atom, before);
        return null;
    }
    return { before, after };
}
