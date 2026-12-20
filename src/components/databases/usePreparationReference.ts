import { useStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useReferenceResolution } from "@/components/panels/practice/useReferenceResolution";
import { errorUnlessCancelled, safeFailureContext, warnSafely } from "@/platform/errors";
import { opponentPreparationAtom, type PreparationReference } from "@/state/atoms";
import { withPreparationModel } from "@/utils/opponentPreparation";
import { opponentToMovePositions } from "@/utils/preparationGraph";
import { fetchBatchCounts } from "@/utils/repertoire";

/**
 * Asks the reference database for the general frequencies of the shown preparation, in the
 * background: lists and training never wait for them. They belong to the preparation and to the
 * reference database as it was asked; a new preparation, another or a changed reference, and an
 * unmount drop a running count. Returns the retry for a failed count; a failed check of the
 * database itself repeats by itself and has none.
 */
export function usePreparationReference(preparationId: string | null): (() => void) | undefined {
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
        if (preparationId === null) return;
        const set = (reference: PreparationReference) => {
            const current = atoms.get(opponentPreparationAtom);
            if (current?.id !== preparationId) return;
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
        const key = `${referenceKey}:${currencyGeneration ?? ""}`;
        const current = atoms.get(opponentPreparationAtom);
        if (current?.id !== preparationId) return;
        if (current.reference.status === "ready" && current.reference.key === key) return;

        const controller = new AbortController();
        set({ status: "pending" });
        fetchBatchCounts(
            opponentToMovePositions(current.files, current.opponentColor),
            referenceDb,
            controller.signal,
            `opponent-prep-reference:${crypto.randomUUID()}`,
        ).then(
            (counts) => {
                if (!controller.signal.aborted) set({ status: "ready", key, counts });
            },
            (error: unknown) => {
                if (controller.signal.aborted) return;
                if (errorUnlessCancelled(error)) {
                    warnSafely(
                        `The general frequencies for a preparation could not be counted: ${safeFailureContext(error).message}`,
                    );
                }
                set({ status: "failed" });
            },
        );
        return () => controller.abort();
    }, [
        atoms,
        attempt,
        currencyGeneration,
        currencyPending,
        preparationId,
        referenceDb,
        referenceKey,
        selected,
    ]);

    const retry = useCallback(() => setAttempt((previous) => previous + 1), []);
    return referenceDb ? retry : undefined;
}
