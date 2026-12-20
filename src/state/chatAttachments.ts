import { atom } from "jotai";

/**
 * The pictures of a question that is not sent yet, kept in window state like its text, so both
 * outlive the composer: it unmounts with every switch to another tab, page or dock mode. In
 * memory only, never in web storage.
 */
export type ChatAttachmentsState = {
    pictures: readonly string[];
    /** What the last intake could not take, or why it failed; `null` when nothing to say. */
    status: string | null;
    /** Pastes, choices and drops being read now. */
    reading: number;
    /** Raised by a removal and by a send: an intake started before applies nothing. */
    generation: number;
    /** The answer whose failure was looked at, so its question's pictures come back only once. */
    handledAnswer: string | null;
    /** The pictures are the ones a failed question gave back, none added or removed since. */
    givenBack: boolean;
};

/** One composer's attachments, empty at the start of the window. */
export const createChatAttachmentsAtom = () =>
    atom<ChatAttachmentsState>({
        pictures: [],
        status: null,
        reading: 0,
        generation: 0,
        handledAnswer: null,
        givenBack: false,
    });
