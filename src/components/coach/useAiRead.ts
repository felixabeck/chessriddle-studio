import { type PrimitiveAtom, useAtom } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CoachConnectionHandle, CoachError } from "@/bindings";
import { useAiModelSelection } from "@/components/panels/coach/AiModelSelection";
import { usePictureErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachErrorCode } from "@/platform/coach";
import { withNoticeAccepted } from "@/state/coach";
import { trackPositionRead, usePositionReadUnsettled } from "./positionReads";

/** The connection, model and effort a reading goes to, as the player chose them. */
export type AiReadTarget = {
    connection: CoachConnectionHandle;
    model: string;
    effort?: string;
};

/**
 * One reading with the chosen AI connection: a board picture's position, or a chess book's moves.
 * The caller says what is read (`read`) and what happens with the answer (`onResult`); this owns
 * the model choice, the first-use notice (by the caller's acceptance atom), the window's one
 * reading slot, Stop and the error. A change of `resetKey`, `stop` or unmounting ends a running
 * reading: its late answer or rejection changes nothing.
 */
export function useAiRead<T>({
    resetKey,
    noticeAcceptedAtom,
    read,
    onResult,
    describeError,
    messages,
    noticeOpen: heldNoticeOpen,
    onNoticeOpenChange,
}: {
    resetKey: unknown;
    noticeAcceptedAtom: PrimitiveAtom<string[]>;
    read: (target: AiReadTarget, signal: AbortSignal) => Promise<T>;
    onResult: (result: T) => void;
    /**
     * The message for a failure that is not the model's (`undefined` uses the Coach's messages;
     * `null` keeps it silent).
     */
    describeError?: (cause: unknown) => string | null | undefined;
    /** The Coach's messages for this surface; the picture messages when absent. */
    messages?: Record<CoachError, string>;
    /** The notice's open state when the caller holds it (the lesson dialog pauses its paste key). */
    noticeOpen?: boolean;
    onNoticeOpenChange?: (open: boolean) => void;
}) {
    const pictureMessages = usePictureErrorMessages();
    const errorMessages = messages ?? pictureMessages;
    const modelSelection = useAiModelSelection();
    const { chosen } = modelSelection;
    const [noticeAccepted, setNoticeAccepted] = useAtom(noticeAcceptedAtom);
    const [ownNoticeOpen, setOwnNoticeOpen] = useState(false);
    const noticeOpen = heldNoticeOpen ?? ownNoticeOpen;
    const setNoticeOpen = onNoticeOpenChange ?? setOwnNoticeOpen;

    // True from the start of a read until its command has settled, also after Stop.
    const [reading, setReading] = useState(false);
    const [stopping, setStopping] = useState(false);
    const [readError, setReadError] = useState<string | null>(null);
    const windowReadUnsettled = usePositionReadUnsettled();

    const mountedRef = useRef(true);
    const busyRef = useRef(false);
    const readIdRef = useRef(0);
    const controllerRef = useRef<AbortController | null>(null);

    /** Ends the running read: its late answer or rejection changes nothing. */
    const stopRead = useCallback(() => {
        readIdRef.current += 1;
        const controller = controllerRef.current;
        if (controller) {
            controllerRef.current = null;
            controller.abort();
            setStopping(true);
        }
    }, []);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
            stopRead();
            // The notice belongs to this reader: it closes with it.
            setNoticeOpen(false);
        };
    }, [stopRead, setNoticeOpen]);

    // A new subject ends the reading of the one before and its error.
    useEffect(() => {
        stopRead();
        setReadError(null);
    }, [resetKey, stopRead]);

    const runRead = useCallback(async () => {
        const connection = chosen.connection;
        const model = chosen.model;
        if (!connection || !model || busyRef.current) return;
        const readId = ++readIdRef.current;
        const controller = new AbortController();
        controllerRef.current = controller;
        busyRef.current = true;
        setReading(true);
        setStopping(false);
        setReadError(null);
        const isCurrent = () => mountedRef.current && readIdRef.current === readId;
        const call = read(
            {
                connection: connection.handle,
                model: model.id,
                ...(chosen.effort ? { effort: chosen.effort } : {}),
            },
            controller.signal,
        );
        trackPositionRead(call);
        try {
            const result = await call;
            if (!isCurrent()) return;
            onResult(result);
        } catch (cause) {
            if (!isCurrent()) return;
            const own = describeError?.(cause);
            if (own !== undefined) {
                if (own !== null) setReadError(own);
                return;
            }
            const code = coachErrorCode(cause);
            if (code !== "cancelled") setReadError(errorMessages[code]);
        } finally {
            // The read counts as running until its command has settled, also after Stop.
            if (controllerRef.current === controller) controllerRef.current = null;
            busyRef.current = false;
            if (mountedRef.current) {
                setReading(false);
                setStopping(false);
            }
        }
    }, [
        chosen.connection,
        chosen.effort,
        chosen.model,
        describeError,
        errorMessages,
        onResult,
        read,
    ]);

    /** Starts a reading, or first the notice when this connection has not accepted it. */
    const requestRead = useCallback(() => {
        const connection = chosen.connection;
        if (!connection || !chosen.model || busyRef.current) return;
        if (!noticeAccepted.includes(connection.handle)) {
            setNoticeOpen(true);
            return;
        }
        void runRead();
    }, [chosen.connection, chosen.model, noticeAccepted, runRead, setNoticeOpen]);

    /** The player accepted the notice: remember it for the connection and read. */
    const acceptNotice = useCallback(() => {
        const handle = chosen.connection?.handle;
        setNoticeOpen(false);
        if (!handle) return;
        // A functional update, so an acceptance never drops another one.
        setNoticeAccepted((accepted) => withNoticeAccepted(accepted, handle));
        void runRead();
    }, [chosen.connection?.handle, runRead, setNoticeAccepted, setNoticeOpen]);

    return {
        modelSelection,
        errorMessages,
        reading,
        stopping,
        readError,
        /** Another reading in this window has not settled yet. */
        windowReadUnsettled,
        noticeOpen,
        setNoticeOpen,
        requestRead,
        acceptNotice,
        stopRead,
    };
}
