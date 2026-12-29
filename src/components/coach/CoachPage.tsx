import { Alert, Group, SegmentedControl, Stack, Tabs, Text, Title } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom, useStore as useJotaiStore } from "jotai";
import { AlertCircle } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import type { NotebookError } from "@/bindings";
import { Emoji } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import { useTabCommands } from "@/components/tabs/TabCommands";
import { notebookErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { type CoachNotebookKind, coachRouteSearch, type CoachSection, Route } from "@/routes/coach";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { gameNoteImportOpenAtom } from "@/state/gameNoteImport";
import { noteImportOpenAtom } from "@/state/noteImport";
import { trackingSheetImportOpenAtom } from "@/state/trackingSheetImport";
import { usePageContextProvider } from "@/state/pageContext";
import {
  backgroundReviewPausedAtom,
  backgroundReviewResumeAtom,
  backgroundReviewSettingsAtom,
  backgroundReviewStateAtom,
  backgroundReviewTriggerAtom,
  ownGamesIdentityAtom,
  sessionsAtom,
} from "@/state/atoms";
import {
  type LoadedGameSources,
  loadGameSources,
  readyGameSourceDatabase,
  resolveGameSourceCatalog,
} from "@/utils/coach/gameSources";
import { playersIdentity } from "@/utils/coach/gameIdentity";
import { buildInsightsWindowQuery, computeCoachInsights } from "@/utils/coach/insights";
import {
  computeReviewOffers,
  type TrainingReviewOffer,
  type TrainingReviewOffers,
} from "@/utils/coach/trainingReview";
import { type CalendarDate, lastEndedMonth, lastEndedWeek } from "@/utils/coach/week";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import classes from "./CoachPage.module.css";
import { formatCoachPageContext } from "./coachPageContext";
import {
  coachGamesViewAtom,
  coachInsightsFiltersAtom,
  coachInsightsSnapshotAtom,
  coachNotebookKindAtom,
  coachNotebookRevisionAtom,
  coachNotebookShowArchivedAtom,
  coachNotebookSnapshotAtom,
  coachProfileViewAtom,
  coachSectionAtom,
  coachTrainingSnapshotAtom,
  coachTrainingViewAtom,
  isCoachProfileViewShown,
  coachTrainingWeekOffsetAtom,
} from "./coachPageState";
import { CoachIntroCard } from "./CoachIntroCard";
import { CoachPinnedRow } from "./CoachPinnedRow";
import { CoachTabs } from "./CoachTabs";
import { InsightsCard } from "./InsightsCard";
import { LookupsCard } from "./LookupsCard";
import { WriteAccessCard } from "./WriteAccessCard";
import { fetchValidReviewedWindow } from "@/utils/coach/reviewedWindow";
import { NotebookSection } from "./NotebookSection";
import { ReviewedGamesCard, type ReviewedGameListItem } from "./ReviewedGamesCard";
import { RepertoireCheckLine } from "./RepertoireCheckLine";
import { isReviewProblem, ReviewStatusCard } from "./ReviewStatusCard";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { GameNoteImportDialog } from "./GameNoteImportDialog";
import { TrackingSheetImportDialog } from "./TrackingSheetImportDialog";
import { NoteImportDialog } from "./NoteImportDialog";
import { TrainingReviewDialog, type TrainingReviewDialogTarget } from "./TrainingReviewDialog";
import {
  IDLE_SKIPPING_OFFERS,
  type SkippingOfferState,
  TrainingReviewOfferList,
} from "./TrainingReviewOfferList";
import { ProfileSection } from "./ProfileSection";
import { TrainingSection } from "./TrainingSection";
import { useLocalToday } from "./useLocalToday";
import { useOpenReviewedGame } from "./useOpenReviewedGame";
import { YourGamesCard } from "./YourGamesCard";
import { OwnGamesStartCard } from "./OwnGamesStartCard";
import { isOwnGamesSetupMissing } from "./ownGamesSetup";

const RECENT_GAMES_HALF_COUNT = 25; // Count(25) -> up to 50 newest reviewed games (O9)

/** Whether "My games" shows its tab bar: the stylesheet hides it where every card fits beside it. */
function isGamesTabBarShown(page: HTMLElement | null): boolean {
  const row = page?.querySelector('[data-coach-pinned="tabs"]');
  return row ? getComputedStyle(row).display !== "none" : false;
}

export default function CoachPage({ today: todayProp }: { today?: CalendarDate } = {}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const today = useLocalToday(todayProp);
  const { section: urlSection, kind: urlKind, view: urlView } = Route.useSearch();
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const notebookRevision = useAtomValue(coachNotebookRevisionAtom);
  const [rememberedSection, setRememberedSection] = useAtom(coachSectionAtom);
  const [rememberedKind, setRememberedKind] = useAtom(coachNotebookKindAtom);
  const [rememberedTrainingView, setRememberedTrainingView] = useAtom(coachTrainingViewAtom);
  // Step 21: the Coach's notes live on the Profile section. A link that still names them lands
  // there on their tab; a remembered kind that names them opens the Notebook on Principles.
  const coachNotesLink = urlKind === "coachNote";
  const activeSection: CoachSection = coachNotesLink
    ? "profile"
    : (urlSection ?? rememberedSection);
  const effectiveUrlKind = coachNotesLink ? undefined : urlKind;
  const effectiveRememberedKind = rememberedKind === "coachNote" ? "principle" : rememberedKind;
  const activeNotebookKind = effectiveUrlKind ?? effectiveRememberedKind;
  const activeTrainingView = urlView ?? rememberedTrainingView;
  const [rememberedProfileView, setRememberedProfileView] = useAtom(coachProfileViewAtom);
  const wantedProfileView = coachNotesLink ? "notes" : rememberedProfileView;
  const activeProfileView = isCoachProfileViewShown(wantedProfileView, coachEnabled)
    ? wantedProfileView
    : "about";

  const setNoteImportOpen = useSetAtom(noteImportOpenAtom);
  const setGameNoteImportOpen = useSetAtom(gameNoteImportOpenAtom);
  const setSheetImportOpen = useSetAtom(trackingSheetImportOpenAtom);

  // The import dialogs live on this page: when it goes away they close, so a later visit never
  // opens one (and starts reading a source) without a click.
  useEffect(
    () => () => {
      setNoteImportOpen(false);
      setGameNoteImportOpen(false);
      setSheetImportOpen(false);
    },
    [setNoteImportOpen, setGameNoteImportOpen, setSheetImportOpen],
  );

  useEffect(() => {
    if (coachNotesLink) {
      setRememberedSection("profile");
      setRememberedProfileView("notes");
      void navigate({ to: "/coach", search: coachRouteSearch("profile"), replace: true });
    } else if (urlSection) {
      setRememberedSection(urlSection);
    }
  }, [coachNotesLink, navigate, urlSection, setRememberedProfileView, setRememberedSection]);

  useEffect(() => {
    if (effectiveUrlKind) {
      setRememberedKind(effectiveUrlKind);
    }
  }, [effectiveUrlKind, setRememberedKind]);

  useEffect(() => {
    if (urlView) {
      setRememberedTrainingView(urlView);
    }
  }, [urlView, setRememberedTrainingView]);

  const handleSelectSection = useCallback(
    (next: CoachSection) => {
      setRememberedSection(next);
      void navigate({
        to: "/coach",
        search: coachRouteSearch(next),
        replace: true,
      });
    },
    [navigate, setRememberedSection],
  );

  const handleSelectNotebookKind = useCallback(
    (next: CoachNotebookKind) => {
      setRememberedKind(next);
      if (urlKind !== undefined) {
        void navigate({
          to: "/coach",
          search: coachRouteSearch("notebook", next),
          replace: true,
        });
      }
    },
    [navigate, setRememberedKind, urlKind],
  );

  const handleSelectTrainingView = useCallback(
    (next: typeof activeTrainingView) => {
      setRememberedTrainingView(next);
      if (urlView !== undefined) {
        void navigate({
          to: "/coach",
          search: coachRouteSearch("training", undefined, next),
          replace: true,
        });
      }
    },
    [navigate, setRememberedTrainingView, urlView],
  );

  const jotaiStore = useJotaiStore();
  const { showPageTab } = useTabCommands();

  const sessions = useAtomValue(sessionsAtom);
  const [identity, setIdentity] = useAtom(ownGamesIdentityAtom);
  const [settings, setSettings] = useAtom(backgroundReviewSettingsAtom);
  const [paused, setPaused] = useAtom(backgroundReviewPausedAtom);
  const reviewState = useAtomValue(backgroundReviewStateAtom);
  const bumpTrigger = useSetAtom(backgroundReviewTriggerAtom);
  const bumpResume = useSetAtom(backgroundReviewResumeAtom);
  const [filters, setFilters] = useAtom(coachInsightsFiltersAtom);

  // Request a background reviewer pass whenever the Coach page opens (O7).
  useEffect(() => {
    bumpTrigger((n) => n + 1);
  }, [bumpTrigger]);

  // Weekly & monthly review offers: one request on open, carrying a request token (T6).
  const [reviewOffers, setReviewOffers] = useState<TrainingReviewOffers>({
    weekly: null,
    monthly: null,
  });
  const [skippingByKind, setSkippingByKind] = useState<SkippingOfferState>(IDLE_SKIPPING_OFFERS);
  const [skipOfferError, setSkipOfferError] = useState<NotebookError | null>(null);
  const [reviewDialogTarget, setReviewDialogTarget] = useState<TrainingReviewDialogTarget | null>(
    null,
  );
  const [reviewsReloadNonce, setReviewsReloadNonce] = useState(0);
  const offerTokenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      offerTokenRef.current += 1;
    };
  }, []);

  const loadReviewOffers = useCallback(async () => {
    const token = ++offerTokenRef.current;
    const defaultWeek = lastEndedWeek(today, 1);
    const lastMonth = lastEndedMonth(today);
    try {
      const facts = await tauri.notebookTrainingReviewOfferFacts({
        weekStartDate: defaultWeek.startDate,
        weekEndDate: defaultWeek.endDate,
        monthStartDate: lastMonth.startDate,
        monthEndDate: lastMonth.endDate,
      });
      if (!mountedRef.current || offerTokenRef.current !== token) return;
      setReviewOffers(computeReviewOffers({ today, facts }));
    } catch (error) {
      if (!mountedRef.current || offerTokenRef.current !== token) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      warnSafely(`coach: failed to load review offers (${code})`);
      setReviewOffers({ weekly: null, monthly: null });
    }
  }, [today]);

  // A Coach turn that saved a review bumps the notebook revision, which changes the offers (area 3).
  useEffect(() => {
    void loadReviewOffers();
  }, [loadReviewOffers, notebookRevision]);

  const handleSkipOffer = useCallback(
    async (offer: TrainingReviewOffer) => {
      setSkippingByKind((prev) => ({ ...prev, [offer.periodKind]: true }));
      setSkipOfferError(null);
      try {
        await tauri.notebookSkipTrainingReview({
          periodKind: offer.periodKind,
          startDate: offer.startDate,
          endDate: offer.endDate,
        });
        if (!mountedRef.current) return;
        setSkipOfferError(null);
        await loadReviewOffers();
      } catch (error) {
        if (!mountedRef.current) return;
        const code = notebookErrorCode(error);
        if (code !== "cancelled") {
          setSkipOfferError(code);
        }
      } finally {
        if (mountedRef.current) {
          setSkippingByKind((prev) => ({ ...prev, [offer.periodKind]: false }));
        }
      }
    },
    [loadReviewOffers],
  );

  // Sources listing (shared with row-click resolution so clicks never falsely report "game changed").
  const [loadedSources, setLoadedSources] = useState<LoadedGameSources | null>(null);
  const [sourcesLoadError, setSourcesLoadError] = useState<unknown>(null);
  const [sourcesNonce, setSourcesNonce] = useState(0);
  const sourcesLoadRef = useRef<Promise<LoadedGameSources> | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSourcesLoadError(null);
    const loadPromise = loadGameSources();
    sourcesLoadRef.current = loadPromise;

    void loadPromise
      .then((loaded) => {
        if (cancelled) return;
        setLoadedSources(loaded);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadedSources(null);
        setSourcesLoadError(error);
      });
    return () => {
      cancelled = true;
    };
  }, [sourcesNonce]);

  const sourceItems = useMemo(
    () =>
      resolveGameSourceCatalog({
        collectionsSupported: loadedSources?.collectionsSupported ?? false,
        collections: loadedSources?.collections ?? [],
        databases: loadedSources?.databases ?? [],
        unread: loadedSources?.unread ?? [],
        sessions,
        identity,
      }),
    [loadedSources, sessions, identity],
  );

  // Insights query (lifted into coachInsightsSnapshotAtom for the page-context provider; C3b).
  const [insightsSnapshot, setInsightsSnapshot] = useAtom(coachInsightsSnapshotAtom);
  const { result: insights, loading: insightsLoading, error: insightsError } = insightsSnapshot;
  const [insightsCacheUnavailable, setInsightsCacheUnavailable] = useState(false);
  const [insightsNonce, setInsightsNonce] = useState(0);

  // Register the Coach page's single context provider while mounted (C3b).
  usePageContextProvider("coach", () => {
    const currentInsights = jotaiStore.get(coachInsightsSnapshotAtom);
    const notebookSnapshot = jotaiStore.get(coachNotebookSnapshotAtom);
    const trainingSnapshot = jotaiStore.get(coachTrainingSnapshotAtom);
    return formatCoachPageContext({
      section: activeSection,
      games: {
        view: isGamesTabBarShown(scrollerRef.current) ? activeGamesView : null,
        filters: jotaiStore.get(coachInsightsFiltersAtom),
        result: currentInsights.result,
        loading: currentInsights.loading,
        error: currentInsights.error,
      },
      profile: { view: activeProfileView },
      notebook: {
        kind: activeNotebookKind,
        showArchived: jotaiStore.get(coachNotebookShowArchivedAtom),
        search: notebookSnapshot.search,
        mistakeKind: notebookSnapshot.mistakeKind,
        items: notebookSnapshot.items,
        total: notebookSnapshot.total,
        loading: notebookSnapshot.loading,
        error: notebookSnapshot.error,
        storeFatal: notebookSnapshot.storeFatal,
      },
      training: {
        view: activeTrainingView,
        weekOffset: jotaiStore.get(coachTrainingWeekOffsetAtom),
        period: trainingSnapshot.period,
        periodKind: trainingSnapshot.periodKind,
        day: trainingSnapshot.day,
        loading: trainingSnapshot.loading,
        error: trainingSnapshot.error,
        storeFatal: trainingSnapshot.storeFatal,
      },
    });
  });

  useEffect(() => {
    let cancelled = false;
    setInsightsSnapshot((prev) => ({ ...prev, loading: true, error: null }));
    // `today` is a dependency so a page left open past midnight moves its window with the date.
    const now = new Date();
    const query = buildInsightsWindowQuery(filters, now, REVIEW_RULES_VERSION);

    void fetchValidReviewedWindow(query).then((outcome) => {
      if (cancelled) return;
      if (outcome.status === "cancelled") {
        setInsightsSnapshot((prev) => ({ ...prev, loading: false }));
        return;
      }
      if (outcome.status === "error") {
        setInsightsCacheUnavailable(outcome.cacheUnavailable);
        setInsightsSnapshot((prev) => ({ ...prev, error: outcome.code, loading: false }));
        return;
      }
      setInsightsCacheUnavailable(outcome.cacheUnavailable);
      setInsightsSnapshot({
        result: computeCoachInsights({
          games: outcome.items,
          filters,
          cut: outcome.cut,
          now,
        }),
        loading: false,
        error: outcome.reportInvalidError,
      });
    });

    return () => {
      cancelled = true;
    };
  }, [filters, reviewState.reviewedCount, insightsNonce, setInsightsSnapshot, today]);

  // Reviewed games list query (newest 50)
  const [recentGames, setRecentGames] = useState<ReviewedGameListItem[]>([]);
  const [gamesLoading, setGamesLoading] = useState(true);
  const [gamesError, setGamesError] = useState<string | null>(null);
  const [gamesCacheUnavailable, setGamesCacheUnavailable] = useState(false);
  const [gamesNonce, setGamesNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setGamesLoading(true);
    setGamesError(null);

    void fetchValidReviewedWindow({
      rulesVersion: REVIEW_RULES_VERSION,
      mode: { kind: "count", count: RECENT_GAMES_HALF_COUNT },
      timeClasses: [],
      userSide: null,
    }).then((outcome) => {
      if (cancelled) return;
      if (outcome.status === "cancelled") {
        setGamesLoading(false);
        return;
      }
      if (outcome.status === "error") {
        setGamesCacheUnavailable(outcome.cacheUnavailable);
        setGamesError(outcome.code);
        setGamesLoading(false);
        return;
      }
      setGamesCacheUnavailable(outcome.cacheUnavailable);
      setGamesError(outcome.reportInvalidError);
      setRecentGames(outcome.items);
      setGamesLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [reviewState.reviewedCount, gamesNonce]);

  // Opening a reviewed game, through the catalog this page loaded (shared hook, step 9).
  const resolveDatabase = useCallback(
    async (sourceId: string) => {
      if (sourcesLoadError !== null) {
        throw sourcesLoadError;
      }
      if (loadedSources === null && sourcesLoadRef.current) {
        const loaded = await sourcesLoadRef.current;
        return readyGameSourceDatabase(
          resolveGameSourceCatalog({ ...loaded, sessions, identity }),
          sourceId,
        );
      }
      return readyGameSourceDatabase(sourceItems, sourceId);
    },
    [identity, loadedSources, sessions, sourceItems, sourcesLoadError],
  );
  const { open: openGame, openInRepertoire, openingKey } = useOpenReviewedGame(resolveDatabase);
  const handleOpenGame = useCallback(
    (item: ReviewedGameListItem) =>
      openGame({
        sourceId: item.sourceId,
        contentId: item.contentId,
        rowNumberHint: item.rowNumberHint,
        identity: playersIdentity(item.summary),
      }),
    [openGame],
  );

  // Shown once the sources are listed (or failed to list), so the card never flashes.
  const sourcesSettled = loadedSources !== null || sourcesLoadError !== null;
  const ownGamesSetupMissing = isOwnGamesSetupMissing(sessions, identity, sourceItems);
  const showOwnGamesStart = sourcesSettled && ownGamesSetupMissing;

  // Without any setup Insights has nothing to show, so "My games" then starts on Setup. The choice
  // is made once, when "My games" shows: adding the first name must not take the player away from
  // the field.
  const [rememberedGamesView, setRememberedGamesView] = useAtom(coachGamesViewAtom);
  const activeGamesView = rememberedGamesView ?? (ownGamesSetupMissing ? "setup" : "insights");
  useEffect(() => {
    if (activeSection === "games" && sourcesSettled && rememberedGamesView === null) {
      setRememberedGamesView(activeGamesView);
    }
  }, [activeGamesView, activeSection, rememberedGamesView, setRememberedGamesView, sourcesSettled]);

  // The page's first step focuses the player-name field of "Your games".
  const ownNameInputRef = useRef<HTMLInputElement>(null);
  const focusOwnNameInput = useCallback(() => {
    // The field may be on a tab that is not shown, and a hidden field cannot take the focus.
    flushSync(() => setRememberedGamesView("setup"));
    const input = ownNameInputRef.current;
    if (!input) return;
    input.scrollIntoView({ block: "center", behavior: "smooth" });
    input.focus({ preventScroll: true });
  }, [setRememberedGamesView]);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const activeView =
    activeSection === "profile"
      ? activeProfileView
      : activeSection === "notebook"
        ? activeNotebookKind
        : activeSection === "training"
          ? activeTrainingView
          : activeGamesView;

  // The tabs are in reach from anywhere on the page, so a newly chosen one starts at its beginning.
  useLayoutEffect(() => {
    if (scrollerRef.current) scrollerRef.current.scrollTop = 0;
  }, [activeSection, activeView]);

  const cacheUnavailable =
    reviewState.phase === "storeUnavailable" || insightsCacheUnavailable || gamesCacheUnavailable;

  return (
    <div
      ref={scrollerRef}
      className={classes.pageFrame}
      data-coach-scroller
      data-testid="coach-page-frame"
    >
      <div className={classes.page} data-section={activeSection} data-testid="coach-page">
        <Stack gap="md">
          <CoachPinnedRow
            row="header"
            className={classes.pageHeader}
            data-testid="coach-page-header"
          >
            <Group gap="xs" align="center" data-testid="coach-page-title">
              <Emoji glyph={emojiOf("coach")} size="1.5rem" />
              <Title order={1} size="h3">
                {t("SideBar.Coach")}
              </Title>
            </Group>

            <SegmentedControl
              value={activeSection}
              onChange={(value) => {
                if (
                  value === "games" ||
                  value === "profile" ||
                  value === "notebook" ||
                  value === "training"
                ) {
                  handleSelectSection(value);
                }
              }}
              data={[
                { value: "games", label: t("Coach.Section.MyGames") },
                { value: "profile", label: t("Coach.Section.Profile") },
                { value: "notebook", label: t("Coach.Section.Notebook") },
                { value: "training", label: t("Coach.Section.Training") },
              ]}
              aria-label={t("Coach.Section.SwitchLabel")}
              data-testid="coach-section-switch"
            />
          </CoachPinnedRow>

          <CoachIntroCard />

          {(reviewOffers.weekly !== null || reviewOffers.monthly !== null) &&
            !(activeSection === "training" && activeTrainingView === "reviews") && (
              <div className={classes.offerBar} data-testid="coach-review-offer-bar">
                {skipOfferError && (
                  <Text size="xs" c="danger" data-testid="coach-review-offer-skip-error">
                    {formatTrainingErrorMessage(t, skipOfferError, "reviews")}
                  </Text>
                )}
                <TrainingReviewOfferList
                  offers={reviewOffers}
                  skippingByKind={skippingByKind}
                  onStartReview={(offer) => setReviewDialogTarget({ mode: "create", offer })}
                  onSkipOffer={(offer) => void handleSkipOffer(offer)}
                  startButtonVariant="light"
                  skipButtonVariant="subtle"
                  dimText
                  testIdPrefix="coach-review-offer"
                />
              </div>
            )}

          {activeSection === "profile" ? (
            <ProfileSection
              activeView={activeProfileView}
              onViewChange={setRememberedProfileView}
              revision={notebookRevision}
            />
          ) : activeSection === "notebook" ? (
            <NotebookSection
              activeKind={activeNotebookKind}
              onKindChange={handleSelectNotebookKind}
              onNavigateToBoard={() => navigate({ to: "/" })}
            />
          ) : activeSection === "training" ? (
            <TrainingSection
              activeView={activeTrainingView}
              onViewChange={handleSelectTrainingView}
              today={today}
              offers={reviewOffers}
              skippingByKind={skippingByKind}
              skipError={skipOfferError}
              reviewsReloadNonce={reviewsReloadNonce}
              onStartReview={(offer) => setReviewDialogTarget({ mode: "create", offer })}
              onSkipOffer={(offer) => void handleSkipOffer(offer)}
              onEditReview={(review) =>
                setReviewDialogTarget({ mode: "edit", reviewId: review.id })
              }
              onOfferInputsChanged={() => void loadReviewOffers()}
            />
          ) : (
            <>
              {cacheUnavailable && (
                <Alert
                  color="warning"
                  variant="light"
                  icon={<AlertCircle size="1rem" />}
                  data-testid="coach-cache-unavailable"
                >
                  <Text size="sm">{t("Coach.CacheUnavailable")}</Text>
                </Alert>
              )}

              {showOwnGamesStart && (
                <OwnGamesStartCard
                  onConnectAccount={() => void showPageTab("accounts")}
                  onAddName={focusOwnNameInput}
                />
              )}

              <CoachTabs
                value={activeGamesView}
                onChange={setRememberedGamesView}
                tabs={[
                  {
                    value: "insights",
                    label: t("Coach.Insights.Title"),
                    testId: "coach-games-tab-insights",
                  },
                  {
                    value: "games",
                    label: t("Coach.Games.Title"),
                    testId: "coach-games-tab-games",
                  },
                  {
                    value: "setup",
                    label: t("Coach.Games.SetupTab"),
                    testId: "coach-games-tab-setup",
                    alert: isReviewProblem(reviewState.phase)
                      ? {
                          label: t("Coach.Games.SetupTabAlert"),
                          testId: "coach-games-tab-setup-alert",
                        }
                      : undefined,
                  },
                ]}
                rowClassName={classes.gamesTabsRow}
              >
                <div className={classes.gamesLayout}>
                  <Tabs.Panel
                    value="setup"
                    className={classes.gamesColumn}
                    data-testid="coach-games-setup"
                  >
                    <YourGamesCard
                      sessions={sessions}
                      identity={identity}
                      onChangeIdentity={setIdentity}
                      sources={sourceItems}
                      sourceStatuses={reviewState.sources}
                      sourcesLoadError={sourcesLoadError}
                      onRetrySources={() => setSourcesNonce((n) => n + 1)}
                      nameInputRef={ownNameInputRef}
                    />

                    <LookupsCard
                      databases={loadedSources?.databases ?? null}
                      unreadFileNames={(loadedSources?.unread ?? []).flatMap((row) =>
                        row.kind === "folder" ? [] : [row.filename],
                      )}
                      loadError={sourcesLoadError}
                      onRetry={() => setSourcesNonce((n) => n + 1)}
                    />

                    <WriteAccessCard />

                    <RepertoireCheckLine className={classes.checkLine} />

                    <ReviewStatusCard
                      state={reviewState}
                      settings={settings}
                      paused={paused}
                      onChangeSettings={setSettings}
                      onTogglePause={() => setPaused((prev) => !prev)}
                      onResumeFromError={() => bumpResume((n) => n + 1)}
                      onOpenEngines={() => void showPageTab("engines")}
                    />
                  </Tabs.Panel>
                  <div className={classes.gamesColumn} data-testid="coach-games-main">
                    <Tabs.Panel value="insights" className={classes.gamesColumn}>
                      <InsightsCard
                        filters={filters}
                        onChangeFilters={setFilters}
                        insights={insights}
                        loading={insightsLoading}
                        error={insightsError}
                        onRetry={() => setInsightsNonce((n) => n + 1)}
                        openingKey={openingKey}
                        onOpenDepartureGame={(game) =>
                          void openGame({ ...game, identity: playersIdentity(game) })
                        }
                        onOpenDepartureInRepertoire={(departure, game) =>
                          void openInRepertoire({
                            game: { ...game, identity: playersIdentity(game) },
                            fileName: departure.fileName,
                          })
                        }
                      />
                    </Tabs.Panel>
                    <Tabs.Panel value="games" className={classes.gamesColumn}>
                      <ReviewedGamesCard
                        games={recentGames}
                        loading={gamesLoading}
                        error={gamesError}
                        openingKey={openingKey}
                        onRetry={() => setGamesNonce((n) => n + 1)}
                        onOpenGame={(item) => void handleOpenGame(item)}
                      />
                    </Tabs.Panel>
                  </div>
                </div>
              </CoachTabs>
            </>
          )}
        </Stack>

        {coachEnabled && <NoteImportDialog />}
        {coachEnabled && <GameNoteImportDialog />}
        {coachEnabled && <TrackingSheetImportDialog />}

        <TrainingReviewDialog
          target={reviewDialogTarget}
          onClose={() => setReviewDialogTarget(null)}
          onSaved={() => {
            setReviewDialogTarget(null);
            setReviewsReloadNonce((n) => n + 1);
            void loadReviewOffers();
          }}
        />
      </div>
    </div>
  );
}
