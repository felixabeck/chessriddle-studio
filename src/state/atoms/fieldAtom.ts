import { atom, type PrimitiveAtom } from "jotai";

/** One field of a stored settings object, read and written as an atom of its own. */
export function fieldAtom<T extends object, K extends keyof T>(
    settings: PrimitiveAtom<T>,
    key: K,
): PrimitiveAtom<T[K]> {
    return atom(
        (get) => get(settings)[key],
        (get, set, next) => {
            const current = get(settings);
            const value =
                typeof next === "function" ? (next as (field: T[K]) => T[K])(current[key]) : next;
            set(settings, { ...current, [key]: value });
        },
    );
}
