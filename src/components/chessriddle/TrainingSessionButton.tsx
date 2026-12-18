import { Tooltip, UnstyledButton } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { Emoji } from "@/components/common/Emoji";
import { FitRuler, RulerText, useFits } from "@/components/common/FitRuler";
import { emojiOf } from "@/components/common/iconCatalog";
import { LONG_TOOLTIP } from "@/components/common/TooltipHost";
import classes from "./TrainingSessionButton.module.css";

/** Opens a training session. Where its text would add a line to the bar, only the icon shows. */
export default function TrainingSessionButton({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  const { room, ruler, fits } = useFits();
  const label = t("TrainingRun.Title");
  const description = t("TrainingRun.Desc");
  const icon = <Emoji glyph={emojiOf("trainingSession")} />;
  return (
    <div ref={room} className={classes.slot}>
      <Tooltip label={fits ? description : `${label}\n${description}`} {...LONG_TOOLTIP}>
        <UnstyledButton
          className={classes.pill}
          aria-label={label}
          data-compact={!fits || undefined}
          data-training-session-open
          onClick={onOpen}
        >
          {icon}
          {fits && <span>{label}</span>}
        </UnstyledButton>
      </Tooltip>
      <FitRuler ref={ruler}>
        <span className={classes.pill}>
          {icon}
          <RulerText>{label}</RulerText>
        </span>
      </FitRuler>
    </div>
  );
}
