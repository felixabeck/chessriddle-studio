import { Button, Menu, Stack, TextInput } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileWorkspaceHandle, WriteStamp } from "@/bindings";
import AppModal from "@/components/common/AppModal";
import PointerContextMenu from "@/components/common/PointerContextMenu";
import { LINE_SECTION_MAX_LENGTH, normalizeLineSection } from "@/components/files/lineSection";
import { libraryButtonProps } from "@/components/library/presentation";
import { readFileGame, setFileGameSection } from "@/utils/files";
import { STALE_LINE, useLineTagWrite } from "./lineTagWrite";

/** A line's context menu, opened at a point: renaming it and, where editable, its section. */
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
};

type Mode = "menu" | "name" | "removing";

/** A line's context menu, and the section editing it leads to. */
export default function LineSectionEditor({
  file,
  target,
  onClose,
  onSaved,
  onRefresh,
  onRename,
}: {
  file: FileWorkspaceHandle;
  target: LineMenuTarget;
  onClose: () => void;
  /** Offered first in the menu: renames the line. */
  onRename?: () => void;
  onSaved: (index: number, section: string | undefined, written: WriteStamp) => void;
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

  if (mode === "menu") {
    return (
      <PointerContextMenu point={target} onClose={onClose} closeOnItemClick={false}>
        {onRename && <Menu.Item onClick={onRename}>{t("GameNameModal.RenameLine")}</Menu.Item>}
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
                setMode("removing");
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
  if (mode === "removing") return null;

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
