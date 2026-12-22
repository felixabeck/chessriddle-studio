import { Button } from "@mantine/core";
import { useStore } from "jotai";
import { useTranslation } from "react-i18next";
import type { FileMetadata } from "@/components/files/file";
import { selectStripTab } from "@/state/stripTab";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { useOpeningsRun } from "./useOpeningsRun";

/** From a chapter's Practice panel: a timed run over every chapter of its repertoire. */
export default function TrainWholeRepertoire({
  tabId,
  file,
}: {
  tabId: string;
  file: FileMetadata;
}) {
  const { t } = useTranslation();
  const store = useStore();
  const run = useOpeningsRun({
    kind: "fromBoard",
    prepare: () => selectStripTab(store, tabId, "practice"),
  });
  return (
    <Button
      size="sm"
      variant="subtle"
      data-tooltip={run.hint}
      loading={run.preparing}
      onClick={() => void run.start([{ key: fileWorkspaceKey(file.handle), metadata: file }])}
      data-train-whole-repertoire
    >
      {t("Board.Practice.TrainWholeRepertoire")}
    </Button>
  );
}
