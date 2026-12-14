import { Group } from "@mantine/core";
import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import IconAction from "@/components/common/IconAction";
import classes from "./VariationTreeCard.module.css";

export type LineStep = "first" | "previous" | "next" | "last";

/** The training cards' "White/Black to move" pill. */
export function SideToMovePill({ side }: { side: "white" | "black" }) {
  const { t } = useTranslation();
  return (
    <span className={classes.side} data-training-side={side}>
      <span className={classes.dot} aria-hidden />
      {side === "white" ? t("Training.WhiteToMove") : t("Training.BlackToMove")}
    </span>
  );
}

/** The training cards' line navigation: first, previous, next and last position, then `children`. */
export function LineNavigation({
  atFirst,
  atLast,
  onStep,
  children,
}: {
  atFirst: boolean;
  atLast: boolean;
  onStep: (step: LineStep) => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Group gap="xs" wrap="wrap" className={classes.navigation}>
      <IconAction
        label={t("Training.FirstPosition")}
        disabled={atFirst}
        onClick={() => onStep("first")}
      >
        <ChevronFirst />
      </IconAction>
      <IconAction
        label={t("Training.PreviousPosition")}
        disabled={atFirst}
        onClick={() => onStep("previous")}
      >
        <ChevronLeft />
      </IconAction>
      <IconAction
        label={t("Training.NextPosition")}
        disabled={atLast}
        onClick={() => onStep("next")}
      >
        <ChevronRight />
      </IconAction>
      <IconAction
        label={t("Training.LastPosition")}
        disabled={atLast}
        onClick={() => onStep("last")}
      >
        <ChevronLast />
      </IconAction>
      {children}
    </Group>
  );
}
