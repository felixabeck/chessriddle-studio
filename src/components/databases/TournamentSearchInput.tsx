import { tauri } from "@/platform/tauri";
import { CloseButton, Combobox, InputBase, useCombobox } from "@mantine/core";
import { Trophy } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle, Event } from "@/bindings";
import { tournamentLabel } from "./tournamentLabel";
import { type DatabaseNameSearchSource, useDatabaseNameSearch } from "./useDatabaseNameSearch";

/** How many editions the suggestion list shows. */
const TOURNAMENT_SUGGESTIONS = 8;

const tournamentSource: DatabaseNameSearchSource<Event> = {
  lookup: async (file, id, signal) => {
    const response = await tauri.getTournaments(
      file,
      {
        id,
        name: null,
        options: { page: 1, pageSize: 1, skipCount: true, sort: "name", direction: "asc" },
      },
      { signal },
    );
    const event = response.data[0];
    return event?.name ? tournamentLabel(event) : undefined;
  },
  search: async (file, name, signal) =>
    (
      await tauri.getTournaments(
        file,
        {
          name,
          options: {
            page: 1,
            pageSize: TOURNAMENT_SUGGESTIONS,
            skipCount: true,
            sort: "name",
            direction: "asc",
          },
        },
        { signal },
      )
    ).data.filter((event) => event.name),
  label: tournamentLabel,
};

/**
 * Picks one tournament edition by id. Editions of a recurring event share a name, so each
 * suggestion is keyed by id and labelled with its year.
 */
export function TournamentSearchInput({
  value,
  file,
  setValue,
}: {
  value?: number;
  file: DatabaseHandle;
  setValue: (value: number | undefined) => void;
}) {
  const { t } = useTranslation();
  const combobox = useCombobox({ onDropdownClose: () => combobox.resetSelectedOption() });
  const search = useDatabaseNameSearch({ file, value, setValue, source: tournamentSource });

  return (
    <Combobox
      store={combobox}
      onOptionSubmit={(id) => {
        const event = search.data.find((candidate) => String(candidate.id) === id);
        if (event) search.pick(event);
        combobox.closeDropdown();
      }}
    >
      <Combobox.Target>
        <InputBase
          label={t("Databases.Game.Event")}
          placeholder={t("Databases.Game.SearchEvent")}
          leftSection={<Trophy size="1rem" />}
          value={search.text}
          onChange={(event) => {
            search.change(event.currentTarget.value);
            combobox.openDropdown();
            combobox.updateSelectedOptionIndex();
          }}
          onClick={() => combobox.openDropdown()}
          onFocus={() => combobox.openDropdown()}
          onBlur={() => combobox.closeDropdown()}
          rightSection={
            value !== undefined || search.text ? (
              <CloseButton
                size="sm"
                aria-label={t("Databases.Game.ClearEvent")}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => search.change("")}
              />
            ) : null
          }
        />
      </Combobox.Target>
      <Combobox.Dropdown hidden={search.data.length === 0}>
        <Combobox.Options>
          {search.data.map((event) => (
            <Combobox.Option value={String(event.id)} key={event.id}>
              {tournamentLabel(event)}
            </Combobox.Option>
          ))}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
}
