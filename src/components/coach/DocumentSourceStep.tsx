import { Button, Group, Paper, Stack, Text, Textarea } from "@mantine/core";
import { ClipboardPaste, FileText, X } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoachConnectionHandle, CoachError } from "@/bindings";
import {
  AiModelButton,
  aiSelectionHint,
  useAiModelSelection,
} from "@/components/panels/coach/AiModelSelection";
import { AiSelectionHint } from "@/components/panels/coach/AiSelectionHint";
import { useImportErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import type { ImportSource } from "@/state/noteImport";
import { type ImportPart, MAX_IMPORT_TEXT_BYTES, splitIntoParts } from "@/utils/coach/importParts";
import { utf8ByteLength } from "@/utils/coach/notebook";

/**
 * The connection, model and effort a document import reads with, fixed when the reading starts,
 * and the provider's name the buttons that send something name.
 */
export type ImportTarget = {
  connection: CoachConnectionHandle;
  model: string;
  effort: string | null;
  provider: string;
};

type SourceMode = "choose" | "paste";

/** The codes the pick-and-read command answers with a text of their own. */
const PICK_CODES: ReadonlySet<CoachError> = new Set([
  "documentUnsupported",
  "documentTooLarge",
  "documentUnreadable",
  "unavailable",
]);

function formatSize(bytes: number, language: string | undefined): string {
  const kilobytes = Math.max(1, Math.round(bytes / 1024));
  return new Intl.NumberFormat(language, { style: "unit", unit: "kilobyte" }).format(kilobytes);
}

/**
 * The two ways a document import starts (Coach 5a, I1; shared with the tracking-sheet import): a
 * file read once through the picker, or pasted text; then the size, the number of parts and the
 * one button that names the provider. Nothing is sent before that button. `children` stand above
 * that button (the tracking-sheet import's choice of games), and `canStart` holds it back while
 * they are not ready.
 */
export function DocumentSourceStep({
  provider,
  testIdPrefix,
  readLabel,
  canStart = true,
  split = splitIntoParts,
  children,
  onStart,
}: {
  provider: string;
  testIdPrefix: string;
  readLabel: string;
  canStart?: boolean;
  /** How the document is cut into the parts sent one by one. */
  split?: (text: string) => ImportPart[];
  children?: ReactNode;
  onStart: (source: ImportSource, parts: ImportPart[], target: ImportTarget) => void;
}) {
  const { t, i18n } = useTranslation();
  const errors = useImportErrorMessages();
  const modelSelection = useAiModelSelection();
  const { chosen } = modelSelection;
  const [mode, setMode] = useState<SourceMode>("choose");
  const [source, setSource] = useState<ImportSource | null>(null);
  const [pasted, setPasted] = useState("");
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const id = (name: string) => `${testIdPrefix}-${name}`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  const chooseFile = useCallback(async () => {
    if (controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setPicking(true);
    setPickError(null);
    try {
      const document = await tauri.coachPickDocument(t("FilePicker.Documents"), {
        signal: controller.signal,
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      setSource({
        kind: "file",
        name: document.name,
        text: document.text,
        cut: document.cut,
        pictures: document.pictures,
        picturesLeftOut: document.picturesLeftOut,
      });
      setMode("choose");
    } catch (cause) {
      if (!mountedRef.current || controller.signal.aborted) return;
      const code = coachErrorCode(cause);
      // A closed picker says nothing; any other failure keeps the earlier source. The reader's
      // own codes and `unavailable` have their texts; any other code (such as the boundary's
      // fallback for an answer outside the vocabulary) reads as a file that could not be opened,
      // never as a provider's failure.
      if (code === "cancelled") return;
      setPickError(PICK_CODES.has(code) ? errors[code] : t("Coach.Import.PickFailed"));
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
      if (mountedRef.current) setPicking(false);
    }
  }, [errors, t]);

  const pastedBytes = useMemo(() => utf8ByteLength(pasted), [pasted]);
  const pastedTooLong = pastedBytes > MAX_IMPORT_TEXT_BYTES;
  const shown = useMemo<ImportSource | null>(() => {
    if (mode !== "paste") return source;
    return pasted.trim() !== "" && !pastedTooLong ? { kind: "pasted", text: pasted } : null;
  }, [mode, pasted, pastedTooLong, source]);
  const parts = useMemo(() => (shown ? split(shown.text) : []), [shown, split]);
  const selectionHint = aiSelectionHint(modelSelection, errors, t);

  return (
    <Stack gap="md" data-testid={id("source")}>
      <Group gap="xs" wrap="wrap">
        <Button
          variant={mode === "choose" ? "default" : "subtle"}
          leftSection={<FileText size="1rem" aria-hidden />}
          loading={picking}
          onClick={() => void chooseFile()}
          data-testid={id("choose-file")}
        >
          {source?.kind === "file"
            ? t("Coach.Import.ChooseOtherFile")
            : t("Coach.Import.ChooseFile")}
        </Button>
        <Button
          variant={mode === "paste" ? "default" : "subtle"}
          leftSection={<ClipboardPaste size="1rem" aria-hidden />}
          disabled={picking}
          onClick={() => setMode("paste")}
          data-testid={id("paste-text")}
        >
          {t("Coach.Import.PasteText")}
        </Button>
      </Group>
      <Text size="xs" c="dimmed">
        {t("Coach.Import.Formats")}
      </Text>
      {pickError && (
        <Text size="sm" c="danger" role="alert" data-testid={id("pick-error")}>
          {pickError}
        </Text>
      )}

      {mode === "paste" && (
        <Textarea
          label={t("Coach.Import.PasteLabel")}
          autosize
          minRows={6}
          maxRows={14}
          value={pasted}
          onChange={(event) => setPasted(event.currentTarget.value)}
          error={
            pastedTooLong
              ? t("Coach.Import.PastedTooLong", {
                  size: formatSize(MAX_IMPORT_TEXT_BYTES, i18n?.language),
                })
              : undefined
          }
          data-testid={id("paste-field")}
        />
      )}

      {mode === "choose" && source?.kind === "file" && (
        <Paper variant="inset" withBorder radius="md" p="sm" data-testid={id("file")}>
          <Group gap="xs" justify="space-between" wrap="nowrap" align="flex-start">
            <Stack gap={2} style={{ minWidth: 0 }}>
              <Text size="sm" fw={500} style={{ overflowWrap: "anywhere" }}>
                {source.name}
              </Text>
              {source.cut && (
                <Text size="xs" c="dimmed" data-testid={id("file-cut")}>
                  {t("Coach.Import.FileCut", {
                    size: formatSize(MAX_IMPORT_TEXT_BYTES, i18n?.language),
                  })}
                </Text>
              )}
            </Stack>
            <Button
              size="compact-sm"
              variant="subtle"
              color="gray"
              leftSection={<X size="0.875rem" aria-hidden />}
              style={{ flexShrink: 0 }}
              onClick={() => setSource(null)}
              data-testid={id("file-remove")}
            >
              {t("Coach.Import.RemoveFile")}
            </Button>
          </Group>
        </Paper>
      )}

      {shown && (
        <Stack gap="sm" data-testid={id("ready")}>
          <Text size="sm" data-testid={id("summary")}>
            {parts.length === 0
              ? t("Coach.Import.NoText")
              : t("Coach.Import.Summary", {
                  size: formatSize(utf8ByteLength(shown.text), i18n?.language),
                  count: parts.length,
                })}
          </Text>
          {children}
          <Group gap="xs" wrap="wrap" justify="space-between">
            <AiModelButton state={modelSelection} errors={errors} position="top-start" />
            <Button
              disabled={!canStart || parts.length === 0 || !chosen.connection || !chosen.model}
              onClick={() => {
                if (!canStart || !shown || !chosen.connection || !chosen.model) return;
                onStart(shown, parts, {
                  connection: chosen.connection.handle,
                  model: chosen.model.id,
                  effort: chosen.effort,
                  provider,
                });
              }}
              data-testid={id("read")}
            >
              {readLabel}
            </Button>
          </Group>
          {selectionHint && (
            <AiSelectionHint text={selectionHint} onRetry={modelSelection.reconnect} />
          )}
        </Stack>
      )}
    </Stack>
  );
}
