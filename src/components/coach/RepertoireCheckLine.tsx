import { Button, Group, Text } from "@mantine/core";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useTranslation } from "react-i18next";
import {
  repertoireCheckAtom,
  repertoireCheckProgressAtom,
  repertoireCheckResumeAtom,
} from "@/state/atoms/repertoireCheck";
import {
  isStoppedPhase,
  type RepertoireCheck,
  type RepertoireCheckProgress,
} from "@/state/repertoireCheck";

type Translate = ReturnType<typeof useTranslation>["t"];

/** What the check covers, by the file's name without its folders (`childPath`). */
function scopeName(t: Translate, { files }: RepertoireCheck["scope"]): string {
  if (files === null) return t("RepertoireCheck.AllFiles");
  if (files.length > 1) return t("RepertoireCheck.FileCount", { number: files.length });
  return files[0].split(" / ").at(-1) ?? files[0];
}

function countText(t: Translate, progress: RepertoireCheckProgress | null): string | null {
  return progress?.total == null
    ? null
    : t("RepertoireCheck.Positions", { done: progress.done, total: progress.total });
}

/** What the check does, or why it does not go on. */
function stateText(
  t: Translate,
  check: RepertoireCheck,
  progress: RepertoireCheckProgress | null,
): string {
  if (check.status === "finished") return t("RepertoireCheck.Finished");
  if (check.status === "paused") return t("RepertoireCheck.Paused");
  switch (progress?.phase) {
    case undefined:
      return t("RepertoireCheck.Starting");
    case "asking":
      return t("RepertoireCheck.Asking");
    case "limited":
      return t("RepertoireCheck.Limited");
    case "offline":
      return t("RepertoireCheck.Offline");
    case "serverError":
      return t("RepertoireCheck.ServerError");
    case "unreadableAnswers":
      return t("RepertoireCheck.UnreadableAnswers");
    case "storeFailed":
      return t("RepertoireCheck.StoreFailed");
    case "repertoireUnavailable":
      return t("RepertoireCheck.RepertoireUnavailable");
    case "startFailed":
      return t("RepertoireCheck.StartFailed");
    case "storeClosed":
      return t("RepertoireCheck.StoreClosed");
  }
}

/**
 * The ChessDB check in one line, while there is one: what it covers, how far it is, and Pause,
 * Resume and Stop. A finished check stays until it is dismissed and names what it could not tell.
 */
export function RepertoireCheckLine({ className }: { className?: string }) {
  const { t } = useTranslation();
  const [check, setCheck] = useAtom(repertoireCheckAtom);
  const shown = useAtomValue(repertoireCheckProgressAtom);
  const resume = useSetAtom(repertoireCheckResumeAtom);
  if (!check) return null;
  const progress = shown?.id === check.id ? shown : null;
  const finished = check.status === "finished";
  const stopped = check.status === "running" && progress !== null && isStoppedPhase(progress.phase);
  const canResume = check.status === "paused" || (stopped && progress.phase !== "storeClosed");
  const parts = [
    stateText(t, check, progress),
    countText(t, progress),
    finished && check.failed > 0 ? t("RepertoireCheck.Failed", { number: check.failed }) : null,
    finished && check.partial ? t("RepertoireCheck.Partial") : null,
  ].filter((part) => part !== null);

  return (
    <Group
      className={className}
      justify="space-between"
      gap="xs"
      wrap="wrap"
      px="sm"
      py={6}
      role="status"
      data-testid="repertoire-check-line"
    >
      <Text size="xs" className="wrap-anywhere" flex="1 1 12rem">
        <Text span inherit fw={600}>
          {t("RepertoireCheck.Title", { name: scopeName(t, check.scope) })}
        </Text>{" "}
        {parts.join(" · ")}
      </Text>
      <Group gap={6}>
        {check.status === "running" && !stopped && (
          <Button
            size="compact-xs"
            variant="default"
            onClick={() => setCheck({ ...check, status: "paused" })}
          >
            {t("Coach.Status.Pause")}
          </Button>
        )}
        {canResume && (
          <Button
            size="compact-xs"
            variant="default"
            onClick={() => {
              setCheck({ ...check, status: "running" });
              resume((count) => count + 1);
            }}
          >
            {t("Coach.Status.Resume")}
          </Button>
        )}
        <Button size="compact-xs" variant="default" onClick={() => setCheck(null)}>
          {finished ? t("RepertoireCheck.Dismiss") : t("Common.Stop")}
        </Button>
      </Group>
    </Group>
  );
}
