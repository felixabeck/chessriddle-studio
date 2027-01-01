import { type Atom, type PrimitiveAtom, useAtomValue, useStore as useAtomStore } from "jotai";
import type { ClipboardEvent, RefObject } from "react";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { CoachError, ScoresheetPhotoBatch } from "@/bindings";
import { usePhotoDropConsumer } from "@/components/coach/photoDropRouting";
import { usePhotoDragOver } from "@/components/coach/usePhotoDragOver";
import { usePictureErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { MAX_CHAT_PICTURES } from "@/state/aiTurnController";
import type { ChatAttachmentsState } from "@/state/chatAttachments";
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
    pictures: readonly string[];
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
 * The attachments of the Coach's composer (up to {@link MAX_CHAT_PICTURES} pictures):
 * the paperclip's picker, a picture pasted into the question field, and photo files dropped on
 * the chat. They live in `attachmentsAtom`, so they stay while the composer is unmounted. Intakes
 * may overlap and each result is applied when it arrives, also when the composer unmounted
 * meanwhile, but only in the conversation it started in and if no picture was removed or the
 * composer cleared since it started. A question that fails (any error but a cancel) puts its
 * kept pictures back once when the composer holds none, also when the composer mounts after it.
 */
export function useChatAttachments(
    conversationAtom: Atom<ConversationView>,
    attachmentsAtom: PrimitiveAtom<ChatAttachmentsState>,
): ChatAttachments {
    const { t } = useTranslation();
    const errorMessages = usePictureErrorMessages();
    const atoms = useAtomStore();
    const { messages } = useAtomValue(conversationAtom);
    const { pictures, status, reading } = useAtomValue(attachmentsAtom);
    const zoneRef = useRef<HTMLDivElement | null>(null);

    const update = useCallback(
        (change: (state: ChatAttachmentsState) => Partial<ChatAttachmentsState>) =>
            atoms.set(attachmentsAtom, (state) => ({ ...state, ...change(state) })),
        [atoms, attachmentsAtom],
    );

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
        (given: readonly string[], skipped: number, failed: number) =>
            update((state) => {
                const room = Math.max(MAX_CHAT_PICTURES - state.pictures.length, 0);
                const taken = given.slice(0, room);
                return {
                    pictures: [...state.pictures, ...taken],
                    givenBack: state.givenBack && taken.length === 0,
                    status: capLine(skipped + given.length - taken.length, failed) ?? state.status,
                };
            }),
        [capLine, update],
    );

    const intake = useCallback(
        async (load: () => Promise<ScoresheetPhotoBatch>) => {
            const { pictures: held, generation } = atoms.get(attachmentsAtom);
            if (held.length >= MAX_CHAT_PICTURES) {
                update(() => ({ status: capLine(1, 0) }));
                return;
            }
            const started = atoms.get(conversationAtom).id;
            const current = () =>
                atoms.get(attachmentsAtom).generation === generation &&
                atoms.get(conversationAtom).id === started;
            // The status line belongs to the intakes running together: it starts empty with the
            // first of them, and each later result only adds what it has to say.
            update((state) => ({
                status: state.reading === 0 ? null : state.status,
                reading: state.reading + 1,
            }));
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
                if (!QUIET_INTAKE_ERRORS.has(code)) {
                    update(() => ({ status: errorMessages[code] }));
                }
            } finally {
                update((state) => ({ reading: state.reading - 1 }));
            }
        },
        [appendPictures, atoms, attachmentsAtom, capLine, conversationAtom, errorMessages, update],
    );

    const choose = useCallback(() => {
        void intake(() => tauri.coachChatChoosePictures(t("FilePicker.Images")));
    }, [intake, t]);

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

    const remove = useCallback(
        (index: number) =>
            // A paste or drop still in flight cannot bring a removed picture back.
            update((state) => ({
                generation: state.generation + 1,
                status: null,
                pictures: state.pictures.filter((_, i) => i !== index),
                givenBack: false,
            })),
        [update],
    );

    const clear = useCallback(
        () =>
            update((state) => ({
                generation: state.generation + 1,
                status: null,
                pictures: [],
                givenBack: false,
            })),
        [update],
    );

    // A waiting question given back takes the composer's place of the answer that ended: the
    // failed question's own pictures then stay out (they did not belong to the waiting one).
    const restore = useCallback(
        (given: readonly string[]) => {
            const handledAnswer = atoms.get(conversationAtom).messages.at(-1)?.id ?? null;
            update(({ givenBack, pictures: held }) => ({
                handledAnswer,
                givenBack: false,
                pictures: givenBack ? [] : held,
            }));
            appendPictures(given, 0, 0);
        },
        [appendPictures, atoms, conversationAtom, update],
    );

    // A failed question gives its pictures back to an empty composer, once per answer.
    useEffect(() => {
        const lastAnswer = messages.at(-1);
        const state = atoms.get(attachmentsAtom);
        if (!lastAnswer || lastAnswer.id === state.handledAnswer) return;
        const question = messages.at(-2);
        const kept =
            lastAnswer.role === "assistant" &&
            lastAnswer.state === "failed" &&
            question?.role === "user"
                ? (question.pictures ?? []).filter((picture) => picture !== null)
                : [];
        update(() => ({
            handledAnswer: lastAnswer.id,
            ...(kept.length > 0 && state.pictures.length === 0
                ? { pictures: kept, givenBack: true }
                : {}),
        }));
    }, [atoms, attachmentsAtom, messages, update]);

    return {
        pictures,
        busy: reading > 0,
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
