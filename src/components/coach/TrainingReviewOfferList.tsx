import { Button, type ButtonProps, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TrainingReviewPeriodKind } from "@/bindings";
import { wrappingButton } from "@/components/common/wrappingButton";
import type { TrainingReviewOffer, TrainingReviewOffers } from "@/utils/coach/trainingReview";
import classes from "./CoachPage.module.css";
import { formatCalendarDateRange } from "./coachPageState";

export type SkippingOfferState = Readonly<Record<TrainingReviewPeriodKind, boolean>>;

export const IDLE_SKIPPING_OFFERS: SkippingOfferState = {
  week: false,
  month: false,
};

/**
 * Shared offer-row list used by both the Coach page's quiet top line and the Reviews view (T6).
 */
export function TrainingReviewOfferList({
  offers,
  skippingByKind,
  onStartReview,
  onSkipOffer,
  startButtonVariant,
  skipButtonVariant,
  dimText = false,
  testIdPrefix,
}: {
  offers: TrainingReviewOffers;
  skippingByKind: SkippingOfferState;
  onStartReview: (offer: TrainingReviewOffer) => void;
  onSkipOffer: (offer: TrainingReviewOffer) => void;
  startButtonVariant: ButtonProps["variant"];
  skipButtonVariant: ButtonProps["variant"];
  dimText?: boolean;
  testIdPrefix: string;
}) {
  const { t, i18n } = useTranslation();
  const list: TrainingReviewOffer[] = [];
  if (offers.weekly) list.push(offers.weekly);
  if (offers.monthly) list.push(offers.monthly);

  return (
    <div className={classes.offerList}>
      {list.map((offer) => {
        const isWeek = offer.periodKind === "week";
        const busy = skippingByKind[offer.periodKind];
        const range = formatCalendarDateRange(offer.startDate, offer.endDate, i18n?.language);
        return (
          <div
            key={`${offer.periodKind}-${offer.startDate}`}
            className={classes.offerRow}
            data-testid={`${testIdPrefix}-${offer.periodKind}`}
          >
            <Text
              size="sm"
              c={dimText ? "dimmed" : undefined}
              className={`${classes.tabular} ${classes.offerText}`}
            >
              {isWeek
                ? t("Coach.Training.Review.OfferWeekText", { range })
                : t("Coach.Training.Review.OfferMonthText", { range })}
            </Text>
            <Button
              size="xs"
              className={classes.offerAction}
              styles={wrappingButton}
              variant={startButtonVariant}
              disabled={busy}
              onClick={() => onStartReview(offer)}
              data-testid={`${testIdPrefix}-start-${offer.periodKind}`}
            >
              {isWeek
                ? t("Coach.Training.Review.OfferWeekAction")
                : t("Coach.Training.Review.OfferMonthAction")}
            </Button>
            <Button
              size="xs"
              className={classes.offerAction}
              styles={wrappingButton}
              variant={skipButtonVariant}
              loading={busy}
              onClick={() => onSkipOffer(offer)}
              data-testid={`${testIdPrefix}-skip-${offer.periodKind}`}
            >
              {t("Coach.Training.Review.Skip")}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
