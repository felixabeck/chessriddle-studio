import { Alert, Button, Loader, Select, Stack, Text } from "@mantine/core";
import { useAtomValue, useSetAtom, useStore as useAtomStore } from "jotai";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StoreApi } from "zustand";
import AppModal from "@/components/common/AppModal";
import type { FileMetadata } from "@/components/files/file";
import { LINE_SECTION_TAG } from "@/components/files/lineSection";
import { listingFailure, rootFailureMessage } from "@/components/files/listingFailure";
import { isRepertoireFile } from "@/components/files/repertoireColor";
import { collectionFiles } from "@/components/library/libraryData";
import { useWorkspaceListing } from "@/components/library/useWorkspaceListing";
import { useAbortableAction } from "@/hooks/useAbortableAction";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { fileWorkspaceAtom, tabsAtom } from "@/state/atoms";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import type { TreeStoreState } from "@/state/store/tree";
import { appendFileGames } from "@/utils/fileGameWrite";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabDestinationFile, type Tab } from "@/utils/tabs";
import { defaultTree, type GameHeaders, type TreeState } from "@/utils/treeReducer";
import {
  outsideTreeLines,
  reportRepertoireAppend,
  showGamesNotice,
} from "./createRepertoireFromPgn";

/**
 * The board as a new game of `document`'s file (f-20261212-07, G3): its headers without the
 * section of its own file and without its own Start mark, and with the repertoire's colour, or the
 * board's when no usable game of the repertoire carries one.
 */
function boardAsRepertoireGame(
  board: Pick<TreeState, "root" | "headers">,
  document: Extract<RepertoireDocument, { status: "ready" }>,
): TreeState {
  const { start: _start, ...headers } = board.headers;
  const other = Object.fromEntries(
    Object.entries(board.headers.other ?? {}).filter(([tag]) => tag !== LINE_SECTION_TAG),
  );
  const coloured = document.games.some((game) => game.usable && game.ownColor !== undefined);
  const orientation = coloured ? document.color : (board.headers.orientation ?? document.color);
  const written: GameHeaders = { ...headers, other, orientation };
  return { ...defaultTree(board.root.fen), root: board.root, headers: written };
}

/**
 * "Add lines to a repertoire…" (f-20261212-07, G3): picks a repertoire file of the Library and
 * adds this board to it as a new game. The board's own file is never offered. Mounted only while
 * open.
 */
export default function AddLinesToRepertoireModal({
  onClose,
  tab,
  store,
}: {
  onClose: () => void;
  tab: Tab | undefined;
  store: StoreApi<TreeStoreState>;
}) {
  const { t } = useTranslation();
  const atoms = useAtomStore();
  const setTabs = useSetAtom(tabsAtom);
  const workspace = useAtomValue(fileWorkspaceAtom);
  const listing = useWorkspaceListing(workspace);
  const failure = listingFailure(listing.error);
  const listingFailed = !!workspace && failure !== "silent";
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [error, setError] = useState("");
  const { canCancel, abort, runAbortable } = useAbortableAction(true);
  const { pending, run, isMounted } = useSingleFlight();

  // Every repertoire file but the board's own, empty ones included.
  const files = useMemo(() => {
    if (!workspace || failure !== "silent") return [];
    const own = getTabDestinationFile(tab);
    const ownKey = own ? fileWorkspaceKey(own.handle) : null;
    return collectionFiles(listing.data ?? []).filter(
      (file) =>
        isRepertoireFile(file) && !file.readError && fileWorkspaceKey(file.handle) !== ownKey,
    );
  }, [workspace, failure, listing.data, tab]);
  const filesByKey = useMemo(
    () => new Map(files.map((file) => [fileWorkspaceKey(file.handle), file])),
    [files],
  );
  const selected: FileMetadata | null = selectedKey ? (filesByKey.get(selectedKey) ?? null) : null;

  async function submit() {
    if (!selected) return;
    const file = selected;
    const board = store.getState();
    await run(() =>
      runAbortable(async (signal) => {
        setError("");
        await reportRepertoireAppend({
          append: () =>
            appendFileGames({
              handle: file.handle,
              games: (document) => [boardAsRepertoireGame(board, document)],
              setTabs,
              getTabs: () => atoms.get(tabsAtom),
              unavailableMessage: t("FileFreshness.GameNoLongerInFile", { context: "chapter" }),
              signal,
            }),
          t,
          title: t("Repertoire.AddLines.Title"),
          isMounted,
          setError,
          close: onClose,
          onAdded: (outcome) =>
            showGamesNotice(t("Repertoire.AddLines.Success.Title"), [
              t("Repertoire.AddLines.Success.NewGame", {
                target: file.name,
                number: outcome.first + 1,
              }),
              ...outsideTreeLines(t, outcome.outside, outcome.noTree),
            ]),
        });
      }),
    );
  }

  return (
    <AppModal
      opened
      onClose={() => {
        if (!pending) onClose();
      }}
      pending={pending}
      title={t("Repertoire.AddLines.Title")}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Stack>
          <Text size="sm">{t("Repertoire.AddLines.Explanation")}</Text>
          {listing.isLoading && <Loader size="sm" />}
          {listingFailed && (
            <Alert color="danger">
              {rootFailureMessage("files", listing.error, t) ?? t("Files.LoadFailed")}
            </Alert>
          )}
          <Select
            label={t("Files.FileType.Repertoire")}
            value={selected ? selectedKey : null}
            onChange={(value) => {
              setSelectedKey(value);
              setError("");
            }}
            disabled={pending || listingFailed}
            data={files.map((file) => ({ value: fileWorkspaceKey(file.handle), label: file.name }))}
            nothingFoundMessage={t("Repertoire.AddLines.NoTargets")}
            searchable
          />
          {error && (
            <Text c="danger" size="sm" role="alert">
              {error}
            </Text>
          )}
          <Button type="submit" fullWidth loading={pending} disabled={pending || selected === null}>
            {t("Repertoire.AddLines.Submit")}
          </Button>
          {pending && canCancel && (
            <Button type="button" variant="default" fullWidth onClick={abort}>
              {t("Common.Cancel")}
            </Button>
          )}
        </Stack>
      </form>
    </AppModal>
  );
}
