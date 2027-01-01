import { libraryButtonProps } from "@/components/library/presentation";
import { Button, Radio, Stack, TextInput } from "@mantine/core";
import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import AppModal from "../common/AppModal";
import { DialogSaveAlert } from "../common/DialogSaveAlert";

// At 320px/200% the default modal clipped the type Select's "Repertoire"; below this width the
// Library's dialogs go full-screen. The threshold follows the app font scale, in scaled root-em.
export const COMPACT_DIALOG_WIDTH_EM = 30;

/** A Library name prompt: create or rename a file or folder, with optional extra fields. */
export function NameDialog({
  opened,
  title,
  name,
  onNameChange,
  error,
  pending,
  fullScreen,
  inputRef,
  allowUnchangedBlank = false,
  onClose,
  onSubmit,
  children,
}: {
  opened: boolean;
  title: string;
  name: string;
  onNameChange: (name: string) => void;
  error?: ReactNode;
  pending: boolean;
  fullScreen: boolean;
  inputRef?: RefObject<HTMLInputElement | null>;
  allowUnchangedBlank?: boolean;
  onClose: () => void;
  onSubmit: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation();
  const [blankError, setBlankError] = useState(false);
  const initialName = useRef(name);
  const wasOpened = useRef(false);
  if (opened && !wasOpened.current) {
    initialName.current = name;
  }
  wasOpened.current = opened;
  useEffect(() => {
    if (!opened) setBlankError(false);
  }, [opened]);
  return (
    <AppModal
      opened={opened}
      fullScreen={fullScreen}
      onClose={onClose}
      pending={pending}
      title={title}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (pending) return;
          if (!name.trim() && !(allowUnchangedBlank && name === initialName.current)) {
            setBlankError(true);
            return;
          }
          setBlankError(false);
          onSubmit();
        }}
      >
        <Stack miw={0}>
          <TextInput
            miw={0}
            ref={inputRef}
            autoFocus
            data-autofocus
            label={t("Common.Name", { defaultValue: "Name" })}
            value={name}
            onChange={(event) => {
              if (blankError) setBlankError(false);
              onNameChange(event.currentTarget.value);
            }}
            error={blankError ? t("Common.RequireName") : error}
          />
          {children}
          <Button type="submit" miw={0} {...libraryButtonProps} disabled={pending}>
            {t("Common.Confirm", { defaultValue: "Confirm" })}
          </Button>
        </Stack>
      </form>
    </AppModal>
  );
}

/** A Library destination picker: move a file, database or folder into one of `destinations`. */
export function MoveDialog({
  opened,
  title,
  destinations,
  value,
  onChange,
  pending,
  error,
  fullScreen,
  onClose,
  onConfirm,
}: {
  opened: boolean;
  title: string;
  destinations: readonly { key: string; label: string }[];
  value: string | null;
  onChange: (key: string) => void;
  pending: boolean;
  error?: string;
  fullScreen: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AppModal
      opened={opened}
      fullScreen={fullScreen}
      onClose={onClose}
      pending={pending}
      title={title}
    >
      <Stack miw={0}>
        <Radio.Group
          miw={0}
          classNames={{ label: "wrap-anywhere" }}
          styles={{ label: { minWidth: 0 } }}
          label={t("Files.DestinationFolder", { defaultValue: "Destination folder" })}
          value={value ?? ""}
          onChange={onChange}
        >
          <Stack miw={0} mt="xs">
            {destinations.map((entry) => (
              <Radio
                key={entry.key}
                miw={0}
                value={entry.key}
                label={entry.label}
                classNames={{ label: "wrap-anywhere" }}
                styles={{ labelWrapper: { minWidth: 0 }, label: { minWidth: 0 } }}
              />
            ))}
          </Stack>
        </Radio.Group>
        {error && <DialogSaveAlert>{error}</DialogSaveAlert>}
        <Button
          miw={0}
          {...libraryButtonProps}
          px="xs"
          disabled={!value || pending}
          onClick={onConfirm}
        >
          {t("Files.Move", { defaultValue: "Move" })}
        </Button>
      </Stack>
    </AppModal>
  );
}
