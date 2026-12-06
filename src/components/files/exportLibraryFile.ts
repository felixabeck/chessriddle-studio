import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import { runPgnExport } from "@/components/databases/databaseMutation";
import { tauri } from "@/platform/tauri";
import { firstBlockingTabOfFile } from "@/utils/fileGameWrite";
import type { Tab } from "@/utils/tabs";
import type { FileMetadata } from "./file";

/**
 * "Export to PGN" for a Library file: an identical copy of the file as saved on disk, written where
 * the user picks in the Save dialog, which suggests the file's name. An open tab with unsaved work
 * in the file refuses before the dialog, because the copy would not hold that work.
 */
export async function exportLibraryFile(args: {
    file: Pick<FileMetadata, "handle" | "name">;
    tabs: readonly Tab[];
    t: TFunction;
    setLoading: (loading: boolean) => void;
}): Promise<void> {
    const { file, t } = args;
    if (firstBlockingTabOfFile(args.tabs, file.handle)) {
        notifications.show({
            color: "danger",
            title: t("Common.Error"),
            message: t("Files.LineSection.UnsavedTab"),
        });
        return;
    }
    await runPgnExport({
        issueDestination: () => tauri.issuePgnExportDestination(file.name),
        write: (destination) => tauri.exportPgnFile(file.handle, destination),
        notifyTitle: t("Common.Error"),
        setLoading: args.setLoading,
    });
}
