import type { CalendarRange, NotebookError } from "@/bindings";
import { tauri } from "@/platform/tauri";
import type { CalendarDate, CalendarDateRange } from "@/utils/coach/week";
import type { NotebookStoreFatalState } from "./coachPageState";
import { useRangeRead } from "./useRangeRead";

const readCalendar = (range: CalendarDateRange) => tauri.notebookListCalendar(range);

/**
 * The dates and tasks of `start..end`, by the rules of {@link useRangeRead}. With `around` it reads
 * those days instead, which must hold `start..end`; `range` then has the days around it too.
 */
export function useCalendarRange({
    start,
    end,
    around,
    reloadKey,
    onStoreFatal,
}: {
    start: CalendarDate;
    end: CalendarDate;
    around?: CalendarDateRange;
    reloadKey: number;
    onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}): {
    range: CalendarRange | null;
    loading: boolean;
    error: NotebookError | null;
    retry: () => void;
    /** Changes what was read in place, for an answer the store already gave. */
    update: (change: (range: CalendarRange) => CalendarRange) => void;
} {
    const { data, ...rest } = useRangeRead({
        start,
        end,
        readStart: around?.startDate ?? start,
        readEnd: around?.endDate ?? end,
        reloadKey,
        read: readCalendar,
        onStoreFatal,
    });
    return { range: data, ...rest };
}
