import { Button, Group } from "@mantine/core";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import { BlitzIcon, BulletIcon, ClassicalIcon, RapidIcon } from "@/components/common/iconCatalog";
import { normalizeTimeClasses } from "@/state/explorerFilters";
import {
  REVIEW_TIME_CLASSES,
  TIME_CLASS_NAME_KEYS,
  type ReviewTimeClass,
} from "@/utils/timeControl";

const ICONS: Record<ReviewTimeClass, LucideIcon> = {
  bullet: BulletIcon,
  blitz: BlitzIcon,
  rapid: RapidIcon,
  classical: ClassicalIcon,
};

/**
 * The time classes after one click on `clicked`. From "all", a class is chosen alone; otherwise
 * it is switched on or off, and none or every class left is "all" again.
 */
export function toggleTimeClass(
  current: readonly ReviewTimeClass[] | undefined,
  clicked: ReviewTimeClass,
): ReviewTimeClass[] | undefined {
  const chosen = normalizeTimeClasses(current);
  if (!chosen) return [clicked];
  return normalizeTimeClasses(
    chosen.includes(clicked)
      ? chosen.filter((timeClass) => timeClass !== clicked)
      : [...chosen, clicked],
  );
}

/** One-click time-class filter of a local explorer source: All, then one button per class. */
function TimeClassToggles({
  value,
  onChange,
}: {
  value: readonly ReviewTimeClass[] | undefined;
  onChange: (timeClasses: ReviewTimeClass[] | undefined) => void;
}) {
  const { t } = useTranslation();
  const chosen = normalizeTimeClasses(value);
  return (
    // In a narrow column the buttons wrap instead of running past its edge.
    <Group gap={2} wrap="wrap" role="group" aria-label={t("Board.Database.TimeClasses")}>
      <Button
        size="compact-sm"
        variant={chosen ? "subtle" : "filled"}
        aria-pressed={!chosen}
        onClick={() => onChange(undefined)}
      >
        {t("Board.Database.TimeClasses.All")}
      </Button>
      {REVIEW_TIME_CLASSES.map((timeClass) => {
        const Icon = ICONS[timeClass];
        const pressed = chosen?.includes(timeClass) ?? false;
        return (
          <IconAction
            key={timeClass}
            label={t(TIME_CLASS_NAME_KEYS[timeClass])}
            pressed={pressed}
            variant={pressed ? "filled" : "subtle"}
            // ActionIcon's theme default is gray, whose filled fill hid the icon; a chosen class
            // takes the gold of the chosen "All" button.
            color={pressed ? "gold" : undefined}
            size="md"
            onClick={() => onChange(toggleTimeClass(chosen, timeClass))}
          >
            <Icon size="1rem" />
          </IconAction>
        );
      })}
    </Group>
  );
}

export default TimeClassToggles;
