import { useHotkeyList } from "@/hooks/useHotkeys";
import type { DataTableSortStatus } from "mantine-datatable";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { QueryOptions } from "@/bindings";
import { gameRowActivation, rowWheelOpen } from "@/components/common/gameOpen";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { isHotkeySuppressed } from "@/utils/keyboardOwnership";
import type { RecordsPerPageChoice } from "@/state/store/database";
import { keepRowCentered } from "./keepRowCentered";
import { tableScrollAreaProps } from "./databaseColumns";
import { type DatabaseListFooterProps, DEFAULT_PAGE_SIZE } from "./DatabaseListFooter";
import { getAdjacentRecordId } from "./pageSelection";
import classes from "./styles.module.css";
import type { DatabaseListQueryResult } from "./useDatabaseListQuery";
import { useWindowedTableRows } from "./useWindowedTableRows";

type ListQuery = { options?: QueryOptions<unknown> | null };

type ClickModifiers = { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };

/** Several selected rows (the game list): see `useGameSelection`. */
export type ListMultiSelect = {
    isSelected: (id: number) => boolean;
    /** A click with Ctrl/Cmd or Shift; false leaves it a plain click. */
    clickWithModifier: (id: number, event: ClickModifiers) => boolean;
    /** A plain click or an arrow key made `id` the one selected row. */
    selectOnly: (id: number) => void;
};
type SortOf<Q extends ListQuery> = NonNullable<Q["options"]>["sort"];

/**
 * The list contract the Library's game, player and tournament tables share: arrow-key and
 * row selection, row activation, the load-failure empty state, sorting, scroll-to-bottom
 * chunk loading, windowed row rendering in "All" mode, and the shared list footer props.
 */
export function useDatabaseListTable<R extends { id: number }, Q extends ListQuery>({
    list,
    isActive = true,
    query,
    setQuery,
    setRecordsPerPage,
    selectedId,
    setSelectedId,
    sortAccessor,
    sortOf,
    emptyText,
    activate,
    openInBackground,
    multiSelect,
}: {
    list: DatabaseListQueryResult<R>;
    /** Whether this list's tab is currently visible; hidden keepMounted tabs ignore arrow keys. */
    isActive?: boolean;
    query: Q;
    setQuery: (query: Q) => unknown;
    setRecordsPerPage: (choice: RecordsPerPageChoice) => unknown;
    selectedId: number | null | undefined;
    setSelectedId: (id: number) => unknown;
    /** The column showing the query's sort. */
    sortAccessor: (sort: SortOf<Q> | undefined) => string;
    /** The query sort for a clicked column, or undefined when that column cannot sort the query. */
    sortOf: (accessor: string) => SortOf<Q> | undefined;
    emptyText: string;
    /** Double-click or Enter on a row. */
    activate: (record: R) => void | Promise<void>;
    /** Wheel click on a row. Ctrl/Cmd+click stays the selection's. */
    openInBackground?: (record: R) => void | Promise<void>;
    multiSelect?: ListMultiSelect;
}) {
    const { t } = useTranslation();
    const {
        records,
        recordsMode: mode,
        identity,
        count,
        error,
        isLoading,
        isLoadingMore,
        boundReachedWithMore,
        scrollViewportRef,
        loadMore,
        retry,
    } = list;

    const windowing = useWindowedTableRows({
        records,
        enabled: mode === "all",
        scrollViewportRef,
        resetKey: identity,
    });

    const isSelected = (id: number) => id === selectedId || !!multiSelect?.isSelected(id);

    const step = (direction: -1 | 1) => {
        const id = getAdjacentRecordId(records, selectedId ?? undefined, direction);
        if (id != null) {
            setSelectedId(id);
            multiSelect?.selectOnly(id);
            const nextIndex = records.findIndex((record) => record.id === id);
            if (nextIndex >= 0) windowing.scrollToIndex(nextIndex);
        }
    };
    // A nested list that owns its own rows (the tournament card's games) handles the arrow key
    // on the focused row first and prevents its default; this outer list then leaves it alone.
    // useHotkeyList would prevent the default before the handler runs, so it is done here.
    // A hidden list neither steps nor marks the key handled, so the visible one still gets it.
    // A key owned by an open dialog or a focused slider is left to it too: stepping the list
    // behind an Edit game data dialog would swap the tournament card and close the dialog.
    const stepUnlessHandled = (event: KeyboardEvent, direction: -1 | 1) => {
        if (!isActive || event.defaultPrevented || isHotkeySuppressed(event, null)) return;
        event.preventDefault();
        step(direction);
    };
    useHotkeyList([
        ["ArrowUp", (event) => stepUnlessHandled(event, -1), { preventDefault: false }],
        ["ArrowDown", (event) => stepUnlessHandled(event, 1), { preventDefault: false }],
    ]);
    const setOptions = (options: Partial<QueryOptions<SortOf<Q>>>) =>
        setQuery({ ...query, options: { ...query.options!, ...options } });

    const tableProps = {
        withTableBorder: true,
        highlightOnHover: true,
        height: mode === "all" ? ("100%" as const) : undefined,
        records: windowing.visibleRecords,
        rowFactory: windowing.rowFactory,
        fetching: isLoading,
        scrollViewportRef,
        scrollAreaProps: tableScrollAreaProps,
        onScrollToBottom: mode === "all" ? loadMore : undefined,
        customRowAttributes: (record: R) => {
            const wheel = openInBackground && rowWheelOpen(() => void openInBackground(record));
            return {
                ...gameRowActivation(record, activate),
                ...wheel,
                "aria-selected": isSelected(record.id),
                "data-record-id": record.id,
                // Shift-click extends the selection; it must not select the rows' text. This replaces
                // the wheel's own handler, so it runs that too.
                ...(multiSelect && {
                    onMouseDown: (event: React.MouseEvent) => {
                        if (event.shiftKey) event.preventDefault();
                        wheel?.onMouseDown(event);
                    },
                }),
            };
        },
        rowClassName: (record: R) => (isSelected(record.id) ? classes.selected : ""),
        noRecordsText:
            inlineFailureMessage(error, "database", t("Databases.LoadError.Title")) ?? emptyText,
        sortStatus: {
            columnAccessor: sortAccessor(query.options?.sort),
            direction: query.options?.direction || "desc",
        },
        onSortStatusChange: (status: DataTableSortStatus<R>) => {
            const sort = sortOf(String(status.columnAccessor));
            if (sort !== undefined) setOptions({ sort, direction: status.direction });
        },
        onRowClick: ({ record, event }: { record: R; event?: React.MouseEvent }) => {
            if (event && multiSelect?.clickWithModifier(record.id, event)) return;
            setSelectedId(record.id);
            multiSelect?.selectOnly(record.id);
        },
    };

    const footerProps: DatabaseListFooterProps = {
        mode,
        page: query.options?.page ?? 1,
        recordsPerPage: query.options?.pageSize ?? DEFAULT_PAGE_SIZE,
        shownCount: records.length,
        totalRecords: count,
        isLoading,
        isLoadingMore,
        error,
        boundReachedWithMore,
        onPageChange: (page: number) => setOptions({ page }),
        onRecordsPerPageChange: (choice: RecordsPerPageChoice) => {
            setRecordsPerPage(choice);
        },
        onRetry: retry,
    };

    // A paged reveal keeps its row in the middle while the table's layout settles; the last one
    // is released by the next reveal and on unmount.
    const releaseCentering = useRef<(() => void) | null>(null);
    useEffect(
        () => () => {
            releaseCentering.current?.();
            releaseCentering.current = null;
        },
        [],
    );

    /** Scrolls the row of `record`, at `index` among the list's records, to the middle. */
    const revealRow = (record: R, index: number) => {
        releaseCentering.current?.();
        releaseCentering.current = null;
        if (mode === "all") {
            windowing.scrollToIndex(index, "center");
            return;
        }
        const viewport = scrollViewportRef.current;
        if (!viewport) return;
        releaseCentering.current = keepRowCentered(viewport, () =>
            viewport.querySelector<HTMLElement>(`[data-record-id="${record.id}"]`),
        );
    };

    return { tableProps, footerProps, revealRow };
}
