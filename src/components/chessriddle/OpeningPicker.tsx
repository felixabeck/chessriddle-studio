import { Button } from "@mantine/core";
import { ChevronDown } from "lucide-react";
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { OpeningFilter } from "@/bindings";
import AppPopover from "@/components/common/AppPopover";
import { Emoji } from "@/components/common/Emoji";
import { trainingSettings } from "@/state/chessRiddleTrainingSettings";
import { findOpening, sameOpening } from "@/utils/trainingOpenings";
import OpeningChoice from "./OpeningChoice";
import classes from "./OpeningPicker.module.css";
import { TYPE_GLYPHS } from "./trainingLabels";

/** The opening the opening blunders come from: all, one opening or one of its variations. */
export default function OpeningPicker({
  disabled,
  onChange,
}: {
  disabled: boolean;
  onChange: (opening: OpeningFilter | null) => void;
}) {
  const { t } = useTranslation();
  const { opening, openings } = useSyncExternalStore(
    trainingSettings.subscribe,
    trainingSettings.get,
  );
  const [opened, setOpened] = useState(false);
  // Every visit starts anew, also one that begins before the last one has faded out.
  const [visit, setVisit] = useState(0);
  // Enabled again, it stays closed until it is asked for.
  if (opened && disabled) setOpened(false);
  const shown = opened && !disabled;
  const label = t("Training.Opening.Label");
  const chosen = opening && openings ? findOpening(openings, opening) : null;
  const value = chosen?.name ?? t("Training.Opening.All");
  const toggle = () => {
    if (!shown) {
      setVisit(visit + 1);
      void trainingSettings.loadOpenings();
    }
    setOpened(!shown);
  };
  const choose = (next: OpeningFilter | null) => {
    setOpened(false);
    if (!sameOpening(next, opening)) onChange(next);
  };
  return (
    <AppPopover
      opened={shown}
      onChange={setOpened}
      width="min(400px, calc(100vw - 32px))"
      position="top-start"
      returnFocus
    >
      <AppPopover.Target>
        <Button
          fullWidth
          size="xs"
          variant="default"
          disabled={disabled}
          aria-label={`${label}: ${value}`}
          aria-haspopup="dialog"
          aria-expanded={shown}
          onClick={toggle}
          leftSection={<Emoji glyph={TYPE_GLYPHS.openingBlunder} />}
          rightSection={<ChevronDown size={16} aria-hidden />}
          classNames={{ label: classes.value }}
          data-training-opening
        >
          {value}
        </Button>
      </AppPopover.Target>
      {/* `aria-modal` makes the training's keys rest while it is open. */}
      <AppPopover.Dropdown role="dialog" aria-modal="true" aria-label={label}>
        <OpeningChoice key={visit} chosen={opening} onChoose={choose} />
      </AppPopover.Dropdown>
    </AppPopover>
  );
}
