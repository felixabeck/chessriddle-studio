import { Button, Group, Loader, Stack, Text, UnstyledButton } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type Cache, type ScopedMutator, useSWRConfig } from "swr";
import type { DatabaseHandle, EloFill, MissingEloGame } from "@/bindings";
import AppModal from "@/components/common/AppModal";
import { durabilityUncertainMessage } from "@/components/common/ConfirmModal";
import { refreshDatabaseGameQueriesOrNotify } from "@/components/databases/databaseMutation";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { errorUnlessCancelled, normalizeError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { normalizePlayerName } from "@/state/playerNameLinks";
import { databaseHandleKey } from "@/utils/db";
import type { RatingHistory, RatingSystem } from "./index";
import { ratingForGame } from "./ratingAtGame";
import { runRatingFillJob, useRatingFillRunning } from "./ratingFillJobs";
import { useLinkedRatingId } from "./useRatings";

/** A database the card's player has games in, with the player's ids there and its title. */
export type RatingFillSource = {
  file: DatabaseHandle;
  playerIds: readonly number[];
  databaseTitle: string;
};

/** The most fills one native call writes (`MAX_ELO_FILLS` in `player_elo_fill.rs`). */
export const RATING_FILL_BATCH = 5_000;

/** The ratings to write for one player id in one database. */
type PlannedFills = { source: RatingFillSource; playerId: number; fills: EloFill[] };

/** What a run found: the fills per player id, and the games left empty for lack of a rating. */
type RatingFillPlan = { planned: PlannedFills[]; fillCount: number; skipped: number };

/**
 * The rating for each listed game from the history, by the same rule as Game info's suggestion.
 * A game without a rating for its date or time control is counted as skipped.
 */
export function ratingFillsFor(
  system: Pick<RatingSystem, "kindForGame">,
  history: RatingHistory,
  entries: readonly MissingEloGame[],
): { fills: EloFill[]; skipped: number } {
  const fills: EloFill[] = [];
  let skipped = 0;
  for (const entry of entries) {
    const rating = ratingForGame(system, history, {
      date: entry.date,
      timeControl: entry.time_control,
    });
    if (rating) fills.push({ game_id: entry.game_id, side: entry.side, elo: rating.rating });
    else skipped += 1;
  }
  return { fills, skipped };
}

/** Splits fills into native calls of at most [`RATING_FILL_BATCH`] each. */
export function ratingFillBatches(fills: readonly EloFill[]): EloFill[][] {
  const batches: EloFill[][] = [];
  for (let start = 0; start < fills.length; start += RATING_FILL_BATCH) {
    batches.push(fills.slice(start, start + RATING_FILL_BATCH));
  }
  return batches;
}

/**
 * Writes a confirmed plan, database by database, and reports the outcome. It runs as a job of the
 * fill registry, not of the card: its own writes reload the card's data and remount the card, and
 * the outcome belongs to the user either way. A failed batch stops the rest of its database; the
 * other databases continue.
 */
async function writeRatingFills({
  system,
  plan,
  t,
  cache,
  mutate,
}: {
  system: RatingSystem;
  plan: RatingFillPlan;
  t: TFunction;
  cache: Cache;
  mutate: ScopedMutator;
}): Promise<void> {
  let filled = 0;
  let failed = 0;
  const bySource = new Map<string, { source: RatingFillSource; entries: PlannedFills[] }>();
  for (const entry of plan.planned) {
    const key = databaseHandleKey(entry.source.file);
    const group = bySource.get(key) ?? { source: entry.source, entries: [] };
    group.entries.push(entry);
    bySource.set(key, group);
  }
  for (const { source, entries } of bySource.values()) {
    const failedTitle = t("Databases.FIDE.FillSourceFailed", { database: source.databaseTitle });
    let sourceFilled = 0;
    let wrote = false;
    try {
      for (const entry of entries) {
        for (const batch of ratingFillBatches(entry.fills)) {
          sourceFilled += await tauri.fillPlayerElos(source.file, entry.playerId, batch);
          wrote = true;
        }
      }
    } catch (error) {
      failed += 1;
      if (normalizeError(error).backendCategory === "durability") {
        wrote = true;
        notifications.show({
          color: "warning",
          title: failedTitle,
          message: durabilityUncertainMessage(t),
        });
      } else if (sourceFilled > 0) {
        notifyUnlessCancelled(
          t("Databases.FIDE.FillStoppedAfter", {
            database: source.databaseTitle,
            count: sourceFilled,
          }),
          error,
          "database",
        );
      } else {
        notifyUnlessCancelled(failedTitle, error, "database");
      }
    }
    filled += sourceFilled;
    if (wrote) {
      await refreshDatabaseGameQueriesOrNotify({
        file: source.file,
        cache,
        mutate,
        refreshFailedTitle: t("Databases.FIDE.FilledRefreshFailed"),
      });
    }
  }
  if (filled > 0) {
    notifications.show({
      color: "success",
      title: t("Databases.FIDE.FillMissing"),
      message: t("Databases.FIDE.Filled", { system: system.label, count: filled }),
    });
  } else if (failed === 0) {
    notifications.show({
      title: t("Databases.FIDE.FillMissing"),
      message: t("Databases.FIDE.NothingLeftToFill"),
    });
  }
}

/**
 * "Fill missing ratings" for a card whose player is linked in the rating system: the linked
 * player's rating at each game's date goes into every game of theirs without a rating, after a
 * confirmation naming the count. Nothing is shown without a link or without a writable database.
 *
 * One run belongs to the player name, the linked ID and the databases it started with: the inner
 * part is keyed by them, so a switched player, a changed or removed link, other databases or a
 * closed card end the reading and close the confirmation. A confirmed write is a job of the fill
 * registry under that identity, so the card stays busy while it writes, also after a remount.
 */
export function FillMissingRatings({
  system,
  playerName,
  sources,
}: {
  system: RatingSystem;
  playerName: string;
  /** The card's databases that can be written; linked collections are never among them. */
  sources: readonly RatingFillSource[];
}) {
  const id = useLinkedRatingId(system, playerName);
  if (id === undefined || !system.history || sources.length === 0) return null;
  const identity = [
    system.id,
    normalizePlayerName(playerName),
    id,
    ...sources.map(
      (source) =>
        `${databaseHandleKey(source.file)}:${[...source.playerIds].sort((a, b) => a - b).join(",")}`,
    ),
  ].join("|");
  return <FillRun key={identity} identity={identity} system={system} id={id} sources={sources} />;
}

type Phase = { kind: "idle" } | { kind: "loading" } | { kind: "confirm"; plan: RatingFillPlan };

function FillRun({
  identity,
  system,
  id,
  sources,
}: {
  identity: string;
  system: RatingSystem;
  id: string;
  sources: readonly RatingFillSource[];
}) {
  const { t } = useTranslation();
  const { cache, mutate } = useSWRConfig();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const writing = useRatingFillRunning(identity);
  const alive = useRef(true);
  // Set synchronously, so a second click before the next render starts nothing.
  const started = useRef(false);
  const reads = useRef<AbortController | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      reads.current?.abort();
    };
  }, []);

  async function load() {
    if (started.current || writing) return;
    started.current = true;
    setPhase({ kind: "loading" });
    const controller = new AbortController();
    reads.current = controller;
    const current = () => alive.current && !controller.signal.aborted;
    const finish = (next: Phase) => {
      started.current = next.kind !== "idle";
      setPhase(next);
    };

    let history: RatingHistory;
    try {
      history = await system.history!(id);
    } catch (error) {
      if (!current()) return;
      notifyUnlessCancelled(t("Databases.FIDE.HistoryFailed"), error);
      finish({ kind: "idle" });
      return;
    }
    if (!current()) return;

    const planned: PlannedFills[] = [];
    let skipped = 0;
    let readSources = 0;
    for (const source of sources) {
      const found: PlannedFills[] = [];
      let sourceSkipped = 0;
      try {
        for (const playerId of source.playerIds) {
          const fills: EloFill[] = [];
          let after: number | null = null;
          do {
            const page = await tauri.getPlayerMissingEloGames(source.file, playerId, after, {
              signal: controller.signal,
            });
            if (!current()) return;
            const result = ratingFillsFor(system, history, page.entries);
            fills.push(...result.fills);
            sourceSkipped += result.skipped;
            after = page.next_after;
          } while (after !== null);
          if (fills.length > 0) found.push({ source, playerId, fills });
        }
      } catch (error) {
        if (!current()) return;
        if (errorUnlessCancelled(error) === null) {
          finish({ kind: "idle" });
          return;
        }
        notifyUnlessCancelled(
          t("Databases.FIDE.FillSourceFailed", { database: source.databaseTitle }),
          error,
          "database",
        );
        continue;
      }
      readSources += 1;
      planned.push(...found);
      skipped += sourceSkipped;
    }
    reads.current = null;
    if (readSources === 0) {
      finish({ kind: "idle" });
      return;
    }
    const fillCount = planned.reduce((sum, entry) => sum + entry.fills.length, 0);
    if (fillCount === 0) {
      notifications.show({
        title: t("Databases.FIDE.FillMissing"),
        message:
          skipped === 0
            ? t("Databases.FIDE.NoMissingRatings")
            : t("Databases.FIDE.NothingToFill", { system: system.label, count: skipped }),
      });
      finish({ kind: "idle" });
      return;
    }
    finish({ kind: "confirm", plan: { planned, fillCount, skipped } });
  }

  function confirm(plan: RatingFillPlan) {
    started.current = false;
    setPhase({ kind: "idle" });
    void runRatingFillJob(identity, () => writeRatingFills({ system, plan, t, cache, mutate }));
  }

  function cancel() {
    started.current = false;
    setPhase({ kind: "idle" });
  }

  const busy = phase.kind === "loading" || writing;
  const plan = phase.kind === "confirm" ? phase.plan : null;

  return (
    <>
      <UnstyledButton
        onClick={() => void load()}
        disabled={phase.kind !== "idle" || writing}
        aria-busy={busy}
        data-fill-missing-ratings={system.id}
        style={{ alignSelf: "center" }}
      >
        <Group gap={4} wrap="nowrap">
          {busy && <Loader size={12} />}
          <Text size="sm" c="var(--mantine-primary-color-filled)">
            {t("Databases.FIDE.FillMissing")}
          </Text>
        </Group>
      </UnstyledButton>
      <AppModal opened={plan !== null} onClose={cancel} title={t("Databases.FIDE.FillMissing")}>
        {plan && (
          <Stack>
            <Text>
              {t("Databases.FIDE.FillConfirm", { system: system.label, count: plan.fillCount })}
            </Text>
            {plan.skipped > 0 && (
              <Text c="dimmed" size="sm">
                {t("Databases.FIDE.FillSkipped", { system: system.label, count: plan.skipped })}
              </Text>
            )}
            <Group justify="right">
              <Button variant="default" onClick={cancel}>
                {t("Common.Cancel")}
              </Button>
              <Button onClick={() => confirm(plan)}>{t("Databases.FIDE.Fill")}</Button>
            </Group>
          </Stack>
        )}
      </AppModal>
    </>
  );
}
