import { Button, Group, Paper, SimpleGrid, Stack, Text, ThemeIcon, Tooltip } from "@mantine/core";
import { Check } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { Card } from "ts-fsrs";
import { formatDecimal, formatReviewInterval } from "@/utils/format";
import { getNextReviewTimes } from "@/components/files/opening";

export function QualityRatingPanel({
  onRate,
  card,
  timeTaken,
  weight,
  heading,
  pending = false,
}: {
  onRate: (grade: 1 | 2 | 3 | 4) => void;
  card?: Card;
  timeTaken?: number;
  weight?: number;
  /** Replaces the "Correct!" line where the answer is not judged (lesson training). */
  heading?: ReactNode;
  /** A rating is being saved: the buttons wait. */
  pending?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const reviewTimes = card ? getNextReviewTimes(card, weight) : null;
  const now = Date.now();

  return (
    <Paper p="sm" withBorder>
      <Stack gap="sm" align="center">
        {heading ?? (
          <>
            <Group gap="xs">
              <ThemeIcon size="md" color="success" variant="light" radius="xl">
                <Check size={16} />
              </ThemeIcon>
              <Text fw={500} c="success">
                {t("Board.Practice.Correct")}
              </Text>
              {timeTaken !== undefined && (
                <Text fz="xs" c="dimmed">
                  (
                  {t("Common.SecondsShort", {
                    value: formatDecimal(timeTaken / 1000, i18n.language),
                  })}
                  )
                </Text>
              )}
            </Group>
            <Text fz="sm" c="dimmed">
              {t("Board.Practice.HowDifficult")}
            </Text>
          </>
        )}
        <SimpleGrid cols={4} spacing="xs" style={{ width: "100%" }}>
          <Tooltip label={t("Board.Practice.AgainHint")}>
            <Button
              color="danger"
              variant="light"
              size="compact-md"
              disabled={pending}
              onClick={() => onRate(1)}
              style={{ height: "auto", padding: "4px 0" }}
            >
              <Stack gap={0} align="center">
                <Text fz="xs" fw={600}>
                  {t("Board.Practice.Again")}
                </Text>
                <Text fz="xs" c="dimmed">
                  {reviewTimes
                    ? formatReviewInterval(reviewTimes[1].getTime(), now, i18n.language)
                    : ""}
                </Text>
              </Stack>
            </Button>
          </Tooltip>
          <Tooltip label={t("Board.Practice.HardHint")}>
            <Button
              color="warning"
              variant="light"
              size="compact-md"
              disabled={pending}
              onClick={() => onRate(2)}
              style={{ height: "auto", padding: "4px 0" }}
            >
              <Stack gap={0} align="center">
                <Text fz="xs" fw={600}>
                  {t("Board.Practice.Hard")}
                </Text>
                <Text fz="xs" c="dimmed">
                  {reviewTimes
                    ? formatReviewInterval(reviewTimes[2].getTime(), now, i18n.language)
                    : ""}
                </Text>
              </Stack>
            </Button>
          </Tooltip>
          <Tooltip label={t("Board.Practice.GoodHint")}>
            <Button
              color="gold"
              variant="light"
              size="compact-md"
              disabled={pending}
              onClick={() => onRate(3)}
              style={{ height: "auto", padding: "4px 0" }}
            >
              <Stack gap={0} align="center">
                <Text fz="xs" fw={600}>
                  {t("Board.Practice.Good")}
                </Text>
                <Text fz="xs" c="dimmed">
                  {reviewTimes
                    ? formatReviewInterval(reviewTimes[3].getTime(), now, i18n.language)
                    : ""}
                </Text>
              </Stack>
            </Button>
          </Tooltip>
          <Tooltip label={t("Board.Practice.EasyHint")}>
            <Button
              color="success"
              variant="light"
              size="compact-md"
              disabled={pending}
              onClick={() => onRate(4)}
              style={{ height: "auto", padding: "4px 0" }}
            >
              <Stack gap={0} align="center">
                <Text fz="xs" fw={600}>
                  {t("Board.Practice.Easy")}
                </Text>
                <Text fz="xs" c="dimmed">
                  {reviewTimes
                    ? formatReviewInterval(reviewTimes[4].getTime(), now, i18n.language)
                    : ""}
                </Text>
              </Stack>
            </Button>
          </Tooltip>
        </SimpleGrid>
        <Text fz="xs" c="dimmed">
          {t("Board.Practice.KeyboardHint")}
        </Text>
      </Stack>
    </Paper>
  );
}
