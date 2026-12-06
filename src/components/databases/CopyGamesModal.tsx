import { useTranslation } from "react-i18next";
import type { DatabaseHandle } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { DatabaseTargetList } from "./DatabaseTargetList";
import dropClasses from "./GameSelection.module.css";

/** Picks the database the selected games are copied to. */
export function CopyGamesModal({
  opened,
  source,
  count,
  onClose,
  onPick,
}: {
  opened: boolean;
  source: DatabaseHandle;
  count: number | null;
  onClose: () => void;
  onPick: (database: SuccessDatabaseInfo) => void;
}) {
  const { t } = useTranslation();
  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      title={
        count === null
          ? t("Databases.Selection.CopyAllTitle")
          : t("Databases.Selection.CopyTitle", { count })
      }
    >
      {opened && <DatabaseTargetList source={source} onPick={onPick} />}
    </AppModal>
  );
}

/** The databases a dragged selection can be dropped on, shown while the drag lasts. */
export function GamesDropPanel({
  source,
  count,
}: {
  source: DatabaseHandle;
  count: number | null;
}) {
  const { t } = useTranslation();
  return (
    <div className={dropClasses.dropPanel} data-games-drop-panel>
      <div className={dropClasses.dropTitle}>
        {count === null
          ? t("Databases.Selection.DropAllTitle")
          : t("Databases.Selection.DropTitle", { count })}
      </div>
      <DatabaseTargetList source={source} dropTargets />
    </div>
  );
}
