import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Loader,
  Menu,
  Stack,
  Switch,
  Tabs,
  Text,
  TextInput,
  Title,
  Tooltip,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useAtom, useAtomValue, useSetAtom, useStore as useJotaiStore } from "jotai";
import {
  AlertCircle,
  ChevronsDownUp,
  ChevronsUpDown,
  Ellipsis,
  FileInput,
  FileOutput,
  GraduationCap,
  Plus,
  Search,
  Table2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CoachChangeRecord,
  GameNote,
  GameNoteTakeaway,
  MistakeCategory,
  NotebookEntry,
  NotebookEntryKind,
  NotebookError,
  NotebookKindCounts,
  PrincipleFocusCount,
} from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { VIEWPORT_CLAMPED_TOOLTIP_PROPS } from "@/components/common/ExplanationTooltip";
import { IconAction } from "@/components/common/IconAction";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { notebookErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { COACH_NOTEBOOK_KINDS, type CoachNotebookKind } from "@/routes/coach";
import { tabsAtom } from "@/state/atoms";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { gameNoteImportOpenAtom } from "@/state/gameNoteImport";
import { trackingSheetImportOpenAtom } from "@/state/trackingSheetImport";
import { noteImportOpenAtom } from "@/state/noteImport";
import buttonClasses from "@/styles/Button.module.css";
import {
  buildGameNoteSnapshotFromNote,
  buildLessonAnalysisTree,
  GAME_NOTE_PAGE_SIZE,
  groupNotebookEntries,
  NOTEBOOK_MAX_SEARCH_CHARS,
  NOTEBOOK_PAGE_SIZE,
  NOTEBOOK_RECOMMENDED_FOCUS_PRINCIPLES,
  readNotebookRows,
  type NotebookSearchError,
  validateNotebookSearch,
  wellFormedNoteOrigin,
} from "@/utils/coach/notebook";
import { createTab } from "@/utils/tabs";
import type { TreeState } from "@/utils/treeReducer";
import classes from "./CoachPage.module.css";
import { CoachChangeLine } from "./CoachChangeLine";
import type { NotebookContextItem } from "./coachPageContext";
import {
  coachGameNoteOpenRequestAtom,
  coachNotebookRevisionAtom,
  coachNotebookShowArchivedAtom,
  coachNotebookSnapshotAtom,
  formatCalendarDate,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
} from "./coachPageState";
import { GameNoteCard, gameNoteCardId } from "./GameNoteCard";
import { GameNoteDialog } from "./GameNoteDialog";
import { MistakeTallyCard } from "./MistakeTallyCard";
import { NotebookEntryCard } from "./NotebookEntryCard";
import {
  NotebookKindDescription,
  notebookKindDescription,
  notebookKindDescriptionId,
} from "./NotebookKindDescription";
import { formatNotebookErrorMessage, NotebookEntryDialog } from "./NotebookEntryDialog";
import { NotebookStoreFatalCard } from "./NotebookStoreFatalCard";
import { playerNameWithinQueryBounds } from "./openReviewedGame";
import { useOpenReviewedGame } from "./useOpenReviewedGame";

type LoadedPage = {
  queryKey: string;
  entries: NotebookEntry[];
  total: number;
};

type LoadedGameNotesPage = {
  queryKey: string;
  notes: GameNote[];
  total: number;
};

type NotebookDeleteTarget =
  | { kind: "entry"; entry: NotebookEntry }
  | { kind: "gameNote"; note: GameNote };

function formatNotebookSearchError(
  t: ReturnType<typeof useTranslation>["t"],
  code: NotebookSearchError | null,
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "searchTooLong":
      return t("Coach.Notebook.Validation.SearchTooLong", { max: NOTEBOOK_MAX_SEARCH_CHARS });
    case "searchInvalid":
      return t("Coach.Notebook.Validation.SearchInvalid");
  }
}

function formatChangeTimestamp(timestampMs: number, locale: string | undefined): string {
  const date = new Date(timestampMs);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale || undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

export type NotebookOnlyKind = "coachNote" | "procedure";

/** The pending key of "Train lessons": no entry id can take it (ids are UUIDs). */
const TRAIN_LESSONS_PENDING_KEY = "train-lessons";

export function NotebookSection({
  activeKind = "principle",
  onKindChange,
  onNavigateToBoard,
  onlyKind,
}: {
  /** The Notebook's tab; ignored with `onlyKind`. */
  activeKind?: CoachNotebookKind;
  /** Called when the player picks another tab; a Profile-only list has no tabs. */
  onKindChange?: (next: CoachNotebookKind) => void;
  onNavigateToBoard?: () => void | Promise<unknown>;
  /**
   * One kind on the Profile section: the Coach's notes with their change history, or procedures
   * the player writes. The Notebook itself shows only the player's kinds.
   */
  onlyKind?: NotebookOnlyKind;
}) {
  const { t, i18n } = useTranslation();
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const setNoteImportOpen = useSetAtom(noteImportOpenAtom);
  const setGameNoteImportOpen = useSetAtom(gameNoteImportOpenAtom);
  const setSheetImportOpen = useSetAtom(trackingSheetImportOpenAtom);
  const visibleKinds = useMemo<readonly CoachNotebookKind[]>(
    () => (onlyKind ? [] : COACH_NOTEBOOK_KINDS.filter((item) => item !== "coachNote")),
    [onlyKind],
  );
  const kind: CoachNotebookKind | "procedure" =
    onlyKind === "procedure"
      ? "procedure"
      : onlyKind === "coachNote"
        ? "coachNote"
        : activeKind === "coachNote"
          ? "principle"
          : activeKind;
  const [showArchived, setShowArchived] = useAtom(coachNotebookShowArchivedAtom);
  const notebookRevision = useAtomValue(coachNotebookRevisionAtom);
  const setNotebookRevision = useSetAtom(coachNotebookRevisionAtom);
  const setTabs = useSetAtom(tabsAtom);
  const jotaiStore = useJotaiStore();
  const { openNote, openResult, openingKey } = useOpenReviewedGame();
  const kindDescriptionIdPrefix = useId();
  const [search, setSearch] = useState("");
  // The kind of mistake the game-note list is narrowed to, chosen in the tally's summary.
  const [categoryFilter, setCategoryFilter] = useState<string | null>(null);
  // Game notes shown with their takeaways; every other note is collapsed.
  const [expandedNotes, setExpandedNotes] = useState<ReadonlySet<string>>(() => new Set());
  // A game note the tally asked to bring into view, until the list holds it.
  const [noteToReveal, setNoteToReveal] = useState<string | null>(null);
  // The request token of the last list read (not a further page) that ended cancelled: while it is
  // still the newest read, the list it was to show will not come.
  const [cancelledListReadToken, setCancelledListReadToken] = useState(0);
  const [reloadNonce, setReloadNonce] = useState(0);
  // Profile mounts Coach notes and Procedures together; a store write in one list must reload
  // the other (the change log lives only on notes).
  const reloadAfterWrite = useCallback(() => {
    setReloadNonce((n) => n + 1);
    if (onlyKind != null) {
      setNotebookRevision((n) => n + 1);
    }
  }, [onlyKind, setNotebookRevision]);

  const [loadedPage, setLoadedPage] = useState<LoadedPage | null>(null);
  const [loadedGameNotes, setLoadedGameNotes] = useState<LoadedGameNotesPage | null>(null);
  const [counts, setCounts] = useState<NotebookKindCounts>({
    principles: 0,
    lessons: 0,
    notes: 0,
    coachNotes: 0,
    gameNotes: 0,
    procedures: 0,
  });
  const [focusCount, setFocusCount] = useState(0);
  const [groups, setGroups] = useState<string[]>([]);
  const [latestBackupDate, setLatestBackupDate] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [storeFatal, setStoreFatal] = useState<NotebookStoreFatalState | null>(null);
  const [listError, setListError] = useState<NotebookError | null>(null);
  const [exporting, setExporting] = useState(false);

  const [coachChanges, setCoachChanges] = useState<CoachChangeRecord[]>([]);
  const [changesLoading, setChangesLoading] = useState(false);
  // The change log has been read for this tab: a reload keeps it, its empty line included.
  const [changesLoaded, setChangesLoaded] = useState(false);
  const [changesError, setChangesError] = useState<NotebookError | null>(null);
  const [changesReloadNonce, setChangesReloadNonce] = useState(0);

  const [principleCounts, setPrincipleCounts] = useState<Map<string, PrincipleFocusCount>>(
    () => new Map(),
  );
  const [categories, setCategories] = useState<MistakeCategory[]>([]);
  const [editingGameNote, setEditingGameNote] = useState<GameNote | null>(null);
  const [gameNoteOpenRequest, setGameNoteOpenRequest] = useAtom(coachGameNoteOpenRequestAtom);

  const [pendingEntryId, setPendingEntryId] = useState<string | null>(null);
  const [dialogState, setDialogState] = useState<
    | { opened: false }
    | { opened: true; mode: "create" }
    | { opened: true; mode: "edit"; entry: NotebookEntry }
  >({ opened: false });
  const [deleteTarget, setDeleteTarget] = useState<NotebookDeleteTarget | null>(null);
  const [deleting, setDeleting] = useState(false);

  const requestTokenRef = useRef(0);
  const principleCountsTokenRef = useRef(0);
  const changesTokenRef = useRef(0);
  const changesLoadedRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestTokenRef.current += 1;
      principleCountsTokenRef.current += 1;
      changesTokenRef.current += 1;
    };
  }, []);

  const trimmedSearch = search.trim();
  const searchError = validateNotebookSearch(search);
  const isGameNoteTab = kind === "gameNote";

  const isCoachNoteTab = kind === "coachNote";
  const isProcedureTab = kind === "procedure";
  const activeCategoryFilter = isGameNoteTab ? categoryFilter : null;
  const currentQueryKey = useMemo(
    () => JSON.stringify([kind, showArchived, trimmedSearch, activeCategoryFilter]),
    [kind, showArchived, trimmedSearch, activeCategoryFilter],
  );

  // What the list shows, for a reload of the same query (a Coach answer, an import, an undo).
  const loadedPageRef = useRef(loadedPage);
  loadedPageRef.current = loadedPage;
  const loadedGameNotesRef = useRef(loadedGameNotes);
  loadedGameNotesRef.current = loadedGameNotes;

  const fetchPage = useCallback(
    async (offset: number, append: boolean) => {
      const token = ++requestTokenRef.current;
      setListError(null);
      if (searchError !== null) {
        setLoadedPage(null);
        setLoadedGameNotes(null);
        setLoading(false);
        setLoadingMore(false);
        return;
      }
      const queryKey = currentQueryKey;
      // A reload of the query on screen keeps its rows until the new ones replace them, and reads
      // as many as it shows: the list neither blinks nor shrinks (2026-12-10). Another query's
      // rows are never shown (`entries` and `gameNotes` match the query key).
      const shownGameNotes = loadedGameNotesRef.current;
      const shownPage = loadedPageRef.current;
      const shown = append
        ? 0
        : kind === "gameNote"
          ? shownGameNotes?.queryKey === queryKey
            ? shownGameNotes.notes.length
            : 0
          : shownPage?.queryKey === queryKey
            ? shownPage.entries.length
            : 0;
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      const isCurrent = () => mountedRef.current && requestTokenRef.current === token;

      try {
        if (kind === "gameNote") {
          const read = await readNotebookRows(
            (from) =>
              tauri.notebookListGameNotes({
                includeArchived: showArchived,
                search: trimmedSearch === "" ? null : trimmedSearch,
                categoryId: activeCategoryFilter,
                limit: GAME_NOTE_PAGE_SIZE,
                offset: from,
              }),
            (page) => page.notes,
            GAME_NOTE_PAGE_SIZE,
            offset,
            shown,
            isCurrent,
          );
          if (!read) return;
          const { result, rows } = read;
          setListError(null);
          setLoadedGameNotes((prev) => ({
            queryKey,
            notes: append && prev && prev.queryKey === queryKey ? [...prev.notes, ...rows] : rows,
            total: result.total,
          }));
          setCounts({
            principles: result.counts.principles,
            lessons: result.counts.lessons,
            notes: result.counts.notes,
            coachNotes: result.counts.coachNotes,
            gameNotes: result.counts.gameNotes,
            procedures: result.counts.procedures,
          });
          setCategories(result.categories);
          setLatestBackupDate(result.latestBackupDate ?? null);
        } else {
          const read = await readNotebookRows(
            (from) =>
              tauri.notebookListEntries({
                kind,
                includeArchived: showArchived,
                search: trimmedSearch === "" ? null : trimmedSearch,
                limit: NOTEBOOK_PAGE_SIZE,
                offset: from,
              }),
            (page) => page.entries,
            NOTEBOOK_PAGE_SIZE,
            offset,
            shown,
            isCurrent,
          );
          if (!read) return;
          const { result, rows } = read;
          setListError(null);
          setLoadedPage((prev) => ({
            queryKey,
            entries:
              append && prev && prev.queryKey === queryKey ? [...prev.entries, ...rows] : rows,
            total: result.total,
          }));
          setCounts({
            principles: result.counts.principles,
            lessons: result.counts.lessons,
            notes: result.counts.notes,
            coachNotes: result.counts.coachNotes,
            gameNotes: result.counts.gameNotes,
            procedures: result.counts.procedures,
          });
          setFocusCount(result.focusCount);
          setGroups(result.groups);
          setLatestBackupDate(result.latestBackupDate ?? null);
        }
      } catch (error) {
        if (!mountedRef.current || requestTokenRef.current !== token) return;
        const code = notebookErrorCode(error);
        if (code === "cancelled") {
          if (!append) setCancelledListReadToken(token);
          return;
        }
        if (isNotebookStoreFatalError(code)) {
          setStoreFatal(code);
          setListError(null);
        } else {
          setListError(code);
        }
      } finally {
        if (mountedRef.current && requestTokenRef.current === token) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [activeCategoryFilter, currentQueryKey, kind, searchError, showArchived, trimmedSearch],
  );

  useEffect(() => {
    void fetchPage(0, false);
  }, [fetchPage, reloadNonce, notebookRevision]);

  useEffect(() => {
    if (!isCoachNoteTab) {
      changesTokenRef.current += 1;
      changesLoadedRef.current = false;
      setChangesLoaded(false);
      setCoachChanges([]);
      setChangesLoading(false);
      setChangesError(null);
      return;
    }
    const token = ++changesTokenRef.current;
    setChangesLoading(true);
    setChangesError(null);
    void tauri
      .notebookListCoachChanges(null)
      .then((result) => {
        if (!mountedRef.current || changesTokenRef.current !== token) return;
        changesLoadedRef.current = true;
        setChangesLoaded(true);
        setCoachChanges(result);
        setChangesError(null);
      })
      .catch((error) => {
        if (!mountedRef.current || changesTokenRef.current !== token) return;
        const code = notebookErrorCode(error);
        if (code === "cancelled") {
          if (!changesLoadedRef.current) {
            setChangesError(code);
          }
          return;
        }
        if (isNotebookStoreFatalError(code)) {
          setStoreFatal(code);
          setChangesError(null);
        } else {
          setChangesError(code);
        }
      })
      .finally(() => {
        if (mountedRef.current && changesTokenRef.current === token) {
          setChangesLoading(false);
        }
      });
  }, [isCoachNoteTab, reloadNonce, changesReloadNonce, notebookRevision]);

  const handleExport = useCallback(async () => {
    setExporting(true);
    try {
      await tauri.notebookExportMarkdown();
      if (!mountedRef.current) return;
      notifications.show({
        color: "success",
        message: t("Coach.Notebook.Export.Succeeded"),
      });
    } catch (error) {
      if (!mountedRef.current) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        setStoreFatal(code);
      }
      notifications.show({
        color: "danger",
        message: formatNotebookErrorMessage(t, code),
      });
    } finally {
      if (mountedRef.current) {
        setExporting(false);
      }
    }
  }, [t]);

  const handleCardActionError = useCallback(
    (error: unknown) => {
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        setStoreFatal(code);
      }
      notifications.show({
        color: code === "focusLimit" ? "warning" : "danger",
        message: formatNotebookErrorMessage(t, code),
      });
    },
    [t],
  );

  // A change line's "Open" names a game note (Coach write access, area 1): open it once the
  // Game notes tab shows. Each request and each change of tab gets a new token, so a late read
  // never opens a note over another tab or over a later request; a note gone meanwhile is not
  // opened, and a failed read is reported like a card action's.
  const gameNoteOpenTokenRef = useRef(0);
  useEffect(() => {
    gameNoteOpenTokenRef.current += 1;
  }, [isGameNoteTab]);
  useEffect(() => {
    if (!isGameNoteTab || gameNoteOpenRequest === null) return;
    const analysisKey = gameNoteOpenRequest;
    const token = ++gameNoteOpenTokenRef.current;
    setGameNoteOpenRequest(null);
    const current = () => mountedRef.current && gameNoteOpenTokenRef.current === token;
    tauri.notebookGetGameNote(analysisKey).then(
      (note) => {
        if (current() && note) setEditingGameNote(note);
      },
      (error: unknown) => {
        if (current()) handleCardActionError(error);
      },
    );
  }, [gameNoteOpenRequest, handleCardActionError, isGameNoteTab, setGameNoteOpenRequest]);

  /** Runs one card action; by default reloads the list afterwards, or applies `onDone` instead. */
  const runCardMutation = useCallback(
    async <T,>(entryId: string, operation: () => Promise<T>, onDone?: (result: T) => void) => {
      setPendingEntryId(entryId);
      try {
        const result = await operation();
        if (!mountedRef.current) return;
        if (onDone) {
          onDone(result);
        } else {
          reloadAfterWrite();
        }
      } catch (error) {
        if (!mountedRef.current) return;
        handleCardActionError(error);
      } finally {
        if (mountedRef.current) {
          setPendingEntryId((current) => (current === entryId ? null : current));
        }
      }
    },
    [handleCardActionError, reloadAfterWrite],
  );

  // Focus is toggled in place: the store lists principles in focus first and stamps the toggle as
  // an update, so a reload would move the card. The changed entry replaces the old one where it
  // stands; the next load of the list orders it by the store's rule again.
  const toggleFocusInPlace = useCallback(
    (entry: NotebookEntry) =>
      runCardMutation(
        entry.id,
        () => tauri.notebookSetPrincipleFocus(entry.id, !entry.inFocus),
        (updated) => {
          setLoadedPage((prev) =>
            prev
              ? {
                  ...prev,
                  entries: prev.entries.map((item) => (item.id === updated.id ? updated : item)),
                }
              : prev,
          );
          if (updated.inFocus !== entry.inFocus) {
            setFocusCount((count) => Math.max(0, count + (updated.inFocus ? 1 : -1)));
          }
        },
      ),
    [runCardMutation],
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      if (deleteTarget.kind === "entry") {
        await tauri.notebookDeleteEntry(deleteTarget.entry.id);
      } else {
        // A deliberate delete of the listed note by its key, whatever it holds by now.
        await tauri.notebookDeleteGameNote(deleteTarget.note.analysisKey, { kind: "replace" });
      }
      if (!mountedRef.current) return;
      setDeleteTarget(null);
      reloadAfterWrite();
    } catch (error) {
      if (!mountedRef.current) return;
      setDeleteTarget(null);
      handleCardActionError(error);
    } finally {
      if (mountedRef.current) {
        setDeleting(false);
      }
    }
  }, [deleteTarget, handleCardActionError, reloadAfterWrite]);

  /** Opens a board tab and goes to the board; `pendingKey` marks the control that opened it. */
  const openBoardTab = useCallback(
    async (
      pendingKey: string,
      tab: Parameters<typeof createTab>[0]["tab"],
      initialTree: TreeState | undefined,
      failureMessage: string,
    ) => {
      setPendingEntryId(pendingKey);
      try {
        const tabId = await createTab({ tab, setTabs, initialTree, store: jotaiStore });
        if (!mountedRef.current) return;
        if (tabId !== null) {
          await onNavigateToBoard?.();
        }
      } catch (error) {
        if (!mountedRef.current) return;
        notifyUnlessCancelled(failureMessage, error);
      } finally {
        if (mountedRef.current) {
          setPendingEntryId((current) => (current === pendingKey ? null : current));
        }
      }
    },
    [jotaiStore, onNavigateToBoard, setTabs],
  );

  const handleOpenLesson = useCallback(
    async (entry: NotebookEntry) => {
      const tree = buildLessonAnalysisTree(entry);
      if (!tree) return;
      await openBoardTab(
        entry.id,
        { name: entry.title, type: "analysis" },
        tree,
        t("Coach.Notebook.OpenLessonFailed"),
      );
    },
    [openBoardTab, t],
  );

  const handleTrainLessons = useCallback(
    () =>
      openBoardTab(
        TRAIN_LESSONS_PENDING_KEY,
        { name: t("LessonTraining.TabName"), type: "puzzles", puzzleSource: "lessons" },
        undefined,
        t("LessonTraining.OpenFailed"),
      ),
    [openBoardTab, t],
  );

  const handleOpenOrigin = useCallback(
    (entry: NotebookEntry) => {
      const origin = wellFormedNoteOrigin(entry);
      if (!origin) return Promise.resolve(null);
      const white = entry.originWhite?.trim() ?? "";
      const label = entry.originLabel?.trim() ?? "";
      return openResult({
        ...origin,
        ...(entry.positionFen ? { landingFen: entry.positionFen } : {}),
        ...(white && playerNameWithinQueryBounds(white) ? { narrowToPlayer: white } : {}),
        ...(label
          ? { identity: { kind: "lesson" as const, label, positionFen: entry.positionFen } }
          : {}),
      });
    },
    [openResult],
  );

  const handleOpenGameNote = useCallback((note: GameNote) => openNote(note), [openNote]);

  const handleOpenTakeaway = useCallback(
    (note: GameNote, takeaway: GameNoteTakeaway) => openNote(note, takeaway),
    [openNote],
  );

  const entries = useMemo(
    () => (loadedPage?.queryKey === currentQueryKey ? loadedPage.entries : []),
    [loadedPage, currentQueryKey],
  );
  const total = loadedPage?.queryKey === currentQueryKey ? loadedPage.total : 0;

  const gameNotes = useMemo(
    () => (loadedGameNotes?.queryKey === currentQueryKey ? loadedGameNotes.notes : []),
    [loadedGameNotes, currentQueryKey],
  );
  const gameNotesTotal = loadedGameNotes?.queryKey === currentQueryKey ? loadedGameNotes.total : 0;

  const grouped = useMemo(() => groupNotebookEntries(entries), [entries]);

  // Every listed principle carries its kept count, in focus or not, so toggling focus changes no
  // line of the card (Felix, 2026-11-29: the card must not move when focus is toggled).
  const principleIdsKey = useMemo(
    () => (kind === "principle" ? entries.map((entry) => entry.id).join("\0") : ""),
    [entries, kind],
  );

  useEffect(() => {
    if (kind !== "principle" || principleIdsKey === "") {
      principleCountsTokenRef.current += 1;
      setPrincipleCounts(new Map());
      return;
    }
    const ids = principleIdsKey.split("\0");
    const token = ++principleCountsTokenRef.current;
    void tauri
      .notebookPrincipleCounts(ids)
      .then((result) => {
        if (!mountedRef.current || principleCountsTokenRef.current !== token) return;
        const map = new Map<string, PrincipleFocusCount>();
        for (const item of result) {
          if (item.rated > 0) {
            map.set(item.principleId, item);
          }
        }
        setPrincipleCounts(map);
      })
      .catch((error) => {
        if (!mountedRef.current || principleCountsTokenRef.current !== token) return;
        const code = notebookErrorCode(error);
        if (code === "cancelled") return;
        warnSafely(`coach: failed to load principle counts (${code})`);
        setPrincipleCounts(new Map());
      });
  }, [principleIdsKey, kind, reloadNonce]);

  const categoriesById = useMemo(() => {
    const map = new Map<string, string>();
    for (const cat of categories) {
      map.set(cat.id, cat.name);
    }
    return map;
  }, [categories]);

  // A kind removed in Manage categories no longer narrows the list.
  const gameNotesLoaded = loadedGameNotes !== null;
  useEffect(() => {
    if (categoryFilter !== null && gameNotesLoaded && !categoriesById.has(categoryFilter)) {
      setCategoryFilter(null);
    }
  }, [categoriesById, categoryFilter, gameNotesLoaded]);

  const toggleNoteExpanded = useCallback((note: GameNote) => {
    setExpandedNotes((prev) => {
      const next = new Set(prev);
      if (next.has(note.analysisKey)) {
        next.delete(note.analysisKey);
      } else {
        next.add(note.analysisKey);
      }
      return next;
    });
  }, []);
  const allNotesExpanded =
    gameNotes.length > 0 && gameNotes.every((note) => expandedNotes.has(note.analysisKey));

  // A tally row brings its note into view, expanded: the list reads further pages until it holds
  // the note, and drops a search or kind filter that hides it. The request ends when the note is
  // gone, the tab is left, the list fails, or a read brings nothing (a cancelled or fatal read),
  // so it never retries on its own.
  const gameNotesQueryLoaded = loadedGameNotes?.queryKey === currentQueryKey;
  // The further page the request last read: its query, offset and request token.
  const revealPageReadRef = useRef<{ key: string; offset: number; token: number } | null>(null);
  useEffect(() => {
    if (noteToReveal === null) {
      revealPageReadRef.current = null;
      return;
    }
    if (!isGameNoteTab || listError !== null || storeFatal !== null) {
      setNoteToReveal(null);
      return;
    }
    if (searchError !== null) {
      setSearch("");
      return;
    }
    if (loading || loadingMore) return;
    if (!gameNotesQueryLoaded) {
      // `fetchPage` takes its token synchronously and the list effect runs before this one, so a
      // read started in this commit already counts as newer than the cancelled one.
      if (cancelledListReadToken !== 0 && cancelledListReadToken === requestTokenRef.current) {
        setNoteToReveal(null);
      }
      return;
    }
    if (gameNotes.some((note) => note.analysisKey === noteToReveal)) {
      setExpandedNotes((prev) => (prev.has(noteToReveal) ? prev : new Set(prev).add(noteToReveal)));
      setNoteToReveal(null);
      requestAnimationFrame(() => {
        const card = document.getElementById(gameNoteCardId(noteToReveal));
        if (!card) return;
        const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        card.scrollIntoView?.({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
        card.focus({ preventScroll: true });
      });
      return;
    }
    if (gameNotes.length < gameNotesTotal) {
      const lastRead = revealPageReadRef.current;
      if (
        lastRead?.key === currentQueryKey &&
        lastRead.offset === gameNotes.length &&
        lastRead.token === requestTokenRef.current
      ) {
        // The page read for this offset was the newest read and came back without new notes
        // (cancelled or fatal). A newer read (a reload) superseding it reads the page again.
        setNoteToReveal(null);
        return;
      }
      void fetchPage(gameNotes.length, true);
      // `fetchPage` takes its token synchronously.
      revealPageReadRef.current = {
        key: currentQueryKey,
        offset: gameNotes.length,
        token: requestTokenRef.current,
      };
      return;
    }
    if (trimmedSearch !== "" || activeCategoryFilter !== null) {
      setSearch("");
      setCategoryFilter(null);
      return;
    }
    setNoteToReveal(null);
  }, [
    activeCategoryFilter,
    cancelledListReadToken,
    currentQueryKey,
    fetchPage,
    gameNotes,
    gameNotesQueryLoaded,
    gameNotesTotal,
    isGameNoteTab,
    listError,
    loading,
    loadingMore,
    noteToReveal,
    searchError,
    storeFatal,
    trimmedSearch,
  ]);

  const editingGameNoteSnapshot = useMemo(
    () => (editingGameNote ? buildGameNoteSnapshotFromNote(editingGameNote) : null),
    [editingGameNote],
  );

  const setNotebookSnapshot = useSetAtom(coachNotebookSnapshotAtom);
  useEffect(() => {
    // The snapshot tells the Coach what the Notebook shows; the Coach-notes and procedures lists
    // on the Profile section are not the Notebook.
    if (onlyKind) return;
    const items: NotebookContextItem[] = isGameNoteTab
      ? gameNotes.map((note) => ({
          id: note.analysisKey,
          kind: "gameNote",
          title: `${note.white || "?"} – ${note.black || "?"}`,
        }))
      : entries
          .filter(
            (entry): entry is NotebookEntry & { kind: Exclude<NotebookEntryKind, "procedure"> } =>
              entry.kind !== "procedure",
          )
          .map((entry) => ({
            id: entry.id,
            kind: entry.kind,
            title: entry.title,
          }));
    setNotebookSnapshot({
      search: trimmedSearch,
      items,
      total: isGameNoteTab ? gameNotesTotal : total,
      loading,
      error: listError,
      storeFatal,
    });
  }, [
    onlyKind,
    entries,
    gameNotes,
    gameNotesTotal,
    isGameNoteTab,
    listError,
    loading,
    setNotebookSnapshot,
    storeFatal,
    total,
    trimmedSearch,
  ]);

  if (storeFatal) {
    return (
      <NotebookStoreFatalCard
        storeFatal={storeFatal}
        onStoreFatalChange={setStoreFatal}
        onRecovered={() => {
          setStoreFatal(null);
          reloadAfterWrite();
        }}
      />
    );
  }

  const hasQueryResult = isGameNoteTab
    ? loadedGameNotes?.queryKey === currentQueryKey
    : loadedPage?.queryKey === currentQueryKey;
  // Only a first load of a query waits visibly: a reload keeps what the query showed, its empty
  // state included (2026-12-10).
  const firstLoading = loading && !hasQueryResult;
  const totalAcrossKinds =
    // The Coach's notes and procedures live on the Profile section (step 21): they do not make
    // the Notebook non-empty.
    counts.principles + counts.lessons + counts.notes + counts.gameNotes;
  const isWholeNotebookEmpty =
    !isGameNoteTab &&
    !isCoachNoteTab &&
    !isProcedureTab &&
    hasQueryResult &&
    !listError &&
    searchError === null &&
    totalAcrossKinds === 0 &&
    trimmedSearch === "" &&
    !showArchived;
  // The query (a search, or on the Game notes tab a kind of mistake) matches nothing.
  const isQueryEmpty =
    hasQueryResult &&
    !listError &&
    searchError === null &&
    (isGameNoteTab ? gameNotes.length === 0 : entries.length === 0) &&
    (trimmedSearch !== "" || activeCategoryFilter !== null);
  const isCurrentKindEmpty =
    !isGameNoteTab &&
    !isCoachNoteTab &&
    !isProcedureTab &&
    hasQueryResult &&
    !listError &&
    searchError === null &&
    entries.length === 0 &&
    !isWholeNotebookEmpty &&
    !isQueryEmpty;
  const isCoachNotesEmpty =
    isCoachNoteTab &&
    hasQueryResult &&
    !listError &&
    searchError === null &&
    entries.length === 0 &&
    trimmedSearch === "";
  const isProceduresEmpty =
    isProcedureTab &&
    hasQueryResult &&
    !listError &&
    searchError === null &&
    entries.length === 0 &&
    trimmedSearch === "";
  const isGameNotesEmpty =
    isGameNoteTab &&
    hasQueryResult &&
    !listError &&
    searchError === null &&
    gameNotes.length === 0 &&
    trimmedSearch === "" &&
    activeCategoryFilter === null;

  const tabLabels: Record<CoachNotebookKind, string> = {
    principle: t("Coach.Notebook.Tab.Principles"),
    lesson: t("Coach.Notebook.Tab.Lessons"),
    note: t("Coach.Notebook.Tab.Notes"),
    gameNote: t("Coach.Notebook.Tab.GameNotes"),
    coachNote: t("Coach.Notebook.Tab.CoachNotes"),
  };
  const tabCounts: Record<CoachNotebookKind, number> = {
    principle: counts.principles,
    lesson: counts.lessons,
    note: counts.notes,
    gameNote: counts.gameNotes,
    coachNote: counts.coachNotes,
  };

  const renderEntryCard = (entry: NotebookEntry) => (
    <NotebookEntryCard
      key={entry.id}
      entry={entry}
      pending={pendingEntryId === entry.id}
      principleCount={entry.kind === "principle" ? principleCounts.get(entry.id) : undefined}
      onEdit={(item) => setDialogState({ opened: true, mode: "edit", entry: item })}
      onToggleFocus={(item) => void toggleFocusInPlace(item)}
      onToggleArchived={(item) =>
        void runCardMutation(item.id, () => tauri.notebookSetEntryArchived(item.id, !item.archived))
      }
      onRequestDelete={(item) => setDeleteTarget({ kind: "entry", entry: item })}
      onOpenLesson={(item) => void handleOpenLesson(item)}
      onOpenOrigin={handleOpenOrigin}
    />
  );

  return (
    <Stack
      gap="md"
      className={classes.notebookSection}
      data-testid={
        onlyKind === "coachNote"
          ? "coach-notes-section"
          : onlyKind === "procedure"
            ? "coach-procedures-section"
            : "coach-notebook-section"
      }
    >
      <Tabs
        value={kind}
        onChange={(value) => {
          if (
            value === "principle" ||
            value === "lesson" ||
            value === "note" ||
            value === "gameNote"
          ) {
            onKindChange?.(value);
          }
        }}
        variant="pills"
        classNames={{
          root: classes.notebookTabs,
          list: classes.notebookTabsList,
          tab: classes.notebookTab,
        }}
      >
        {!onlyKind && (
          <Tabs.List>
            {visibleKinds.map((tabKind) => (
              <Tooltip
                key={tabKind}
                label={notebookKindDescription(t, tabKind)}
                {...VIEWPORT_CLAMPED_TOOLTIP_PROPS}
                openDelay={400}
                events={{ hover: true, focus: true, touch: false }}
              >
                <Tabs.Tab
                  value={tabKind}
                  aria-describedby={notebookKindDescriptionId(kindDescriptionIdPrefix, tabKind)}
                  data-testid={`notebook-tab-${tabKind}`}
                >
                  <span className={classes.notebookTabContent}>
                    <span>{tabLabels[tabKind]}</span>
                    <Badge
                      size="sm"
                      variant="light"
                      color="gray"
                      className={`${classes.tabular} ${classes.notebookTabBadge}`}
                    >
                      {tabCounts[tabKind]}
                    </Badge>
                  </span>
                </Tabs.Tab>
              </Tooltip>
            ))}
          </Tabs.List>
        )}

        {!onlyKind && kind !== "procedure" && (
          <NotebookKindDescription
            kinds={visibleKinds}
            active={kind}
            idPrefix={kindDescriptionIdPrefix}
            testId="notebook-kind-description"
          />
        )}

        <Tabs.Panel value={kind} pt={onlyKind ? 0 : "sm"}>
          <Stack gap="md">
            <div className={classes.notebookToolbar}>
              <TextInput
                className={classes.notebookSearch}
                value={search}
                onChange={(event) => setSearch(event.currentTarget.value)}
                placeholder={
                  isGameNoteTab
                    ? t("Coach.Notebook.GameNote.SearchPlaceholder")
                    : t("Coach.Notebook.SearchPlaceholder")
                }
                aria-label={t("Coach.Notebook.SearchLabel")}
                error={formatNotebookSearchError(t, searchError)}
                leftSection={<Search size="1rem" strokeWidth={2} aria-hidden />}
                rightSection={
                  search.length > 0 ? (
                    <IconAction
                      variant="subtle"
                      color="gray"
                      size="sm"
                      label={t("Coach.Notebook.ClearSearch")}
                      onClick={() => setSearch("")}
                      data-testid="notebook-clear-search"
                    >
                      <X size="0.875rem" strokeWidth={2} aria-hidden />
                    </IconAction>
                  ) : undefined
                }
                data-testid="notebook-search-input"
              />

              <div className={classes.notebookToolbarActions}>
                {isGameNoteTab && coachEnabled && (
                  <>
                    <Button
                      variant="default"
                      className={classes.notebookToolbarButton}
                      classNames={{ label: buttonClasses.ellipsisLabel }}
                      leftSection={<FileInput size="1rem" strokeWidth={2} aria-hidden />}
                      onClick={() => setGameNoteImportOpen(true)}
                      data-testid="notebook-game-import-button"
                    >
                      {t("Coach.GameImport.Entry")}
                    </Button>
                    <Button
                      variant="default"
                      className={classes.notebookToolbarButton}
                      classNames={{ label: buttonClasses.ellipsisLabel }}
                      leftSection={<Table2 size="1rem" strokeWidth={2} aria-hidden />}
                      onClick={() => setSheetImportOpen(true)}
                      data-testid="notebook-sheet-import-button"
                    >
                      {t("Coach.SheetImport.Entry")}
                    </Button>
                  </>
                )}
                {!isGameNoteTab && (
                  <>
                    <Switch
                      label={t("Coach.Notebook.ShowArchived")}
                      checked={showArchived}
                      onChange={(event) => setShowArchived(event.currentTarget.checked)}
                      data-testid="notebook-show-archived"
                    />
                    {kind === "lesson" && (
                      <Button
                        variant="default"
                        className={classes.notebookToolbarButton}
                        classNames={{ label: buttonClasses.ellipsisLabel }}
                        leftSection={<GraduationCap size="1rem" strokeWidth={2} aria-hidden />}
                        loading={pendingEntryId === TRAIN_LESSONS_PENDING_KEY}
                        onClick={() => void handleTrainLessons()}
                        data-testid="notebook-train-lessons-button"
                      >
                        {t("LessonTraining.TrainLessons")}
                      </Button>
                    )}
                    {onlyKind !== "coachNote" && (
                      <Button
                        leftSection={<Plus size="1rem" strokeWidth={2} aria-hidden />}
                        onClick={() => setDialogState({ opened: true, mode: "create" })}
                        data-testid="notebook-new-button"
                      >
                        {t("Coach.Notebook.Action.New")}
                      </Button>
                    )}
                  </>
                )}
                {!onlyKind && (
                  <Menu position="bottom-end" withinPortal>
                    <Menu.Target>
                      <IconAction
                        variant="default"
                        size="lg"
                        label={t("Coach.Notebook.Menu.Label")}
                        disabled={exporting}
                        data-testid="notebook-menu-trigger"
                      >
                        <Ellipsis size="1rem" strokeWidth={2} aria-hidden />
                      </IconAction>
                    </Menu.Target>
                    <Menu.Dropdown data-testid="notebook-menu-dropdown">
                      <Menu.Item
                        leftSection={<FileOutput size="0.875rem" strokeWidth={2} aria-hidden />}
                        disabled={exporting}
                        onClick={() => void handleExport()}
                        data-testid="notebook-menu-export"
                      >
                        {t("Coach.Notebook.Menu.Export")}
                      </Menu.Item>
                      {coachEnabled && (
                        <Menu.Item
                          leftSection={<FileInput size="0.875rem" strokeWidth={2} aria-hidden />}
                          onClick={() => setNoteImportOpen(true)}
                          data-testid="notebook-menu-import"
                        >
                          {t("Coach.Notebook.Menu.Import")}
                        </Menu.Item>
                      )}
                      <Menu.Divider />
                      <Menu.Label data-testid="notebook-menu-backup-date">
                        {latestBackupDate
                          ? t("Coach.Notebook.Menu.LatestBackup", {
                              date: formatCalendarDate(latestBackupDate, i18n?.language),
                            })
                          : t("Coach.Notebook.Menu.NoBackupYet")}
                      </Menu.Label>
                    </Menu.Dropdown>
                  </Menu>
                )}
              </div>
            </div>

            {isGameNoteTab && (
              <MistakeTallyCard
                reloadKey={reloadNonce + notebookRevision}
                activeCategoryId={activeCategoryFilter}
                onFilterCategory={setCategoryFilter}
                onOpenNote={setNoteToReveal}
                onStoreFatal={setStoreFatal}
                onCategoriesChanged={() => setReloadNonce((n) => n + 1)}
              />
            )}

            {listError && (
              <Alert
                color="danger"
                variant="light"
                icon={<AlertCircle size="1rem" />}
                data-testid="notebook-list-error"
              >
                <Group justify="space-between" align="center" gap="sm" wrap="wrap">
                  <Text size="sm">{formatNotebookErrorMessage(t, listError)}</Text>
                  <Button
                    size="xs"
                    variant="default"
                    onClick={() => setReloadNonce((n) => n + 1)}
                    data-testid="notebook-retry-button"
                  >
                    {t("Common.Retry")}
                  </Button>
                </Group>
              </Alert>
            )}

            {firstLoading && !listError && (
              <Group justify="center" py="lg" data-testid="notebook-loading">
                <Loader size="sm" />
              </Group>
            )}

            {isWholeNotebookEmpty && (
              <Card
                withBorder
                radius="lg"
                padding="lg"
                className={classes.card}
                data-testid="notebook-empty"
              >
                <Stack gap="md">
                  <Stack gap={4}>
                    <Title order={2} size="h4">
                      {t("Coach.Notebook.Empty.Title")}
                    </Title>
                    <Text size="sm" c="dimmed">
                      {t("Coach.Notebook.Empty.Intro")}
                    </Text>
                  </Stack>

                  <div className={classes.notebookEmptyKinds}>
                    <div className={classes.notebookEmptyKindTile}>
                      <Text size="sm" fw={600}>
                        {t("Coach.Notebook.Empty.PrincipleTitle")}
                      </Text>
                      <Text size="xs" c="dimmed" mt={4}>
                        {notebookKindDescription(t, "principle")}
                      </Text>
                    </div>
                    <div className={classes.notebookEmptyKindTile}>
                      <Text size="sm" fw={600}>
                        {t("Coach.Notebook.Empty.LessonTitle")}
                      </Text>
                      <Text size="xs" c="dimmed" mt={4}>
                        {notebookKindDescription(t, "lesson")}
                      </Text>
                    </div>
                    <div className={classes.notebookEmptyKindTile}>
                      <Text size="sm" fw={600}>
                        {t("Coach.Notebook.Empty.NoteTitle")}
                      </Text>
                      <Text size="xs" c="dimmed" mt={4}>
                        {notebookKindDescription(t, "note")}
                      </Text>
                    </div>
                  </div>

                  <Group>
                    <Button
                      leftSection={<Plus size="1rem" strokeWidth={2} aria-hidden />}
                      onClick={() => setDialogState({ opened: true, mode: "create" })}
                      data-testid="notebook-empty-create"
                    >
                      {t("Coach.Notebook.Empty.Action")}
                    </Button>
                  </Group>
                </Stack>
              </Card>
            )}

            {isCoachNotesEmpty && (
              <Card
                withBorder
                radius="lg"
                padding="lg"
                className={classes.card}
                data-testid="notebook-empty-coach-notes"
              >
                <Stack gap={4}>
                  <Text size="sm" fw={600}>
                    {t("Coach.Notebook.EmptyKind.CoachNotes")}
                  </Text>
                  <Text size="sm" c="dimmed" data-testid="notebook-empty-kind-description">
                    {notebookKindDescription(t, "coachNote")}
                  </Text>
                </Stack>
              </Card>
            )}

            {isProceduresEmpty && (
              <Card
                withBorder
                radius="lg"
                padding="lg"
                className={classes.card}
                data-testid="notebook-empty-procedures"
              >
                <Stack gap="sm" align="flex-start">
                  <Text size="sm" fw={600}>
                    {t("Coach.Notebook.EmptyKind.Procedures")}
                  </Text>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<Plus size="0.875rem" strokeWidth={2} aria-hidden />}
                    onClick={() => setDialogState({ opened: true, mode: "create" })}
                    data-testid="notebook-empty-create"
                  >
                    {t("Coach.Notebook.Action.New")}
                  </Button>
                </Stack>
              </Card>
            )}

            {isGameNotesEmpty && (
              <Card
                withBorder
                radius="lg"
                padding="lg"
                className={classes.card}
                data-testid="notebook-empty-game-notes"
              >
                <Stack gap={4}>
                  <Text size="sm" data-testid="notebook-empty-kind-howto">
                    {t("Coach.Notebook.EmptyKind.GameNotes")}
                  </Text>
                  <Text size="sm" c="dimmed" data-testid="notebook-empty-kind-description">
                    {notebookKindDescription(t, "gameNote")}
                  </Text>
                </Stack>
              </Card>
            )}

            {isQueryEmpty && (
              <Card
                withBorder
                radius="lg"
                padding="lg"
                className={classes.card}
                data-testid="notebook-empty-search"
              >
                <Stack gap="sm" align="flex-start">
                  <Text size="sm">
                    {trimmedSearch === ""
                      ? t("Coach.Notebook.GameNote.KindFilterEmpty")
                      : t("Coach.Notebook.EmptySearch.Body")}
                  </Text>
                  <Button
                    size="xs"
                    variant="default"
                    onClick={() => {
                      if (trimmedSearch === "") {
                        setCategoryFilter(null);
                      } else {
                        setSearch("");
                      }
                    }}
                    data-testid="notebook-empty-clear-search"
                  >
                    {trimmedSearch === ""
                      ? t("Coach.Notebook.GameNote.ClearKindFilter")
                      : t("Coach.Notebook.ClearSearch")}
                  </Button>
                </Stack>
              </Card>
            )}

            {isCurrentKindEmpty && (
              <Card
                withBorder
                radius="lg"
                padding="lg"
                className={classes.card}
                data-testid="notebook-empty-kind"
              >
                <Stack gap="sm" align="flex-start">
                  <Stack gap={4}>
                    <Text size="sm" fw={600}>
                      {kind === "principle"
                        ? t("Coach.Notebook.EmptyKind.Principles")
                        : kind === "lesson"
                          ? t("Coach.Notebook.EmptyKind.Lessons")
                          : t("Coach.Notebook.EmptyKind.Notes")}
                    </Text>
                    <Text size="sm" c="dimmed" data-testid="notebook-empty-kind-description">
                      {notebookKindDescription(t, kind)}
                    </Text>
                    {kind === "lesson" && (
                      <Text size="sm" c="dimmed" data-testid="notebook-empty-kind-howto">
                        {t("Coach.Notebook.EmptyKind.LessonsHowTo", {
                          more: t("Board.Action.More"),
                          item: t("Board.Action.SavePositionToNotebook"),
                        })}
                      </Text>
                    )}
                  </Stack>
                  <Button
                    size="xs"
                    variant="default"
                    leftSection={<Plus size="0.875rem" strokeWidth={2} aria-hidden />}
                    onClick={() => setDialogState({ opened: true, mode: "create" })}
                  >
                    {t("Coach.Notebook.Action.New")}
                  </Button>
                </Stack>
              </Card>
            )}

            {isGameNoteTab && !isGameNotesEmpty && !isQueryEmpty && gameNotes.length > 0 && (
              <Stack gap="sm" data-testid="notebook-game-notes-list">
                <div className={classes.gameNoteListBar}>
                  {activeCategoryFilter !== null && (
                    <Group gap="xs" wrap="nowrap" data-testid="notebook-kind-filter">
                      <Text size="sm">
                        {t("Coach.Notebook.GameNote.KindFilter", {
                          kind: categoriesById.get(activeCategoryFilter) ?? "",
                          count: gameNotesTotal,
                        })}
                      </Text>
                      <IconAction
                        variant="subtle"
                        color="gray"
                        size="sm"
                        label={t("Coach.Notebook.GameNote.ClearKindFilter")}
                        onClick={() => setCategoryFilter(null)}
                        data-testid="notebook-kind-filter-clear"
                      >
                        <X size="0.875rem" strokeWidth={2} aria-hidden />
                      </IconAction>
                    </Group>
                  )}
                  <Button
                    size="compact-sm"
                    variant="subtle"
                    className={classes.pushEnd}
                    leftSection={
                      allNotesExpanded ? (
                        <ChevronsDownUp size="0.875rem" strokeWidth={2} aria-hidden />
                      ) : (
                        <ChevronsUpDown size="0.875rem" strokeWidth={2} aria-hidden />
                      )
                    }
                    onClick={() =>
                      setExpandedNotes(
                        allNotesExpanded
                          ? new Set()
                          : new Set(gameNotes.map((note) => note.analysisKey)),
                      )
                    }
                    data-testid="notebook-expand-all"
                  >
                    {allNotesExpanded
                      ? t("Coach.Notebook.GameNote.CollapseAll")
                      : t("Coach.Notebook.GameNote.ExpandAll")}
                  </Button>
                </div>
                {gameNotes.map((note) => (
                  <GameNoteCard
                    key={note.analysisKey}
                    note={note}
                    categoriesById={categoriesById}
                    expanded={expandedNotes.has(note.analysisKey)}
                    onToggleExpanded={toggleNoteExpanded}
                    pending={openingKey === note.analysisKey}
                    onOpenGame={(item) => void handleOpenGameNote(item)}
                    onOpenTakeaway={(item, takeaway) => void handleOpenTakeaway(item, takeaway)}
                    onEdit={(item) => setEditingGameNote(item)}
                    onRequestDelete={(item) => setDeleteTarget({ kind: "gameNote", note: item })}
                  />
                ))}

                {gameNotes.length < gameNotesTotal && (
                  <Group justify="center">
                    <Button
                      variant="default"
                      loading={loadingMore}
                      onClick={() => void fetchPage(gameNotes.length, true)}
                      data-testid="notebook-load-more"
                    >
                      {t("Coach.Notebook.Action.LoadMore")}
                    </Button>
                  </Group>
                )}
              </Stack>
            )}

            {!isGameNoteTab &&
              !isWholeNotebookEmpty &&
              !isQueryEmpty &&
              !isCurrentKindEmpty &&
              entries.length > 0 && (
                <Stack gap="lg">
                  {grouped.groups.map((group) => (
                    <Stack
                      key={group.label === null ? "ungrouped" : `group:${group.label}`}
                      gap="sm"
                      data-testid={
                        group.label ? `notebook-group-${group.label}` : "notebook-group-ungrouped"
                      }
                    >
                      {group.label && (
                        <Title order={3} size="h5" className={classes.notebookGroupHeading}>
                          {group.label}
                        </Title>
                      )}
                      <Stack gap="sm">{group.entries.map(renderEntryCard)}</Stack>
                    </Stack>
                  ))}

                  {kind === "principle" && focusCount > NOTEBOOK_RECOMMENDED_FOCUS_PRINCIPLES && (
                    // Below the cards, so the hint appearing on a toggle moves no card.
                    <Text size="xs" c="dimmed" data-testid="notebook-focus-hint">
                      {t("Coach.Notebook.Focus.QuietHint")}
                    </Text>
                  )}

                  {entries.length < total && (
                    <Group justify="center">
                      <Button
                        variant="default"
                        loading={loadingMore}
                        onClick={() => void fetchPage(entries.length, true)}
                        data-testid="notebook-load-more"
                      >
                        {t("Coach.Notebook.Action.LoadMore")}
                      </Button>
                    </Group>
                  )}
                </Stack>
              )}

            {isCoachNoteTab && (
              <Card
                withBorder
                radius="lg"
                padding="md"
                className={classes.card}
                data-testid="notebook-coach-changes-card"
              >
                <Stack gap="sm">
                  <Title order={2} size="h4">
                    {t("Coach.Notebook.Changes.Heading")}
                  </Title>

                  {changesError ? (
                    <Alert
                      color="danger"
                      variant="light"
                      icon={<AlertCircle size="1rem" />}
                      data-testid="notebook-coach-changes-error"
                    >
                      <Group justify="space-between" align="center" gap="sm" wrap="wrap">
                        <Text size="sm">{formatNotebookErrorMessage(t, changesError)}</Text>
                        <Button
                          size="xs"
                          variant="default"
                          onClick={() => setChangesReloadNonce((n) => n + 1)}
                          data-testid="notebook-coach-changes-retry"
                        >
                          {t("Common.Retry")}
                        </Button>
                      </Group>
                    </Alert>
                  ) : changesLoading && !changesLoaded ? (
                    <Group justify="center" py="sm" data-testid="notebook-coach-changes-loading">
                      <Loader size="sm" />
                    </Group>
                  ) : coachChanges.length === 0 ? (
                    <Text size="sm" c="dimmed" data-testid="notebook-coach-changes-empty">
                      {t("Coach.Notebook.Changes.Empty")}
                    </Text>
                  ) : (
                    <div data-testid="notebook-coach-changes-list">
                      {coachChanges.map((change) => (
                        <CoachChangeLine
                          key={change.id}
                          change={change}
                          timestamp={formatChangeTimestamp(change.changedAt, i18n?.language)}
                          onUndone={reloadAfterWrite}
                          onStoreFatal={setStoreFatal}
                        />
                      ))}
                    </div>
                  )}
                </Stack>
              </Card>
            )}
          </Stack>
        </Tabs.Panel>
        {visibleKinds
          .filter((tabKind) => tabKind !== kind)
          .map((tabKind) => (
            <Tabs.Panel key={tabKind} value={tabKind}>
              {null}
            </Tabs.Panel>
          ))}
      </Tabs>

      <NotebookEntryDialog
        opened={dialogState.opened}
        mode={dialogState.opened ? dialogState.mode : "create"}
        initialKind={kind === "gameNote" || kind === "coachNote" ? "note" : kind}
        lockKind={onlyKind != null}
        entry={dialogState.opened && dialogState.mode === "edit" ? dialogState.entry : null}
        groups={groups}
        onClose={() => setDialogState({ opened: false })}
        onSaved={(saved) => {
          setDialogState({ opened: false });
          if (saved.kind !== "procedure" && saved.kind !== kind) {
            onKindChange?.(saved.kind);
          } else {
            reloadAfterWrite();
          }
        }}
      />

      <GameNoteDialog
        opened={editingGameNote !== null}
        snapshot={editingGameNoteSnapshot}
        onClose={() => setEditingGameNote(null)}
        onSaved={() => {
          setEditingGameNote(null);
          setReloadNonce((n) => n + 1);
        }}
        onDeleted={() => {
          setEditingGameNote(null);
          setReloadNonce((n) => n + 1);
        }}
        onCategoriesChanged={() => setReloadNonce((n) => n + 1)}
      />

      <AppModal
        opened={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        pending={deleting}
        title={t("Coach.Notebook.DeleteModal.Title")}
        centered
      >
        <Stack gap="md" data-testid="notebook-delete-modal">
          <Text size="sm">
            {t("Coach.Notebook.DeleteModal.Body", {
              title:
                deleteTarget?.kind === "entry"
                  ? deleteTarget.entry.title
                  : deleteTarget?.kind === "gameNote"
                    ? `${deleteTarget.note.white || "?"} – ${deleteTarget.note.black || "?"}`
                    : "",
            })}
          </Text>
          <Group justify="flex-end" gap="sm">
            <Button variant="default" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              {t("Common.Cancel")}
            </Button>
            <Button
              color="danger"
              loading={deleting}
              onClick={() => void handleConfirmDelete()}
              data-testid="notebook-delete-confirm"
            >
              {t("Coach.Notebook.Action.Delete")}
            </Button>
          </Group>
        </Stack>
      </AppModal>
    </Stack>
  );
}
