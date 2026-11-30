import { useAtomValue } from "jotai";
import { useCallback, useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import { hasCommandModifier, keyMapAtom } from "@/state/keybinds";
import { isHotkeySuppressed } from "@/utils/keyboardOwnership";
import type { EditGameDataTarget } from "./EditGameDataModal";

/**
 * The "Edit game data" entry shared by every database game list: the dialog target, the
 * pencil/F2 opener that refuses linked games, and the configurable EDIT_GAME_DATA hotkey for
 * the list's selected game. `isActive` says whether this list is the one on screen, because
 * hidden keepMounted tabs keep their lists mounted.
 */
export function useEditGameData({
    file,
    selectedGame,
    isActive,
}: {
    file: DatabaseHandle;
    selectedGame: NormalizedGame | undefined;
    isActive: boolean;
}) {
    const [editTarget, setEditTarget] = useState<EditGameDataTarget | null>(null);
    const openEditModal = useCallback(
        (targetGame: NormalizedGame | undefined) => {
            if (!targetGame || targetGame.linked) return;
            setEditTarget({ file, gameId: targetGame.id });
        },
        [file],
    );
    const closeEditModal = useCallback(() => setEditTarget(null), []);

    const keyMap = useAtomValue(keyMapAtom);
    const editGameDataKeys = keyMap.EDIT_GAME_DATA.keys;
    const editKeysAreCommand = hasCommandModifier(editGameDataKeys);
    useHotkeys(
        editGameDataKeys,
        (event) => {
            if (event.repeat) return;
            openEditModal(selectedGame);
        },
        {
            enabled:
                isActive && Boolean(selectedGame) && !selectedGame?.linked && editTarget === null,
            enableOnFormTags: editKeysAreCommand,
            enableOnContentEditable: editKeysAreCommand,
            ignoreEventWhen: (event) => event.defaultPrevented || isHotkeySuppressed(event, null),
            preventDefault: true,
        },
        [editTarget, selectedGame, isActive, openEditModal],
    );

    return { editTarget, openEditModal, closeEditModal };
}
