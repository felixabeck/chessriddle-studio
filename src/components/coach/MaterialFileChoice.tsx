import { Button, Group, Input, Text } from "@mantine/core";
import { FileText } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ChosenMaterialFile } from "@/bindings";
import { useMaterialFileErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { useMaterialFileSummary } from "./MaterialFileLine";
import { MaterialFileReading, useMaterialFileReading } from "./MaterialFileReading";

/** Drops one choice natively; a choice that holds no file is no error there. */
function discard(choice: string) {
  tauri.coachDiscardChosenMaterialFile(choice).catch((cause: unknown) => {
    console.error("dropping the chosen material file failed", cause);
  });
}

/**
 * The file of a material that does not exist yet. The native side reads it at once and holds it
 * under the identifier this gives each choice. A further choice replaces the file only once it was
 * read; a dismissed, cancelled or failed one leaves it. Closing (`opened` ends) cancels a running
 * reading and drops the file. Whatever a choice ends with, only its own file is ever dropped.
 */
export function useMaterialFileChoice(
  opened: boolean,
  onChosen: (file: ChosenMaterialFile) => void,
) {
  const { t } = useTranslation();
  const errors = useMaterialFileErrorMessages();
  const { reading, cancelling, run, cancel } = useMaterialFileReading();
  const [chosen, setChosen] = useState<{ choice: string; file: ChosenMaterialFile } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const heldRef = useRef<string | null>(null);
  const onChosenRef = useRef(onChosen);
  onChosenRef.current = onChosen;

  /** Takes `next` as the dialog's choice and drops the one before it. */
  const hold = useCallback((next: { choice: string; file: ChosenMaterialFile } | null) => {
    if (heldRef.current) discard(heldRef.current);
    heldRef.current = next?.choice ?? null;
    setChosen(next);
    setError(null);
  }, []);

  useEffect(() => {
    if (!opened) return;
    return () => {
      cancel();
      hold(null);
    };
  }, [opened, cancel, hold]);

  const choose = useCallback(
    () =>
      run(async (signal) => {
        const choice = crypto.randomUUID();
        setError(null);
        try {
          const file = await tauri.coachChooseMaterialFile(choice, t("FilePicker.Documents"), {
            signal,
          });
          if (signal.aborted) return discard(choice);
          hold({ choice, file });
          onChosenRef.current(file);
        } catch (cause) {
          // The reading may have ended natively while the cancel was on its way.
          discard(choice);
          const code = coachErrorCode(cause);
          if (!signal.aborted && code !== "cancelled") setError(errors[code]);
        }
      }),
    [errors, hold, run, t],
  );

  const remove = useCallback(() => hold(null), [hold]);

  return { chosen, reading, cancelling, error, choose, cancel, remove };
}

/** "File" at the head of the "Add material" dialog. */
export function MaterialFileChoice({
  choice,
  disabled,
}: {
  choice: ReturnType<typeof useMaterialFileChoice>;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const summary = useMaterialFileSummary();
  const { chosen, reading, cancelling, error, choose, cancel, remove } = choice;
  return (
    <Input.Wrapper
      labelElement="div"
      label={t("Coach.Training.MaterialDialog.FileLabel")}
      description={t("Coach.Training.MaterialDialog.FileHelper")}
      error={error}
      inputWrapperOrder={["label", "description", "input", "error"]}
    >
      <Group gap="xs" mt={4} mb={error ? 4 : 0} data-testid="training-material-file-choice">
        {chosen && (
          <Text
            size="sm"
            style={{ overflowWrap: "anywhere" }}
            data-testid="training-material-file-chosen"
          >
            {summary(chosen.file)}
          </Text>
        )}
        {reading ? (
          <MaterialFileReading cancelling={cancelling} onCancel={cancel} />
        ) : (
          <>
            <Button
              size={chosen ? "compact-sm" : "xs"}
              variant={chosen ? "subtle" : "default"}
              leftSection={
                chosen ? undefined : <FileText size="1rem" strokeWidth={2} aria-hidden />
              }
              disabled={disabled}
              onClick={() => void choose()}
              data-testid="training-material-file-choose"
            >
              {chosen
                ? t("Coach.Training.Materials.File.Replace")
                : t("Coach.Training.MaterialDialog.FileChoose")}
            </Button>
            {chosen && (
              <Button
                size="compact-sm"
                variant="subtle"
                disabled={disabled}
                onClick={remove}
                data-testid="training-material-file-choice-remove"
              >
                {t("Common.Remove")}
              </Button>
            )}
          </>
        )}
      </Group>
    </Input.Wrapper>
  );
}
