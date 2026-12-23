import { useStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import {
    referenceCountsSource,
    useReferenceResolution,
} from "@/components/panels/practice/useReferenceResolution";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { opponentPreparationAtom, type PreparationReference } from "@/state/atoms";
import type { IndexedRepertoireFile } from "@/state/repertoireIndex";
import { withPreparationModel } from "@/utils/opponentPreparation";
import { countPreparationReference } from "@/utils/preparationReference";

/**
 * Asks the reference database for the general frequencies of the shown preparation, in the
 * background: lists and training never wait for them. They belong to the searched `files` of the
 * preparation and to the reference database as it was asked; a new search, another or a changed
 * reference, and an unmount drop a running count. Returns the retry for a failed count; a failed check of the
 * database itself repeats by itself and has none.
 */
export function usePreparationReference(
    files: readonly IndexedRepertoireFile[] | null,
): (() => void) | undefined {
    const atoms = useStore();
    const {
        selectedReference,
        referenceDb,
        referenceKey,
        currencyGeneration,
        currencyPending,
        currencyError,
    } = useReferenceResolution();
    const currencyErrorRef = useRef(currencyError);
    currencyErrorRef.current = currencyError;
    const [attempt, setAttempt] = useState(0);
    const selected = selectedReference !== null;

    useEffect(() => {
        if (files === null) return;
        const set = (reference: PreparationReference) => {
            const current = atoms.get(opponentPreparationAtom);
            if (current?.files !== files) return;
            atoms.set(opponentPreparationAtom, withPreparationModel(current, { reference }));
        };
        if (!selected) {
            set({ status: "none" });
            return;
        }
        if (!referenceDb) {
            if (currencyPending) {
                // Counts already found stay until the check tells whether they still hold: a
                // linked database is checked again on every mount.
                const known = atoms.get(opponentPreparationAtom);
                if (known?.reference.status !== "ready") set({ status: "pending" });
                return;
            }
            set({ status: "failed" });
            // The check repeats every few seconds; its first failure is logged.
            if (currencyErrorRef.current) {
                warnSafely(
                    `The reference database for a preparation could not be checked: ${safeFailureContext(currencyErrorRef.current).message}`,
                );
            }
            return;
        }
        const source = referenceCountsSource({ referenceDb, referenceKey, currencyGeneration })!;
        const current = atoms.get(opponentPreparationAtom);
        if (current?.files !== files) return;
        if (current.reference.status === "ready" && current.reference.key === source.key) return;

        const controller = new AbortController();
        set({ status: "pending", key: source.key });
        countPreparationReference(
            current.files,
            current.opponentColor,
            source,
            controller.signal,
        ).then(
            (reference) => {
                if (!controller.signal.aborted) set(reference);
            },
            () => undefined,
        );
        return () => controller.abort();
    }, [
        atoms,
        attempt,
        currencyGeneration,
        currencyPending,
        files,
        referenceDb,
        referenceKey,
        selected,
    ]);

    const retry = useCallback(() => setAttempt((previous) => previous + 1), []);
    return referenceDb ? retry : undefined;
}
