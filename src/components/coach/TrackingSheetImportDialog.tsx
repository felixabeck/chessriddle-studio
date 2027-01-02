import {
  Badge,
  Button,
  Group,
  Loader,
  Paper,
  Progress,
  Stack,
  Switch,
  Text,
  Textarea,
} from "@mantine/core";
import type { TFunction } from "i18next";
import { useAtom, useStore } from "jotai";
import { X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoachError, GameNotesImportResult, NotebookError } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { DiscardQuestion } from "@/components/common/DiscardQuestion";
import { useDiscardState } from "@/components/common/useDiscardGuard";
import SettingsSelect from "@/components/settings/SettingsSelect";
import { useImportErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { notebookErrorCode } from "@/platform/coach";
import { failureSentence } from "@/components/files/notifyError";
import { tauri } from "@/platform/tauri";
import {
  partsToReadAgain,
  entriesCutOnSave,
  previewOf,
  readPartsAgain,
  type SheetItem,
  sheetCandidateChosen,
  sheetCandidateLoaded,
  sheetItemsSaved,
  sheetMatched,
  sheetReviewUnfinished,
  saveSheetGroups,
  sheetNotesToSave,
  sheetNotesToSaveCount,
  sheetPartAnswered,
  sheetPartFailed,
  type SheetRun,
  startSheetRun,
  stopSheetRun,
  unmatchedEntries,
  updateSheetItem,
} from "@/state/trackingSheetImport";
import { trackingSheetImportOpenAtom, type ImportDialogProps } from "@/state/importDialogs";
import { parsePGN } from "@/utils/chess";
import type { ImportSource } from "@/state/noteImport";
import { type ImportPart, splitSheetIntoParts } from "@/utils/coach/importParts";
import {
  loadSheetGame,
  matchAndLoad,
  MAX_SHEET_CANDIDATES,
  type NoSheetMatch,
  type SheetCandidate,
  storedNotes,
} from "@/utils/coach/trackingSheet";
import { displayedResult, displayedRound } from "@/components/databases/databaseColumns";
import { CoachCallGate } from "./CoachCallGate";
import { createCoachCallQueue } from "./coachCallQueue";
import classes from "./CoachPage.module.css";
import { coachNotebookRevisionAtom, isNotebookStoreFatalError } from "./coachPageState";
import { DocumentSourceStep, type ImportTarget } from "./DocumentSourceStep";
import {
  type DatabaseRef,
  GameImportSourceSelect,
  GameImportSourcesStatus,
  useGameImportSources,
} from "./GameImportSources";
import { formatNotebookFailureDetail } from "./notebookErrorText";
import { useCloseImportOnLeave } from "./useCloseImportOnLeave";

/** The run's model calls, one part after another. */
const queueSheetCall = createCoachCallQueue();

/** Where a run's entries are matched: the chosen source and the player's names. */
type MatchTarget = { database: DatabaseRef; ownNames: ReadonlySet<string>; sourceId: string };

const notesDeps = {
  gameNotesExist: (keys: string[]) => tauri.notebookGameNotesExist(keys),
  getGameNote: (key: string) => tauri.notebookGetGameNote(key),
};

const gameDeps = {
  getGames: (...args: Parameters<typeof tauri.getGames>) => tauri.getGames(...args),
  getDbGame: (database: DatabaseRef, gameId: number, options?: { signal?: AbortSignal }) =>
    tauri.getDbGame(database, gameId, null, options),
  parsePgn: (pgn: string, fen: string, options?: { signal?: AbortSignal }) =>
    parsePGN(pgn, fen, options),
};

/**
 * "Notes from my tracking sheet…": the player's own record of their games (a file or pasted
 * text) is read part by part with the chosen connection, each game it describes is matched
 * locally to one of the player's own games, and the dialog becomes the review whose save stores a
 * game note per game, or adds to the note the game already has. Nothing is sent before the button
 * that names the provider. The run lives only in this component: closing the dialog ends the
 * running call and drops the run, while leaving the Coach page only hides it
 * (`ImportDialogsHost`).
 */
export function TrackingSheetImportDialog({ shown, onShow }: ImportDialogProps) {
  const [opened, setOpened] = useAtom(trackingSheetImportOpenAtom);
  const close = useCallback(() => setOpened(false), [setOpened]);
  if (!opened) return null;
  return <TrackingSheetImportModal shown={shown} onShow={onShow} onClose={close} />;
}

type MatchState =
  | { status: "running" }
  | { status: "failed"; stage: "listing" | "notes"; error: unknown };

type SaveState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "failed"; error: NotebookError }
  | { status: "done" };

function TrackingSheetImportModal({
  shown,
  onShow,
  onClose,
}: ImportDialogProps & { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const errors = useImportErrorMessages();
  const store = useStore();
  const [run, setRun] = useState<SheetRun | null>(null);
  const [match, setMatch] = useState<MatchState>({ status: "running" });
  const [matchAttempt, setMatchAttempt] = useState(0);
  const [save, setSave] = useState<SaveState>({ status: "idle" });
  const [savedSoFar, setSavedSoFar] = useState<GameNotesImportResult>({
    created: 0,
    merged: 0,
    unchanged: 0,
  });
  const unsaved = run !== null && (run.stage !== "review" || sheetReviewUnfinished(run));
  const { asking, ask, keep, discard } = useDiscardState(unsaved, () => {
    if (!shown) onShow();
  });
  const readTargetRef = useRef<ImportTarget | null>(null);
  const matchTargetRef = useRef<MatchTarget | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  useCloseImportOnLeave(shown, run !== null, onClose);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  /** Ends the running call through its reservation; its late answer changes nothing. */
  const endCall = useCallback(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
  }, []);
  useEffect(() => endCall, [endCall]);

  const runRef = useRef(run);
  runRef.current = run;
  const stage = run?.stage;
  const reading = stage === "reading" ? (run?.queue[0] ?? null) : null;

  // One part at a time: only the stage and the part read next start a call. While "Discard?" is open
  // nothing is sent: the running call ends, and its part, still the next one, is asked again on "Go
  // back".
  useEffect(() => {
    const current = runRef.current;
    const target = readTargetRef.current;
    if (!current || reading === null || !target || asking) return;
    const part = current.parts[reading];
    if (!part) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const input = {
      connection: target.connection,
      model: target.model,
      effort: target.effort ?? undefined,
      language: i18n?.language ?? "en-US",
      part: part.text,
      heading: part.heading ?? undefined,
      columns: part.columns,
      number: reading + 1,
      total: current.parts.length,
    };
    queueSheetCall(
      controller,
      (signal) => tauri.coachReadTrackingSheetPart(input, { signal }),
      (answer) => setRun((value) => value && sheetPartAnswered(value, reading, answer)),
      (error) => setRun((value) => value && sheetPartFailed(value, reading, error)),
      () => {
        if (controllerRef.current === controller) controllerRef.current = null;
      },
    );
    return () => controller.abort();
  }, [asking, i18n?.language, reading]);

  // The matching of the entries that have no review item yet, under its own token.
  useEffect(() => {
    const current = runRef.current;
    const target = matchTargetRef.current;
    if (!current || stage !== "matching" || !target) return;
    const entries = unmatchedEntries(current);
    const controller = new AbortController();
    setMatch({ status: "running" });
    void matchAndLoad(
      target.database,
      entries.map((index) => current.entries[index].entry),
      target.ownNames,
      { ...gameDeps, ...notesDeps },
      { signal: controller.signal, sourceId: target.sourceId },
    )
      .then((outcome) => {
        if (controller.signal.aborted || outcome.status === "cancelled") return;
        if (outcome.status === "failed") {
          setMatch(outcome);
          return;
        }
        setRun((value) => value && sheetMatched(value, entries, outcome.matches));
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setMatch({ status: "failed", stage: "listing", error });
      });
    return () => controller.abort();
  }, [stage, matchAttempt]);

  const start = (
    _document: ImportSource,
    parts: ImportPart[],
    target: ImportTarget,
    games: MatchTarget,
  ) => {
    readTargetRef.current = target;
    matchTargetRef.current = games;
    setRun(startSheetRun(parts));
  };

  const stop = () => {
    endCall();
    setRun((value) => value && stopSheetRun(value));
  };

  const saving = save.status === "saving";

  /** The player picked a game for an entry the sheet does not name clearly enough. */
  const choose = async (entry: number, candidate: SheetCandidate) => {
    const target = matchTargetRef.current;
    if (!target || saving) return;
    setRun((value) => value && sheetCandidateChosen(value, entry, candidate.row.id));
    let loaded: Parameters<typeof sheetCandidateLoaded>[3] = null;
    try {
      const load = await loadSheetGame(target.database, candidate, gameDeps, {
        sourceId: target.sourceId,
      });
      if (load.kind === "loaded") {
        // A failing note query is the notebook's failure, never "no note" or "cannot be opened".
        try {
          const notes = await storedNotes([load.game.snapshot.analysisKey], notesDeps);
          loaded = { game: load.game, existing: notes.get(load.game.snapshot.analysisKey) ?? null };
        } catch (cause) {
          loaded = { notesFailed: notebookErrorCode(cause) };
        }
      }
      // Any other outcome (no game, a cancelled load, a throw) is the choice's own failure
      // ("choose again"), so the choice never stays loading.
    } catch {
      loaded = null;
    }
    if (!mountedRef.current) return;
    setRun((value) => value && sheetCandidateLoaded(value, entry, candidate.row.id, loaded));
  };

  /**
   * Stores the items switched on in calls of at most 200 notes, each in one transaction. After a
   * successful call its items are switched off and marked saved in the run as it is then (a chosen
   * game can have loaded meanwhile); a later refusal keeps the review and says how many notes were
   * stored before it. While it runs, the review cannot be edited.
   */
  const saveAll = async () => {
    if (!run || saving) return;
    const groups = sheetNotesToSave(run);
    if (!groups || groups.length === 0) {
      setSave({ status: "failed", error: "invalidInput" });
      return;
    }
    setSave({ status: "saving" });
    const outcome = await saveSheetGroups(
      groups,
      savedSoFar,
      (notes) => tauri.notebookImportGameNotes(notes),
      (entries, total) => {
        store.set(coachNotebookRevisionAtom, (revision) => revision + 1);
        if (!mountedRef.current) return;
        setRun((value) => value && sheetItemsSaved(value, entries));
        setSavedSoFar(total);
      },
    );
    if (!mountedRef.current) return;
    setSave(
      outcome.status === "done"
        ? { status: "done" }
        : { status: "failed", error: notebookErrorCode(outcome.error) },
    );
  };

  const requestClose = () => {
    if (unsaved) {
      ask();
      return;
    }
    endCall();
    onClose();
  };

  const reviewing = run?.stage === "review";
  const cutEntries = run ? entriesCutOnSave(run) : null;
  return (
    <>
      <AppModal
        opened={shown}
        onClose={requestClose}
        pending={saving}
        title={reviewing ? t("Coach.SheetImport.Review.Title") : t("Coach.SheetImport.Title")}
        size={reviewing ? "xl" : "lg"}
        fullScreen={reviewing}
        centered
        data-testid="sheet-import-dialog"
      >
        {!run ? (
          <SheetImportBody onClose={onClose} onStart={start} />
        ) : run.stage === "reading" ? (
          <ReadingStep run={run} onStop={stop} />
        ) : run.stage === "matching" ? (
          <MatchingStep state={match} onRetry={() => setMatchAttempt((value) => value + 1)} />
        ) : (
          <div className={classes.importReviewColumn} data-testid="sheet-import-review">
            <ReviewHeader
              run={run}
              errors={errors}
              saving={saving}
              onReadAgain={() => setRun((value) => value && readPartsAgain(value))}
            />
            <Stack gap="sm">
              {run.items.map((item) => (
                <ItemCard
                  key={item.entry}
                  run={run}
                  item={item}
                  cut={cutEntries?.has(item.entry) ?? false}
                  saving={saving}
                  onChange={(patch) =>
                    setRun((value) => value && updateSheetItem(value, item.entry, patch))
                  }
                  onChoose={(candidate) => void choose(item.entry, candidate)}
                />
              ))}
            </Stack>
            <SaveBar
              run={run}
              state={save}
              savedSoFar={savedSoFar}
              onSave={() => void saveAll()}
              onClose={requestClose}
            />
          </div>
        )}
      </AppModal>
      <DiscardQuestion
        opened={shown && asking}
        title={t("Coach.SheetImport.Discard.Title")}
        body={t("Coach.SheetImport.Discard.Body")}
        keepLabel={t("Coach.GameImport.Discard.Keep")}
        confirmLabel={t("Coach.Import.Discard.Confirm")}
        testId="sheet-import-discard"
        onKeep={keep}
        onDiscard={() => {
          endCall();
          discard(onClose);
        }}
      />
    </>
  );
}

function SheetImportBody({
  onClose,
  onStart,
}: {
  onClose: () => void;
  onStart: (
    document: ImportSource,
    parts: ImportPart[],
    target: ImportTarget,
    games: MatchTarget,
  ) => void;
}) {
  const { t } = useTranslation();
  const errors = useImportErrorMessages();
  return (
    <Stack gap="md">
      <Text size="sm" c="dimmed">
        {t("Coach.SheetImport.Intro")}
      </Text>
      <CoachCallGate
        errors={errors}
        noConnectionText={t("Coach.Import.NoConnection")}
        coachOffText={(provider) => t("Coach.Import.CoachOff", { provider })}
        testIdPrefix="sheet-import"
        onClose={onClose}
      >
        {(provider) => <SheetSourceStep provider={provider} onClose={onClose} onStart={onStart} />}
      </CoachCallGate>
    </Stack>
  );
}

/** The player's games to match against, then the document and the button that names the provider. */
function SheetSourceStep({
  provider,
  onClose,
  onStart,
}: {
  provider: string;
  onClose: () => void;
  onStart: (
    document: ImportSource,
    parts: ImportPart[],
    target: ImportTarget,
    games: MatchTarget,
  ) => void;
}) {
  const { t } = useTranslation();
  const sourcesState = useGameImportSources();
  const { sources, source, chosenSource, ownNames, hasNames } = sourcesState;
  if (sources.status !== "ready" || !hasNames || sources.sources.length === 0) {
    return (
      <GameImportSourcesStatus state={sourcesState} testIdPrefix="sheet-import" onClose={onClose} />
    );
  }
  return (
    <DocumentSourceStep
      provider={provider}
      testIdPrefix="sheet-import"
      readLabel={t("Coach.SheetImport.Read", { provider })}
      canStart={source !== null}
      split={splitSheetIntoParts}
      onStart={(document, parts, target) => {
        if (!source || !chosenSource) return;
        sourcesState.remember(chosenSource);
        onStart(document, parts, target, {
          database: source.database,
          ownNames,
          sourceId: source.sourceId,
        });
      }}
    >
      <GameImportSourceSelect
        state={sourcesState}
        label={t("Coach.SheetImport.SourceLabel")}
        testId="sheet-import-source-select"
      />
      <Text size="xs" c="dimmed">
        {t("Coach.SheetImport.SentNote", { provider })}
      </Text>
    </DocumentSourceStep>
  );
}

function ReadingStep({ run, onStop }: { run: SheetRun; onStop: () => void }) {
  const { t } = useTranslation();
  const total = run.parts.length;
  const done = total - run.queue.length;
  return (
    <Stack gap="md" data-testid="sheet-import-reading">
      <Group gap="xs" wrap="nowrap">
        <Loader size="xs" aria-hidden />
        <Text size="sm" role="status" data-testid="sheet-import-progress">
          {t("Coach.SheetImport.Progress", { number: Math.min(done + 1, total), total })}
        </Text>
      </Group>
      <Progress value={(done / Math.max(total, 1)) * 100} size="sm" aria-hidden />
      <Text size="xs" c="dimmed" data-testid="sheet-import-found">
        {t("Coach.SheetImport.EntriesSoFar", { found: run.entries.length })}
      </Text>
      <Group justify="flex-end">
        <Button variant="default" onClick={onStop} data-testid="sheet-import-stop">
          {t("Coach.GameImport.Stop")}
        </Button>
      </Group>
    </Stack>
  );
}

function MatchingStep({ state, onRetry }: { state: MatchState; onRetry: () => void }) {
  const { t } = useTranslation();
  if (state.status === "running") {
    return (
      <Group gap="xs" data-testid="sheet-import-matching">
        <Loader size="xs" aria-hidden />
        <Text size="sm" role="status">
          {t("Coach.SheetImport.Matching")}
        </Text>
      </Group>
    );
  }
  const code = state.stage === "notes" ? notebookErrorCode(state.error) : null;
  const fatal = code !== null && isNotebookStoreFatalError(code);
  return (
    <Stack gap="sm" data-testid="sheet-import-match-failed">
      <Text size="sm" c="danger" role="alert">
        {state.stage === "notes"
          ? `${t("Coach.GameImport.NotesFailed")}${formatNotebookFailureDetail(t, code)}`
          : `${t("Coach.GameImport.ListingFailed")} ${failureSentence(state.error, t, "database") ?? ""}`}
      </Text>
      {!fatal && (
        <Group>
          <Button variant="default" onClick={onRetry} data-testid="sheet-import-match-retry">
            {t("Coach.Import.TryAgain")}
          </Button>
        </Group>
      )}
    </Stack>
  );
}

/** What was read, what was not, and the way to read the parts not read again. */
function ReviewHeader({
  run,
  errors,
  saving,
  onReadAgain,
}: {
  run: SheetRun;
  errors: Record<CoachError, string>;
  saving: boolean;
  onReadAgain: () => void;
}) {
  const { t } = useTranslation();
  const again = partsToReadAgain(run);
  const matched = run.items.filter((item) => item.match.kind === "matched").length;
  return (
    <Stack gap="xs" mb="md">
      <Text size="sm" data-testid="sheet-import-summary">
        {run.items.length === 0
          ? t("Coach.SheetImport.NoEntries")
          : t("Coach.SheetImport.Summary", { games: run.items.length, matched })}
      </Text>
      {run.dropped > 0 && (
        <Text size="xs" c="dimmed">
          {t("Coach.SheetImport.Dropped", { dropped: run.dropped })}
        </Text>
      )}
      {run.unusable > 0 && (
        <Text size="xs" c="dimmed" data-testid="sheet-import-unusable">
          {t("Coach.SheetImport.Unusable", { unusable: run.unusable })}
        </Text>
      )}
      {run.stop?.kind === "error" && (
        <Text size="sm" c="danger" role="alert" data-testid="sheet-import-stopped">
          {errors[run.stop.error]}
        </Text>
      )}
      {run.notRead.length > 0 && (
        <Text size="sm" c="danger" data-testid="sheet-import-not-read">
          {t("Coach.SheetImport.NotRead", { parts: run.notRead.length })}{" "}
          {errors[run.notRead[run.notRead.length - 1].error]}
        </Text>
      )}
      {again.length > 0 && (
        <Group>
          <Button
            variant="default"
            disabled={saving}
            onClick={onReadAgain}
            data-testid="sheet-import-read-again"
          >
            {t("Coach.SheetImport.ReadAgain", { parts: again.length })}
          </Button>
        </Group>
      )}
    </Stack>
  );
}

/** A game as the choice names it: with what tells two games of one day and opponent apart. */
function candidateLabel({ row }: SheetCandidate, t: TFunction): string {
  const round = displayedRound(row.round);
  const moves = row.ply_count ? Math.ceil(row.ply_count / 2) : 0;
  return [
    `${row.white} – ${row.black}`,
    row.date ?? "?",
    displayedResult(row.result),
    round && t("Library.Sync.File.Round", { round }),
    row.time,
    row.eco,
    moves > 0 && t("Board.Repertoire.Lines.MoveCount", { count: moves }),
    row.event,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Why an entry has no game. */
function noGameText(match: NoSheetMatch, t: TFunction): string {
  switch (match.reason) {
    case "notFound":
      return t("Coach.SheetImport.NoGame");
    case "notAmongSearched":
      return t("Coach.SheetImport.NoGameAmongSearched", { games: match.games });
    case "severalUndated":
      return t("Coach.SheetImport.SeveralUndated");
    case "unreadable":
      return t("Coach.SheetImport.GamesUnreadable");
  }
}

/** One entry of the sheet: what it names, the game found for it, and the note it proposes. */
function ItemCard({
  run,
  item,
  cut,
  saving,
  onChange,
  onChoose,
}: {
  run: SheetRun;
  item: SheetItem;
  /** Not all of its text fits into the game's note. */
  cut: boolean;
  /** A save runs: nothing can be edited. */
  saving: boolean;
  onChange: (patch: Partial<Pick<SheetItem, "include" | "conclusion" | "takeaways">>) => void;
  onChoose: (candidate: SheetCandidate) => void;
}) {
  const { t } = useTranslation();
  const entry = run.entries[item.entry].entry;
  const preview = previewOf(item);
  const { choice } = item;
  const named = [entry.dateText, entry.opponent, entry.event]
    .filter((part) => part !== "")
    .join(" · ");
  return (
    <Paper withBorder radius="md" p="sm" data-testid="sheet-import-item">
      <Stack gap="xs">
        <Group justify="space-between" wrap="nowrap" align="flex-start">
          <Stack gap={2} style={{ minWidth: 0 }}>
            <Text size="sm" fw={600}>
              {named}
            </Text>
            {item.match.kind === "matched" && (
              <Text size="xs" c="dimmed" data-testid="sheet-import-item-game">
                {`${item.match.game.snapshot.white} – ${item.match.game.snapshot.black}, ${item.match.game.snapshot.date}`}
              </Text>
            )}
            {item.match.kind === "none" && (
              <Text size="xs" c="danger" data-testid="sheet-import-item-none">
                {noGameText(item.match, t)}
              </Text>
            )}
            {item.match.kind === "unopenable" && (
              <Text size="xs" c="danger" data-testid="sheet-import-item-unopenable">
                {t("Coach.SheetImport.Unopenable")}
              </Text>
            )}
          </Stack>
          {item.saved ? (
            <Badge variant="light" data-testid="sheet-import-item-saved">
              {t("Coach.SheetImport.ItemSaved")}
            </Badge>
          ) : (
            item.match.kind === "matched" && (
              <Switch
                checked={item.include}
                disabled={saving}
                onChange={(event) => onChange({ include: event.currentTarget.checked })}
                label={t("Coach.SheetImport.Include")}
                data-testid="sheet-import-item-include"
              />
            )
          )}
        </Group>
        {choice && !item.saved && (
          <Stack gap={4}>
            <SettingsSelect
              label={t("Coach.SheetImport.ChooseGame")}
              placeholder={t("Coach.SheetImport.ChooseGamePlaceholder")}
              data={choice.candidates.map((candidate) => ({
                value: String(candidate.row.id),
                label: candidateLabel(candidate, t),
              }))}
              value={choice.pickedRow === null ? null : String(choice.pickedRow)}
              allowDeselect={false}
              disabled={saving || item.choosing?.status === "loading"}
              onChange={(value) => {
                const candidate = choice.candidates.find(({ row }) => String(row.id) === value);
                if (candidate) onChoose(candidate);
              }}
              data-testid="sheet-import-item-choose"
            />
            {choice.more && (
              <Text size="xs" c="dimmed" data-testid="sheet-import-item-more">
                {t("Coach.SheetImport.MoreFit", { max: MAX_SHEET_CANDIDATES })}
              </Text>
            )}
            {item.choosing?.status === "failed" && (
              <Text size="xs" c="danger" role="alert" data-testid="sheet-import-item-choose-failed">
                {t("Coach.SheetImport.ChooseFailed")}
              </Text>
            )}
            {item.choosing?.status === "notesFailed" && (
              <Text size="xs" c="danger" role="alert" data-testid="sheet-import-item-notes-failed">
                {t("Coach.GameImport.NotesFailed")}
                {formatNotebookFailureDetail(t, item.choosing.error)}
              </Text>
            )}
          </Stack>
        )}
        {item.match.kind === "matched" && preview && (
          <Text size="xs" c="dimmed" data-testid="sheet-import-item-adds">
            {t("Coach.SheetImport.AddsToNote")}
          </Text>
        )}
        <Textarea
          autosize
          minRows={2}
          maxRows={10}
          aria-label={t("Coach.SheetImport.ConclusionLabel")}
          value={item.conclusion}
          readOnly={item.match.kind !== "matched" || item.saved || saving}
          onChange={(event) => onChange({ conclusion: event.currentTarget.value })}
          data-testid="sheet-import-item-conclusion"
        />
        {item.takeaways.map((takeaway) => (
          <Group key={takeaway.localId} gap="xs" wrap="nowrap" align="flex-start">
            <Text size="xs" fw={600} style={{ flexShrink: 0 }}>
              {takeaway.move?.moveLabel ?? t("Coach.SheetImport.WholeGame")}
            </Text>
            <Text size="xs" style={{ flex: 1, overflowWrap: "anywhere" }}>
              {takeaway.text}
            </Text>
            {!item.saved && item.match.kind === "matched" && (
              <Button
                size="compact-xs"
                variant="subtle"
                color="gray"
                disabled={saving}
                aria-label={t("Coach.SheetImport.RemoveTakeaway")}
                onClick={() =>
                  onChange({
                    takeaways: item.takeaways.filter((other) => other.localId !== takeaway.localId),
                  })
                }
              >
                <X size="0.75rem" aria-hidden />
              </Button>
            )}
          </Group>
        ))}
        {preview && (
          <Paper variant="inset" radius="sm" p="xs" data-testid="sheet-import-item-preview">
            <Text size="xs" c="dimmed" mb={4}>
              {t("Coach.SheetImport.PreviewLabel")}
            </Text>
            <Text size="xs" style={{ whiteSpace: "pre-wrap" }}>
              {preview.conclusion}
            </Text>
          </Paper>
        )}
        {entry.shortened && (
          <Text size="xs" c="danger" data-testid="sheet-import-item-shortened">
            {t("Coach.GameImport.Review.Shortened")}
          </Text>
        )}
        {cut && (
          <Text size="xs" c="danger" role="status" data-testid="sheet-import-item-cut">
            {t("Coach.SheetImport.NoteCut")}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}

function SaveBar({
  run,
  state,
  savedSoFar,
  onSave,
  onClose,
}: {
  run: SheetRun;
  state: SaveState;
  savedSoFar: GameNotesImportResult;
  onSave: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  // One note per game: entries the save joins count once.
  const count = sheetNotesToSaveCount(run);
  const anySaved = savedSoFar.created + savedSoFar.merged + savedSoFar.unchanged > 0;
  if (run.items.length === 0) {
    return (
      <Group justify="flex-end" mt="lg">
        <Button variant="default" onClick={onClose} data-testid="sheet-import-close">
          {t("Coach.GameImport.Close")}
        </Button>
      </Group>
    );
  }
  return (
    <Paper withBorder radius="lg" p="sm" mt="lg" className={classes.importSaveBar}>
      <Stack gap="xs">
        {anySaved && (
          <Text size="sm" role="status" data-testid="sheet-import-saved">
            {t("Coach.SheetImport.Saved", savedSoFar)}
          </Text>
        )}
        <Group justify="space-between" gap="sm" wrap="wrap">
          <Text size="sm" data-testid="sheet-import-save-count">
            {t("Coach.SheetImport.SaveCount", { selected: count })}
          </Text>
          <Group gap="xs">
            {state.status === "done" && count === 0 ? (
              <Button variant="default" onClick={onClose} data-testid="sheet-import-close">
                {t("Coach.GameImport.Close")}
              </Button>
            ) : (
              <Button
                onClick={onSave}
                loading={state.status === "saving"}
                disabled={count === 0}
                data-testid="sheet-import-save"
              >
                {t("Coach.SheetImport.Save", { count })}
              </Button>
            )}
          </Group>
        </Group>
        {state.status === "failed" && (
          <Text size="sm" c="danger" role="alert" data-testid="sheet-import-save-error">
            {anySaved ? t("Coach.SheetImport.SaveFailedAfter") : t("Coach.GameImport.SaveFailed")}
            {formatNotebookFailureDetail(t, state.error)}
          </Text>
        )}
      </Stack>
    </Paper>
  );
}
