import type { Color } from "chessops";
import type { PrimitiveAtom } from "jotai";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BoardOrientation, CoachError, PositionReading } from "@/bindings";
import { tauri } from "@/platform/tauri";
import { withSideToMove } from "@/utils/chessops";
import { type AiReadTarget, useAiRead } from "./useAiRead";

/**
 * The side to move as the player last chose it. Every choice is a new object, so a reading can tell
 * a choice made while it ran from a side that only follows the position field's text.
 */
export type SideChoice = { side: Color };

/**
 * Reading one board picture's position with the chosen AI connection: the lesson dialog's
 * picture, a chess book's diagram and a picture attached to a chat question. The caller owns the picture and what happens with the
 * answer; {@link useAiRead} owns the model choice, the notice, the window's slot, Stop and the
 * error. A new picture ends a running reading and its "no board" line. A side to move chosen while
 * the reading runs was not sent with it, so it is put on the answer.
 */
export function usePictureRead({
    picture,
    sideToMove,
    sideChoice,
    noticeAcceptedAtom,
    onRead,
    messages,
    noticeOpen,
    onNoticeOpenChange,
}: {
    picture: string;
    /** The side sent with the reading; absent lets the model read it from the picture. */
    sideToMove?: Color;
    /**
     * The caller's current choice, absent while there is none. Only `sideToMove` is sent: another object
     * than when the reading started is a choice made meanwhile, and its side goes onto the answer.
     */
    sideChoice?: SideChoice;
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

    const sideChoiceRef = useRef(sideChoice);
    // Before the browser paints, so an answer never meets a choice that shows but is not here yet.
    useLayoutEffect(() => {
        sideChoiceRef.current = sideChoice;
    }, [sideChoice]);
    const choiceAtStartRef = useRef(sideChoice);

    const read = useCallback(
        (target: AiReadTarget, signal: AbortSignal) => {
            setNoBoard(false);
            choiceAtStartRef.current = sideChoice;
            return tauri.coachReadPosition(
                { ...target, picture, ...(sideToMove ? { sideToMove } : {}) },
                { signal },
            );
        },
        [picture, sideChoice, sideToMove],
    );
    const onResult = useCallback(
        (result: PositionReading) => {
            if (result.status === "noBoard") {
                setNoBoard(true);
                return;
            }
            const choice = sideChoiceRef.current;
            const chosenMeanwhile = choice !== undefined && choice !== choiceAtStartRef.current;
            onRead(
                chosenMeanwhile ? withSideToMove(result.fen, choice.side) : result.fen,
                result.orientation,
            );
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
