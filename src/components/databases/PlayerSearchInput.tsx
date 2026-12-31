import { tauri } from "@/platform/tauri";
import { Autocomplete } from "@mantine/core";
import { Search } from "lucide-react";
import type { ReactNode } from "react";
import type { DatabaseHandle, Player } from "@/bindings";
import { query_players } from "@/utils/db";
import classes from "./SideInput.module.css";
import { type DatabaseNameSearchSource, useDatabaseNameSearch } from "./useDatabaseNameSearch";

export const playerSource: DatabaseNameSearchSource<Player> = {
  // `get_player` is not a cancellable native read; the hook's version guard drops a late answer.
  lookup: async (file, id) => (await tauri.getPlayer(file, id))?.name ?? undefined,
  search: async (file, name, signal) =>
    (
      await query_players(
        file,
        {
          name,
          options: { page: 1, pageSize: 5, skipCount: true, sort: "elo", direction: "desc" },
        },
        { signal },
      )
    ).data,
  label: (player) => player.name ?? "",
};

export function PlayerSearchInput({
  label,
  value,
  file,
  rightSection,
  setValue,
  onNameChange,
  isField,
  takesFocus,
  withinPortal,
}: {
  label: string;
  value?: number;
  file: DatabaseHandle;
  rightSection?: ReactNode;
  setValue: (val: number | undefined) => void;
  /** The chosen player's name, `null` while the text names none. */
  onNameChange?: (name: string | null) => void;
  /** A field of a dialog: `label` stands above it, where it stays once the field is filled. */
  isField?: boolean;
  /** The dialog opens with the cursor in this field. */
  takesFocus?: boolean;
  /** `false` keeps the suggestions inside an enclosing popover, so a pick does not close it. */
  withinPortal?: boolean;
}) {
  const search = useDatabaseNameSearch({ file, value, setValue, source: playerSource });
  return (
    <Autocomplete
      value={search.text}
      data={[...new Set(search.data.flatMap((player) => player.name ?? []))]}
      // The database compares names its own way ("Strasse" finds "Straße"): its answer stands.
      filter={({ options }) => options}
      onChange={(typed) => {
        const match = search.data.find((player) => player.name === typed);
        search.change(typed, match);
        onNameChange?.(match ? typed : null);
      }}
      rightSection={rightSection}
      classNames={rightSection ? { root: classes.field, wrapper: classes.inputWrapper } : undefined}
      leftSection={<Search size="1rem" />}
      {...(isField ? { label } : { placeholder: label })}
      data-autofocus={takesFocus || undefined}
      comboboxProps={withinPortal === undefined ? undefined : { withinPortal }}
    />
  );
}
