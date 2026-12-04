import { useCallback, useEffect, useState } from "react";
import { readStoredPhoto, type StoredPhotoAnswer } from "@/state/scoresheetPhotos";

export type StoredPictureState = { status: "idle" } | { status: "loading" } | StoredPhotoAnswer;

const IDLE: StoredPictureState = { status: "idle" };
const LOADING: StoredPictureState = { status: "loading" };

/**
 * A lesson's stored picture, read through `readStoredPhoto` while `enabled` (the dialog while it
 * is open, a card once it is in view). The answer stays in this hook's state, so the shared cache
 * evicting it never reads it again; a changed id, `enabled` turning false or unmounting aborts the
 * read and drops the answer. `retry` reads again after `unreadable` or `failed`.
 */
export function useStoredPicture(
    pictureId: string | null,
    enabled: boolean,
): { state: StoredPictureState; retry: () => void } {
    const [state, setState] = useState<StoredPictureState>(IDLE);
    const [attempt, setAttempt] = useState(0);

    useEffect(() => {
        if (!pictureId || !enabled) {
            setState(IDLE);
            return;
        }
        const controller = new AbortController();
        setState(LOADING);
        readStoredPhoto(pictureId, controller.signal).then(
            (answer) => {
                if (!controller.signal.aborted) setState(answer);
            },
            // Only this hook's own abort rejects; its state belongs to the next read or is dropped.
            () => {},
        );
        return () => controller.abort();
    }, [pictureId, enabled, attempt]);

    const retry = useCallback(() => setAttempt((value) => value + 1), []);
    return { state, retry };
}
