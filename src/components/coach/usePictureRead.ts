import type { Color } from "chessops";
import type { PrimitiveAtom } from "jotai";
import { useCallback, useEffect, useState } from "react";
import type { BoardOrientation, CoachError, PositionReading } from "@/bindings";
import { tauri } from "@/platform/tauri";
import { type AiReadTarget, useAiRead } from "./useAiRead";

/**
 * Reading one board picture's position with the chosen AI connection: the lesson dialog's
 * picture, a chess book's diagram and a picture attached to a chat question. The caller owns the picture and what happens with the
 * answer; {@link useAiRead} owns the model choice, the notice, the window's slot, Stop and the
 * error. A new picture ends a running reading and its "no board" line.
 */
export function usePictureRead({
    picture,
    sideToMove,
    noticeAcceptedAtom,
    onRead,
    messages,
    noticeOpen,
    onNoticeOpenChange,
}: {
    picture: string;
    /** The side the player chose; absent lets the model read it from the picture. */
    sideToMove?: Color;
    noticeAcceptedAtom: PrimitiveAtom<string[]>;
    onRead: (fen: string, orientation: BoardOrientation) => void;
    /** The Coach's messages for this surface; the picture messages when absent. */
    messages?: Record<CoachError, string>;
    /** The notice's open state when the caller holds it (the lesson dialog pauses its paste key). */
    noticeOpen?: boolean;
    onNoticeOpenChange?: (open: boolean) => void;
}) {
    const [noBoard, setNoBoard] = useState(false);
    useEffect(() => setNoBoard(false), [picture]);

    const read = useCallback(
        (target: AiReadTarget, signal: AbortSignal) => {
            setNoBoard(false);
            return tauri.coachReadPosition(
                { ...target, picture, ...(sideToMove ? { sideToMove } : {}) },
                { signal },
            );
        },
        [picture, sideToMove],
    );
    const onResult = useCallback(
        (result: PositionReading) => {
            if (result.status === "noBoard") setNoBoard(true);
            else onRead(result.fen, result.orientation);
        },
        [onRead],
    );
    const reader = useAiRead({
        resetKey: picture,
        noticeAcceptedAtom,
        read,
        onResult,
        messages,
        noticeOpen,
        onNoticeOpenChange,
    });
    return { ...reader, noBoard };
}
