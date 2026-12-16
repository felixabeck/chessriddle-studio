import { Fragment, type ReactNode } from "react";
import type { PersonalSegment } from "@/bindings";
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

function emphasis(text: string, key: string): ReactNode[] {
  return text.split(EMPHASIS).map((part, index) => {
    if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
      return <strong key={`${key}-${index}`}>{part.slice(2, -2)}</strong>;
    }
    if (part.length > 2 && part.startsWith("*") && part.endsWith("*")) {
      return <em key={`${key}-${index}`}>{part.slice(1, -1)}</em>;
    }
    return <Fragment key={`${key}-${index}`}>{part}</Fragment>;
  });
}

/** One line with its mark read: a heading becomes bold without its marks, a bullet a `•`. */
function structuredLine(line: string, key: string): ReactNode[] {
  const heading = HEADING.exec(line);
  if (heading) return [<strong key={key}>{emphasis(heading[1], key)}</strong>];
  const bullet = BULLET.exec(line);
  if (bullet) return [<Fragment key={key}>{"• "}</Fragment>, ...emphasis(bullet[1], key)];
  return emphasis(line, key);
}

/**
 * Answer prose. The text is the model's and is only ever rendered as text: the two emphasis
 * marks become elements, everything else stays what it is. Paragraph breaks are kept by the
 * surrounding `white-space: pre-wrap`. With `structure`, a line's heading (`#`, `##`, `###`) or
 * bullet (`-`, `*`) mark is shown as bold text or a `•`, inline, so the text stays valid wherever
 * it is placed and a line split by a chip keeps flowing. Each line after a break begins with an
 * empty mark, by which the transcript finds the line being read (`transcriptPosition.ts`).
 */
export function CoachText({
  text,
  structure,
}: {
  text: string;
  structure?: CoachTextStructure;
}): ReactNode {
  return text.split("\n").flatMap((line, index) => {
    const key = `l${index}`;
    const asWritten = !structure || (index === 0 && structure === "midLine");
    const parts = asWritten ? emphasis(line, key) : structuredLine(line, key);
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
