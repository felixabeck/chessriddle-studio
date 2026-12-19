import { Flex, Menu, Select, Text } from "@mantine/core";
import { Plus, X } from "lucide-react";
import type { TFunction } from "i18next";
import { Fragment, type ReactNode } from "react";
import { IconAction } from "@/components/common/IconAction";

export type SelectItem = { value: string; label: string; disabled?: boolean };
export type SelectGroup = { group: string; items: SelectItem[] };

/** The height of the sources' size "sm" select, so a titled source lines up with a selectable one. */
const SOURCE_SELECT_HEIGHT = 36;
/**
 * The cap on the open source list: room for a handful of databases plus the two Lichess sources
 * below them, which Mantine's 220 px default cut off; a longer list still scrolls.
 */
const SOURCE_LIST_MAX_HEIGHT = 420;

/** A source that cannot be exchanged: its title where a selectable source has its select. */
export function TitledSource({ title }: { title: string }) {
  return (
    <Flex align="center" flex={1} miw={0} h={SOURCE_SELECT_HEIGHT}>
      <Text fz="sm" fw={600} truncate data-tooltip={title}>
        {title}
      </Text>
    </Flex>
  );
}

export function SourceSelect({
  data,
  value,
  choose,
  placeholder,
  name,
}: {
  data: SelectItem[] | SelectGroup[];
  value: string | null;
  choose: (value: string | null) => void;
  placeholder?: string;
  name?: string;
}) {
  return (
    <Select
      data={data}
      value={value}
      onChange={choose}
      placeholder={placeholder}
      aria-label={name}
      size="sm"
      flex={1}
      miw={0}
      allowDeselect={false}
      maxDropdownHeight={SOURCE_LIST_MAX_HEIGHT}
    />
  );
}

export function RemoveAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <IconAction label={label} variant="subtle" size="sm" onClick={onClick}>
      <X size="0.875rem" />
    </IconAction>
  );
}

/** The source lists' groups in their fixed order; an empty group is left out. */
export function groupedChoices(
  t: TFunction,
  local: SelectItem[],
  bookItems: SelectItem[],
  online: SelectItem[],
): SelectGroup[] {
  return [
    ...(local.length > 0 ? [{ group: t("Board.Database.Databases"), items: local }] : []),
    ...(bookItems.length > 0
      ? [{ group: t("Board.Database.OpeningBooks"), items: bookItems }]
      : []),
    ...(online.length > 0 ? [{ group: t("Board.Database.Online"), items: online }] : []),
  ];
}

/** The plus menu that adds a source, its choices in the source lists' groups. */
export function AddSourceMenu({
  label,
  groups,
  choose,
  findPlayerItem,
}: {
  label: string;
  groups: SelectGroup[];
  choose: (value: string) => void;
  findPlayerItem?: ReactNode;
}) {
  return (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <IconAction label={label} variant="subtle" size="sm">
          <Plus size="0.875rem" />
        </IconAction>
      </Menu.Target>
      <Menu.Dropdown>
        {groups.map((group) => (
          <Fragment key={group.group}>
            <Menu.Label>{group.group}</Menu.Label>
            {group.items.map((choice) => (
              <Menu.Item
                key={choice.value}
                disabled={choice.disabled}
                onClick={() => choose(choice.value)}
              >
                {choice.label}
              </Menu.Item>
            ))}
          </Fragment>
        ))}
        {findPlayerItem}
      </Menu.Dropdown>
    </Menu>
  );
}
