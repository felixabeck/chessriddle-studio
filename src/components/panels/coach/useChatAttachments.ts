import type { ClipboardEvent, RefObject } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoachError, ScoresheetPhotoBatch } from "@/bindings";
import { usePhotoDropConsumer } from "@/components/coach/photoDropRouting";
import { usePhotoDragOver } from "@/components/coach/usePhotoDragOver";
import { usePictureErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { MAX_CHAT_PICTURES } from "@/state/aiTurnController";
import { formatSkippedAndFailed } from "@/utils/format";

/** What a chat's messages show the attachments, to put a failed question's pictures back. */
type ConversationView = {
    id: string;
    messages: readonly (
        | { id: string; role: "user"; pictures?: (string | null)[] }
        | { id: string; role: "assistant"; state: "completed" | "cancelled" | "failed" }
    )[];
};

/** The pictures of a question before it is sent, and how they are taken. */
export type ChatAttachments = {
    pictures: string[];
    /** A paste, choice or drop is being read. */
    busy: boolean;
    /** What the last intake could not take, or why it failed; `null` when nothing to say. */
    status: string | null;
    /** The chat a dropped picture must land on (`ChatDropArea`). */
    zoneRef: RefObject<HTMLDivElement | null>;
    /** A picture is dragged over that chat now. */
    dragOver: boolean;
    choose: () => void;
    /** The question field's paste: a picture on the clipboard is taken, text pastes as text. */
    onPaste: (event: ClipboardEvent) => void;
    remove: (index: number) => void;
    /** Empties the attachments after a send. */
    clear: () => void;
    /**
     * Puts a waiting question's pictures back beside the composer's own, as many as fit; the
     * answer that just ended then gives back none of its own question's.
     */
    restore: (pictures: readonly string[]) => void;
};

/**
 * Intake failures that say nothing: a dismissed picker, an empty clipboard, and a drop another
 * part already took.
 */
const QUIET_INTAKE_ERRORS: ReadonlySet<CoachError> = new Set([
    "cancelled",
    "clipboardEmpty",
    "notFound",
]);

/** Whether a paste carries text and no image, so the field pastes it as text. */
export function pastesAsText(data: Pick<DataTransfer, "items" | "getData">): boolean {
    const items = Array.from(data.items);
    const hasImage = items.some((item) => item.kind === "file" && item.type.startsWith("image/"));
    return !hasImage && data.getData("text/plain") !== "";
}

/**
 * The attachments of a Coach or Assistant composer (up to {@link MAX_CHAT_PICTURES} pictures):
 * the paperclip's picker, a picture pasted into the question field, and photo files dropped on
 * the chat. Intakes may overlap and each result is applied when it arrives, while the
 * composer is mounted, in the conversation it started in, and only if no picture was removed or
 * the composer cleared since it started. A question that fails (any error but a cancel) puts its
 * kept pictures back when the composer holds none, also when the composer mounts after it.
 */
export function useChatAttachments(conversation: ConversationView): ChatAttachments {
    const { t } = useTranslation();
    const errorMessages = usePictureErrorMessages();
    const [pictures, setPictures] = useState<string[]>([]);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState<string | null>(null);
    const zoneRef = useRef<HTMLDivElement | null>(null);
    const picturesRef = useRef(pictures);
    picturesRef.current = pictures;
    const conversationRef = useRef(conversation.id);
    conversationRef.current = conversation.id;
    const mountedRef = useRef(true);
    // Raised by Remove and by a send's clear: an intake started before applies nothing.
    const generationRef = useRef(0);
    const pendingRef = useRef(0);

    useEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);

    const capLine = useCallback(
        (skipped: number, failed: number) =>
            formatSkippedAndFailed(
                { skipped, failed },
                {
                    skipped: (count) =>
                        t("Coach.ChatPictures.Skipped", { count, max: MAX_CHAT_PICTURES }),
                    failed: (count) => t("Scoresheet.Intake.Failed", { count }),
                },
            ),
        [t],
    );

    // Adds pictures after the composer's own, as many as fit, and says what did not fit.
    const appendPictures = useCallback(
        (given: readonly string[], skipped: number, failed: number) => {
            const room = Math.max(MAX_CHAT_PICTURES - picturesRef.current.length, 0);
            const taken = given.slice(0, room);
            const next = [...picturesRef.current, ...taken];
            picturesRef.current = next;
            setPictures(next);
            const line = capLine(skipped + given.length - taken.length, failed);
            if (line !== null) setStatus(line);
        },
        [capLine],
    );

    const intake = useCallback(
        async (load: () => Promise<ScoresheetPhotoBatch>) => {
            if (picturesRef.current.length >= MAX_CHAT_PICTURES) {
                setStatus(capLine(1, 0));
                return;
            }
            const generation = generationRef.current;
            const started = conversationRef.current;
            const current = () =>
                mountedRef.current &&
                generationRef.current === generation &&
                conversationRef.current === started;
            // The status line belongs to the intakes running together: it starts empty with the
            // first of them, and each later result only adds what it has to say.
            if (pendingRef.current === 0) setStatus(null);
            pendingRef.current += 1;
            setBusy(true);
            try {
                const batch = await load();
                if (!current()) return;
                appendPictures(
                    batch.photos.map((photo) => photo.dataUrl),
                    batch.skipped,
                    batch.failed,
                );
            } catch (cause) {
                if (!current()) return;
                const code = coachErrorCode(cause);
                if (!QUIET_INTAKE_ERRORS.has(code)) setStatus(errorMessages[code]);
            } finally {
                pendingRef.current -= 1;
                if (mountedRef.current && pendingRef.current === 0) setBusy(false);
            }
        },
        [appendPictures, capLine, errorMessages],
    );

    const choose = useCallback(() => {
        void intake(() => tauri.coachChatChoosePictures());
    }, [intake]);

    const onPaste = useCallback(
        (event: ClipboardEvent) => {
            if (pastesAsText(event.clipboardData)) return;
            event.preventDefault();
            void intake(async () => ({
                photos: [await tauri.scoresheetPastePhoto()],
                skipped: 0,
                failed: 0,
            }));
        },
        [intake],
    );

    usePhotoDropConsumer((drop) => intake(() => tauri.coachChatTakeDroppedPictures(drop)), {
        zone: zoneRef,
    });
    const dragOver = usePhotoDragOver(zoneRef);

    const remove = useCallback((index: number) => {
        // A paste or drop still in flight cannot bring a removed picture back.
        generationRef.current += 1;
        setStatus(null);
        const next = picturesRef.current.filter((_, i) => i !== index);
        picturesRef.current = next;
        setPictures(next);
    }, []);

    const clear = useCallback(() => {
        generationRef.current += 1;
        setStatus(null);
        picturesRef.current = [];
        setPictures([]);
    }, []);

    // A failed question gives its pictures back to an empty composer, once per answer and mount.
    const { messages } = conversation;
    const lastAnswer = messages.at(-1);
    const handledRef = useRef<string | null>(null);
    const lastAnswerIdRef = useRef(lastAnswer?.id);
    lastAnswerIdRef.current = lastAnswer?.id;
    // The pictures a failed question gave back, while the composer still holds exactly them.
    const givenBackRef = useRef<readonly string[] | null>(null);

    // A waiting question given back takes the composer's place of the answer that ended: the
    // failed question's own pictures then stay out (they did not belong to the waiting one).
    const restore = useCallback(
        (given: readonly string[]) => {
            handledRef.current = lastAnswerIdRef.current ?? null;
            const givenBack = givenBackRef.current;
            givenBackRef.current = null;
            if (
                givenBack &&
                givenBack.length === picturesRef.current.length &&
                givenBack.every((picture, index) => picture === picturesRef.current[index])
            ) {
                picturesRef.current = [];
            }
            appendPictures(given, 0, 0);
        },
        [appendPictures],
    );
    useEffect(() => {
        if (!lastAnswer || lastAnswer.id === handledRef.current) return;
        handledRef.current = lastAnswer.id;
        if (lastAnswer.role !== "assistant" || lastAnswer.state !== "failed") return;
        const question = messages.at(-2);
        if (question?.role !== "user") return;
        const kept = (question.pictures ?? []).filter((picture) => picture !== null);
        if (kept.length === 0 || picturesRef.current.length > 0) return;
        picturesRef.current = kept;
        givenBackRef.current = kept;
        setPictures(kept);
    }, [lastAnswer, messages]);

    return {
        pictures,
        busy,
        status,
        zoneRef,
        dragOver,
        choose,
        onPaste,
        remove,
        clear,
        restore,
    };
}
