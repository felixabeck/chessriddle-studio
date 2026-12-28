import {
  Alert,
  Button,
  Badge,
  Card,
  Group,
  Progress,
  SimpleGrid,
  Stack,
  Text,
  Tooltip,
  useMatches,
} from "@mantine/core";
import { CollectionMigration } from "@/components/library/LinkedCollection";
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  CircleCheckBig,
  Download,
  type LucideProps,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { useAtomValue, useStore } from "jotai";
import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { DATABASE_LIST_KEY, refreshDatabaseList } from "@/hooks/useDatabaseList";
import { useProgress } from "@/hooks/useProgress";
import type { AccountCompletion, FileWorkspaceHandle } from "@/bindings";
import { GamesLoadedProgress } from "@/components/common/GamesLoadedProgress";
import { IconAction } from "@/components/common/IconAction";
import { notifyUnlessCancelled, runUnlessCancelled } from "@/components/files/notifyError";
import {
  accountDownloadsInFlightAtom,
  accountDownloadsStartedEmptyAtom,
  accountCompletionsAtom,
} from "@/state/atoms";
import { accountCompletionKey, observeAccountCompletions } from "@/state/accountCompletions";
import { downloadAccountGames } from "@/state/accountDownload";
import { accountFetchStatesAtom, clearAccountFetchProblem } from "@/state/accountFetchProblems";
import type { ManagedDatabaseInfo } from "@/utils/db";
import type { AccountDatabaseIssue } from "./accountDatabase";
import { ensureFileWorkspace } from "@/utils/files";
import { capitalize } from "@/utils/format";
import { AccountFetchNotice } from "./AccountFetchNotice";
import { SiteLogo } from "./SiteLogo";

interface AccountCardProps {
  type: "lichess" | "chesscom";
  database: ManagedDatabaseInfo | null;
  title: string;
  /** Canonical provider identity, independent of cached profile display spelling. */
  accountUsername?: string;
  associationIssue?: AccountDatabaseIssue;
  associationPending?: boolean;
  updatedAt: number;
  total: number;
  stats: {
    value: number;
    label: string;
    diff?: number;
  }[];
  logout: () => void | Promise<void>;
  reload: () => void | Promise<void>;
  authenticated?: boolean;
  accountHandle?: string;
}

/**
 * An account with no games at all leaves the total at zero. The unguarded
 * division rendered `aria-valuenow="NaN"` and a `NaN%` bar width, which Axe
 * reports as an invalid ARIA attribute value.
 */
export function downloadProgressPercent(downloaded: number, total: number): number {
  return total === 0 ? 0 : (downloaded / total) * 100;
}

export function AccountCard({
  type,
  database,
  title,
  accountUsername = title,
  associationIssue,
  associationPending = false,
  updatedAt,
  total,
  stats,
  logout,
  reload,
  authenticated,
  accountHandle,
}: AccountCardProps) {
  const horizontalInset = useMatches({
    base: "var(--mantine-spacing-xs)",
    xs: "var(--mantine-spacing-lg)",
  });
  const { t, i18n } = useTranslation();
  const { mutate } = useSWRConfig();
  const databaseOwner = useNativeRequestOwner(DATABASE_LIST_KEY);
  const accountKey = accountCompletionKey({ provider: type, account: accountUsername });
  const store = useStore();
  const items = stats.map((stat) => {
    let color = "gray";
    let DiffIcon: React.FC<LucideProps> = ArrowRight;
    if (stat.diff) {
      const sign = Math.sign(stat.diff);
      if (sign === 1) {
        DiffIcon = ArrowUpRight;
        color = "success";
      } else {
        DiffIcon = ArrowDownRight;
        color = "danger";
      }
    }
    return (
      <Group key={stat.label} justify="space-between" wrap="wrap" miw={0}>
        <Text size="xs" c="dimmed" fw={700} tt="uppercase" miw={0} className="wrap-anywhere">
          {capitalize(stat.label)}
        </Text>
        <Group gap={4}>
          {stat.diff !== undefined && stat.diff !== 0 && (
            <Badge color={color} variant="light" size="xs" leftSection={<DiffIcon size="0.8rem" />}>
              {Math.abs(stat.diff)}
            </Badge>
          )}
          <Text fw={700} size="sm">
            {stat.value}
          </Text>
        </Group>
      </Group>
    );
  });
  const downloadsInFlight = useAtomValue(accountDownloadsInFlightAtom);
  const startedEmpty = useAtomValue(accountDownloadsStartedEmptyAtom);
  const completions = useAtomValue(accountCompletionsAtom);
  const retained = completions.get(accountKey);
  const pending = downloadsInFlight.has(accountKey) || retained?.outcome.state === "running";
  const [retainedCount, setRetainedCount] = useState<{
    runKey: string;
    count: number;
  } | null>(null);
  const [migrationWorkspace, setMigrationWorkspace] = useState<FileWorkspaceHandle | null>(null);
  const [collectionNotice, setCollectionNotice] = useState(false);

  function activeProgressTicket(
    current: AccountCompletion | undefined,
    inFlight: ReadonlyMap<string, string | null>,
  ): { id: string; runKey: string } | null {
    if (current?.outcome.state === "running") {
      return { id: current.progressId, runKey: `${current.id}:${current.attempt}` };
    }
    const fallback = inFlight.get(accountKey);
    return typeof fallback === "string" ? { id: fallback, runKey: `ticket:${fallback}` } : null;
  }

  const currentTicket = activeProgressTicket(retained, downloadsInFlight);
  const { item: progressItem } = useProgress(pending ? (currentTicket?.id ?? null) : null);

  const runKey = currentTicket?.runKey ?? null;
  const itemCount =
    pending &&
    currentTicket !== null &&
    progressItem !== null &&
    progressItem.id === currentTicket.id &&
    !progressItem.finished &&
    progressItem.state === "running" &&
    progressItem.count !== null &&
    progressItem.count !== undefined
      ? progressItem.count
      : null;
  const savedRunCount =
    pending && runKey !== null && retainedCount?.runKey === runKey ? retainedCount.count : null;
  const liveCount =
    itemCount !== null && savedRunCount !== null
      ? Math.max(itemCount, savedRunCount)
      : (itemCount ?? savedRunCount);

  useEffect(() => {
    if (!pending || runKey === null) {
      setRetainedCount(null);
      return;
    }
    if (itemCount !== null) {
      setRetainedCount((previous) => {
        if (previous?.runKey === runKey && previous.count >= itemCount) return previous;
        return { runKey, count: itemCount };
      });
    }
  }, [pending, runKey, itemCount]);

  const showTotal = startedEmpty.has(accountKey);

  const downloadedGames = database?.type === "success" ? database.game_count : 0;
  const effectiveTotal = Math.max(total, downloadedGames);

  const fetchProblem = useAtomValue(accountFetchStatesAtom).get(accountKey)?.problem;

  async function refreshDatabases(): Promise<void> {
    // Supersede older listings, publish an owned fresh read, then let SWR revalidate mounted
    // consumers after mutation settles, including a remount that retired the refresh read.
    await refreshDatabaseList(databaseOwner!, mutate);
  }

  const refreshRef = useRef(refreshDatabases);
  refreshRef.current = refreshDatabases;
  useEffect(
    () =>
      observeAccountCompletions(store, accountKey, {
        refresh: () => refreshRef.current(),
        collectionNotice: setCollectionNotice,
      }),
    [store, accountKey],
  );

  return (
    <Card
      withBorder
      radius="md"
      padding="lg"
      styles={{
        root: { paddingInline: horizontalInset },
        section: {
          paddingInline: horizontalInset,
          marginInline: `calc(${horizontalInset} * -1)`,
        },
      }}
    >
      <Card.Section withBorder inheritPadding py="xs">
        <Group justify="space-between">
          <Group wrap="wrap" miw={0}>
            <SiteLogo site={type} />
            <Text fw={600} size="sm" miw={0} className="wrap-anywhere">
              {title}
            </Text>
            {type === "lichess" && authenticated && (
              <Tooltip label={t("Home.Accounts.Authenticated")}>
                <Text c="success" lh={0} style={{ cursor: "default" }}>
                  <CircleCheckBig size="1.1rem" />
                </Text>
              </Tooltip>
            )}
          </Group>
          <Group gap={4}>
            <IconAction
              label={t("Home.Accounts.UpdateStats")}
              variant="subtle"
              color="gray"
              onClick={() =>
                void runUnlessCancelled(t("Common.Error"), async () => {
                  await reload();
                })
              }
            >
              <RefreshCw size="1rem" />
            </IconAction>
            <IconAction
              label={t("Home.Accounts.DownloadGames")}
              variant="subtle"
              color="gray"
              pending={pending}
              disabled={pending || !!associationIssue || associationPending}
              onClick={async () => {
                if (associationIssue || associationPending) return;
                try {
                  const result = await downloadAccountGames(
                    store,
                    {
                      provider: type,
                      username: accountUsername,
                      title,
                      handle: accountHandle,
                      database,
                    },
                    { mutate },
                  );
                  if (result.status === "migration-required")
                    setMigrationWorkspace(result.workspace);
                } catch (cause) {
                  notifyUnlessCancelled(t("Common.Error"), cause, "database");
                }
              }}
            >
              <Download size="1rem" />
            </IconAction>
            <IconAction
              label={t("Home.Accounts.RemoveAccount")}
              variant="subtle"
              color="danger"
              onClick={() =>
                void runUnlessCancelled(t("Common.Error"), async () => {
                  await logout();
                })
              }
            >
              <Trash2 size="1rem" />
            </IconAction>
          </Group>
        </Group>
      </Card.Section>

      <Card.Section inheritPadding py="md">
        {associationIssue && (
          <Alert
            color="warning"
            px={0}
            miw={0}
            className="wrap-anywhere"
            styles={{ body: { minWidth: 0 }, message: { minWidth: 0 } }}
          >
            <Text>{t("Home.Accounts.HistoryUnavailable")}</Text>
            {associationIssue.filenames.length > 0 && (
              <Text className="wrap-anywhere">{associationIssue.filenames.join(", ")}</Text>
            )}
            {associationIssue.error && <Text>{associationIssue.error}</Text>}
            <Button
              variant="subtle"
              className="wrap-button"
              px={0}
              miw={0}
              maw="100%"
              disabled={associationPending}
              onClick={() => void runUnlessCancelled(t("Common.Error"), refreshDatabases)}
            >
              {t("Common.Retry")}
            </Button>
          </Alert>
        )}
        {database?.type === "error" && <Alert color="warning">{database.error}</Alert>}
        {collectionNotice && <Alert color="warning">{t("Collections.CommittedPending")}</Alert>}
        {migrationWorkspace && database?.type === "success" && (
          <CollectionMigration
            opened
            onClose={() => setMigrationWorkspace(null)}
            database={database}
            workspace={migrationWorkspace}
            files={[]}
            account={{ provider: type, account: accountUsername }}
            onAnswered={() => clearAccountFetchProblem(store, accountKey)}
            onComplete={async () => {
              await refreshDatabases();
            }}
          />
        )}
        <SimpleGrid cols={1} spacing="xs">
          {items}
        </SimpleGrid>
      </Card.Section>

      <Card.Section inheritPadding pb="sm">
        <Stack gap={4}>
          {pending ? (
            <GamesLoadedProgress
              count={liveCount}
              total={showTotal ? total : undefined}
              phase="running"
            />
          ) : (
            <>
              <Group justify="space-between">
                <Text size="xs" c="dimmed">
                  {t("Common.Games")}
                </Text>
                <Text size="xs" fw={500} miw={0} className="wrap-anywhere">
                  {associationIssue || database?.type === "error"
                    ? t("Common.Unknown")
                    : `${downloadedGames} / ${effectiveTotal}`}
                </Text>
              </Group>
              <Progress
                // An account with no games at all makes `effectiveTotal` zero; the
                // unguarded division rendered `aria-valuenow="NaN"` and a NaN width.
                value={downloadProgressPercent(downloadedGames, effectiveTotal)}
                // Mantine puts `role="progressbar"` on the inner section and forwards
                // `aria-label` to it, so the bar is named rather than anonymous.
                aria-label={t("Home.Accounts.GamesProgress", {
                  downloaded: downloadedGames,
                  total: effectiveTotal,
                })}
                size="sm"
              />
            </>
          )}
          <Group justify="space-between" mt={4}>
            <Text size="xs" c="dimmed" miw={0} className="wrap-anywhere">
              {t("Home.Accounts.LastUpdate", {
                date: new Date(updatedAt).toLocaleDateString(i18n.language),
                interpolation: { escapeValue: false },
              })}
            </Text>
          </Group>
          {fetchProblem && (
            <AccountFetchNotice
              problem={fetchProblem}
              type={type}
              username={accountUsername}
              onLink={async () => setMigrationWorkspace(await ensureFileWorkspace())}
            />
          )}
        </Stack>
      </Card.Section>
    </Card>
  );
}
