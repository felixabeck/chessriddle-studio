import { Group, Text } from "@mantine/core";
import { createContext, type ReactNode } from "react";
import { SwitchRowProvider, useSwitchRow } from "@/components/common/SwitchRow";
import classes from "./SettingsPage.module.css";

export const SettingLabelContext = createContext<string | undefined>(undefined);

/**
 * One setting: title and description, its control at the end. A row whose only control is a
 * `SettingsSwitch` becomes a switch row (`useSwitchRow`): a click anywhere on it flips the switch.
 * `fullWidthControl` puts the control below the text at the row's full width, without the
 * scrolling wrapper, for a control that is a list of its own switch rows.
 */
export function SettingRow({
  id,
  title,
  description,
  children,
  highlight = false,
  nested = false,
  fullWidthControl = false,
}: {
  id?: string;
  title: string;
  description: string;
  children: ReactNode;
  highlight?: boolean;
  nested?: boolean;
  fullWidthControl?: boolean;
}) {
  const { register, rowClassName, rowProps } = useSwitchRow();

  return (
    <Group
      justify="space-between"
      gap="xl"
      className={rowClassName ? `${classes.item} ${rowClassName}` : classes.item}
      data-setting-id={id}
      data-highlighted={highlight || undefined}
      data-dependent={nested || undefined}
      {...rowProps}
    >
      <div className={classes.settingCopy}>
        <Text className={classes.settingTitle}>{title}</Text>
        <Text size="xs" c="dimmed">
          {description}
        </Text>
      </div>
      <div
        className={
          fullWidthControl
            ? `${classes.settingControl} ${classes.settingControlFull}`
            : classes.settingControl
        }
        aria-label={title}
      >
        <SettingLabelContext.Provider value={title}>
          <SwitchRowProvider value={register}>{children}</SwitchRowProvider>
        </SettingLabelContext.Provider>
      </div>
    </Group>
  );
}
