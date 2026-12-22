import { Button, Group } from "@mantine/core";
import { ArrowLeft, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import IconAction from "@/components/common/IconAction";
import { useChapterReturn } from "./gameSwitchContext";

/** Above the moves after a transposition jump into another chapter: the way back to the one left. */
export function ChapterReturnBar() {
  const { t } = useTranslation();
  const chapterReturn = useChapterReturn();
  if (!chapterReturn) return null;
  const label = t("Repertoire.View.BackTo", { name: chapterReturn.name });
  return (
    <Group justify="space-between" gap="xs" wrap="nowrap" px="xs" py={4} data-chapter-return>
      <Button
        size="compact-sm"
        variant="subtle"
        miw={0}
        leftSection={<ArrowLeft size="0.875rem" />}
        data-tooltip={label}
        onClick={chapterReturn.goBack}
      >
        {label}
      </Button>
      <IconAction
        label={t("Common.Close")}
        size="sm"
        variant="subtle"
        onClick={chapterReturn.dismiss}
      >
        <X size="0.875rem" />
      </IconAction>
    </Group>
  );
}
