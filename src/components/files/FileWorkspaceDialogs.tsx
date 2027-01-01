import { fileEntryDisplayName } from "@/components/library/fileLabels";
import { useScaledMaxWidth } from "@/hooks/useScaledMaxWidth";
import { Box, Select } from "@mantine/core";
import { useTranslation } from "react-i18next";
import ConfirmModal from "../common/ConfirmModal";
import { RepertoireColorControl } from "../tabs/RepertoireColorControl";
import { FILE_TYPES, type FileType } from "./file";
import { COMPACT_DIALOG_WIDTH_EM, MoveDialog, NameDialog } from "./LibraryDialogs";
import { MoveToTrashConfirm } from "./MoveToTrashConfirm";
import type { FileWorkspace } from "./useFileWorkspace";

export function FileWorkspaceDialogs({ files }: { files: FileWorkspace }) {
  const { t } = useTranslation();
  const compactDialog = useScaledMaxWidth(COMPACT_DIALOG_WIDTH_EM);
  const fileTypeOptions = FILE_TYPES.map(({ value, translationKey }) => ({
    value,
    label: t(translationKey),
  }));
  const { deleteTarget, restoreTarget, purgeTarget } = files;
  return (
    <>
      <NameDialog
        opened={files.action !== null}
        fullScreen={compactDialog}
        onClose={files.closePresentation}
        pending={files.submitting}
        title={
          files.action === "edit"
            ? t("Files.EditMetadata")
            : files.action === "rename"
              ? t("Files.RenameFile", { defaultValue: "Rename file" })
              : files.action === "renameFolder"
                ? t("Library.Folders.Rename", { defaultValue: "Rename folder" })
                : files.action === "folder"
                  ? t("Files.CreateFolder", { defaultValue: "Create folder" })
                  : t("Files.CreateFile", { defaultValue: "Create file" })
        }
        inputRef={files.actionInputRef}
        name={files.name}
        onNameChange={files.setName}
        error={files.actionError}
        allowUnchangedBlank={files.action === "edit"}
        onSubmit={files.submitAction}
      >
        {files.action === "edit" && (
          <Select
            miw={0}
            required
            allowDeselect={false}
            label={t("Files.FileType")}
            value={files.fileType}
            onChange={(value) => {
              if (value) files.setFileType(value as FileType);
            }}
            data={fileTypeOptions}
          />
        )}
        {files.action === "edit" && files.fileType === "repertoire" && (
          <Box miw={0}>
            <RepertoireColorControl
              value={files.repertoireColor}
              onChange={files.chooseRepertoireColor}
              disabled={files.submitting}
            />
          </Box>
        )}
      </NameDialog>
      <MoveDialog
        opened={files.moveItem !== null}
        fullScreen={compactDialog}
        onClose={files.closePresentation}
        title={t("Files.MoveFile", { defaultValue: "Move file" })}
        destinations={files.moveDestinations}
        value={files.moveTarget}
        onChange={files.selectMoveDestination}
        pending={files.moving}
        error={files.actionError || undefined}
        onConfirm={files.confirmMove}
      />
      {deleteTarget && (
        <MoveToTrashConfirm
          name={fileEntryDisplayName(deleteTarget, t)}
          onClose={() => files.setDeleteTarget(null)}
          onConfirm={() => files.confirmTrash(deleteTarget)}
        />
      )}
      {restoreTarget && (
        <ConfirmModal
          title={t("Files.RestoreFile", { defaultValue: "Restore file" })}
          description={t("Files.RestoreConfirm", {
            defaultValue: "Restore {{name}}?",
            name: restoreTarget.name,
          })}
          confirmLabel={t("Files.Restore", { defaultValue: "Restore" })}
          opened
          onClose={() => files.setRestoreTarget(null)}
          irreversible={false}
          onConfirm={() => files.confirmRestore(restoreTarget)}
        />
      )}
      {purgeTarget && (
        <ConfirmModal
          title={t("Files.DeletePermanently", { defaultValue: "Delete permanently" })}
          description={t("Files.DeletePermanentlyConfirm", {
            defaultValue: "Permanently delete {{name}}?",
            name: purgeTarget.name,
          })}
          opened
          onClose={() => files.setPurgeTarget(null)}
          onConfirm={() => files.confirmPurge(purgeTarget)}
        />
      )}
      {files.emptyTarget && (
        <ConfirmModal
          title={t("Files.EmptyTrash", { defaultValue: "Empty trash" })}
          description={t("Files.EmptyTrashConfirm", {
            defaultValue: "Permanently delete every item in this collection's trash?",
          })}
          opened
          onClose={() => files.setEmptyTarget(false)}
          onConfirm={files.confirmEmptyTrash}
        />
      )}
    </>
  );
}
