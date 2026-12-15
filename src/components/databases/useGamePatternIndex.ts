import { useCallback, useEffect, useRef, useState } from "react";
import type { DatabaseHandle } from "@/bindings";
import { useProgress } from "@/hooks/useProgress";
import { normalizeError } from "@/platform/errors";
import { cancellationError, tauri, withConversionTicket } from "@/platform/tauri";
import { databaseHandleKey } from "@/utils/db";

export type GamePatternIndexState =
    | { kind: "idle" }
    | { kind: "running"; progress: number | null; cancelPending: boolean }
    | { kind: "failed" };

/**
 * One backfill attempt. It keeps its own database handle: the view may already show another
 * database when the conversion ticket arrives. `cancelRequested` holds a Cancel, a close or a
 * database switch that happened before the ticket existed, so the backfill never starts.
 */
type Run = {
    file: DatabaseHandle;
    fileKey: string;
    live: boolean;
    cancelRequested: boolean;
    ticket: string | null;
};

/** Asks the backend to stop the run; resolves false when the request itself failed. */
function cancelRun(run: Run): Promise<boolean> {
    run.cancelRequested = true;
    if (!run.ticket) return Promise.resolve(true);
    return tauri.cancelConversion(run.ticket).then(
        () => true,
        () => false,
    );
}

/**
 * Stores the pattern presets of a database's games the first time a preset filter is applied in
 * this view, with progress and Cancel. The filter works without it (the list computes missing
 * values itself); this only makes the next searches fast. One attempt per database per view: a
 * finished, refused, cancelled or failed run is not repeated until the view shows another
 * database. The hook owns its run: it is cancelled when the view closes or changes database,
 * not when the preset filter is removed. Stored and computed values give the same result, so a
 * list already shown needs no re-read; one still counting matches does: until the run ends it
 * computes every game's value itself, which takes longer than the run. `onStored` reports that
 * the values are stored, so the list can read again from them.
 */
export function useGamePatternIndex({
    file,
    presetsActive,
    onStored,
}: {
    file: DatabaseHandle;
    presetsActive: boolean;
    onStored: () => void;
}): { state: GamePatternIndexState; cancel: () => void } {
    const [state, setState] = useState<GamePatternIndexState>({ kind: "idle" });
    const [progressId, setProgressId] = useState<string | null>(null);
    const attempted = useRef<string | null>(null);
    const run = useRef<Run | null>(null);
    const fileKey = databaseHandleKey(file);
    const fileRef = useRef(file);
    fileRef.current = file;
    const onStoredRef = useRef(onStored);
    onStoredRef.current = onStored;

    // The run belongs to this view and this database.
    useEffect(
        () => () => {
            const current = run.current;
            if (current?.fileKey !== fileKey) return;
            current.live = false;
            void cancelRun(current);
            run.current = null;
            setState({ kind: "idle" });
            setProgressId(null);
        },
        [fileKey],
    );

    useEffect(() => {
        if (!presetsActive || attempted.current === fileKey) return;
        attempted.current = fileKey;
        const current: Run = {
            file: fileRef.current,
            fileKey,
            live: true,
            cancelRequested: false,
            ticket: null,
        };
        run.current = current;
        const id = `patterns:${crypto.randomUUID()}`;
        setProgressId(id);
        setState({ kind: "running", progress: null, cancelPending: false });
        void withConversionTicket((prepared) => {
            // Throwing here makes the ticket helper release the prepared ticket.
            if (!current.live || current.cancelRequested) throw cancellationError();
            current.ticket = prepared;
            return tauri.indexGamePatterns(id, current.file, prepared);
        })
            .then((outcome) => {
                if (!current.live) return;
                setState({ kind: "idle" });
                if (outcome.status === "done") onStoredRef.current();
            })
            .catch((cause) => {
                if (!current.live) return;
                const error = normalizeError(cause);
                setState(error.category === "cancelled" ? { kind: "idle" } : { kind: "failed" });
            })
            .finally(() => {
                current.ticket = null;
                if (!current.live) return;
                current.live = false;
                if (run.current === current) run.current = null;
                setProgressId(null);
            });
    }, [presetsActive, fileKey]);

    const cancel = useCallback(() => {
        const current = run.current;
        if (!current?.live) return;
        setState((previous) =>
            previous.kind === "running" ? { ...previous, cancelPending: true } : previous,
        );
        void cancelRun(current).then((requested) => {
            // A refused request leaves the run going; Cancel becomes available again.
            if (requested || !current.live) return;
            current.cancelRequested = false;
            setState((previous) =>
                previous.kind === "running" ? { ...previous, cancelPending: false } : previous,
            );
        });
    }, []);

    const progress = useProgress(progressId);
    const shown: GamePatternIndexState =
        state.kind === "running" ? { ...state, progress: progress.item?.progress ?? null } : state;
    return { state: shown, cancel };
}
