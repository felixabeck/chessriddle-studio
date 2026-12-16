import { Stack, Text, UnstyledButton } from "@mantine/core";
import { useAtom } from "jotai";
import { ChevronDown, ChevronRight } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { TrainingMaterial } from "@/bindings";
import {
  countByStatus,
  MATERIAL_STATUSES,
  type MaterialEntry,
  type MaterialGroup,
} from "@/utils/coach/materialGroups";
import classes from "./CoachPage.module.css";
import { coachMaterialGroupsOpenAtom } from "./coachPageState";
import { useMaterialStatusLabel } from "./MaterialStatusSelect";

type RenderMaterial = (material: TrainingMaterial, groupNames: string[]) => ReactNode;

/** Materials folded by source and series; `renderMaterial` draws one material's card. */
export function TrainingMaterialGroups({
  entries,
  renderMaterial,
  above = [],
}: {
  entries: readonly MaterialEntry[];
  renderMaterial: RenderMaterial;
  /** The kinds of the groups these entries are in. */
  above?: readonly MaterialGroup["kind"][];
}) {
  return entries.map((entry) => {
    if (entry.type === "group") {
      return (
        <MaterialGroupSection
          key={entry.key}
          group={entry}
          renderMaterial={renderMaterial}
          above={above}
        />
      );
    }
    const { source, series } = entry.material;
    const groupNames = [
      above.includes("source") ? null : source,
      above.includes("series") ? null : series,
    ].filter((name) => name !== null);
    return renderMaterial(entry.material, groupNames);
  });
}

function MaterialGroupSection({
  group,
  renderMaterial,
  above,
}: {
  group: MaterialGroup;
  renderMaterial: RenderMaterial;
  above: readonly MaterialGroup["kind"][];
}) {
  const { t } = useTranslation();
  const statusLabel = useMaterialStatusLabel();
  const bodyId = useId();
  const [openByKey, setOpenByKey] = useAtom(coachMaterialGroupsOpenAtom);
  const open = openByKey[group.key] ?? group.openByDefault;
  // Folding hides the cards and keeps them, so a file that is still being read keeps its read.
  const [unfoldedOnce, setUnfoldedOnce] = useState(open);
  if (open && !unfoldedOnce) setUnfoldedOnce(true);

  const counts = countByStatus(group.materials);
  const progress = MATERIAL_STATUSES.filter((status) => status !== "library" && counts[status] > 0)
    .map((status) => `${statusLabel(status)} (${counts[status]})`)
    .join(" · ");
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className={classes.materialGroup} data-testid="training-material-group">
      <UnstyledButton
        className={classes.materialGroupHeader}
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpenByKey((prev) => ({ ...prev, [group.key]: !open }))}
        data-testid="training-material-group-toggle"
      >
        <Chevron size="1rem" strokeWidth={2} aria-hidden className={classes.materialGroupChevron} />
        <span className={classes.materialGroupTitle}>
          <Text component="span" size="sm" fw={600} className={classes.notebookCardTitle}>
            {`${group.label ?? t("Coach.Training.Materials.NotSorted")} (${group.materials.length})`}
          </Text>
          {progress && (
            <Text component="span" size="xs" c="dimmed">
              {progress}
            </Text>
          )}
        </span>
      </UnstyledButton>
      <div id={bodyId} hidden={!open} className={classes.materialGroupBody}>
        {unfoldedOnce && (
          <Stack gap="sm">
            <TrainingMaterialGroups
              entries={group.entries}
              renderMaterial={renderMaterial}
              above={[...above, group.kind]}
            />
          </Stack>
        )}
      </div>
    </section>
  );
}
