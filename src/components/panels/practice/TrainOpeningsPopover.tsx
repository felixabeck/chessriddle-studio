import { Button, Divider, Stack, Text } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import {
  cloneElement,
  isValidElement,
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { notifications } from "@mantine/notifications";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { libraryFileMetadata, type LibraryRow } from "@/components/library/libraryData";
import { deckCountable, dueTotalLabel } from "@/components/library/useLibraryDueCounts";
import AppPopover, { FORM_POPOVER_WIDTH } from "@/components/common/AppPopover";
import {
  deckAtomFamily,
  practiceNewPerSessionAtom,
  practiceTrainMinutesAtom,
  timedRunLaunchAtom,
  timedRunWeightsAtom,
  type TimedRunChapter,
  type TimedRunWeightFile,
} from "@/state/atoms";
import { savedPreparationsAtom } from "@/state/preparationPreferences";
import { fileDeckKey, type PracticeDeckValue } from "@/state/practiceStorage";
import { currentRepertoireDocument } from "@/state/repertoireDocument";
import { cardTrainingGames, trainablePositions } from "./fileDeckSources";
import type { FilePauseState } from "@/utils/trainingPause";
import { fileNeedsWeights } from "./weighTimedRun";
import {
  collectRunCandidates,
  trainingGameChapters,
  type TimedRunChapterPositions,
} from "./runPlanner";
import type { SavedPreparation } from "@/state/savedPreparations";
import TrainMinutesControl from "./TrainMinutesControl";
import { referenceCountsSource, useReferenceResolution } from "./useReferenceResolution";

// Loaded when they are shown: they bring the search of an opponent's games with them.
const PrepareOpponentModal = lazy(() => import("./PrepareOpponentModal"));
const SavedPreparations = lazy(() => import("./SavedPreparations"));

type FileRow = Extract<LibraryRow, { kind: "file" }>;

export type TrainOpeningsDue = {
  rows: { file: FileRow; count: number | null; failed: boolean; pauseState?: FilePauseState }[];
  total: number;
  incomplete: boolean;
  discoveryPending: boolean;
  /** Each repertoire file's deck (one per file). */
  decks: ReadonlyMap<string, PracticeDeckValue>;
};

export function trainOpeningsHasEligible(
  decks: TrainOpeningsDue["decks"],
  now: Date,
  newPerSession: number,
): boolean {
  for (const [file, deck] of decks) {
    if (!deckCountable(deck)) continue;
    if (
      collectRunCandidates([{ file, game: 0, positions: deck.positions }], now, newPerSession)
        .candidates.length > 0
    )
      return true;
  }
  return false;
}

export default function TrainOpeningsPopover({
  newTabId,
  due,
  listingInFlight,
  discoveryFailed,
  trigger,
}: {
  newTabId: string;
  due: TrainOpeningsDue;
  listingInFlight: boolean;
  discoveryFailed: boolean;
  trigger: ReactNode;
}) {
  const { t } = useTranslation();
  const jotaiStore = useStore();
  const navigate = useNavigate();
  const [minutes, setMinutes] = useAtom(practiceTrainMinutesAtom);
  const newPerSession = useAtomValue(practiceNewPerSessionAtom);
  const setLaunch = useSetAtom(timedRunLaunchAtom);
  const setWeighing = useSetAtom(timedRunWeightsAtom);
  const resolution = useReferenceResolution();
  const hasSaved = useAtomValue(savedPreparationsAtom).length > 0;
  const [opened, setOpened] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const prepRef = useRef<AbortController | null>(null);

  /** A saved preparation being opened on its card; stopped by anything else started here. */
  const openRef = useRef<AbortController | null>(null);
  useEffect(() => () => openRef.current?.abort(), []);

  const abortPrep = () => {
    prepRef.current?.abort();
    prepRef.current = null;
    setPreparing(false);
  };

  const setOpen = (next: boolean) => {
    setOpened(next);
    if (!next) abortPrep();
  };

  useEffect(() => () => abortPrep(), []);

  const inFlight = listingInFlight || due.discoveryPending;
  const hasEligible = trainOpeningsHasEligible(due.decks, new Date(), newPerSession);
  const nothingDue = !inFlight && !hasEligible;
  const startDisabled = inFlight || nothingDue || preparing;
  const incomplete = due.incomplete || discoveryFailed;
  const noReference = !resolution.selectedReference;
  const referenceUnusable = !!resolution.selectedReference && !resolution.referenceDb;

  const start = async () => {
    if (startDisabled) return;
    abortPrep();
    openRef.current?.abort();
    const controller = new AbortController();
    prepRef.current = controller;
    setPreparing(true);
    try {
      // A10: every file's cards are routed to their training game, read from the file's document.
      // A file whose deck step failed, whose document cannot be read or stopped at a bound offers
      // nothing and is counted in the notice.
      const rowsByKey = new Map(due.rows.map((row) => [row.file.key, row.file]));
      const snapshotChapters: TimedRunChapter[] = [];
      const snapshotSources: TimedRunChapterPositions[] = [];
      const unweighed: TimedRunWeightFile[] = [];
      let skippedFiles = 0;
      for (const file of due.decks.keys()) {
        const row = rowsByKey.get(file);
        if (!row) continue;
        const metadata = libraryFileMetadata(row.file);
        const document = await currentRepertoireDocument(metadata.handle);
        if (controller.signal.aborted) return;
        const deck = jotaiStore.get(deckAtomFamily(fileDeckKey(file)));
        if (!deckCountable(deck) || document.status !== "ready" || !document.complete) {
          skippedFiles += 1;
          continue;
        }
        // Cards only paused chapters train are left out; a wholly paused file offers nothing.
        const positions = trainablePositions(document, deck.positions);
        if (positions.length === 0) continue;
        if (fileNeedsWeights(document, positions)) unweighed.push({ file, document });
        for (const chapter of trainingGameChapters(file, positions, cardTrainingGames(document))) {
          snapshotSources.push(chapter);
          snapshotChapters.push({ file: chapter.file, game: chapter.game, metadata });
        }
      }
      if (skippedFiles > 0) {
        notifications.show({
          color: "warning",
          message: t("Home.TrainOpenings.FilesSkipped", { count: skippedFiles }),
        });
      }
      const run = collectRunCandidates(snapshotSources, new Date(), newPerSession);
      if (run.candidates.length === 0) {
        notifications.show({ message: t("Home.DuePractice.NothingDue") });
        return;
      }
      const launchId = crypto.randomUUID();
      // A count can take minutes: the run starts in its order without it and takes it over between
      // segments (TimedRunWeights).
      if (resolution.referenceDb && unweighed.length > 0) {
        setWeighing({ launchId, files: unweighed, weights: null });
      }
      setLaunch({
        id: launchId,
        deadline: Date.now() + minutes * 60 * 1000,
        startedAt: Date.now(),
        newTabId,
        ...run,
        chapters: snapshotChapters,
      });
      setOpened(false);
    } catch (error) {
      if (!controller.signal.aborted) notifyUnlessCancelled(t("Common.Error"), error);
    } finally {
      if (prepRef.current === controller) {
        prepRef.current = null;
        setPreparing(false);
      }
    }
  };

  // The dialog outlives the popover, which closes when it opens.
  const [preparation, setPreparation] = useState<{ entry: SavedPreparation | null } | null>(null);
  const prepareOpponent = (entry: SavedPreparation | null) => {
    openRef.current?.abort();
    setOpen(false);
    setPreparation({ entry });
  };
  const openPreparation = (owner: SavedPreparation) => {
    openRef.current?.abort();
    const controller = new AbortController();
    openRef.current = controller;
    const { signal } = controller;
    import("./openSavedPreparation")
      .then(({ openSavedPreparation }) =>
        openSavedPreparation({ store: jotaiStore, navigate, owner, signal, t }),
      )
      .catch((error: unknown) => {
        if (!signal.aborted) notifyUnlessCancelled(t("Common.Error"), error);
      });
  };

  return (
    <>
      <AppPopover
        opened={opened}
        onChange={setOpen}
        position="bottom-start"
        shadow="md"
        width={FORM_POPOVER_WIDTH}
      >
        <AppPopover.Target>
          {isValidElement(trigger)
            ? cloneElement(trigger as ReactElement<{ onClick?: () => void }>, {
                onClick: () => setOpen(!opened),
              })
            : trigger}
        </AppPopover.Target>
        <AppPopover.Dropdown>
          <Stack gap="sm" data-train-openings>
            <TrainMinutesControl fullWidth value={minutes} onChange={setMinutes} />
            <Text size="sm" c="dimmed">
              {dueTotalLabel(
                t,
                due.total,
                due.rows.filter((row) => row.count !== null && row.pauseState !== "all").length,
              )}
              {incomplete && <> · {t("Home.DuePractice.Incomplete")}</>}
            </Text>
            {nothingDue && (
              <Text size="sm" c="dimmed">
                {t("Home.DuePractice.NothingDue")}
              </Text>
            )}
            {noReference && (
              <Text size="sm" c="dimmed">
                {t("Home.TrainOpenings.NoReference")}
              </Text>
            )}
            {referenceUnusable && (
              <Text size="sm" c="dimmed">
                {t("Collections.Unavailable")}
              </Text>
            )}
            <Button
              fullWidth
              loading={preparing}
              disabled={startDisabled}
              onClick={() => void start()}
            >
              {t("Home.TrainOpenings.Start")}
            </Button>
            <Divider />
            {opened && hasSaved && (
              <Suspense fallback={null}>
                <SavedPreparations
                  decks={inFlight || incomplete ? null : due.decks}
                  onContinue={prepareOpponent}
                  onOpen={openPreparation}
                />
              </Suspense>
            )}
            <Button
              fullWidth
              variant="default"
              onClick={() => prepareOpponent(null)}
              data-prepare-opponent-open
            >
              {t("Home.Prepare.Title")}
            </Button>
          </Stack>
        </AppPopover.Dropdown>
      </AppPopover>
      {preparation && (
        <Suspense fallback={null}>
          <PrepareOpponentModal
            entry={preparation.entry}
            newTabId={newTabId}
            countsSource={referenceCountsSource(resolution)}
            onClose={() => setPreparation(null)}
          />
        </Suspense>
      )}
    </>
  );
}
