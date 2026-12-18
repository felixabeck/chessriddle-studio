import { libraryButtonProps, libraryDangerButtonProps } from "@/components/library/presentation";
import NewGameButton from "@/components/boards/NewGameButton";
import ExplainedAction from "@/components/library/ExplainedAction";
import { tauri } from "@/platform/tauri";
import {
  Button,
  Checkbox,
  Collapse,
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
  ArrowRight,
  Camera,
  ChevronDown,
  ChevronRight,
  FolderSymlink,
  History,
  Link2,
  Plus,
  Trash2,
} from "lucide-react";
import { useAtomValue, useSetAtom } from "jotai";
import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle, DatabaseInfo } from "@/bindings";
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
  const [historyOpen, setHistoryOpen] = useState(false);
  if (!selectedDatabase) return null;
  const root = library.root;
  const versioned = hasVersionHistory(root, selectedDatabase);
  const displayName = databaseDisplayName(selectedDatabase);

  return (
    <Stack>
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

          <div>
            {selectedDatabase.type === "success" && (
              <Button
                {...libraryButtonProps}
                onClick={() => library.openDatabase(selectedDatabase)}
                fullWidth
                variant="default"
                size="lg"
                rightSection={<ArrowRight size="1rem" />}
              >
                {t("Databases.Settings.Explore")}
              </Button>
            )}
          </div>
        </>
      )}

      {!library.selectedIsTransient && (
        <>
          {/* Everyday actions first, the database's own management next, rare tools last. */}
          {selectedDatabase.type === "success" && (
            <>
              <Divider variant="dashed" label={t("Databases.Card.Games")} />
              <Group>
                <NewGameButton
                  origin={{ kind: "databaseDraft", database: selectedDatabase.file }}
                  explanation={t("Databases.NewGame.Desc")}
                />
                {coachEnabled && (
                  <ExplainedAction explanation={t("Databases.PhotoGame.Desc")}>
                    <Button
                      {...libraryButtonProps}
                      variant="default"
                      leftSection={<Camera size="1rem" />}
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
                    rightSection={<Plus size="1rem" />}
                    onClick={() => library.addGames(selectedDatabase)}
                  >
                    {t("Databases.Settings.AddGames")}
                  </Button>
                </ExplainedAction>
                <Button
                  {...libraryButtonProps}
                  rightSection={<ArrowRight size="1rem" />}
                  variant="default"
                  loading={library.exportLoading}
                  onClick={() => library.exportPgn(selectedDatabase)}
                >
                  {t("Databases.Settings.ExportPGN")}
                </Button>
              </Group>
            </>
          )}

          <Divider variant="dashed" label={t("Databases.Settings.Manage")} />
          <Group>
            {versioned && (
              <ExplainedAction explanation={t("VersionHistory.Open.DatabaseDesc")}>
                <Button
                  {...libraryButtonProps}
                  variant="default"
                  leftSection={<History size="1rem" aria-hidden />}
                  onClick={() => setHistoryOpen(true)}
                >
                  {t("VersionHistory.Open", { defaultValue: "Version history" })}
                </Button>
              </ExplainedAction>
            )}
            {onRequestMove && (
              <ExplainedAction explanation={t("Databases.Move.Desc")}>
                <Button
                  {...libraryButtonProps}
                  variant="default"
                  leftSection={<FolderSymlink size="1rem" aria-hidden />}
                  onClick={onRequestMove}
                >
                  {t("Files.Move", { defaultValue: "Move" })}
                </Button>
              </ExplainedAction>
            )}
            {/* Always the last button of the row, at its right end. */}
            <Button
              {...libraryDangerButtonProps}
              ml="auto"
              leftSection={<Trash2 size="1rem" aria-hidden />}
              onClick={() => library.requestDelete()}
            >
              {t("Common.Delete")}
            </Button>
          </Group>

          {selectedDatabase.type === "success" && (
            <AdvancedTools
              key={databaseHandleKey(selectedDatabase.file)}
              selectedDatabase={selectedDatabase}
              reload={library.revalidateDatabases}
              onLinkCollection={onLinkCollection}
            />
          )}
          {versioned && historyOpen && (
            <VersionHistoryModal
              key={`history:${databaseHandleKey(selectedDatabase.file)}`}
              opened={historyOpen}
              onClose={() => setHistoryOpen(false)}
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

/** Rarely needed tools, folded away until asked for so they do not crowd the everyday actions. */
function AdvancedTools({
  selectedDatabase,
  reload,
  onLinkCollection,
}: {
  selectedDatabase: DatabaseInfo;
  reload: () => void;
  onLinkCollection?: () => void;
}) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  const id = useId();
  return (
    <Stack gap="xs">
      <Button
        variant="subtle"
        color="gray"
        justify="flex-start"
        style={{ alignSelf: "flex-start" }}
        leftSection={opened ? <ChevronDown size="1rem" /> : <ChevronRight size="1rem" />}
        aria-expanded={opened}
        aria-controls={id}
        onClick={() => setOpened((old) => !old)}
      >
        {t("Databases.Settings.AdvancedTools")}
      </Button>
      <Collapse in={opened} id={id}>
        <Stack>
          <PlayerMerger selectedDatabase={selectedDatabase} reload={reload} />
          <DuplicateRemover selectedDatabase={selectedDatabase} reload={reload} />
          {onLinkCollection && (
            <Stack>
              <Text fz="lg" fw="bold">
                {t("Collections.Migrate")}
              </Text>
              <Text fz="sm">{t("Collections.Migrate.Desc")}</Text>
              <Button
                {...libraryButtonProps}
                variant="default"
                style={{ alignSelf: "flex-start" }}
                leftSection={<Link2 size="1rem" aria-hidden />}
                onClick={onLinkCollection}
              >
                {t("Collections.Migrate")}
              </Button>
            </Stack>
          )}
        </Stack>
      </Collapse>
    </Stack>
  );
}

function PlayerMerger({
  selectedDatabase,
  reload,
}: {
  selectedDatabase: DatabaseInfo;
  reload: () => void;
}) {
  const { t } = useTranslation();

  const [player1, setPlayer1] = useState<number | undefined>(undefined);
  const [player2, setPlayer2] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(false);

  async function mergePlayers() {
    if (player1 === undefined || player2 === undefined) {
      return;
    }
    const file = selectedDatabase.file;
    setLoading(true);
    try {
      await tauri.mergePlayers(file, player1, player2);
      reload();
      setPlayer1(undefined);
      setPlayer2(undefined);
    } catch (error) {
      notifyUnlessCancelled(t("Common.Error"), error);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Stack>
      <Text fz="lg" fw="bold">
        {t("Databases.Settings.MergePlayers")}
      </Text>
      <Text fz="sm">{t("Databases.Settings.MergePlayers.Desc")}</Text>
      <Group grow>
        <PlayerSearchInput
          label={t("Databases.Player.One")}
          file={selectedDatabase.file}
          value={player1}
          setValue={setPlayer1}
        />
        <Button
          {...libraryButtonProps}
          loading={loading}
          onClick={mergePlayers}
          disabled={player1 === undefined || player2 === undefined}
          rightSection={<ArrowRight size="1rem" />}
        >
          {t("Databases.Settings.Merge")}
        </Button>
        <PlayerSearchInput
          label={t("Databases.Player.Two")}
          file={selectedDatabase.file}
          value={player2}
          setValue={setPlayer2}
        />
      </Group>
    </Stack>
  );
}

function DuplicateRemover({
  selectedDatabase,
  reload,
}: {
  selectedDatabase: DatabaseInfo;
  reload: () => void;
}) {
  const { t } = useTranslation();

  const [loading, setLoading] = useState(false);
  function runCleanup(action: (file: DatabaseHandle) => Promise<unknown>) {
    setLoading(true);
    void action(selectedDatabase.file)
      .then(() => {
        setLoading(false);
        reload();
      })
      .catch((error) => {
        setLoading(false);
        reload();
        notifyUnlessCancelled(t("Common.Error"), error);
      });
  }

  return (
    <Stack>
      <Text fz="lg" fw="bold">
        {t("Databases.Settings.BatchDelete")}
      </Text>
      <Text fz="sm">{t("Databases.Settings.BatchDelete.Desc")}</Text>
      <Group>
        <Button
          {...libraryDangerButtonProps}
          loading={loading}
          onClick={() => runCleanup(tauri.deleteDuplicatedGames)}
        >
          {t("Databases.Settings.RemoveDup")}
        </Button>

        <Button
          {...libraryDangerButtonProps}
          loading={loading}
          onClick={() => runCleanup(tauri.deleteEmptyGames)}
        >
          {t("Databases.Settings.RemoveEmpty")}
        </Button>
      </Group>
    </Stack>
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
