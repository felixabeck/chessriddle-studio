import { Button, Stack, Text } from "@mantine/core";
import { useSetAtom, useStore as useJotaiStore } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";
import type { FileMetadata } from "@/components/files/file";
import {
  notifyRepertoireGames,
  reportRepertoireAppend,
  repertoireImportErrorMessage,
} from "@/components/tabs/createRepertoireFromPgn";
import { PgnSourceControl } from "@/components/tabs/PgnSourceControl";
import { useAbortableAction } from "@/hooks/useAbortableAction";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { errorUnlessCancelled } from "@/platform/errors";
import { tabsAtom } from "@/state/atoms";
import { REPERTOIRE_BOUNDS } from "@/state/repertoireIndex";
import { useOwnerTab } from "@/state/tabScope";
import { serializeTree, utf8ByteLength } from "@/utils/chess";
import { appendFileGames } from "@/utils/fileGameWrite";
import { readRepertoireSource, type RepertoireImportSource } from "@/utils/repertoireImport";
import { getTabDestinationFile } from "@/utils/tabs";
import type { TreeState } from "@/utils/treeReducer";

/**
 * "Import PGN" of a repertoire (f-20261212-07, G2): every game of the PGN that can be read and
 * saved without loss is added to the repertoire's file as its own game, in one write; the others
 * are left out and named. The tree of the file is built from its games again afterwards.
 */
export function ImportIntoRepertoireModal({
  opened,
  onClose,
}: {
  opened: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [currentTab] = useOwnerTab();
  const workspace = useJotaiStore();
  const setTabs = useSetAtom(tabsAtom);
  const [file, setFile] = useState<FileMetadata | null>(null);
  const [pgn, setPgn] = useState("");
  const [error, setError] = useState("");
  const { canCancel, abort, runAbortable } = useAbortableAction(opened);
  const { pending, run, isMounted } = useSingleFlight();
  const target = getTabDestinationFile(currentTab);

  async function handleSubmit() {
    if ((!file && pgn.trim() === "") || !target) return;
    const source: RepertoireImportSource = file ? { kind: "file", file } : { kind: "text", pgn };

    await run(() =>
      runAbortable(async (signal) => {
        setError("");
        const trees: TreeState[] = [];
        const leftOut: number[] = [];
        let bytes = 0;
        let readResult;
        try {
          readResult = await readRepertoireSource(source, {
            signal,
            lossless: true,
            onSkipped: (index) => leftOut.push(index),
            onGame: (tree) => {
              // No more of the source is held than a repertoire may hold.
              bytes += utf8ByteLength(serializeTree(tree));
              if (bytes > REPERTOIRE_BOUNDS.bytes) return "max-bytes";
              trees.push(tree);
              return null;
            },
          });
        } catch (err) {
          if (errorUnlessCancelled(err) === null || signal.aborted || !isMounted()) return;
          setError(repertoireImportErrorMessage(err, t));
          return;
        }

        await reportRepertoireAppend({
          append: () =>
            appendFileGames({
              handle: target.handle,
              games: () => trees,
              setTabs,
              getTabs: () => workspace.get(tabsAtom),
              unavailableMessage: t("FileFreshness.GameNoLongerInFile", { context: "chapter" }),
              signal,
            }),
          t,
          title: t("Board.Practice.Build.ImportPgnTitle"),
          isMounted,
          setError,
          close: () => {
            setFile(null);
            setPgn("");
            onClose();
          },
          // The write checks the file's tabs again, which may close this dialog with its panel:
          // the report is a notice either way.
          onAdded: (outcome) =>
            notifyRepertoireGames(t, {
              read: readResult.read,
              skipped: readResult.skipped,
              leftOut,
              added: { name: target.name, outside: outcome.outside, noTree: outcome.noTree },
            }),
        });
      }),
    );
  }

  return (
    <AppModal
      opened={opened}
      onClose={() => {
        if (pending) return;
        onClose();
      }}
      pending={pending}
      title={t("Board.Practice.Build.ImportPgnTitle")}
    >
      <Stack>
        <PgnSourceControl
          file={file}
          onFileChange={(selected) => {
            setFile(selected);
            if (error) setError("");
          }}
          pgn={pgn}
          onPgnChange={(value) => {
            setPgn(value);
            if (error) setError("");
          }}
          disabled={pending}
          autoFocusTextarea
          rows={8}
        />

        {error && (
          <Text c="danger" size="sm" role="alert">
            {error}
          </Text>
        )}

        <Button
          fullWidth
          loading={pending}
          disabled={(!file && pgn.trim() === "") || pending || !target}
          onClick={() => void handleSubmit()}
        >
          {pending ? t("Import.Importing") : t("Home.Card.ImportGame.Button")}
        </Button>

        {pending && canCancel && (
          <Button type="button" variant="default" fullWidth onClick={abort}>
            {t("Common.Cancel")}
          </Button>
        )}
      </Stack>
    </AppModal>
  );
}
