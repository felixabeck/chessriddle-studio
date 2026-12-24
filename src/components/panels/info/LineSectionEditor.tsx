import { Button, Menu, Stack, TextInput } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileWorkspaceHandle, WriteStamp } from "@/bindings";
import AppModal from "@/components/common/AppModal";
import PointerContextMenu from "@/components/common/PointerContextMenu";
import { LINE_SECTION_MAX_LENGTH, normalizeLineSection } from "@/components/files/lineSection";
import type { ChapterScope } from "@/components/panels/practice/trainingScope";
import { libraryButtonProps } from "@/components/library/presentation";
import { readFileGame, setFileGameSection, setFileTrainingPaused } from "@/utils/files";
import { STALE_LINE, UNREAD_LINE, useLineTagWrite } from "./lineTagWrite";

/**
 * A line's context menu, opened at a point: renaming it, training it or the section it starts, where
 * editable its section, and in a repertoire's list its training pause.
 */
export type LineMenuTarget = {
  index: number;
  section: string | undefined;
  stamp: string;
  revision: string;
  x: number;
  y: number;
  /** Starts at the section's name dialog, for a gesture that already chose what to do. */
  nameFirst: boolean;
  /** The menu offers the section items; false where the list shows no sections. */
  sections: boolean;
  /** The chapter's training pause, offered in a repertoire's list; absent elsewhere. */
  trainingPaused?: boolean;
};

/** `writing`: a write chosen in the menu runs without a dialog, and the menu is gone. */
type Mode = "menu" | "name" | "writing";

/** A line's context menu, and the section editing or training pause it leads to. */
export default function LineSectionEditor({
  file,
  target,
  onClose,
  onSaved,
  onRefresh,
  onRename,
  onTrain,
  onTrainingSaved,
}: {
  file: FileWorkspaceHandle;
  target: LineMenuTarget;
  onClose: () => void;
  /** Offered first in the menu: renames the line. */
  onRename?: () => void;
  /** Trains the chapter, or the named section it starts. */
  onTrain?: (kind: ChapterScope["kind"]) => void;
  onSaved: (index: number, section: string | undefined, written: WriteStamp) => void;
  /** The chapter's training was paused or resumed. */
  onTrainingSaved?: (index: number, paused: boolean, written: WriteStamp) => void;
  /** The list no longer matches the file. */
  onRefresh: () => void;
}) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>(target.nameFirst ? "name" : "menu");
  const [name, setName] = useState(target.section ?? "");
  const { pending, write } = useLineTagWrite(file, target.index, { onClose, onRefresh });

  function save(section: string | null) {
    return write(
      async () => {
        const game = await readFileGame(file, target.index);
        if (!game.present || game.omission) return STALE_LINE;
        // Identical lines share a stamp, so the write also pins the revision the list was read at.
        return setFileGameSection(file, target.index, section, target.stamp, target.revision);
      },
      (written) =>
        onSaved(
          target.index,
          section === null ? undefined : normalizeLineSection(section),
          written,
        ),
    );
  }

  function savePause(paused: boolean) {
    return write(
      async () => {
        const game = await readFileGame(file, target.index);
        if (!game.present || game.omission) return STALE_LINE;
        // The stamp pins this chapter, the revision the list it was read in.
        const written = await setFileTrainingPaused(
          file,
          target.revision,
          [{ n: target.index, stamp: target.stamp }],
          paused,
        );
        const stamp = written.stamps?.[target.index];
        return written.revision && stamp ? { stamp, revision: written.revision } : UNREAD_LINE;
      },
      (written) => onTrainingSaved?.(target.index, paused, written),
    );
  }

  if (mode === "menu") {
    return (
      <PointerContextMenu point={target} onClose={onClose} closeOnItemClick={false}>
        {onRename && <Menu.Item onClick={onRename}>{t("GameNameModal.RenameLine")}</Menu.Item>}
        {onTrain && (
          <Menu.Item onClick={() => onTrain("chapter")}>{t("Files.Folder.Train")}</Menu.Item>
        )}
        {onTrain && target.section && (
          <Menu.Item onClick={() => onTrain("section")}>
            {t("Files.LineSection.Train", { defaultValue: "Train section" })}
          </Menu.Item>
        )}
        {target.trainingPaused !== undefined && (
          <Menu.Item
            onClick={() => {
              setMode("writing");
              void savePause(!target.trainingPaused);
            }}
          >
            {target.trainingPaused
              ? t("Files.TrainingPause.Resume", { defaultValue: "Resume training" })
              : t("Files.TrainingPause.Pause", { defaultValue: "Pause training" })}
          </Menu.Item>
        )}
        {!target.sections ? null : target.section === undefined ? (
          <Menu.Item onClick={() => setMode("name")}>
            {t("Files.LineSection.Start", { defaultValue: "Start section here" })}
          </Menu.Item>
        ) : (
          <>
            <Menu.Item onClick={() => setMode("name")}>
              {t("Files.LineSection.Rename", { defaultValue: "Rename section" })}
            </Menu.Item>
            <Menu.Item
              onClick={() => {
                setMode("writing");
                void save(null);
              }}
            >
              {t("Files.LineSection.Remove", { defaultValue: "Remove section" })}
            </Menu.Item>
          </>
        )}
      </PointerContextMenu>
    );
  }
  if (mode === "writing") return null;

  return (
    <AppModal
      opened
      pending={pending}
      onClose={onClose}
      title={t("Files.LineSection.Title", { defaultValue: "Section" })}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void save(name);
        }}
      >
        <Stack miw={0}>
          <TextInput
            miw={0}
            autoFocus
            data-autofocus
            label={t("Common.Name", { defaultValue: "Name" })}
            description={t("Files.LineSection.NameHint", {
              defaultValue: "Leave empty for a gap.",
            })}
            maxLength={LINE_SECTION_MAX_LENGTH}
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <Button miw={0} {...libraryButtonProps} type="submit" disabled={pending}>
            {t("Common.Save", { defaultValue: "Save" })}
          </Button>
        </Stack>
      </form>
    </AppModal>
  );
}
