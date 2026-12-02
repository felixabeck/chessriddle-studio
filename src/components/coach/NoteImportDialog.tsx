import { Button, Group, Loader, Paper, Progress, Stack, Text, Textarea } from "@mantine/core";
import { useAtom, useAtomValue, useStore } from "jotai";
import { ClipboardPaste, FileText, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoachConnectionHandle, CoachError, NotebookError } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import {
  AiModelButton,
  aiSelectionHint,
  useAiModelSelection,
} from "@/components/panels/coach/AiModelSelection";
import { AiSelectionHint } from "@/components/panels/coach/AiSelectionHint";
import { useImportErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachErrorCode, notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { coachConnectionHandlesAtom } from "@/state/coachAvailability";
import {
  cancelImportParts,
  comparedProposals,
  confirmAllPictureReads,
  confirmPictureRead,
  dismissPictureRead,
  editPictureRead,
  type ImportRun,
  type ImportSource,
  importCheckFailed,
  importChecked,
  importCheckPages,
  importCompareEnded,
  importCompared,
  continueImportRun,
  entriesToSave,
  importPartFailed,
  importPartAnswered,
  type ImportPartCall,
  importPartNumber,
  importPartsInFlight,
  importPartsSent,
  importPartsToSend,
  importPartTotal,
  importSourceText,
  keepImporting,
  MAX_PARTS_AT_ONCE,
  nextReadAllTarget,
  noteImportOpenAtom,
  pictureReadAnswered,
  pictureReadFailed,
  type ReadAll,
  type ReadAllStop,
  readablePicture,
  readAllStep,
  removeImportPosition,
  retryImportCheck,
  retryImportPart,
  skipImportPart,
  startImportRun,
  startReadAll,
} from "@/state/noteImport";
import { personalCoachNoticeAcceptedAtom } from "@/state/personalCoach";
import { type ImportPart, MAX_IMPORT_TEXT_BYTES, splitIntoParts } from "@/utils/coach/importParts";
import { utf8ByteLength } from "@/utils/coach/notebook";
import { CoachCallGate, DiscardQuestion } from "./CoachCallGate";
import { createCoachCallQueue } from "./coachCallQueue";
import classes from "./CoachPage.module.css";
import { coachNotebookRevisionAtom } from "./coachPageState";
import { formatNotebookErrorMessage, formatNotebookFailureDetail } from "./NotebookEntryDialog";
import type { ReviewPictureReads } from "./NoteImportPictures";
import { NoteImportReview } from "./NoteImportReview";
import { trackPositionRead, usePositionReadUnsettled } from "./positionReads";

/**
 * The import's model calls: up to three part calls at a time, or the comparison alone (step 11a,
 * R5; see `createCoachCallQueue`).
 */
const queueImportCall = createCoachCallQueue(MAX_PARTS_AT_ONCE);

/**
 * The connection, model and effort an import reads with, fixed when the reading starts, and the
 * provider's name the buttons that send something name.
 */
type ImportTarget = {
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

/**
 * "Import notes…" (Coach step 5a): the dialog with the states of a place that needs a connection,
 * the two ways in (a file or pasted text), the size and the number of parts, and the one button
 * that names the provider (I1). Nothing is sent before that button. Then the parts are read, up
 * to three at a time and committed in the document's order (I3, step 11a), checked against the notebook and compared (I4), and the dialog becomes the review with
 * its save (I5). The import's state, the document's pictures included, lives only in this
 * component: closing the dialog ends the running calls or picture read and drops the import. Only
 * the waits for those calls to settle outlive it (`queueImportCall`, `positionReads`).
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
  const runId = run?.id ?? 0;
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<NotebookError | null>(null);
  // Step 8, R1.3: after a run the 600 bound stopped is saved or discarded, the dialog stays open on
  // a short end view that offers the parts left (`saved` is null after a discard).
  const [end, setEnd] = useState<{ run: ImportRun; saved: number | null } | null>(null);
  const store = useStore();
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const targetRef = useRef<ImportTarget | null>(null);
  /** The comparison's call, while it runs. */
  const compareControllerRef = useRef<AbortController | null>(null);
  /** The part calls not settled yet, each with the run and part it belongs to. */
  const partCallsRef = useRef(new Set<{ call: ImportPartCall; controller: AbortController }>());

  /**
   * Ends the part calls through their reservations: all of them, or those `ended` names. A late
   * answer or rejection of an ended call changes nothing.
   */
  const endPartCalls = useCallback((ended: (call: ImportPartCall) => boolean = () => true) => {
    for (const entry of partCallsRef.current) {
      if (!ended(entry.call)) continue;
      entry.controller.abort();
      partCallsRef.current.delete(entry);
    }
  }, []);

  /** Ends every running call of the import through its reservation. */
  const endCall = useCallback(() => {
    compareControllerRef.current?.abort();
    compareControllerRef.current = null;
    endPartCalls();
  }, [endPartCalls]);

  useEffect(() => endCall, [endCall]);

  // The effects read the run through a ref: an edit of the run's proposals starts no call.
  const runRef = useRef(run);
  runRef.current = run;

  // Plan 5c, V3: the positions of the document's pictures, read one at a time. A read counts as
  // running until its command has settled, also after Stop, and so does one an earlier dialog or
  // the lesson dialog started: while any read of the window has not settled (`positionReads`),
  // every reading button is held.
  const [pictureRead, setPictureRead] = useState<{ id: number; stopping: boolean } | null>(null);
  const windowReadUnsettled = usePositionReadUnsettled();
  const [readAll, setReadAllState] = useState<ReadAll | null>(null);
  const [readAllEnd, setReadAllEnd] = useState<ReadAllStop | null>(null);
  const readAllRef = useRef<ReadAll | null>(null);
  const pictureControllerRef = useRef<AbortController | null>(null);
  const pictureBusyRef = useRef(false);
  const setReadAll = useCallback((next: ReadAll | null) => {
    readAllRef.current = next;
    setReadAllState(next);
  }, []);

  /** Ends the running read through its reservation, as Stop does; "Read all" stops with it. */
  const stopPictureRead = useCallback(() => {
    const controller = pictureControllerRef.current;
    if (controller) {
      pictureControllerRef.current = null;
      controller.abort();
      setPictureRead((current) => current && { ...current, stopping: true });
    }
    if (readAllRef.current) {
      setReadAll(null);
      setReadAllEnd({ reason: "stopped" });
    }
  }, [setReadAll]);

  useEffect(() => stopPictureRead, [stopPictureRead]);

  const startPictureRead = useCallback(
    (id: number) => {
      const target = targetRef.current;
      const current = runRef.current;
      const proposal = current?.proposals.find((candidate) => candidate.id === id);
      const picture = current && proposal ? readablePicture(current, proposal) : null;
      if (!target || !picture || pictureBusyRef.current) return;
      const controller = new AbortController();
      pictureControllerRef.current = controller;
      pictureBusyRef.current = true;
      setPictureRead({ id, stopping: false });
      const call = tauri.coachReadPosition(
        {
          connection: target.connection,
          model: target.model,
          effort: target.effort ?? undefined,
          picture,
        },
        { signal: controller.signal },
      );
      trackPositionRead(call);
      // The outcome as "Read all" counts it: `null` for an answer, `cancelled` after Stop.
      const outcome: Promise<CoachError | null> = call.then(
        (reading) => {
          if (controller.signal.aborted) return "cancelled";
          setRun((run) => run && pictureReadAnswered(run, id, reading));
          return null;
        },
        (cause) => {
          if (controller.signal.aborted) return "cancelled";
          const code = coachErrorCode(cause);
          setRun((run) => run && pictureReadFailed(run, id, code));
          return code;
        },
      );
      void outcome.then((error) => {
        if (pictureControllerRef.current === controller) pictureControllerRef.current = null;
        pictureBusyRef.current = false;
        if (!mountedRef.current) return;
        setPictureRead(null);
        const all = readAllRef.current;
        if (!all) return;
        const step = readAllStep(all, id, error);
        if (step.stop) {
          setReadAll(null);
          setReadAllEnd(step.stop);
        } else {
          setReadAll(step.readAll);
        }
      });
    },
    [setReadAll],
  );

  // "Read all": the next picture once the read before it has settled.
  useEffect(() => {
    const current = runRef.current;
    if (!readAll || pictureRead || windowReadUnsettled || !current) return;
    const next = nextReadAllTarget(current, readAll);
    if (next === null) {
      setReadAll(null);
      return;
    }
    startPictureRead(next);
  }, [windowReadUnsettled, pictureRead, readAll, setReadAll, startPictureRead]);

  const stage = run?.stage;
  // Step 11a, R5: after every change of the run, the part calls the run no longer has in flight
  // (another run, the 600 bound, a cancel) end, and the parts the run asks for now are sent.
  useEffect(() => {
    endPartCalls(
      (call) => !run || call.run !== run.id || run.reads[call.part]?.status !== "reading",
    );
    const target = targetRef.current;
    // The ref moves to the run with these parts in flight before the state does, so a second run
    // of this effect for the same render (React's development double run) sends nothing again.
    if (!run || run !== runRef.current || !target) return;
    const parts = importPartsToSend(run);
    if (parts.length === 0) return;
    const sent = importPartsSent(run, parts);
    runRef.current = sent;
    setRun((current) => (current?.id === run.id ? importPartsSent(current, parts) : current));
    for (const index of parts) {
      const part = run.parts[index];
      const call: ImportPartCall = { run: run.id, part: index };
      const entry = { call, controller: new AbortController() };
      partCallsRef.current.add(entry);
      const input = {
        connection: target.connection,
        model: target.model,
        effort: target.effort ?? undefined,
        language: i18n?.language ?? "en-US",
        part: part.text,
        heading: part.heading ?? undefined,
        number: importPartNumber(run, index),
        total: importPartTotal(run),
      };
      queueImportCall(
        entry.controller,
        (signal) => tauri.coachImportPart(input, { signal }),
        (result) => setRun((current) => current && importPartAnswered(current, call, result)),
        (error) => setRun((current) => current && importPartFailed(current, call, error)),
        () => partCallsRef.current.delete(entry),
      );
    }
  }, [endPartCalls, i18n?.language, run]);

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

  // I4: the comparison call, among the proposals and with the notebook (step 8, R1.5); "Skip"
  // ends it through its reservation.
  useEffect(() => {
    const run = runRef.current;
    if (!run || stage !== "comparing") return;
    const target = targetRef.current;
    const proposals = comparedProposals(run);
    if (!target || proposals.length === 0) {
      setRun((current) => current && importCompareEnded(current, "failed"));
      return;
    }
    const controller = new AbortController();
    compareControllerRef.current = controller;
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
        if (compareControllerRef.current === controller) compareControllerRef.current = null;
      },
      "exclusive",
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
    stopPictureRead();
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
    const entries = entriesToSave(run);
    try {
      await tauri.notebookImportSave(entries, source);
      if (!mountedRef.current) return;
      store.set(coachNotebookRevisionAtom, (revision) => revision + 1);
      finishRun(run, entries.length);
    } catch (cause) {
      if (mountedRef.current) setSaveError(notebookErrorCode(cause));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  const start = (source: ImportSource, parts: ImportPart[], target: ImportTarget) => {
    targetRef.current = target;
    setRun(startImportRun(source, parts));
  };

  /** A saved or discarded run: the end view when the 600 bound left parts, else the dialog closes. */
  const finishRun = (finished: ImportRun, saved: number | null) => {
    if (finished.leftByBound.length === 0) {
      onClose();
      return;
    }
    setRun(null);
    setEnd({ run: finished, saved });
  };

  /** The continuation over the parts the bound left, with the same connection, model and text. */
  const continueReading = () => {
    const next = end && continueImportRun(end.run);
    if (!next) return;
    setEnd(null);
    setSaveError(null);
    setReadAll(null);
    setReadAllEnd(null);
    setRun(next);
  };

  /**
   * Cancel and closing ask once before discarding. Every part call in flight is ended first and
   * those parts are asked again on Keep; answers already received stay. The notebook query and the
   * comparison go on while the question is open.
   */
  const requestDiscard = () => {
    stopPictureRead();
    if (!run || (run.stage === "review" && run.proposals.length === 0 && run.plans.length === 0)) {
      onClose();
      return;
    }
    if (run.stage === "reading" || run.stage === "failed") {
      endPartCalls();
      setRun((current) => current && cancelImportParts(current));
    }
    setConfirmDiscard(true);
  };

  const reviewing = run?.stage === "review";
  const pictureReads: ReviewPictureReads = {
    provider: targetRef.current?.provider ?? "",
    reading: pictureRead,
    held: pictureRead !== null || windowReadUnsettled || saving,
    readAll,
    readAllEnd,
    onRead: (id) => {
      setReadAllEnd(null);
      startPictureRead(id);
    },
    onReadAll: () => {
      const current = runRef.current;
      if (!current || pictureBusyRef.current) return;
      setReadAllEnd(null);
      setReadAll(startReadAll(current));
    },
    onStop: stopPictureRead,
    onEdit: (id, patch) => setRun((current) => current && editPictureRead(current, id, patch)),
    onUse: (id) => setRun((current) => current && confirmPictureRead(current, id)),
    onUseAll: () => setRun((current) => current && confirmAllPictureReads(current)),
    onNoPosition: (id) => setRun((current) => current && dismissPictureRead(current, id)),
    onRemovePosition: (id) => setRun((current) => current && removeImportPosition(current, id)),
  };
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
        {end ? (
          <EndStep
            run={end.run}
            saved={end.saved}
            target={targetRef.current}
            onContinue={continueReading}
            onClose={onClose}
          />
        ) : !run ? (
          <NoteImportBody onClose={onClose} onStart={start} />
        ) : run.stage === "review" ? (
          <div className={classes.importReviewColumn} data-testid="note-import-review-column">
            <NoteImportReview run={run} reads={pictureReads} onChange={setRun} />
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
      <DiscardQuestion
        opened={confirmDiscard}
        title={t("Coach.Import.Discard.Title")}
        body={t("Coach.Import.Discard.Body")}
        keepLabel={t("Coach.Import.Discard.Keep")}
        confirmLabel={t("Coach.Import.Discard.Confirm")}
        testId="note-import-discard"
        onKeep={() => {
          setConfirmDiscard(false);
          setRun((current) => current && keepImporting(current));
        }}
        onDiscard={() => {
          endCall();
          setConfirmDiscard(false);
          if (run) finishRun(run, null);
          else onClose();
        }}
      />
    </>
  );
}

/** The notebook query and the comparison call, between the reading and the review. */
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
          {formatNotebookFailureDetail(t, run.checkError)}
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
  const total = importPartTotal(run);
  const flying = importPartsInFlight(run);
  const number = importPartNumber(
    run,
    flying.length === 1 ? flying[0] : Math.min(run.next, run.parts.length - 1),
  );
  const failure = run.stage === "failed" && run.failure?.error !== "cancelled" ? run.failure : null;
  return (
    <Stack gap="md" data-testid="note-import-reading">
      <Group gap="xs" wrap="nowrap">
        {!failure && <Loader size="xs" aria-hidden />}
        <Text size="sm" role="status" data-testid="note-import-progress">
          {flying.length > 1
            ? t("Coach.Import.ProgressParts", {
                first: importPartNumber(run, flying[0]),
                last: importPartNumber(run, flying[flying.length - 1]),
                total,
              })
            : t("Coach.Import.Progress", { number, total })}
        </Text>
      </Group>
      <Progress value={((run.partOffset + run.next) / total) * 100} size="sm" aria-hidden />
      <Text size="xs" c="dimmed" data-testid="note-import-found">
        {t("Coach.Import.Found", { count: run.proposals.length })}
      </Text>
      {failure ? (
        <Stack gap="sm" data-testid="note-import-part-failed">
          <Text size="sm" c="danger" role="alert">
            {t("Coach.Import.PartFailed", { number: importPartNumber(run, failure.part) })}{" "}
            {errors[failure.error]}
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

/**
 * After a run the 600 bound stopped is saved or discarded (step 8, R1.3): what happened, the parts
 * not read yet, and the offer to read them with the same connection and model. The offer stands
 * only while the personal Coach is still on for that connection; otherwise the gate's text does.
 */
function EndStep({
  run,
  saved,
  target,
  onContinue,
  onClose,
}: {
  run: ImportRun;
  saved: number | null;
  target: ImportTarget | null;
  onContinue: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const accepted = useAtomValue(personalCoachNoticeAcceptedAtom);
  const handles = useAtomValue(coachConnectionHandlesAtom);
  const remaining = run.leftByBound.length;
  const connected = target !== null && (handles ?? []).includes(target.connection);
  const on = connected && accepted.includes(target.connection);
  return (
    <Stack gap="md" data-testid="note-import-end">
      {saved !== null && (
        <Text size="sm" data-testid="note-import-end-saved">
          {t("Coach.Import.End.Saved", { count: saved })}
        </Text>
      )}
      <Text size="sm" data-testid="note-import-end-remaining">
        {t("Coach.Import.End.Remaining", { count: remaining })}
      </Text>
      {!on && target && (
        <Text size="sm" c="dimmed" data-testid="note-import-end-gate">
          {connected
            ? t("Coach.Import.CoachOff", { provider: target.provider })
            : t("Coach.Import.NoConnection")}
        </Text>
      )}
      <Group gap="xs" justify="flex-end" wrap="wrap">
        <Button variant="default" onClick={onClose} data-testid="note-import-end-close">
          {t("Coach.Import.End.Close")}
        </Button>
        {on && (
          <Button onClick={onContinue} data-testid="note-import-continue">
            {t("Coach.Import.End.ReadRest", { count: remaining })}
          </Button>
        )}
      </Group>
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
  return (
    <Stack gap="md">
      <Text size="sm" c="dimmed">
        {t("Coach.Import.Intro")}
      </Text>
      <CoachCallGate
        errors={errors}
        noConnectionText={t("Coach.Import.NoConnection")}
        coachOffText={(provider) => t("Coach.Import.CoachOff", { provider })}
        testIdPrefix="note-import"
        onClose={onClose}
      >
        {(provider) => <SourceStep provider={provider} onStart={onStart} />}
      </CoachCallGate>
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
                  provider,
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
