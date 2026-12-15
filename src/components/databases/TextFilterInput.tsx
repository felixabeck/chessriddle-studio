import { TextInput } from "@mantine/core";
import { useEffect, useState } from "react";
import { MAX_VIEW_TEXT } from "@/state/store/database";

/**
 * A free-text list filter: typed as a draft, it enters the query on Enter or when the field
 * loses focus, trimmed. Text that `isFilter` does not accept (blank by default) clears it.
 */
export function TextFilterInput({
  label,
  value,
  onCommit,
  isFilter = (text) => text !== "",
}: {
  label: string;
  value: string | null | undefined;
  onCommit: (value: string | undefined) => void;
  isFilter?: (text: string) => boolean;
}) {
  const [draft, setDraft] = useState(value ?? "");
  useEffect(() => setDraft(value ?? ""), [value]);
  const commit = () => {
    const text = draft.trim();
    const next = isFilter(text) ? text : undefined;
    setDraft(next ?? "");
    if (next !== (value ?? undefined)) onCommit(next);
  };
  return (
    <TextInput
      label={label}
      maxLength={MAX_VIEW_TEXT}
      value={draft}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing) commit();
      }}
    />
  );
}
