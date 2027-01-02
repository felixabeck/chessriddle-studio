import type { DataTableColumn } from "mantine-datatable";
import type { TimeControlLabel } from "@/utils/timeControl";

export const numericColumn = {
  textAlign: "right",
  noWrap: true,
  cellsStyle: () => ({ fontVariantNumeric: "tabular-nums" }),
} satisfies Partial<DataTableColumn<unknown>>;

/**
 * The table's scrollbar is drawn over its content, so the scroll area keeps a strip free for it.
 * The strip is permanent ("y"): Mantine's "present" re-measures only when the viewport is resized,
 * not when rows load into it, and would leave the last column under the scrollbar.
 */
export const tableScrollAreaProps = { offsetScrollbars: "y" } as const;

export const dateColumn = {
  noWrap: true,
} satisfies Partial<DataTableColumn<unknown>>;

function truncatedText(text: string, tooltip: string, maxWidth: string) {
  return (
    <span
      data-tooltip={tooltip}
      style={{
        display: "block",
        maxWidth,
        whiteSpace: "nowrap",
        overflow: "hidden",
        textOverflow: "ellipsis",
      }}
    >
      {text}
    </span>
  );
}

export function truncatedTextColumn<T>(value: (record: T) => string | null | undefined) {
  return {
    render: (record: T) => {
      const text = value(record) ?? "";
      return truncatedText(text, text, "16rem");
    },
  } satisfies Partial<DataTableColumn<T>>;
}

/** A game's time control, "3+2"; a longer one is cut off. The tooltip has it in words. */
export function timeControlCell(label: TimeControlLabel | null) {
  return label && truncatedText(label.short, label.full, "8rem");
}

export function displayedRound(round: string | null | undefined): string {
  return round == null || round === "" || round === "?" ? "" : round;
}

export function displayedResult(result: string | null | undefined): string {
  return result?.replaceAll("1/2", "½") ?? "";
}

/** A PGN date without its unknown parts, "2026.12"; empty when nothing is known. */
export function displayedDate(date: string | null | undefined): string {
  return (
    date
      ?.split(".")
      .filter((part) => !part.includes("?"))
      .join(".") ?? ""
  );
}

export function formatEventDateRange(
  startDate: string | null | undefined,
  endDate: string | null | undefined,
): string {
  const start = displayedDate(startDate);
  const end = displayedDate(endDate);
  if (!start || !end || start === end) return start;
  const [startYear] = start.split(".");
  const [endYear, endMonth] = end.split(".");
  const rangeEnd = startYear === endYear && endMonth ? end.slice(endYear.length + 1) : end;
  return `${start} – ${rangeEnd}`;
}
