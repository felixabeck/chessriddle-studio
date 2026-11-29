import { Alert, Group, SegmentedControl, Stack, Text, Title } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom, useStore as useJotaiStore } from "jotai";
import { AlertCircle } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle, NotebookError, ReviewedWindowQuery } from "@/bindings";
import { Emoji } from "@/components/common/Emoji";
import { emojiOf } from "@/components/common/iconCatalog";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useTabCommands } from "@/components/tabs/TabCommands";
import { notebookErrorCode, reviewCacheErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { coachRouteSearch, type CoachSection, Route } from "@/routes/coach";
import { coachEnabledAtom } from "@/state/coachAvailability";
import {
  addRecentFileAtom,
  backgroundReviewPausedAtom,
  backgroundReviewResumeAtom,
  backgroundReviewSettingsAtom,
  backgroundReviewStateAtom,
  backgroundReviewTriggerAtom,
  ownGamesIdentityAtom,
  sessionsAtom,
  tabsAtom,
} from "@/state/atoms";
import {
  type LoadedGameSources,
  loadGameSources,
  resolveGameSourceCatalog,
} from "@/utils/coach/gameSources";
import {
  buildInsightsWindowQuery,
  type CoachInsightsResult,
  computeCoachInsights,
} from "@/utils/coach/insights";
import { parseStoredGameSummaryDocument } from "@/utils/coach/reviewDocuments";
import {
  computeReviewOffers,
  type TrainingReviewOffer,
  type TrainingReviewOffers,
} from "@/utils/coach/trainingReview";
import {
  type CalendarDate,
  lastEndedMonth,
  lastEndedWeek,
  localTodayCalendarDate,
} from "@/utils/coach/week";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import classes from "./CoachPage.module.css";
import {
  coachInsightsFiltersAtom,
  coachNotebookKindAtom,
  coachSectionAtom,
  coachTrainingViewAtom,
} from "./coachPageState";
import { InsightsCard } from "./InsightsCard";
import { NotebookSection } from "./NotebookSection";
import { openReviewedGame } from "./openReviewedGame";
import { ReviewedGamesCard, type ReviewedGameListItem } from "./ReviewedGamesCard";
import { ReviewStatusCard } from "./ReviewStatusCard";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { TrainingReviewDialog, type TrainingReviewDialogTarget } from "./TrainingReviewDialog";
import {
  IDLE_SKIPPING_OFFERS,
  type SkippingOfferState,
  TrainingReviewOfferList,
} from "./TrainingReviewOfferList";
import { TrainingSection } from "./TrainingSection";
import { YourGamesCard } from "./YourGamesCard";

const RECENT_GAMES_HALF_COUNT = 25; // Count(25) -> up to 50 newest reviewed games (O9)

type ValidatedWindowResult =
  | {
      status: "ok";
      items: ReviewedGameListItem[];
      cut: boolean;
      reportInvalidError: string | null;
      cacheUnavailable: boolean;
    }
  | { status: "cancelled" }
  | { status: "error"; code: string; cacheUnavailable: boolean };

/**
 * Shared reviewed-window query + validation + invalid-document reporting helper (O6, O8, O9).
 * Used by both the Insights and Reviewed games cards so invalid/outdated rows are reported,
 * report-invalid failures are logged with `warnSafely` and surface unavailable/storage state
 * without hiding valid rows.
 */
async function fetchValidReviewedWindow(
  query: ReviewedWindowQuery,
): Promise<ValidatedWindowResult> {
  let result;
  try {
    result = await tauri.reviewCacheQueryReviewedWindow(query);
  } catch (error) {
    const code = reviewCacheErrorCode(error);
    if (code === "cancelled") return { status: "cancelled" };
    return { status: "error", code, cacheUnavailable: code === "unavailable" };
  }

  const items: ReviewedGameListItem[] = [];
  let reportInvalidError: string | null = null;
  let cacheUnavailable = false;
  let reportInvalidFailureCount = 0;
  let reportInvalidFailureCode: string | null = null;
  let stopReportingInvalid = false;

  for (const row of result.rows) {
    const parsed = parseStoredGameSummaryDocument(row.document);
    if (parsed && parsed.state === "reviewed" && parsed.rulesVersion === REVIEW_RULES_VERSION) {
      items.push({
        sourceId: row.sourceId,
        contentId: row.contentId,
        rowNumberHint: row.rowNumberHint,
        summary: parsed,
      });
    } else if (!stopReportingInvalid) {
      try {
        await tauri.reviewCacheReportInvalid("gameSummary", row.contentId, row.sourceId);
      } catch (error) {
        const code = reviewCacheErrorCode(error);
        if (code === "cancelled") continue;
        reportInvalidFailureCount += 1;
        reportInvalidFailureCode = code;
        if (code === "unavailable") {
          cacheUnavailable = true;
          reportInvalidError = code;
          stopReportingInvalid = true;
        } else if (code === "storage" && reportInvalidError === null) {
          reportInvalidError = code;
        }
      }
    }
  }

  if (reportInvalidFailureCount > 0) {
    warnSafely(
      `coach: failed to report ${reportInvalidFailureCount} invalid game ${reportInvalidFailureCount === 1 ? "summary" : "summaries"} (${reportInvalidFailureCode ?? "unknown"})`,
    );
  }

  return {
    status: "ok",
    items,
    cut: result.cut,
    reportInvalidError,
    cacheUnavailable,
  };
}

export default function CoachPage({ today: todayProp }: { today?: CalendarDate } = {}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const today = useMemo(() => todayProp ?? localTodayCalendarDate(), [todayProp]);
  const { section: urlSection, kind: urlKind, view: urlView } = Route.useSearch();
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const [rememberedSection, setRememberedSection] = useAtom(coachSectionAtom);
  const [rememberedKind, setRememberedKind] = useAtom(coachNotebookKindAtom);
  const [rememberedTrainingView, setRememberedTrainingView] = useAtom(coachTrainingViewAtom);
  const activeSection: CoachSection = urlSection ?? rememberedSection;
  const effectiveUrlKind = !coachEnabled && urlKind === "coachNote" ? undefined : urlKind;
  const effectiveRememberedKind =
    !coachEnabled && rememberedKind === "coachNote" ? "principle" : rememberedKind;
  const activeNotebookKind = effectiveUrlKind ?? effectiveRememberedKind;
  const activeTrainingView = urlView ?? rememberedTrainingView;

  useEffect(() => {
    if (urlSection) {
      setRememberedSection(urlSection);
    }
  }, [urlSection, setRememberedSection]);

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
    (next: typeof activeNotebookKind) => {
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
  const setTabs = useSetAtom(tabsAtom);
  const addRecentFile = useSetAtom(addRecentFileAtom);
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

  useEffect(() => {
    void loadReviewOffers();
  }, [loadReviewOffers]);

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

  const databaseBySourceId = useMemo(() => {
    const map = new Map<string, { database: DatabaseHandle; databaseTitle?: string }>();
    for (const item of sourceItems) {
      if (item.status === "ready" && item.database) {
        map.set(item.sourceId, { database: item.database, databaseTitle: item.databaseTitle });
      }
    }
    return map;
  }, [sourceItems]);

  // Insights query
  const [insights, setInsights] = useState<CoachInsightsResult | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(true);
  const [insightsError, setInsightsError] = useState<string | null>(null);
  const [insightsCacheUnavailable, setInsightsCacheUnavailable] = useState(false);
  const [insightsNonce, setInsightsNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setInsightsLoading(true);
    setInsightsError(null);
    const now = new Date();
    const query = buildInsightsWindowQuery(filters, now, REVIEW_RULES_VERSION);

    void fetchValidReviewedWindow(query).then((outcome) => {
      if (cancelled) return;
      if (outcome.status === "cancelled") {
        setInsightsLoading(false);
        return;
      }
      if (outcome.status === "error") {
        setInsightsCacheUnavailable(outcome.cacheUnavailable);
        setInsightsError(outcome.code);
        setInsightsLoading(false);
        return;
      }
      setInsightsCacheUnavailable(outcome.cacheUnavailable);
      setInsightsError(outcome.reportInvalidError);
      setInsights(
        computeCoachInsights({
          summaries: outcome.items.map((item) => item.summary),
          filters,
          cut: outcome.cut,
          now,
        }),
      );
      setInsightsLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [filters, reviewState.reviewedCount, insightsNonce]);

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

  // Opening a reviewed game
  const [openingKey, setOpeningKey] = useState<string | null>(null);
  const openAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      openAbortRef.current?.abort();
    };
  }, []);

  const handleOpenGame = useCallback(
    async (item: ReviewedGameListItem) => {
      const rowKey = `${item.sourceId}:${item.contentId}`;
      openAbortRef.current?.abort();
      const controller = new AbortController();
      openAbortRef.current = controller;
      setOpeningKey(rowKey);

      try {
        const outcome = await openReviewedGame(
          {
            sourceId: item.sourceId,
            contentId: item.contentId,
            rowNumberHint: item.rowNumberHint,
          },
          {
            resolveDatabase: async (sourceId) => {
              if (sourcesLoadError !== null) {
                throw sourcesLoadError;
              }
              if (loadedSources === null && sourcesLoadRef.current) {
                const loaded = await sourcesLoadRef.current;
                const catalog = resolveGameSourceCatalog({
                  ...loaded,
                  sessions,
                  identity,
                });
                const found = catalog.find((s) => s.sourceId === sourceId);
                return found && found.status === "ready" && found.database
                  ? { database: found.database, databaseTitle: found.databaseTitle }
                  : null;
              }
              return databaseBySourceId.get(sourceId) ?? null;
            },
            setTabs,
            addRecentFile,
            store: jotaiStore,
            navigateToBoard: () => navigate({ to: "/" }),
            requestReviewerPass: () => bumpTrigger((n) => n + 1),
            signal: controller.signal,
          },
        );
        if (controller.signal.aborted) return;
        if (outcome.status === "changed") {
          notifications.show({
            color: "warning",
            message: t("Coach.Games.GameChanged"),
          });
        } else if (outcome.status === "failed") {
          notifyUnlessCancelled(t("Coach.Games.OpenFailed"), outcome.error);
        }
      } finally {
        if (openAbortRef.current === controller) {
          setOpeningKey(null);
        }
      }
    },
    [
      addRecentFile,
      bumpTrigger,
      databaseBySourceId,
      identity,
      jotaiStore,
      loadedSources,
      navigate,
      sessions,
      setTabs,
      sourcesLoadError,
      t,
    ],
  );

  const cacheUnavailable =
    reviewState.phase === "storeUnavailable" || insightsCacheUnavailable || gamesCacheUnavailable;

  return (
    <div className={classes.page} data-testid="coach-page">
      <Stack gap="md">
        <div className={classes.pageHeader}>
          <Group gap="xs" align="center">
            <Emoji glyph={emojiOf("coach")} size="1.5rem" />
            <Title order={1} size="h3">
              {t("SideBar.Coach")}
            </Title>
          </Group>

          <SegmentedControl
            value={activeSection}
            onChange={(value) => {
              if (value === "games" || value === "notebook" || value === "training") {
                handleSelectSection(value);
              }
            }}
            data={[
              { value: "games", label: t("Coach.Section.MyGames") },
              { value: "notebook", label: t("Coach.Section.Notebook") },
              { value: "training", label: t("Coach.Section.Training") },
            ]}
            aria-label={t("Coach.Section.SwitchLabel")}
            data-testid="coach-section-switch"
          />
        </div>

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

        {activeSection === "notebook" ? (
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
            onEditReview={(review) => setReviewDialogTarget({ mode: "edit", reviewId: review.id })}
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

            <YourGamesCard
              sessions={sessions}
              identity={identity}
              onChangeIdentity={setIdentity}
              sources={sourceItems}
              sourceStatuses={reviewState.sources}
              sourcesLoadError={sourcesLoadError}
              onRetrySources={() => setSourcesNonce((n) => n + 1)}
            />

            <ReviewStatusCard
              state={reviewState}
              settings={settings}
              paused={paused}
              onChangeSettings={setSettings}
              onTogglePause={() => setPaused((prev) => !prev)}
              onResumeFromError={() => bumpResume((n) => n + 1)}
              onOpenEngines={() => void showPageTab("engines")}
            />

            <InsightsCard
              filters={filters}
              onChangeFilters={setFilters}
              insights={insights}
              loading={insightsLoading}
              error={insightsError}
              onRetry={() => setInsightsNonce((n) => n + 1)}
            />

            <ReviewedGamesCard
              games={recentGames}
              loading={gamesLoading}
              error={gamesError}
              openingKey={openingKey}
              onRetry={() => setGamesNonce((n) => n + 1)}
              onOpenGame={(item) => void handleOpenGame(item)}
            />
          </>
        )}
      </Stack>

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
  );
}
