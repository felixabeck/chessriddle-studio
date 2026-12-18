import { Box, Button, Group, Image, Paper, Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { Gauge, HardDriveDownload } from "lucide-react";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import type { DefaultEngine } from "@/utils/engines";
import { formatBytes } from "@/utils/format";
import ProgressButton from "../common/ProgressButton";

// Padding yields to usable action width. The larger preferred text column basis makes
// the portrait/text row wrap before that reserve comes under pressure. Both use rem to follow font scale.
const ACTION_WIDTH_RESERVE = "10rem";
const PREFERRED_TEXT_COLUMN_BASIS = "12rem";

type Props = Omit<
  ComponentProps<typeof ProgressButton>,
  "id" | "completeOnProgressSuccess" | "clearOnCancel" | "leftIcon" | "redoable"
> & {
  engine: DefaultEngine;
  progressId: string | null;
  layout: "add" | "upgrade";
  recovery?: { busy: boolean; retry: () => void };
};

function catalogNote(note: DefaultEngine["note"], t: TFunction): string | null {
  switch (note) {
    case "humanLike":
      return t("Engines.Catalog.Note.HumanLike");
    case "needsNvidia":
      return t("Engines.Catalog.Note.NeedsNvidia");
    case "strongest":
      return t("Engines.Catalog.Note.Strongest");
    case undefined:
      return null;
  }
}

export default function CatalogEngineCard({
  engine,
  progressId,
  layout,
  recovery,
  ...progressProps
}: Props) {
  const { t } = useTranslation();
  const adding = layout === "add";
  const note = catalogNote(engine.note, t);

  return (
    // A grid cell stretches every card to the row's height; the action sits at the bottom so
    // the buttons of one row line up whatever the length of the text above them.
    <Paper withBorder radius="md" p={0} h="100%" display="flex">
      <Group wrap="wrap" gap={0} align="stretch" flex={1}>
        {engine.imageUrl && (
          <Box
            w={adding ? "3.25rem" : "4rem"}
            px="xs"
            display="flex"
            style={{ flexShrink: 0, alignItems: "center" }}
          >
            <Image src={engine.imageUrl} alt={engine.name} fit="contain" />
          </Box>
        )}
        <Box
          p={`clamp(0px, calc((100% - ${ACTION_WIDTH_RESERVE}) / 2), var(--mantine-spacing-sm))`}
          flex={`1 1 ${PREFERRED_TEXT_COLUMN_BASIS}`}
          miw={0}
          display="flex"
          style={{ flexDirection: "column" }}
        >
          <Text tt="uppercase" c="dimmed" fw={700} size="xs">
            {t("Common.Engine")}
          </Text>
          <Text fw="bold" size="sm" mb="xs">
            {engine.name} {engine.version}
          </Text>
          {note && (
            <Text size="xs" mb="xs">
              {note}
            </Text>
          )}
          {engine.elo != null && (
            <Group wrap="nowrap" gap="xs" fz={adding ? "xs" : undefined}>
              <Gauge size="1rem" />
              <Text size="xs">{`${engine.elo} ELO`}</Text>
            </Group>
          )}
          <Group wrap="nowrap" gap="xs" mb="xs" fz={adding ? "xs" : undefined}>
            <HardDriveDownload size="1rem" />
            <Text size="xs">{formatBytes(engine.downloadSize ?? 0)}</Text>
          </Group>
          <Box mt="auto">
            {recovery ? (
              <Button
                className="wrap-button"
                fullWidth
                disabled={recovery.busy}
                onClick={recovery.retry}
              >
                {t(recovery.busy ? "Common.Extracting" : "Common.Install")}
              </Button>
            ) : (
              progressId && (
                <ProgressButton
                  {...progressProps}
                  id={progressId}
                  completeOnProgressSuccess={false}
                  clearOnCancel={false}
                />
              )
            )}
          </Box>
        </Box>
      </Group>
    </Paper>
  );
}
