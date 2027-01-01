import { getDefaultZIndex, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useSetAtom } from "jotai";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { tauriSubscriptions } from "@/platform/tauri";
import { useTauriListener } from "@/platform/useTauriListener";
import { chessBaseGuideAtom, pendingDatabaseImportAtom } from "./chessBaseGuideState";

/**
 * The "Coming from ChessBase?" guide. It also listens for database files dropped on the window
 * (ChessBase and SCID): an importable one opens the Library's import dialog with the file filled in,
 * and a ChessBase format Studio cannot read opens this guide.
 */
export default function ChessBaseGuide() {
  const { t } = useTranslation();
  const [mode, setMode] = useAtom(chessBaseGuideAtom);
  const setPendingImport = useSetAtom(pendingDatabaseImportAtom);
  const navigate = useNavigate();
  useTauriListener(
    tauriSubscriptions.nativeDatabaseSelected,
    ({ payload }) => {
      switch (payload.kind) {
        case "import":
          // The Library's import dialog opens on Local with this file filled in.
          setPendingImport(payload.file);
          if (payload.skipped > 0) {
            notifications.show({
              color: "warning",
              message: t("DatabaseImport.DropSkipped", { count: payload.skipped }),
            });
          }
          void navigate({ to: "/library" });
          return;
        case "unsupported":
          setMode("selected");
          return;
        case "failed":
          notifyUnlessCancelled(t("Common.Error"), new Error(t("DatabaseImport.DropFailed")));
          return;
      }
    },
    {
      onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
    },
  );
  return (
    <AppModal
      opened={mode !== "closed"}
      onClose={() => setMode("closed")}
      title={t("ChessBaseGuide.Title")}
      size="lg"
      zIndex={getDefaultZIndex("modal") + 1}
      className="wrap-anywhere"
    >
      <Stack gap="md">
        {mode === "selected" && <Text fw={500}>{t("ChessBaseGuide.Selected")}</Text>}
        <Text>{t("ChessBaseGuide.Intro")}</Text>
        <Stack component="ol" gap="sm" m={0} pl="lg">
          <Text component="li">
            {t("ChessBaseGuide.Step1", {
              importDatabase: t("Library.AddDatabase"),
              local: t("Common.Local"),
            })}
          </Text>
          <Text component="li">{t("ChessBaseGuide.Step2")}</Text>
          <Text component="li">
            {t("ChessBaseGuide.Step3", { convert: t("Databases.Add.Convert") })}
          </Text>
        </Stack>
        <Text fw={600}>{t("ChessBaseGuide.Tips")}</Text>
        <Stack component="ul" gap="sm" m={0} pl="lg">
          <Text component="li">{t("ChessBaseGuide.Tip1")}</Text>
          <Text component="li">{t("ChessBaseGuide.Tip2")}</Text>
          <Text component="li">{t("ChessBaseGuide.Tip3")}</Text>
          <Text component="li">{t("ChessBaseGuide.Tip4")}</Text>
        </Stack>
      </Stack>
    </AppModal>
  );
}
