import { List, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { AiNoticeModal } from "@/components/panels/coach/AiNoticeModal";

/** Names what a ChessDB check sends, once, before the first request. */
export default function ChessDbNotice({
  onCancel,
  onAccept,
}: {
  onCancel: () => void;
  onAccept: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AiNoticeModal
      title={t("RepertoireCheck.Notice.Title")}
      body={
        <Stack gap="sm" data-testid="chessdb-notice">
          <Text size="sm">{t("RepertoireCheck.Notice.Intro")}</Text>
          <List size="sm" spacing={4}>
            <List.Item>{t("RepertoireCheck.Notice.Sent")}</List.Item>
            <List.Item>{t("RepertoireCheck.Notice.NotSent")}</List.Item>
            <List.Item>{t("RepertoireCheck.Notice.Public")}</List.Item>
          </List>
          <Text size="sm">{t("RepertoireCheck.Notice.Control")}</Text>
        </Stack>
      }
      acceptLabel={t("RepertoireCheck.Notice.Accept")}
      onCancel={onCancel}
      onAccept={onAccept}
    />
  );
}
