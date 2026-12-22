import { Fragment, type ReactNode } from "react";
import type { PersonalSegment } from "@/bindings";
import classes from "./CoachPanel.module.css";
import { LINE_START_ATTRIBUTE } from "./transcriptPosition";

const EMPHASIS = /(\*\*[^*\n]+\*\*|\*[^*\n]+\*)/g;
const HEADING = /^#{1,3} (.*)$/;
const BULLET = /^[-*] (.*)$/;

/**
 * How a text's lines are read for structure (step 19, B): absent, they are not; `"lineStart"`,
 * every line may carry a mark; `"midLine"`, every line but the first, which continues a line that
 * a line chip or game link began.
 */
export type CoachTextStructure = "lineStart" | "midLine";

/** Part of a text being read aloud, by its offsets in the text as written. */
export type SpokenText = { start: number; end: number };

/** `text`, which stands at `offset`, with what the voice is reading of it marked. */
function spokenPart(text: string, offset: number, spoken: SpokenText | null): ReactNode {
  if (!spoken) return text;
  const start = Math.max(spoken.start - offset, 0);
  const end = Math.min(spoken.end - offset, text.length);
  if (start >= end) return text;
  return (
    <>
      {text.slice(0, start)}
      <span className={classes.spokenText} data-spoken>
        {text.slice(start, end)}
      </span>
      {text.slice(end)}
    </>
  );
}

function emphasis(
  text: string,
  key: string,
  offset: number,
  spoken: SpokenText | null,
): ReactNode[] {
  let next = offset;
  return text.split(EMPHASIS).map((part, index) => {
    const at = next;
    next += part.length;
    if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={`${key}-${index}`}>{spokenPart(part.slice(2, -2), at + 2, spoken)}</strong>
      );
    }
    if (part.length > 2 && part.startsWith("*") && part.endsWith("*")) {
      return <em key={`${key}-${index}`}>{spokenPart(part.slice(1, -1), at + 1, spoken)}</em>;
    }
    return <Fragment key={`${key}-${index}`}>{spokenPart(part, at, spoken)}</Fragment>;
  });
}

/** One line with its mark read: a heading becomes bold without its marks, a bullet a `•`. */
function structuredLine(
  line: string,
  key: string,
  offset: number,
  spoken: SpokenText | null,
): ReactNode[] {
  /** What follows the line's mark, `rest`, with its own place in the text. */
  const marked = (rest: string) => emphasis(rest, key, offset + line.length - rest.length, spoken);
  const heading = HEADING.exec(line);
  if (heading) return [<strong key={key}>{marked(heading[1])}</strong>];
  const bullet = BULLET.exec(line);
  if (bullet) return [<Fragment key={key}>{"• "}</Fragment>, ...marked(bullet[1])];
  return emphasis(line, key, offset, spoken);
}

/**
 * Answer prose. The text is the model's and is only ever rendered as text: the two emphasis
 * marks become elements, everything else stays what it is. Paragraph breaks are kept by the
 * surrounding `white-space: pre-wrap`. With `structure`, a line's heading (`#`, `##`, `###`) or
 * bullet (`-`, `*`) mark is shown as bold text or a `•`, inline, so the text stays valid wherever
 * it is placed and a line split by a chip keeps flowing. Each line after a break begins with an
 * empty mark, by which the transcript finds the line being read (`transcriptPosition.ts`).
 * `spoken` is the part the voice is reading.
 */
export function CoachText({
  text,
  structure,
  spoken = null,
}: {
  text: string;
  structure?: CoachTextStructure;
  spoken?: SpokenText | null;
}): ReactNode {
  let next = 0;
  return text.split("\n").flatMap((line, index) => {
    const key = `l${index}`;
    const offset = next;
    next += line.length + 1;
    const asWritten = !structure || (index === 0 && structure === "midLine");
    const parts = asWritten
      ? emphasis(line, key, offset, spoken)
      : structuredLine(line, key, offset, spoken);
    if (index === 0) return parts;
    return [
      <Fragment key={`${key}-br`}>
        {"\n"}
        <span {...{ [LINE_START_ATTRIBUTE]: true }} />
      </Fragment>,
      ...parts,
    ];
  });
}

/**
 * Where a text segment starts (step 19, B): the first segment and a segment after a text that
 * ended its line start a line; a segment after a line chip, a game link or a text in mid-line
 * continues one.
 */
export function segmentStructure(
  segments: readonly PersonalSegment[],
  index: number,
): CoachTextStructure {
  if (index === 0) return "lineStart";
  const previous = segments[index - 1];
  return previous.type === "text" && previous.text.endsWith("\n") ? "lineStart" : "midLine";
}
