import { useTranslation } from "react-i18next";
import ConfirmModal from "../common/ConfirmModal";

/** Asks before a Library file or folder goes to the trash. */
export function MoveToTrashConfirm({
  name,
  onClose,
  onConfirm,
}: {
  name: string;
  onClose: () => void;
  onConfirm: () => Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <ConfirmModal
      title={t("Files.MoveToTrash", { defaultValue: "Move to trash" })}
      description={t("Files.MoveToTrashConfirm", {
        defaultValue: "Move {{name}} to trash?",
        name,
      })}
      opened
      onClose={onClose}
      irreversible={false}
      onConfirm={onConfirm}
    />
  );
}
