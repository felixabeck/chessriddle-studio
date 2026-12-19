import { Group, Loader, Menu, Text } from "@mantine/core";
import { Check, Ellipsis } from "lucide-react";
import { Fragment, useState, type ReactElement, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import { fitMenuToWindow } from "@/components/common/menuFit";
import { MenuCheckboxItem } from "@/components/common/MenuCheckboxItem";
import { LibraryTypeBadge } from "./presentation";

export const MENU_ICON_SIZE = "0.875rem";

export type LibraryMenuAction = {
  key: string;
  label: string;
  icon: ReactElement;
  onClick: () => void;
  /** What the action does, shown on hover and read out, where the label alone does not say it. */
  explanation?: string;
  disabled?: boolean;
  /** The action opens a dialog, which takes the focus. */
  opensDialog?: boolean;
  /** Present on an action that is switched on and off. */
  checked?: boolean;
};

export type LibraryMenuGroup = { key: string; label?: string; actions: LibraryMenuAction[] };

/** The less frequent actions of the selected Library item, in named groups. */
function LibraryActionsMenu({
  groups,
  pending,
}: {
  groups: readonly LibraryMenuGroup[];
  pending: boolean;
}) {
  const { t } = useTranslation();
  // A dialog focuses its own field, so the menu must not take the focus back from it.
  const [returnFocus, setReturnFocus] = useState(true);
  return (
    <Menu
      position="bottom-end"
      middlewares={fitMenuToWindow("80vh")}
      shadow="md"
      withinPortal
      returnFocus={returnFocus}
      onOpen={() => setReturnFocus(true)}
    >
      <Menu.Target>
        <IconAction
          label={t("Board.Action.More")}
          variant="default"
          size="lg"
          style={{ flexShrink: 0 }}
        >
          {pending ? <Loader size="1rem" aria-hidden /> : <Ellipsis size="1rem" aria-hidden />}
        </IconAction>
      </Menu.Target>
      <Menu.Dropdown
        maw="calc(100vw - 1rem)"
        className="wrap-anywhere"
        style={{ overflowY: "auto" }}
      >
        {groups.map((group, index) => (
          <Fragment key={group.key}>
            {index > 0 && <Menu.Divider />}
            {group.label && <Menu.Label>{group.label}</Menu.Label>}
            {group.actions.map((action) => {
              const shared = {
                leftSection: action.icon,
                disabled: action.disabled,
                "data-tooltip": action.explanation,
                "aria-description": action.explanation,
                onClick: () => {
                  if (action.opensDialog) setReturnFocus(false);
                  action.onClick();
                },
              };
              return action.checked === undefined ? (
                <Menu.Item key={action.key} {...shared}>
                  {action.label}
                </Menu.Item>
              ) : (
                <MenuCheckboxItem
                  key={action.key}
                  {...shared}
                  checked={action.checked}
                  rightSection={
                    action.checked ? <Check size={MENU_ICON_SIZE} aria-hidden /> : undefined
                  }
                >
                  {action.label}
                </MenuCheckboxItem>
              );
            })}
          </Fragment>
        ))}
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * The top of the Library's detail pane, the same for every file and database: the name, what it is,
 * how much it holds, and the ⋯ menu with everything but the everyday actions.
 */
export function LibraryDetailHeader({
  title,
  type,
  meta,
  groups = [],
  pending = false,
}: {
  title: string;
  type?: string;
  meta?: ReactNode;
  groups?: readonly LibraryMenuGroup[];
  /** An action of the item is running. */
  pending?: boolean;
}) {
  return (
    <Group
      justify="space-between"
      align="flex-start"
      wrap="nowrap"
      gap="xs"
      miw={0}
      style={{ flexShrink: 0 }}
      aria-busy={pending || undefined}
      data-library-detail-header
    >
      <Group gap="0.25rem 0.75rem" wrap="wrap" miw={0}>
        <Text fz="xl" fw="bold" miw={0} className="wrap-anywhere">
          {title}
        </Text>
        {type && <LibraryTypeBadge size="md">{type}</LibraryTypeBadge>}
        {meta && (
          <Text c="dimmed" size="sm">
            {meta}
          </Text>
        )}
      </Group>
      {groups.length > 0 && <LibraryActionsMenu groups={groups} pending={pending} />}
    </Group>
  );
}
