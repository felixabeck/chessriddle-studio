import { Button, Group, Loader, Stack, Text } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";
import { useAtomValue, useStore } from "jotai";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import SettingsSelect from "@/components/settings/SettingsSelect";
import { failureSentence } from "@/components/files/notifyError";
import { coachRouteSearch } from "@/routes/coach";
import { ownGamesIdentityAtom, sessionsAtom } from "@/state/atoms";
import { gameImportLastSourceAtom, initialGameImportSource } from "@/state/gameNoteImport";
import { effectiveOwnNames } from "@/state/ownGamesIdentity";
import { loadGameSources, resolveGameSourceCatalog } from "@/utils/coach/gameSources";
import { coachGamesViewAtom, coachSectionAtom } from "./coachPageState";

export type DatabaseRef = NonNullable<
  ReturnType<typeof resolveGameSourceCatalog>[number]["database"]
>;

/** One source of the player's games a game-note import can read from. */
export type GameImportSource = { sourceId: string; title: string; database: DatabaseRef };

type SourcesState =
  | { status: "loading" }
  | { status: "failed"; error: unknown }
  | { status: "ready"; sources: GameImportSource[] };

/**
 * The sources of the player's games, the one chosen and the player's names (Coach 5b, H1; shared
 * with the tracking-sheet import). The choice opens on the source the player last used while it
 * is still listed (step 8, R2.4); an unknown remembered value falls back to the first source
 * without rewriting it. `remember` stores the source a run starts with.
 */
export function useGameImportSources() {
  const store = useStore();
  const identity = useAtomValue(ownGamesIdentityAtom);
  const sessions = useAtomValue(sessionsAtom);
  const ownNames = useMemo(() => effectiveOwnNames(identity.names, sessions), [identity, sessions]);
  const [sources, setSources] = useState<SourcesState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [chosenSource, setChosenSource] = useState<string | null>(null);

  useEffect(() => {
    let ended = false;
    setSources({ status: "loading" });
    loadGameSources()
      .then((loaded) => {
        if (ended) return;
        const ready = resolveGameSourceCatalog({ ...loaded, sessions, identity }).flatMap((item) =>
          item.active && item.status === "ready" && item.database
            ? [{ sourceId: item.sourceId, title: item.title, database: item.database }]
            : [],
        );
        setSources({ status: "ready", sources: ready });
        setChosenSource((current) =>
          current && ready.some((source) => source.sourceId === current)
            ? current
            : initialGameImportSource(
                ready.map((source) => source.sourceId),
                store.get(gameImportLastSourceAtom),
              ),
        );
      })
      .catch((error) => {
        if (!ended) setSources({ status: "failed", error });
      });
    return () => {
      ended = true;
    };
  }, [identity, sessions, attempt, store]);

  // Memoised so a listing that depends on it starts again only for a new choice or a new load.
  const source = useMemo(
    () =>
      sources.status === "ready"
        ? (sources.sources.find((item) => item.sourceId === chosenSource) ?? null)
        : null,
    [sources, chosenSource],
  );

  return {
    sources,
    retry: () => setAttempt((value) => value + 1),
    chosenSource,
    setChosenSource,
    source,
    ownNames,
    hasNames: ownNames.size > 0,
    remember: (sourceId: string) => store.set(gameImportLastSourceAtom, sourceId),
  };
}

export type GameImportSourcesState = ReturnType<typeof useGameImportSources>;

/**
 * The states before a source can be chosen: loading, a failed load with a retry, and no names or
 * no sources with the way to My games. `null` once a source can be chosen.
 */
export function GameImportSourcesStatus({
  state,
  testIdPrefix,
  onClose,
}: {
  state: GameImportSourcesState;
  testIdPrefix: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const store = useStore();
  const navigate = useNavigate();
  const { sources } = state;
  const openMyGames = () => {
    onClose();
    store.set(coachSectionAtom, "games");
    store.set(coachGamesViewAtom, "setup");
    void navigate({ to: "/coach", search: coachRouteSearch("games"), replace: true });
  };

  if (sources.status === "loading") {
    return (
      <Group gap="xs" data-testid={`${testIdPrefix}-sources-loading`}>
        <Loader size="xs" aria-hidden />
        <Text size="sm" role="status">
          {t("Coach.GameImport.SourcesLoading")}
        </Text>
      </Group>
    );
  }
  if (sources.status === "failed") {
    return (
      <Stack gap="sm" data-testid={`${testIdPrefix}-sources-failed`}>
        <Text size="sm" c="danger" role="alert">
          {t("Coach.GameImport.SourcesFailed")} {failureSentence(sources.error, t, "database")}
        </Text>
        <Group>
          <Button variant="default" onClick={state.retry}>
            {t("Coach.Import.TryAgain")}
          </Button>
        </Group>
      </Stack>
    );
  }
  if (!state.hasNames || sources.sources.length === 0) {
    return (
      <Stack gap="sm" align="flex-start" data-testid={`${testIdPrefix}-no-games`}>
        <Text size="sm">
          {!state.hasNames ? t("Coach.GameImport.NoNames") : t("Coach.GameImport.NoSources")}
        </Text>
        <Button
          variant="default"
          onClick={openMyGames}
          data-testid={`${testIdPrefix}-open-my-games`}
        >
          {t("Coach.GameImport.OpenMyGames")}
        </Button>
      </Stack>
    );
  }
  return null;
}

/** The choice of a source, once `GameImportSourcesStatus` has nothing to say. */
export function GameImportSourceSelect({
  state,
  label,
  testId,
}: {
  state: GameImportSourcesState;
  label: string;
  testId: string;
}) {
  if (state.sources.status !== "ready") return null;
  return (
    <SettingsSelect
      label={label}
      allowDeselect={false}
      data={state.sources.sources.map((item) => ({ value: item.sourceId, label: item.title }))}
      value={state.chosenSource}
      onChange={(value) => value && state.setChosenSource(value)}
      data-testid={testId}
    />
  );
}
