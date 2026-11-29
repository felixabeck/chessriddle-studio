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
} from "@mantine/core";
import { AlertCircle, Settings } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MistakeTally, MistakeTallyWindow, NotebookError } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { ProportionBar } from "./CoachMarks";
import classes from "./CoachPage.module.css";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { MistakeCategoriesDialog } from "./MistakeCategoriesDialog";
import { formatNotebookErrorMessage } from "./NotebookEntryDialog";

function TallyCellMeter({
  fraction,
  soft = false,
  value,
  muted = false,
  "data-testid": testId,
}: {
  fraction: number | null;
  soft?: boolean;
  value: string;
  muted?: boolean;
  "data-testid"?: string;
}) {
  return (
    <div className={classes.compactMeter} data-testid={testId}>
      <ProportionBar fraction={fraction} tone="mistakes" soft={soft} />
      <span className={classes.compactValue} data-muted={muted || undefined}>
        {value}
      </span>
    </div>
  );
}

export function MistakeTallyCard({
  reloadKey,
  onStoreFatal,
  onCategoriesChanged,
}: {
  reloadKey: number;
  onStoreFatal: (state: NotebookStoreFatalState) => void;
  onCategoriesChanged: () => void;
}) {
  const { t } = useTranslation();
  const [tallyWindow, setTallyWindow] = useState<MistakeTallyWindow>("last10");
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
      const result = await tauri.notebookMistakeTally(tallyWindow);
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
  }, [onStoreFatal, tallyWindow]);

  useEffect(() => {
    void fetchTally();
  }, [fetchTally, reloadKey, localReload]);

  const showUncategorized = (tally?.uncategorizedTotal ?? 0) > 0;

  const tallyScale = useMemo(() => {
    if (!tally) return 0;
    let maxVal = 0;
    for (const total of tally.categoryTotals) {
      if (total > maxVal) maxVal = total;
    }
    if (showUncategorized && tally.uncategorizedTotal > maxVal) {
      maxVal = tally.uncategorizedTotal;
    }
    for (const row of tally.rows) {
      for (const count of row.categoryCounts) {
        if (count > maxVal) maxVal = count;
      }
      if (showUncategorized && row.uncategorizedCount > maxVal) {
        maxVal = row.uncategorizedCount;
      }
    }
    return maxVal;
  }, [showUncategorized, tally]);

  // Hide the tally card when loaded with no game notes yet (or cancelled before any data) and no error.
  if (!loading && !error && (tally === null || tally.totalNotesInWindow === 0)) {
    return null;
  }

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

          {loading && !tally && !error && (
            <Group justify="center" py="sm" data-testid="mistake-tally-loading">
              <Loader size="xs" />
            </Group>
          )}

          {!error && tally && tally.totalNotesInWindow > 0 && hasColumns && (
            <div
              className={classes.tallyScroll}
              role="region"
              aria-label={t("Coach.Notebook.Tally.Title")}
              tabIndex={0}
              data-testid="mistake-tally-table-wrap"
            >
              <table className={classes.tallyTable} data-testid="mistake-tally-table">
                <thead>
                  <tr>
                    <th scope="col" className={classes.tallyGameCol}>
                      {t("Files.FileType.Game")}
                    </th>
                    {tally.categories.map((cat) => (
                      <th
                        key={cat.id}
                        scope="col"
                        className={classes.tallyCatCol}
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
                  <tr className={classes.tallyTotalRow} data-testid="tally-row-total">
                    <th scope="row" className={classes.tallyGameCol}>
                      {`${t("Board.Database.StatsTable.Total")} (${tally.totalNotesInWindow})`}
                    </th>
                    {tally.categories.map((cat, idx) => {
                      const sum = tally.categoryTotals[idx] ?? 0;
                      return (
                        <td key={cat.id} className={classes.tallyCell}>
                          <TallyCellMeter
                            fraction={tallyScale > 0 && sum > 0 ? sum / tallyScale : null}
                            value={String(sum)}
                            muted={sum === 0}
                            data-testid={`tally-sum-${cat.id}`}
                          />
                        </td>
                      );
                    })}
                    {showUncategorized && (
                      <td className={classes.tallyCell}>
                        <TallyCellMeter
                          fraction={
                            tallyScale > 0 && tally.uncategorizedTotal > 0
                              ? tally.uncategorizedTotal / tallyScale
                              : null
                          }
                          value={String(tally.uncategorizedTotal)}
                          muted={tally.uncategorizedTotal === 0}
                          data-testid="tally-sum-uncategorized"
                        />
                      </td>
                    )}
                  </tr>

                  {tally.rows.map((row) => (
                    <tr key={row.analysisKey} data-testid={`tally-row-${row.analysisKey}`}>
                      <th scope="row" className={classes.tallyGameCol}>
                        <span className={classes.tallyGameName}>
                          {row.white || "?"} – {row.black || "?"}
                        </span>
                        {row.date && <span className={classes.tallyGameDate}>{row.date}</span>}
                      </th>
                      {tally.categories.map((cat, idx) => {
                        const count = row.categoryCounts[idx] ?? 0;
                        return (
                          <td key={cat.id} className={classes.tallyCell}>
                            <TallyCellMeter
                              soft
                              fraction={tallyScale > 0 && count > 0 ? count / tallyScale : null}
                              value={String(count)}
                              muted={count === 0}
                              data-testid={`tally-cell-${row.analysisKey}-${cat.id}`}
                            />
                          </td>
                        );
                      })}
                      {showUncategorized && (
                        <td className={classes.tallyCell}>
                          <TallyCellMeter
                            soft
                            fraction={
                              tallyScale > 0 && row.uncategorizedCount > 0
                                ? row.uncategorizedCount / tallyScale
                                : null
                            }
                            value={String(row.uncategorizedCount)}
                            muted={row.uncategorizedCount === 0}
                            data-testid={`tally-cell-${row.analysisKey}-uncategorized`}
                          />
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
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
