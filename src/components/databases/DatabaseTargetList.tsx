import { Text, UnstyledButton } from "@mantine/core";
import { useAtomValue } from "jotai";
import { useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle } from "@/bindings";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import {
  databaseFolderDisplayName,
  databaseFolderKey,
  databaseTreeRows,
} from "@/components/library/databaseTree";
import {
  type DatabaseDropTarget,
  registerDatabaseDropTargets,
} from "@/components/library/dropTargets";
import { standaloneDatabases } from "@/components/library/libraryData";
import { databaseConversionStateAtom } from "@/state/atoms";
import {
  databaseHandleKey,
  type ManagedDatabaseInfo,
  sameDatabaseHandle,
  type SuccessDatabaseInfo,
} from "@/utils/db";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { databaseGameCopiesAtom } from "./copyGameToDatabase";
import classes from "./GameSelection.module.css";

type TargetDatabase = SuccessDatabaseInfo & Pick<ManagedDatabaseInfo, "parent">;

/**
 * The Library's databases that can take games copied from `source`: every readable database but
 * `source` and linked collection indexes, grouped under their folders (all shown open). A database
 * that is being converted or copied into is listed but cannot be picked. With `dropTargets`, the
 * rows are registered as drop targets of a drag for as long as the list is shown.
 */
export function DatabaseTargetList({
  source,
  onPick,
  dropTargets = false,
}: {
  source: DatabaseHandle;
  onPick?: (database: SuccessDatabaseInfo) => void;
  dropTargets?: boolean;
}) {
  const { t } = useTranslation();
  const { data, error } = useDatabaseList();
  const conversions = useAtomValue(databaseConversionStateAtom);
  const copying = useAtomValue(databaseGameCopiesAtom);
  const databases = standaloneDatabases(data?.databases ?? [], []).filter(
    (item): item is TargetDatabase =>
      item.type === "success" && !sameDatabaseHandle(item.file, source),
  );
  const folders = data?.folders ?? [];
  const busy = (item: TargetDatabase) =>
    copying.includes(databaseHandleKey(item.file)) ||
    conversions.some((entry) => sameDatabaseHandle(item.file, entry.targetDatabase));
  const rows = databaseTreeRows({
    folders,
    databases,
    unread: [] as { parent?: null }[],
    expanded: folders.map((folder) => databaseFolderKey(folder.handle)),
    filtering: false,
    foldersMatch: () => true,
    databaseMatches: () => true,
    unreadMatches: () => true,
  });
  const targets: DatabaseDropTarget[] = databases.map((item) => ({
    key: databaseHandleKey(item.file),
    database: item.file,
    title: item.title,
    eligible: !busy(item),
  }));
  useLayoutEffect(() => (dropTargets ? registerDatabaseDropTargets(targets) : undefined));

  const failure =
    data === undefined
      ? inlineFailureMessage(error, "database", t("Databases.LoadError.Title"))
      : undefined;
  if (failure) return <Text c="danger">{failure}</Text>;
  if (databases.length === 0)
    return <Text c="dimmed">{t("Databases.Selection.NoOtherDatabase")}</Text>;
  return (
    <div className={classes.targets}>
      {rows.map((row) =>
        row.kind === "folder" ? (
          <div
            key={databaseFolderKey(row.folder.handle)}
            className={classes.folder}
            style={{ paddingLeft: 8 + row.depth * 12 }}
          >
            {databaseFolderDisplayName(row.folder, t)}
          </div>
        ) : row.kind === "database" ? (
          <UnstyledButton
            key={databaseHandleKey(row.item.file)}
            className={classes.target}
            style={{ paddingLeft: 8 + row.depth * 12 }}
            disabled={busy(row.item)}
            data-database-drop={dropTargets ? databaseHandleKey(row.item.file) : undefined}
            onClick={() => onPick?.(row.item)}
          >
            {row.item.title}
          </UnstyledButton>
        ) : null,
      )}
    </div>
  );
}
