import { SquareArrowOutUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import IconAction from "../common/IconAction";

/** The header button that moves a board area to the second window. */
export function MoveToWindowAction({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <IconAction
      label={t("Board.SecondWindow.Move")}
      size="sm"
      variant="subtle"
      data-no-drag="true"
      onClick={onClick}
    >
      <SquareArrowOutUpRight size="0.875rem" />
    </IconAction>
  );
}
