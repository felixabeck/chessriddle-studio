import { TextInput, type TextInputProps } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { MAX_VIEW_TEXT } from "@/state/store/database";

/**
 * A free-text filter: typed as a draft, it enters the query on Enter or when the field loses
 * focus, trimmed. With `debounceMs` a pause in typing commits it too, and closing the field
 * commits what was still waiting. Text that `isFilter` does not accept (blank by default) clears
 * the filter.
 */
export function TextFilterInput({
  label,
  labelProps,
  placeholder,
  value,
  onCommit,
  isFilter = (text) => text !== "",
  debounceMs,
}: {
  label: string;
  value: string | null | undefined;
  onCommit: (value: string | undefined) => void;
  isFilter?: (text: string) => boolean;
  debounceMs?: number;
} & Pick<TextInputProps, "labelProps" | "placeholder">) {
  const stored = value ?? undefined;
  const [draft, setDraft] = useState(stored ?? "");
  // The value this field stored last; its return as `value` must not overwrite newer typing.
  const committed = useRef(stored);
  const waiting = useRef<{ timer: ReturnType<typeof setTimeout>; commit: () => void } | null>(null);

  const cancelWaiting = () => {
    if (waiting.current) clearTimeout(waiting.current.timer);
    waiting.current = null;
  };

  useEffect(() => {
    if (stored === committed.current) return;
    committed.current = stored;
    cancelWaiting();
    setDraft(stored ?? "");
  }, [stored]);

  useEffect(
    () => () => {
      const last = waiting.current;
      cancelWaiting();
      last?.commit();
    },
    [],
  );

  const commitText = (typed: string) => {
    cancelWaiting();
    const text = typed.trim();
    const next = isFilter(text) ? text : undefined;
    if (next !== stored) {
      committed.current = next;
      onCommit(next);
    }
    return next;
  };
  const commitDraft = () => setDraft(commitText(draft) ?? "");

  return (
    <TextInput
      label={label}
      labelProps={labelProps}
      placeholder={placeholder}
      maxLength={MAX_VIEW_TEXT}
      value={draft}
      onChange={(event) => {
        const typed = event.currentTarget.value;
        setDraft(typed);
        if (debounceMs === undefined) return;
        cancelWaiting();
        const commitTyped = () => void commitText(typed);
        waiting.current = { timer: setTimeout(commitTyped, debounceMs), commit: commitTyped };
      }}
      onBlur={commitDraft}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) commitDraft();
      }}
    />
  );
}
