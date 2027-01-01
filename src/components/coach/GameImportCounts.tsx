import { List, Paper, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { failureSentence } from "@/components/files/notifyError";
import {
  type HistoryCounts,
  type HistoryReadError,
  MAX_LOOKED_AT_GAMES,
  MIN_COMMENT_CHARS,
} from "@/utils/coach/gameHistory";

/** The text of a game or listing that could not be read. */
export function formatHistoryReadError(
  t: ReturnType<typeof useTranslation>["t"],
  error: HistoryReadError,
): string {
  if (error.kind === "missing") return t("Databases.Game.NoLongerExists");
  if (error.kind === "notStorable") return t("Coach.GameImport.NotStorable");
  return failureSentence(error.error, t, "database") ?? "";
}

/** How many games were looked at and why games were left out (H1). */
export function ScanCounts({
  counts,
  lastError,
  framed = true,
}: {
  counts: HistoryCounts;
  lastError: HistoryReadError | null;
  /** `false` inside a panel that already frames it (the review's lists). */
  framed?: boolean;
}) {
  const { t } = useTranslation();
  const lines: { key: string; text: string }[] = [
    { key: "notOwn", text: t("Coach.GameImport.Left.NotOwn", { count: counts.notOwn }) },
    {
      key: "noComments",
      text: t("Coach.GameImport.Left.NoComments", {
        count: counts.noComments,
        min: MIN_COMMENT_CHARS,
      }),
    },
    { key: "hasNote", text: t("Coach.GameImport.Left.HasNote", { count: counts.hasNote }) },
    {
      key: "readBefore",
      text: t("Coach.GameImport.Left.ReadBefore", { count: counts.readBefore }),
    },
    { key: "sameMoves", text: t("Coach.GameImport.Left.SameMoves", { count: counts.sameMoves }) },
    { key: "tooLong", text: t("Coach.GameImport.Left.TooLong", { count: counts.tooLong }) },
    {
      key: "unreadable",
      // A game counted as not readable always leaves its reason as the last error.
      text: t("Coach.GameImport.Left.Unreadable", {
        count: counts.unreadable,
        error: lastError ? formatHistoryReadError(t, lastError) : "",
      }),
    },
  ].filter(({ key }) => counts[key as keyof HistoryCounts] > 0);
  const content = (
    <Stack gap={4}>
      <Text size="sm" data-testid="game-import-looked-at">
        {t("Coach.GameImport.LookedAt", { count: counts.lookedAt })}
        {counts.lookedAt >= MAX_LOOKED_AT_GAMES
          ? ` ${t("Coach.GameImport.LookLimit", { max: MAX_LOOKED_AT_GAMES })}`
          : ""}
      </Text>
      {lines.length > 0 && (
        <>
          <Text size="xs" c="dimmed">
            {t("Coach.GameImport.LeftOut")}
          </Text>
          <List size="sm" spacing={2}>
            {lines.map(({ key, text }) => (
              <List.Item key={key} data-testid={`game-import-left-${key}`}>
                {text}
              </List.Item>
            ))}
          </List>
        </>
      )}
    </Stack>
  );
  return framed ? (
    <Paper variant="inset" withBorder radius="md" p="sm" data-testid="game-import-counts">
      {content}
    </Paper>
  ) : (
    <div data-testid="game-import-counts">{content}</div>
  );
}
