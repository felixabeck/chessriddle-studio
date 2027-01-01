import { tauri } from "@/platform/tauri";
import { useDebouncedValue } from "@mantine/hooks";
import { isMissingOrReplacedFile, normalizeError } from "@/platform/errors";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import {
  Badge,
  Box,
  Button,
  Card,
  Group,
  ScrollArea,
  SegmentedControl,
  TextInput,
  Stack,
  Text,
  Tooltip,
  UnstyledButton,
  useMatches,
} from "@mantine/core";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import { coachEnabledAtom } from "@/state/coachAvailability";
import equal from "fast-deep-equal";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import {
  updateRecentFilesAtom,
  isDatabaseRecent,
  recentFileKey,
  lastOpenedAtom,
  type RecentFile,
  recentBooksAtom,
  recentFilesAtom,
  tabsAtom,
} from "@/state/atoms";
import { gameSignature } from "@/utils/databaseGame";
import { stripPgnExtension } from "@/utils/tabFiles";
import { runTabCreation, type Tab } from "@/utils/tabs";
import { openFileInBackground } from "@/utils/backgroundTab";
import { openFile } from "@/utils/openFile";
import type { TabBook } from "@/state/workspaceTypes";
import { bookForTab, pickBookForTab } from "@/utils/openBook";
import { openControlProps } from "@/utils/openGesture";
import { useGameOpen } from "@/components/common/gameOpen";
import { useDatabaseGameOpener } from "@/components/common/useOpenDatabaseGame";
import GameSelector, { type GameSelectorRow } from "@/components/panels/info/GameSelector";
import { StaleFileGameError } from "@/state/fileStructureChange";
import CreateRepertoireModal from "./CreateRepertoireModal";
import ImportModal from "./ImportModal";
import classes from "./NewTabHome.module.css";
import { Clock, Search } from "lucide-react";
import { Emoji, EmojiLabel } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import { useNavigate } from "@tanstack/react-router";
import dayjs from "dayjs";
import { useTranslation } from "react-i18next";

import { FileIcon } from "@/components/files/FileIcon";
import { useTrainingSession } from "@/components/chessriddle/useTrainingSession";
import { chessRiddleTrainingSessions as trainingSessions } from "@/state/chessRiddleTraining";

import { libraryDiscoveryFailed, useLibraryData } from "@/components/library/useLibraryData";
import {
  duePracticeChapterOf,
  dueTotalLabel,
  useLibraryDueCounts,
} from "@/components/library/useLibraryDueCounts";
import TrainOpeningsPopover from "@/components/panels/practice/TrainOpeningsPopover";
import { useOwnGamesFeed } from "@/components/library/useOwnGamesFeed";
import { openDatabaseTab } from "@/components/databases/openDatabaseTab";
import {
  compareLibraryRows,
  libraryFileMetadata,
  type LibraryRow,
} from "@/components/library/libraryData";
import type { OwnGame } from "@/components/library/ownGamesFeed";
import type { FileMetadata, FileType } from "@/components/files/file";
import { databaseGameOpenedKey } from "@/state/lastOpened";
import { ChessBookIcon } from "@/components/common/iconCatalog";
import { capabilityKey } from "@/utils/pathCapabilities";
import type { RecentBook } from "@/state/recentBooks";
import { databaseMetadataFailureMessage, NAME_SEARCH_DEBOUNCE_MS, query_games } from "@/utils/db";
import { formatNumber, formatRelativeTime } from "@/utils/format";

type HomeRow =
  | LibraryRow
  | {
      kind: "game";
      key: string;
      name: string;
      modified: number;
      opened?: number;
      recent?: Extract<RecentFile, { kind: "database" }>;
      own?: OwnGame;
    }
  | {
      kind: "book";
      key: string;
      name: string;
      modified: number;
      opened: number;
      book: RecentBook;
    };

function rowFileType(row: HomeRow): FileType {
  return row.kind === "file"
    ? "metadata" in row.file
      ? row.file.metadata.type
      : row.file.type
    : "game";
}

const recentFileDateFormat = "YYYY-MM-DD HH:mm";

function PositionsToTrainBadge({ count }: { count: number | null }) {
  const { t, i18n } = useTranslation();
  if (!count) return null;

  return (
    <Badge className={classes.dueBadge} size="sm" variant="light" color="warning">
      {formatNumber(count, i18n.language)} {t("Home.Library.Due")}
    </Badge>
  );
}

function LibraryItemRow({
  row,
  count,
  secondary,
  disabled,
  expanded,
  counting,
  onOpen,
  onOpenInBackground,
}: {
  row: HomeRow;
  count: number | null;
  secondary?: string;
  disabled: boolean;
  expanded?: boolean;
  counting?: boolean;
  onOpen: (row: HomeRow) => void;
  /** Absent for a row that does not open a tab: a database, or practice. */
  onOpenInBackground?: (row: HomeRow) => void;
}) {
  const { t, i18n } = useTranslation();
  const time = row.opened ?? row.modified;
  const own = row.kind === "game" ? row.own : undefined;
  const gameDate = own?.game.date;
  const name =
    row.kind !== "book" && row.name === "Unknown"
      ? `${t("Home.RecentFiles.UntitledGame")} · ${new Intl.DateTimeFormat(i18n.language, { dateStyle: "medium" }).format(time)}`
      : row.kind === "book"
        ? row.name
        : stripPgnExtension(row.name);
  return (
    <UnstyledButton
      className={classes.libraryRow}
      disabled={disabled}
      aria-expanded={row.kind === "file" ? !!expanded : undefined}
      aria-busy={counting || undefined}
      {...openControlProps(
        () => onOpen(row),
        onOpenInBackground && (() => onOpenInBackground(row)),
      )}
      data-library-row
      data-kind={row.kind}
    >
      {row.kind === "book" ? (
        <ChessBookIcon size={20} className={classes.icon} />
      ) : (
        <FileIcon type={rowFileType(row)} size={20} className={classes.icon} />
      )}
      <Box className={classes.rowContent}>
        <Group gap={4} wrap="nowrap">
          <Text className={classes.rowName} size="sm" fw={500}>
            {name}
          </Text>
          <PositionsToTrainBadge count={count} />
        </Group>
        {secondary && (
          <Text size="xs" c="dimmed" className={classes.secondary}>
            {secondary}
          </Text>
        )}
      </Box>
      {own ? (
        gameDate && gameDate !== "????.??.??" ? (
          <Text size="xs" c="dimmed" className={classes.time}>
            {gameDate}
          </Text>
        ) : null
      ) : (
        time > 0 && (
          <Tooltip label={dayjs(time).format(recentFileDateFormat)}>
            <Group gap={4} wrap="nowrap" className={classes.time}>
              <Clock size={14} />
              <Text size="xs" c="dimmed">
                {formatRelativeTime(time, Date.now(), i18n.language)}
              </Text>
            </Group>
          </Tooltip>
        )
      )}
    </UnstyledButton>
  );
}

export default function NewTabHome({ id }: { id: string }) {
  const store = useStore();
  const { t } = useTranslation();
  useTrainingSession(id);
  const puzzleOpening = useRef(false);
  const homeOwner = useRef<symbol | null>(null);
  useEffect(() => {
    const owner = Symbol("New Tab puzzle action");
    homeOwner.current = owner;
    return () => {
      homeOwner.current = null;
    };
  }, [id]);

  const [openModal, setOpenModal] = useState(false);
  // The card mentions photos only while the Import Game dialog offers its Photo tab.
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const [openRepertoireModal, setOpenRepertoireModal] = useState(false);
  const [, setTabs] = useAtom(tabsAtom);

  const recentBooks = useAtomValue(recentBooksAtom);
  const [recentFiles, setRecentFiles] = useAtom(recentFilesAtom);
  const openDatabaseGameTab = useDatabaseGameOpener();
  const updateRecentFiles = useSetAtom(updateRecentFilesAtom);
  const navigate = useNavigate();
  const [lastOpened] = useAtom(lastOpenedAtom);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const filterOrientation = useMatches({ base: "vertical", sm: "horizontal" } as const, {
    getInitialValueInEffect: false,
  });
  const search = query.trim();
  const [debouncedSearch] = useDebouncedValue(search, NAME_SEARCH_DEBOUNCE_MS);
  const library = useLibraryData();
  const due = useLibraryDueCounts(library.rows);
  const feed = useOwnGamesFeed(
    library.collections,
    debouncedSearch,
    filter === "games" || (filter === "all" && !!debouncedSearch),
  );
  const opening = useRef<AbortController | null>(null);
  useEffect(() => () => opening.current?.abort(), []);

  type FileRequest = { key: string; controller: AbortController };
  const fileRequest = useRef<FileRequest | null>(null);
  const [countingFile, setCountingFile] = useState<string | null>(null);
  const [picker, setPicker] = useState<{ request: FileRequest; file: FileMetadata } | null>(null);
  const [chapters, setChapters] = useState<Map<number, GameSelectorRow>>(new Map());
  const [reloadGeneration, setReloadGeneration] = useState(0);
  const retireRowOpens = useCallback(() => {
    opening.current?.abort();
    opening.current = null;
    fileRequest.current?.controller.abort();
    fileRequest.current = null;
    setCountingFile(null);
    setPicker(null);
    setChapters(new Map());
    setReloadGeneration(0);
  }, []);
  useEffect(() => {
    retireRowOpens();
    return () => {
      fileRequest.current?.controller.abort();
      fileRequest.current = null;
    };
  }, [id, filter, search, retireRowOpens]);

  /** Takes a file that can never open again off the recent list. */
  const pruneRecentFile = (
    cause: unknown,
    file: FileMetadata,
    prune: "not-found" | "not-found-or-replaced" | "never",
  ) => {
    // Counting resolves only the stored handle, so its conflict means the file was replaced and
    // the row can never open again. An open's conflict may come from later work on a live file.
    if (
      (prune !== "never" && normalizeError(cause).category === "not-found") ||
      (prune === "not-found-or-replaced" && isMissingOrReplacedFile(cause))
    ) {
      setRecentFiles((current) =>
        current.filter(
          (entry) => isDatabaseRecent(entry) || entry.handle.id.id !== file.handle.id.id,
        ),
      );
    }
  };
  const reportFileError = async (
    cause: unknown,
    file: FileMetadata,
    request: FileRequest,
    prune: "not-found" | "not-found-or-replaced" | "never",
  ) => {
    if (fileRequest.current !== request || request.controller.signal.aborted) return;
    pruneRecentFile(cause, file, prune);
    notifyUnlessCancelled(t("Common.Error"), cause);
    if (cause instanceof StaleFileGameError && fileRequest.current === request) {
      try {
        const numGames = await tauri.countPgnGames(file.handle, {
          signal: request.controller.signal,
        });
        if (fileRequest.current !== request || request.controller.signal.aborted) return;
        setPicker((current) =>
          current?.request === request
            ? { ...current, file: { ...current.file, numGames } }
            : current,
        );
        setReloadGeneration((previous) => previous + 1);
      } catch (error) {
        if (fileRequest.current === request && !request.controller.signal.aborted)
          notifyUnlessCancelled(t("Common.Error"), error);
      }
    }
  };
  const fileOpen = useGameOpen(
    (
      {
        file,
        request,
        index,
        expected,
        panel,
      }: {
        file: FileMetadata;
        request: FileRequest;
        index?: number;
        expected?: GameSelectorRow["identity"];
        panel?: "practice";
      },
      background,
    ) => {
      const game = index !== undefined ? { gameNumber: index, expected } : {};
      if (background) {
        // It outlives the list it was chosen in, so its failure is told also when that is gone.
        return openFileInBackground(file, setTabs, { ...game, store }).catch((cause: unknown) =>
          fileRequest.current === request
            ? reportFileError(cause, file, request, "never")
            : notifyUnlessCancelled(t("Common.Error"), cause),
        );
      }
      return runTabCreation({
        create: () =>
          openFile(file, setTabs, {
            ownerId: id,
            store,
            signal: request.controller.signal,
            ...game,
            ...(panel ? { panel } : {}),
          }),
        onSuccess: () => navigate({ to: "/" }),
        onError: (cause) =>
          reportFileError(cause, file, request, index === undefined ? "not-found" : "never"),
      });
    },
    (cause) => notifyUnlessCancelled(t("Common.Error"), cause),
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const checkFiles = async () => {
      const checkedRecentFiles = await Promise.all(
        recentFiles.map(async (file) => {
          try {
            if (isDatabaseRecent(file)) {
              const result = await tauri.getDbGame(
                file.database,
                file.gameId,
                file.linked ?? null,
                { signal: controller.signal },
              );
              if (result.kind === "missing") return null;
              const linked = result.game.linked
                ? { locator: result.game.linked, signature: gameSignature(result.game) }
                : undefined;
              if (result.game.id !== file.gameId || !equal(linked, file.linked)) {
                return { ...file, gameId: result.game.id, linked };
              }
              return file;
            }
            await tauri.countPgnGames(file.handle, { signal: controller.signal });
            return file;
          } catch (cause) {
            // Deleted or replaced at its path: the stored handle can never resolve again.
            return !isDatabaseRecent(file) && isMissingOrReplacedFile(cause) ? null : file;
          }
        }),
      );
      if (
        !cancelled &&
        !controller.signal.aborted &&
        checkedRecentFiles.some((file, i) => file !== recentFiles[i])
      ) {
        updateRecentFiles((current) =>
          current.flatMap((file) => {
            const index = recentFiles.indexOf(file);
            const checked = index < 0 ? file : checkedRecentFiles[index];
            return checked ? [checked] : [];
          }),
        );
      }
    };
    void checkFiles();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [recentFiles, updateRecentFiles]);

  const openRecentFile = useCallback(
    async (
      file: Extract<RecentFile, { kind: "database" }>,
      options: NonNullable<Parameters<typeof openDatabaseGameTab>[1]>,
    ) => {
      const { signal } = options;
      try {
        const result = await tauri.getDbGame(file.database, file.gameId, file.linked ?? null, {
          signal,
        });
        if (signal?.aborted) return;
        if (result.kind === "missing") {
          setRecentFiles((current) =>
            current.filter((entry) => recentFileKey(entry) !== recentFileKey(file)),
          );
          notifyUnlessCancelled(t("Common.Error"), {
            category: "not-found",
            message: t("GameReferences.Missing"),
          });
          return;
        }
        await openDatabaseGameTab(
          { game: result.game, database: file.database, databaseTitle: file.databaseTitle },
          options,
        );
      } catch (cause) {
        if (!signal?.aborted) notifyUnlessCancelled(t("Common.Error"), cause);
      }
    },
    [setRecentFiles, openDatabaseGameTab, t],
  );
  const openOwnGame = (
    { game, collection }: NonNullable<Extract<HomeRow, { kind: "game" }>["own"]>,
    options: Parameters<typeof openDatabaseGameTab>[1],
  ) =>
    openDatabaseGameTab(
      { game, database: collection.database, databaseTitle: stripPgnExtension(collection.name) },
      options,
    );

  // A book that was moved meanwhile opens too: its panel then offers "Open again…" at this page.
  const openBook = (opened: { name: string; book: TabBook }) => {
    setTabs((prev: Tab[]) =>
      prev.map((tab) =>
        tab.value === id && tab.type === "new" ? { ...tab, ...opened, type: "analysis" } : tab,
      ),
    );
  };

  const openRow = async (row: HomeRow) => {
    if (row.kind === "file") {
      const wasCurrent = fileRequest.current?.key === row.key;
      retireRowOpens();
      if (wasCurrent) return;
      const request = { key: row.key, controller: new AbortController() };
      fileRequest.current = request;
      setCountingFile(row.key);
      const file = libraryFileMetadata(row.file);
      try {
        const numGames = await tauri.countPgnGames(file.handle, {
          signal: request.controller.signal,
        });
        if (fileRequest.current !== request || request.controller.signal.aborted) return;
        const counted = { ...file, numGames };
        // A repertoire opens its tree tab (C6); its due row trains where its due cards are.
        const repertoire = counted.metadata.type === "repertoire";
        if (numGames > 1 && !repertoire) setPicker({ request, file: counted });
        else {
          const index =
            repertoire && filter === "due"
              ? await duePracticeChapterOf(counted, due.decks.get(row.key))
              : undefined;
          if (fileRequest.current !== request || request.controller.signal.aborted) return;
          await fileOpen.activate({
            file: counted,
            request,
            ...(index !== undefined ? { index } : {}),
            panel: filter === "due" ? "practice" : undefined,
          });
          if (fileRequest.current === request) retireRowOpens();
        }
      } catch (cause) {
        if (fileRequest.current !== request || request.controller.signal.aborted) return;
        reportFileError(cause, file, request, "not-found-or-replaced");
        retireRowOpens();
      } finally {
        if (fileRequest.current === request) setCountingFile(null);
      }
      return;
    }
    retireRowOpens();
    if (row.kind === "book") {
      openBook({ name: row.name, book: bookForTab(store, row.book.handle) });
      return;
    }
    const controller = new AbortController();
    opening.current = controller;
    try {
      if (row.kind === "game" && row.recent) {
        await openRecentFile(row.recent, { signal: controller.signal, ownerId: id, store });
      } else if (row.kind === "database") {
        if (row.database.type !== "success") throw new Error(row.database.error);
        openDatabaseTab({ database: row.database, navigate });
      } else if (row.kind === "collection" && row.collection.database) {
        const database = row.collection.database;
        const metadata = await tauri.getDbInfo(database);
        if (controller.signal.aborted) return;
        if (metadata.status !== "ready") throw new Error(databaseMetadataFailureMessage(metadata));
        if (metadata.game_count === 1) {
          const result = await query_games(
            database,
            {
              options: { sort: "newest", direction: "desc", page: 1, pageSize: 1, skipCount: true },
            },
            { signal: controller.signal },
          );
          if (controller.signal.aborted) return;
          const game = result.data[0];
          if (!game) throw new Error(t("Home.Library.OpenFailed"));
          await openDatabaseGameTab(
            { game, database, databaseTitle: stripPgnExtension(row.name) },
            { signal: controller.signal, ownerId: id, store },
          );
        } else
          openDatabaseTab({
            database: { ...metadata, type: "success", file: database, collection: row.collection },
            navigate,
          });
      } else if (row.kind === "game" && row.own) {
        await openOwnGame(row.own, { signal: controller.signal, ownerId: id, store });
      }
    } catch (cause) {
      if (!controller.signal.aborted) notifyUnlessCancelled(t("Home.Library.OpenFailed"), cause);
    } finally {
      if (opening.current === controller) opening.current = null;
    }
  };

  // Opens the row's tab beside this page, which stays as it is. No other open cancels it; only the
  // choice among a file's games is the page's own, as on a click.
  const openRowInBackground = async (row: HomeRow) => {
    try {
      if (row.kind === "file") {
        const file = libraryFileMetadata(row.file);
        const prune = (reason: "not-found" | "not-found-or-replaced") => (cause: unknown) => {
          pruneRecentFile(cause, file, reason);
          throw cause;
        };
        const numGames = await tauri
          .countPgnGames(file.handle)
          .catch(prune("not-found-or-replaced"));
        // A file of several games asks which one first, as on a click.
        if (numGames > 1 && file.metadata.type !== "repertoire") return await openRow(row);
        await openFileInBackground({ ...file, numGames }, setTabs, { store }).catch(
          prune("not-found"),
        );
      } else if (row.kind === "game" && row.recent) {
        await openRecentFile(row.recent, { store, background: true });
      } else if (row.kind === "game" && row.own) {
        await openOwnGame(row.own, { store, background: true });
      }
    } catch (cause) {
      notifyUnlessCancelled(t("Home.Library.OpenFailed"), cause);
    }
  };

  /** Opens a game of the file whose games are listed. */
  const openListedGame = (index: number, background = false) => {
    const chapter = chapters.get(index);
    if (!picker || !chapter || chapter.omission || index < 0 || index >= picker.file.numGames)
      return;
    void (background ? fileOpen.openInBackground : fileOpen.activate)({
      ...picker,
      index,
      expected: chapter.identity,
      panel: filter === "due" ? "practice" : undefined,
    });
  };

  const matches = (row: HomeRow) =>
    row.name.toLocaleLowerCase().includes(search.toLocaleLowerCase());
  const recentGames: HomeRow[] = recentFiles
    .filter(isDatabaseRecent)
    .map((recent) => ({
      kind: "game" as const,
      key: databaseGameOpenedKey(recent.database, recent.gameId),
      name: recent.name,
      modified: 0,
      opened: Math.max(
        recent.lastOpened,
        lastOpened[databaseGameOpenedKey(recent.database, recent.gameId)] ?? 0,
      ),
      recent,
    }))
    .sort(compareLibraryRows)
    .slice(0, 10);
  const ownGames: HomeRow[] = feed.games.map((own) => ({
    kind: "game",
    key: databaseGameOpenedKey(own.collection.database!, own.game.id),
    name: `${own.game.white} - ${own.game.black}`,
    modified: 0,
    own,
    opened: lastOpened[databaseGameOpenedKey(own.collection.database!, own.game.id)],
  }));
  const books: HomeRow[] = recentBooks.map((book) => ({
    kind: "book",
    key: `book:${capabilityKey(book.handle)}`,
    name: book.title,
    modified: 0,
    opened: book.lastOpened,
    book,
  }));
  let rows: HomeRow[];
  if (filter === "books") {
    rows = books.filter(matches);
  } else if (filter === "due") {
    rows = [...due.dueRows]
      // Waiting reviews first, so a large import nobody has trained yet does not bury them.
      .sort(
        (a, b) =>
          b.reviews - a.reviews ||
          (b.count ?? 0) - (a.count ?? 0) ||
          compareLibraryRows(a.file, b.file),
      )
      .map((row) => row.file)
      .filter(matches);
  } else if (filter === "repertoires") {
    rows = library.rows.filter((row) => rowFileType(row) === "repertoire" && matches(row));
  } else if (filter === "games") {
    rows = [
      ...library.rows.filter((row) => row.kind === "database" && matches(row)),
      ...library.rows.filter(
        (row) => row.kind === "file" && rowFileType(row) === "game" && matches(row),
      ),
      ...ownGames,
    ];
  } else {
    rows = search
      ? [...library.rows, ...books].filter(matches)
      : [...library.rows, ...recentGames, ...books].sort(compareLibraryRows);
    if (search) {
      const seen = new Set(rows.map((row) => row.key));
      for (const row of [...recentGames.filter(matches), ...ownGames]) {
        if (!seen.has(row.key)) {
          rows.push(row);
          seen.add(row.key);
        }
      }
    }
  }
  const discoveryFailed = libraryDiscoveryFailed(library);
  const incomplete = library.loading || due.incomplete || discoveryFailed;
  const actionGroups = [
    [
      {
        icon: <Emoji glyph={emojiOf("play")} size="1.125rem" />,
        description: t("Home.Card.PlayChess.Desc"),
        label: t("Home.Card.PlayChess.Button"),
        onClick: () => {
          setTabs((prev: Tab[]) =>
            prev.map((tab) =>
              tab.value === id ? { ...tab, name: t("Home.NewGame"), type: "play" } : tab,
            ),
          );
        },
      },
      {
        icon: <Emoji glyph={emojiOf("analysis")} size="1.125rem" />,
        description: t("Home.Card.AnalysisBoard.Desc"),
        label: t("Home.Card.AnalysisBoard.Title"),
        onClick: () => {
          setTabs((prev: Tab[]) =>
            prev.map((tab) =>
              tab.value === id
                ? { ...tab, name: t("Home.Card.AnalysisBoard.Title"), type: "analysis" }
                : tab,
            ),
          );
        },
      },
      {
        icon: <Emoji glyph={emojiOf("puzzles")} size="1.125rem" />,
        description: t("Home.Card.Puzzle.Desc"),
        label: t("Home.Card.Puzzle.Title"),
        onClick: async () => {
          if (puzzleOpening.current) return;
          puzzleOpening.current = true;
          const owner = homeOwner.current;
          try {
            const state = trainingSessions.ensure(id);
            const available =
              state.available === null && state.failedOperation !== "availability"
                ? await trainingSessions.available(id)
                : state.available;
            if (!owner || homeOwner.current !== owner) return;
            setTabs((prev) =>
              prev.map((tab) =>
                tab.value === id && tab.type === "new"
                  ? {
                      ...tab,
                      name: t("Home.PuzzleTraining"),
                      type: "puzzles",
                      ...(available === false ? {} : { puzzleSource: "chessriddle" as const }),
                    }
                  : tab,
              ),
            );
          } finally {
            puzzleOpening.current = false;
          }
        },
      },
      {
        icon: <Emoji glyph={emojiOf("endgames")} size="1.125rem" />,
        description: t("Home.Card.Endgames.Desc"),
        label: t("Home.Card.Endgames.Title"),
        onClick: () => {
          setTabs((prev: Tab[]) =>
            prev.map((tab) =>
              tab.value === id && tab.type === "new"
                ? { ...tab, name: t("Home.Card.Endgames.Title"), type: "endgames" }
                : tab,
            ),
          );
        },
      },
      {
        icon: <Emoji glyph={emojiOf("coordinates")} size="1.125rem" />,
        description: t("Home.Card.Coordinates.Desc"),
        label: t("Coordinates.Title"),
        onClick: () => {
          setTabs((prev: Tab[]) =>
            prev.map((tab) =>
              tab.value === id && tab.type === "new"
                ? { ...tab, name: t("Coordinates.Title"), type: "coordinates" }
                : tab,
            ),
          );
        },
      },
      {
        icon: <Emoji glyph={emojiOf("trainOpenings")} size="1.125rem" />,
        description: t("Home.Card.TrainOpenings.Desc"),
        label: t("Home.Card.TrainOpenings.Title"),
        wrap: (button: ReactNode) => (
          <TrainOpeningsPopover
            launch={{ kind: "inNewTab", newTabId: id }}
            due={due}
            folders={library.repertoireFolders}
            listingInFlight={library.loading}
            discoveryFailed={discoveryFailed}
            trigger={button}
          />
        ),
      },
    ],
    [
      {
        icon: <Emoji glyph={emojiOf("repertoire")} size="1.125rem" />,
        description: t("Home.Card.NewRepertoire.Desc"),
        label: t("Home.Card.NewRepertoire.Title"),
        onClick: () => {
          setOpenRepertoireModal(true);
        },
      },
      {
        icon: <Emoji glyph={emojiOf("chessBook")} size="1.125rem" />,
        description: t("Home.Card.OpenBook.Desc"),
        label: t("Home.Card.OpenBook.Button"),
        onClick: async () => {
          try {
            openBook(await pickBookForTab(store));
          } catch (error) {
            notifyUnlessCancelled(t("Common.Error"), error, undefined, t("Book.Unreadable"));
          }
        },
      },
      {
        icon: <Emoji glyph={emojiOf("importGame")} size="1.125rem" />,
        description: coachEnabled
          ? t("Home.Card.ImportGame.Desc")
          : t("Home.Card.ImportGame.DescNoPhoto"),
        label: t("Home.Card.ImportGame.Button"),
        onClick: () => {
          setOpenModal(true);
        },
      },
    ],
  ];

  return (
    <>
      <ImportModal
        ownerId={id}
        openModal={openModal}
        setOpenModal={setOpenModal}
        setTabs={setTabs}
      />
      <CreateRepertoireModal opened={openRepertoireModal} setOpened={setOpenRepertoireModal} />
      <Box className={classes.home}>
        <Group gap="sm" className={classes.actions} data-home-actions>
          {actionGroups.map((group, index) => (
            <Group gap="sm" key={index}>
              {group.map((action) => {
                const button = (
                  <Button
                    variant="default"
                    leftSection={action.icon}
                    onClick={"onClick" in action ? action.onClick : undefined}
                    className={classes.action}
                    data-home-action
                  >
                    {action.label}
                  </Button>
                );
                const control =
                  "wrap" in action && action.wrap ? (
                    <div style={{ display: "inline-flex" }}>{action.wrap(button)}</div>
                  ) : (
                    button
                  );
                return (
                  <Tooltip label={action.description} key={action.label}>
                    {control}
                  </Tooltip>
                );
              })}
            </Group>
          ))}
        </Group>
        <Card withBorder className={classes.library} data-home-library>
          <Stack gap="md" mih={0} flex={1}>
            <Text fw={600} size="lg" data-home-title>
              <EmojiLabel glyph={emojiOf("library")} label={t("Library.Title")} />
            </Text>
            <TextInput
              aria-label={t("Home.Library.Search")}
              placeholder={t("Home.Library.Search")}
              leftSection={<Search size={16} />}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            <SegmentedControl
              orientation={filterOrientation}
              className={classes.filters}
              value={filter}
              onChange={setFilter}
              data={[
                {
                  value: "all",
                  label: <EmojiLabel glyph={emojiOf("allFiles")} label={t("Home.Library.All")} />,
                },
                {
                  value: "repertoires",
                  label: (
                    <EmojiLabel
                      glyph={emojiOf("repertoire")}
                      label={t("Home.Library.Repertoires")}
                    />
                  ),
                },
                {
                  value: "games",
                  label: <EmojiLabel glyph={emojiOf("game")} label={t("Home.Library.Games")} />,
                },
                ...(books.length > 0
                  ? [
                      {
                        value: "books",
                        label: (
                          <EmojiLabel
                            glyph={emojiOf("chessBook")}
                            label={t("Home.Library.Books")}
                          />
                        ),
                      },
                    ]
                  : []),
                {
                  value: "due",
                  label: <EmojiLabel glyph={emojiOf("due")} label={t("Home.Library.Due")} />,
                },
              ]}
            />
            {!library.workspace && (
              <Text size="sm" c="dimmed">
                {t("Home.Library.NoWorkspace")}
              </Text>
            )}
            {discoveryFailed && (
              <Text size="sm" role="status">
                {t("Home.Library.LoadFailed")}
              </Text>
            )}
            {feed.incompleteCount > 0 && (
              <Text size="sm" role="status">
                {t("Home.Library.GamesIncomplete", { count: feed.incompleteCount })}
              </Text>
            )}
            {filter === "games" && library.collections === undefined && !library.loading && (
              <Text size="sm" c="dimmed">
                {t("Home.Library.GameFiles")}
              </Text>
            )}
            {filter === "due" && due.dueRows.length > 0 && (
              <Text size="sm" c="dimmed">
                {dueTotalLabel(
                  t,
                  due.total,
                  due.dueRows.filter((row) => row.count !== null).length,
                )}
                {incomplete && <> · {t("Home.DuePractice.Incomplete")}</>}
              </Text>
            )}
            <ScrollArea className={classes.list} data-home-list>
              <Stack gap={0}>
                {rows.map((row) => {
                  const practice = due.rows.find((entry) => entry.file.key === row.key);
                  const disabled =
                    row.kind === "collection" &&
                    (!row.collection.database || row.collection.status !== "ready");
                  const secondary = disabled
                    ? t("Home.Library.CollectionUnavailable")
                    : practice?.failed
                      ? t("Home.DuePractice.LoadFailed")
                      : row.kind === "game"
                        ? stripPgnExtension(
                            row.recent?.databaseTitle ?? row.own?.collection.name ?? "",
                          )
                        : row.kind === "database"
                          ? t("Library.GamesDatabase")
                          : row.kind === "book"
                            ? t("Home.Library.BookPage", {
                                page: row.book.page,
                                total: row.book.pageCount,
                              })
                            : undefined;
                  return (
                    <Box key={row.key}>
                      <LibraryItemRow
                        row={row}
                        count={practice?.count ?? null}
                        secondary={secondary}
                        disabled={disabled}
                        expanded={picker?.request.key === row.key}
                        counting={countingFile === row.key}
                        onOpen={(item) => void openRow(item)}
                        onOpenInBackground={
                          filter !== "due" && (row.kind === "file" || row.kind === "game")
                            ? (item) => void openRowInBackground(item)
                            : undefined
                        }
                      />
                      {picker?.request.key === row.key && (
                        <Box className={classes.chapters}>
                          <GameSelector
                            maxHeight="16rem"
                            games={chapters}
                            setGames={setChapters}
                            setPage={(index) => openListedGame(index)}
                            onOpenInBackground={
                              filter === "due" ? undefined : (index) => openListedGame(index, true)
                            }
                            total={picker.file.numGames}
                            path={picker.file.handle}
                            activePage={-1}
                            reloadGeneration={reloadGeneration}
                          />
                        </Box>
                      )}
                    </Box>
                  );
                })}
                {(library.loading ||
                  feed.loading ||
                  (filter === "due" && due.incomplete && rows.length === 0)) && (
                  <Text size="sm" c="dimmed" role="status">
                    {t("Common.Loading")}
                  </Text>
                )}
                {rows.length === 0 && !library.loading && !feed.loading && (
                  <Text c="dimmed">
                    {filter === "due" && !incomplete
                      ? t("Home.DuePractice.NothingDue")
                      : t("Home.Library.Empty")}
                  </Text>
                )}
                {feed.active && feed.hasMore && (
                  <Button
                    variant="subtle"
                    loading={feed.loading}
                    onClick={() => void feed.showMore()}
                  >
                    {t("Home.Library.ShowMore")}
                  </Button>
                )}
              </Stack>
            </ScrollArea>
            <Button
              variant="subtle"
              className={classes.libraryLink}
              onClick={() => void navigate({ to: "/library" })}
            >
              {t("Home.Library.OpenLibrary")}
            </Button>
          </Stack>
        </Card>
      </Box>
    </>
  );
}
