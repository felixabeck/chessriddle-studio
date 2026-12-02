import { Button, Group, Stack, Text } from "@mantine/core";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";

/**
 * First-use disclosure dialog shown before sending the first question to a connection. A text
 * body is one paragraph; a notice with sections passes its own content and a wider `size`.
 */
export function AiNoticeModal({
  title,
  body,
  size,
  acceptLabel,
  onCancel,
  onAccept,
}: {
  title: string;
  body: string | ReactNode;
  /** The dialog's width; absent keeps the default size. */
  size?: "lg";
  acceptLabel: string;
  onCancel: () => void;
  onAccept: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AppModal opened onClose={onCancel} title={title} size={size}>
      <Stack>
        {typeof body === "string" ? <Text>{body}</Text> : body}
        <Group justify="right">
          <Button variant="default" onClick={onCancel}>
            {t("Common.Cancel")}
          </Button>
          <Button onClick={onAccept}>{acceptLabel}</Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
