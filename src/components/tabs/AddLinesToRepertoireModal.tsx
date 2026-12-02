import { Alert, Button, Loader, Select, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StoreApi } from "zustand";
import AppModal from "@/components/common/AppModal";
import { durabilityUncertainMessage } from "@/components/common/ConfirmModal";
import type { FileMetadata } from "@/components/files/file";
import { listingFailure, rootFailureMessage } from "@/components/files/listingFailure";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import {
  isRepertoireFile,
  type RepertoireLinesTarget,
  repertoireLinesTarget,
} from "@/components/files/repertoireColor";
import { collectionFiles } from "@/components/library/libraryData";
import { useWorkspaceListing } from "@/components/library/useWorkspaceListing";
import { useAbortableAction } from "@/hooks/useAbortableAction";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { fileWorkspaceAtom, tabsAtom } from "@/state/atoms";
import type { TreeStoreState } from "@/state/store/tree";
import { type AddLinesOutcome, addLinesToFileGame } from "@/utils/fileGameWrite";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { isTabOfFileGame, type Tab } from "@/utils/tabs";
import { repertoireMergeRefusalMessage } from "./createRepertoireFromPgn";

/** The message for an outcome that wrote nothing (or could not confirm the write). */
export function addLinesRefusalMessage(
  outcome: Exclude<AddLinesOutcome, { status: "added" }>,
  t: TFunction,
): string {
  switch (outcome.status) {
    case "blocked":
      return t("Repertoire.Combine.Error.OpenTab", { tab: outcome.tab.name });
    case "missing":
      return t("Repertoire.AddLines.Error.Missing");
    case "too-large":
      return t("Repertoire.AddLines.Error.TooLarge");
    case "lossy":
      return t("Repertoire.AddLines.Error.Lossy");
    case "refused":
      return repertoireMergeRefusalMessage(outcome.reason, t);
    case "unplaced":
      return t("Repertoire.AddLines.Error.Unplaced");
    case "nothing-new":
      return t("Repertoire.AddLines.Error.NothingNew");
    case "stale":
      return t("Repertoire.AddLines.Error.Stale");
    case "uncertain":
      return durabilityUncertainMessage(t);
  }
}

type LoadedTarget = { key: string; target: RepertoireLinesTarget };

/**
 * "Add lines to a repertoire…" (O8 of the single-tree plan): picks a repertoire file of the
 * Library and, for a chapter repertoire, a chapter, then merges this board's tree into that game
 * through the guarded file-game write. The board's own game is never offered. Mounted only while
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
  const workspace = useAtomValue(fileWorkspaceAtom);
  const listing = useWorkspaceListing(workspace);
  const failure = listingFailure(listing.error);
  const listingFailed = !!workspace && failure !== "silent";
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<LoadedTarget | null>(null);
  const [chapter, setChapter] = useState<string | null>(null);
  const [error, setError] = useState("");
  const { canCancel, abort, runAbortable } = useAbortableAction(true);
  const { pending, run, isMounted } = useSingleFlight();

  // Every repertoire file with a game this board does not hold itself.
  const files = useMemo(() => {
    if (!workspace || failure !== "silent") return [];
    return collectionFiles(listing.data ?? []).filter(
      (file) =>
        isRepertoireFile(file) &&
        !file.readError &&
        file.numGames > 0 &&
        !(file.numGames === 1 && isTabOfFileGame(tab, file.handle, 0)),
    );
  }, [workspace, failure, listing.data, tab]);
  const filesByKey = useMemo(
    () => new Map(files.map((file) => [fileWorkspaceKey(file.handle), file])),
    [files],
  );
  const selected: FileMetadata | null = selectedKey ? (filesByKey.get(selectedKey) ?? null) : null;

  useEffect(() => {
    if (!selected) return;
    const key = fileWorkspaceKey(selected.handle);
    let current = true;
    void repertoireLinesTarget(selected).then((target) => {
      if (!current) return;
      setLoaded({ key, target });
      if (target.kind === "chapters") {
        // A listing refresh runs this again; a chapter already picked stays while it is offered.
        const offered = target.chapters
          .filter(({ game }) => !isTabOfFileGame(tab, selected.handle, game))
          .map(({ game }) => String(game));
        setChapter((picked) =>
          picked !== null && offered.includes(picked) ? picked : (offered[0] ?? null),
        );
      }
    });
    return () => {
      current = false;
    };
  }, [selected, tab]);

  const target = selected && loaded?.key === selectedKey ? loaded.target : null;
  const chapters =
    target?.kind === "chapters" && selected
      ? target.chapters.filter(({ game }) => !isTabOfFileGame(tab, selected.handle, game))
      : [];
  // The board's own game is never a target, whatever kind the file turned out to be.
  const gameNumber =
    !selected || !target
      ? null
      : target.kind === "tree"
        ? isTabOfFileGame(tab, selected.handle, 0)
          ? null
          : 0
        : chapters.some(({ game }) => String(game) === chapter)
          ? Number(chapter)
          : null;

  async function submit() {
    if (!selected || gameNumber === null) return;
    const file = selected;
    const source = store.getState();
    await run(() =>
      runAbortable(async (signal) => {
        setError("");
        let outcome: AddLinesOutcome;
        try {
          outcome = await addLinesToFileGame({
            getTabs: () => atoms.get(tabsAtom),
            handle: file.handle,
            gameNumber,
            source,
            signal,
          });
        } catch (cause) {
          // Only a cancellation stays quiet: the failure of a write that had already started
          // still reaches the user, also after Cancel or once the dialog is gone.
          notifyUnlessCancelled(t("Common.Error"), cause, "files");
          return;
        }
        if (outcome.status === "added") {
          notifications.show({
            color: "success",
            title: t("Repertoire.AddLines.Success.Title"),
            message: t("Repertoire.AddLines.Success.Body", {
              target: file.name,
              added: outcome.added,
              conflicts: outcome.conflicts,
            }),
          });
          if (isMounted()) onClose();
          return;
        }
        const message = addLinesRefusalMessage(outcome, t);
        if (isMounted()) setError(message);
        else
          notifications.show({ color: "warning", title: t("Repertoire.AddLines.Title"), message });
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
              setChapter(null);
              setError("");
            }}
            disabled={pending || listingFailed}
            data={files.map((file) => ({ value: fileWorkspaceKey(file.handle), label: file.name }))}
            nothingFoundMessage={t("Repertoire.AddLines.NoTargets")}
            searchable
          />
          {selected && !target && <Loader size="sm" />}
          {target?.kind === "chapters" && chapters.length > 1 && (
            <Select
              label={t("Repertoire.AddLines.Chapter")}
              value={chapter}
              onChange={(value) => {
                setChapter(value);
                setError("");
              }}
              disabled={pending}
              allowDeselect={false}
              data={chapters.map(({ game, title }) => ({
                value: String(game),
                label: title ?? t("Databases.Preparation.ChapterFallback", { number: game + 1 }),
              }))}
              searchable
              data-add-lines-chapter
            />
          )}
          {error && (
            <Text c="danger" size="sm" role="alert">
              {error}
            </Text>
          )}
          <Button
            type="submit"
            fullWidth
            loading={pending}
            disabled={pending || gameNumber === null}
          >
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
