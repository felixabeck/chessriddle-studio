import { Alert, Badge, Button, Card, Group, Stack, Text, Title } from "@mantine/core";
import { AlertCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { openControlProps } from "@/utils/openGesture";
import type { ReviewedGameSummaryDocument } from "@/utils/coach/reviewDocuments";
import { formatDecimal } from "@/utils/format";
import { MISTAKE_KINDS, type MistakeKind } from "@/utils/gameReview";
import classes from "./CoachPage.module.css";
import { formatCoachMistakeKind, formatReviewTimeClass } from "./coachPageState";

export interface ReviewedGameListItem {
  sourceId: string;
  contentId: string;
  rowNumberHint: number;
  summary: ReviewedGameSummaryDocument;
}

interface ReviewedGamesCardProps {
  games: readonly ReviewedGameListItem[];
  loading: boolean;
  error: string | null;
  openingKey: string | null;
  onRetry: () => void;
  /** `background`: in a tab behind the shown one. */
  onOpenGame: (item: ReviewedGameListItem, background: boolean) => void;
}

const ALL_MISTAKE_KINDS: readonly (MistakeKind | "other")[] = [...MISTAKE_KINDS, "other"];

export function ReviewedGamesCard({
  games,
  loading,
  error,
  openingKey,
  onRetry,
  onOpenGame,
}: ReviewedGamesCardProps) {
  const { t, i18n } = useTranslation();

  return (
    <Card
      withBorder
      radius="lg"
      p="md"
      className={`${classes.card} wrap-anywhere`}
      data-testid="coach-reviewed-games-card"
    >
      <Stack gap="md">
        <div className={classes.sectionHeading}>
          <Title order={2} size="h4">
            {t("Coach.Games.Title")}
          </Title>
        </div>

        {error ? (
          <Alert color="danger" variant="light" icon={<AlertCircle size="1rem" />}>
            <Group justify="space-between" gap="sm" wrap="wrap">
              <Text size="sm">{t("Coach.Games.LoadFailed")}</Text>
              <Button size="xs" variant="default" onClick={onRetry}>
                {t("Common.Retry")}
              </Button>
            </Group>
          </Alert>
        ) : loading && games.length === 0 ? (
          <Text size="sm" c="dimmed">
            {t("Coach.Games.Loading")}
          </Text>
        ) : games.length === 0 ? (
          <Text size="sm" c="dimmed" data-testid="coach-reviewed-games-empty">
            {t("Coach.Games.Empty")}
          </Text>
        ) : (
          <Stack gap="xs" data-testid="coach-reviewed-games-list">
            {games.map((item) => {
              const rowKey = `${item.sourceId}:${item.contentId}`;
              const { summary } = item;
              const activeMistakeKinds = ALL_MISTAKE_KINDS.filter(
                (kind) => summary.mistakesByKind[kind] > 0,
              );

              return (
                <button
                  key={rowKey}
                  type="button"
                  className={classes.gameRow}
                  disabled={openingKey !== null}
                  {...openControlProps(
                    () => onOpenGame(item, false),
                    () => onOpenGame(item, true),
                  )}
                  data-testid="coach-reviewed-game-row"
                >
                  <div className={classes.gameRowTop}>
                    <Text size="sm" fw={500} className="wrap-anywhere">
                      {`${summary.white} – ${summary.black}`}
                    </Text>
                    <Group gap="xs" wrap="wrap">
                      <Text size="xs" c="dimmed" className={classes.tabular}>
                        {summary.date ?? "—"}
                      </Text>
                      <Badge size="xs" variant="default" className={classes.tabular}>
                        {summary.result}
                      </Badge>
                      {summary.timeClass && (
                        <Badge size="xs" variant="default">
                          {formatReviewTimeClass(t, summary.timeClass)}
                        </Badge>
                      )}
                    </Group>
                  </div>
                  <div className={classes.gameRowMeta}>
                    {summary.accuracy !== null && (
                      <Text size="xs" c="dimmed" className={classes.tabular}>
                        {t("Coach.Games.AccuracyValue", {
                          value: formatDecimal(summary.accuracy, i18n.language),
                        })}
                      </Text>
                    )}
                    {activeMistakeKinds.map((kind) => (
                      <Badge key={kind} size="xs" variant="default">
                        {`${formatCoachMistakeKind(t, kind)} (${summary.mistakesByKind[kind]})`}
                      </Badge>
                    ))}
                  </div>
                </button>
              );
            })}
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
