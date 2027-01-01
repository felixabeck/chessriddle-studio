import { wrappingButton } from "@/components/common/wrappingButton";
import { IconAction } from "@/components/common/IconAction";
import { Badge, Group, Text, type BadgeProps } from "@mantine/core";
import { FolderSymlink, Pencil, Trash2 } from "lucide-react";
import { createContext, useContext, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import classes from "./Library.module.css";

export { classes as libraryClasses };

export const libraryButtonProps = { color: "gold", styles: wrappingButton } as const;

// Library actions that delete stay quiet: the default variant with a foreground label, and red
// only in the border.
export const libraryDangerButtonProps = {
  ...libraryButtonProps,
  variant: "default",
  color: "danger",
  c: "var(--cf-foreground)",
} as const;

export function LibrarySectionHeading({
  children,
  count,
  icon,
}: {
  children: ReactNode;
  count: number;
  icon?: ReactNode;
}) {
  return (
    <Group
      component="h2"
      m={0}
      px="xs"
      pt="xs"
      pb="sm"
      justify="space-between"
      gap="xs"
      role="presentation"
    >
      <Group component="span" gap="xs" miw={0} wrap="nowrap">
        {icon && (
          <span className={classes.sectionIcon} aria-hidden>
            {icon}
          </span>
        )}
        <Text component="span" size="sm" fw={600} miw={0} style={{ overflowWrap: "anywhere" }}>
          {children}
        </Text>
      </Group>
      <Badge component="span" size="xs" color="gray">
        {count}
      </Badge>
    </Group>
  );
}

export function LibraryTypeBadge({
  children,
  size = "xs",
}: {
  children: ReactNode;
  size?: BadgeProps["size"];
}) {
  return (
    <Badge
      size={size}
      color="gold"
      maw="100%"
      styles={{
        root: { height: "auto" },
        label: {
          whiteSpace: "normal",
          overflowWrap: "anywhere",
          color: "var(--cf-foreground)",
        },
      }}
    >
      {children}
    </Badge>
  );
}

/** The column captions of the Databases section, aligned with `libraryClasses.databaseCard`. */
export function LibraryDatabaseColumns({
  name,
  games,
  storage,
  reference,
}: {
  name: string;
  games: string;
  storage: string;
  reference: string;
}) {
  return (
    <div
      className={`${classes.databaseColumns} ${classes.columnCaption}`}
      aria-hidden
      data-library-columns
    >
      <span>{name}</span>
      <span>{games}</span>
      <span>{storage}</span>
      <span>{reference}</span>
    </div>
  );
}

/**
 * Whether the Library row around a button holds the list's one tab stop. Tab reaches the buttons of
 * that row only, so it leaves a list of any length after one row; the arrow keys choose the row.
 */
export const LibraryRowTabStop = createContext(true);

/** The `tabIndex` of a button inside a Library row. */
export function useRowButtonTabIndex() {
  return useContext(LibraryRowTabStop) ? 0 : -1;
}

/** The pencil of a folder row, of files and of databases alike; its click stays on the icon. */
export function RenameFolderAction({ onRename }: { onRename: () => void }) {
  const { t } = useTranslation();
  const tabIndex = useRowButtonTabIndex();
  return (
    <IconAction
      tabIndex={tabIndex}
      label={t("Library.Folders.Rename", { defaultValue: "Rename folder" })}
      variant="subtle"
      size="sm"
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.stopPropagation();
        onRename();
      }}
    >
      <Pencil size={16} aria-hidden />
    </IconAction>
  );
}

/**
 * A Library row's delete and move icons, in this order, for file and database rows alike.
 * Each click stays on its icon, so it never also selects, opens or toggles the row.
 */
export function LibraryRowActions({
  onDelete,
  onMove,
}: {
  onDelete: () => void;
  /** Absent for a row that cannot move. */
  onMove?: () => void;
}) {
  const { t } = useTranslation();
  const tabIndex = useRowButtonTabIndex();
  return (
    <>
      <IconAction
        tabIndex={tabIndex}
        label={t("Common.Delete")}
        color="danger"
        className={classes.rowDelete}
        variant="subtle"
        size="sm"
        onClick={(event: MouseEvent<HTMLButtonElement>) => {
          event.stopPropagation();
          onDelete();
        }}
      >
        <Trash2 size={16} aria-hidden />
      </IconAction>
      {onMove && (
        <IconAction
          tabIndex={tabIndex}
          label={t("Files.Move")}
          variant="subtle"
          size="sm"
          onClick={(event: MouseEvent<HTMLButtonElement>) => {
            event.stopPropagation();
            onMove();
          }}
        >
          <FolderSymlink size={16} aria-hidden />
        </IconAction>
      )}
    </>
  );
}
