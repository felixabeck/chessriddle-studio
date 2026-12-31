import { libraryButtonProps, libraryDangerButtonProps } from "@/components/library/presentation";
import NewGameButton from "@/components/boards/NewGameButton";
import ExplainedAction from "@/components/library/ExplainedAction";
import {
  GameCleanupConfirm,
  gameCleanupActions,
  type GameCleanup,
} from "@/components/library/gameCleanup";
import {
  LibraryDetailHeader,
  MENU_ICON_SIZE,
  type LibraryMenuAction,
  type LibraryMenuGroup,
} from "@/components/library/LibraryDetailHeader";
import AppModal from "@/components/common/AppModal";
import { tauri } from "@/platform/tauri";
import {
  Button,
  Checkbox,
  Divider,
  Group,
  Loader,
  Stack,
  Text,
  Textarea,
  TextInput,
  Tooltip,
} from "@mantine/core";
import { useDebouncedValue, useToggle } from "@mantine/hooks";
import {
  Camera,
  Database,
  FileOutput,
  FilePlus,
  FolderSymlink,
  History,
  Link2,
  Trash2,
  UserPen,
} from "lucide-react";
import { useAtomValue, useSetAtom } from "jotai";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { openPhotoGameDialogAtom } from "@/state/photoGame";
import { databaseHandleKey, type SuccessDatabaseInfo } from "@/utils/db";
import { databaseDisplayName } from "./databaseLookup";
import { formatNumber } from "@/utils/format";
import { PlayerSearchInput } from "./PlayerSearchInput";
import { InstalledDatabaseCredit } from "./DatabaseCredit";
import VersionHistoryModal from "@/components/library/VersionHistoryModal";
import { databaseCopyDestination, hasVersionHistory } from "./databaseVersionHistory";

import { useLookupSwitch } from "@/components/coach/LookupsCard";
import { isLookupOn, lookupSourceOf, MAX_LOOKUP_OFF } from "@/state/coachLookup";
import type { DatabaseLibrary } from "./useDatabaseLibrary";

/**
 * Whether the Coach may look this database up (step 18, E), the same switch as on the Coach
 * page's Look-ups card. It is independent of the Game sources that decide the player's own games.
 */
export function CoachLookupCheckbox({
  database,
}: {
  database: { filename: string; collection?: { id: string } | null };
}) {
  const { t } = useTranslation();
  const { preference, toggle, full } = useLookupSwitch();
  const source = lookupSourceOf(database);
  return (
    <Stack gap={2}>
      <Checkbox
        label={t("Databases.Settings.CoachLookup")}
        description={
          preference.unreadable
            ? t("Coach.Lookups.Unreadable")
            : t("Databases.Settings.CoachLookupDesc")
        }
        checked={isLookupOn(preference, source)}
        disabled={preference.unreadable === true}
        onChange={(event) => toggle(source, event.currentTarget.checked)}
        data-testid="database-coach-lookup"
      />
      {full && (
        <Text size="xs" c="danger">
          {t("Coach.Lookups.Full", { max: MAX_LOOKUP_OFF })}
        </Text>
      )}
    </Stack>
  );
}

export function DatabaseLibraryDetail({
  library,
  onRequestMove,
  onLinkCollection,
}: {
  library: DatabaseLibrary;
  /** Moves the selected database to another folder of the Databases tree. */
  onRequestMove?: () => void;
  /** Opens the dialog that links this database to a PGN file; absent where linking is unavailable. */
  onLinkCollection?: () => void;
}) {
  const { t } = useTranslation();
  const { selectedDatabase } = library;
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const openPhotoGameDialog = useSetAtom(openPhotoGameDialogAtom);
  const [dialog, setDialog] = useState<"history" | "merge" | GameCleanup | null>(null);
  if (!selectedDatabase) return null;
  const root = library.root;
  const versioned = hasVersionHistory(root, selectedDatabase);
  const displayName = databaseDisplayName(selectedDatabase);

  const succeeded = selectedDatabase.type === "success";
  const actions = (entries: (LibraryMenuAction | false | undefined)[]) =>
    entries.filter((entry): entry is LibraryMenuAction => Boolean(entry));
  const groups: LibraryMenuGroup[] = [
    {
      key: "database",
      label: t("Board.Tabs.Database"),
      actions: actions([
        succeeded && {
          key: "export",
          label: t("Databases.Settings.ExportPGN"),
          icon: <FileOutput size={MENU_ICON_SIZE} aria-hidden />,
          disabled: library.exportLoading,
          onClick: () => library.exportPgn(selectedDatabase),
        },
        onRequestMove && {
          key: "move",
          label: t("Files.Move", { defaultValue: "Move" }),
          explanation: t("Databases.Move.Desc"),
          icon: <FolderSymlink size={MENU_ICON_SIZE} aria-hidden />,
          opensDialog: true,
          onClick: onRequestMove,
        },
        versioned && {
          key: "history",
          label: t("VersionHistory.Open", { defaultValue: "Version history" }),
          explanation: t("VersionHistory.Open.DatabaseDesc"),
          icon: <History size={MENU_ICON_SIZE} aria-hidden />,
          opensDialog: true,
          onClick: () => setDialog("history"),
        },
        succeeded &&
          onLinkCollection && {
            key: "link",
            label: t("Collections.Migrate"),
            explanation: t("Collections.Migrate.Desc"),
            icon: <Link2 size={MENU_ICON_SIZE} aria-hidden />,
            opensDialog: true,
            onClick: onLinkCollection,
          },
      ]),
    },
    {
      key: "cleanup",
      label: t("Library.Actions.CleanUp"),
      actions: succeeded
        ? [
            {
              key: "merge",
              label: t("Databases.Settings.MergePlayers"),
              icon: <UserPen size={MENU_ICON_SIZE} aria-hidden />,
              opensDialog: true,
              onClick: () => setDialog("merge"),
            },
            ...gameCleanupActions({
              t,
              onDuplicates: () => setDialog("duplicates"),
              onEmpty: () => setDialog("empty"),
            }),
          ]
        : [],
    },
    {
      key: "delete",
      // An unreadable database shows its Delete under the error instead.
      actions: actions([
        succeeded && {
          key: "delete",
          label: t("Common.Delete"),
          icon: <Trash2 size={MENU_ICON_SIZE} aria-hidden />,
          opensDialog: true,
          onClick: () => library.requestDelete(),
        },
      ]),
    },
  ].filter((group) => group.actions.length > 0);

  async function removeEmptyGames(file: DatabaseHandle) {
    try {
      await tauri.deleteEmptyGames(file);
    } catch (error) {
      notifyUnlessCancelled(t("Common.Error"), error);
    } finally {
      // A failed cleanup may have removed some games.
      void library.revalidateDatabases();
    }
  }

  return (
    <Stack>
      <LibraryDetailHeader
        title={displayName}
        type={t("Library.GamesDatabase")}
        meta={
          selectedDatabase.type === "success" &&
          t("Files.GameCountSuffix", {
            count: selectedDatabase.game_count,
            number: formatNumber(selectedDatabase.game_count),
          })
        }
        groups={library.selectedIsTransient ? [] : groups}
        pending={library.exportLoading}
      />
      {succeeded && (
        <Group gap="xs" wrap="wrap" miw={0}>
          <Button
            {...libraryButtonProps}
            leftSection={<Database size="1rem" aria-hidden />}
            onClick={() => library.openDatabase(selectedDatabase)}
          >
            {t("Databases.OpenDatabase")}
          </Button>
          <NewGameButton
            origin={{ kind: "databaseDraft", database: selectedDatabase.file }}
            explanation={t("Databases.NewGame.Desc")}
          />
          {coachEnabled && (
            <ExplainedAction explanation={t("Databases.PhotoGame.Desc")}>
              <Button
                {...libraryButtonProps}
                variant="default"
                leftSection={<Camera size="1rem" aria-hidden />}
                onClick={() =>
                  openPhotoGameDialog({
                    origin: { kind: "databaseDraft", database: selectedDatabase.file },
                  })
                }
              >
                {t("Import.PhotoGame")}
              </Button>
            </ExplainedAction>
          )}
          <ExplainedAction explanation={t("Databases.Settings.AddGames.Desc")}>
            <Button
              {...libraryButtonProps}
              variant="default"
              leftSection={<FilePlus size="1rem" aria-hidden />}
              onClick={() => library.addGames(selectedDatabase)}
            >
              {t("Databases.Settings.AddGames")}
            </Button>
          </ExplainedAction>
        </Group>
      )}
      {selectedDatabase.type === "error" ? (
        selectedDatabase.transient ? (
          <>
            <Text fz="lg" fw="bold" className="wrap-anywhere">
              {selectedDatabase.transient === "upgrading"
                ? t("Databases.Upgrading.Label")
                : t("Databases.Busy.Label")}
            </Text>
            <Text className="wrap-anywhere">{selectedDatabase.error}</Text>
          </>
        ) : selectedDatabase.upgradeFailed ? (
          <>
            <Text fz="lg" fw="bold" className="wrap-anywhere">
              {t("Databases.UpgradeFailed.Description")}
            </Text>
            <Text className="wrap-anywhere">{selectedDatabase.error}</Text>
          </>
        ) : selectedDatabase.databaseAdmission === true ? (
          <>
            <Text fz="lg" fw="bold">
              {t("Databases.LoadError.Admission")}
            </Text>
            <Text>{t("Databases.LoadError.AdmissionRecovery")}</Text>
          </>
        ) : (
          <>
            <Text fz="lg" fw="bold">
              {t("Databases.LoadError.Title")}
            </Text>

            <Text>
              <Text td="underline" span>
                {t("Common.Reason")}:
              </Text>
              {` ${selectedDatabase.error}`}
            </Text>

            <Text>{t("Databases.LoadError.Description")}</Text>
          </>
        )
      ) : (
        <>
          <Divider variant="dashed" label={t("Common.GeneralSettings")} />
          <GeneralSettings
            key={databaseHandleKey(selectedDatabase.file)}
            selectedDatabase={selectedDatabase}
            mutate={library.revalidateDatabases}
          />
          <Checkbox
            label={t("Databases.Settings.ReferenceDatabase")}
            checked={library.isReference}
            onChange={() => {
              library.changeReferenceDatabase(selectedDatabase.file);
            }}
          />
          {coachEnabled && <CoachLookupCheckbox database={selectedDatabase} />}
          <IndexInput
            indexed={selectedDatabase.indexed}
            file={selectedDatabase.file}
            reload={library.revalidateDatabases}
          />

          <Divider variant="dashed" label={t("Common.Data")} />
          <Group grow>
            <Stack gap={0} justify="center" ta="center">
              <Text size="xs" tt="uppercase" fw={700} c="dimmed" className="wrap-anywhere">
                {t("Databases.Card.Games")}
              </Text>
              <Text fw={700} size="lg">
                {formatNumber(selectedDatabase.game_count)}
              </Text>
            </Stack>
            <Stack gap={0} justify="center" ta="center">
              <Text size="xs" tt="uppercase" fw={700} c="dimmed" className="wrap-anywhere">
                {t("Databases.Card.Players")}
              </Text>
              <Text fw={700} size="lg">
                {formatNumber(selectedDatabase.player_count - 1)}
              </Text>
            </Stack>
            <Stack gap={0} justify="center" ta="center">
              <Text size="xs" tt="uppercase" fw={700} c="dimmed" className="wrap-anywhere">
                {t("Databases.Settings.Events")}
              </Text>
              <Text fw={700} size="lg">
                {formatNumber(selectedDatabase.event_count - 1)}
              </Text>
            </Stack>
          </Group>
          <InstalledDatabaseCredit database={selectedDatabase} />
        </>
      )}

      {!library.selectedIsTransient && (
        <>
          {/* A database that cannot be used is mostly waiting to be deleted. */}
          {!succeeded && (
            <Button
              {...libraryDangerButtonProps}
              style={{ alignSelf: "flex-start" }}
              leftSection={<Trash2 size="1rem" aria-hidden />}
              onClick={() => library.requestDelete()}
            >
              {t("Common.Delete")}
            </Button>
          )}
          {versioned && dialog === "history" && (
            <VersionHistoryModal
              key={`history:${databaseHandleKey(selectedDatabase.file)}`}
              opened
              onClose={() => setDialog(null)}
              source={{ kind: "database", file: selectedDatabase.file }}
              name={displayName}
              copyDestination={(version) =>
                databaseCopyDestination(root, selectedDatabase, displayName, version, t)
              }
              onChanged={async () => {
                await library.revalidateDatabases();
              }}
            />
          )}
          {succeeded && (
            <>
              <GameCleanupConfirm
                kind={dialog === "empty" || dialog === "duplicates" ? dialog : null}
                name={displayName}
                onClose={() => setDialog(null)}
                onConfirm={async (kind) => {
                  // Not awaited: the dialog closes and the Library row shows the running removal.
                  if (kind === "duplicates") library.removeDuplicates(selectedDatabase);
                  else await removeEmptyGames(selectedDatabase.file);
                }}
              />
              <MergePlayersDialog
                key={databaseHandleKey(selectedDatabase.file)}
                opened={dialog === "merge"}
                onClose={() => setDialog(null)}
                file={selectedDatabase.file}
                reload={library.revalidateDatabases}
              />
            </>
          )}
        </>
      )}
    </Stack>
  );
}

function GeneralSettings({
  selectedDatabase,
  mutate,
}: {
  selectedDatabase: SuccessDatabaseInfo;
  mutate: () => void;
}) {
  const { t } = useTranslation();

  // An un-persisted user draft wins over concurrent external metadata for that
  // field only; a null draft is clean and always follows props.
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [descriptionDraft, setDescriptionDraft] = useState<string | null>(null);
  const title = titleDraft ?? selectedDatabase.title;
  const description = descriptionDraft ?? selectedDatabase.description;

  const [debouncedTitleDraft] = useDebouncedValue(titleDraft, 300);
  const [debouncedDescriptionDraft] = useDebouncedValue(descriptionDraft, 300);

  useEffect(() => {
    if (titleDraft !== null && titleDraft === selectedDatabase.title) {
      setTitleDraft(null);
    }
  }, [titleDraft, selectedDatabase.title]);

  useEffect(() => {
    if (descriptionDraft !== null && descriptionDraft === selectedDatabase.description) {
      setDescriptionDraft(null);
    }
  }, [descriptionDraft, selectedDatabase.description]);

  useEffect(() => {
    const titleSettled = debouncedTitleDraft === titleDraft;
    const descriptionSettled = debouncedDescriptionDraft === descriptionDraft;
    if (!titleSettled || !descriptionSettled) return;
    if (debouncedTitleDraft === null && debouncedDescriptionDraft === null) return;
    const nextTitle = debouncedTitleDraft ?? selectedDatabase.title;
    const nextDescription = debouncedDescriptionDraft ?? selectedDatabase.description;
    if (
      nextTitle === "" ||
      (nextTitle === selectedDatabase.title && nextDescription === selectedDatabase.description)
    ) {
      return;
    }
    tauri
      .editDbInfo(selectedDatabase.file, nextTitle, nextDescription)
      .then(() => mutate())
      .catch((error) => notifyUnlessCancelled(t("Common.Error"), error));
  }, [
    titleDraft,
    descriptionDraft,
    debouncedTitleDraft,
    debouncedDescriptionDraft,
    mutate,
    selectedDatabase.file,
    selectedDatabase.title,
    selectedDatabase.description,
    t,
  ]);

  return (
    <>
      <TextInput
        label={t("Common.Name")}
        value={title}
        onChange={(e) => setTitleDraft(e.currentTarget.value)}
        error={title === "" && t("Common.RequireName")}
      />
      <Textarea
        label={t("Common.Description")}
        value={description}
        onChange={(e) => setDescriptionDraft(e.currentTarget.value)}
      />
    </>
  );
}

/** Replaces one player of the database with another, for a player entered under two names. */
function MergePlayersDialog({
  opened,
  onClose,
  file,
  reload,
}: {
  opened: boolean;
  onClose: () => void;
  file: DatabaseHandle;
  reload: () => void;
}) {
  const { t } = useTranslation();
  const [player1, setPlayer1] = useState<number | undefined>(undefined);
  const [player2, setPlayer2] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  async function mergePlayers() {
    if (player1 === undefined || player2 === undefined) return;
    setLoading(true);
    try {
      await tauri.mergePlayers(file, player1, player2);
      reload();
      setPlayer1(undefined);
      setPlayer2(undefined);
      onClose();
    } catch (error) {
      notifyUnlessCancelled(t("Common.Error"), error);
    } finally {
      setLoading(false);
    }
  }

  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      pending={loading}
      title={t("Databases.Settings.MergePlayers")}
    >
      <Stack miw={0}>
        <Text size="sm">{t("Databases.Settings.MergePlayers.Desc")}</Text>
        <PlayerSearchInput
          isField
          takesFocus
          label={t("Databases.Player.One")}
          file={file}
          value={player1}
          setValue={setPlayer1}
        />
        <PlayerSearchInput
          isField
          label={t("Databases.Player.Two")}
          file={file}
          value={player2}
          setValue={setPlayer2}
        />
        <Button
          {...libraryButtonProps}
          loading={loading}
          onClick={() => void mergePlayers()}
          disabled={player1 === undefined || player2 === undefined}
        >
          {t("Databases.Settings.Merge")}
        </Button>
      </Stack>
    </AppModal>
  );
}

function IndexInput({
  indexed,
  file,
  reload,
}: {
  indexed: boolean;
  file: DatabaseHandle;
  reload: () => Promise<unknown>;
}) {
  const { t } = useTranslation();

  const [loading, setLoading] = useToggle();
  return (
    <Group>
      <Tooltip label={t("Databases.Settings.Indexed.Desc")}>
        <Checkbox
          label={t("Databases.Settings.Indexed")}
          disabled={loading}
          checked={indexed}
          onChange={(e) => {
            setLoading(true);
            const fn = e.currentTarget.checked ? tauri.createIndexes : tauri.deleteIndexes;
            void fn(file)
              .then(() => reload())
              .catch((error) => notifyUnlessCancelled(t("Common.Error"), error))
              .finally(() => setLoading(false));
          }}
        />
      </Tooltip>
      {loading && <Loader size="sm" />}
    </Group>
  );
}
