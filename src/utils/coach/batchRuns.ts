import type { CoachError } from "@/bindings";

/**
 * The failure rule of a run that asks the model about one item after another (Coach 5b's games,
 * plan 5c's pictures): a failure that belongs to the one item lets the run go on, three of them in
 * a row stop it, and every other code stops it at once.
 */

/** Failures of one call that the next item's call may not meet. */
const TRANSIENT_ITEM_ERRORS: readonly CoachError[] = [
    "answerCutOff",
    "contentFiltered",
    "providerTimeout",
    "providerOverloaded",
    "requestTooLong",
    "providerFailure",
    "network",
    "limitExceeded",
];

/** Item failures in a row after which a run stops. */
export const MAX_ITEM_FAILURES_IN_A_ROW = 3;

/** The codes that belong to one item: the run's own "unreadable" code and the transient ones. */
export function itemErrors(unreadable: CoachError): ReadonlySet<CoachError> {
    return new Set<CoachError>([unreadable, ...TRANSIENT_ITEM_ERRORS]);
}

/**
 * What one failed item means for its run, given the item failures in a row before it: go on,
 * stop after too many in a row, or stop at once for a code that is not the item's.
 */
export function batchFailure(
    error: CoachError,
    itemCodes: ReadonlySet<CoachError>,
    failuresInARow: number,
): { failuresInARow: number; outcome: "goOn" | "failuresInARow" | "error" } {
    if (!itemCodes.has(error)) return { failuresInARow, outcome: "error" };
    const next = failuresInARow + 1;
    return {
        failuresInARow: next,
        outcome: next >= MAX_ITEM_FAILURES_IN_A_ROW ? "failuresInARow" : "goOn",
    };
}
