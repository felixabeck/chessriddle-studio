import {
  Alert,
  Anchor,
  Button,
  Group,
  Paper,
  SegmentedControl,
  Select,
  Stack,
  Text,
  Textarea,
  Title,
} from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { AlertCircle, Info, Plus, Settings, Trash2, TriangleAlert } from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatMoveLabel } from "@/utils/moveNotation";
import type {
  GameNote,
  GameNotePrincipleMark,
  MistakeCategory,
  NotebookEntry,
  NotebookError,
} from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { coachRouteSearch } from "@/routes/coach";
import type { GameNotePendingTakeaway } from "@/state/atoms/boardPanels";
import { type GameNoteProposalOverlay, mergeProposal } from "@/utils/coach/gameNoteProposal";
import {
  GAME_NOTE_MAX_TAKEAWAYS,
  type GameNoteBoardSnapshot,
  type GameNoteDraftValidation,
  type GameNoteFieldError,
  type GameNoteTakeawayDraft,
  gameNoteHeadersDiffer,
  NOTEBOOK_MAX_FOCUS_PRINCIPLES,
  validateGameNoteDraft,
} from "@/utils/coach/notebook";
import { getDefaultMistakeCategoryNames, MistakeCategoriesDialog } from "./MistakeCategoriesDialog";
import classes from "./GameNoteDialog.module.css";
import { formatNotebookErrorMessage } from "./NotebookEntryDialog";

const WHOLE_GAME_VALUE = "__whole__";
/** Wider than the `lg` form dialogs (620px), still leaving the board beside it in view. */
const GAME_NOTE_DIALOG_WIDTH = "46rem";
const MANAGE_CATEGORIES_VALUE = "__manage_categories__";

type PrincipleRating = "none" | "kept" | "broken";

type PrincipleRow = {
  id: string;
  title: string;
};

export function formatGameNoteFieldError(
  t: ReturnType<typeof useTranslation>["t"],
  code: GameNoteFieldError | undefined,
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "conclusionTooLarge":
      return t("Coach.Notebook.GameNote.Validation.ConclusionTooLarge");
    case "conclusionInvalid":
      return t("Coach.Notebook.Validation.BodyInvalid");
    case "tooManyTakeaways":
      return t("Coach.Notebook.GameNote.Validation.TooManyTakeaways", {
        max: GAME_NOTE_MAX_TAKEAWAYS,
      });
    case "takeawayTextRequired":
      return t("Coach.Notebook.GameNote.Validation.TakeawayRequired");
    case "takeawayTextTooLarge":
      return t("Coach.Notebook.GameNote.Validation.TakeawayTooLarge");
    case "takeawayTextInvalid":
      return t("Coach.Notebook.Validation.BodyInvalid");
    case "takeawayPositionInvalid":
    case "gamePositionInvalid":
      return t("Coach.Notebook.Validation.PositionInvalid");
    case "takeawayMoveInvalid":
    case "gameLineInvalid":
      return t("Coach.Notebook.GameNote.Validation.MoveInvalid");
    case "takeawayCategoryInvalid":
      return t("Coach.Notebook.GameNote.Validation.CategoryInvalid");
    case "tooManyPrincipleMarks":
      return t("Coach.Notebook.GameNote.Validation.TooManyPrincipleMarks");
  }
}

function serializeDraftState(
  conclusion: string,
  principleRatings: Record<string, PrincipleRating>,
  takeaways: readonly GameNoteTakeawayDraft[],
): string {
  const sortedMarks = Object.entries(principleRatings)
    .filter(([, rating]) => rating !== "none")
    .sort(([a], [b]) => a.localeCompare(b));
  const cleanTakeaways = takeaways.map((item) => ({
    movesBefore: item.movesBefore,
    positionFen: item.positionFen,
    moveSan: item.moveSan,
    moveLabel: item.moveLabel,
    categoryId: item.categoryId,
    text: item.text,
  }));
  return JSON.stringify({ conclusion, sortedMarks, cleanTakeaways });
}

export type InitialTakeawayNotice = "moveUnavailable";

export type GameNoteSnapshotError = "unsupportedBoard" | "snapshotFailed";

type TakeawayWarning = InitialTakeawayNotice | "takeawaysFull";

type DraftBaseline = {
  conclusion: string;
  principleRatings: Record<string, PrincipleRating>;
  takeaways: GameNoteTakeawayDraft[];
};

const EMPTY_BASELINE: DraftBaseline = {
  conclusion: "",
  principleRatings: {},
  takeaways: [],
};

export interface GameNoteDialogProps {
  opened: boolean;
  snapshot: GameNoteBoardSnapshot | null;
  snapshotLoading?: boolean;
  snapshotError?: GameNoteSnapshotError | null;
  onRetrySnapshot?: () => void;
  initialTakeaway?: GameNotePendingTakeaway;
  initialTakeawayNotice?: InitialTakeawayNotice;
  /**
   * A note the Coach proposed in a debrief (step 4, K4), laid over the game's note once it has
   * loaded. Nothing is stored until the player saves; closing asks before the proposal is lost.
   */
  proposal?: GameNoteProposalOverlay;
  onClose: () => void;
  onSaved?: (saved: GameNote) => void;
  onDeleted?: () => void;
  onCategoriesChanged?: () => void;
}

export function GameNoteDialog({
  opened,
  snapshot,
  snapshotLoading = false,
  snapshotError = null,
  onRetrySnapshot,
  initialTakeaway,
  initialTakeawayNotice,
  proposal,
  onClose,
  onSaved,
  onDeleted,
  onCategoriesChanged,
}: GameNoteDialogProps) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const conclusionHeadingId = useId();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<NotebookError | null>(null);
  const [existingNote, setExistingNote] = useState<GameNote | null>(null);
  const [categories, setCategories] = useState<MistakeCategory[]>([]);
  const [focusedPrinciples, setFocusedPrinciples] = useState<NotebookEntry[]>([]);

  const [conclusion, setConclusion] = useState("");
  const [principleRatings, setPrincipleRatings] = useState<Record<string, PrincipleRating>>({});
  const [takeaways, setTakeaways] = useState<GameNoteTakeawayDraft[]>([]);
  const [baseline, setBaseline] = useState<DraftBaseline>(EMPTY_BASELINE);

  const [validation, setValidation] = useState<GameNoteDraftValidation | null>(null);
  const [emptyNoteHint, setEmptyNoteHint] = useState(false);
  const [initialTakeawayWarning, setInitialTakeawayWarning] = useState<TakeawayWarning | null>(
    null,
  );
  const [proposalCut, setProposalCut] = useState(false);
  const [submitError, setSubmitError] = useState<NotebookError | null>(null);
  const [saving, setSaving] = useState(false);

  const [confirmDeleteEmpty, setConfirmDeleteEmpty] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [categoriesDialogOpen, setCategoriesDialogOpen] = useState(false);

  const loadTokenRef = useRef(0);
  const catReloadTokenRef = useRef(0);
  const nextLocalIdRef = useRef(1);
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const tRef = useRef(t);
  tRef.current = t;

  const allocLocalId = () => `t-${nextLocalIdRef.current++}`;

  const loadData = useCallback(async () => {
    if (!snapshot) return;
    const token = ++loadTokenRef.current;
    setLoading(true);
    setLoaded(false);
    setLoadError(null);
    setSubmitError(null);
    setValidation(null);
    setEmptyNoteHint(false);
    setInitialTakeawayWarning(null);
    setProposalCut(false);
    setConfirmDeleteEmpty(false);
    setConfirmDiscard(false);

    try {
      const [note, loadedCategories, principlesResult] = await Promise.all([
        tauri.notebookGetGameNote(snapshot.analysisKey),
        tauri.notebookListMistakeCategories(getDefaultMistakeCategoryNames(tRef.current)),
        tauri.notebookListEntries({
          kind: "principle",
          includeArchived: false,
          search: null,
          limit: NOTEBOOK_MAX_FOCUS_PRINCIPLES,
          offset: 0,
        }),
      ]);

      if (!openedRef.current || loadTokenRef.current !== token) return;

      const focused = principlesResult.entries.filter((entry) => entry.inFocus);
      setExistingNote(note);
      setCategories(loadedCategories);
      setFocusedPrinciples(focused);

      const nextConclusion = note?.conclusion ?? "";
      const nextRatings: Record<string, PrincipleRating> = {};
      if (note) {
        for (const mark of note.principleMarks) {
          nextRatings[mark.principleId] = mark.kept ? "kept" : "broken";
        }
      }

      const baseTakeaways: GameNoteTakeawayDraft[] = (note?.takeaways ?? []).map((item) => ({
        localId: allocLocalId(),
        movesBefore: item.movesBefore,
        positionFen: item.positionFen,
        moveSan: item.moveSan,
        moveLabel: item.moveLabel,
        categoryId: item.categoryId,
        text: item.text,
      }));

      const nextTakeaways = [...baseTakeaways];
      let nextWarning: TakeawayWarning | null = initialTakeawayNotice ?? null;
      if (initialTakeaway) {
        if (nextTakeaways.length < GAME_NOTE_MAX_TAKEAWAYS) {
          nextTakeaways.push({
            localId: allocLocalId(),
            movesBefore: initialTakeaway.movesBefore,
            positionFen: initialTakeaway.positionFen,
            moveSan: initialTakeaway.moveSan,
            moveLabel: initialTakeaway.moveLabel,
            categoryId: null,
            text: initialTakeaway.text,
          });
        } else {
          nextWarning = "takeawaysFull";
        }
      }

      let draftConclusion = nextConclusion;
      let draftRatings = nextRatings;
      let draftTakeaways = nextTakeaways;
      if (proposal) {
        const merged = mergeProposal<GameNoteTakeawayDraft, PrincipleRating>({
          existingConclusion: nextConclusion,
          existingTakeaways: nextTakeaways,
          existingRatings: nextRatings,
          proposal,
          categories: loadedCategories,
          focusedPrincipleIds: new Set(focused.map((entry) => entry.id)),
          makeTakeaway: (takeaway, categoryId) => ({
            localId: allocLocalId(),
            movesBefore: takeaway.move?.movesBefore ?? null,
            positionFen: takeaway.move?.positionFen ?? null,
            moveSan: takeaway.move?.moveSan ?? null,
            moveLabel: takeaway.move?.moveLabel ?? null,
            categoryId,
            text: takeaway.text,
          }),
        });
        draftConclusion = merged.conclusion;
        draftRatings = merged.ratings;
        draftTakeaways = merged.takeaways;
        setProposalCut(merged.cut);
      }

      setConclusion(draftConclusion);
      setPrincipleRatings(draftRatings);
      setTakeaways(draftTakeaways);
      setInitialTakeawayWarning(nextWarning);
      setBaseline({
        conclusion: nextConclusion,
        principleRatings: nextRatings,
        takeaways: baseTakeaways,
      });
      setLoaded(true);
      setLoading(false);
    } catch (error) {
      if (!openedRef.current || loadTokenRef.current !== token) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      setLoading(false);
      setLoadError(code);
    }
  }, [snapshot, initialTakeaway, initialTakeawayNotice, proposal]);

  useEffect(() => {
    if (!opened || !snapshot) {
      loadTokenRef.current += 1;
      catReloadTokenRef.current += 1;
      setLoaded(false);
      setLoadError(null);
      setLoading(true);
      return;
    }
    void loadData();
  }, [opened, snapshot, loadData]);

  const handleCategoriesDialogClose = useCallback(async () => {
    setCategoriesDialogOpen(false);
    onCategoriesChanged?.();
    const token = ++catReloadTokenRef.current;
    try {
      const reloaded = await tauri.notebookListMistakeCategories(
        getDefaultMistakeCategoryNames(tRef.current),
      );
      if (!openedRef.current || catReloadTokenRef.current !== token) return;
      setCategories(reloaded);
      const validIds = new Set(reloaded.map((c) => c.id));
      const clearRemoved = (items: readonly GameNoteTakeawayDraft[]) =>
        items.map((item) =>
          item.categoryId && !validIds.has(item.categoryId) ? { ...item, categoryId: null } : item,
        );
      setTakeaways((prev) => clearRemoved(prev));
      setBaseline((prev) => ({
        ...prev,
        takeaways: clearRemoved(prev.takeaways),
      }));
    } catch (error) {
      if (!openedRef.current || catReloadTokenRef.current !== token) return;
      const code = notebookErrorCode(error);
      if (code !== "cancelled") {
        setSubmitError(code);
      }
    }
  }, [onCategoriesChanged]);

  const principleRows = useMemo<PrincipleRow[]>(() => {
    const rows: PrincipleRow[] = [];
    const seen = new Set<string>();
    for (const entry of focusedPrinciples) {
      seen.add(entry.id);
      rows.push({ id: entry.id, title: entry.title });
    }
    if (existingNote) {
      for (const mark of existingNote.principleMarks) {
        if (!seen.has(mark.principleId)) {
          seen.add(mark.principleId);
          rows.push({
            id: mark.principleId,
            title: mark.principleTitle,
          });
        }
      }
    }
    return rows;
  }, [focusedPrinciples, existingNote]);

  const hasLoadError = snapshotError !== null || loadError !== null;
  const isReady = !hasLoadError && !snapshotLoading && !loading && loaded && snapshot !== null;

  const initialSerialized = useMemo(
    () => serializeDraftState(baseline.conclusion, baseline.principleRatings, baseline.takeaways),
    [baseline],
  );
  const currentSerialized = useMemo(
    () => serializeDraftState(conclusion, principleRatings, takeaways),
    [conclusion, principleRatings, takeaways],
  );
  const isDirty = isReady && currentSerialized !== initialSerialized;

  const moveSelectData = useMemo(() => {
    const options = [
      { value: WHOLE_GAME_VALUE, label: t("Coach.Notebook.GameNote.WholeGame") },
      ...(snapshot?.mainlineMoves ?? []).map((move) => ({
        value: String(move.movesBefore),
        label: formatMoveLabel(move.moveLabel, formatSan),
      })),
    ];
    return options;
  }, [snapshot, t, formatSan]);

  const categorySelectData = useMemo(() => {
    return [
      { value: "", label: t("Coach.Notebook.GameNote.NoCategory") },
      ...categories.map((cat) => ({ value: cat.id, label: cat.name })),
      { value: MANAGE_CATEGORIES_VALUE, label: t("Coach.Notebook.GameNote.ManageCategories") },
    ];
  }, [categories, t]);

  const requestClose = useCallback(() => {
    if (saving) return;
    if (isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  }, [saving, isDirty, confirmDiscard, onClose]);

  const handleAddTakeaway = () => {
    if (takeaways.length >= GAME_NOTE_MAX_TAKEAWAYS) return;
    setEmptyNoteHint(false);
    setConfirmDeleteEmpty(false);
    setTakeaways((prev) => [
      ...prev,
      {
        localId: allocLocalId(),
        movesBefore: null,
        positionFen: null,
        moveSan: null,
        moveLabel: null,
        categoryId: null,
        text: "",
      },
    ]);
  };

  const handleSave = async () => {
    if (!snapshot || saving) return;
    setSubmitError(null);
    setEmptyNoteHint(false);
    setConfirmDiscard(false);

    const marks: GameNotePrincipleMark[] = [];
    for (const row of principleRows) {
      const rating = principleRatings[row.id] ?? "none";
      if (rating === "kept" || rating === "broken") {
        marks.push({
          principleId: row.id,
          principleTitle: row.title,
          kept: rating === "kept",
        });
      }
    }

    const validCategoryIds = new Set(categories.map((c) => c.id));
    const checked = validateGameNoteDraft({
      snapshot,
      conclusion,
      principleMarks: marks,
      takeaways,
      validCategoryIds,
    });
    setValidation(checked);

    if (checked.isEmpty) {
      if (existingNote) {
        setConfirmDeleteEmpty(true);
      } else {
        setEmptyNoteHint(true);
      }
      return;
    }

    if (!checked.payload) {
      return;
    }

    setSaving(true);
    try {
      const saved = await tauri.notebookSaveGameNote(checked.payload);
      if (!openedRef.current) return;
      onSaved?.(saved);
      onClose();
    } catch (error) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(error);
      if (code !== "cancelled") {
        setSubmitError(code);
      }
    } finally {
      if (openedRef.current) {
        setSaving(false);
      }
    }
  };

  const handleConfirmDeleteEmpty = async () => {
    if (!snapshot || saving) return;
    setSubmitError(null);
    setSaving(true);
    try {
      await tauri.notebookDeleteGameNote(snapshot.analysisKey);
      if (!openedRef.current) return;
      onDeleted?.();
      onClose();
    } catch (error) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(error);
      if (code !== "cancelled") {
        setSubmitError(code);
      }
      setConfirmDeleteEmpty(false);
    } finally {
      if (openedRef.current) {
        setSaving(false);
      }
    }
  };

  const isTerminalStoreState = loadError === "damaged" || loadError === "tooNew";
  const canRetryLoad =
    !isTerminalStoreState &&
    (snapshotError === null || (snapshotError === "snapshotFailed" && Boolean(onRetrySnapshot)));
  const loadErrorMessage =
    snapshotError === "unsupportedBoard"
      ? t("Coach.Notebook.GameNote.SnapshotUnsupported")
      : snapshotError === "snapshotFailed"
        ? t("Coach.Notebook.GameNote.SnapshotFailed")
        : loadError
          ? formatNotebookErrorMessage(t, loadError)
          : "";
  const showDifferentGameHint = Boolean(
    existingNote && snapshot && gameNoteHeadersDiffer(existingNote, snapshot),
  );

  const gameLabel = snapshot
    ? [
        `${snapshot.white || "?"} – ${snapshot.black || "?"}`,
        snapshot.date,
        snapshot.result && snapshot.result !== "*" ? snapshot.result : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const handleRetryLoad = () => {
    if (snapshotError !== null && onRetrySnapshot) {
      onRetrySnapshot();
    } else {
      void loadData();
    }
  };

  return (
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
        pending={saving}
        title={t("Coach.Notebook.GameNote.Title")}
        // The note has the user's attention, so it takes more room than a plain form, but stays
        // narrow enough that the board behind it remains in view: takeaways refer to its moves.
        size={GAME_NOTE_DIALOG_WIDTH}
        centered
        classNames={{ title: classes.dialogTitle }}
      >
        <Stack gap="md" className={classes.dialogBody} data-testid="game-note-dialog">
          {gameLabel && (
            <Text c="dimmed" data-testid="game-note-header">
              {gameLabel}
            </Text>
          )}

          {hasLoadError && (
            <Stack gap="sm" data-testid="game-note-load-error">
              <Alert color="danger" variant="light" icon={<AlertCircle size="1rem" />}>
                <Stack gap="xs">
                  <Text size="sm">{loadErrorMessage}</Text>
                  {isTerminalStoreState && (
                    <Anchor
                      component="button"
                      type="button"
                      size="sm"
                      fw={600}
                      onClick={() => {
                        onClose();
                        void navigate({
                          to: "/coach",
                          search: coachRouteSearch("notebook"),
                        });
                      }}
                      data-testid="game-note-open-notebook-link"
                    >
                      {t("Coach.Notebook.GameNote.OpenNotebook")}
                    </Anchor>
                  )}
                </Stack>
              </Alert>
              <Group justify="flex-end" gap="sm">
                <Button variant="default" onClick={onClose}>
                  {t("Common.Close")}
                </Button>
                {canRetryLoad && (
                  <Button onClick={handleRetryLoad} data-testid="game-note-retry">
                    {t("Common.Retry")}
                  </Button>
                )}
              </Group>
            </Stack>
          )}

          {!hasLoadError && !isReady && (
            <Text size="sm" c="dimmed" data-testid="game-note-loading">
              {t("Common.Loading")}
            </Text>
          )}

          {isReady && (
            <>
              {showDifferentGameHint && existingNote && (
                <Alert
                  color="info"
                  variant="light"
                  icon={<Info size="1rem" />}
                  data-testid="game-note-different-game-hint"
                >
                  <Text size="sm">
                    {t("Coach.Notebook.GameNote.DifferentGameHint", {
                      white: existingNote.white || "?",
                      black: existingNote.black || "?",
                      date: existingNote.date || "?",
                    })}
                  </Text>
                </Alert>
              )}

              {submitError && (
                <Alert
                  color="danger"
                  variant="light"
                  icon={<AlertCircle size="1rem" />}
                  data-testid="game-note-submit-error"
                >
                  <Text size="sm">{formatNotebookErrorMessage(t, submitError)}</Text>
                </Alert>
              )}

              {validation?.formError && (
                <Alert color="danger" variant="light" icon={<AlertCircle size="1rem" />}>
                  <Text size="sm">{formatGameNoteFieldError(t, validation.formError)}</Text>
                </Alert>
              )}

              {emptyNoteHint && (
                <Alert
                  color="warning"
                  variant="light"
                  icon={<TriangleAlert size="1rem" />}
                  data-testid="game-note-empty-hint"
                >
                  <Text size="sm">{t("Coach.Notebook.GameNote.EmptyHint")}</Text>
                </Alert>
              )}

              {confirmDeleteEmpty && (
                <Alert
                  color="warning"
                  variant="light"
                  icon={<TriangleAlert size="1rem" />}
                  data-testid="game-note-delete-empty-confirm"
                >
                  <Stack gap="xs">
                    <Text size="sm">{t("Coach.Notebook.GameNote.DeleteEmptyConfirm")}</Text>
                    <Group justify="flex-end" gap="xs">
                      <Button
                        size="xs"
                        variant="default"
                        onClick={() => setConfirmDeleteEmpty(false)}
                        disabled={saving}
                      >
                        {t("Common.Cancel")}
                      </Button>
                      <Button
                        size="xs"
                        color="danger"
                        loading={saving}
                        onClick={() => void handleConfirmDeleteEmpty()}
                        data-testid="game-note-delete-empty-yes"
                      >
                        {t("Common.Delete")}
                      </Button>
                    </Group>
                  </Stack>
                </Alert>
              )}

              {confirmDiscard && (
                <Alert
                  color="warning"
                  variant="light"
                  icon={<TriangleAlert size="1rem" />}
                  data-testid="game-note-discard-confirm"
                >
                  <Stack gap="xs">
                    <Text size="sm">{t("Coach.Notebook.GameNote.DiscardConfirm")}</Text>
                    <Group justify="flex-end" gap="xs">
                      <Button
                        size="xs"
                        variant="default"
                        onClick={() => setConfirmDiscard(false)}
                        disabled={saving}
                      >
                        {t("Coach.Notebook.GameNote.KeepEditing")}
                      </Button>
                      <Button
                        size="xs"
                        color="danger"
                        onClick={onClose}
                        disabled={saving}
                        data-testid="game-note-discard-yes"
                      >
                        {t("Coach.Notebook.GameNote.Discard")}
                      </Button>
                    </Group>
                  </Stack>
                </Alert>
              )}

              {proposalCut && (
                <Alert
                  color="warning"
                  variant="light"
                  icon={<TriangleAlert size="1rem" />}
                  data-testid="game-note-proposal-cut"
                >
                  <Text size="sm">{t("Coach.Notebook.GameNote.ProposalCut")}</Text>
                </Alert>
              )}

              <Stack gap="xs">
                <Title order={3} size="h5" id={conclusionHeadingId}>
                  {t("Coach.Notebook.GameNote.ConclusionLabel")}
                </Title>
                <Textarea
                  aria-labelledby={conclusionHeadingId}
                  size="md"
                  placeholder={t("Coach.Notebook.GameNote.ConclusionPlaceholder")}
                  value={conclusion}
                  onChange={(event) => {
                    setConclusion(event.currentTarget.value);
                    setEmptyNoteHint(false);
                    setConfirmDeleteEmpty(false);
                    if (validation?.conclusionError) {
                      setValidation((prev) =>
                        prev ? { ...prev, conclusionError: undefined } : prev,
                      );
                    }
                  }}
                  error={formatGameNoteFieldError(t, validation?.conclusionError)}
                  disabled={saving}
                  autosize
                  minRows={4}
                  maxRows={12}
                  data-testid="game-note-conclusion"
                />
              </Stack>

              {principleRows.length > 0 && (
                <Stack gap="xs" data-testid="game-note-principles">
                  <Title order={3} size="h5">
                    {t("Coach.Notebook.GameNote.PrinciplesLabel")}
                  </Title>
                  {principleRows.map((row) => {
                    const value = principleRatings[row.id] ?? "none";
                    return (
                      <Paper
                        key={row.id}
                        withBorder
                        p="sm"
                        data-testid={`game-note-principle-${row.id}`}
                      >
                        <Group justify="space-between" gap="sm" wrap="wrap">
                          <Text style={{ flex: 1, minWidth: "10rem", overflowWrap: "anywhere" }}>
                            {row.title}
                          </Text>
                          <SegmentedControl
                            value={value}
                            data-rating={value}
                            classNames={{
                              root: classes.ratingControl,
                              indicator: classes.ratingIndicator,
                              label: classes.ratingLabel,
                            }}
                            onChange={(next) => {
                              const rating: PrincipleRating =
                                next === "kept" || next === "broken" ? next : "none";
                              setPrincipleRatings((prev) => ({ ...prev, [row.id]: rating }));
                              setEmptyNoteHint(false);
                              setConfirmDeleteEmpty(false);
                            }}
                            disabled={saving}
                            data={[
                              { value: "none", label: t("Coach.Notebook.GameNote.NotRated") },
                              { value: "kept", label: t("Coach.Notebook.GameNote.Kept") },
                              { value: "broken", label: t("Coach.Notebook.GameNote.Broken") },
                            ]}
                            aria-label={row.title}
                            data-testid={`game-note-principle-control-${row.id}`}
                          />
                        </Group>
                      </Paper>
                    );
                  })}
                </Stack>
              )}

              <Stack gap="xs" data-testid="game-note-takeaways">
                <Group justify="space-between" gap="xs" wrap="wrap">
                  <Title order={3} size="h5">
                    {t("Coach.Notebook.GameNote.TakeawaysLabel")}
                  </Title>
                  <Group gap="xs" wrap="wrap">
                    <Button
                      size="sm"
                      variant="subtle"
                      leftSection={<Settings size="0.875rem" aria-hidden />}
                      onClick={() => setCategoriesDialogOpen(true)}
                      disabled={saving}
                      data-testid="game-note-manage-categories"
                    >
                      {t("Coach.Notebook.GameNote.ManageCategories")}
                    </Button>
                    <Button
                      size="sm"
                      variant="default"
                      leftSection={<Plus size="0.875rem" aria-hidden />}
                      onClick={handleAddTakeaway}
                      disabled={saving || takeaways.length >= GAME_NOTE_MAX_TAKEAWAYS}
                      data-testid="game-note-add-takeaway"
                    >
                      {t("Coach.Notebook.GameNote.AddTakeaway")}
                    </Button>
                  </Group>
                </Group>

                {initialTakeawayWarning && (
                  <Alert
                    color="warning"
                    variant="light"
                    icon={<TriangleAlert size="1rem" />}
                    data-testid="game-note-takeaway-warning"
                  >
                    <Text size="sm">
                      {initialTakeawayWarning === "takeawaysFull"
                        ? t("Coach.Notebook.GameNote.TakeawaySkippedFull", {
                            max: GAME_NOTE_MAX_TAKEAWAYS,
                          })
                        : t("Coach.Notebook.GameNote.TakeawaySkippedMoveUnavailable")}
                    </Text>
                  </Alert>
                )}

                {validation?.takeawaysError && (
                  <Text size="xs" c="danger">
                    {formatGameNoteFieldError(t, validation.takeawaysError)}
                  </Text>
                )}

                {takeaways.map((item, idx) => {
                  const moveValue =
                    item.movesBefore === null ? WHOLE_GAME_VALUE : String(item.movesBefore);
                  const moveOptions =
                    item.movesBefore !== null &&
                    !moveSelectData.some((opt) => opt.value === moveValue) &&
                    item.moveLabel
                      ? [
                          ...moveSelectData,
                          { value: moveValue, label: formatMoveLabel(item.moveLabel, formatSan) },
                        ]
                      : moveSelectData;

                  return (
                    <Paper
                      key={item.localId}
                      withBorder
                      variant="inset"
                      p="sm"
                      data-testid={`game-note-takeaway-${idx}`}
                    >
                      <Stack gap="xs">
                        <Group justify="space-between" gap="xs" wrap="wrap" align="flex-end">
                          <Select
                            style={{ flex: "1 1 9rem", minWidth: "8rem" }}
                            label={t("Coach.Notebook.GameNote.MoveLabel")}
                            value={moveValue}
                            data={moveOptions}
                            allowDeselect={false}
                            searchable
                            disabled={saving}
                            onChange={(val) => {
                              if (!val || val === WHOLE_GAME_VALUE) {
                                setTakeaways((prev) =>
                                  prev.map((tItem) =>
                                    tItem.localId === item.localId
                                      ? {
                                          ...tItem,
                                          movesBefore: null,
                                          positionFen: null,
                                          moveSan: null,
                                          moveLabel: null,
                                        }
                                      : tItem,
                                  ),
                                );
                                return;
                              }
                              const num = Number.parseInt(val, 10);
                              const chosen = snapshot?.mainlineMoves.find(
                                (m) => m.movesBefore === num,
                              );
                              if (!chosen) return;
                              setTakeaways((prev) =>
                                prev.map((tItem) =>
                                  tItem.localId === item.localId
                                    ? {
                                        ...tItem,
                                        movesBefore: chosen.movesBefore,
                                        positionFen: chosen.positionFen,
                                        moveSan: chosen.moveSan,
                                        moveLabel: chosen.moveLabel,
                                      }
                                    : tItem,
                                ),
                              );
                            }}
                            data-testid={`game-note-takeaway-move-${idx}`}
                          />

                          <Select
                            style={{ flex: "1 1 11rem", minWidth: "9rem" }}
                            label={t("Coach.Notebook.GameNote.CategoryLabel")}
                            value={item.categoryId ?? ""}
                            data={categorySelectData}
                            allowDeselect={false}
                            disabled={saving}
                            onChange={(val) => {
                              if (val === MANAGE_CATEGORIES_VALUE) {
                                setCategoriesDialogOpen(true);
                                return;
                              }
                              setTakeaways((prev) =>
                                prev.map((tItem) =>
                                  tItem.localId === item.localId
                                    ? { ...tItem, categoryId: val || null }
                                    : tItem,
                                ),
                              );
                            }}
                            data-testid={`game-note-takeaway-category-${idx}`}
                          />

                          <IconAction
                            label={t("Coach.Notebook.GameNote.RemoveTakeaway")}
                            size="lg"
                            variant="subtle"
                            color="danger"
                            disabled={saving}
                            onClick={() => {
                              setTakeaways((prev) =>
                                prev.filter((tItem) => tItem.localId !== item.localId),
                              );
                              setConfirmDeleteEmpty(false);
                            }}
                            data-testid={`game-note-takeaway-remove-${idx}`}
                          >
                            <Trash2 size="1rem" aria-hidden />
                          </IconAction>
                        </Group>

                        <Textarea
                          aria-label={t("Coach.Notebook.GameNote.TakeawayTextLabel")}
                          placeholder={t("Coach.Notebook.GameNote.TakeawayTextPlaceholder")}
                          value={item.text}
                          onChange={(event) => {
                            const nextText = event.currentTarget.value;
                            setTakeaways((prev) =>
                              prev.map((tItem) =>
                                tItem.localId === item.localId
                                  ? { ...tItem, text: nextText }
                                  : tItem,
                              ),
                            );
                            setEmptyNoteHint(false);
                            setConfirmDeleteEmpty(false);
                            if (validation?.takeawayErrors[item.localId]) {
                              setValidation((prev) => {
                                if (!prev) return prev;
                                const nextErrs = { ...prev.takeawayErrors };
                                delete nextErrs[item.localId];
                                return { ...prev, takeawayErrors: nextErrs };
                              });
                            }
                          }}
                          error={formatGameNoteFieldError(
                            t,
                            validation?.takeawayErrors[item.localId],
                          )}
                          disabled={saving}
                          size="md"
                          autosize
                          minRows={3}
                          maxRows={8}
                          data-testid={`game-note-takeaway-text-${idx}`}
                        />
                      </Stack>
                    </Paper>
                  );
                })}
              </Stack>

              <Group justify="flex-end" gap="sm" mt="xs">
                <Button variant="default" onClick={requestClose} disabled={saving}>
                  {t("Common.Cancel")}
                </Button>
                <Button
                  onClick={() => void handleSave()}
                  loading={saving}
                  data-testid="game-note-save"
                >
                  {t("Common.Save")}
                </Button>
              </Group>
            </>
          )}
        </Stack>
      </AppModal>

      <MistakeCategoriesDialog
        opened={categoriesDialogOpen}
        onClose={() => void handleCategoriesDialogClose()}
      />
    </>
  );
}
