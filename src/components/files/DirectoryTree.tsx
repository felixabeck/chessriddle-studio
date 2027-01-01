import {
  LibraryDatabaseColumns,
  LibrarySectionHeading,
  LibraryTypeBadge,
  libraryClasses,
  LibraryRowActions,
  LibraryRowTabStop,
  RenameFolderAction,
} from "@/components/library/presentation";
import { Box, Group, Text } from "@mantine/core";
import { FileText, Folder, FolderOpen, FolderPlus, FolderSymlink, Trash2 } from "lucide-react";
import { DatabaseIcon } from "@/components/common/iconCatalog";
import { useAtom, useStore } from "jotai";
import {
  memo,
  type MouseEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import { attachPointerDrag, type PointerDrag } from "@/components/common/pointerDrag";
import {
  databaseDropAt,
  libraryDropAction,
  setDropHighlight,
  type DatabaseDropTarget,
  type LibraryDragPayload,
} from "@/components/library/dropTargets";
import type { ErrorCategory } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { expandedDirectoriesAtom, tabsAtom } from "@/state/atoms";
import { openFileInBackground } from "@/utils/backgroundTab";
import { openFile } from "@/utils/openFile";
import { runTabCreation } from "@/utils/tabs";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { pressedKey } from "@/utils/hotkeys";
import {
  FILE_TYPES,
  findEntry,
  isOnlineGamesFolder,
  type Directory,
  type Entry,
  type FileMetadata,
} from "./file";
import { DATABASE_ROOT_KEY } from "@/components/library/databaseTree";
import { isBackgroundRowClick, rowWheelOpen } from "@/components/common/gameOpen";
import { fileEntryDisplayName } from "@/components/library/fileLabels";
import classes from "./DirectoryTree.module.css";
import TrainingPauseLabel from "@/components/library/TrainingPauseLabel";

export type CollectionPeer = {
  type: "database";
  section?: "files";
  key: string;
  name: string;
  selected: boolean;
  content: React.ReactNode;
  onSelect?: () => void;
  onOpen?: () => void;
  /** Nesting level in the Databases tree; 0 directly in the root. */
  depth?: number;
  /** Present for a database that can move within the Databases tree (drag, M, Move). */
  move?: { parentKey: string | null; onMove: () => void };
};
/** A folder of the Databases tree. Its open state lives with the page, not in this tree. */
export type DatabaseFolderPeer = {
  type: "databaseFolder";
  key: string;
  name: string;
  depth: number;
  open: boolean;
  /** Only an empty folder can be deleted. */
  empty: boolean;
  parentKey: string | null;
  /** Its own key and those of its subfolders: it cannot move into any of them. */
  blockedKeys: readonly string[];
  onToggle: () => void;
  onNewFolder: () => void;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
};
export type LibraryPeer = CollectionPeer | DatabaseFolderPeer;
type VisibleEntry = { entry: Entry | LibraryPeer; depth: number };
export function childUnreadableMessage(category: ErrorCategory, t: (key: string) => string) {
  switch (category) {
    case "permission":
      return t("Files.ChildUnreadable.Permission");
    case "invalid-input":
    case "parsing":
      return t("Files.ChildUnreadable.Invalid");
    case "resource-limit":
      return t("Files.ChildUnreadable.TooLarge");
    default:
      return t("Files.ChildUnreadable.Title");
  }
}

function entryKey(entry: Entry | LibraryPeer) {
  return entry.type === "database"
    ? `database:${entry.key}`
    : entry.type === "databaseFolder"
      ? `databaseFolder:${entry.key}`
      : entry.type === "unreadable"
        ? entry.key
        : `${entry.type}:${fileWorkspaceKey(entry.handle)}`;
}

function isPeer(entry: Entry | LibraryPeer): entry is LibraryPeer {
  return entry.type === "database" || entry.type === "databaseFolder";
}

export function filteredTree(
  files: Entry[],
  search: string,
  filter: string,
  t: TFunction,
): Entry[] {
  const normalizedSearch = search.trim().toLowerCase();
  const matchesSearch = (node: Entry) =>
    !normalizedSearch || fileEntryDisplayName(node, t).toLowerCase().includes(normalizedSearch);
  const visit = (nodes: Entry[]): Entry[] =>
    nodes.reduce<Entry[]>((result, node) => {
      if (node.type === "unreadable") {
        if (!filter && matchesSearch(node)) result.push(node);
        return result;
      }
      if (node.type === "file") {
        const matchesType = !filter || node.metadata.type === filter;
        if (matchesType && matchesSearch(node)) result.push(node);
        return result;
      }
      const children = visit(node.children);
      // A folder that keeps all its content stays the same object, so its row need not redraw.
      const unchanged =
        children.length === node.children.length &&
        children.every((child, index) => child === node.children[index]);
      if ((!filter && matchesSearch(node)) || children.length)
        result.push(unchanged ? node : { ...node, children });
      return result;
    }, []);
  return visit(files);
}

/**
 * While a search or type filter is active, a folder with matching content is shown open, whatever
 * its stored state is. It cannot be closed then: activating it selects a file folder, does nothing
 * to a database folder, and leaves the stored state of both alone.
 */
function isHeldOpen(node: Entry | LibraryPeer, filtering: boolean): boolean {
  if (!filtering) return false;
  if (node.type === "databaseFolder") return node.open;
  return node.type === "directory" && node.children.length > 0;
}

type DirectoryTreeProps = {
  files: Entry[];
  selectedFile: Entry | null;
  setSelectedFile: (file: Entry | null) => void;
  onRequestDelete: (file: Entry) => void | Promise<void>;
  onMove?: (entry: Entry, destination: Entry) => void | Promise<void>;
  onRequestMove?: (entry: Entry) => void;
  onRenameFolder?: (folder: Directory) => void;
  /** A file row was released on a database that can take games. */
  onCopyFile?: (file: FileMetadata, database: DatabaseDropTarget) => void;
  /** Whether the file is a linked collection source, which cannot be imported into a database. */
  isCollectionSource?: (file: FileMetadata) => boolean;
  /**
   * Takes over opening a file whose games have a search view, also while that view is not ready
   * and nothing opens. False: the file has none, and this tree opens it on the board.
   */
  onOpenCollection?: (file: FileMetadata) => boolean;
  search: string;
  filter: string;
  peers?: LibraryPeer[];
  label?: string;
  onVisibleCount?: (count: number) => void;
  grouped?: boolean;
  /**
   * A database or database folder row was released on a database folder or on the Databases
   * heading (`destinationKey` is then `DATABASE_ROOT_KEY`).
   */
  onMoveDatabaseEntry?: (sourceKey: string, destinationKey: string) => void;
};

/** What a row's event handlers read from its tree at the moment of the event. */
type RowContext = {
  visible: VisibleEntry[];
  selectedFile: Entry | null;
  setSelectedFile: (file: Entry | null) => void;
  setFocusedHandle: (key: string) => void;
  focusEntry: (entry: VisibleEntry) => void;
  openEntry: (file: FileMetadata) => void;
  openEntryInBackground: (file: FileMetadata) => void;
  expandDirectory: (directory: Directory) => void;
  collapseDirectory: (directory: Directory) => void;
  toggleDirectory: (directory: Directory, open: boolean) => void;
} & Pick<
  DirectoryTreeProps,
  | "onRequestDelete"
  | "onMove"
  | "onRequestMove"
  | "onRenameFolder"
  | "onCopyFile"
  | "isCollectionSource"
  | "onMoveDatabaseEntry"
>;

/**
 * One row. `memo` skips it while every prop is the same value or object, so a selection, an arrow
 * key or a search letter redraws only the rows it changes. Pass nothing that is new on every
 * render: what only the event handlers need comes through `contextRef`, never read for drawing.
 */
const TreeRow = memo(function TreeRow({
  entry: node,
  depth,
  open,
  heldOpen,
  selected,
  tabStop,
  canRename,
  contextRef,
  elementsRef,
}: VisibleEntry & {
  open: boolean;
  heldOpen: boolean;
  selected: boolean;
  tabStop: boolean;
  canRename: boolean;
  contextRef: RefObject<RowContext>;
  elementsRef: RefObject<Map<string, HTMLDivElement>>;
}) {
  const { t } = useTranslation();
  const isDirectory = node.type === "directory" || node.type === "databaseFolder";
  const handleKey = entryKey(node);
  const name = fileEntryDisplayName(node, t);
  const activateFolder = () => {
    if (node.type === "databaseFolder") {
      if (!heldOpen) node.onToggle();
    } else if (node.type === "directory") {
      if (heldOpen) contextRef.current.setSelectedFile(node);
      else contextRef.current.toggleDirectory(node, open);
    }
  };
  return (
    <Box
      role="treeitem"
      className={classes.item}
      data-tree-key={handleKey}
      // A drag finds a database row only if the drop target registry knows its key.
      data-database-drop={node.type === "database" ? node.key : undefined}
      data-database-folder={node.type === "databaseFolder" ? "" : undefined}
      aria-label={name}
      aria-level={depth + 1}
      aria-selected={selected}
      aria-expanded={isDirectory ? open : undefined}
      tabIndex={tabStop ? 0 : -1}
      ref={(element) => {
        if (element) elementsRef.current.set(handleKey, element);
        else elementsRef.current.delete(handleKey);
      }}
      pl={depth * 16}
      onFocus={(event) => {
        // The card's selection button is no tab stop: the row itself takes its focus. The card's
        // other buttons, such as the reference star, keep theirs.
        if (
          node.type === "database" &&
          event.target instanceof HTMLElement &&
          event.target.matches("button[data-drag-surface]")
        )
          event.currentTarget.focus({ preventScroll: true });
        if (event.currentTarget === event.target) contextRef.current.setFocusedHandle(handleKey);
      }}
      onKeyDown={(event) => {
        if (event.currentTarget !== event.target) return;
        // A shortcut with a modifier belongs to the app. The plain keys below are listed in
        // KEY_HANDLING_WIDGETS, so document hotkeys leave them to the tree.
        if (event.ctrlKey || event.altKey || event.metaKey) return;
        const { visible } = contextRef.current;
        const index = visible.findIndex((item) => entryKey(item.entry) === handleKey);
        const target =
          event.key === "ArrowDown"
            ? visible[index + 1]
            : event.key === "ArrowUp"
              ? visible[index - 1]
              : event.key === "Home"
                ? visible[0]
                : event.key === "End"
                  ? visible.at(-1)
                  : event.key === "ArrowRight" && isDirectory && open
                    ? visible[index + 1]?.depth === depth + 1
                      ? visible[index + 1]
                      : undefined
                    : event.key === "ArrowLeft" && (!open || heldOpen)
                      ? [...visible.slice(0, index)].reverse().find((item) => item.depth < depth)
                      : undefined;
        if (target) {
          event.preventDefault();
          contextRef.current.focusEntry(target);
        }
        if (event.key === "ArrowRight" && isDirectory && !open) {
          event.preventDefault();
          if (node.type === "databaseFolder") node.onToggle();
          else if (node.type === "directory") contextRef.current.expandDirectory(node);
        }
        if (event.key === "ArrowLeft" && isDirectory && open && !heldOpen) {
          event.preventDefault();
          if (node.type === "databaseFolder") node.onToggle();
          else if (node.type === "directory") contextRef.current.collapseDirectory(node);
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (node.type === "database") node.onSelect?.();
          else if (node.type === "file") contextRef.current.setSelectedFile(node);
          if (isDirectory) activateFolder();
          else if (event.key === "Enter") {
            if (node.type === "database") node.onOpen?.();
            else if (node.type === "file") contextRef.current.openEntry(node);
          }
        }
        const isMoveKey = pressedKey(event.nativeEvent) === "m";
        if (isMoveKey && !isPeer(node) && node.type !== "unreadable") {
          event.preventDefault();
          contextRef.current.onRequestMove?.(node);
        }
        if (isMoveKey && node.type === "databaseFolder") {
          event.preventDefault();
          node.onMove();
        }
        if (isMoveKey && node.type === "database" && node.move) {
          event.preventDefault();
          node.move.onMove();
        }
      }}
      {...(node.type === "file" &&
        rowWheelOpen(() => contextRef.current.openEntryInBackground(node)))}
      onClick={(event) => {
        if (node.type === "file" && isBackgroundRowClick(event)) {
          contextRef.current.openEntryInBackground(node);
          return;
        }
        // The first click of each pair owns selection, even if the second hits another row.
        if (node.type === "file" && event.detail > 0 && event.detail % 2 === 0) return;
        if (node.type === "database") node.onSelect?.();
        else if (node.type === "file") contextRef.current.setSelectedFile(node);
        else activateFolder();
      }}
      onDoubleClick={() => {
        const { selectedFile } = contextRef.current;
        if (
          node.type === "file" &&
          selectedFile?.type === "file" &&
          entryKey(selectedFile) === handleKey
        )
          contextRef.current.openEntry(node);
      }}
    >
      <LibraryRowTabStop.Provider value={tabStop}>
        {node.type === "database" ? (
          node.content
        ) : node.type === "databaseFolder" ? (
          <div className={classes.row}>
            <div className={classes.name}>
              {open ? <FolderOpen size={16} /> : <Folder size={16} />}
              <Text size="sm" miw={0} style={{ overflowWrap: "anywhere" }}>
                {name}
              </Text>
            </div>
            <div className={classes.metadata}>
              <span aria-hidden />
              <LibraryTypeBadge>{t("Library.Folder", { defaultValue: "Folder" })}</LibraryTypeBadge>
            </div>
            <div className={classes.actions}>
              <IconAction
                tabIndex={tabStop ? 0 : -1}
                label={t("Files.CreateFolder", { defaultValue: "Create folder" })}
                variant="subtle"
                size="sm"
                onClick={(event: MouseEvent<HTMLButtonElement>) => {
                  event.stopPropagation();
                  node.onNewFolder();
                }}
              >
                <FolderPlus size={16} aria-hidden />
              </IconAction>
              <RenameFolderAction onRename={node.onRename} />
              <IconAction
                tabIndex={tabStop ? 0 : -1}
                label={t("Files.Move")}
                variant="subtle"
                size="sm"
                onClick={(event: MouseEvent<HTMLButtonElement>) => {
                  event.stopPropagation();
                  node.onMove();
                }}
              >
                <FolderSymlink size={16} aria-hidden />
              </IconAction>
              <IconAction
                tabIndex={tabStop ? 0 : -1}
                label={
                  node.empty
                    ? t("Library.Folders.Delete", { defaultValue: "Delete folder" })
                    : t("Library.Folders.DeleteOnlyEmpty", {
                        defaultValue: "Only an empty folder can be deleted",
                      })
                }
                color="danger"
                className={libraryClasses.rowDelete}
                variant="subtle"
                size="sm"
                disabled={!node.empty}
                onClick={(event: MouseEvent<HTMLButtonElement>) => {
                  event.stopPropagation();
                  node.onDelete();
                }}
              >
                <Trash2 size={16} aria-hidden />
              </IconAction>
            </div>
          </div>
        ) : node.type === "unreadable" ? (
          <Group gap="xs" py={4}>
            <Text size="sm" className="wrap-anywhere">
              {name}
            </Text>
            <Text size="sm" c="danger" className="wrap-anywhere">
              {childUnreadableMessage(node.category, t)}
            </Text>
          </Group>
        ) : (
          <div className={classes.row}>
            <div className={classes.name}>
              {isDirectory ? (
                open ? (
                  <FolderOpen size={16} />
                ) : (
                  <Folder size={16} />
                )
              ) : (
                <FileText size={16} />
              )}
              <Text size="sm" miw={0} style={{ overflowWrap: "anywhere" }}>
                {name}
              </Text>
              {node.type === "file" && node.metadata.type === "repertoire" && (
                <TrainingPauseLabel handle={node.handle} />
              )}
            </div>
            <div className={classes.metadata}>
              {node.type === "file" && (
                <>
                  <Text size="sm" c="dimmed" className={`${classes.games} wrap-anywhere`}>
                    <span className={classes.inlineLabel}>{t("Databases.Card.Games")} </span>
                    <span>{node.numGames}</span>
                  </Text>
                  <LibraryTypeBadge>
                    {t(
                      FILE_TYPES.find((type) => type.value === node.metadata.type)!.translationKey,
                    )}
                  </LibraryTypeBadge>
                </>
              )}
              {isDirectory && (
                <>
                  <span aria-hidden />
                  <LibraryTypeBadge>
                    {t("Library.Folder", { defaultValue: "Folder" })}
                  </LibraryTypeBadge>
                </>
              )}
            </div>
            <div className={classes.actions}>
              {node.type === "directory" && !isOnlineGamesFolder(node) && canRename && (
                <RenameFolderAction onRename={() => contextRef.current.onRenameFolder?.(node)} />
              )}
              <LibraryRowActions
                onDelete={() => void contextRef.current.onRequestDelete(node)}
                onMove={() => contextRef.current.onRequestMove?.(node)}
              />
            </div>
            {node.type === "file" && node.readError && (
              <Text size="sm" c="danger" className={`${classes.readError} wrap-anywhere`}>
                {childUnreadableMessage(node.readError, t)}
              </Text>
            )}
          </div>
        )}
      </LibraryRowTabStop.Provider>
    </Box>
  );
});

export default function DirectoryTree({
  files,
  selectedFile,
  setSelectedFile,
  onRequestDelete,
  onMove,
  onRequestMove,
  onRenameFolder,
  onCopyFile,
  isCollectionSource,
  onOpenCollection,
  search,
  filter,
  peers = [],
  label,
  onVisibleCount,
  grouped = false,
  onMoveDatabaseEntry,
}: DirectoryTreeProps) {
  const { t } = useTranslation();
  const store = useStore();
  const [expanded, setExpanded] = useAtom(expandedDirectoriesAtom);
  const [, setTabs] = useAtom(tabsAtom);
  const navigate = useNavigate();
  const rowElementsRef = useRef(new Map<string, HTMLDivElement>());
  const [focusedHandle, setFocusedHandle] = useState<string | null>(null);
  const filtered = useMemo(
    () => filteredTree(files, search, filter, t),
    [files, filter, search, t],
  );
  const filtering = Boolean(search.trim() || filter);
  const visible = useMemo(() => {
    const result: VisibleEntry[] = [];
    const visit = (nodes: Entry[], depth: number) =>
      nodes.forEach((node) => {
        result.push({ entry: node, depth });
        if (
          node.type === "directory" &&
          (isHeldOpen(node, filtering) || expanded.includes(fileWorkspaceKey(node.handle)))
        )
          visit(node.children, depth + 1);
      });
    visit(filtered, 0);
    result.push(...peers.map((entry) => ({ entry, depth: entry.depth ?? 0 })));
    return result;
  }, [expanded, filtered, filtering, peers]);
  const treeRef = useRef<HTMLDivElement>(null);
  // Written after every commit, before any event can read it.
  const rowContextRef = useRef<RowContext>(null!);
  useEffect(() => {
    const tree = treeRef.current!;
    const entryAt = (key: string | undefined) => {
      const entry = rowContextRef.current.visible.find(
        (item) => entryKey(item.entry) === key,
      )?.entry;
      return entry?.type === "file" || entry?.type === "directory" ? entry : undefined;
    };
    const databaseTreeEntryAt = (key: string | undefined) => {
      const entry = rowContextRef.current.visible.find(
        (item) => entryKey(item.entry) === key,
      )?.entry;
      if (entry?.type === "databaseFolder") return entry;
      return entry?.type === "database" && entry.move ? entry : undefined;
    };
    return attachPointerDrag(tree, (_event, target): PointerDrag | null => {
      const row = target.closest<HTMLElement>("[data-tree-key]");
      const key = row?.dataset.treeKey;
      if (!row || !tree.contains(row)) return null;
      const dragged = entryAt(key);
      const databaseDragged = dragged ? undefined : databaseTreeEntryAt(key);
      if (!dragged && !databaseDragged) return null;
      const payloadOf = (source: Entry): LibraryDragPayload =>
        source.type === "file"
          ? {
              kind: "file",
              key: key!,
              canCopyToDatabase: !rowContextRef.current.isCollectionSource?.(source),
            }
          : { kind: "directory", key: key! };
      const databasePayloadOf = (source: LibraryPeer): LibraryDragPayload | null =>
        source.type === "databaseFolder"
          ? {
              kind: "databaseFolder",
              key: source.key,
              parentKey: source.parentKey,
              blockedKeys: source.blockedKeys,
            }
          : source.move
            ? { kind: "database", key: source.key, parentKey: source.move.parentKey }
            : null;
      const databaseTreeDropAt = (x: number, y: number) => {
        const source = databaseTreeEntryAt(key);
        const payload = source && databasePayloadOf(source);
        const move = rowContextRef.current.onMoveDatabaseEntry;
        if (!source || !payload || !move) return null;
        const hit = document.elementFromPoint(x, y);
        const heading = hit?.closest<HTMLElement>("[data-database-root-drop]");
        if (heading && tree.contains(heading)) {
          return libraryDropAction(payload, { kind: "databaseRoot" })
            ? { element: heading, run: () => move(source.key, DATABASE_ROOT_KEY) }
            : null;
        }
        const element = hit?.closest<HTMLElement>("[data-tree-key]");
        const folder =
          element && tree.contains(element)
            ? databaseTreeEntryAt(element.dataset.treeKey)
            : undefined;
        if (folder?.type !== "databaseFolder") return null;
        return libraryDropAction(payload, { kind: "databaseFolder", key: folder.key })
          ? { element: element!, run: () => move(source.key, folder.key) }
          : null;
      };
      const dropAt = (x: number, y: number) => {
        if (databaseDragged) return databaseTreeDropAt(x, y);
        // Read again at each move and the release, so a row that was relisted away moves nothing.
        const source = entryAt(key);
        if (!source) return null;
        const database = databaseDropAt(payloadOf(source), x, y);
        if (database) {
          const copy = rowContextRef.current.onCopyFile;
          return source.type === "file" && copy
            ? { element: database.element, run: () => copy(source, database.target) }
            : null;
        }
        const element = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-tree-key]");
        const folder =
          element && tree.contains(element) ? entryAt(element.dataset.treeKey) : undefined;
        const move = rowContextRef.current.onMove;
        if (folder?.type !== "directory" || !move) return null;
        const place = { kind: "folder", key: element!.dataset.treeKey! } as const;
        return libraryDropAction(payloadOf(source), place)
          ? { element: element!, run: () => void move(source, folder) }
          : null;
      };

      // The copy keeps the tree's container, whose width and variables lay out the row.
      const preview = document.createElement("div");
      preview.className = `${classes.tree} ${classes.dragPreview}`;
      preview.style.width = `${row.getBoundingClientRect().width}px`;
      preview.append(row.cloneNode(true));
      return {
        preview,
        scrollContainer: tree.closest<HTMLElement>("[data-drag-scroll]") ?? undefined,
        move: (x, y) => setDropHighlight(dropAt(x, y)?.element ?? null),
        drop: (x, y) => dropAt(x, y)?.run(),
        end: () => setDropHighlight(null),
      };
    });
  }, []);
  const fileCount = visible.filter(
    ({ entry }) => !isPeer(entry) || (entry.type === "database" && entry.section === "files"),
  ).length;
  useEffect(() => {
    onVisibleCount?.(visible.length);
  }, [visible.length, onVisibleCount]);
  useEffect(() => {
    if (!focusedHandle) return;
    if (!visible.some((item) => entryKey(item.entry) === focusedHandle)) {
      setFocusedHandle(null);
      return;
    }
  }, [focusedHandle, visible]);
  const focusEntry = (entry: VisibleEntry) => {
    const handle = entryKey(entry.entry);
    setFocusedHandle(handle);
    rowElementsRef.current.get(handle)?.focus();
  };
  const openEntry = (entry: FileMetadata) => {
    if (onOpenCollection?.(entry)) return;
    void runTabCreation({
      create: () => openFile(entry, setTabs),
      onSuccess: () => navigate({ to: "/" }),
      onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
    });
  };
  // A file with a search index opens a database page instead of a tab, so it has none to open behind.
  const openEntryInBackground = (entry: FileMetadata) => {
    if (isCollectionSource?.(entry)) return;
    void runTabCreation({
      create: async () => (await openFileInBackground(entry, setTabs, { store }))?.tabId ?? null,
      onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
    });
  };
  // Closing a folder gives up the selection it holds, its own or a nested folder's, so the create
  // target is not a folder the user has just closed. Ancestry reads the unfiltered tree, because a
  // search can hide the nested folder.
  const collapseDirectory = (directory: Directory) => {
    const key = fileWorkspaceKey(directory.handle);
    setExpanded((old) => old.filter((id) => id !== key));
    if (selectedFile?.type !== "directory") return;
    const whole = findEntry(files, key, "directory");
    if (whole && findEntry([whole], fileWorkspaceKey(selectedFile.handle), "directory"))
      setSelectedFile(null);
  };
  const expandDirectory = (directory: Directory) =>
    setExpanded((old) => [...old, fileWorkspaceKey(directory.handle)]);
  const toggleDirectory = (directory: Directory, open: boolean) => {
    if (open) return collapseDirectory(directory);
    expandDirectory(directory);
    setSelectedFile(directory);
  };
  const rowContext: RowContext = {
    visible,
    selectedFile,
    setSelectedFile,
    setFocusedHandle,
    focusEntry,
    openEntry,
    openEntryInBackground,
    expandDirectory,
    collapseDirectory,
    toggleDirectory,
    onRequestDelete,
    onMove,
    onRequestMove,
    onRenameFolder,
    onCopyFile,
    isCollectionSource,
    onMoveDatabaseEntry,
  };
  useLayoutEffect(() => {
    rowContextRef.current = rowContext;
  });
  const selectedKey = selectedFile ? entryKey(selectedFile) : null;
  const isSelected = (entry: Entry | LibraryPeer) =>
    entry.type === "database" ? entry.selected : entryKey(entry) === selectedKey;
  const selectedRow = visible.find(({ entry }) => isSelected(entry));
  // Until a row has had the focus, the selected row is the tab stop, or the first if none is shown.
  const initialTabStop = selectedRow ?? visible[0];
  const tabStopKey = focusedHandle ?? (initialTabStop ? entryKey(initialTabStop.entry) : null);
  // A page that opens with a remembered selection shows its row. Only the first rows count: a later
  // listing, search or opened folder must not move the list.
  const hasShownRowsRef = useRef(false);
  useLayoutEffect(() => {
    if (hasShownRowsRef.current || visible.length === 0) return;
    hasShownRowsRef.current = true;
    if (selectedRow)
      rowElementsRef.current.get(entryKey(selectedRow.entry))?.scrollIntoView({ block: "nearest" });
  }, [visible, selectedRow]);
  const render = ({ entry, depth }: VisibleEntry): React.ReactNode => {
    const key = entryKey(entry);
    const heldOpen = isHeldOpen(entry, filtering);
    return (
      <TreeRow
        key={key}
        entry={entry}
        depth={depth}
        open={
          entry.type === "databaseFolder"
            ? entry.open
            : entry.type === "directory" &&
              (heldOpen || expanded.includes(fileWorkspaceKey(entry.handle)))
        }
        heldOpen={heldOpen}
        selected={isSelected(entry)}
        tabStop={key === tabStopKey}
        canRename={onRenameFolder !== undefined}
        contextRef={rowContextRef}
        elementsRef={rowElementsRef}
      />
    );
  };
  return (
    <Box ref={treeRef} role="tree" aria-label={label ?? t("Files.Title")} className={classes.tree}>
      {grouped && visible.length > 0 ? (
        <>
          <Box role="presentation" className={libraryClasses.section} data-section="files">
            <LibrarySectionHeading count={fileCount} icon={<FileText />}>
              {t("Files.Title", { defaultValue: "Files" })}
            </LibrarySectionHeading>
            {fileCount > 0 && (
              <div
                className={`${classes.row} ${classes.columns} ${libraryClasses.columnCaption}`}
                aria-hidden
                data-library-columns
              >
                <div className={classes.name}>{t("Common.Name")}</div>
                <div className={classes.metadata}>
                  <span>{t("Databases.Card.Games")}</span>
                  <span>{t("Files.FileType")}</span>
                </div>
                <div className={classes.actions} />
              </div>
            )}
            {visible.slice(0, fileCount).map(render)}
          </Box>
          {/* A tree may own only items (and groups of them), so the heading holds no control:
              New folder -> In Databases sits in the Library's Add new row. */}
          <Box role="presentation" className={libraryClasses.section} data-section="databases">
            <Box data-database-root-drop className={classes.databaseHeading}>
              <LibrarySectionHeading count={visible.length - fileCount} icon={<DatabaseIcon />}>
                {t("Databases.Title", { defaultValue: "Databases" })}
              </LibrarySectionHeading>
            </Box>
            {visible.length > fileCount && (
              <LibraryDatabaseColumns
                name={t("Common.Name")}
                games={t("Databases.Card.Games")}
                storage={t("Databases.Card.Storage")}
                reference={t("Databases.Settings.ReferenceDatabase")}
              />
            )}
            <div className={classes.databaseList}>{visible.slice(fileCount).map(render)}</div>
          </Box>
        </>
      ) : (
        visible.map(render)
      )}
    </Box>
  );
}
