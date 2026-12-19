import { CopyMinus, FileX } from "lucide-react";
import type { TFunction } from "i18next";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import ConfirmModal from "@/components/common/ConfirmModal";
import { MENU_ICON_SIZE, type LibraryMenuAction } from "./LibraryDetailHeader";

export type GameCleanup = "empty" | "duplicates";

/** The ⋯ menu entries that delete games in bulk, for a linked file and a database alike. */
export function gameCleanupActions({
  t,
  disabled,
  onDuplicates,
  onEmpty,
}: {
  t: TFunction;
  disabled?: boolean;
  onDuplicates: () => void;
  onEmpty: () => void;
}): LibraryMenuAction[] {
  return [
    {
      key: "duplicates",
      label: t("Databases.Settings.RemoveDup"),
      icon: <CopyMinus size={MENU_ICON_SIZE} aria-hidden />,
      disabled,
      opensDialog: true,
      onClick: onDuplicates,
    },
    {
      key: "empty",
      label: t("Databases.Settings.RemoveEmpty"),
      icon: <FileX size={MENU_ICON_SIZE} aria-hidden />,
      disabled,
      opensDialog: true,
      onClick: onEmpty,
    },
  ];
}

/** Asks before games are deleted in bulk. */
export function GameCleanupConfirm({
  kind,
  name,
  onClose,
  onConfirm,
}: {
  /** The cleanup asked about; none keeps the dialog closed. */
  kind: GameCleanup | null;
  name: string;
  onClose: () => void;
  onConfirm: (kind: GameCleanup) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  // The text stays what it was while the dialog fades out.
  const [shown, setShown] = useState<GameCleanup>("duplicates");
  if (kind && kind !== shown) setShown(kind);
  const title =
    shown === "empty" ? t("Databases.Settings.RemoveEmpty") : t("Databases.Settings.RemoveDup");
  return (
    <ConfirmModal
      opened={kind !== null}
      onClose={onClose}
      title={title}
      description={
        shown === "empty"
          ? t("Databases.RemoveEmpty.Confirm", { name })
          : t("Databases.RemoveDup.Confirm", { name })
      }
      confirmLabel={title}
      onConfirm={async () => {
        await onConfirm(shown);
      }}
    />
  );
}
