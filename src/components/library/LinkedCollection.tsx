import { Alert, Button, Group, Select, Stack, Text, TextInput } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useAtom, useSetAtom, useStore } from "jotai";
import { FilePlus, RefreshCw, Search, Star, Trash2, UserPen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "@tanstack/react-router";
import { useSWRConfig } from "swr";
import type {
  AccountIdentity,
  CollectionDescriptor,
  DatabaseHandle,
  FileWorkspaceHandle,
} from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { normalizeError } from "@/platform/errors";
import { recordFileWrite } from "@/platform/fileWrites";
import { tauri } from "@/platform/tauri";
import { coachLookupAtom, referenceDbAtom, replaceExplorerDatabaseAtom } from "@/state/atoms";
import { carryLookupToCollection } from "@/state/coachLookup";
import { isCollectionConsumer, useCollectionCurrency } from "@/state/linkedCollections";
export { isCollectionConsumer } from "@/state/linkedCollections";
import { databaseHandleKey, type SuccessDatabaseInfo } from "@/utils/db";
import { pickPgnFile } from "@/utils/files";
import { formatNumber } from "@/utils/format";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import AppModal from "@/components/common/AppModal";
import ConfirmModal from "@/components/common/ConfirmModal";
import { wrappingButton } from "@/components/common/wrappingButton";
import { selectableSources, type LibraryFile } from "./libraryData";
import { libraryButtonProps } from "./presentation";
import { GameCleanupConfirm, gameCleanupActions } from "./gameCleanup";
import { LibraryDetailHeader, MENU_ICON_SIZE, type LibraryMenuGroup } from "./LibraryDetailHeader";
import NewGameButton from "@/components/boards/NewGameButton";
import ExplainedAction from "@/components/library/ExplainedAction";
import { PlayerSearchInput } from "@/components/databases/PlayerSearchInput";
import { openDatabaseTab } from "@/components/databases/openDatabaseTab";
import { forgetDeletedDatabase } from "@/components/databases/forgetDeletedDatabase";

/**
 * What can be done with the linked collection of a Library file: its state, and every action on it
 * behind one flight, so two of them never run at once while the pane stays open. An action goes on
 * after the pane was left; from then on the native locks and the generation check protect the file.
 */
export function useLinkedCollection(collection: CollectionDescriptor) {
  const { t } = useTranslation();
  const { mutate } = useSWRConfig();
  const navigate = useNavigate();
  const store = useStore();
  const replaceExplorerDatabase = useSetAtom(replaceExplorerDatabaseAtom);
  const currency = useCollectionCurrency(collection.database, collection);
  const current = currency.collection ?? collection;
  const [reference, setReference] = useAtom(referenceDbAtom);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const flight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  /**
   * Whether the action went through; a failure is reported here, also after the pane was left, and
   * names the file because another one may be on screen by then. `writesFile` names an action that
   * changes the games of the collection's file.
   */
  async function run(action: () => Promise<unknown>, writesFile = false): Promise<boolean> {
    if (flight.current) return false;
    flight.current = true;
    setPending(true);
    setMessage(null);
    const refresh = async () => {
      try {
        await mutate(isCollectionConsumer);
      } finally {
        // After the listing: a clean-up leaves fewer games than the file's views still count.
        if (writesFile) recordFileWrite(current.file);
      }
    };
    try {
      try {
        await action();
      } catch (error) {
        // The write may have gone through; a refresh failure must not replace its warning.
        if (normalizeError(error).category === "applied-despite-error")
          await refresh().catch(() => undefined);
        throw error;
      }
      await refresh();
      return true;
    } catch (error) {
      notifyUnlessCancelled(current.name, error);
      return false;
    } finally {
      flight.current = false;
      if (mounted.current) setPending(false);
    }
  }
  /** Adds the games of the file `choose` gives; without one, nothing is added. */
  async function append(choose: () => Promise<FileWorkspaceHandle | undefined>): Promise<boolean> {
    const warning = t("Collections.CommittedPending");
    let unconfirmed = false;
    const done = await run(async () => {
      const input = await choose();
      if (!input) return;
      const outcome = await tauri.appendCollectionGames(current.id, input);
      unconfirmed = !outcome.indexReady || !outcome.durabilityConfirmed;
      if (unconfirmed && mounted.current) setMessage(warning);
    }, true);
    // Only now: the pane, and its notice with it, may also be left during the refresh.
    if (unconfirmed && !mounted.current)
      notifications.show({
        color: "warning",
        title: current.name,
        message: warning,
        autoClose: false,
      });
    return done;
  }
  const { database } = current;
  const ready =
    !currency.error && !currency.pending && current.status === "ready" && database !== null;
  const edit = (edit: Parameters<typeof tauri.editLinkedCollection>[2]) =>
    run(() => tauri.editLinkedCollection(current.id, current.generation, edit), true);
  return {
    current,
    ready,
    // Not while the state is still being read: the warning would flash on every selection.
    unavailable: !ready && !currency.pending,
    pending,
    message,
    isReference:
      !!database && !!reference && databaseHandleKey(reference) === databaseHandleKey(database),
    toggleReference: () =>
      setReference((previous) =>
        database && previous && databaseHandleKey(previous) === databaseHandleKey(database)
          ? null
          : database,
      ),
    open: () => {
      if (database) openDatabaseTab({ database, navigate });
    },
    addGames: () => append(async () => (await pickPgnFile())?.handle),
    retryAppend: (batch: FileWorkspaceHandle) => append(async () => batch),
    rebuild: () => run(() => tauri.rebuildLinkedCollection(current.id, true)),
    /** `replaced` is the collection `file` had until now; its index is deleted. */
    relink: (
      workspace: FileWorkspaceHandle,
      file: FileWorkspaceHandle,
      replaced?: CollectionDescriptor,
    ) =>
      run(async () => {
        const { database: next } = await tauri.reselectLinkedCollection(
          current.id,
          workspace,
          file,
        );
        if (!replaced?.database) return;
        // The same games: what was chosen for the old index goes on with the new one.
        if (next) replaceExplorerDatabase({ from: replaced.database, to: next });
        forgetDeletedDatabase(replaced.database, store, mutate, { replacedBy: next ?? undefined });
      }),
    remove: () =>
      run(async () => {
        await tauri.removeMissingCollection(current.id);
        if (database) forgetDeletedDatabase(database, store, mutate);
      }),
    restoreArchive: () =>
      run(async () => {
        const root = (await tauri.getDatabaseWorkspace()).root;
        const destination = await tauri.createWorkspaceDatabase(
          root,
          `restored-${crypto.randomUUID()}.db3`,
          { kind: "root" },
        );
        await tauri.restoreCollectionArchive(current.id, destination);
      }),
    removeEmpty: () => edit({ kind: "cleanup", empty: true, duplicates: false }),
    removeDuplicates: () => edit({ kind: "cleanup", empty: false, duplicates: true }),
    replacePlayer: (from: string, to: string) => edit({ kind: "renamePlayer", from, to }),
  };
}

export type LinkedCollectionController = ReturnType<typeof useLinkedCollection>;

/** What needs attention in a linked collection, each with its way out; nothing while it is fine. */
export function LinkedCollectionNotices({
  linked,
  workspace,
  files,
  collections,
}: {
  linked: LinkedCollectionController;
  workspace: FileWorkspaceHandle;
  files: LibraryFile[];
  /** Every linked collection, whose files are not all free to take. */
  collections: readonly CollectionDescriptor[];
}) {
  const { t } = useTranslation();
  const { current, pending } = linked;
  const [source, setSource] = useState<string | null>(null);
  const missing = linked.unavailable && current.status === "missing";
  const sources = selectableSources(files, collections, current);
  const file = sources.find(({ file }) => fileWorkspaceKey(file.handle) === source)?.file;
  if (current.status === "preservedOriginal")
    return (
      <Alert
        miw={0}
        flex="0 0 auto"
        className="wrap-anywhere"
        data-preserved-original={current.id}
        title={t("Collections.OriginalVersion")}
      >
        {t("Collections.PreservedOriginal")}
      </Alert>
    );
  return (
    <>
      {linked.unavailable && (
        <>
          <Alert color="warning" flex="0 0 auto" className="wrap-anywhere">
            {missing ? t("Collections.Missing") : t("Collections.Unavailable")}
          </Alert>
          {missing ? (
            <RemoveMissingCollection linked={linked} />
          ) : (
            <Button
              {...libraryButtonProps}
              variant="default"
              style={{ alignSelf: "flex-start", flexShrink: 0 }}
              leftSection={<RefreshCw size="1rem" aria-hidden />}
              loading={pending}
              onClick={() => void linked.rebuild()}
            >
              {t("Collections.Rebuild")}
            </Button>
          )}
          {/* A deleted file's entry keeps nothing for a new source, unless it is an account's. */}
          {(!missing || current.account) && (
            <Group align="end" grow style={{ flexShrink: 0 }}>
              <Select
                miw={0}
                label={t("Collections.Source")}
                value={file ? source : null}
                onChange={setSource}
                searchable
                nothingFoundMessage={t("Common.NoResults")}
                data={sources.map(({ file, path }) => ({
                  value: fileWorkspaceKey(file.handle),
                  label: path,
                }))}
              />
              <Button
                {...libraryButtonProps}
                variant="default"
                disabled={!file || pending}
                onClick={() => {
                  if (file)
                    void linked.relink(
                      workspace,
                      file.handle,
                      collections.find(
                        (other) =>
                          other.id !== current.id && fileWorkspaceKey(other.file) === source,
                      ),
                    );
                }}
              >
                {t("Collections.Relink")}
              </Button>
            </Group>
          )}
        </>
      )}
      {current.omitted > 0 && (
        <Alert color="warning" flex="0 0 auto" className="wrap-anywhere">
          {t("Collections.Omitted", { omitted: current.omitted })}
        </Alert>
      )}
      {linked.message && (
        <Alert color="warning" flex="0 0 auto" className="wrap-anywhere">
          {linked.message}
        </Alert>
      )}
      {/* A deleted file cannot take the batch. */}
      {current.pendingBatch && current.status !== "missing" && (
        <Alert color="warning" flex="0 0 auto" className="wrap-anywhere">
          <Text>{t("Collections.PendingAppend")}</Text>
          <Button
            {...libraryButtonProps}
            variant="default"
            loading={pending}
            onClick={() => void linked.retryAppend(current.pendingBatch!)}
          >
            {t("Common.Retry")}
          </Button>
        </Alert>
      )}
    </>
  );
}

/** Removes the entry of a collection whose file was deleted, after a question. */
function RemoveMissingCollection({ linked }: { linked: LinkedCollectionController }) {
  const { t } = useTranslation();
  const [asking, setAsking] = useState(false);
  const { current } = linked;
  return (
    <>
      <Button
        {...libraryButtonProps}
        variant="default"
        style={{ alignSelf: "flex-start", flexShrink: 0 }}
        leftSection={<Trash2 size="1rem" aria-hidden />}
        loading={linked.pending}
        onClick={() => setAsking(true)}
      >
        {t("Collections.RemoveMissing")}
      </Button>
      <ConfirmModal
        opened={asking}
        onClose={() => setAsking(false)}
        title={t("Collections.RemoveMissing")}
        description={[
          t("Collections.RemoveMissing.Confirm", { name: current.name }),
          current.account && t("Collections.RemoveMissing.Account"),
          current.pendingBatch && t("Collections.RemoveMissing.Batch"),
          current.retiredDatabase && t("Collections.RemoveMissing.Archive"),
        ]
          .filter(Boolean)
          .join(" ")}
        confirmLabel={t("Common.Remove")}
        onConfirm={async () => {
          await linked.remove();
        }}
      />
    </>
  );
}

/** The everyday actions of a linked collection, beside its file's Open game. */
export function LinkedCollectionActions({
  linked,
  fullWidth = false,
}: {
  linked: LinkedCollectionController;
  fullWidth?: boolean;
}) {
  const { t } = useTranslation();
  const { database } = linked.current;
  const disabled = !linked.ready || linked.pending;
  // A stretched button also takes wrap-button, as in NewGameButton.
  const className = fullWidth ? "wrap-button" : undefined;
  return (
    <>
      <NewGameButton
        origin={database ? { kind: "databaseDraft", database } : null}
        explanation={t("Databases.NewGame.Desc")}
        disabled={disabled}
        fullWidth={fullWidth}
      />
      {/* Not "Open database": the selected item is a file, and its database only its search index. */}
      <ExplainedAction
        explanation={t("Collections.SearchGames.Desc")}
        disabled={disabled}
        fullWidth={fullWidth}
      >
        <Button
          {...libraryButtonProps}
          variant="default"
          fullWidth={fullWidth}
          className={className}
          leftSection={<Search size="1rem" aria-hidden />}
          disabled={disabled}
          onClick={linked.open}
        >
          {t("Collections.SearchGames")}
        </Button>
      </ExplainedAction>
      <ExplainedAction
        explanation={t("Databases.Settings.AddGames.Desc")}
        disabled={disabled}
        fullWidth={fullWidth}
      >
        <Button
          {...libraryButtonProps}
          variant="default"
          fullWidth={fullWidth}
          className={className}
          leftSection={<FilePlus size="1rem" aria-hidden />}
          disabled={disabled}
          onClick={() => void linked.addGames()}
        >
          {t("Databases.Settings.AddGames")}
        </Button>
      </ExplainedAction>
    </>
  );
}

/**
 * The linked collection's part of the ⋯ menu, and the dialogs its entries open. The caller renders
 * `dialogs` beside the menu.
 */
export function useLinkedCollectionMenu(linked: LinkedCollectionController, name: string) {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<"empty" | "duplicates" | "player" | null>(null);
  // Without an index there is no player to choose; the pane says what is wrong with the file.
  if (dialog === "player" && linked.current.database === null) setDialog(null);
  const close = () => setDialog(null);
  const disabled = !linked.ready || linked.pending;
  const groups: LibraryMenuGroup[] = [
    {
      key: "database",
      label: t("Board.Tabs.Database"),
      actions: [
        {
          key: "reference",
          label: t("Databases.UseAsReference"),
          icon: <Star size={MENU_ICON_SIZE} aria-hidden />,
          disabled,
          checked: linked.isReference,
          onClick: linked.toggleReference,
        },
        {
          key: "rebuild",
          label: t("Collections.Rebuild"),
          icon: <RefreshCw size={MENU_ICON_SIZE} aria-hidden />,
          disabled: linked.pending,
          onClick: () => void linked.rebuild(),
        },
      ],
    },
    {
      key: "cleanup",
      label: t("Library.Actions.CleanUp"),
      actions: [
        {
          key: "player",
          label: t("Collections.ReplacePlayer"),
          icon: <UserPen size={MENU_ICON_SIZE} aria-hidden />,
          disabled,
          onClick: () => setDialog("player"),
        },
        ...gameCleanupActions({
          t,
          disabled,
          onDuplicates: () => setDialog("duplicates"),
          onEmpty: () => setDialog("empty"),
        }),
      ],
    },
  ];
  const dialogs = (
    <>
      <GameCleanupConfirm
        kind={dialog === "empty" || dialog === "duplicates" ? dialog : null}
        name={name}
        onClose={close}
        onConfirm={(kind) => (kind === "empty" ? linked.removeEmpty() : linked.removeDuplicates())}
      />
      <ReplacePlayerDialog
        opened={dialog === "player"}
        database={linked.current.database}
        generation={linked.current.generation}
        pending={linked.pending}
        onClose={close}
        onReplace={linked.replacePlayer}
      />
    </>
  );
  return { groups, dialogs };
}

type ReplacePlayerProps = {
  /** The state of the file its index was read from. */
  generation: string;
  pending: boolean;
  onClose: () => void;
  onReplace: (from: string, to: string) => Promise<boolean>;
};

function ReplacePlayerDialog({
  opened,
  database,
  ...form
}: ReplacePlayerProps & { opened: boolean; database: DatabaseHandle | null }) {
  const { t } = useTranslation();
  return (
    <AppModal
      opened={opened}
      onClose={form.onClose}
      pending={form.pending}
      title={t("Collections.ReplacePlayer")}
    >
      {database && <ReplacePlayerForm database={database} {...form} />}
    </AppModal>
  );
}

/** The dialog unmounts it on closing, so it always opens empty. */
function ReplacePlayerForm({
  database,
  generation,
  pending,
  onClose,
  onReplace,
}: ReplacePlayerProps & { database: DatabaseHandle }) {
  const { t } = useTranslation();
  const [playerId, setPlayerId] = useState<number>();
  // The file's own spelling: the replacement matches it exactly.
  const [from, setFrom] = useState<string | null>(null);
  const [to, setTo] = useState("");
  // A choice holds for the index it was made in: a changed file may no longer have the player, and
  // its new index numbers the players anew.
  const index = `${databaseHandleKey(database)}:${generation}`;
  const [chosenIn, setChosenIn] = useState(index);
  if (chosenIn !== index) {
    setChosenIn(index);
    setPlayerId(undefined);
    setFrom(null);
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (pending || !from || !to) return;
        // A refused replacement keeps the dialog and both names.
        void onReplace(from, to).then((replaced) => replaced && onClose());
      }}
    >
      <Stack miw={0}>
        <Text size="sm">{t("Collections.ReplacePlayer.Desc")}</Text>
        <PlayerSearchInput
          key={index}
          isField
          takesFocus
          label={t("Collections.PlayerFrom")}
          file={database}
          value={playerId}
          setValue={setPlayerId}
          onNameChange={setFrom}
        />
        <TextInput
          label={t("Collections.PlayerTo")}
          value={to}
          onChange={(event) => setTo(event.currentTarget.value)}
        />
        <Button type="submit" {...libraryButtonProps} loading={pending} disabled={!from || !to}>
          {t("Collections.ReplacePlayer.Confirm")}
        </Button>
      </Stack>
    </form>
  );
}

/** The detail pane of a linked collection whose file is not in the Library folder. */
export function MissingCollectionDetail({
  collection,
  workspace,
  files,
  collections,
}: {
  collection: CollectionDescriptor;
  workspace: FileWorkspaceHandle;
  files: LibraryFile[];
  collections: readonly CollectionDescriptor[];
}) {
  const { t } = useTranslation();
  const linked = useLinkedCollection(collection);
  const { groups, dialogs } = useLinkedCollectionMenu(linked, collection.name);
  return (
    <Stack gap="sm" miw={0} data-linked-collection={collection.id}>
      <LibraryDetailHeader
        title={collection.name}
        type={t("Files.FileType.Game")}
        groups={linked.ready ? groups : []}
        pending={linked.pending}
      />
      <LinkedCollectionNotices
        linked={linked}
        workspace={workspace}
        files={files}
        collections={collections}
      />
      {linked.ready && (
        <Group gap="xs" wrap="wrap" miw={0}>
          <LinkedCollectionActions linked={linked} />
        </Group>
      )}
      <ArchivedDatabaseRestore linked={linked} />
      {dialogs}
    </Stack>
  );
}

/** Offered while the database a collection replaced is still kept. */
export function ArchivedDatabaseRestore({ linked }: { linked: LinkedCollectionController }) {
  const { t } = useTranslation();
  if (!linked.current.retiredDatabase) return null;
  return (
    <Button
      {...libraryButtonProps}
      variant="default"
      style={{ alignSelf: "flex-start", flexShrink: 0 }}
      disabled={linked.pending}
      onClick={() => void linked.restoreArchive()}
    >
      {t("Collections.Restore")}
    </Button>
  );
}

type CollectionMigrationProps = {
  database: SuccessDatabaseInfo;
  workspace: FileWorkspaceHandle;
  files: LibraryFile[];
  account?: AccountIdentity;
  opened: boolean;
  onClose: () => void;
  onComplete: (collection: CollectionDescriptor) => void | Promise<void>;
  /** The question is settled, also when the user declined the link. */
  onAnswered?: () => void;
};

export function CollectionMigration(props: CollectionMigrationProps) {
  return <CollectionMigrationForm key={databaseHandleKey(props.database.file)} {...props} />;
}

function CollectionMigrationForm({
  database,
  workspace,
  files,
  account,
  opened,
  onClose,
  onComplete,
  onAnswered,
}: CollectionMigrationProps) {
  const { t, i18n } = useTranslation();
  const replaceExplorerDatabase = useSetAtom(replaceExplorerDatabaseAtom);
  const setCoachLookup = useSetAtom(coachLookupAtom);
  const [source, setSource] = useState<string | null>(null);
  const [choice, setChoice] = useState<"pgn" | "database">("database");
  const [name, setName] = useState(`${database.title}-linked`);
  const [pending, setPending] = useState(false);
  const request = useRef(crypto.randomUUID());
  useEffect(() => {
    if (opened) request.current = crypto.randomUUID();
  }, [opened, database.file.id.id]);
  const flight = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const file = files.find(({ file }) => fileWorkspaceKey(file.handle) === source)?.file;
  async function migrate(decline = false) {
    if (flight.current) return;
    flight.current = true;
    setPending(true);
    try {
      const collection = await tauri.migrateLinkedCollection(
        request.current,
        workspace,
        database.file,
        file?.handle ?? null,
        decline ? "decline" : choice,
        account ?? null,
        name,
      );
      onAnswered?.();
      if (collection) {
        if (collection.database) {
          replaceExplorerDatabase({ from: database.file, to: collection.database });
        }
        // The database's Coach look-up switch now belongs to the collection (step 18, E).
        // The switches as they are now: one may have been changed during the migration.
        setCoachLookup((now) => carryLookupToCollection(now, database.filename, collection.id));
        await onComplete(collection);
      }
      if (mounted.current) onClose();
    } catch (error) {
      // Named, because another database may be on screen by then.
      notifyUnlessCancelled(database.title, error);
    } finally {
      flight.current = false;
      if (mounted.current) setPending(false);
    }
  }
  return (
    <AppModal opened={opened} onClose={onClose} pending={pending} title={t("Collections.Migrate")}>
      <Stack>
        <Text>{t("Collections.MigrationExplanation")}</Text>
        <Text>
          {t("Collections.DatabaseCount", {
            games: formatNumber(database.game_count, i18n.language),
          })}
        </Text>
        <Select
          clearable
          label={t("Collections.Source")}
          value={source}
          onChange={setSource}
          searchable
          nothingFoundMessage={t("Common.NoResults")}
          data={files.map(({ file, path }) => ({
            value: fileWorkspaceKey(file.handle),
            label: `${path} (${formatNumber(file.numGames, i18n.language)})`,
          }))}
        />
        <Select
          label={t("Collections.FutureSource")}
          value={choice}
          onChange={(value) => setChoice(value === "pgn" ? "pgn" : "database")}
          data={[
            {
              value: "database",
              label: t("Collections.DatabaseVersion"),
            },
            ...(file
              ? [
                  {
                    value: "pgn",
                    label: t("Collections.PgnVersion"),
                  },
                ]
              : []),
          ]}
        />
        {choice === "database" && (
          <TextInput
            label={t("Common.Name")}
            value={name}
            onChange={(event) => setName(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                if (pending || !name) return;
                void migrate();
              }
            }}
          />
        )}
        <Group>
          <Button
            {...libraryButtonProps}
            disabled={pending || (choice === "pgn" && !file) || !name}
            onClick={() => void migrate()}
          >
            {t("Collections.Migrate")}
          </Button>
          <Button
            styles={wrappingButton}
            variant="default"
            disabled={pending}
            onClick={() => void migrate(true)}
          >
            {t("Collections.Decline")}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
