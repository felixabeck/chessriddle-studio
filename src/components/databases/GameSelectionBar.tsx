import { Button } from "@mantine/core";
import { useTranslation } from "react-i18next";
import classes from "./GameSelection.module.css";

/** Shown above the game list while two games or more are selected. */
export function GameSelectionBar({
  count,
  exporting,
  onExport,
  onCopy,
  onClear,
}: {
  /** Null while an "every result" selection's count is still unknown. */
  count: number | null;
  exporting: boolean;
  onExport: () => void;
  onCopy: () => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className={classes.bar} role="toolbar" aria-label={t("Databases.Selection.Label")}>
      <span className={classes.count} aria-live="polite">
        {count === null
          ? t("Databases.Selection.AllSelected")
          : t("Databases.Selection.Count", { count })}
      </span>
      <Button size="xs" variant="default" loading={exporting} onClick={onExport}>
        {t("Databases.Selection.Export")}
      </Button>
      <Button size="xs" variant="default" onClick={onCopy}>
        {t("Databases.Selection.Copy")}
      </Button>
      <Button size="xs" variant="subtle" onClick={onClear}>
        {t("Databases.Selection.Clear")}
      </Button>
    </div>
  );
}
