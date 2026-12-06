import { Button, Group, Loader, Stack, Text, UnstyledButton } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { type Cache, type ScopedMutator, useSWRConfig } from "swr";
import type { DatabaseHandle, EloFill, PlayerEloGame } from "@/bindings";
import AppModal from "@/components/common/AppModal";
import { durabilityUncertainMessage } from "@/components/common/ConfirmModal";
import { refreshDatabaseGameQueriesOrNotify } from "@/components/databases/databaseMutation";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { errorUnlessCancelled, normalizeError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { normalizePlayerName } from "@/state/playerNameLinks";
import { databaseHandleKey } from "@/utils/db";
import { onlinePlatformOfSite } from "@/utils/onlineSite";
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

/**
 * The ratings to write for one player id in one database, and the database's game numbering they
 * were read under: a renumber in between makes the write refuse them.
 */
type PlannedFills = {
  source: RatingFillSource;
  playerId: number;
  numbering: string;
  fills: EloFill[];
};

/** A database's pages were read under different game numberings: it was renumbered meanwhile. */
class RenumberedDuringRead extends Error {}

/**
 * `missing` fills only the games without a rating. `replace` writes the system's rating over any
 * other one (a national or club rating too) in the player's over-the-board games: online games
 * keep theirs.
 */
export type RatingFillMode = "missing" | "replace";

/** Which sides the native page query lists for a mode. */
const PAGE_SCOPE = { missing: "missing", replace: "all" } as const;

/**
 * What a run found: the fills per player id, the games without a rating for their date or time
 * control (left as they are), and the online games a replacement skips.
 */
type RatingFillPlan = {
  planned: PlannedFills[];
  fillCount: number;
  skipped: number;
  online: number;
};

/**
 * The rating for each listed game from the history, by the same rule as Game info's suggestion.
 * A game without a rating for its date or time control is counted as skipped. A replacement also
 * skips online games and leaves out games that already hold the rating.
 */
export function ratingFillsFor(
  system: Pick<RatingSystem, "kindForGame">,
  history: RatingHistory,
  entries: readonly PlayerEloGame[],
  mode: RatingFillMode = "missing",
): { fills: EloFill[]; skipped: number; online: number } {
  const fills: EloFill[] = [];
  let skipped = 0;
  let online = 0;
  for (const entry of entries) {
    if (mode === "replace" && onlinePlatformOfSite(entry.site) !== null) {
      online += 1;
      continue;
    }
    const rating = ratingForGame(system, history, {
      date: entry.date,
      timeControl: entry.time_control,
    });
    if (!rating) skipped += 1;
    else if (entry.elo !== rating.rating) {
      fills.push({
        game_id: entry.game_id,
        side: entry.side,
        expected: entry.elo,
        elo: rating.rating,
      });
    }
  }
  return { fills, skipped, online };
}

/** The texts of one mode, with literal keys so extraction keeps them. */
function modeTexts(mode: RatingFillMode, t: TFunction, system: string) {
  return mode === "missing"
    ? {
        action: t("Databases.FIDE.FillMissing"),
        write: t("Databases.FIDE.Fill"),
        confirm: (count: number) => t("Databases.FIDE.FillConfirm", { system, count }),
        skipped: (count: number) => t("Databases.FIDE.FillSkipped", { system, count }),
        done: (count: number) => t("Databases.FIDE.Filled", { system, count }),
        nothingLeft: t("Databases.FIDE.NothingLeftToFill"),
        nothingToDo: (skipped: number) =>
          skipped === 0
            ? t("Databases.FIDE.NoMissingRatings")
            : t("Databases.FIDE.NothingToFill", { system, count: skipped }),
      }
    : {
        action: t("Databases.FIDE.ReplaceAll", { system }),
        write: t("Databases.FIDE.Replace"),
        confirm: (count: number) => t("Databases.FIDE.ReplaceConfirm", { system, count }),
        skipped: (count: number) => t("Databases.FIDE.ReplaceSkipped", { system, count }),
        done: (count: number) => t("Databases.FIDE.Replaced", { system, count }),
        nothingLeft: t("Databases.FIDE.NothingLeftToReplace"),
        nothingToDo: () => t("Databases.FIDE.NothingToReplace", { system }),
      };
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
  mode,
  plan,
  t,
  cache,
  mutate,
}: {
  system: RatingSystem;
  mode: RatingFillMode;
  plan: RatingFillPlan;
  t: TFunction;
  cache: Cache;
  mutate: ScopedMutator;
}): Promise<void> {
  const texts = modeTexts(mode, t, system.label);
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
          sourceFilled += await tauri.fillPlayerElos(
            source.file,
            entry.playerId,
            entry.numbering,
            batch,
          );
          wrote = true;
        }
      }
    } catch (error) {
      failed += 1;
      if (normalizeError(error).backendCategory === "stale-game") {
        notifications.show({
          color: "danger",
          title: failedTitle,
          message: t("Databases.FIDE.Renumbered"),
        });
      } else if (normalizeError(error).backendCategory === "durability") {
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
    notifications.show({ color: "success", title: texts.action, message: texts.done(filled) });
  } else if (failed === 0) {
    notifications.show({ title: texts.action, message: texts.nothingLeft });
  }
}

/**
 * "Fill missing ratings" and "Replace ratings with FIDE" for a card whose player is linked in the
 * rating system: the linked player's rating at each game's date goes into every game of theirs
 * without a rating (`missing`), or into every over-the-board game whose rating differs
 * (`replace`), after a confirmation naming the counts. Nothing is shown without a link or without
 * a writable database.
 *
 * One run belongs to the player name, the linked ID and the databases it started with: the inner
 * part is keyed by them, so a switched player, a changed or removed link, other databases or a
 * closed card end the reading and close the confirmation. A confirmed write is a job of the fill
 * registry under that identity, shared by both modes, so the card's two actions stay busy while
 * either writes, also after a remount.
 */
export function RatingFillAction({
  system,
  playerName,
  sources,
  mode = "missing",
}: {
  system: RatingSystem;
  playerName: string;
  /** The card's databases that can be written; linked collections are never among them. */
  sources: readonly RatingFillSource[];
  mode?: RatingFillMode;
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
  return (
    <FillRun
      key={identity}
      identity={identity}
      system={system}
      id={id}
      sources={sources}
      mode={mode}
    />
  );
}

type Phase = { kind: "idle" } | { kind: "loading" } | { kind: "confirm"; plan: RatingFillPlan };

function FillRun({
  identity,
  system,
  id,
  sources,
  mode,
}: {
  identity: string;
  system: RatingSystem;
  id: string;
  sources: readonly RatingFillSource[];
  mode: RatingFillMode;
}) {
  const { t } = useTranslation();
  const texts = modeTexts(mode, t, system.label);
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
    let online = 0;
    let readSources = 0;
    for (const source of sources) {
      const found: PlannedFills[] = [];
      let sourceSkipped = 0;
      let sourceOnline = 0;
      try {
        // Every page of one database must come from the same game numbering.
        let numbering: string | null = null;
        for (const playerId of source.playerIds) {
          const fills: EloFill[] = [];
          let after: number | null = null;
          do {
            const page = await tauri.getPlayerEloGames(
              source.file,
              playerId,
              PAGE_SCOPE[mode],
              after,
              { signal: controller.signal },
            );
            if (!current()) return;
            if (numbering !== null && page.numbering !== numbering)
              throw new RenumberedDuringRead();
            numbering = page.numbering;
            const result = ratingFillsFor(system, history, page.entries, mode);
            fills.push(...result.fills);
            sourceSkipped += result.skipped;
            sourceOnline += result.online;
            after = page.next_after;
          } while (after !== null);
          if (fills.length > 0 && numbering !== null)
            found.push({ source, playerId, numbering, fills });
        }
      } catch (error) {
        if (!current()) return;
        if (error instanceof RenumberedDuringRead) {
          notifications.show({
            color: "danger",
            title: t("Databases.FIDE.FillSourceFailed", { database: source.databaseTitle }),
            message: t("Databases.FIDE.Renumbered"),
          });
          continue;
        }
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
      online += sourceOnline;
    }
    reads.current = null;
    if (readSources === 0) {
      finish({ kind: "idle" });
      return;
    }
    const fillCount = planned.reduce((sum, entry) => sum + entry.fills.length, 0);
    if (fillCount === 0) {
      notifications.show({ title: texts.action, message: texts.nothingToDo(skipped) });
      finish({ kind: "idle" });
      return;
    }
    finish({ kind: "confirm", plan: { planned, fillCount, skipped, online } });
  }

  function confirm(plan: RatingFillPlan) {
    started.current = false;
    setPhase({ kind: "idle" });
    void runRatingFillJob(identity, () =>
      writeRatingFills({ system, mode, plan, t, cache, mutate }),
    );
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
        data-fill-missing-ratings={mode === "missing" ? system.id : undefined}
        data-replace-ratings={mode === "replace" ? system.id : undefined}
        style={{ alignSelf: "center" }}
      >
        <Group gap={4} wrap="nowrap">
          {busy && <Loader size={12} />}
          <Text size="sm" c="var(--mantine-primary-color-filled)">
            {texts.action}
          </Text>
        </Group>
      </UnstyledButton>
      <AppModal opened={plan !== null} onClose={cancel} title={texts.action}>
        {plan && (
          <Stack>
            <Text>{texts.confirm(plan.fillCount)}</Text>
            {plan.skipped > 0 && (
              <Text c="dimmed" size="sm">
                {texts.skipped(plan.skipped)}
              </Text>
            )}
            {plan.online > 0 && (
              <Text c="dimmed" size="sm">
                {t("Databases.FIDE.ReplaceSkippedOnline", { count: plan.online })}
              </Text>
            )}
            <Group justify="right">
              <Button variant="default" onClick={cancel}>
                {t("Common.Cancel")}
              </Button>
              {/* The card's other action may be writing the same games: wait for it. */}
              <Button onClick={() => confirm(plan)} disabled={writing}>
                {texts.write}
              </Button>
            </Group>
          </Stack>
        )}
      </AppModal>
    </>
  );
}
