import { Button, Divider, Select, Stack, Text } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useStore } from "jotai";
import {
  cloneElement,
  isValidElement,
  lazy,
  Suspense,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import {
  libraryFileMetadata,
  type LibraryRow,
  type RepertoireFolder,
} from "@/components/library/libraryData";
import {
  deckCountable,
  dueRepertoireCount,
  dueTotalLabel,
} from "@/components/library/useLibraryDueCounts";
import AppPopover, { FORM_POPOVER_WIDTH } from "@/components/common/AppPopover";
import { practiceNewPerSessionAtom, practiceTrainMinutesAtom } from "@/state/atoms";
import { savedPreparationsAtom } from "@/state/preparationPreferences";
import type { PracticeDeckValue } from "@/state/practiceStorage";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import { getStats } from "@/components/files/opening";
import type { FilePauseState } from "@/utils/trainingPause";
import {
  ALL_OPENINGS,
  isFolderScope,
  openingsScopeData,
  openingsScopeFiles,
} from "./openingsScope";
import { collectRunCandidates } from "./runPlanner";
import { ALL_CHAPTERS, chapterCards, chapterScopeData } from "./trainingScope";
import type { TrainOpeningsLaunch } from "./startOpeningsRun";
import { useOpeningsRun } from "./useOpeningsRun";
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
  /** Each repertoire file's document as read, for the chapters a run can be limited to. */
  documents: ReadonlyMap<string, RepertoireDocument | null>;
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
  launch,
  due,
  folders,
  listingInFlight,
  discoveryFailed,
  trigger,
}: {
  launch: TrainOpeningsLaunch;
  due: TrainOpeningsDue;
  /** The Library's folders of repertoires, each offered as what to train. */
  folders: readonly RepertoireFolder[];
  listingInFlight: boolean;
  discoveryFailed: boolean;
  trigger: ReactNode;
}) {
  const { t } = useTranslation();
  const jotaiStore = useStore();
  const navigate = useNavigate();
  const [minutes, setMinutes] = useAtom(practiceTrainMinutesAtom);
  const newPerSession = useAtomValue(practiceNewPerSessionAtom);
  const run = useOpeningsRun(launch);
  const resolution = useReferenceResolution();
  const hasSaved = useAtomValue(savedPreparationsAtom).length > 0;
  const [opened, setOpened] = useState(false);
  const [scope, setScope] = useState(ALL_OPENINGS);
  const [chapterChoice, setChapterChoice] = useState(ALL_CHAPTERS);

  /** A saved preparation being opened on its card; stopped by anything else started here. */
  const openRef = useRef<AbortController | null>(null);
  useEffect(() => () => openRef.current?.abort(), []);

  const setOpen = (next: boolean) => {
    setOpened(next);
    if (!next) run.cancel();
  };

  // A wholly paused repertoire has nothing to train here, so it is not offered.
  const scopeFiles = due.rows
    .filter((row) => row.pauseState !== "all")
    .map(({ file }) => ({ key: file.key, name: file.name }));
  const scopeKeys = openingsScopeFiles(scope, scopeFiles, folders);
  const scopedRows = scopeKeys ? due.rows.filter((row) => scopeKeys.has(row.file.key)) : due.rows;
  const scopedDecks = scopeKeys
    ? new Map([...due.decks].filter(([file]) => scopeKeys.has(file)))
    : due.decks;
  const scopedTotal = scopedRows.reduce((sum, row) => sum + (row.count ?? 0), 0);

  // One repertoire, picked or the only one, can be narrowed to a section or a chapter of it. A
  // choice whose chapter was edited or moved meanwhile falls back to all of them.
  const onlyKey = scopeFiles.length === 1 ? scopeFiles[0].key : undefined;
  const pickedKey = scopeKeys && !isFolderScope(scope) ? [...scopeKeys][0] : onlyKey;
  const document = pickedKey === undefined ? undefined : due.documents.get(pickedKey);
  const chapterData = useMemo(
    () =>
      document?.status === "ready" && document.complete ? chapterScopeData(t, document) : null,
    [document, t],
  );
  const chapterScope = chapterData?.scopes.get(chapterChoice);
  const picked = useMemo(
    () => (chapterScope ? chapterCards(chapterScope) : undefined),
    [chapterScope],
  );
  const pickedDeck = pickedKey === undefined ? undefined : scopedDecks.get(pickedKey);
  const pickedPositions = useMemo(
    () =>
      picked &&
      document?.status === "ready" &&
      pickedKey !== undefined &&
      pickedDeck &&
      deckCountable(pickedDeck)
        ? (picked(pickedKey, document, pickedDeck.positions) ?? []).flatMap(
            (part) => part.positions,
          )
        : null,
    [document, picked, pickedDeck, pickedKey],
  );

  const inFlight = listingInFlight || due.discoveryPending;
  // A picked part goes on after its due and new cards, so any card of it is enough.
  const hasEligible = pickedPositions
    ? pickedPositions.length > 0
    : trainOpeningsHasEligible(scopedDecks, new Date(), newPerSession);
  const nothingDue = !inFlight && !hasEligible;
  const startDisabled = inFlight || nothingDue || run.preparing;
  const incomplete = due.incomplete || discoveryFailed;
  // A folder leaves out files the Library could not read, so a failed listing may cut it short.
  const scopeIncomplete = scopeKeys
    ? scopedRows.some((row) => row.count === null) || (isFolderScope(scope) && discoveryFailed)
    : incomplete;
  const noReference = !resolution.selectedReference;
  const referenceUnusable = !!resolution.selectedReference && !resolution.referenceDb;

  const start = () => {
    if (startDisabled) return;
    openRef.current?.abort();
    const files = due.rows
      .filter(({ file }) => (picked ? file.key === pickedKey : scopedDecks.has(file.key)))
      .map(({ file }) => ({
        key: file.key,
        metadata: libraryFileMetadata(file.file),
        ...(picked ? { picked } : {}),
      }));
    void run.start(files, { onLaunched: () => setOpened(false) });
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
            {scopeFiles.length > 1 && (
              <Select
                size="sm"
                aria-label={t("Home.TrainOpenings.Scope")}
                data={openingsScopeData(t, scopeFiles, folders)}
                value={scopeKeys ? scope : ALL_OPENINGS}
                onChange={(next) => {
                  if (next === null) return;
                  setScope(next);
                  setChapterChoice(ALL_CHAPTERS);
                }}
                allowDeselect={false}
                disabled={run.preparing}
                // Inside the popover's own layer: a click on an option must not close it.
                comboboxProps={{ withinPortal: false }}
              />
            )}
            {chapterData && (
              <Select
                size="sm"
                aria-label={t("Repertoire.View.Games")}
                data={chapterData.data}
                value={chapterScope ? chapterChoice : ALL_CHAPTERS}
                onChange={(next) => next !== null && setChapterChoice(next)}
                allowDeselect={false}
                disabled={run.preparing}
                comboboxProps={{ withinPortal: false }}
                data-train-chapter
              />
            )}
            <TrainMinutesControl fullWidth value={minutes} onChange={setMinutes} />
            <Text size="sm" c="dimmed">
              {pickedPositions
                ? t("Home.DuePractice.Positions", { count: getStats(pickedPositions).due })
                : dueTotalLabel(t, scopedTotal, dueRepertoireCount(scopedRows))}
              {scopeIncomplete && <> · {t("Home.DuePractice.Incomplete")}</>}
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
            <Button fullWidth loading={run.preparing} disabled={startDisabled} onClick={start}>
              {t("Home.TrainOpenings.Start")}
            </Button>
            {launch.kind === "inNewTab" && <Divider />}
            {launch.kind === "inNewTab" && opened && hasSaved && (
              <Suspense fallback={null}>
                <SavedPreparations
                  decks={inFlight || incomplete ? null : due.decks}
                  onContinue={prepareOpponent}
                  onOpen={openPreparation}
                />
              </Suspense>
            )}
            {launch.kind === "inNewTab" && (
              <Button
                fullWidth
                variant="default"
                onClick={() => prepareOpponent(null)}
                data-prepare-opponent-open
              >
                {t("Home.Prepare.Title")}
              </Button>
            )}
          </Stack>
        </AppPopover.Dropdown>
      </AppPopover>
      {preparation && launch.kind === "inNewTab" && (
        <Suspense fallback={null}>
          <PrepareOpponentModal
            entry={preparation.entry}
            newTabId={launch.newTabId}
            countsSource={referenceCountsSource(resolution)}
            onClose={() => setPreparation(null)}
          />
        </Suspense>
      )}
    </>
  );
}
