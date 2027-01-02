import { Button, Checkbox, Group, Loader, Paper, Progress, Stack, Text } from "@mantine/core";
import { useAtom, useStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CoachConnectionHandle,
  GameNotesSaveResult,
  MistakeCategory,
  NotebookError,
} from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { DiscardQuestion } from "@/components/common/DiscardQuestion";
import { useDiscardState } from "@/components/common/useDiscardGuard";
import {
  AiModelButton,
  aiSelectionHint,
  useAiModelSelection,
} from "@/components/panels/coach/AiModelSelection";
import { AiSelectionHint } from "@/components/panels/coach/AiSelectionHint";
import { useGameImportErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  type GameNoteRun,
  gameImportReadGamesAtom,
  gameNotesToSave,
  gameNoteAnswered,
  gameNoteFailed,
  gameReviewUnfinished,
  withReadGames,
  startGameNoteRun,
  stopGameNoteRun,
  takeGameNoteEdits,
} from "@/state/gameNoteImport";
import { gameNoteImportOpenAtom, type ImportDialogProps } from "@/state/importDialogs";
import {
  EMPTY_HISTORY_COUNTS,
  type HistoryCounts,
  type HistoryScanOutcome,
  MAX_QUALIFYING_GAMES,
  scanGameHistory,
} from "@/utils/coach/gameHistory";
import { parsePGN } from "@/utils/chess";
import { CoachCallGate } from "./CoachCallGate";
import { createCoachCallQueue } from "./coachCallQueue";
import classes from "./CoachPage.module.css";
import { coachNotebookRevisionAtom, isNotebookStoreFatalError } from "./coachPageState";
import { formatHistoryReadError, ScanCounts } from "./GameImportCounts";
import {
  GameImportSourceSelect,
  GameImportSourcesStatus,
  useGameImportSources,
} from "./GameImportSources";
import { GameNoteImportReview, gameProposalAnchor } from "./GameNoteImportReview";
import { showRefusedField } from "./importReviewCards";
import { getDefaultMistakeCategoryNames } from "./mistakeCategoryNames";
import { formatNotebookFailureDetail } from "./notebookErrorText";
import { useCloseImportOnLeave } from "./useCloseImportOnLeave";

/** The run's model calls, one after another (see `createCoachCallQueue`). */
const queueGameCall = createCoachCallQueue();

/** The connection, model and effort a run reads with, fixed when the reading starts. */
type ReadTarget = { connection: CoachConnectionHandle; model: string; effort: string | null };

/**
 * "Notes from my annotated games…" (Coach step 5b): the dialog with the states of a place that
 * needs a connection, the player's kinds of mistake, the choice of a source and its listing with
 * the counts (H1), and the one button that names the provider. Nothing is sent before that
 * button. Then the games are read one by one (H2) and the dialog becomes the review (H3). The
 * run lives only in this component: closing the dialog ends the running call and drops the run,
 * while leaving the Coach page only hides it (`ImportDialogsHost`).
 */
export function GameNoteImportDialog({ shown, onShow }: ImportDialogProps) {
  const [opened, setOpened] = useAtom(gameNoteImportOpenAtom);
  const close = useCallback(() => setOpened(false), [setOpened]);
  if (!opened) return null;
  return <GameNoteImportModal shown={shown} onShow={onShow} onClose={close} />;
}

function GameNoteImportModal({
  shown,
  onShow,
  onClose,
}: ImportDialogProps & { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const errors = useGameImportErrorMessages();
  const [run, setRun] = useState<GameNoteRun | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<NotebookError | null>(null);
  const [saved, setSaved] = useState<GameNotesSaveResult | null>(null);
  // Games still read, or proposals of the review not saved yet.
  const unsaved = run !== null && !saved && (run.stage !== "review" || gameReviewUnfinished(run));
  const { asking, ask, keep, discard } = useDiscardState(unsaved, () => {
    if (!shown) onShow();
  });
  const store = useStore();
  useCloseImportOnLeave(shown, run !== null, onClose);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const targetRef = useRef<ReadTarget | null>(null);
  const categoriesRef = useRef<MistakeCategory[]>([]);
  const controllerRef = useRef<AbortController | null>(null);

  /** Ends the running call through its reservation; its late answer or rejection changes nothing. */
  const endCall = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);

  useEffect(() => endCall, [endCall]);

  // Only the run's stage and its next game start a call, never an edit of the review; a dialog
  // holds one run, so the first "reading" stage is the start. While "Discard?" is open nothing is
  // sent: the running call ends, and its game, still the next one, is asked again on "Go back".
  const runRef = useRef(run);
  runRef.current = run;
  const stage = run?.stage;
  const next = run?.next ?? 0;
  useEffect(() => {
    const run = runRef.current;
    if (!run || stage !== "reading" || asking) return;
    const target = targetRef.current;
    const game = run.games[next];
    if (!target || !game) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const categories = categoriesRef.current;
    const input = {
      connection: target.connection,
      model: target.model,
      effort: target.effort ?? undefined,
      language: i18n?.language ?? "en-US",
      game: game.text,
      userSide: game.userSide,
      categories: categories.map((category) => category.name),
    };
    queueGameCall(
      controller,
      (signal) => tauri.coachReadGameNote(input, { signal }),
      (proposal) =>
        setRun((current) => current && gameNoteAnswered(current, next, proposal, categories)),
      (error) => setRun((current) => current && gameNoteFailed(current, next, error)),
      () => {
        if (controllerRef.current === controller) controllerRef.current = null;
      },
    );
    return () => controller.abort();
  }, [asking, i18n?.language, stage, next]);

  const start = (
    outcome: Extract<HistoryScanOutcome, { status: "done" }>,
    categories: MistakeCategory[],
    target: ReadTarget,
  ) => {
    targetRef.current = target;
    categoriesRef.current = categories;
    setRun(startGameNoteRun(outcome.games, outcome.counts, outcome.lastError));
  };

  /** "Stop": the running call ends through its reservation and the review opens. */
  const stop = () => {
    endCall();
    setRun((current) => current && stopGameNoteRun(current));
  };

  /** Keeps which games of a finished review were read without a stored note. */
  const rememberGames = (finished: GameNoteRun) =>
    store.set(gameImportReadGamesAtom, (list) => withReadGames(list, finished));

  /**
   * Stores every proposal switched on in one transaction, with what stands in its open editor; an
   * editor that breaks a bound holds the save and is shown. A refusal keeps the review as it is;
   * an answer with notes left out says so; otherwise the dialog closes. Either way the Game notes
   * tab loads its list and its tally again.
   */
  const save = async () => {
    if (!run || saving) return;
    const taken = takeGameNoteEdits(run, categoriesRef.current);
    if ("refused" in taken) {
      setSaveError(null);
      showRefusedField(gameProposalAnchor(taken.refused));
      return;
    }
    setRun(taken.run);
    const notes = gameNotesToSave(taken.run, categoriesRef.current);
    if (!notes) {
      setSaveError("invalidInput");
      return;
    }
    // The open editors emptied every note: the review now shows them switched off.
    if (notes.length === 0) return;
    setSaving(true);
    setSaveError(null);
    try {
      const result = await tauri.notebookSaveGameNotes(notes);
      rememberGames(taken.run);
      if (!mountedRef.current) return;
      store.set(coachNotebookRevisionAtom, (revision) => revision + 1);
      if (result.leftOut === 0) {
        onClose();
        return;
      }
      setSaved(result);
    } catch (cause) {
      if (mountedRef.current) setSaveError(notebookErrorCode(cause));
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  /**
   * Closing asks once while games are read or unsaved proposals wait in the review. A review with
   * no note switched on and no open editor is finished by closing it.
   */
  const requestClose = () => {
    if (unsaved) {
      ask();
      return;
    }
    if (run && !saved) rememberGames(run);
    endCall();
    onClose();
  };

  const changeRun = useCallback(
    (update: (run: GameNoteRun) => GameNoteRun) => setRun((current) => current && update(current)),
    [],
  );

  const reviewing = run?.stage === "review";
  return (
    <>
      <AppModal
        opened={shown}
        onClose={requestClose}
        pending={saving}
        title={reviewing ? t("Coach.GameImport.Review.Title") : t("Coach.GameImport.Title")}
        size={reviewing ? "xl" : "lg"}
        fullScreen={reviewing}
        centered
        data-testid="game-import-dialog"
      >
        {!run ? (
          <ChooseStep onClose={onClose} onStart={start} />
        ) : run.stage === "review" ? (
          <div className={classes.importReviewColumn} data-testid="game-import-review-column">
            <GameNoteImportReview
              run={run}
              categories={categoriesRef.current}
              errors={errors}
              onChange={changeRun}
            />
            <SaveBar
              run={run}
              saving={saving}
              error={saveError}
              saved={saved}
              onSave={() => void save()}
              onClose={onClose}
            />
          </div>
        ) : (
          <ReadingStep run={run} onStop={stop} />
        )}
      </AppModal>
      <DiscardQuestion
        opened={shown && asking}
        title={t("Coach.GameImport.Discard.Title")}
        body={t("Coach.GameImport.Discard.Body")}
        keepLabel={t("Coach.GameImport.Discard.Keep")}
        confirmLabel={t("Coach.Import.Discard.Confirm")}
        testId="game-import-discard"
        onKeep={keep}
        onDiscard={() => {
          endCall();
          discard(onClose);
        }}
      />
    </>
  );
}

/** "Save N game notes" with its count, its refusal, or the answer of a save that left notes out (H3). */
function SaveBar({
  run,
  saving,
  error,
  saved,
  onSave,
  onClose,
}: {
  run: GameNoteRun;
  saving: boolean;
  error: NotebookError | null;
  saved: GameNotesSaveResult | null;
  onSave: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  if (run.proposals.length === 0) return null;
  const count = run.proposals.filter((draft) => draft.include).length;
  return (
    <Paper withBorder radius="lg" p="sm" mt="lg" className={classes.importSaveBar}>
      {saved ? (
        <Group justify="space-between" gap="sm" wrap="wrap" data-testid="game-import-saved">
          <Text size="sm" role="status">
            {saved.saved > 0
              ? t("Coach.GameImport.Saved", { saved: saved.saved, leftOut: saved.leftOut })
              : t("Coach.GameImport.AllLeftOut", { count: saved.leftOut })}
          </Text>
          <Button variant="default" onClick={onClose} data-testid="game-import-close">
            {t("Coach.GameImport.Close")}
          </Button>
        </Group>
      ) : (
        <Stack gap="xs">
          <Group justify="space-between" gap="sm" wrap="wrap">
            <Text size="sm" data-testid="game-import-save-count">
              {t("Coach.Import.Save.Count", { count, total: run.proposals.length })}
            </Text>
            <Button
              onClick={onSave}
              loading={saving}
              disabled={count === 0}
              data-testid="game-import-save"
            >
              {t("Coach.GameImport.Save", { count })}
            </Button>
          </Group>
          {error && (
            <Text size="sm" c="danger" role="alert" data-testid="game-import-save-error">
              {t("Coach.GameImport.SaveFailed")}
              {formatNotebookFailureDetail(t, error)}
            </Text>
          )}
        </Stack>
      )}
    </Paper>
  );
}

/** The progress while games are read, with "Stop". */
function ReadingStep({ run, onStop }: { run: GameNoteRun; onStop: () => void }) {
  const { t } = useTranslation();
  const total = run.games.length;
  const number = Math.min(run.next + 1, total);
  return (
    <Stack gap="md" data-testid="game-import-reading">
      <Group gap="xs" wrap="nowrap">
        <Loader size="xs" aria-hidden />
        <Text size="sm" role="status" data-testid="game-import-progress">
          {t("Coach.GameImport.Progress", { number, total })}
        </Text>
      </Group>
      <Progress value={(run.next / total) * 100} size="sm" aria-hidden />
      <Text size="xs" c="dimmed" data-testid="game-import-found">
        {t("Coach.GameImport.ProposalsSoFar", { count: run.proposals.length })}
      </Text>
      <Group justify="flex-end">
        <Button variant="default" onClick={onStop} data-testid="game-import-stop">
          {t("Coach.GameImport.Stop")}
        </Button>
      </Group>
    </Stack>
  );
}

function ChooseStep({
  onClose,
  onStart,
}: {
  onClose: () => void;
  onStart: (
    outcome: Extract<HistoryScanOutcome, { status: "done" }>,
    categories: MistakeCategory[],
    target: ReadTarget,
  ) => void;
}) {
  const { t } = useTranslation();
  const errors = useGameImportErrorMessages();
  return (
    <Stack gap="md">
      <Text size="sm" c="dimmed">
        {t("Coach.GameImport.Intro")}
      </Text>
      <CoachCallGate
        errors={errors}
        noConnectionText={t("Coach.GameImport.NoConnection")}
        coachOffText={(provider) => t("Coach.GameImport.CoachOff", { provider })}
        testIdPrefix="game-import"
        onClose={onClose}
      >
        {(provider) => <CategoriesStep provider={provider} onClose={onClose} onStart={onStart} />}
      </CoachCallGate>
    </Stack>
  );
}

type CategoriesState =
  | { status: "loading" }
  | { status: "failed"; error: NotebookError }
  | { status: "ready"; categories: MistakeCategory[] };

/**
 * The player's kinds of mistake first, through the command that gives the defaults once (H1). A
 * failure shows its text with a retry, the store's damaged and too-new states without one, and
 * the dialog goes no further.
 */
function CategoriesStep({
  provider,
  onClose,
  onStart,
}: {
  provider: string;
  onClose: () => void;
  onStart: (
    outcome: Extract<HistoryScanOutcome, { status: "done" }>,
    categories: MistakeCategory[],
    target: ReadTarget,
  ) => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<CategoriesState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const tRef = useRef(t);
  tRef.current = t;

  useEffect(() => {
    let ended = false;
    setState({ status: "loading" });
    tauri
      .notebookListMistakeCategories(getDefaultMistakeCategoryNames(tRef.current))
      .then((categories) => {
        if (!ended) setState({ status: "ready", categories });
      })
      .catch((cause) => {
        if (!ended) setState({ status: "failed", error: notebookErrorCode(cause) });
      });
    return () => {
      ended = true;
    };
  }, [attempt]);

  if (state.status === "loading") {
    return (
      <Group gap="xs" data-testid="game-import-categories-loading">
        <Loader size="xs" aria-hidden />
        <Text size="sm" role="status">
          {t("Coach.GameImport.CategoriesLoading")}
        </Text>
      </Group>
    );
  }
  if (state.status === "failed") {
    const fatal = isNotebookStoreFatalError(state.error);
    return (
      <Stack gap="sm" data-testid="game-import-categories-failed">
        <Text size="sm" c="danger" role="alert">
          {t("Coach.GameImport.CategoriesFailed")}
          {formatNotebookFailureDetail(t, state.error)}
        </Text>
        {!fatal && (
          <Group>
            <Button
              variant="default"
              onClick={() => setAttempt((value) => value + 1)}
              data-testid="game-import-categories-retry"
            >
              {t("Coach.Import.TryAgain")}
            </Button>
          </Group>
        )}
      </Stack>
    );
  }
  return (
    <SourceStep
      provider={provider}
      categories={state.categories}
      onClose={onClose}
      onStart={onStart}
    />
  );
}

type ScanState =
  | { status: "idle" }
  | { status: "scanning"; counts: HistoryCounts; found: number }
  | { status: "ended"; outcome: Exclude<HistoryScanOutcome, { status: "cancelled" }> };

/**
 * The player chooses one of step 1's sources; Studio lists it and loads the user's games one by
 * one (H1). The listing belongs to this step's token: a new choice or "Cancel" ends the running
 * native read, and results that arrive afterwards change nothing.
 */
function SourceStep({
  provider,
  categories,
  onClose,
  onStart,
}: {
  provider: string;
  categories: MistakeCategory[];
  onClose: () => void;
  onStart: (
    outcome: Extract<HistoryScanOutcome, { status: "done" }>,
    categories: MistakeCategory[],
    target: ReadTarget,
  ) => void;
}) {
  const { t } = useTranslation();
  const errors = useGameImportErrorMessages();
  const modelSelection = useAiModelSelection();
  const { chosen } = modelSelection;
  const sourcesState = useGameImportSources();
  const { sources, chosenSource, source, ownNames, hasNames } = sourcesState;
  const [scanAttempt, setScanAttempt] = useState(0);
  const [scan, setScan] = useState<ScanState>({ status: "idle" });
  const store = useStore();
  // The source whose games read before are listed too; another source starts without them.
  const [includeReadOf, setIncludeReadOf] = useState<string | null>(null);
  const includeRead = includeReadOf !== null && includeReadOf === chosenSource;
  const controllerRef = useRef<AbortController | null>(null);

  // The listing of the chosen source, under its own token.
  useEffect(() => {
    if (!source || !hasNames) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setScan({ status: "scanning", counts: { ...EMPTY_HISTORY_COUNTS }, found: 0 });
    void scanGameHistory(
      source.database,
      ownNames,
      {
        getGames: (database, query, options) => tauri.getGames(database, query, options),
        getDbGame: (database, gameId, options) => tauri.getDbGame(database, gameId, null, options),
        parsePgn: (pgn, fen, options) => parsePGN(pgn, fen, options),
        gameNotesExist: (keys) => tauri.notebookGameNotesExist(keys),
      },
      {
        signal: controller.signal,
        sourceId: source.sourceId,
        readBefore: includeRead ? undefined : new Set(store.get(gameImportReadGamesAtom)),
        onProgress: (counts, found) => {
          if (!controller.signal.aborted) setScan({ status: "scanning", counts, found });
        },
      },
    )
      .then((outcome) => {
        if (controller.signal.aborted || outcome.status === "cancelled") return;
        setScan({ status: "ended", outcome });
      })
      .catch((error: unknown) => {
        // Anything the listing did not turn into an outcome still ends it, with a retry.
        if (controller.signal.aborted) return;
        setScan({
          status: "ended",
          outcome: {
            status: "failed",
            error: { kind: "error", error },
            counts: { ...EMPTY_HISTORY_COUNTS },
          },
        });
      });
    return () => {
      controller.abort();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [source, ownNames, hasNames, scanAttempt, includeRead, store]);

  const cancel = () => {
    controllerRef.current?.abort();
    onClose();
  };

  if (sources.status !== "ready" || !hasNames || sources.sources.length === 0) {
    return (
      <GameImportSourcesStatus state={sourcesState} testIdPrefix="game-import" onClose={onClose} />
    );
  }

  const selectionHint = aiSelectionHint(modelSelection, errors, t);
  return (
    <Stack gap="md" data-testid="game-import-source">
      <GameImportSourceSelect
        state={sourcesState}
        label={t("Coach.GameImport.SourceLabel")}
        testId="game-import-source-select"
      />
      {scan.status === "scanning" && (
        <Stack gap="sm" data-testid="game-import-scanning">
          <Group gap="xs" wrap="nowrap">
            <Loader size="xs" aria-hidden />
            <Text size="sm" role="status">
              {t("Coach.GameImport.Scanning")}
            </Text>
          </Group>
          <Text size="xs" c="dimmed" data-testid="game-import-scan-progress">
            {t("Coach.GameImport.ScanProgress", {
              lookedAt: scan.counts.lookedAt,
              found: scan.found,
            })}
          </Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={cancel} data-testid="game-import-cancel">
              {t("Common.Cancel")}
            </Button>
          </Group>
        </Stack>
      )}
      {scan.status === "ended" && scan.outcome.status !== "done" && (
        <ScanFailure outcome={scan.outcome} onRetry={() => setScanAttempt((value) => value + 1)} />
      )}
      {scan.status === "ended" && scan.outcome.status === "done" && (
        <Stack gap="sm" data-testid="game-import-ready">
          <ScanCounts counts={scan.outcome.counts} lastError={scan.outcome.lastError} />
          {(includeRead || scan.outcome.counts.readBefore > 0) && (
            <Checkbox
              size="sm"
              label={t("Coach.GameImport.IncludeRead")}
              checked={includeRead}
              onChange={(event) =>
                setIncludeReadOf(event.currentTarget.checked ? chosenSource : null)
              }
              data-testid="game-import-include-read"
            />
          )}
          <Text size="sm" fw={500} data-testid="game-import-qualify">
            {scan.outcome.games.length === 0
              ? t("Coach.GameImport.NoneQualify")
              : t("Coach.GameImport.Qualify", { count: scan.outcome.games.length })}
          </Text>
          {scan.outcome.games.length === 0 && sources.sources.length > 1 && (
            <Text size="sm" data-testid="game-import-choose-other">
              {t("Coach.GameImport.ChooseOther")}
            </Text>
          )}
          {scan.outcome.games.length >= MAX_QUALIFYING_GAMES && (
            <Text size="xs" c="dimmed" data-testid="game-import-max-reached">
              {t("Coach.GameImport.MaxReached", { max: MAX_QUALIFYING_GAMES })}
            </Text>
          )}
          {scan.outcome.games.length > 0 && (
            <Text size="xs" c="dimmed">
              {t("Coach.GameImport.SentNote", { provider })}
            </Text>
          )}
          <Group gap="xs" wrap="wrap" justify="space-between">
            <AiModelButton state={modelSelection} errors={errors} position="top-start" />
            <Button
              disabled={scan.outcome.games.length === 0 || !chosen.connection || !chosen.model}
              onClick={() => {
                if (scan.outcome.status !== "done" || !chosen.connection || !chosen.model) return;
                if (chosenSource) sourcesState.remember(chosenSource);
                onStart(scan.outcome, categories, {
                  connection: chosen.connection.handle,
                  model: chosen.model.id,
                  effort: chosen.effort,
                });
              }}
              data-testid="game-import-read"
            >
              {t("Coach.GameImport.Read", { count: scan.outcome.games.length, provider })}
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

/** A listing that failed: its error with a retry; the store's damaged and too-new states without. */
function ScanFailure({
  outcome,
  onRetry,
}: {
  outcome: Extract<HistoryScanOutcome, { status: "failed" | "notesFailed" }>;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const notesCode = outcome.status === "notesFailed" ? notebookErrorCode(outcome.error) : null;
  const fatal = notesCode !== null && isNotebookStoreFatalError(notesCode);
  return (
    <Stack gap="sm" data-testid="game-import-scan-failed">
      <Text size="sm" c="danger" role="alert">
        {outcome.status === "notesFailed"
          ? `${t("Coach.GameImport.NotesFailed")}${formatNotebookFailureDetail(t, notesCode)}`
          : `${t("Coach.GameImport.ListingFailed")} ${formatHistoryReadError(t, outcome.error)}`}
      </Text>
      {!fatal && (
        <Group>
          <Button variant="default" onClick={onRetry} data-testid="game-import-scan-retry">
            {t("Coach.Import.TryAgain")}
          </Button>
        </Group>
      )}
    </Stack>
  );
}
