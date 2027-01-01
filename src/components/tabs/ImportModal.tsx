import { Button, Checkbox, Group, SimpleGrid, Stack, Text, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { type FenError, makeFen, parseFen } from "chessops/fen";
import { useAtomValue, useStore } from "jotai";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import {
  createFileErrorMessage,
  type CreateFileStage,
  workspaceErrorMessage,
} from "../files/workspaceError";
import { match } from "ts-pattern";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { remoteFailureMessage } from "@/components/files/remoteHttpGuidance";
import { pastedGameName } from "@/components/boards/pasteGame";
import { normalizeError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { useAbortableAction } from "@/hooks/useAbortableAction";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { addRecentFileAtom, effectiveOwnNamesAtom } from "@/state/atoms";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { beginFileOpen } from "@/state/fileStructureChange";
import { seedOwnOrientation } from "@/state/ownGamesIdentity";
import { parseMainLineLegalGame, parsePGN } from "@/utils/chess";
import { getChesscomGame } from "@/utils/chess.com/api";
import { translateChessopsError } from "@/utils/chessops";
import { createFile, ensureFileWorkspace, getFileGameName, loadFileGame } from "@/utils/files";
import { openFile } from "@/utils/openFile";
import { getLichessGame } from "@/utils/lichess/api";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { replaceNewTab, type ReplaceNewTabResult, type SetTabs, type Tab } from "@/utils/tabs";
import { defaultTree, getGameName, type TreeState } from "@/utils/treeReducer";
import AppModal from "../common/AppModal";
import GenericCard from "../common/GenericCard";
import { RetryableLazyPanel } from "../common/PanelErrorBoundary";
import { FILE_TYPES, type FileMetadata, type FileType } from "../files/file";
import { createRepertoireFromPgn, submitCreateRepertoireFromPgn } from "./createRepertoireFromPgn";
import classes from "./ImportModal.module.css";
import { PgnSourceControl } from "./PgnSourceControl";
import { RepertoireColorControl } from "./RepertoireColorControl";

function CardGroupFieldset({
  disabled,
  children,
}: {
  disabled: boolean;
  children: React.ReactNode;
}) {
  return (
    <fieldset disabled={disabled} className={classes.cardGroupFieldset}>
      {children}
    </fieldset>
  );
}

/** Testable seam for the "Photo" pane's lazy chunk loader. */
export const importPhotoPaneLoader = {
  load: () => import("./ImportPhotoPane"),
};

type ImportType = "PGN" | "Link" | "FEN" | "Photo";

/** Classifies a game link by its parsed hostname; a substring match would accept any host. */
function gameUrlHost(link: string): "chess.com" | "lichess" | null {
  let hostname: string;
  try {
    hostname = new URL(link).hostname;
  } catch {
    return null;
  }
  if (hostname === "chess.com" || hostname.endsWith(".chess.com")) return "chess.com";
  if (hostname === "lichess.org" || hostname.endsWith(".lichess.org")) return "lichess";
  return null;
}

/** Lichess pages named by as many letters as a game id: those of `RESERVED` in browser-extension/src/core.js. */
const RESERVED_LICHESS_PAGES = new Set([
  "analysis",
  "training",
  "practice",
  "insights",
  "features",
  "password",
  "streamer",
  "timeline",
  "security",
]);

/**
 * The 8-character id of the game at a Lichess path, or `null` for any other page. A player's own link
 * carries four more characters, which are dropped.
 */
function lichessGameId(pathname: string): string | null {
  const id = pathname.match(
    /^\/(?:game\/(?:export\/)?|embed\/game\/)?([a-zA-Z0-9]{8})(?:[a-zA-Z0-9]{4})?(?:\/(?:white|black))?\/?$/,
  )?.[1];
  return id && !RESERVED_LICHESS_PAGES.has(id) ? id : null;
}

export default function ImportModal({
  ownerId,
  openModal,
  setOpenModal,
  setTabs,
}: {
  ownerId: string;
  openModal: boolean;
  setOpenModal: React.Dispatch<React.SetStateAction<boolean>>;
  setTabs: SetTabs;
}) {
  const { t } = useTranslation();
  const listingCache = useSWRConfig();
  const [pgn, setPgn] = useState("");
  const [fen, setFen] = useState("");
  const [file, setFile] = useState<FileMetadata | null>(null);
  const [link, setLink] = useState("");
  const [importType, setImportType] = useState<ImportType>("PGN");
  const [filetype, setFiletype] = useState<FileType>("game");
  const [color, setColor] = useState<"white" | "black">("white");
  const [inFlightCount, setInFlightCount] = useState(0);
  const { pending: repertoirePending, run: runRepertoireFlight } = useSingleFlight();
  const [photoReading, setPhotoReading] = useState(false);
  const loading = inFlightCount > 0 || repertoirePending;
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const [fenError, setFenError] = useState<FenError | null>(null);

  useEffect(() => {
    if (!coachEnabled && importType === "Photo") {
      setImportType("PGN");
    }
  }, [coachEnabled, importType]);

  const [save, setSave] = useState(false);
  const [filename, setFilename] = useState("");
  const [error, setError] = useState("");
  const [submitError, setSubmitError] = useState("");
  const store = useStore();
  const { canCancel, abort, isMounted, runAbortable } = useAbortableAction(openModal);

  /** `stage` marks a failure to create the imported file in the PGN collection. */
  function reportImportError(
    cause: unknown,
    { field = false, stage }: { field?: boolean; stage?: CreateFileStage } = {},
  ) {
    const createMessage = stage ? createFileErrorMessage(cause, stage, t) : undefined;
    // A tab switch can unmount the owner's page while an import is pending.
    if (isMounted()) {
      const message =
        createMessage ??
        remoteFailureMessage(normalizeError(cause), t) ??
        workspaceErrorMessage(cause, cause instanceof Error ? cause.message : String(cause), t);
      if (field) setError(message);
      else setSubmitError(message);
    } else {
      notifyUnlessCancelled(t("Common.Error"), cause, "files", createMessage);
    }
  }

  /** The PGN collection, or null when it was cancelled or its failure is already reported. */
  async function acquireImportWorkspace() {
    try {
      return await ensureFileWorkspace();
    } catch (cause) {
      reportImportError(cause, { stage: "collection" });
      return null;
    }
  }

  function replaceImportedTab(
    submittingOwnerId: string,
    tab: Omit<Tab, "value">,
    tree: TreeState,
  ): ReplaceNewTabResult | undefined {
    try {
      return replaceNewTab({ store, ownerId: submittingOwnerId, tab, tree });
    } catch (err) {
      notifyUnlessCancelled(t("Common.Error"), err);
      return undefined;
    }
  }

  /**
   * Stores the pasted text in the PGN collection and opens it in place of the New tab.
   * `announcedGames` is given when the player did not ask for a file: a notice then names the file
   * and this number of games.
   */
  async function storePastedText(
    submittingOwnerId: string,
    { announcedGames }: { announcedGames?: number } = {},
  ) {
    const workspace = await acquireImportWorkspace();
    if (!workspace) return;
    const created = await createFile({
      filename: save ? filename : `import-${Date.now()}`,
      filetype: save ? filetype : "game",
      content: { kind: "text", pgn },
      workspace,
      parent: workspace,
      listingCache,
    });
    if (created.isErr) {
      reportImportError(created.error, { field: save, stage: "create" });
      return;
    }
    if (announcedGames !== undefined) {
      notifications.show({
        message: t("Import.StoredSeveralGames", {
          count: announcedGames,
          name: created.value.name,
        }),
      });
    }
    await openFile(created.value, setTabs, { ownerId: submittingOwnerId, store });
  }

  /**
   * One pasted game opens unsaved, like a link. An unsaved tab holds one game only, so text with
   * several is stored even without "Save to collection".
   */
  async function importPastedText(submittingOwnerId: string) {
    if (save) {
      await storePastedText(submittingOwnerId);
      return;
    }
    const outcome = await tauri.lexPgnGames(pgn, 1);
    if (outcome.status === "tooManyGames") {
      await storePastedText(submittingOwnerId, { announcedGames: outcome.count });
      return;
    }
    const game = outcome.games[0];
    if (game?.status !== "ok") {
      // Also games without tag lines between them, which nothing in Studio can tell apart.
      reportImportError(new Error(t("Import.NoReadableGame")));
      return;
    }
    const parsed = parseMainLineLegalGame(game.tokens);
    if (!parsed) {
      reportImportError(new Error(t("Board.Paste.IllegalMove")));
      return;
    }
    const { tree, shortened } = parsed;
    seedOwnOrientation(tree.headers, store.get(effectiveOwnNamesAtom));
    const result = replaceImportedTab(
      submittingOwnerId,
      { name: pastedGameName(tree.headers, t), gameOrigin: { kind: "none" }, type: "analysis" },
      tree,
    );
    if (shortened && result?.kind === "committed") {
      notifications.show({ message: t("Board.Paste.VariationShortened") });
    }
  }

  async function handleSubmit() {
    const submittingOwnerId = ownerId;
    const isRepertoireImport = importType === "PGN" && save && filetype === "repertoire";
    if (isRepertoireImport) {
      const trimmedName = filename.trim();
      if (!trimmedName) {
        setError(t("Common.RequireName"));
        return;
      }
      if (!file && pgn.trim() === "") return;
      await runRepertoireFlight(async () => {
        setError("");
        setSubmitError("");
        await submitCreateRepertoireFromPgn({
          runAbortable,
          isMounted,
          t,
          request: (signal) =>
            createRepertoireFromPgn({
              name: trimmedName,
              color,
              source: file ? { kind: "file", file } : { kind: "text", pgn },
              listingCache,
              setTabs,
              t,
              signal,
              ownerId: submittingOwnerId,
              store,
            }),
          onCreateRefusal: setError,
          onSourceRefusal: setSubmitError,
          onComplete: () => {
            setFile(null);
            setPgn("");
            setFilename("");
            setColor("white");
            setOpenModal(false);
          },
        });
      });
      return;
    }

    setInFlightCount((count) => count + 1);
    setError("");
    setSubmitError("");
    try {
      if (importType === "PGN") {
        if (file || pgn) {
          if (file) {
            const endSourceOpen = beginFileOpen(fileWorkspaceKey(file.handle));
            let endCopyOpen: (() => void) | undefined;
            try {
              let fileInfo: FileMetadata;
              const count = file.numGames;
              let loaded = await loadFileGame(file.handle, 0);
              if (save) {
                const workspace = await acquireImportWorkspace();
                if (!workspace) return;
                const newFile = await createFile({
                  filename,
                  filetype,
                  content: {
                    kind: "copy",
                    source: file.handle,
                    revision: loaded.revision,
                  },
                  workspace,
                  parent: workspace,
                  listingCache,
                });
                if (newFile.isErr) {
                  reportImportError(newFile.error, { field: true, stage: "create" });
                  return;
                }
                fileInfo = newFile.value;
                endCopyOpen = beginFileOpen(fileWorkspaceKey(fileInfo.handle));
                loaded = await loadFileGame(fileInfo.handle, 0);
              } else {
                fileInfo = {
                  type: "file",
                  handle: file.handle,
                  numGames: count,
                  name: filename,
                  lastModified: Date.now(),
                  metadata: {
                    type: "game",
                    tags: [],
                  },
                };
              }
              const tree = loaded.tree;
              const result = replaceImportedTab(
                submittingOwnerId,
                {
                  name: getFileGameName(tree.headers, fileInfo),
                  gameOrigin: {
                    kind: "file",
                    file: fileInfo,
                    gameNumber: 0,
                  },
                  type: "analysis",
                },
                tree,
              );

              if (result && (result.kind !== "refused" || result.stage === "workspace")) {
                store.set(addRecentFileAtom, {
                  name: fileInfo.name,
                  handle: fileInfo.handle,
                  type: fileInfo.metadata.type,
                });
              }
            } finally {
              endCopyOpen?.();
              endSourceOpen();
            }
          } else {
            await importPastedText(submittingOwnerId);
          }
        }
      } else if (importType === "Link") {
        if (!link) {
          return;
        }
        const host = gameUrlHost(link);
        let linkPgn: string;
        if (host === "chess.com") {
          const res = await getChesscomGame(link);
          if (res === null) {
            return;
          }
          linkPgn = res;
        } else if (host === "lichess") {
          const gameId = lichessGameId(new URL(link).pathname);
          if (!gameId) {
            setSubmitError(t("Import.UnsupportedGameUrl"));
            return;
          }
          linkPgn = await getLichessGame(gameId);
        } else {
          setSubmitError(t("Import.UnsupportedGameUrl"));
          return;
        }

        const tree = await parsePGN(linkPgn);
        seedOwnOrientation(tree.headers, store.get(effectiveOwnNamesAtom));
        replaceImportedTab(
          submittingOwnerId,
          {
            name: getGameName(tree.headers),
            gameOrigin: { kind: "none" },
            type: "analysis",
          },
          tree,
        );
      } else if (importType === "FEN") {
        const res = parseFen(fen.trim());
        if (res.isErr) {
          setFenError(res.error);
          return;
        }
        setFenError(null);
        const tree = defaultTree(makeFen(res.value));
        replaceImportedTab(
          submittingOwnerId,
          {
            name: t("Home.Card.AnalysisBoard.Title"),
            gameOrigin: { kind: "none" },
            type: "analysis",
          },
          tree,
        );
      }
    } catch (e) {
      reportImportError(e);
    } finally {
      if (isMounted()) setInFlightCount((count) => count - 1);
    }
  }

  const disabled = match(importType)
    .with("PGN", () => pgn.trim() === "" && !file)
    .with("Link", () => !link)
    .with("FEN", () => !fen)
    .with("Photo", () => true)
    .exhaustive();

  const Input = match(importType)
    .with("PGN", () => (
      <Stack>
        <PgnSourceControl
          file={file}
          onFileChange={(selected) => {
            setFile(selected);
            setFilename(selected?.name || "");
            if (submitError) setSubmitError("");
          }}
          pgn={pgn}
          onPgnChange={(value) => {
            setPgn(value);
            if (submitError) setSubmitError("");
          }}
          disabled={loading}
          autoFocusTextarea
          rows={8}
        />

        <Checkbox
          label={t("Import.SaveToCollection")}
          checked={save}
          disabled={loading}
          onChange={(e) => setSave(e.currentTarget.checked)}
        />

        {save && (
          <>
            <TextInput
              label={t("Common.Name")}
              placeholder={t("Common.EnterFileName")}
              required
              disabled={loading}
              value={filename}
              onChange={(e) => {
                setFilename(e.currentTarget.value);
                if (error) setError("");
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  if (!loading && !disabled) void handleSubmit();
                }
              }}
              error={error}
            />

            <Text fz="sm" fw="bold">
              {t("Files.FileType")}
            </Text>

            <CardGroupFieldset disabled={loading}>
              <SimpleGrid cols={3} spacing="xs">
                {FILE_TYPES.map((v) => (
                  <GenericCard
                    key={v.value}
                    id={v.value}
                    isSelected={filetype === v.value}
                    setSelected={(value) => {
                      if (!loading) setFiletype(value);
                    }}
                    Header={
                      <Text ta="center" size="sm">
                        {t(v.translationKey)}
                      </Text>
                    }
                  />
                ))}
              </SimpleGrid>
            </CardGroupFieldset>

            {filetype === "repertoire" && (
              <RepertoireColorControl value={color} onChange={setColor} disabled={loading} />
            )}
          </>
        )}
      </Stack>
    ))
    .with("Link", () => (
      <TextInput
        value={link}
        onChange={(event) => setLink(event.currentTarget.value)}
        label={t("Import.GameURL")}
        data-autofocus
        onKeyDown={(e) => {
          if (e.key === "Enter") void handleSubmit();
        }}
      />
    ))
    .with("FEN", () => (
      <TextInput
        value={fen}
        onChange={(event) => setFen(event.currentTarget.value)}
        error={fenError && translateChessopsError(t, fenError)}
        label="FEN"
        data-autofocus
        onKeyDown={(e) => {
          if (e.key === "Enter") void handleSubmit();
        }}
      />
    ))
    .with("Photo", () => (
      <RetryableLazyPanel
        load={() => importPhotoPaneLoader.load()}
        panelProps={{
          ownerId,
          onClose: () => setOpenModal(false),
          openImportedGame: (submittingOwnerId, tab, tree) =>
            replaceImportedTab(submittingOwnerId, { ...tab, gameOrigin: { kind: "none" } }, tree),
          onReadingChange: setPhotoReading,
        }}
        operation="scoresheet-import-pane-load"
        logLabel="Scoresheet import pane failed to load"
        loadFailedText={t("Scoresheet.LoadFailed")}
        retryLabel={t("Common.Retry")}
      />
    ))
    .exhaustive();

  return (
    <AppModal
      opened={openModal}
      onClose={() => {
        if (loading || photoReading) return;
        setSubmitError("");
        setOpenModal(false);
      }}
      title={t("Home.Card.ImportGame.Title")}
      pending={loading || photoReading}
    >
      <CardGroupFieldset disabled={loading || photoReading}>
        <Group grow align="stretch" mb="sm">
          {(
            [
              { id: "PGN", label: "PGN" },
              { id: "Link", label: t("Import.Online") },
              { id: "FEN", label: "FEN" },
              ...(coachEnabled ? [{ id: "Photo" as const, label: t("Import.FromPhoto") }] : []),
            ] satisfies Array<{ id: ImportType; label: string }>
          ).map((mode) => (
            <GenericCard<ImportType>
              key={mode.id}
              id={mode.id}
              isSelected={importType === mode.id}
              setSelected={(value) => {
                if (loading || photoReading) return;
                setSubmitError("");
                setImportType(value);
              }}
              Header={<Text ta="center">{mode.label}</Text>}
            />
          ))}
        </Group>
      </CardGroupFieldset>

      {Input}

      {importType !== "Photo" && (
        <>
          <Button
            fullWidth
            mt="md"
            radius="md"
            loading={loading}
            disabled={loading || disabled}
            onClick={() => void handleSubmit()}
          >
            {loading ? t("Import.Importing") : t("Home.Card.ImportGame.Button")}
          </Button>

          {submitError && (
            <Text c="danger" size="sm" mt="xs" role="alert">
              {submitError}
            </Text>
          )}

          {loading && canCancel && (
            <Button type="button" variant="default" fullWidth mt="xs" onClick={abort}>
              {t("Common.Cancel")}
            </Button>
          )}
        </>
      )}
    </AppModal>
  );
}
