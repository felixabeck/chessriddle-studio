import { SegmentedControl } from "@mantine/core";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { RatingHistory, RatingKind, RatingSystem } from "./index";

/**
 * The rating kinds with a published history, in the system's order, and the one shown: the user's
 * choice, or the first kind (FIDE: standard). None without a system or a history.
 */
export function useShownRatingKind(
  system: RatingSystem | undefined,
  history: RatingHistory | undefined,
) {
  const kinds = useMemo(
    () =>
      system && history ? system.kinds.filter((kind) => (history[kind.id]?.length ?? 0) > 0) : [],
    [system, history],
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const shown: RatingKind | undefined = kinds.find((kind) => kind.id === chosen) ?? kinds[0];
  return { kinds, shown, choose: setChosen };
}

/** The switch between the published kinds; nothing to switch with fewer than two. */
export function RatingKindSwitch({
  kinds,
  shown,
  onChange,
  ariaLabel,
}: {
  kinds: readonly RatingKind[];
  shown: RatingKind | undefined;
  onChange: (kindId: string) => void;
  ariaLabel?: string;
}) {
  const { t } = useTranslation();
  if (kinds.length < 2 || !shown) return null;
  return (
    <SegmentedControl
      size="xs"
      aria-label={ariaLabel}
      value={shown.id}
      onChange={onChange}
      data={kinds.map((kind) => ({ value: kind.id, label: kind.label(t) }))}
    />
  );
}
