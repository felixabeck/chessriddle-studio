import { Group, Switch, Text } from "@mantine/core";
import {
  createContext,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import classes from "./SwitchRow.module.css";

/**
 * A row whose only control is an on/off switch hands that switch's input to the row, so a click
 * anywhere on the row flips it, as a label would. Rows with other controls never register one.
 */
const SwitchRowContext = createContext<((input: HTMLInputElement | null) => void) | null>(null);

// A click on any of these inside the row is that element's own action, never a toggle. The
// switch's input and its track label are among them, so a click on the switch flips it once.
const OWN_ACTION_SELECTOR = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "label",
  "[contenteditable='true']",
  "[role='button']",
  "[role='link']",
  "[role='checkbox']",
  "[role='switch']",
  "[role='menuitem']",
  "[role='tab']",
].join(",");

/**
 * The click-anywhere behaviour of a switch row, for rows that lay themselves out (Settings) and
 * for `SwitchRow`. Spread `rowProps` on the row, add `rowClassName` to its classes, and provide
 * `register` through `SwitchRowProvider` around the row's control. Pointer convenience only: the
 * switch itself stays the one keyboard and screen-reader target, so the row adds no tab stop.
 */
export function useSwitchRow() {
  const [input, setInput] = useState<HTMLInputElement | null>(null);

  const onClick = useCallback(
    (event: MouseEvent<HTMLElement>) => {
      if (!input || input.disabled) return;
      const target = event.target;
      if (target instanceof Element) {
        const ownAction = target.closest(OWN_ACTION_SELECTOR);
        if (ownAction && event.currentTarget.contains(ownAction)) return;
      }
      // Dragging across the description to select it is not a request to flip the switch.
      if (event.currentTarget.ownerDocument.getSelection()?.isCollapsed === false) return;
      input.click();
    },
    [input],
  );

  return {
    register: setInput,
    rowClassName: input ? classes.row : undefined,
    rowProps: input ? { "data-switch-row": true, onClick } : {},
  };
}

export const SwitchRowProvider = SwitchRowContext.Provider;

/**
 * The switch every switch row uses: one size, On/Off in the track. Inside a row it registers
 * with that row; on its own it is a plain switch.
 */
export function RowSwitch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** The accessible name of the switch. */
  label: string | undefined;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const register = useContext(SwitchRowContext);
  return (
    <Switch
      ref={register ?? undefined}
      aria-label={label}
      onLabel={t("Common.On")}
      offLabel={t("Common.Off")}
      size="lg"
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.currentTarget.checked)}
    />
  );
}

interface RowTextProps {
  label: string;
  description?: ReactNode;
  badges?: ReactNode;
  /** Further lines under the description, such as a status. */
  children?: ReactNode;
  /** Spacing and separators of the surrounding list. */
  className?: string;
  "data-testid"?: string;
}

/**
 * The layout of a switch row with any control at its end. A list that shows a row whose switch
 * is replaced by another action (a missing Coach source offers Remove) uses it, so that row
 * lines up and wraps like its switch rows; it is not clickable.
 */
export function SwitchRowLayout({
  label,
  description,
  badges,
  children,
  className,
  "data-testid": testId,
  end,
  rowClassName,
  rowProps,
}: RowTextProps & {
  end: ReactNode;
  rowClassName?: string;
  rowProps?: ReturnType<typeof useSwitchRow>["rowProps"];
}) {
  const title = (
    <Text size="sm" fw={500} className="wrap-anywhere">
      {label}
    </Text>
  );
  return (
    <div
      className={[classes.layout, rowClassName, className].filter(Boolean).join(" ")}
      data-testid={testId}
      {...rowProps}
    >
      <div className={classes.copy}>
        {badges ? (
          <Group gap="xs" wrap="wrap">
            {title}
            {badges}
          </Group>
        ) : (
          title
        )}
        {description && (
          <Text size="xs" c="dimmed">
            {description}
          </Text>
        )}
        {children}
      </div>
      {end}
    </div>
  );
}

/**
 * A complete switch row: label, optional badges beside it, optional description and further
 * lines below, and the switch at the end. The whole row flips the switch.
 */
export function SwitchRow({
  switchLabel,
  checked,
  onChange,
  disabled,
  ...text
}: RowTextProps & {
  /** The switch's accessible name, when it says more than the visible label. */
  switchLabel?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const { register, rowClassName, rowProps } = useSwitchRow();
  return (
    <SwitchRowLayout
      {...text}
      rowClassName={rowClassName}
      rowProps={rowProps}
      end={
        <SwitchRowProvider value={register}>
          <RowSwitch
            checked={checked}
            onChange={onChange}
            label={switchLabel ?? text.label}
            disabled={disabled}
          />
        </SwitchRowProvider>
      }
    />
  );
}
