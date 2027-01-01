import {
  libraryButtonProps,
  libraryClasses,
  LibraryRowActions,
  useRowButtonTabIndex,
} from "@/components/library/presentation";
import { Box, Button, Group, Loader, Stack, Text } from "@mantine/core";
import { Star } from "lucide-react";
import { DatabaseIcon } from "@/components/common/iconCatalog";
import { IconAction } from "@/components/common/IconAction";
import { useTranslation } from "react-i18next";
import { databaseHandleKey, sameDatabaseHandle } from "@/utils/db";
import { databaseDisplayName } from "./databaseLookup";
import { formatBytes, formatNumber } from "@/utils/format";
import GenericCard from "../common/GenericCard";
import type { DatabaseLibrary } from "./useDatabaseLibrary";

export function DatabaseLibraryUnreadRow({ item }: { item: DatabaseLibrary["unread"][number] }) {
  return (
    <Stack gap={4} miw={0} className={libraryClasses.unreadDatabase}>
      <Text fw={500} fz="sm" className="wrap-anywhere">
        {item.filename}
      </Text>
      <Text c="danger" size="sm" className="wrap-anywhere">
        {item.error}
      </Text>
    </Stack>
  );
}

export function DatabaseLibraryRow({
  library,
  item,
  onMove,
}: {
  library: DatabaseLibrary;
  item: NonNullable<DatabaseLibrary["databases"]>[number];
  /** Moves this database to another folder of the Databases tree; absent when it cannot move. */
  onMove?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const tabIndex = useRowButtonTabIndex();
  const key = databaseHandleKey(item.file);
  const isReference = sameDatabaseHandle(library.referenceDatabase, item.file);
  const transient = item.type === "error" && !!item.transient;
  // The same icons as a file row. The delete confirmation acts on the selected database,
  // so the icon selects its own row first.
  const rowActions = (
    <Group gap={4} wrap="nowrap">
      <LibraryRowActions
        onDelete={() => {
          library.setSelected(key);
          library.requestDelete();
        }}
        onMove={onMove}
      />
    </Group>
  );
  return (
    <GenericCard
      tabIndex={-1}
      id={key}
      isSelected={sameDatabaseHandle(library.selectedDatabase?.file, item.file)}
      setSelected={library.setSelected}
      error={item.type === "error" && !item.transient ? item.error : ""}
      orientation="horizontal"
      className={libraryClasses.databaseCard}
      // Dragged to move the database into a folder of the Databases tree.
      dragSurface
      onDoubleClick={() => {
        if (item.type === "error") return;
        library.openDatabase(item);
      }}
      Header={
        <div className={libraryClasses.databaseMain}>
          <div className={libraryClasses.databaseName}>
            <span className={libraryClasses.databaseIcon} aria-hidden>
              <DatabaseIcon size="1.125rem" />
            </span>
            <Box miw={0}>
              <Text fw={600} fz="sm" className="wrap-anywhere">
                {item.type === "error" && !item.transient ? item.error : databaseDisplayName(item)}
              </Text>
              {!(item.type === "error" && item.transient) && (
                <Text size="xs" c="dimmed" className="wrap-anywhere">
                  {item.type === "error" ? item.filename : item.description}
                </Text>
              )}
            </Box>
          </div>
          {item.type === "error" && item.transient ? (
            <Group gap="xs" role="status" miw={0} style={{ gridColumn: "2 / -1" }}>
              <Loader size="xs" />
              <Text size="sm" className="wrap-anywhere" miw={0}>
                {item.transient === "upgrading"
                  ? t("Databases.Upgrading.Label")
                  : t("Databases.Busy.Label")}
              </Text>
            </Group>
          ) : (
            <>
              <div className={libraryClasses.databaseStat}>
                <span className={libraryClasses.statLabel}>{t("Databases.Card.Games")}</span>
                <Text fz="sm" fw={600}>
                  {item.type === "success" ? formatNumber(item.game_count, i18n.language) : "???"}
                </Text>
              </div>
              <div className={libraryClasses.databaseStat}>
                <span className={libraryClasses.statLabel}>{t("Databases.Card.Storage")}</span>
                <Text fz="sm" c="dimmed">
                  {item.type === "success"
                    ? formatBytes(item.storage_size ?? 0, i18n.language)
                    : "???"}
                </Text>
              </div>
            </>
          )}
        </div>
      }
      footer={
        transient ? undefined : (
          <Group justify="space-between" gap="xs" wrap="wrap">
            {item.type === "success" && (
              <IconAction
                tabIndex={tabIndex}
                label={t("Databases.Settings.ReferenceDatabase")}
                pressed={isReference}
                variant="subtle"
                color={isReference ? "gold" : "gray"}
                size="sm"
                onClick={() => library.changeReferenceDatabase(item.file)}
              >
                <Star size={16} fill={isReference ? "currentColor" : "none"} aria-hidden />
              </IconAction>
            )}
            {/* On a narrow card the icons wrap below the button rather than squeeze it. */}
            <Group gap={4} wrap="wrap" justify="flex-end" ml="auto" miw={0}>
              {item.type === "success" && (
                <Button
                  tabIndex={tabIndex}
                  variant="default"
                  miw={0}
                  flex="1 1 auto"
                  {...libraryButtonProps}
                  px="xs"
                  onClick={() => library.openDatabase(item)}
                >
                  {t("Databases.OpenDatabase", { defaultValue: "Open database" })}
                </Button>
              )}
              {rowActions}
            </Group>
          </Group>
        )
      }
    />
  );
}
