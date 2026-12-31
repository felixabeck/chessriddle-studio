import { Alert, Button, Group, SegmentedControl, Select, Stack } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue, useStore } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";
import { databaseDisplayName } from "@/components/databases/databaseLookup";
import { notifySkippedChapters } from "@/components/databases/notifySkippedChapters";
import { PlayerSearchInput } from "@/components/databases/PlayerSearchInput";
import { inlineFailureMessage, notifyUnlessCancelled } from "@/components/files/notifyError";
import DatabaseLoader from "@/components/panels/database/DatabaseLoader";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { fileWorkspaceAtom, practiceTrainMinutesAtom, referenceDbAtom } from "@/state/atoms";
import { preparationDefencesAtom, savedPreparationsAtom } from "@/state/preparationPreferences";
import {
  defaultPreparationSettings,
  findSavedPreparation,
  type PreparationOwner,
  type SavedPreparation,
  savedSettings,
} from "@/state/savedPreparations";
import { databaseHandleKey, type SuccessDatabaseInfo } from "@/utils/db";
import { opponentShortName } from "@/utils/opponentPreparation";
import type { PreparationColor } from "@/utils/preparationNotation";
import { quickPreparation, type QuickPreparationResult } from "@/utils/quickPreparation";
import { openSavedPreparation, preparationFailureText } from "./openSavedPreparation";
import TrainMinutesControl from "./TrainMinutesControl";
import type { ReferenceCountsSource } from "./useReferenceResolution";

type Run =
  | { status: "idle" }
  | { status: "running"; progressId: string }
  | { status: "failed"; result: QuickPreparationResult };

/**
 * From an opponent's name to a training: the database, the name, his colour, the minutes, Start.
 * With `entry` a saved preparation goes on at once. One run at a time; closing stops it. The
 * training starts in the New Tab `newTabId`.
 */
export default function PrepareOpponentModal({
  entry,
  newTabId,
  countsSource,
  onClose,
}: {
  entry: SavedPreparation | null;
  newTabId: string;
  /** Resolved by the page, so a preparation that starts at once has it. */
  countsSource: ReferenceCountsSource | null;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const store = useStore();
  const navigate = useNavigate();
  const { data: listing, error: listingError, mutate } = useDatabaseList(entry === null);
  const listingFailure =
    listing === undefined
      ? inlineFailureMessage(listingError, "database", t("Databases.LoadError.Title"))
      : undefined;
  const reference = useAtomValue(referenceDbAtom);
  const daily = useAtomValue(practiceTrainMinutesAtom);
  const saved = useAtomValue(savedPreparationsAtom);

  const databases = (listing?.databases ?? []).filter(
    (database): database is SuccessDatabaseInfo => database.type === "success",
  );
  const [chosen, setChosen] = useState<string | null>(null);
  const database =
    databases.find((item) => item.filename === chosen) ??
    databases.find(
      (item) => reference && databaseHandleKey(item.file) === databaseHandleKey(reference),
    ) ??
    databases[0];
  const [playerId, setPlayerId] = useState<number>();
  const [playerName, setPlayerName] = useState<string | null>(null);
  const [opponentColor, setOpponentColor] = useState<PreparationColor>("white");
  const owner: PreparationOwner | null =
    entry ??
    (playerName && database ? { playerName, database: database.filename, opponentColor } : null);
  const known = entry ?? (owner ? findSavedPreparation(saved, owner) : undefined);
  const [chosenMinutes, setMinutes] = useState<typeof daily>();
  const minutes = chosenMinutes ?? known?.minutes ?? daily;

  const [run, setRun] = useState<Run>({ status: "idle" });
  const controllerRef = useRef<AbortController | null>(null);
  useEffect(() => () => controllerRef.current?.abort(), []);
  // What went wrong belongs to the opponent it went wrong for.
  const ownerKey = owner && JSON.stringify([owner.playerName, owner.database, owner.opponentColor]);
  useEffect(() => {
    setRun((current) => (current.status === "failed" ? { status: "idle" } : current));
  }, [ownerKey]);
  /** The one thing the dialog does now; what it did before stops. */
  const begin = () => {
    controllerRef.current?.abort();
    controllerRef.current = new AbortController();
    return controllerRef.current;
  };

  const start = async () => {
    if (!owner) return;
    const controller = begin();
    setRun({ status: "running", progressId: "" });
    try {
      const workspace = store.get(fileWorkspaceAtom);
      const result: QuickPreparationResult = workspace
        ? await quickPreparation({
            store,
            workspace,
            owner: {
              playerName: owner.playerName,
              database: owner.database,
              opponentColor: owner.opponentColor,
            },
            settings: {
              ...(known
                ? savedSettings(known)
                : defaultPreparationSettings(store.get(preparationDefencesAtom), minutes)),
              minutes,
            },
            reference: countsSource,
            newTabId,
            signal: controller.signal,
            onSearching: (progressId) => {
              if (!controller.signal.aborted) setRun({ status: "running", progressId });
            },
          })
        : { kind: "empty-repertoire", reason: "no-workspace" };
      if (result.kind === "started") {
        if (result.partial) {
          notifications.show({
            color: "warning",
            message: t("Databases.Preparation.PartialRepertoire"),
          });
        }
        notifySkippedChapters(result.skippedChapters, t);
        if (result.onlineFailed) {
          notifications.show({
            color: "warning",
            message: t("Databases.OpeningTree.OnlineUnavailable"),
          });
        }
        onClose();
      } else if (!controller.signal.aborted) {
        setRun({ status: "failed", result });
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setRun({ status: "failed", result: { kind: "failed", error } });
    }
  };
  // A saved preparation starts by itself, once; a double mount in development starts it again
  // because its first run was stopped with the first mount.
  const startRef = useRef(start);
  startRef.current = start;
  useEffect(() => {
    if (entry) void startRef.current();
  }, [entry]);

  const open = async () => {
    if (!owner) return;
    const controller = begin();
    try {
      await openSavedPreparation({ store, navigate, owner, signal: controller.signal, t });
    } catch (error) {
      if (!controller.signal.aborted) notifyUnlessCancelled(t("Common.Error"), error);
    }
  };

  const failure =
    run.status === "failed" && owner ? preparationFailureText(run.result, owner, t) : null;
  const running = run.status === "running";
  return (
    <AppModal
      opened
      onClose={onClose}
      title={
        entry ? t("Home.Prepare.TitleFor", { name: entry.playerName }) : t("Home.Prepare.Title")
      }
    >
      <Stack gap="sm" data-prepare-opponent>
        {listingFailure && (
          <Alert color="danger" role="alert" data-prepare-listing-failure>
            <Stack gap="xs" align="flex-start">
              {listingFailure}
              <Button size="xs" variant="default" onClick={() => void mutate()}>
                {t("Common.Retry")}
              </Button>
            </Stack>
          </Alert>
        )}
        {!entry && !listingFailure && (
          <>
            <Select
              label={t("Board.Database.Players.Database")}
              data={databases.map((item) => ({
                value: item.filename,
                label: databaseDisplayName(item),
              }))}
              value={database?.filename ?? null}
              onChange={(next) => {
                setChosen(next);
                setPlayerId(undefined);
                setPlayerName(null);
              }}
              allowDeselect={false}
              disabled={running}
            />
            {database && (
              <fieldset disabled={running} style={{ all: "unset" }}>
                <PlayerSearchInput
                  key={database.filename}
                  isField
                  takesFocus
                  label={t("Board.Database.Players.SearchName")}
                  file={database.file}
                  value={playerId}
                  setValue={setPlayerId}
                  onNameChange={setPlayerName}
                />
              </fieldset>
            )}
            <SegmentedControl
              fullWidth
              aria-label={t("Home.Prepare.OpponentColor")}
              value={opponentColor}
              onChange={(next) => setOpponentColor(next as PreparationColor)}
              disabled={running}
              data={[
                { value: "white", label: t("Home.Prepare.PlaysWhite") },
                { value: "black", label: t("Home.Prepare.PlaysBlack") },
              ]}
            />
            <TrainMinutesControl
              fullWidth
              ariaLabel={t("Databases.Preparation.TrainDuration")}
              value={minutes}
              onChange={setMinutes}
              disabled={running}
            />
          </>
        )}
        {running && owner && (
          <DatabaseLoader
            progressId={run.progressId}
            label={
              run.progressId === ""
                ? t("Databases.Preparation.ReadingRepertoire")
                : t("Databases.OpeningTree.Searching", {
                    name: opponentShortName(owner.playerName),
                  })
            }
          />
        )}
        {failure && (
          <Alert color="warning" role="alert" data-prepare-failure>
            {failure}
          </Alert>
        )}
        <Group justify="flex-end" gap="xs">
          {failure && (
            <Button variant="default" onClick={() => void open()}>
              {t("Home.Prepare.Open")}
            </Button>
          )}
          <Button variant="default" onClick={onClose}>
            {t("Common.Cancel")}
          </Button>
          {!(entry && running) && (
            <Button
              loading={running}
              disabled={!owner}
              onClick={() => void start()}
              data-prepare-start
            >
              {failure ? t("Common.Retry") : t("Home.TrainOpenings.Start")}
            </Button>
          )}
        </Group>
      </Stack>
    </AppModal>
  );
}
