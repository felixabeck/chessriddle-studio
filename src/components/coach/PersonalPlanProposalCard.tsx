import { Button, Group, Paper, Stack, Text } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, PersonalPlanProposal, TrainingPlan } from "@/bindings";
import { CoachMeter } from "@/components/coach/CoachMarks";
import { formatTrainingErrorMessage } from "@/components/coach/trainingErrors";
import coachClasses from "@/components/panels/coach/CoachPanel.module.css";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";

/**
 * Plan proposal card rendered under a personal Coach answer (C6).
 * Draws each area's weekly minutes with `CoachMeter` alongside readable text values.
 * Clicking "Review this plan" first loads the current plan with a token against late answers;
 * a failure shows an error with Retry and places no request.
 */
export function PersonalPlanProposalCard({
  proposal,
  onReviewReady,
}: {
  proposal: PersonalPlanProposal;
  onReviewReady: (proposal: PersonalPlanProposal, loadedPlan: TrainingPlan | null) => void;
}) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<NotebookError | null>(null);

  const loadTokenRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadTokenRef.current += 1;
    };
  }, []);

  const maxMinutes = proposal.areas.reduce(
    (max, area) =>
      area.weeklyTargetMinutes !== null && area.weeklyTargetMinutes > max
        ? area.weeklyTargetMinutes
        : max,
    0,
  );
  const totalMinutes = proposal.areas.reduce(
    (sum, area) => sum + (area.weeklyTargetMinutes ?? 0),
    0,
  );

  const handleReview = async () => {
    const token = ++loadTokenRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const state = await tauri.notebookGetTrainingPlan();
      if (!mountedRef.current || loadTokenRef.current !== token) return;
      setLoading(false);
      onReviewReady(proposal, state.plan ?? null);
    } catch (error) {
      if (!mountedRef.current || loadTokenRef.current !== token) return;
      const code = notebookErrorCode(error);
      setLoading(false);
      if (code === "cancelled") return;
      setLoadError(code);
    }
  };

  return (
    <Paper
      variant="inset"
      withBorder
      p="sm"
      radius="md"
      className={coachClasses.proposalCard}
      data-testid="personal-coach-plan-proposal"
    >
      <Stack gap="xs">
        <Group justify="space-between" align="baseline" gap="xs" wrap="wrap">
          <Text size="sm" fw={600}>
            {t("PersonalCoach.Proposal.Title")}
          </Text>
          {totalMinutes > 0 && (
            <Text size="xs" c="dimmed">
              {t("Coach.Training.Plan.MinutesPerWeek", { minutes: totalMinutes })}
            </Text>
          )}
        </Group>

        {proposal.goal.trim().length > 0 && (
          <Text size="xs" c="dimmed" style={{ overflowWrap: "anywhere" }}>
            {proposal.goal}
          </Text>
        )}

        {proposal.areas.length > 0 && (
          <Stack gap={6}>
            {proposal.areas.map((area) => (
              <div
                key={area.name}
                className={coachClasses.proposalAreaRow}
                data-testid="personal-coach-proposal-area"
              >
                <Text size="xs" fw={500} style={{ overflowWrap: "anywhere" }}>
                  {area.name}
                </Text>
                {area.weeklyTargetMinutes !== null ? (
                  <CoachMeter
                    fraction={maxMinutes > 0 ? area.weeklyTargetMinutes / maxMinutes : 0}
                    tone="neutral"
                    value={t("Coach.Training.Plan.MinutesPerWeek", {
                      minutes: area.weeklyTargetMinutes,
                    })}
                    compact
                  />
                ) : (
                  <Text size="xs" c="dimmed">
                    {t("PersonalCoach.Proposal.NoTarget")}
                  </Text>
                )}
              </div>
            ))}
          </Stack>
        )}

        {loadError && (
          <Group gap="xs" align="center" wrap="wrap" data-testid="personal-coach-proposal-error">
            <Text size="xs" c="danger">
              {formatTrainingErrorMessage(t, loadError, "plan")}
            </Text>
            <Button
              size="xs"
              variant="subtle"
              loading={loading}
              onClick={() => void handleReview()}
              data-testid="personal-coach-proposal-retry"
            >
              {t("Common.Retry")}
            </Button>
          </Group>
        )}

        <Group justify="flex-start">
          <Button
            size="xs"
            variant="default"
            loading={loading}
            onClick={() => void handleReview()}
            data-testid="personal-coach-proposal-review"
          >
            {t("PersonalCoach.Proposal.Review")}
          </Button>
        </Group>
      </Stack>
    </Paper>
  );
}
