import { libraryButtonProps } from "@/components/library/presentation";
import { Button, Menu, Stack, Text } from "@mantine/core";
import { ChevronDown, FilePlus, FolderPlus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { FileWorkspace } from "./useFileWorkspace";

/**
 * The Library's create actions: a new file, and one New folder menu for both sections, so the
 * two kinds of folder sit side by side instead of at opposite ends of the row.
 */
export function FileWorkspaceCreation({
  files,
  onNewDatabaseFolder,
}: {
  files: FileWorkspace;
  /** Creates a folder at the root of the Databases section. */
  onNewDatabaseFolder: () => void;
}) {
  const { t } = useTranslation();
  // Each item opens a name dialog that focuses its field. The menu returns focus to its button
  // only when closed without a choice, or it would take the focus back from that field.
  const [returnFocus, setReturnFocus] = useState(true);
  const choose = (create: () => void) => {
    setReturnFocus(false);
    create();
  };
  return (
    <>
      <Button
        miw={0}
        {...libraryButtonProps}
        leftSection={<FilePlus size="1rem" aria-hidden />}
        disabled={!files.workspace}
        onClick={() => files.createFile()}
      >
        {t("Files.CreateFile", { defaultValue: "Create file" })}
      </Button>
      <Menu position="bottom-start" returnFocus={returnFocus} onOpen={() => setReturnFocus(true)}>
        <Menu.Target>
          <Button
            miw={0}
            {...libraryButtonProps}
            variant="default"
            leftSection={<FolderPlus size="1rem" aria-hidden />}
            rightSection={<ChevronDown size="1rem" aria-hidden />}
          >
            {t("Library.NewFolder", { defaultValue: "New folder" })}
          </Button>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item disabled={!files.workspace} onClick={() => choose(() => files.createFolder())}>
            {t("Library.NewFolder.InFiles", { defaultValue: "In Files" })}
          </Menu.Item>
          <Menu.Item onClick={() => choose(onNewDatabaseFolder)}>
            {t("Library.NewFolder.InDatabases", { defaultValue: "In Databases" })}
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    </>
  );
}

export function FileWorkspaceStatus({ files }: { files: FileWorkspace }) {
  const { t } = useTranslation();
  return (
    <Stack
      gap="xs"
      className="wrap-anywhere"
      role="region"
      aria-label={t("Files.Title")}
      data-library-source="files"
    >
      {!files.workspace ? (
        <Text c="dimmed">{t("Files.EmptyWorkspace")}</Text>
      ) : files.failure !== "silent" ? (
        <Text c="danger" role="alert" className="wrap-anywhere">
          {files.loadFailureMessage}
        </Text>
      ) : !files.data ? (
        <Text role="status">
          {t("Library.FilesLoading", { defaultValue: "Loading PGN files…" })}
        </Text>
      ) : null}
      {/* The folder is otherwise changed in Settings; here it is offered only as the way out. */}
      {(!files.workspace || files.failure !== "silent") && (
        <Button
          miw={0}
          {...libraryButtonProps}
          style={{ alignSelf: "flex-start" }}
          disabled={files.pickerPending}
          onClick={() => void files.chooseWorkspace()}
        >
          {t("Files.ChooseFolder", { defaultValue: "Choose folder" })}
        </Button>
      )}
      {files.actionError && !files.moveTarget && (
        <Text c="danger" role="alert">
          {files.actionError}
        </Text>
      )}
    </Stack>
  );
}
