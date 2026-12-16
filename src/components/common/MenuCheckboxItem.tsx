import { Menu, type MenuItemProps } from "@mantine/core";
import type { ComponentPropsWithoutRef } from "react";

type MenuCheckboxItemProps = MenuItemProps &
  Omit<
    ComponentPropsWithoutRef<"button">,
    keyof MenuItemProps | "role" | "aria-checked" | "title"
  > & {
    checked: boolean;
  };

/**
 * A menu item that is switched on and off and announces its state. Mantine's `Menu.Item` writes
 * `role="menuitem"` after its own props, so a `role` prop is lost; the root element is rendered
 * here to set the role last. The visible check mark stays with the caller.
 */
export function MenuCheckboxItem({ checked, ...props }: MenuCheckboxItemProps) {
  return (
    <Menu.Item
      {...props}
      aria-checked={checked}
      renderRoot={(rootProps: ComponentPropsWithoutRef<"button">) => (
        <button {...rootProps} role="menuitemcheckbox" />
      )}
    />
  );
}
