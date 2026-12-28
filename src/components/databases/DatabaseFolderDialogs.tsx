import { useTranslation } from "react-i18next";
import { databaseFolderDisplayName } from "@/components/library/databaseTree";
import { useScaledMaxWidth } from "@/hooks/useScaledMaxWidth";
import ConfirmModal from "../common/ConfirmModal";
import { COMPACT_DIALOG_WIDTH_EM, MoveDialog, NameDialog } from "../files/LibraryDialogs";
import type { DatabaseFolders } from "./useDatabaseFolders";

export function DatabaseFolderDialogs({ folders }: { folders: DatabaseFolders }) {
  const { t } = useTranslation();
  const compactDialog = useScaledMaxWidth(COMPACT_DIALOG_WIDTH_EM);
  const { nameAction, moveItem, deleteTarget } = folders;
  return (
    <>
      <NameDialog
        opened={nameAction !== null}
        fullScreen={compactDialog}
        onClose={folders.close}
        pending={folders.pending}
        title={
          nameAction?.kind === "rename"
            ? t("Library.Folders.Rename", { defaultValue: "Rename folder" })
            : t("Files.CreateFolder", { defaultValue: "Create folder" })
        }
        name={folders.name}
        onNameChange={folders.setName}
        error={folders.error}
        onSubmit={() => void folders.submitName()}
      />
      <MoveDialog
        opened={moveItem !== null}
        fullScreen={compactDialog}
        onClose={folders.close}
        title={
          moveItem?.kind === "folder"
            ? t("Library.Folders.MoveFolder", { defaultValue: "Move folder" })
            : t("Library.Folders.MoveDatabase", { defaultValue: "Move database" })
        }
        destinations={folders.destinations}
        value={folders.destination}
        onChange={folders.setDestination}
        pending={folders.pending}
        error={folders.error || undefined}
        onConfirm={() => void folders.confirmMove()}
      />
      {deleteTarget && (
        <ConfirmModal
          title={t("Library.Folders.Delete", { defaultValue: "Delete folder" })}
          description={t("Library.Folders.DeleteConfirm", {
            defaultValue: "Delete the empty folder {{name}}?",
            name: databaseFolderDisplayName(deleteTarget, t),
          })}
          confirmLabel={t("Common.Delete")}
          opened
          onClose={folders.close}
          onConfirm={folders.confirmDelete}
        />
      )}
    </>
  );
}
