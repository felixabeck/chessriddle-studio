import { Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { CoachNotebookKind } from "@/routes/coach";
import classes from "./CoachPage.module.css";

/**
 * The one description of each notebook kind. The line under the notebook tabs, the tab tooltips
 * and accessible descriptions, the "New entry" dialog, and the empty tabs and empty notebook all
 * read it from here, so the wording cannot drift. A new kind adds its case and its key here.
 */
export function notebookKindDescription(
  t: ReturnType<typeof useTranslation>["t"],
  kind: CoachNotebookKind,
): string {
  switch (kind) {
    case "principle":
      return t("Coach.Notebook.KindDescription.Principle");
    case "lesson":
      return t("Coach.Notebook.KindDescription.Lesson");
    case "note":
      return t("Coach.Notebook.KindDescription.Note");
    case "gameNote":
      return t("Coach.Notebook.KindDescription.GameNote");
    case "coachNote":
      return t("Coach.Notebook.KindDescription.CoachNote");
  }
}

export function notebookKindDescriptionId(idPrefix: string, kind: CoachNotebookKind): string {
  return `${idPrefix}-${kind}`;
}

/**
 * Shows the description of `active` and keeps the others laid out but invisible in the same grid
 * cell, so the block is always as tall as the longest description and the content below it does
 * not move when the kind changes. Every description keeps its id, so a tab or a kind choice can
 * name it through `aria-describedby` while it is not the visible one.
 */
export function NotebookKindDescription({
  kinds,
  active,
  idPrefix,
  testId,
}: {
  kinds: readonly CoachNotebookKind[];
  active: CoachNotebookKind;
  idPrefix: string;
  testId: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={classes.notebookKindDescription} data-testid={testId}>
      {kinds.map((kind) => (
        <Text
          key={kind}
          id={notebookKindDescriptionId(idPrefix, kind)}
          size="sm"
          c="dimmed"
          className={classes.notebookKindDescriptionText}
          data-active={kind === active || undefined}
          data-testid={`${testId}-${kind}`}
        >
          {notebookKindDescription(t, kind)}
        </Text>
      ))}
    </div>
  );
}
