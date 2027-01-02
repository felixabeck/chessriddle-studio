import { tauri } from "@/platform/tauri";
import { Box, Divider, Group, SegmentedControl, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
  type LibraryGameOrder,
  libraryGameOrderAtom,
  libraryGamePositionAtom,
} from "@/components/library/memory";
import { type NewestFirst, orderOfGames } from "@/components/library/useNewestFirst";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useStore } from "jotai";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useElementSize } from "@mantine/hooks";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useFileWriteRevision } from "@/platform/fileWrites";
import { tabsAtom } from "@/state/atoms";
import { StaleFileGameError } from "@/state/fileStructureChange";
import { rootFontPx } from "@/hooks/useRootFontPx";
import { OpenGameButton, useGameOpen } from "@/components/common/gameOpen";
import NewGameButton from "@/components/boards/NewGameButton";
import { openFileInBackground } from "@/utils/backgroundTab";
import { openFile } from "@/utils/openFile";
import { runTabCreation } from "@/utils/tabs";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { normalizeError } from "@/platform/errors";
import {
  advanceRowsAfterTagWrite,
  certainWriteIdentity,
  fileGameHasBlockingOpenTab,
} from "@/utils/fileGameWrite";
import { readFileGame, setFileGameOrientation } from "@/utils/files";
import { copyGameToDatabase } from "../databases/copyGameToDatabase";
import GamePreview from "../databases/GamePreview";
import GameSelector, { type GameSelectorRow } from "../panels/info/GameSelector";
import { NamedPositionList, type NamedPositionEntry } from "../panels/practice/NamedPositionList";
import type { FocusLanding } from "@/state/atoms";
import { lineAlong, subtreeCountsFor, type SubtreeCount } from "@/utils/repertoireCounts";
import { collectNamedPositions, type NamedPosition } from "@/utils/namedPositionNesting";
import { getBoardState, type TreeNode } from "@/utils/treeReducer";
import type { FileMetadata } from "./file";
import { reorderFileLines, type MoveLines } from "./reorderLines";
import { useChapterTraining } from "./TrainRepertoires";
import { markFileTabsFreshness } from "@/state/fileStructureEffects";
import classes from "./FileCard.module.css";

// Below this card width the preview's move list has no room beside the board, and the action row
// stacks. In rem, because both needs grow with the font scale
// while a window width in px does not.
const PREVIEW_CONTROLS_MIN_WIDTH_REM = 26;
const GAME_LIST_MIN_HEIGHT = "8rem";

// The parent keys this card by the handle key, so a different file remounts its game-name cache.
function FileCard({
  selected,
  newestFirst,
  actions,
  training,
}: {
  selected: FileMetadata;
  /** The games by date, when the file can be listed that way; `null` while that is being read. */
  newestFirst?: NewestFirst;
  /** The actions beside Open game, instead of the file's own New game. */
  actions?: (fullWidth: boolean) => ReactNode;
  /** A repertoire's Train, right after Open chapter. */
  training?: (fullWidth: boolean) => ReactNode;
}) {
  const { t } = useTranslation();

  const [tabs, setTabs] = useAtom(tabsAtom);
  const workspace = useStore();
  const navigate = useNavigate();
  const { cache, mutate } = useSWRConfig();

  const [selectedGame, setSelectedGame] = useState<string | null>(null);
  const [previewIdentity, setPreviewIdentity] = useState<{
    index: number;
    stamp: string;
    revision: string;
  } | null>(null);
  const [previewOmitted, setPreviewOmitted] = useState(false);
  const [loadedPreviewIndex, setLoadedPreviewIndex] = useState<number | null>(null);
  const [position, setPosition] = useAtom(libraryGamePositionAtom);
  const [games, setGames] = useState<Map<number, GameSelectorRow>>(new Map());
  const [reloadGeneration, setReloadGeneration] = useState(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Two handles with the same key are the same file, so a new handle object must not retrigger the read.
  const handleRef = useRef(selected.handle);
  handleRef.current = selected.handle;
  const handleKey = fileWorkspaceKey(selected.handle);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const [gameOrder, setGameOrder] = useAtom(libraryGameOrderAtom);
  // After a switch of the order the list starts at its top instead of at the previewed game.
  const [orderSwitched, setOrderSwitched] = useState(false);
  const orderPending = gameOrder === "newest" && newestFirst === null;
  const shownOrder = useMemo(
    () =>
      gameOrder === "newest" && newestFirst
        ? orderOfGames(newestFirst, selected.numGames)
        : undefined,
    [gameOrder, newestFirst, selected.numGames],
  );
  const picked = position?.key === handleKey;
  // Without a picked game the list's first one is previewed.
  const page = picked
    ? Math.min(position.index, Math.max(0, selected.numGames - 1))
    : (shownOrder?.[0] ?? 0);
  const pagePending = orderPending && !picked;
  const setPage = (index: number) => setPosition({ key: handleKey, index });
  const { ref: cardRef, width: cardWidth } = useElementSize();
  // Preserve this card's 16px fallback regardless of the configured font scale.
  const rootFont = rootFontPx(getComputedStyle(document.documentElement).fontSize, 100);
  const narrow = cardWidth < PREVIEW_CONTROLS_MIN_WIDTH_REM * rootFont;

  // Keyed by the handle, not the entry object: a relisting must not re-read the same file.
  useEffect(() => {
    if (pagePending) return;
    const controller = new AbortController();
    async function loadGames() {
      try {
        const data = await tauri.readGames(handleRef.current, page, page, {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          const omitted = data[0]?.omission === "tooLarge";
          const game = data[0];
          const pgn = omitted ? null : (game?.pgn ?? null);
          setPreviewOmitted(omitted);
          setSelectedGame(pgn);
          setLoadedPreviewIndex(pgn === null ? null : page);
          setPreviewIdentity(
            omitted || !game?.pgn || !game.stamp || !game.revision
              ? null
              : { index: page, stamp: game.stamp, revision: game.revision },
          );
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        setSelectedGame(null);
        setPreviewIdentity(null);
        setPreviewOmitted(false);
        setLoadedPreviewIndex(null);
        notifyUnlessCancelled(t("Common.Error"), error);
      }
    }
    void loadGames();
    return () => {
      controller.abort();
    };
  }, [handleKey, page, pagePending, t, reloadGeneration]);

  // A repertoire lists the named positions of its tree above its games (f-20261212-08, C6), read
  // from the file's document; the document code loads with the first repertoire shown.
  const [tree, setTree] = useState<{
    key: string;
    root: TreeNode;
    named: NamedPosition[];
    counts: ReadonlyMap<TreeNode, SubtreeCount>;
  } | null>(null);
  const isRepertoire = selected.metadata.type === "repertoire";
  useEffect(() => {
    if (!isRepertoire) {
      setTree(null);
      return;
    }
    let current = true;
    const file = selectedRef.current;
    void import("@/state/repertoireDocument")
      .then(({ currentRepertoireDocument }) => currentRepertoireDocument(file.handle))
      .then(
        (document) => {
          if (!current) return;
          const root = document.status === "ready" ? document.tree?.root : undefined;
          const named = root ? collectNamedPositions(root) : [];
          setTree(
            root && named.length > 0
              ? { key: handleKey, root, named, counts: subtreeCountsFor(root) }
              : null,
          );
        },
        () => current && setTree(null),
      );
    return () => {
      current = false;
    };
  }, [handleKey, isRepertoire, selected.lastModified, reloadGeneration]);
  const namedTree = tree !== null && tree.key === handleKey ? tree : null;

  const reloadGames = useCallback((reset: boolean) => {
    if (!mounted.current) return;
    if (reset) setGames(new Map());
    setReloadGeneration((previous) => previous + 1);
  }, []);
  // A pause, a colour change, a restored version or a clean-up can change every game: the list
  // reads its rows and stamps again.
  const writeRevision = useFileWriteRevision(selected.handle);
  const shownWriteRevision = useRef(writeRevision);
  useEffect(() => {
    if (shownWriteRevision.current === writeRevision) return;
    shownWriteRevision.current = writeRevision;
    reloadGames(true);
  }, [writeRevision, reloadGames]);
  const persistPreviewOrientation = useCallback(
    async (side: "white" | "black") => {
      const identity = previewIdentity;
      const gameNumber = page;
      const handle = selected.handle;
      // The write goes on after the card is left, and another file may be on screen when it fails.
      const title = selected.name;
      const showStale = () => {
        notifications.show({
          color: "danger",
          title,
          message: t("Files.LineSection.Stale", {
            defaultValue: "The file changed. Check the list and try again.",
          }),
        });
        reloadGames(false);
      };
      if (!identity || identity.index !== gameNumber) {
        showStale();
        throw new Error("stale preview");
      }
      if (fileGameHasBlockingOpenTab(tabs, handle, gameNumber)) {
        notifications.show({
          color: "danger",
          title,
          message: t("Files.LineSection.UnsavedTab", {
            defaultValue: "Save or close this game's open tab first.",
            context: selected.metadata.type === "repertoire" ? "chapter" : undefined,
          }),
        });
        throw new Error("unsaved tab");
      }
      let current;
      try {
        current = await readFileGame(handle, gameNumber);
      } catch (error) {
        notifyUnlessCancelled(title, error);
        throw error;
      }
      if (!current.present || current.omission || current.stamp !== identity.stamp) {
        showStale();
        throw new Error("stale preview");
      }
      try {
        const written = await setFileGameOrientation(
          handle,
          gameNumber,
          side,
          current.stamp,
          current.revision,
        );
        if (!mounted.current) return;
        const confirmed = certainWriteIdentity(written);
        if (!confirmed) {
          reloadGames(false);
          return;
        }
        setPreviewIdentity((previous) =>
          previous?.index === gameNumber ? { ...previous, ...confirmed } : previous,
        );
        setGames((previous) =>
          advanceRowsAfterTagWrite(previous, gameNumber, confirmed, current.revision),
        );
      } catch (error) {
        const details = normalizeError(error);
        if (details.backendCategory === "stale-game") {
          showStale();
        } else {
          if (details.category === "applied-despite-error") reloadGames(false);
          notifyUnlessCancelled(title, error);
        }
        throw error;
      }
    },
    [
      page,
      previewIdentity,
      reloadGames,
      selected.handle,
      selected.metadata.type,
      selected.name,
      t,
      tabs,
    ],
  );
  const onMoveLines: MoveLines = async (movement, revision) => {
    try {
      return await reorderFileLines({
        file: selected,
        movement,
        revision,
        rows: games,
        workspace,
        setTabs,
        getSelection: () => {
          const current = workspace.get(libraryGamePositionAtom);
          return current?.key === handleKey ? current.index : 0;
        },
        select: (index) => {
          workspace.set(libraryGamePositionAtom, (current) =>
            current?.key === handleKey || (mounted.current && current === null)
              ? { key: handleKey, index }
              : current,
          );
        },
        reload: reloadGames,
      });
    } catch (error) {
      notifyUnlessCancelled(selected.name, error);
      return undefined;
    }
  };

  const trainPicked = useChapterTraining(selected);

  const onCopyGame: ComponentProps<typeof GameSelector>["onCopyGame"] = (line, database) => {
    void copyGameToDatabase({
      store: workspace,
      cache,
      mutate,
      t,
      game: {
        file: selected.handle,
        gameNumber: line.index,
        stamp: line.stamp,
        revision: line.revision,
      },
      target: database,
      reloadGames: () => reloadGames(false),
    });
  };

  const reportOpenError = (error: unknown) => {
    if (error instanceof StaleFileGameError) reloadGames(false);
    notifyUnlessCancelled(t("Common.Error"), error);
  };
  const gameOpen = useGameOpen(
    (
      {
        file,
        index,
        expected,
        landing,
      }: {
        file: FileMetadata;
        /** The game to open; none opens the repertoire's tree tab. */
        index?: number;
        expected?: GameSelectorRow["identity"];
        landing?: FocusLanding;
      },
      background,
    ) => {
      const options =
        index === undefined
          ? { landing }
          : { gameNumber: index, expected, fromPreview: true, landing };
      return runTabCreation({
        create: background
          ? async () =>
              (await openFileInBackground(file, setTabs, { ...options, store: workspace }))
                ?.tabId ?? null
          : () => openFile(file, setTabs, options),
        onSuccess: () => (background ? undefined : navigate({ to: "/" })),
        onError: reportOpenError,
      });
    },
    reportOpenError,
  );
  const activateGame = (index: number) => {
    if (index < 0 || index >= selected.numGames) return;
    setPage(index);
    return gameOpen.activate({ file: selected, index, expected: games.get(index)?.identity });
  };
  // The previewed game stays: only the tab strip changes.
  const openGameInBackground = (index: number) => {
    if (index < 0 || index >= selected.numGames) return;
    return gameOpen.openInBackground({
      file: selected,
      index,
      expected: games.get(index)?.identity,
    });
  };

  const namedEntries: NamedPositionEntry[] =
    namedTree?.named.map((named) => ({
      key: named.path.join("."),
      name: named.name,
      line: () => lineAlong(namedTree.root, named.path),
      depth: named.depth,
      lines: namedTree.counts.get(named.node)?.lines ?? 0,
    })) ?? [];
  // A named position opens the repertoire's tree tab there.
  const openNamedPosition = (entry: NamedPositionEntry) => {
    const target = namedTree?.named.find((named) => named.path.join(".") === entry.key);
    if (!target) return;
    return gameOpen.activate({
      file: selected,
      landing: { path: target.path, boardState: getBoardState(target.node.fen) },
    });
  };

  const openGame = (
    <OpenGameButton
      onOpen={() => activateGame(page)}
      onOpenInBackground={() => openGameInBackground(page)}
      pending={gameOpen.pending}
      disabled={
        pagePending || previewOmitted || selected.numGames <= 0 || page >= selected.numGames
      }
      fullWidth={narrow}
      repertoire={selected.metadata.type === "repertoire"}
      primary
    />
  );
  const otherActions = actions ? (
    actions(narrow)
  ) : (
    <NewGameButton
      origin={{ kind: "fileDraft", file: selected }}
      explanation={t("Files.NewGame.Desc", {
        defaultValue: "Enter a new game move by move and save it to this file.",
        context: selected.metadata.type === "repertoire" ? "chapter" : undefined,
      })}
      fullWidth={narrow}
    />
  );
  return (
    <Stack h="100%" miw={0} w="100%" ref={cardRef}>
      {narrow ? (
        <Stack gap="xs" className={classes.stacked}>
          {openGame}
          {training?.(narrow)}
          {otherActions}
        </Stack>
      ) : (
        <Group gap="xs" wrap="wrap" miw={0} className={classes.actions}>
          {openGame}
          {training?.(narrow)}
          {otherActions}
        </Group>
      )}

      {/* When both parts render, they share what the header leaves, by ratio, from a zero basis:
          a fixed preview share once left the list two rows in a short window. The floor keeps ~4 rows. */}
      {namedTree && (
        <Box flex="2 1 0" mih={GAME_LIST_MIN_HEIGHT} className={classes.namedPositions}>
          <Divider />
          <Text fz="xs" fw={600} c="dimmed" px="xs" pt={6}>
            {t("Board.Practice.Build.NamedPositions")}
          </Text>
          <NamedPositionList entries={namedEntries} onActivate={openNamedPosition} />
          <Divider />
        </Box>
      )}
      {newestFirst !== undefined && selected.numGames > 1 && (
        <SegmentedControl
          size="xs"
          className={classes.order}
          orientation={narrow ? "vertical" : "horizontal"}
          aria-label={t("Files.GameOrder", { defaultValue: "Order of the games" })}
          value={gameOrder}
          onChange={(value) => {
            // The previewed game stays, also when it was only the list's first one.
            if (!pagePending) setPage(page);
            setOrderSwitched(true);
            setGameOrder(value as LibraryGameOrder);
          }}
          data={[
            {
              value: "newest",
              label: t("Files.GameOrder.Newest", { defaultValue: "Newest first" }),
            },
            { value: "file", label: t("Files.GameOrder.File", { defaultValue: "File order" }) },
          ]}
        />
      )}
      {/* The list waits for its order, so it never shows one order and jumps to another. */}
      {selected.numGames > 0 && orderPending && (
        <Box flex="2 1 0" mih={GAME_LIST_MIN_HEIGHT}>
          <Divider />
          <Text fz="sm" c="dimmed" p="xs" role="status">
            {t("Common.Loading")}
          </Text>
        </Box>
      )}
      {selected.numGames > 0 && !orderPending && (
        <Box flex="2 1 0" mih={GAME_LIST_MIN_HEIGHT}>
          <Divider />
          <GameSelector
            key={gameOrder}
            shown={shownOrder}
            showDetails={selected.metadata.type !== "repertoire"}
            setGames={setGames}
            games={games}
            activePage={page}
            revealActivePage={!orderSwitched}
            path={selected.handle}
            setPage={setPage}
            onActivate={activateGame}
            onOpenInBackground={openGameInBackground}
            total={selected.numGames}
            repertoire={selected.metadata.type === "repertoire"}
            editableSections={selected.metadata.type === "repertoire"}
            renamable={selected.metadata.type === "repertoire"}
            // A rename or section write gives the previewed game a new identity, and the file's
            // open tabs are checked again, as in the Repertoire's Games view.
            onFileChanged={() => {
              reloadGames(false);
              markFileTabsFreshness(workspace.get(tabsAtom), handleKey, "unverified");
            }}
            onMoveLines={selected.metadata.type === "repertoire" ? onMoveLines : undefined}
            onCopyGame={onCopyGame}
            onTrain={
              selected.metadata.type === "repertoire"
                ? (scope) => void trainPicked(scope)
                : undefined
            }
            reloadGeneration={reloadGeneration}
          />
          <Divider />
        </Box>
      )}
      {/* Reserve the preview's share while reading so the list never moves between clicks. */}
      {selected.numGames > 0 && (
        <Box flex="3 1 0" mih={0} px="xs" pb="xs">
          {previewOmitted && <Text>{t("Files.GameTooLarge")}</Text>}
          {selectedGame !== null && loadedPreviewIndex !== null && (
            <GamePreview
              key={loadedPreviewIndex}
              pgn={selectedGame}
              hideControls={narrow}
              fitHeight
              persistOrientation={persistPreviewOrientation}
            />
          )}
        </Box>
      )}
    </Stack>
  );
}

export default FileCard;
