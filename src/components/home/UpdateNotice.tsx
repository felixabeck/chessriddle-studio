import { Alert, Button, Group, Loader, Progress, Stack, Text } from "@mantine/core";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { appUpdateAtom } from "@/state/appUpdate";

/** The update the player accepted: its download, the Restart now button, or what went wrong. */
export function UpdateNotice() {
  const { t } = useTranslation(undefined, { useSuspense: false });
  const update = useAtomValue(appUpdateAtom);
  if (!update) return null;
  const { phase, version } = update;

  const title = {
    downloading: t("Updater.Downloading", { version }),
    installing: t("Updater.Installing", { version }),
    ready: t("Updater.Ready", { version }),
    restarting: t("Updater.Restarting"),
    restartFailed: t("Updater.Installed"),
    failed: t("Updater.InstallFailed"),
  }[phase];

  let message: string | null = null;
  if (phase === "ready") {
    if (update.heldBack) message = t("Updater.SaveFirst");
    else if (update.installed) message = t("Updater.ReadyInstalled");
    else message = t("Updater.ReadyToInstall");
  } else if (phase === "restartFailed") {
    message = t("Updater.RestartToApply", { version });
  } else if (phase === "failed") {
    message = update.message;
  }

  const percent = phase === "downloading" ? update.percent : null;
  const working = phase === "downloading" || phase === "installing" || phase === "restarting";
  const heldBack = phase === "ready" && update.heldBack;

  return (
    <Alert
      variant="outline"
      bg="var(--mantine-color-body)"
      color={phase === "failed" ? "danger" : heldBack ? "warning" : undefined}
      title={title}
      role={phase === "failed" ? "alert" : "status"}
      style={{
        // Placed by FixedNoticeStack; shrink with it and scroll its own content.
        minHeight: 0,
        overflowY: "auto",
        overflowWrap: "anywhere",
      }}
    >
      <Stack gap="sm">
        {working && percent === null && <Loader size="sm" type="dots" aria-hidden />}
        {percent !== null && (
          <Group gap="sm" wrap="nowrap">
            <Progress flex={1} value={percent} size="sm" aria-label={title} />
            {/* The bar carries the value for screen readers. */}
            <Text size="sm" aria-hidden>
              {percent}%
            </Text>
          </Group>
        )}
        {message && <Text size="sm">{message}</Text>}
        {!working && (
          <Group gap="sm" justify="flex-end">
            <Button variant="default" onClick={update.dismiss}>
              {phase === "ready" ? t("Updater.Later") : t("Updater.CloseNotice")}
            </Button>
            {phase === "ready" && (
              <Button onClick={update.restart}>{t("Updater.RestartNow")}</Button>
            )}
          </Group>
        )}
      </Stack>
    </Alert>
  );
}
