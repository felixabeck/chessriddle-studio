import {
  CheckIcon,
  Combobox,
  type ComboboxProps,
  InputBase,
  type InputBaseProps,
  useCombobox,
} from "@mantine/core";
import cx from "clsx";
import inputClasses from "@/styles/Input.module.css";
import classes from "./SettingsMultiSelect.module.css";

/** Cannot be an option's own value. */
const ALL = "\0all";
/**
 * Keeps the list inside the window, where it scrolls. It is never squeezed below a few options:
 * such a list opens on the field's other side instead.
 */
const FIT_TO_WINDOW: ComboboxProps["middlewares"] = {
  size: {
    padding: 8,
    apply: ({ availableHeight, elements }) => {
      elements.floating.style.maxHeight = `max(8rem, ${availableHeight}px)`;
    },
  },
};

export interface MultiSelectOption<Value extends string> {
  value: Value;
  label: string;
}

type SettingsMultiSelectProps<Value extends string> = Pick<
  InputBaseProps,
  "label" | "pt" | "size" | "className" | "styles"
> & {
  /** Names the filter where no visible `label` does. */
  "aria-label"?: string;
  /** The first entry, ticked while no option is. */
  allLabel: string;
  /** In display order. */
  options: readonly MultiSelectOption<Value>[];
  value: readonly Value[];
  onChange: (next: Value[]) => void;
  dropdownClassName?: string;
  comboboxProps?: Pick<ComboboxProps, "width">;
};

/**
 * A drop-down that takes any combination of its options, none ticked meaning all. It is built
 * like Mantine's Select: a read-only input, so it gets the same fill, focus and keys as the
 * Selects beside it. The list stays open while options are ticked. Ticked options carry
 * `aria-checked`, because Mantine moves `aria-selected` along with the keyboard highlight.
 */
export default function SettingsMultiSelect<Value extends string>({
  label,
  "aria-label": ariaLabel,
  allLabel,
  options,
  value,
  onChange,
  dropdownClassName,
  comboboxProps,
  size,
  ...inputProps
}: SettingsMultiSelectProps<Value>) {
  const combobox = useCombobox({
    onDropdownClose: () => combobox.resetSelectedOption(),
    onDropdownOpen: () => combobox.updateSelectedOptionIndex("active"),
  });

  // Ticked options are named and reported in display order, whatever order they were ticked in.
  const ticked = options.filter((option) => value.includes(option.value));
  const summary = ticked.length === 0 ? allLabel : ticked.map((option) => option.label).join(", ");

  return (
    <Combobox
      store={combobox}
      size={size}
      {...comboboxProps}
      middlewares={FIT_TO_WINDOW}
      onOptionSubmit={(submitted) => {
        // "All" ticks nothing; an option flips its own tick.
        const next =
          submitted === ALL
            ? []
            : options.filter(
                (option) => value.includes(option.value) !== (option.value === submitted),
              );
        onChange(next.map((option) => option.value));
      }}
    >
      <Combobox.Target targetType="button" autoComplete="off">
        <InputBase
          readOnly
          pointer
          size={size}
          {...inputProps}
          label={label}
          aria-label={ariaLabel}
          data-tooltip={summary}
          value={summary}
          classNames={{ input: inputClasses.trigger }}
          rightSection={<Combobox.Chevron />}
          rightSectionPointerEvents="none"
          onClick={() => combobox.toggleDropdown()}
          // Options keep the focus on the input while clicked, so blurring means leaving the filter.
          onBlur={() => combobox.closeDropdown()}
        />
      </Combobox.Target>
      <Combobox.Dropdown className={cx(classes.dropdown, dropdownClassName)}>
        <Combobox.Options
          className={classes.options}
          aria-label={ariaLabel ?? (typeof label === "string" ? label : undefined)}
          aria-multiselectable
        >
          {[{ value: ALL, label: allLabel }, ...options].map((option) => {
            const checked =
              option.value === ALL ? ticked.length === 0 : ticked.some((o) => o === option);
            return (
              <Combobox.Option
                key={option.value}
                value={option.value}
                active={checked}
                aria-checked={checked}
                className={Combobox.classes.optionsDropdownOption}
              >
                {checked && <CheckIcon className={Combobox.classes.optionsDropdownCheckIcon} />}
                <span>{option.label}</span>
              </Combobox.Option>
            );
          })}
        </Combobox.Options>
      </Combobox.Dropdown>
    </Combobox>
  );
}
