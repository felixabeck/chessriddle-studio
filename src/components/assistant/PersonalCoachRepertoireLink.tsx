import { BookOpen } from "lucide-react";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import type { PersonalRepertoireLink } from "@/bindings";
import { LINE_START, useEngineLinePreview } from "@/components/panels/analysis/EngineLinePreview";
import { onKeyboardFocus } from "@/components/panels/analysis/previewFocus";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatMoveNumber } from "@/utils/format";
import { stripPgnExtension } from "@/utils/tabFiles";
import { PersonalCoachLink } from "./PersonalCoachLink";

const NO_MOVES: string[] = [];

/**
 * A button in a Coach answer that opens a place of the player's repertoire: the file, the chapter
 * and the move that leads to the position, as the repertoire named them when the answer was given.
 * Hovering it or reaching it by keyboard shows the position on the preview board.
 */
/**
 * What a repertoire link names: the file, the chapter and the move it leads to, in `formatSan`'s
 * letters. The button joins them with "›"; the Coach voice reads them as a list.
 */
export function repertoireLinkParts(
  link: PersonalRepertoireLink,
  formatSan: (san: string) => string,
): string[] {
  const { chapter } = link;
  const lastMove = chapter?.line.at(-1);
  return [
    stripPgnExtension(link.fileName),
    chapter?.title,
    chapter && lastMove ? `${formatMoveNumber(chapter.halfMoves)}${formatSan(lastMove)}` : null,
  ].filter((part): part is string => Boolean(part));
}

export function PersonalCoachRepertoireLink({
  link,
  opening,
  onOpen,
}: {
  link: PersonalRepertoireLink;
  /** This place is being opened. */
  opening: boolean;
  /** `background`: in a tab behind the shown one. */
  onOpen: (link: PersonalRepertoireLink, background: boolean) => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const ref = useRef<HTMLSpanElement>(null);
  const { chapter } = link;
  const lastMove = chapter?.line.at(-1);
  const preview = useEngineLinePreview({
    fen: chapter?.fen ?? "",
    moves: NO_MOVES,
    visibleCount: Infinity,
    orientation: chapter?.orientation ?? "white",
    anchor: ref,
    // A file has no position, and a chapter's start says nothing.
    inert: lastMove === undefined,
    previewOnly: true,
  });
  const show = () => preview.hover(LINE_START);
  const label = repertoireLinkParts(link, formatSan).join(" › ");
  return (
    <span
      ref={ref}
      onMouseEnter={show}
      onMouseLeave={preview.close}
      onFocus={onKeyboardFocus(show)}
      onBlur={preview.close}
    >
      <PersonalCoachLink
        icon={<BookOpen size="0.9em" aria-hidden />}
        label={label}
        ariaLabel={t("PersonalCoach.RepertoireLink.Open", { label })}
        testId="personal-coach-repertoire-link"
        opening={opening}
        onOpen={() => {
          preview.close();
          onOpen(link, false);
        }}
        // The preview stays: the pointer is still on the link.
        onOpenInBackground={() => onOpen(link, true)}
      />
      {preview.board}
    </span>
  );
}
