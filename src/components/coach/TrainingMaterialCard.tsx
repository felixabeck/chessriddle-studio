import { Badge, Card, Group, Stack, Text } from "@mantine/core";
import { ExternalLink as ExternalLinkIcon, Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { MaterialFileInfo, TrainingMaterial, TrainingMaterialStatus } from "@/bindings";
import { ExternalLink } from "@/components/common/ExternalLink";
import { IconAction } from "@/components/common/IconAction";
import { parseExternalMaterialLocation } from "@/utils/coach/training";
import classes from "./CoachPage.module.css";
import { MaterialFileLine } from "./MaterialFileLine";
import { MaterialStatusSelect } from "./MaterialStatusSelect";

/** One training material with its own status, file, note and actions. */
export function TrainingMaterialCard({
  material,
  areaName,
  groupNames,
  file,
  coachUsable,
  filesUnavailable,
  pending,
  onStatus,
  onEdit,
  onDelete,
  onFileChanged,
}: {
  material: TrainingMaterial;
  areaName: string | undefined;
  /** The source and series no group heading above the card names already. */
  groupNames: readonly string[];
  file: MaterialFileInfo | undefined;
  coachUsable: boolean;
  filesUnavailable: boolean;
  pending: boolean;
  onStatus: (material: TrainingMaterial, status: TrainingMaterialStatus | null) => void;
  onEdit: (material: TrainingMaterial) => void;
  onDelete: (material: TrainingMaterial) => void;
  onFileChanged: () => void;
}) {
  const { t } = useTranslation();
  const externalHref = parseExternalMaterialLocation(material.location);
  const badges = [...groupNames, material.kind, areaName].filter(Boolean);
  return (
    <Card
      withBorder
      radius="lg"
      padding="md"
      className={classes.card}
      data-testid="training-material-card"
    >
      <Stack gap="xs">
        <div className={classes.notebookCardHeader}>
          <div className={classes.notebookCardTitleBlock}>
            <Text size="sm" fw={600} className={classes.notebookCardTitle}>
              {material.title}
            </Text>
            <Group gap="xs" mt={4} wrap="wrap">
              {badges.map((badge, index) => (
                <Badge key={index} size="sm" variant="light" color="gray">
                  {badge}
                </Badge>
              ))}
            </Group>
          </div>

          <div className={classes.notebookCardActions}>
            <MaterialStatusSelect
              size="xs"
              w="9rem"
              aria-label={t("Coach.Training.MaterialDialog.StatusLabel")}
              value={material.status}
              onChange={(status) => onStatus(material, status)}
              disabled={pending}
              data-testid="training-material-status"
            />
            <IconAction
              variant="subtle"
              size="sm"
              label={t("Coach.Notebook.Action.Edit")}
              disabled={pending}
              onClick={() => onEdit(material)}
              data-testid="training-material-edit"
            >
              <Pencil size="0.875rem" strokeWidth={2} aria-hidden />
            </IconAction>
            <IconAction
              variant="subtle"
              color="danger"
              size="sm"
              label={t("Common.Delete")}
              disabled={pending}
              onClick={() => onDelete(material)}
              data-testid="training-material-delete"
            >
              <Trash2 size="0.875rem" strokeWidth={2} aria-hidden />
            </IconAction>
          </div>
        </div>

        {material.location && (
          <div className={classes.notebookCardSource}>
            {externalHref ? (
              <ExternalLink href={externalHref} size="xs" data-testid="training-material-link">
                <Group gap={4} display="inline-flex" align="center" wrap="nowrap">
                  <span>{material.location}</span>
                  <ExternalLinkIcon size="0.75rem" strokeWidth={2} aria-hidden />
                </Group>
              </ExternalLink>
            ) : (
              <Text size="xs" c="dimmed" data-testid="training-material-location-text">
                {material.location}
              </Text>
            )}
          </div>
        )}

        {material.note.trim().length > 0 && (
          <Text size="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {material.note}
          </Text>
        )}

        <MaterialFileLine
          material={material}
          file={file}
          coachUsable={coachUsable}
          filesUnavailable={filesUnavailable}
          onChanged={onFileChanged}
        />
      </Stack>
    </Card>
  );
}
