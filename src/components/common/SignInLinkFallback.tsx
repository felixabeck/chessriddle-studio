import { Button, Group, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { useClipboardCopy } from "@/hooks/useClipboardCopy";

/**
 * Shown while a sign-in waits for the browser: the system browser may not have opened, so the user
 * can copy the sign-in link and open it by hand. The link is also printed, selectable, for when
 * the clipboard refuses it.
 */
export function SignInLinkFallback({ link }: { link: string }) {
  const { t } = useTranslation();
  const { copied, copy } = useClipboardCopy(t("Common.SignInLink.CopyFailed"));
  return (
    <Stack gap={4} miw={0}>
      <Group gap="xs" wrap="wrap">
        <Text size="sm">{t("Common.SignInLink.Hint")}</Text>
        <Button
          size="compact-sm"
          variant="default"
          color={copied ? "success" : undefined}
          onClick={() => void copy(link)}
        >
          {copied ? t("Common.Copied") : t("Common.SignInLink.Copy")}
        </Button>
      </Group>
      <Text size="xs" c="dimmed" className="wrap-anywhere" style={{ userSelect: "text" }}>
        {link}
      </Text>
    </Stack>
  );
}
