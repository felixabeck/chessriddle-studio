import { Select, SimpleGrid, Stack, Text } from "@mantine/core";
import { DateInput } from "@mantine/dates";
import dayjs from "dayjs";
import { type KeyboardEvent, useState } from "react";
import { useTranslation } from "react-i18next";
import { EloRangeSlider } from "@/components/common/EloRangeSlider";
import { PlayerSearchInput } from "@/components/databases/PlayerSearchInput";
import type { DatabaseHandle } from "@/bindings";
import type { ExplorerFilters } from "@/state/explorerFilters";
import { databaseHandleKey } from "@/utils/db";
import { FilterField, PlaysAsControl, YearPresetButtons } from "./filterControls";

// The form lives in a popover: its own dropdowns stay inside it, so using one is not a click
// outside that would close the filters.
const NESTED = { withinPortal: false } as const;

const TABBABLE = "input, button, select, textarea, a[href], [tabindex]:not([tabindex='-1'])";

/** The controls Tab reaches inside `root`, in document order. */
function tabbableIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE)].filter(
    (element) =>
      element.tabIndex >= 0 &&
      !element.hasAttribute("disabled") &&
      !(element instanceof HTMLInputElement && element.type === "hidden"),
  );
}

/**
 * Tab from the form itself, which a player tab's popover focuses first: the popover's focus trap
 * keeps focus inside only from its first or last control, so the form moves to one of them.
 */
function tabIntoForm(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Tab" || event.target !== event.currentTarget) return;
  const controls = tabbableIn(event.currentTarget);
  const control = event.shiftKey ? controls.at(-1) : controls[0];
  if (!control) return;
  event.preventDefault();
  control.focus();
}

/** The filters of one local explorer source. Where they are kept is the caller's binding. */
function LocalFiltersForm({
  database,
  filters,
  setFilters,
  isPlayerTab = false,
}: {
  database: DatabaseHandle | null;
  filters: ExplorerFilters;
  setFilters: (update: (current: ExplorerFilters) => ExplorerFilters) => void;
  /** A player tab: its player, colour and result are set on the tab itself, so the form offers none. */
  isPlayerTab?: boolean;
}) {
  const { t } = useTranslation();
  const databaseKey = database ? databaseHandleKey(database) : undefined;
  const [resultDropdownOpened, setResultDropdownOpened] = useState(false);

  return (
    // The popover focuses its first field on opening. A player tab's form starts with the From
    // date, whose calendar opens on focus, so the form itself takes that focus instead.
    <Stack
      {...(isPlayerTab
        ? {
            "data-autofocus": true,
            tabIndex: -1,
            style: { outline: "none" },
            onKeyDown: tabIntoForm,
          }
        : {})}
    >
      <SimpleGrid cols={2}>
        {!isPlayerTab && (
          <>
            <FilterField label={t("Board.Database.Local.Player")}>
              {database && (
                <PlayerSearchInput
                  key={databaseKey}
                  label={t("Common.Search")}
                  value={filters.player ?? undefined}
                  file={database}
                  setValue={(v) => setFilters((q) => ({ ...q, player: v ?? null }))}
                  withinPortal={false}
                />
              )}
            </FilterField>
            <PlaysAsControl
              value={filters.color}
              onChange={(color) => setFilters((q) => ({ ...q, color }))}
              hasPlayer={filters.player !== null}
            />
          </>
        )}

        <FilterField label={t("Common.From")}>
          <DateInput
            placeholder={t("Common.StartDate")}
            valueFormat="YYYY-MM-DD"
            popoverProps={NESTED}
            clearable
            value={filters.start_date ? dayjs(filters.start_date, "YYYY.MM.DD").toDate() : null}
            onChange={(value) =>
              setFilters((q) => ({
                ...q,
                start_date: value ? dayjs(value).format("YYYY.MM.DD") : undefined,
              }))
            }
          />
          <YearPresetButtons
            onPick={(day) => setFilters((q) => ({ ...q, start_date: day.replaceAll("-", ".") }))}
          />
        </FilterField>
        <FilterField label={t("Common.To")}>
          <DateInput
            placeholder={t("Common.EndDate")}
            valueFormat="YYYY-MM-DD"
            popoverProps={NESTED}
            clearable
            value={filters.end_date ? dayjs(filters.end_date, "YYYY.MM.DD").toDate() : null}
            onChange={(value) =>
              setFilters((q) => ({
                ...q,
                end_date: value ? dayjs(value).format("YYYY.MM.DD") : undefined,
              }))
            }
          />
        </FilterField>

        {!isPlayerTab && (
          <FilterField label={t("Board.Database.Local.Result")}>
            <Select
              // Mantine's non-searchable Select does not assign the combobox role or expanded state.
              role="combobox"
              aria-label={t("Board.Database.Local.Result")}
              attributes={{ input: { "aria-expanded": resultDropdownOpened } }}
              onDropdownOpen={() => setResultDropdownOpened(true)}
              onDropdownClose={() => setResultDropdownOpened(false)}
              data={[
                { value: "any", label: t("Board.Database.Local.Result.Any") },
                {
                  value: "whitewon",
                  label: t("Board.Database.Local.Result.WhiteWon"),
                },
                { value: "draw", label: t("Board.Analysis.Tablebase.Draw") },
                {
                  value: "blackwon",
                  label: t("Board.Database.Local.Result.BlackWon"),
                },
              ]}
              value={filters.result}
              onChange={(v) => {
                if (v === "any" || v === "whitewon" || v === "draw" || v === "blackwon")
                  setFilters((q) => ({ ...q, result: v }));
              }}
              allowDeselect={false}
              comboboxProps={NESTED}
            />
          </FilterField>
        )}
      </SimpleGrid>

      <FilterField label={t("Board.Database.Local.Elo")}>
        <Text c="dimmed" fz="xs">
          {t("Board.Database.Local.Elo.BothPlayers")}
        </Text>
        <EloRangeSlider
          thumbFromLabel={t("Board.Database.Local.Elo.Min")}
          thumbToLabel={t("Board.Database.Local.Elo.Max")}
          value={filters.elo}
          onCommit={(value) => setFilters((q) => ({ ...q, elo: value }))}
        />
      </FilterField>
    </Stack>
  );
}

export default LocalFiltersForm;
