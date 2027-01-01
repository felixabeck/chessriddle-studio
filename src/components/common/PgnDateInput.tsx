import { Combobox, TextInput, useCombobox } from "@mantine/core";
import { Calendar } from "@mantine/dates";
import { type KeyboardEvent, useRef, useState } from "react";
import { useFocusedFieldCommit } from "@/hooks/useFocusedFieldCommit";
import { pressedKey } from "@/utils/hotkeys";
import { isPlainEscape } from "@/utils/keyboardOwnership";
import { canonicalPgnDate } from "@/utils/pgnDate";
import { parseTypedPgnDate, pgnDateToCalendarDate } from "@/utils/typedPgnDate";
import { useLocalizedCalendarProps } from "./localizedCalendarProps";
import { useFieldDraft } from "./useFieldDraft";

const UNKNOWN_DATE = "????.??.??";

/** Text that names no part of a date: only question marks, dots and spaces, or nothing. */
const isUnknownDate = (text: string) => /^[?.\s]*$/.test(text);

/** Keys whose chords edit the text or move in it; every other chord may save or leave the game. */
const TEXT_CHORD_KEYS = new Set([
  "a",
  "c",
  "v",
  "x",
  "y",
  "z",
  "backspace",
  "delete",
  "home",
  "end",
  "left",
  "right",
  "up",
  "down",
]);

/**
 * The PGN date of a game: a text field that also holds partial dates (`1972.??.??`), with a
 * calendar to pick a full one. The typed text is stored when the player leaves the field, presses
 * Enter or Escape (which closes the calendar), or uses a shortcut such as Save. It is never stored
 * halfway: only a full date that no further key can continue is stored at once. Text that is no date is not stored, and leaving the field brings the stored date back.
 */
export function PgnDateInput({
  value,
  documentId,
  onChange,
  readOnly,
  inputClassName,
  "aria-label": ariaLabel,
}: {
  value: string | null | undefined;
  documentId: number | string;
  onChange: (date: string | undefined) => void;
  readOnly: boolean;
  inputClassName?: string;
  "aria-label": string;
}) {
  const [opened, setOpened] = useState(false);
  const calendarProps = useLocalizedCalendarProps();
  const stored = value && !isUnknownDate(value) ? canonicalPgnDate(value) : "";
  const field = useFieldDraft(stored, documentId);

  const changeOpened = (next: boolean) => {
    if (next === opened || (next && readOnly)) return;
    setOpened(next);
  };
  const combobox = useCombobox({ opened, onOpenedChange: changeOpened });
  const store = (date: string) => {
    if (date !== stored) onChange(date === "" ? undefined : date);
  };
  /** Stores the typed text if it is a date or empty; other text stays a draft. */
  const commit = () => {
    if (field.draft === null) return;
    const date = isUnknownDate(field.draft) ? "" : parseTypedPgnDate(field.draft);
    if (date === null) return;
    field.end();
    store(date);
  };

  const inputRef = useRef<HTMLInputElement>(null);
  useFocusedFieldCommit(inputRef, commit);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    const escape = isPlainEscape(event.nativeEvent);
    // A modifier alone is no chord yet.
    const key = pressedKey(event.nativeEvent);
    const chord = (event.ctrlKey || event.metaKey) && key !== null && !TEXT_CHORD_KEYS.has(key);
    if (event.key === "Enter" || escape || chord) commit();
    if (escape) changeOpened(false);
  };

  const shownDate = parseTypedPgnDate(field.text);
  const calendarDate = pgnDateToCalendarDate(shownDate);
  // The month the calendar opens on; it follows the typed date.
  const calendarMonth = shownDate?.slice(0, 4).includes("?")
    ? undefined
    : shownDate?.slice(0, 7).replace("??", "01").replace(".", "-").concat("-01");

  return (
    // Not AppPopover: that one moves the focus into its dropdown, and here the player keeps typing.
    <Combobox
      store={combobox}
      disabled={readOnly}
      position="bottom-start"
      width="max-content"
      keepMounted={false}
    >
      <Combobox.DropdownTarget>
        <TextInput
          ref={inputRef}
          variant="unstyled"
          autoComplete="off"
          placeholder={UNKNOWN_DATE}
          aria-label={ariaLabel}
          classNames={{ input: inputClassName }}
          value={field.text}
          readOnly={readOnly}
          onChange={(event) => {
            const text = event.currentTarget.value;
            changeOpened(true);
            const date = parseTypedPgnDate(text);
            // A day of one digit at the end (`2024.05.1`) may still become another one.
            if (date !== null && pgnDateToCalendarDate(date) !== null && !/\D\d$/.test(text)) {
              field.type(text, date);
              store(date);
            } else {
              field.type(text);
            }
          }}
          onFocus={() => changeOpened(true)}
          onClick={() => changeOpened(true)}
          onBlur={() => {
            changeOpened(false);
            commit();
            field.end();
          }}
          onKeyDown={handleKeyDown}
          // The Escape that closes the calendar must not also close a dialog around it (AppModal).
          data-mantine-stop-propagation={opened || undefined}
        />
      </Combobox.DropdownTarget>
      {/* A press in the calendar keeps the focus in the field, so it is no blur. The padding is a
          popover's: a Combobox leaves only the 4px that suit a list of options. */}
      <Combobox.Dropdown
        data-dates-dropdown
        px="md"
        py="sm"
        onMouseDown={(event) => event.preventDefault()}
      >
        <Calendar
          key={calendarMonth}
          __preventFocus
          defaultDate={calendarMonth}
          {...calendarProps}
          getYearControlProps={(year) => ({
            selected: calendarDate?.slice(0, 4) === year.slice(0, 4),
          })}
          getMonthControlProps={(month) => ({
            ...calendarProps.getMonthControlProps(month),
            selected: calendarDate?.slice(0, 7) === month.slice(0, 7),
          })}
          getDayProps={(day) => ({
            selected: day === calendarDate,
            // Picking the chosen day again clears the date, unless the text is being edited.
            onClick: () => {
              const deselect = field.draft === null && day === calendarDate;
              field.end();
              store(deselect ? "" : day.replaceAll("-", "."));
              changeOpened(false);
            },
          })}
        />
      </Combobox.Dropdown>
    </Combobox>
  );
}
