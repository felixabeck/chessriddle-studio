import { Button, Group, Stack, Text, Title } from "@mantine/core";
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Trans, useTranslation } from "react-i18next";
import { useClipboardCopy } from "@/hooks/useClipboardCopy";
import ExternalLink from "@/components/common/ExternalLink";
import LazyFeedbackModal from "@/components/feedback/LazyFeedbackModal";
import { runUnlessCancelled } from "@/components/files/notifyError";
import { REPOSITORY_URL } from "@/utils/product.json";
import { describeCrash } from "./crashReport";

const issueUrl = `${REPOSITORY_URL}/issues/new?assignees=&labels=bug&projects=&template=bug.yml`;

// Keep Mantine CopyButton's former default feedback duration.
const COPIED_FEEDBACK_MS = 1000;

export type CrashViewProps = {
  error: unknown;
  /** Where it crashed, for the feedback form: a route pattern or a tab type. */
  place: string;
  /** Draws only the crashed part again. Without it only Reload leads out. */
  onRetry?: () => void;
};

/** What the player sees in place of a page or a board tab that crashed while drawing. */
export default function CrashView({ error, place, onRetry }: CrashViewProps) {
  const { t } = useTranslation();
  const { copied, copy } = useClipboardCopy(t("Error.CopyFailed"), COPIED_FEEDBACK_MS);
  const navigate = useNavigate();
  const [feedbackOpened, setFeedbackOpened] = useState(false);
  const { message, stack } = describeCrash(error);

  return (
    <Stack p="md" mah="100%" className="wrap-anywhere" style={{ overflowY: "auto" }}>
      <Title>{t("Error.Title")}</Title>
      <Text>
        <b>{t("Error.Unexpected")}:</b> {message}
      </Text>
      <Group>
        {onRetry && <Button onClick={onRetry}>{t("Common.Retry")}</Button>}
        <Button variant={onRetry ? "default" : undefined} onClick={() => setFeedbackOpened(true)}>
          {t("Menu.Help.SendFeedback")}
        </Button>
        {stack && (
          <Button variant="default" onClick={() => void copy(stack)}>
            {copied ? t("Common.Copied") : t("Error.CopyStackTrace")}
          </Button>
        )}
        <Button
          variant="default"
          onClick={() => {
            void runUnlessCancelled(t("Common.Error"), async () => {
              await navigate({ to: "/" });
              window.location.reload();
            });
          }}
        >
          {t("Menu.View.Reload")}
        </Button>
      </Group>

      <Text>
        <Trans
          i18nKey="Error.ReportIssue"
          components={{
            github: <ExternalLink href={issueUrl} underline="always" />,
          }}
        />
      </Text>
      <LazyFeedbackModal
        opened={feedbackOpened}
        onClose={() => setFeedbackOpened(false)}
        initialMessage={`${t("Error.Unexpected")}: ${message}\n${place}`}
      />
    </Stack>
  );
}
