import { useEffect, useEffectEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileWorkspaceHandle, GameNamesEdit, WriteStamp } from "@/bindings";
import GameNameModal from "@/components/boards/GameNameModal";
import { normalizeGameName } from "@/components/boards/gameNames";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { parsePGN } from "@/utils/chess";
import type { FileGameSnapshot } from "@/utils/fileGameWrite";
import { readFileGame, setFileGameNames } from "@/utils/files";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { GameHeaders } from "@/utils/treeReducer";
import { useLineTagWrite } from "./lineTagWrite";

type NameKey = "white" | "black" | "event";

/** The names a rename writes, as the file will hold them: only those that changed. */
function changedNames(before: GameHeaders, after: GameHeaders) {
  const changed = (key: NameKey) =>
    after[key] === before[key] ? null : normalizeGameName(after[key]);
  const edit: GameNamesEdit = {
    white: changed("white"),
    black: changed("black"),
    event: changed("event"),
  };
  const written = { ...after };
  for (const key of ["white", "black", "event"] as const) {
    const value = edit[key];
    if (value !== null) written[key] = value || "?";
  }
  return { edit, written };
}

/**
 * Renames a repertoire chapter from its list, without opening it: the same dialog as renaming
 * from the board, prefilled from the chapter as the file holds it now and written to its tags only.
 */
export default function LineRenameModal({
  file,
  target,
  onClose,
  onSaved,
  onRefresh,
}: {
  file: FileWorkspaceHandle;
  target: FileGameSnapshot;
  onClose: () => void;
  onSaved: (index: number, headers: GameHeaders, written: WriteStamp) => void;
  /** The list no longer matches the file. */
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const [headers, setHeaders] = useState<GameHeaders | null>(null);
  const { pending, write, showStale } = useLineTagWrite(file, target.index, {
    onClose,
    onRefresh,
  });

  const read = useEffectEvent(async (signal: AbortSignal) => {
    try {
      const game = await readFileGame(file, target.index, signal);
      if (signal.aborted) return;
      // The write pins this stamp and revision, so a dialog opened past them could never save.
      if (
        !game.present ||
        game.omission ||
        game.stamp !== target.stamp ||
        game.revision !== target.revision
      ) {
        showStale();
        onClose();
        return;
      }
      const parsed = await parsePGN(game.pgn, undefined, { signal });
      if (!signal.aborted) setHeaders(parsed.headers);
    } catch (error) {
      if (signal.aborted) return;
      notifyUnlessCancelled(t("Common.Error"), error);
      onClose();
    }
  });
  // One read per opened chapter: a relisted file is a new handle object for the same file.
  const fileKey = fileWorkspaceKey(file);
  useEffect(() => {
    const controller = new AbortController();
    void read(controller.signal);
    return () => controller.abort();
  }, [fileKey, target.index, target.stamp, target.revision]);

  function save(before: GameHeaders, after: GameHeaders) {
    const { edit, written } = changedNames(before, after);
    if (edit.white === null && edit.black === null && edit.event === null) {
      onClose();
      return;
    }
    void write(
      () => setFileGameNames(file, target.index, edit, target.stamp, target.revision),
      (stamp) => onSaved(target.index, written, stamp),
    );
  }

  if (!headers) return null;
  return (
    <GameNameModal
      opened
      pending={pending}
      onClose={onClose}
      headers={headers}
      repertoire
      title={t("GameNameModal.RenameLine")}
      confirmLabel={t("Files.Rename")}
      onConfirm={(after) => save(headers, after)}
    />
  );
}
