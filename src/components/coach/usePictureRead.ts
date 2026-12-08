import type { Color } from "chessops";
import { type PrimitiveAtom, useAtom } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import type { BoardOrientation } from "@/bindings";
import { useAiModelSelection } from "@/components/panels/coach/AiModelSelection";
import { usePictureErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { withNoticeAccepted } from "@/state/coach";
import { trackPositionRead, usePositionReadUnsettled } from "./positionReads";

/**
 * Reading one board picture's position with the chosen AI connection: the lesson dialog's
 * picture and a chess book's diagram. The caller owns the picture and what happens with the
 * answer; this owns the model choice, the first-use notice (by the caller's acceptance atom),
 * the window's one-reading slot, Stop and the error. A new picture, `stop` or unmounting ends a
 * running reading: its late answer or rejection changes nothing.
 */
export function usePictureRead({
    picture,
    sideToMove,
    noticeAcceptedAtom,
    onRead,
    noticeOpen: heldNoticeOpen,
    onNoticeOpenChange,
}: {
    picture: string;
    /** The side the player chose; absent lets the model read it from the picture. */
    sideToMove?: Color;
    noticeAcceptedAtom: PrimitiveAtom<string[]>;
    onRead: (fen: string, orientation: BoardOrientation) => void;
    /** The notice's open state when the caller holds it (the lesson dialog pauses its paste key). */
    noticeOpen?: boolean;
    onNoticeOpenChange?: (open: boolean) => void;
}) {
    const errorMessages = usePictureErrorMessages();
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
    const [noBoard, setNoBoard] = useState(false);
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

    // A new picture ends the reading of the one before and its result lines.
    useEffect(() => {
        stopRead();
        setReadError(null);
        setNoBoard(false);
    }, [picture, stopRead]);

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
        setNoBoard(false);
        const isCurrent = () => mountedRef.current && readIdRef.current === readId;
        const call = tauri.coachReadPosition(
            {
                connection: connection.handle,
                model: model.id,
                effort: chosen.effort ?? undefined,
                picture,
                ...(sideToMove ? { sideToMove } : {}),
            },
            { signal: controller.signal },
        );
        trackPositionRead(call);
        try {
            const result = await call;
            if (!isCurrent()) return;
            if (result.status === "noBoard") {
                setNoBoard(true);
                return;
            }
            onRead(result.fen, result.orientation);
        } catch (cause) {
            if (!isCurrent()) return;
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
        errorMessages,
        onRead,
        picture,
        sideToMove,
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
        noBoard,
        /** Another reading in this window has not settled yet. */
        windowReadUnsettled,
        noticeOpen,
        setNoticeOpen,
        requestRead,
        acceptNotice,
        stopRead,
    };
}
