import {
  Alert,
  Button,
  Card,
  Group,
  Loader,
  SegmentedControl,
  Stack,
  Text,
  Title,
  UnstyledButton,
  VisuallyHidden,
} from "@mantine/core";
import { useAtom } from "jotai";
import { AlertCircle, Settings } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MistakeTally, MistakeTallyWindow, NotebookError } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import TimeClassToggles from "@/components/panels/database/options/TimeClassToggles";
import { tauri } from "@/platform/tauri";
import { noteTimeClassesAtom } from "@/state/atoms";
import { CoachMeter } from "./CoachMarks";
import classes from "./CoachPage.module.css";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { MistakeCategoriesDialog } from "./MistakeCategoriesDialog";
import { formatNotebookErrorMessage } from "./NotebookEntryDialog";

/** One kind of mistake in the summary: its total over the window, `id` null for takeaways without a kind. */
interface TallyKindTotal {
  id: string | null;
  name: string;
  total: number;
}

/** How strongly a per-game cell is tinted: one, two, or three and more takeaways of a kind. */
function heatLevel(count: number): 0 | 1 | 2 | 3 {
  if (count <= 0) return 0;
  if (count >= 3) return 3;
  return count as 1 | 2;
}

function HeatCell({ count, testId }: { count: number; testId: string }) {
  const level = heatLevel(count);
  return (
    <td className={classes.tallyHeatCell} data-testid={testId}>
      <span className={classes.tallyHeat} data-level={level}>
        {level === 0 ? (
          <>
            <span className={classes.tallyHeatEmpty} aria-hidden />
            <VisuallyHidden>0</VisuallyHidden>
          </>
        ) : (
          count
        )}
      </span>
    </td>
  );
}

export function MistakeTallyCard({
  reloadKey,
  activeCategoryId,
  onFilterCategory,
  onOpenNote,
  onStoreFatal,
  onCategoriesChanged,
}: {
  reloadKey: number;
  /** The kind of mistake the game-note list is narrowed to, if any. */
  activeCategoryId: string | null;
  onFilterCategory: (categoryId: string | null) => void;
  /** Brings the game note of a tally row into view. */
  onOpenNote: (analysisKey: string) => void;
  onStoreFatal: (state: NotebookStoreFatalState) => void;
  onCategoriesChanged: () => void;
}) {
  const { t } = useTranslation();
  const [tallyWindow, setTallyWindow] = useState<MistakeTallyWindow>("last10");
  const [timeClasses, setTimeClasses] = useAtom(noteTimeClassesAtom);
  const [tally, setTally] = useState<MistakeTally | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<NotebookError | null>(null);
  const [localReload, setLocalReload] = useState(0);
  const [categoriesOpen, setCategoriesOpen] = useState(false);

  const tokenRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      tokenRef.current += 1;
    };
  }, []);

  const fetchTally = useCallback(async () => {
    const token = ++tokenRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await tauri.notebookMistakeTally(tallyWindow, timeClasses);
      if (!mountedRef.current || tokenRef.current !== token) return;
      setTally(result);
      setError(null);
    } catch (err) {
      if (!mountedRef.current || tokenRef.current !== token) return;
      const code = notebookErrorCode(err);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        onStoreFatal(code);
        return;
      }
      setTally(null);
      setError(code);
    } finally {
      if (mountedRef.current && tokenRef.current === token) {
        setLoading(false);
      }
    }
  }, [onStoreFatal, tallyWindow, timeClasses]);

  useEffect(() => {
    void fetchTally();
  }, [fetchTally, reloadKey, localReload]);

  const showUncategorized = (tally?.uncategorizedTotal ?? 0) > 0;

  // The summary ranks the kinds by their total, most frequent first; equal totals keep the
  // user's category order.
  const kindTotals = useMemo<TallyKindTotal[]>(() => {
    if (!tally) return [];
    const totals: TallyKindTotal[] = tally.categories.map((cat, idx) => ({
      id: cat.id,
      name: cat.name,
      total: tally.categoryTotals[idx] ?? 0,
    }));
    if (showUncategorized) {
      totals.push({
        id: null,
        name: t("Coach.Notebook.GameNote.NoCategory"),
        total: tally.uncategorizedTotal,
      });
    }
    return totals
      .map((kind, order) => ({ kind, order }))
      .sort((a, b) => b.kind.total - a.kind.total || a.order - b.order)
      .map(({ kind }) => kind);
  }, [showUncategorized, t, tally]);
  const maxKindTotal = kindTotals.reduce((max, kind) => Math.max(max, kind.total), 0);

  // Hide the tally card when loaded with no game notes yet (or cancelled before any data) and no error.
  // A reload keeps what the last answer showed, hidden included (2026-12-10).
  const firstLoading = loading && tally === null;
  if (!firstLoading && !error && (tally === null || tally.timeClasses.length === 0)) {
    return null;
  }
  // A choice of one is none; a filter that is on stays visible, whatever the notes hold now.
  const offersTimeClasses = timeClasses.length > 0 || (tally?.timeClasses.length ?? 0) > 1;

  const hasColumns = Boolean(tally && (tally.categories.length > 0 || showUncategorized));

  return (
    <>
      <Card
        withBorder
        radius="lg"
        padding="md"
        className={classes.card}
        data-testid="mistake-tally-card"
      >
        <Stack gap="sm">
          <div className={classes.tallyHeader}>
            <Title order={2} size="h4">
              {t("Coach.Notebook.Tally.Title")}
            </Title>
            <div className={classes.tallyControls}>
              {offersTimeClasses && (
                <TimeClassToggles
                  value={timeClasses}
                  onChange={(chosen) => setTimeClasses(chosen ?? [])}
                />
              )}
              <SegmentedControl
                size="xs"
                value={tallyWindow}
                onChange={(value) => {
                  if (value === "last10" || value === "last30" || value === "all") {
                    setTallyWindow(value);
                  }
                }}
                data={[
                  { value: "last10", label: t("Coach.Notebook.Tally.WindowLast10") },
                  { value: "last30", label: t("Coach.Notebook.Tally.WindowLast30") },
                  { value: "all", label: t("Coach.Notebook.Tally.WindowAll") },
                ]}
                aria-label={t("Coach.Filters.WindowLabel")}
                data-testid="mistake-tally-window"
              />
              <Button
                size="xs"
                variant="subtle"
                leftSection={<Settings size="0.875rem" strokeWidth={2} aria-hidden />}
                onClick={() => setCategoriesOpen(true)}
                data-testid="mistake-tally-manage-categories"
              >
                {t("Coach.Notebook.GameNote.ManageCategories")}
              </Button>
            </div>
          </div>

          {error && (
            <Alert
              color="danger"
              variant="light"
              icon={<AlertCircle size="1rem" />}
              data-testid="mistake-tally-error"
            >
              <Group justify="space-between" align="center" gap="sm" wrap="wrap">
                <Text size="sm">{formatNotebookErrorMessage(t, error)}</Text>
                <Button
                  size="xs"
                  variant="default"
                  onClick={() => setLocalReload((n) => n + 1)}
                  data-testid="mistake-tally-retry"
                >
                  {t("Common.Retry")}
                </Button>
              </Group>
            </Alert>
          )}

          {firstLoading && !error && (
            <Group justify="center" py="sm" data-testid="mistake-tally-loading">
              <Loader size="xs" />
            </Group>
          )}

          {!error && tally && tally.totalNotesInWindow === 0 && (
            <Text size="sm" c="dimmed" data-testid="mistake-tally-none">
              {t("Coach.Notebook.Tally.NoneForTimeClass")}
            </Text>
          )}

          {!error && tally && tally.totalNotesInWindow > 0 && hasColumns && (
            <>
              <Text size="sm" c="dimmed" data-testid="mistake-tally-caption">
                {t("Coach.Notebook.Tally.Caption", { count: tally.totalNotesInWindow })}
              </Text>

              <div
                className={classes.tallySummary}
                role="group"
                aria-label={t("Coach.Notebook.Tally.SummaryLabel")}
                data-testid="mistake-tally-summary"
              >
                {kindTotals.map((kind) => {
                  const meter = (
                    <CoachMeter
                      tone="mistakes"
                      track
                      fraction={
                        maxKindTotal > 0 && kind.total > 0 ? kind.total / maxKindTotal : null
                      }
                      value={String(kind.total)}
                      muted={kind.total === 0}
                      data-testid={`tally-sum-${kind.id ?? "uncategorized"}`}
                    />
                  );
                  if (kind.id === null) {
                    return (
                      <div
                        key="uncategorized"
                        className={classes.tallySummaryRow}
                        data-testid="tally-summary-uncategorized"
                      >
                        <span className={classes.tallySummaryName}>{kind.name}</span>
                        {meter}
                      </div>
                    );
                  }
                  const categoryId = kind.id;
                  const active = activeCategoryId === categoryId;
                  return (
                    <UnstyledButton
                      key={categoryId}
                      className={classes.tallySummaryRow}
                      data-active={active || undefined}
                      aria-pressed={active}
                      onClick={() => onFilterCategory(active ? null : categoryId)}
                      data-testid={`tally-summary-${categoryId}`}
                    >
                      <span className={classes.tallySummaryName}>{kind.name}</span>
                      {meter}
                    </UnstyledButton>
                  );
                })}
              </div>

              <div
                className={classes.tallyScroll}
                role="region"
                aria-label={t("Coach.Notebook.Tally.GamesLabel")}
                tabIndex={0}
                data-testid="mistake-tally-table-wrap"
              >
                <table className={classes.tallyTable} data-testid="mistake-tally-table">
                  <thead>
                    <tr>
                      <th scope="col" className={classes.tallyGameCol}>
                        {t("Coach.GameNotes.Column.Game")}
                      </th>
                      {tally.categories.map((cat) => (
                        <th
                          key={cat.id}
                          scope="col"
                          className={classes.tallyCatCol}
                          data-active={activeCategoryId === cat.id || undefined}
                          data-testid={`tally-col-${cat.id}`}
                        >
                          {cat.name}
                        </th>
                      ))}
                      {showUncategorized && (
                        <th
                          scope="col"
                          className={classes.tallyCatCol}
                          data-testid="tally-col-uncategorized"
                        >
                          {t("Coach.Notebook.GameNote.NoCategory")}
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {tally.rows.map((row) => (
                      <tr
                        key={row.analysisKey}
                        className={classes.tallyRow}
                        onClick={() => onOpenNote(row.analysisKey)}
                        data-testid={`tally-row-${row.analysisKey}`}
                      >
                        <th scope="row" className={classes.tallyGameCol}>
                          <UnstyledButton
                            className={classes.tallyGameButton}
                            onClick={(event) => {
                              // The row's own click opens the note once.
                              event.stopPropagation();
                              onOpenNote(row.analysisKey);
                            }}
                            data-testid={`tally-open-${row.analysisKey}`}
                          >
                            <span className={classes.tallyGameName}>
                              {row.white || "?"} – {row.black || "?"}
                            </span>
                            {row.date && <span className={classes.tallyGameDate}>{row.date}</span>}
                          </UnstyledButton>
                        </th>
                        {tally.categories.map((cat, idx) => (
                          <HeatCell
                            key={cat.id}
                            count={row.categoryCounts[idx] ?? 0}
                            testId={`tally-cell-${row.analysisKey}-${cat.id}`}
                          />
                        ))}
                        {showUncategorized && (
                          <HeatCell
                            count={row.uncategorizedCount}
                            testId={`tally-cell-${row.analysisKey}-uncategorized`}
                          />
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}

          {!error && tally && tally.totalNotesInWindow > 0 && !hasColumns && (
            <Text size="xs" c="dimmed" data-testid="mistake-tally-no-categories">
              {t("Coach.Notebook.Categories.Empty")}
            </Text>
          )}
        </Stack>
      </Card>

      <MistakeCategoriesDialog
        opened={categoriesOpen}
        onClose={() => {
          setCategoriesOpen(false);
          setLocalReload((n) => n + 1);
          onCategoriesChanged();
        }}
      />
    </>
  );
}
