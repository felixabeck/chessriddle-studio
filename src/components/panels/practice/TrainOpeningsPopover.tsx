import { Button, Stack, Text } from "@mantine/core";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import {
  cloneElement,
  isValidElement,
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
  type TimedRunChapter,
} from "@/state/atoms";
import { fileDeckKey, type PracticeDeckValue } from "@/state/practiceStorage";
import { currentRepertoireDocument } from "@/state/repertoireDocument";
import { cardTrainingGames } from "./fileDeckSources";
import { prepareTimedRunWeights, type TimedRunPrepareFile } from "./prepareTimedRun";
import {
  collectRunCandidates,
  trainingGameChapters,
  type TimedRunChapterPositions,
  type TrainingTarget,
} from "./runPlanner";
import TrainMinutesControl from "./TrainMinutesControl";
import { useReferenceResolution } from "./useReferenceResolution";

type FileRow = Extract<LibraryRow, { kind: "file" }>;

export type TrainOpeningsDue = {
  rows: { file: FileRow; count: number | null; failed: boolean }[];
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
        .length > 0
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
  const minutes = useAtomValue(practiceTrainMinutesAtom);
  const newPerSession = useAtomValue(practiceNewPerSessionAtom);
  const setLaunch = useSetAtom(timedRunLaunchAtom);
  const resolution = useReferenceResolution();
  const [opened, setOpened] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const prepRef = useRef<AbortController | null>(null);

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
    const controller = new AbortController();
    prepRef.current = controller;
    setPreparing(true);
    const errorTitle = t("Common.Error");
    try {
      // A10: every file's cards are routed to their training game, read from the file's document.
      // A file whose deck step failed, whose document cannot be read or stopped at a bound offers
      // nothing and is counted in the notice.
      const rowsByKey = new Map(due.rows.map((row) => [row.file.key, row.file]));
      const files: (TimedRunPrepareFile & { trainingGames: Map<string, TrainingTarget> })[] = [];
      const metadataOf = new Map<string, ReturnType<typeof libraryFileMetadata>>();
      let skippedFiles = 0;
      for (const [file, deck] of due.decks) {
        const row = rowsByKey.get(file);
        if (!row) continue;
        const metadata = libraryFileMetadata(row.file);
        if (!deckCountable(deck)) {
          skippedFiles += 1;
          continue;
        }
        const document = await currentRepertoireDocument(metadata.handle);
        if (controller.signal.aborted) return;
        if (document.status !== "ready" || !document.complete) {
          skippedFiles += 1;
          continue;
        }
        metadataOf.set(file, metadata);
        files.push({
          file,
          positions: deck.positions,
          document,
          trainingGames: cardTrainingGames(document),
        });
      }

      if (resolution.referenceDb) {
        const prepared = await prepareTimedRunWeights({
          files,
          referenceDb: resolution.referenceDb,
          signal: controller.signal,
          deps: {
            writeDeck: async (file, positions) => {
              await jotaiStore.set(deckAtomFamily(fileDeckKey(file)), { type: "sync", positions });
            },
          },
        });
        if (prepared.status === "aborted" || controller.signal.aborted) return;
        if (prepared.statsFailed) {
          notifyUnlessCancelled(errorTitle, prepared.statsError ?? new Error(errorTitle));
        }
      } else if (controller.signal.aborted) {
        return;
      }

      const snapshotChapters: TimedRunChapter[] = [];
      const snapshotSources: TimedRunChapterPositions[] = [];
      for (const entry of files) {
        const deck = jotaiStore.get(deckAtomFamily(fileDeckKey(entry.file)));
        // A deck whose weights could not be written is left out and counted too.
        if (!deckCountable(deck)) {
          skippedFiles += 1;
          continue;
        }
        for (const chapter of trainingGameChapters(
          entry.file,
          deck.positions,
          entry.trainingGames,
        )) {
          snapshotSources.push(chapter);
          snapshotChapters.push({
            file: chapter.file,
            game: chapter.game,
            metadata: metadataOf.get(entry.file)!,
          });
        }
      }
      if (controller.signal.aborted) return;
      if (skippedFiles > 0) {
        notifications.show({
          color: "warning",
          message: t("Home.TrainOpenings.FilesSkipped", { count: skippedFiles }),
        });
      }
      const candidates = collectRunCandidates(snapshotSources, new Date(), newPerSession);
      setLaunch({
        id: crypto.randomUUID(),
        deadline: Date.now() + minutes * 60 * 1000,
        startedAt: Date.now(),
        newTabId,
        candidates,
        chapters: snapshotChapters,
      });
      setOpened(false);
    } catch (error) {
      if (!controller.signal.aborted) notifyUnlessCancelled(errorTitle, error);
    } finally {
      if (prepRef.current === controller) {
        prepRef.current = null;
        setPreparing(false);
      }
    }
  };

  return (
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
          <TrainMinutesControl fullWidth />
          <Text size="sm" c="dimmed">
            {dueTotalLabel(t, due.total, due.rows.filter((row) => row.count !== null).length)}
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
        </Stack>
      </AppPopover.Dropdown>
    </AppPopover>
  );
}
