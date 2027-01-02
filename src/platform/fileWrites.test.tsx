import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import type { commands, events, FileWorkspaceHandle } from "@/bindings";
import { recordFileWrite, useAnyFileWriteRevision } from "./fileWrites";

/** Whether a value of type `T` can hold an `H`; the depth bounds the recursive tree types. */
type Holds<T, H, Depth extends 1[] = []> = Depth["length"] extends 6
  ? false
  : T extends H
    ? true
    : T extends readonly (infer Item)[]
      ? Holds<Item, H, [...Depth, 1]>
      : T extends object
        ? { [K in keyof T]-?: Holds<T[K], H, [...Depth, 1]> }[keyof T]
        : false;

type Commands = typeof commands;
type Events = typeof events;
type Payload<E extends keyof Events> = Parameters<Parameters<Events[E]["listen"]>[0]>[0]["payload"];

/** Every command that is given a PGN file or folder, or names a linked collection. */
type FileCommand =
  | {
      [K in keyof Commands]: true extends Holds<Parameters<Commands[K]>, FileWorkspaceHandle>
        ? K
        : never;
    }[keyof Commands]
  | Extract<keyof Commands, `${string}Collection${string}`>;

/** Every event that names a PGN file or folder. */
type FileEvent = {
  [K in keyof Events]: true extends Holds<Payload<K>, FileWorkspaceHandle> ? K : never;
}[keyof Events];

/** Which callers announce the write with `recordFileWrite`, and why the others do not. */
type Row = { raises: string; silent?: string } | { silent: string };

const READS: Row = { silent: "changes no PGN file" };
const ROWS: Row = { silent: "the list that does it updates its own rows" };
const FILES: Row = { silent: "changes which files there are, not the games of one" };
const SYNC: Row = { silent: "what sync writes is announced by librarySyncChanged" };

/**
 * A new command or event that can change a PGN file's games does not compile without a line here
 * (f-20261230-60): two repairs in a row had each added one forgotten writer.
 */
const WRITERS: Record<FileCommand | FileEvent, Row> = {
  // Changes made by native code on its own.
  coachGameChanged: { raises: "useCoachGameChanges" },
  coachFolderRenamed: FILES,
  librarySyncChanged: { raises: "useLibrarySyncWrites" },
  nativeDatabaseSelected: READS,
  personalToolRequest: { silent: "the Coach's own file changes come as coachGameChanged" },
  pgnFileDrag: READS,

  // The games of one file.
  writeGame: {
    raises: "appendStoreGame",
    silent:
      "a tab's own save happens often, and an empty new game holds no moves; a game link adds to a linked collection, whose generation the Library follows",
  },
  applyPgnBatch: {
    raises: "appendFileGames",
    silent: "a tree tab's own save happens often; a list that deletes games updates its own rows",
  },
  deleteGame: ROWS,
  moveGames: ROWS,
  setGameNames: ROWS,
  setGameOrientation: ROWS,
  setGameSection: ROWS,
  setGamesOrientation: { raises: "writeGamesOrientation" },
  setTrainingPaused: { raises: "setFileTrainingPaused" },
  restoreFileVersion: { raises: "VersionHistoryModal" },
  createWorkspaceFile: {
    raises: "createFile",
    silent: "the Library's empty new file has no moves",
  },

  // Linked collections.
  appendCollectionGames: { raises: "useLinkedCollection" },
  editLinkedCollection: {
    raises: "useLinkedCollection",
    silent: "a delete in the database's own list: the Library follows the collection's generation",
  },
  importAccountGames: { silent: "the Library follows the collection's generation" },
  migrateLinkedCollection: FILES,
  prepareAccountCollection: READS,
  rebuildLinkedCollection: READS,
  removeMissingCollection: READS,
  reselectLinkedCollection: READS,
  restoreCollectionArchive: READS,
  listLinkedCollections: READS,
  linkedCollectionsSupported: READS,

  // Files and folders.
  applyFolderSwitch: FILES,
  createWorkspaceDirectory: FILES,
  moveWorkspaceEntry: FILES,
  renameWorkspaceFile: FILES,
  renameWorkspaceFolder: FILES,
  writeWorkspaceFileMetadata: FILES,
  trashWorkspaceEntry: FILES,
  restoreWorkspaceTrashItem: FILES,
  deleteWorkspaceTrashItem: FILES,
  emptyWorkspaceTrash: FILES,
  restoreVersionAsCopy: FILES,
  exportPgnFile: { silent: "writes a copy where the player saves it" },
  exportToPgn: { silent: "writes a copy where the player saves it" },

  librarySyncNow: SYNC,
  librarySyncGetRemote: SYNC,
  librarySyncResolveConflict: SYNC,
  librarySyncTurnOn: SYNC,
  librarySyncTurnOff: SYNC,
  librarySyncSetFileSelected: SYNC,
  librarySyncAnswerDatabaseFolder: SYNC,
  librarySyncSnapshot: READS,

  personalTurn: { silent: "the Coach's own file changes come as coachGameChanged" },
  coachJobStep: { silent: "the Coach's own file changes come as coachGameChanged" },
  personalToolAnswer: READS,
  convertPgn: READS,
  countPgnGames: READS,
  fileRevision: READS,
  getFileFolderStatus: READS,
  issueFileWorkspace: READS,
  listFileWorkspace: READS,
  listVersions: READS,
  listWorkspaceTrash: READS,
  openFileWorkspace: READS,
  readGame: READS,
  readGames: READS,
};
void WRITERS;

test("a reader of every file follows a write of one it does not know", async () => {
  let shown = -1;
  function Reader() {
    shown = useAnyFileWriteRevision();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Reader />));
  const before = shown;
  const handle: FileWorkspaceHandle = { id: { id: "made-later" }, kind: "fileWorkspace" };
  await act(async () => recordFileWrite(handle));
  expect(shown).toBe(before + 1);
  await act(async () => root.unmount());
});
