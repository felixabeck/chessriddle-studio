import { useAtomValue } from "jotai";
import { useCallback, useState } from "react";
import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import { useCommandShortcut } from "@/hooks/useCommandShortcut";
import { keyMapAtom } from "@/state/keybinds";
import type { EditGameDataTarget } from "./EditGameDataModal";

/**
 * The "Edit game data" entry shared by every database game list: the dialog target, the
 * pencil/F2 opener that refuses linked games, and the configurable EDIT_GAME_DATA hotkey for
 * the list's selected game. `isActive` says whether this list is the one on screen, because
 * hidden keepMounted tabs keep their lists mounted.
 */
export function useEditGameData({
    file,
    databaseTitle,
    selectedGame,
    isActive,
}: {
    file: DatabaseHandle;
    databaseTitle: string;
    selectedGame: NormalizedGame | undefined;
    isActive: boolean;
}) {
    const [editTarget, setEditTarget] = useState<EditGameDataTarget | null>(null);
    const openEditModal = useCallback(
        (targetGame: NormalizedGame | undefined) => {
            if (!targetGame || targetGame.linked) return;
            setEditTarget({ file, databaseTitle, gameId: targetGame.id });
        },
        [file, databaseTitle],
    );
    const closeEditModal = useCallback(() => setEditTarget(null), []);

    const editGameDataKeys = useAtomValue(keyMapAtom).EDIT_GAME_DATA.keys;
    useCommandShortcut(
        editGameDataKeys,
        () => openEditModal(selectedGame),
        isActive && Boolean(selectedGame) && !selectedGame?.linked && editTarget === null,
    );

    return { editTarget, openEditModal, closeEditModal };
}
