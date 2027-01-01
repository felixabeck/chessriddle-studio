import { useSetAtom } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled, runUnlessCancelled } from "@/components/files/notifyError";
import { tauri } from "@/platform/tauri";
import { enginesAtom } from "@/state/atoms";
import type { Engine } from "@/utils/engines";
import { EngineAttachmentDraft } from "./engineAttachments";

/** Files picked for one engine: owned here until the engine's record is saved with them. */
export function useEngineAttachments<T extends Engine>(engine: T) {
    const { t } = useTranslation();
    const errorTitle = t("Common.Error");
    const setEngines = useSetAtom(enginesAtom);
    const { id: targetId, type: targetType } = engine;
    const attachmentDraft = useRef(new EngineAttachmentDraft());
    useEffect(() => {
        const draft = new EngineAttachmentDraft();
        attachmentDraft.current = draft;
        return () => {
            void draft.close().catch((error) => notifyUnlessCancelled(errorTitle, error));
        };
    }, [errorTitle, targetId]);

    const saveAttachment = useCallback(
        async (
            draft: EngineAttachmentDraft,
            update: (current: T) => T,
            isDraftCurrent: () => boolean,
        ) => {
            const submittedAttachments = draft.submission();
            let applied = false;
            const receipt = await setEngines((prev) =>
                prev.map((item) => {
                    if (item.id !== targetId || item.type !== targetType || !isDraftCurrent())
                        return item;
                    applied = true;
                    return update(item as T);
                }),
            );
            if (!applied) return false;
            await draft.adopt(receipt, submittedAttachments);
            return true;
        },
        [setEngines, targetId, targetType],
    );

    function changeImage() {
        void runUnlessCancelled(errorTitle, async () => {
            const draft = attachmentDraft.current;
            return draft.issue(
                "image",
                () => tauri.issueEngineImage(t("FilePicker.Images")),
                (accepted, isCurrent) =>
                    saveAttachment(
                        draft,
                        (current) => ({ ...current, imageHandle: accepted }),
                        isCurrent,
                    ),
            );
        });
    }

    return { attachmentDraft, saveAttachment, changeImage };
}
