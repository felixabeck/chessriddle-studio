import { Button, Group, Paper, Stack, Text, Textarea } from "@mantine/core";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { ClipboardPaste, FileText, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoachError } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import {
  AiConnectionGate,
  AiModelButton,
  aiSelectionHint,
  useAiModelSelection,
} from "@/components/panels/coach/AiModelSelection";
import { AiSelectionHint } from "@/components/panels/coach/AiSelectionHint";
import { useImportErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { useTabCommands } from "@/components/tabs/TabCommands";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { assistantDockModeAtom, assistantPanelOpenAtom } from "@/state/coachAvailability";
import { noteImportOpenAtom } from "@/state/noteImport";
import { personalCoachNoticeAcceptedAtom } from "@/state/personalCoach";
import { requestSettingsNavigation } from "@/state/settingsNavigation";
import { MAX_IMPORT_TEXT_BYTES, splitIntoParts, utf8Length } from "@/utils/coach/importParts";

/** What the import reads: a picked file's text or pasted text. */
export type ImportSource =
  | { kind: "file"; name: string; text: string; cut: boolean }
  | { kind: "pasted"; text: string };

type SourceMode = "choose" | "paste";

/** The codes the pick-and-read command answers with a text of their own. */
const PICK_CODES: ReadonlySet<CoachError> = new Set([
  "documentUnsupported",
  "documentTooLarge",
  "documentUnreadable",
  "unavailable",
]);

/**
 * "Import notes…" (Coach step 5a, I1): the dialog with the states of a place that needs a
 * connection, the two ways in (a file or pasted text), the size and the number of parts, and the
 * one button that names the provider. Nothing is sent before that button.
 */
export function NoteImportDialog() {
  const { t } = useTranslation();
  const [opened, setOpened] = useAtom(noteImportOpenAtom);
  return (
    <AppModal
      opened={opened}
      onClose={() => setOpened(false)}
      title={t("Coach.Import.Title")}
      size="lg"
      centered
      data-testid="note-import-dialog"
    >
      {opened && <NoteImportBody onClose={() => setOpened(false)} />}
    </AppModal>
  );
}

function NoteImportBody({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const errors = useImportErrorMessages();
  const store = useStore();
  const { showPageTab } = useTabCommands();
  const modelSelection = useAiModelSelection();
  const { connectionsState, connections, reloadConnections, chosen } = modelSelection;
  const accepted = useAtomValue(personalCoachNoticeAcceptedAtom);
  const setDockMode = useSetAtom(assistantDockModeAtom);
  const setDockOpen = useSetAtom(assistantPanelOpenAtom);

  const openAiSettings = () => {
    onClose();
    requestSettingsNavigation({ kind: "category", category: "coach" }, store);
    void showPageTab("settings");
  };
  const openCoach = () => {
    onClose();
    setDockMode("coach");
    setDockOpen(true);
  };

  const personalCoachOff = Boolean(
    chosen.connection && !accepted.includes(chosen.connection.handle),
  );

  return (
    <Stack gap="md">
      <Text size="sm" c="dimmed">
        {t("Coach.Import.Intro")}
      </Text>
      <AiConnectionGate
        connectionsState={connectionsState}
        readyConnections={connections}
        errors={errors}
        noConnectionText={t("Coach.Import.NoConnection")}
        onReload={() => void reloadConnections()}
        onOpenSettings={openAiSettings}
      >
        {!chosen.connection ? (
          <Stack gap="xs" align="flex-start" data-testid="note-import-choose-connection">
            <AiModelButton state={modelSelection} errors={errors} position="top-start" />
            <AiSelectionHint
              text={aiSelectionHint(modelSelection, errors, t) ?? t("Coach.Hint.ChooseConnection")}
              onRetry={modelSelection.retryModels}
            />
          </Stack>
        ) : personalCoachOff ? (
          <Stack gap="sm" align="flex-start" data-testid="note-import-coach-off">
            <Text size="sm">
              {t("Coach.Import.CoachOff", { provider: chosen.connection.label })}
            </Text>
            <Group gap="xs">
              <Button variant="default" onClick={openCoach}>
                {t("Coach.Import.OpenCoach")}
              </Button>
              {connections.length > 1 && (
                <AiModelButton state={modelSelection} errors={errors} position="top-start" />
              )}
            </Group>
          </Stack>
        ) : (
          <SourceStep provider={chosen.connection.label} />
        )}
      </AiConnectionGate>
    </Stack>
  );
}

function formatSize(bytes: number, language: string | undefined): string {
  const kilobytes = Math.max(1, Math.round(bytes / 1024));
  return new Intl.NumberFormat(language, { style: "unit", unit: "kilobyte" }).format(kilobytes);
}

function SourceStep({ provider }: { provider: string }) {
  const { t, i18n } = useTranslation();
  const errors = useImportErrorMessages();
  const modelSelection = useAiModelSelection();
  const [mode, setMode] = useState<SourceMode>("choose");
  const [source, setSource] = useState<ImportSource | null>(null);
  const [pasted, setPasted] = useState("");
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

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
      const document = await tauri.coachPickDocument({ signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      setSource({ kind: "file", name: document.name, text: document.text, cut: document.cut });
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

  const pastedBytes = useMemo(() => utf8Length(pasted), [pasted]);
  const pastedTooLong = pastedBytes > MAX_IMPORT_TEXT_BYTES;
  const shown = useMemo<ImportSource | null>(() => {
    if (mode !== "paste") return source;
    return pasted.trim() !== "" && !pastedTooLong ? { kind: "pasted", text: pasted } : null;
  }, [mode, pasted, pastedTooLong, source]);
  const parts = useMemo(() => (shown ? splitIntoParts(shown.text) : []), [shown]);
  const selectionHint = aiSelectionHint(modelSelection, errors, t);

  return (
    <Stack gap="md" data-testid="note-import-source">
      <Group gap="xs" wrap="wrap">
        <Button
          variant={mode === "choose" ? "default" : "subtle"}
          leftSection={<FileText size="1rem" aria-hidden />}
          loading={picking}
          onClick={() => void chooseFile()}
          data-testid="note-import-choose-file"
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
          data-testid="note-import-paste-text"
        >
          {t("Coach.Import.PasteText")}
        </Button>
      </Group>
      <Text size="xs" c="dimmed">
        {t("Coach.Import.Formats")}
      </Text>
      {pickError && (
        <Text size="sm" c="danger" role="alert" data-testid="note-import-pick-error">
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
          data-testid="note-import-paste-field"
        />
      )}

      {mode === "choose" && source?.kind === "file" && (
        <Paper variant="inset" withBorder radius="md" p="sm" data-testid="note-import-file">
          <Group gap="xs" justify="space-between" wrap="nowrap" align="flex-start">
            <Stack gap={2} style={{ minWidth: 0 }}>
              <Text size="sm" fw={500} style={{ overflowWrap: "anywhere" }}>
                {source.name}
              </Text>
              {source.cut && (
                <Text size="xs" c="dimmed" data-testid="note-import-file-cut">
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
              onClick={() => setSource(null)}
              data-testid="note-import-file-remove"
            >
              {t("Coach.Import.RemoveFile")}
            </Button>
          </Group>
        </Paper>
      )}

      {shown && (
        <Stack gap="sm" data-testid="note-import-ready">
          <Text size="sm" data-testid="note-import-summary">
            {parts.length === 0
              ? t("Coach.Import.NoText")
              : t("Coach.Import.Summary", {
                  size: formatSize(utf8Length(shown.text), i18n?.language),
                  count: parts.length,
                })}
          </Text>
          <Group gap="xs" wrap="wrap" justify="space-between">
            <AiModelButton state={modelSelection} errors={errors} position="top-start" />
            {/* Phase 2 starts the reading here; until then nothing can be sent. */}
            <Button disabled data-testid="note-import-read">
              {t("Coach.Import.Read", { provider })}
            </Button>
          </Group>
          {selectionHint && (
            <AiSelectionHint text={selectionHint} onRetry={modelSelection.retryModels} />
          )}
        </Stack>
      )}
    </Stack>
  );
}
