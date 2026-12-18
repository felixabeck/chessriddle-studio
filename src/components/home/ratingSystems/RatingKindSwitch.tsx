import { type MantineSpacing, SegmentedControl } from "@mantine/core";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RatingHistory, RatingKind, RatingSystem } from "./index";

/** The rating kinds with a published history, in the system's order; none without either. */
export function usePublishedKinds(
  system: RatingSystem | undefined,
  history: RatingHistory | undefined,
): readonly RatingKind[] {
  return useMemo(
    () =>
      system && history ? system.kinds.filter((kind) => (history[kind.id]?.length ?? 0) > 0) : [],
    [system, history],
  );
}

/** The kind shown: the user's choice while it is offered, or the first one (FIDE: standard). */
export function useShownRatingKind(kinds: readonly RatingKind[]) {
  const [chosen, setChosen] = useState<string | null>(null);
  const shown: RatingKind | undefined = kinds.find((kind) => kind.id === chosen) ?? kinds[0];
  return { shown, choose: setChosen };
}

/** The switch between the kinds offered; nothing to switch with fewer than two. */
export function RatingKindSwitch({
  kinds,
  shown,
  onChange,
  ariaLabel,
  mt,
}: {
  kinds: readonly RatingKind[];
  shown: RatingKind | undefined;
  onChange: (kindId: string) => void;
  ariaLabel?: string;
  mt?: MantineSpacing;
}) {
  const { t } = useTranslation();
  if (kinds.length < 2 || !shown) return null;
  return (
    <SegmentedControl
      size="xs"
      mt={mt}
      aria-label={ariaLabel}
      value={shown.id}
      onChange={onChange}
      data={kinds.map((kind) => ({ value: kind.id, label: kind.label(t) }))}
    />
  );
}
