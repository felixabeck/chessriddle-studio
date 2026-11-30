import { Button, Group, Loader, Paper, Progress, Stack, Text, Textarea } from "@mantine/core";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { ClipboardPaste, FileText, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoachConnectionHandle, CoachError, NotebookError } from "@/bindings";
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
import { coachErrorCode, notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { assistantDockModeAtom, assistantPanelOpenAtom } from "@/state/coachAvailability";
import {
  comparedProposals,
  type ImportRun,
  type ImportSource,
  importCheckFailed,
  importChecked,
  importCheckPages,
  importCompareEnded,
  importCompared,
  entriesToSave,
  importPartFailed,
  importPartAnswered,
  importSourceText,
  keepImporting,
  noteImportOpenAtom,
  retryImportCheck,
  retryImportPart,
  skipImportPart,
  startImportRun,
} from "@/state/noteImport";
import { personalCoachNoticeAcceptedAtom } from "@/state/personalCoach";
import { requestSettingsNavigation } from "@/state/settingsNavigation";
import { type ImportPart, MAX_IMPORT_TEXT_BYTES, splitIntoParts } from "@/utils/coach/importParts";
import { utf8ByteLength } from "@/utils/coach/notebook";
import classes from "./CoachPage.module.css";
import { coachNotebookRevisionAtom } from "./coachPageState";
import { formatNotebookErrorMessage } from "./NotebookEntryDialog";
import { NoteImportReview } from "./NoteImportReview";

/**
 * The newest import call until it has settled, kept past the dialog's unmount: an ended call keeps
 * the window's native slot until its command returns, so the next call (in this dialog or in one
 * opened again) waits for it instead of meeting `busy`.
 */
let unsettledImportCall: Promise<void> = Promise.resolve();

/**
 * Runs one model call of the import after the one before has settled. An answer or failure after
 * `controller` was aborted changes nothing; `onSettled` runs either way.
 */
function queueImportCall<T>(
  controller: AbortController,
  call: (signal: AbortSignal) => Promise<T>,
  onAnswer: (result: T) => void,
  onFailure: (error: CoachError) => void,
  onSettled: () => void,
) {
  unsettledImportCall = unsettledImportCall.then(async () => {
    if (controller.signal.aborted) return;
    try {
      const result = await call(controller.signal);
      if (!controller.signal.aborted) onAnswer(result);
    } catch (cause) {
      if (!controller.signal.aborted) onFailure(coachErrorCode(cause));
    } finally {
      onSettled();
    }
  });
}

/** The connection, model and effort an import reads with, fixed when the reading starts. */
type ImportTarget = { connection: CoachConnectionHandle; model: string; effort: string | null };

type SourceMode = "choose" | "paste";

/** The codes the pick-and-read command answers with a text of their own. */
const PICK_CODES: ReadonlySet<CoachError> = new Set([
  "documentUnsupported",
  "documentTooLarge",
  "documentUnreadable",
  "unavailable",
]);

/**
 * "Import notes…" (Coach step 5a): the dialog with the states of a place that needs a connection,
 * the two ways in (a file or pasted text), the size and the number of parts, and the one button
 * that names the provider (I1). Nothing is sent before that button. Then the parts are read one by
 * one (I3), checked against the notebook and compared (I4), and the dialog becomes the review with
 * its save (I5). The import's state lives only in this component:
 * closing the dialog ends the running call and drops the import. Only the wait for that call to
 * settle outlives it (`unsettledImportCall`).
 */
export function NoteImportDialog() {
  const [opened, setOpened] = useAtom(noteImportOpenAtom);
  if (!opened) return null;
  return <NoteImportModal onClose={() => setOpened(false)} />;
}

function NoteImportModal({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const errors = useImportErrorMessages();
  const [run, setRun] = useState<ImportRun | null>(null);
  const [runId, setRunId] = useState(0);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<NotebookError | null>(null);
  const store = useStore();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const targetRef = useRef<ImportTarget | null>(null);
  const controllerRef = useRef<AbortController | null>(null);

  /** Ends the running call through its reservation; its late answer or rejection changes nothing. */
  const endCall = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  useEffect(() => endCall, [endCall]);

  // The effect reads the run through a ref: only a new run, its stage and its next part start a
  // call, never an edit of the run's proposals.
  const runRef = useRef(run);
  runRef.current = run;
  const stage = run?.stage;
  const next = run?.next ?? 0;
  useEffect(() => {
    const run = runRef.current;
    if (!run || stage !== "reading") return;
    const target = targetRef.current;
    const part = run.parts[next];
    if (!target || !part) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const total = run.parts.length;
    const input = {
      connection: target.connection,
      model: target.model,
      effort: target.effort ?? undefined,
      language: i18n?.language ?? "en-US",
      part: part.text,
      heading: part.heading ?? undefined,
      number: next + 1,
      total,
    };
    queueImportCall(
      controller,
      (signal) => tauri.coachImportPart(input, { signal }),
      (result) => setRun((current) => current && importPartAnswered(current, next, result)),
      (error) => setRun((current) => current && importPartFailed(current, next, error)),
      () => {
        if (controllerRef.current === controller) controllerRef.current = null;
      },
    );
    return () => controller.abort();
  }, [i18n?.language, runId, stage, next]);

  // I4: the notebook query in pages of at most 50; one failing page fails the whole check.
  useEffect(() => {
    const run = runRef.current;
    if (!run || stage !== "checking") return;
    let ended = false;
    void (async () => {
      const inNotebook: boolean[] = [];
      let free = 0;
      try {
        for (const page of importCheckPages(run)) {
          const result = await tauri.notebookImportCheck(page);
          if (ended) return;
          if (result.inNotebook.length !== page.length) {
            // An answer that does not fit the question is no storage failure: it was refused.
            setRun((current) => current && importCheckFailed(current, "invalidInput"));
            return;
          }
          inNotebook.push(...result.inNotebook);
          free = result.free;
        }
        setRun((current) => current && importChecked(current, inNotebook, free));
      } catch (cause) {
        if (ended) return;
        setRun((current) => current && importCheckFailed(current, notebookErrorCode(cause)));
      }
    })();
    return () => {
      ended = true;
    };
  }, [runId, stage]);

  // I4: the same-or-contradictory call; "Skip" ends it through its reservation.
  useEffect(() => {
    const run = runRef.current;
    if (!run || stage !== "comparing") return;
    const target = targetRef.current;
    const proposals = comparedProposals(run);
    if (!target || proposals.length < 2) {
      setRun((current) => current && importCompareEnded(current, "failed"));
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    const input = {
      connection: target.connection,
      model: target.model,
      effort: target.effort ?? undefined,
      language: i18n?.language ?? "en-US",
      proposals,
    };
    queueImportCall(
      controller,
      (signal) => tauri.coachImportCompare(input, { signal }),
      (result) => setRun((current) => current && importCompared(current, result)),
      () => setRun((current) => current && importCompareEnded(current, "failed")),
      () => {
        if (controllerRef.current === controller) controllerRef.current = null;
      },
    );
    return () => controller.abort();
  }, [i18n?.language, runId, stage]);

  const skipCompare = () => {
    endCall();
    setRun((current) => current && importCompareEnded(current, "skipped"));
  };

  /** Stores every proposal switched on in one transaction; a refusal keeps the review as it is. */
  const save = async () => {
    if (!run || saving) return;
    const name = run.source.kind === "file" ? run.source.name : t("Coach.Import.SourcePasted");
    const date = new Intl.DateTimeFormat(i18n?.language, { dateStyle: "medium" }).format(
      new Date(),
    );
    const source = importSourceText(
      (shown) => t("Coach.Import.SourceLine", { name: shown, date }),
      name,
    );
    setSaving(true);
    setSaveError(null);
    try {
      await tauri.notebookImportSave(entriesToSave(run), source);
      if (!mountedRef.current) return;
      store.set(coachNotebookRevisionAtom, (revision) => revision + 1);
      onClose();
    } catch (cause) {
      if (mountedRef.current) setSaveError(notebookErrorCode(cause));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const start = (source: ImportSource, parts: ImportPart[], target: ImportTarget) => {
    targetRef.current = target;
    setRunId((id) => id + 1);
    setRun(startImportRun(source, parts));
  };

  /**
   * Cancel and closing ask once before discarding. A running part is ended first and asked again
   * on Keep; the notebook query and the comparison go on while the question is open.
   */
  const requestDiscard = () => {
    if (!run || (run.stage === "review" && run.proposals.length === 0 && run.plans.length === 0)) {
      onClose();
      return;
    }
    if (run.stage === "reading") {
      endCall();
      setRun((current) => current && importPartFailed(current, current.next, "cancelled"));
    }
    setConfirmDiscard(true);
  };

  const reviewing = run?.stage === "review";
  return (
    <>
      <AppModal
        opened
        onClose={requestDiscard}
        pending={saving}
        title={reviewing ? t("Coach.Import.Review.Title") : t("Coach.Import.Title")}
        size={reviewing ? "xl" : "lg"}
        fullScreen={reviewing}
        centered
        data-testid="note-import-dialog"
      >
        {!run ? (
          <NoteImportBody onClose={onClose} onStart={start} />
        ) : run.stage === "review" ? (
          <div className={classes.importReviewColumn} data-testid="note-import-review-column">
            <NoteImportReview run={run} onChange={setRun} />
            <SaveBar run={run} saving={saving} error={saveError} onSave={() => void save()} />
          </div>
        ) : run.stage === "reading" || run.stage === "failed" ? (
          <ReadingStep
            run={run}
            errors={errors}
            onCancel={requestDiscard}
            onRetry={() => setRun((current) => current && retryImportPart(current))}
            onSkip={() => setRun((current) => current && skipImportPart(current))}
          />
        ) : (
          <CheckAndCompareStep
            run={run}
            onCancel={requestDiscard}
            onRetry={() => setRun((current) => current && retryImportCheck(current))}
            onSkip={skipCompare}
          />
        )}
      </AppModal>
      <AppModal
        opened={confirmDiscard}
        onClose={() => {
          setConfirmDiscard(false);
          setRun((current) => current && keepImporting(current));
        }}
        title={t("Coach.Import.Discard.Title")}
        size="sm"
        centered
        data-testid="note-import-discard"
      >
        <Stack gap="md">
          <Text size="sm">{t("Coach.Import.Discard.Body")}</Text>
          <Group justify="flex-end" gap="xs">
            <Button
              variant="default"
              onClick={() => {
                setConfirmDiscard(false);
                setRun((current) => current && keepImporting(current));
              }}
              data-testid="note-import-discard-keep"
            >
              {t("Coach.Import.Discard.Keep")}
            </Button>
            <Button
              color="danger"
              onClick={() => {
                endCall();
                setConfirmDiscard(false);
                onClose();
              }}
              data-testid="note-import-discard-confirm"
            >
              {t("Coach.Import.Discard.Confirm")}
            </Button>
          </Group>
        </Stack>
      </AppModal>
    </>
  );
}

/** The notebook query and the same-or-contradictory call, between the reading and the review. */
function CheckAndCompareStep({
  run,
  onCancel,
  onRetry,
  onSkip,
}: {
  run: ImportRun;
  onCancel: () => void;
  onRetry: () => void;
  onSkip: () => void;
}) {
  const { t } = useTranslation();
  if (run.stage === "checkFailed") {
    return (
      <Stack gap="sm" data-testid="note-import-check-failed">
        <Text size="sm" c="danger" role="alert">
          {t("Coach.Import.CheckFailed")}
          {/* The notebook's own reason, except `invalidInput`: its text points at fields this
              screen does not have, and the failed check above already says what happened. */}
          {run.checkError && run.checkError !== "invalidInput"
            ? ` ${formatNotebookErrorMessage(t, run.checkError)}`
            : null}
        </Text>
        <Group gap="xs" justify="flex-end" wrap="wrap">
          <Button variant="default" onClick={onCancel} data-testid="note-import-cancel">
            {t("Common.Cancel")}
          </Button>
          <Button variant="default" onClick={onRetry} data-testid="note-import-check-retry">
            {t("Coach.Import.TryAgain")}
          </Button>
        </Group>
      </Stack>
    );
  }
  const comparing = run.stage === "comparing";
  return (
    <Stack gap="md" data-testid={comparing ? "note-import-comparing" : "note-import-checking"}>
      <Group gap="xs" wrap="nowrap">
        <Loader size="xs" aria-hidden />
        <Text size="sm" role="status">
          {t(comparing ? "Coach.Import.Comparing" : "Coach.Import.Checking")}
        </Text>
      </Group>
      <Text size="xs" c="dimmed">
        {t("Coach.Import.Found", { count: run.proposals.length })}
      </Text>
      <Group justify="flex-end" gap="xs">
        <Button variant="default" onClick={onCancel} data-testid="note-import-cancel">
          {t("Common.Cancel")}
        </Button>
        {comparing && (
          <Button variant="default" onClick={onSkip} data-testid="note-import-compare-skip">
            {t("Coach.Import.SkipCompare")}
          </Button>
        )}
      </Group>
    </Stack>
  );
}

/** The count of what will be saved and "Save to notebook" (I5). */
function SaveBar({
  run,
  saving,
  error,
  onSave,
}: {
  run: ImportRun;
  saving: boolean;
  error: NotebookError | null;
  onSave: () => void;
}) {
  const { t } = useTranslation();
  if (run.proposals.length === 0) return null;
  const count = run.proposals.filter((proposal) => proposal.include).length;
  const over = run.free === null ? 0 : Math.max(0, count - run.free);
  return (
    <Paper withBorder radius="lg" p="sm" mt="lg" className={classes.importSaveBar}>
      <Stack gap="xs">
        <Group justify="space-between" gap="sm" wrap="wrap">
          <Text size="sm" data-testid="note-import-save-count">
            {t("Coach.Import.Save.Count", { count, total: run.proposals.length })}
          </Text>
          <Button
            onClick={onSave}
            loading={saving}
            disabled={count === 0 || over > 0}
            data-testid="note-import-save"
          >
            {t("Coach.Import.Save.Button")}
          </Button>
        </Group>
        {over > 0 && (
          <Text size="sm" c="danger" data-testid="note-import-save-over">
            {t("Coach.Import.Save.Over", { count: over })}
          </Text>
        )}
        {error && (
          <Text size="sm" c="danger" role="alert" data-testid="note-import-save-error">
            {formatNotebookErrorMessage(t, error)}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}

/** The progress while parts are read, or a failed part with its two choices. */
function ReadingStep({
  run,
  errors,
  onCancel,
  onRetry,
  onSkip,
}: {
  run: ImportRun;
  errors: Record<CoachError, string>;
  onCancel: () => void;
  onRetry: () => void;
  onSkip: () => void;
}) {
  const { t } = useTranslation();
  const total = run.parts.length;
  const number = Math.min(run.next + 1, total);
  const failure = run.stage === "failed" && run.failure?.error !== "cancelled" ? run.failure : null;
  return (
    <Stack gap="md" data-testid="note-import-reading">
      <Group gap="xs" wrap="nowrap">
        {!failure && <Loader size="xs" aria-hidden />}
        <Text size="sm" role="status" data-testid="note-import-progress">
          {t("Coach.Import.Progress", { number, total })}
        </Text>
      </Group>
      <Progress value={(run.next / total) * 100} size="sm" aria-hidden />
      <Text size="xs" c="dimmed" data-testid="note-import-found">
        {t("Coach.Import.Found", { count: run.proposals.length })}
      </Text>
      {failure ? (
        <Stack gap="sm" data-testid="note-import-part-failed">
          <Text size="sm" c="danger" role="alert">
            {t("Coach.Import.PartFailed", { number: failure.part + 1 })} {errors[failure.error]}
          </Text>
          <Group gap="xs" wrap="wrap">
            <Button variant="default" onClick={onRetry} data-testid="note-import-retry">
              {t("Coach.Import.TryAgain")}
            </Button>
            <Button variant="subtle" onClick={onSkip} data-testid="note-import-skip">
              {t("Coach.Import.GoOn")}
            </Button>
          </Group>
        </Stack>
      ) : (
        <Group justify="flex-end">
          <Button variant="default" onClick={onCancel} data-testid="note-import-cancel">
            {t("Common.Cancel")}
          </Button>
        </Group>
      )}
    </Stack>
  );
}

function NoteImportBody({
  onClose,
  onStart,
}: {
  onClose: () => void;
  onStart: (source: ImportSource, parts: ImportPart[], target: ImportTarget) => void;
}) {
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
          <SourceStep provider={chosen.connection.label} onStart={onStart} />
        )}
      </AiConnectionGate>
    </Stack>
  );
}

function formatSize(bytes: number, language: string | undefined): string {
  const kilobytes = Math.max(1, Math.round(bytes / 1024));
  return new Intl.NumberFormat(language, { style: "unit", unit: "kilobyte" }).format(kilobytes);
}

function SourceStep({
  provider,
  onStart,
}: {
  provider: string;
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

  const pastedBytes = useMemo(() => utf8ByteLength(pasted), [pasted]);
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
              style={{ flexShrink: 0 }}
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
                  size: formatSize(utf8ByteLength(shown.text), i18n?.language),
                  count: parts.length,
                })}
          </Text>
          <Group gap="xs" wrap="wrap" justify="space-between">
            <AiModelButton state={modelSelection} errors={errors} position="top-start" />
            <Button
              disabled={parts.length === 0 || !chosen.connection || !chosen.model}
              onClick={() => {
                if (!shown || !chosen.connection || !chosen.model) return;
                onStart(shown, parts, {
                  connection: chosen.connection.handle,
                  model: chosen.model.id,
                  effort: chosen.effort,
                });
              }}
              data-testid="note-import-read"
            >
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
