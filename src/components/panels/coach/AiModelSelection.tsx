import { Alert, Anchor, Button, Group, Select, Stack, Text } from "@mantine/core";
import { useAtom, useAtomValue } from "jotai";
import { ChevronDown, MessageSquarePlus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CoachError, ConnectionSummary, ModelInfo } from "@/bindings";
import AppPopover from "@/components/common/AppPopover";
import { IconAction } from "@/components/common/IconAction";
import {
  COACH_EFFORT_LEVELS,
  coachConnectionProblem,
  coachConnectionsAtom,
  coachEffortLevels,
  coachModelsAtom,
  coachSelectionAtom,
  effectiveCoachConnection,
  effectiveCoachSelection,
  openCoachUsage,
  selectCoachConnection,
  type CoachConnectionsState,
  type CoachModelsState,
  type CoachSelection,
  type EffectiveCoachSelection,
} from "@/state/coach";
import buttonClasses from "@/styles/Button.module.css";
import classes from "./CoachPanel.module.css";
import { coachModelCatalog, type ModelCatalog, type ModelNote } from "./modelCatalog";

/** The effort selector's entry for "send no effort level". */
const PROVIDER_DEFAULT = "provider-default";
/** Its entry for "none chosen" where the Coach and the Assistant then use different levels. */
const PANEL_DEFAULTS = "panel-defaults";

export type AiModelSelectionState = {
  connectionsState: CoachConnectionsState;
  reloadConnections: () => Promise<void>;
  connections: ConnectionSummary[];
  connection: string | null;
  modelsState: CoachModelsState;
  /**
   * Why no model can answer although one is chosen: the chosen connection is not ready (its
   * sign-in ended, it needs repair, or the keyring did not answer for it), or its model list could
   * not be read. `null` while that is tried again.
   */
  problem: CoachError | null;
  /** The chosen connection or its model list is being read; a model may be there in a moment. */
  connecting: boolean;
  /** Set only while there is a `problem`: tries the connection again. */
  reconnect: (() => void) | undefined;
  /**
   * Whether the chosen connection's model list is settled enough to take a start request: no
   * connection is chosen and the keyring is not asked for them again, its list is ready, or it failed and a read this hook started has
   * answered since. A failure from before this panel mounted is not settled: the panel's own read
   * may still bring the list (plan 13, T1).
   */
  modelsSettled: boolean;
  /** The models the selector offers (`coachModelCatalog`), `null` while the list is not loaded. */
  models: ModelInfo[] | null;
  /** The recommended models among them, best first; empty while the list is not loaded. */
  recommended: ModelCatalog["recommended"];
  chosen: EffectiveCoachSelection;
  /** The effort in effect in a panel that prefers this level when the user chose none. */
  effortPreferring: (level: string) => string | null;
  selection: CoachSelection;
  setSelection: (next: CoachSelection) => void;
};

/**
 * The connection, model list and selection in effect: the ready connections, the effective one (a
 * sole connection counts as chosen without a click, so the model list is matched to it, not only
 * to the stored one), its model catalog, and the selection checked against both, with the
 * connection's recommended model while none is chosen. The catalog is kept while its inputs stay,
 * so `chosen.model` keeps its identity between renders. `storedProblem` says why the stored
 * connection is not ready, `null` while it is, none is stored or it was removed.
 */
function useResolvedAiSelection(
  connectionsState: CoachConnectionsState,
  modelsState: CoachModelsState,
  selection: CoachSelection,
  defaultEffort: string | undefined,
) {
  const listedConnections = useMemo(
    () => (connectionsState.status === "ready" ? connectionsState.connections : []),
    [connectionsState],
  );
  const connections = useMemo(
    () => listedConnections.filter((connection) => connection.status === "ready"),
    [listedConnections],
  );
  const stored = listedConnections.find((listed) => listed.handle === selection.connection);
  const storedProblem = stored ? coachConnectionProblem(stored) : null;
  const effective = effectiveCoachConnection(selection.connection, listedConnections);
  const connection = effective?.handle ?? null;
  const listed =
    modelsState.status === "ready" && modelsState.connection === connection
      ? modelsState.models
      : null;
  const catalog = useMemo(
    () => (listed ? coachModelCatalog(effective, listed) : null),
    [effective, listed],
  );
  const choosePreferring = (effort: string | undefined) =>
    effectiveCoachSelection(
      selection,
      listedConnections,
      catalog?.models ?? null,
      catalog?.startingEffort ?? effort,
      catalog?.defaultModel ?? null,
    );
  return {
    connections,
    connection,
    storedProblem,
    catalog,
    chosen: choosePreferring(defaultEffort),
    effortPreferring: (level: string) => choosePreferring(level).effort,
  };
}

/**
 * Shared connection, model and effort selection for the Coach and the Assistant.
 * Both panels read and write the same persisted `coachSelectionAtom`. `defaultEffort` is the level
 * the panel uses when the user chose none (the personal Coach prefers `high`), unless the connection
 * has its own (`startingEffort`: ChatGPT and Gemini start at medium everywhere); the effort shown and the
 * effort sent both come from `chosen`.
 */
export function useAiModelSelection({
  defaultEffort,
}: { defaultEffort?: string } = {}): AiModelSelectionState {
  const [connectionsState, reloadConnections] = useAtom(coachConnectionsAtom);
  const [modelsState, loadModels] = useAtom(coachModelsAtom);
  const [selection, setSelection] = useAtom(coachSelectionAtom);
  const { connections, connection, storedProblem, catalog, chosen, effortPreferring } =
    useResolvedAiSelection(connectionsState, modelsState, selection, defaultEffort);
  const models = catalog?.models ?? null;
  const modelsError =
    connection !== null && modelsState.status === "failed" && modelsState.connection === connection
      ? modelsState.error
      : null;

  // The connection for which the newest model list read this hook started has answered. Only the
  // newest read counts: an older one that answers late must not name its connection.
  const [answeredFor, setAnsweredFor] = useState<string | null>(null);
  const mounted = useRef(true);
  const newestRead = useRef(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const readModels = useCallback(
    (handle: string | null) => {
      const read = ++newestRead.current;
      return loadModels(handle).then(() => {
        if (mounted.current && read === newestRead.current) setAnsweredFor(handle);
      });
    },
    [loadModels],
  );
  const [reconnecting, setReconnecting] = useState(false);
  // The keyring did not answer for the connections, and it is asked again.
  const retryingList =
    reconnecting || (connectionsState.status !== "loading" && connectionsState.retrying === true);
  const retryingConnection = storedProblem === "storage" && retryingList;
  // A read that was superseded answers without writing the state, so the state's connection and
  // status decide as well, not the answer alone.
  const modelsSettled =
    (connection === null && !retryingList) ||
    (connection !== null &&
      modelsState.connection === connection &&
      (modelsState.status === "ready" ||
        (modelsState.status === "failed" && answeredFor === connection)));

  // The model list belongs to the chosen connection; it is read when that changes.
  useEffect(() => {
    void readModels(connection);
  }, [connection, readModels]);

  const problem = reconnecting || retryingConnection ? null : (storedProblem ?? modelsError);
  const reconnect = () => {
    setReconnecting(true);
    void (storedProblem ? reloadConnections() : readModels(connection)).finally(() => {
      if (mounted.current) setReconnecting(false);
    });
  };

  return {
    connectionsState,
    reloadConnections,
    connections,
    connection,
    modelsState,
    problem,
    connecting:
      reconnecting ||
      retryingConnection ||
      (connection !== null && models === null && modelsError === null),
    reconnect: problem === null ? undefined : reconnect,
    modelsSettled,
    models,
    recommended: catalog?.recommended ?? [],
    chosen,
    effortPreferring,
    selection,
    setSelection,
  };
}

/**
 * Turn errors after which another model may answer: the provider refused this one or its limit, or
 * the request does not fit it.
 */
const SWITCHABLE_ERRORS: ReadonlySet<CoachError> = new Set([
  "modelUnavailable",
  "rateLimited",
  "requestTooLong",
]);

/**
 * "Use <model>" under the newest answer that failed because the provider refused the model or
 * limits it: one click chooses the first recommended model that is not the one that failed, at its
 * default effort. It shows only while the failed model is still the one in use, so it never offers
 * to leave a model that answered. Reads the shared selection without reading the model list again.
 */
export function AiModelSwitch({
  error,
  failedModel,
}: {
  error: CoachError | undefined;
  /** The model the failed turn asked; an answer stored before it was recorded has none. */
  failedModel: string | undefined;
}) {
  const { t } = useTranslation();
  const connectionsState = useAtomValue(coachConnectionsAtom);
  const modelsState = useAtomValue(coachModelsAtom);
  const [selection, setSelection] = useAtom(coachSelectionAtom);
  const { connection, catalog, chosen } = useResolvedAiSelection(
    connectionsState,
    modelsState,
    selection,
    undefined,
  );
  if (!error || !SWITCHABLE_ERRORS.has(error) || !failedModel || chosen.model?.id !== failedModel)
    return null;
  const next = catalog?.recommended.find((entry) => entry.model.id !== failedModel)?.model;
  if (!next) return null;
  return (
    <div className={classes.status}>
      <Button
        size="xs"
        variant="default"
        onClick={() => setSelection({ connection, model: next.id, effort: null })}
      >
        {t("Coach.SwitchModel", { model: next.name })}
      </Button>
    </div>
  );
}

/**
 * Handles the connection-availability gates shared by the Coach and the Assistant:
 * loading, failed list, keyring unavailable, an ended or damaged connection, and none at all.
 */
export function AiConnectionGate({
  connectionsState,
  readyConnections,
  errors,
  noConnectionText,
  onReload,
  onOpenSettings,
  children,
}: {
  connectionsState: CoachConnectionsState;
  readyConnections: readonly ConnectionSummary[];
  errors: Record<CoachError, string>;
  noConnectionText: string;
  onReload: () => void;
  onOpenSettings: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation();

  if (connectionsState.status === "loading") return null;
  if (connectionsState.retrying && readyConnections.length === 0) {
    return (
      <Text className={classes.empty} c="dimmed" role="status">
        {t("Coach.Connecting")}
      </Text>
    );
  }
  const problem =
    connectionsState.status === "failed"
      ? connectionsState.error
      : readyConnections.length === 0 &&
          connectionsState.connections.some(
            (connection) => connection.status === "storageUnavailable",
          )
        ? "storage"
        : null;
  if (problem) {
    // The list could not be read, or the keyring did not answer: that is not "no connection".
    return (
      <Stack className={classes.empty} align="flex-start" gap="sm">
        <Text c="danger" role="alert">
          {errors[problem]}
        </Text>
        <Button variant="default" onClick={onReload}>
          {t("Common.Retry")}
        </Button>
      </Stack>
    );
  }
  if (readyConnections.length === 0) {
    // A connection that is listed but not ready is named, an ended sign-in before a damaged one.
    const listed = connectionsState.status === "ready" ? connectionsState.connections : [];
    const unusable =
      listed.find((connection) => connection.status === "signInAgain") ?? listed.at(0);
    const reason = unusable ? coachConnectionProblem(unusable) : null;
    return (
      <Stack className={classes.empty} align="flex-start" gap="sm">
        {reason ? (
          <Text c="danger" role="alert">
            {errors[reason]}
          </Text>
        ) : (
          <Text>{noConnectionText}</Text>
        )}
        <Button variant="default" onClick={onOpenSettings}>
          {t("Coach.OpenSettings")}
        </Button>
      </Stack>
    );
  }

  return <>{children}</>;
}

/**
 * The hint while nothing can be sent: what is still to be chosen, or why the model list is
 * missing. The selectors live in a popover and in Settings, so the place that sends says it.
 */
export function aiSelectionHint(
  state: AiModelSelectionState,
  errors: Record<CoachError, string>,
  t: (key: string) => string,
): string | null {
  const { chosen, models, problem, connecting } = state;
  if (problem) return errors[problem];
  if (connecting) return null;
  if (!chosen.connection) return t("Coach.Hint.ChooseConnection");
  return models && !chosen.model ? t("Coach.Hint.ChooseModel") : null;
}

/**
 * Why no model can answer, in red with Retry: above a composer's question field and in the model
 * menu, so the player never has to look for it in Settings.
 */
export function AiConnectionProblem({ text, onRetry }: { text: string; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <Alert
      className={classes.connectionProblem}
      color="danger"
      p="xs"
      mb="xs"
      role="alert"
      data-testid="ai-connection-problem"
    >
      <Group justify="space-between" gap="xs">
        <Text size="sm">{text}</Text>
        {onRetry && (
          <Button variant="default" size="xs" onClick={onRetry}>
            {t("Common.Retry")}
          </Button>
        )}
      </Group>
    </Alert>
  );
}

function useEffortLabel() {
  const { t } = useTranslation();
  return (level: string) =>
    level === "low"
      ? t("Coach.Effort.Low")
      : level === "medium"
        ? t("Coach.Effort.Medium")
        : level === "high"
          ? t("Coach.Effort.High")
          : level;
}

/**
 * The values of the list's own entries that switch between the recommended and all models. A
 * model id never starts with a space (the native side trims it), so they cannot meet one.
 */
const SHOW_ALL_MODELS = " show-all";
const SHOW_RECOMMENDED_MODELS = " show-recommended";

/**
 * Tall enough for three recommended models with a two-line note each and the "Show all models"
 * entry below them. Mantine's 220px hid that entry behind a scroll.
 */
const MODEL_LIST_MAX_HEIGHT = 300;

function isListSwitch(value: string | null) {
  return value === SHOW_ALL_MODELS || value === SHOW_RECOMMENDED_MODELS;
}

/**
 * The model selector's options. With recommended models, only those show until the user asks for
 * all, types a search, or the chosen model is not one of them; the full list then shows the
 * recommended ones as their own group first. The switch between the two is the list's last entry,
 * so it is where the user looks when the model they want is missing; a search covers every model
 * and shows no switch. "Show all" holds for the connection it was asked on only. Without
 * recommendations every usable model shows.
 */
function useModelOptions({
  connection,
  models,
  recommended,
  chosen,
  searching,
}: {
  connection: string | null;
  models: ModelInfo[] | null;
  recommended: AiModelSelectionState["recommended"];
  chosen: string | null;
  /** The user is typing in the field, not reading the chosen model's name. */
  searching: boolean;
}) {
  const { t } = useTranslation();
  const [showAllFor, setShowAllFor] = useState<string | null>(null);
  const option = (model: ModelInfo) => ({ value: model.id, label: model.name });
  const noteLabel = (note: ModelNote) =>
    note === "freePlan"
      ? t("Coach.ModelNote.FreePlan")
      : note === "ownDailyLimit"
        ? t("Coach.ModelNote.OwnDailyLimit")
        : t("Coach.ModelNote.Recommended");
  const notes = new Map(recommended.map((entry) => [entry.model.id, noteLabel(entry.note)]));
  const all = models ?? [];
  const others = all.filter((model) => !notes.has(model.id));
  const switchList = (value: string) =>
    setShowAllFor(value === SHOW_ALL_MODELS ? connection : null);
  // Nothing beyond the recommended models: they show, best first, with no switch.
  if (others.length === 0)
    return { data: recommended.map((entry) => option(entry.model)), notes, switchList };
  if (recommended.length === 0) return { data: all.map(option), notes, switchList };
  const chosenIsOther = chosen !== null && others.some((model) => model.id === chosen);
  const showAll = showAllFor !== null && showAllFor === connection;
  if (!showAll && !chosenIsOther && !searching)
    return {
      data: [
        ...recommended.map((entry) => option(entry.model)),
        {
          value: SHOW_ALL_MODELS,
          label: t("Coach.Models.ShowAll", { total: all.length }),
        },
      ],
      notes,
      switchList,
    };
  const back =
    chosenIsOther || searching
      ? []
      : [{ value: SHOW_RECOMMENDED_MODELS, label: t("Coach.Models.ShowRecommended") }];
  return {
    data: [
      {
        group: t("Coach.Models.Recommended"),
        items: recommended.map((entry) => option(entry.model)),
      },
      { group: t("Coach.Models.All"), items: [...others.map(option), ...back] },
    ],
    notes,
    switchList,
  };
}

/**
 * Connection, model and effort selectors. Settings → AI shows them as the place where the choice
 * is made; the Coach and the Assistant show them in the popover of their model button. Both write
 * the one persisted `coachSelectionAtom`.
 */
export function AiModelFields({
  state,
  errors,
  inPopover = false,
  coachDefaultEffort,
}: {
  state: AiModelSelectionState;
  errors: Record<CoachError, string>;
  /**
   * Settings only, which speaks for both panels: the level the Coach prefers when none is chosen.
   * While the Coach then uses another one than `state`, the effort names both, so that every level
   * can still be chosen.
   */
  coachDefaultEffort?: string;
  /** Keeps the option lists inside the popover, so choosing an option does not close it. */
  inPopover?: boolean;
}) {
  const { t } = useTranslation();
  const effortLabel = useEffortLabel();
  const { connections, connection, modelsState, models, recommended, chosen, setSelection } = state;
  const comboboxProps = inPopover ? { withinPortal: false } : undefined;
  // The field shows the chosen model's name until the user types: only then is it a search.
  const [modelSearch, setModelSearch] = useState("");
  const modelOptions = useModelOptions({
    connection,
    models,
    recommended,
    chosen: chosen.model?.id ?? null,
    searching: modelSearch !== "" && modelSearch !== chosen.model?.name,
  });
  // The list stays open after its switch entry, which Mantine closes like a chosen option.
  const [modelListOpen, setModelListOpen] = useState(false);
  const keepModelListOpen = useRef(false);

  const reportsEffort = (chosen.model?.effortLevels.length ?? 0) > 0;
  const coachEffort =
    coachDefaultEffort === undefined ? chosen.effort : state.effortPreferring(coachDefaultEffort);
  // They differ only while no effort is stored: a stored one is in effect in both.
  const panelDefaults =
    coachEffort !== null && chosen.effort !== null && coachEffort !== chosen.effort
      ? `${t("PersonalCoach.Title")}: ${effortLabel(coachEffort)} · ${t("Assistant.Title")}: ${effortLabel(chosen.effort)}`
      : null;
  const effortOptions = [
    ...(panelDefaults ? [{ value: PANEL_DEFAULTS, label: panelDefaults }] : []),
    ...(reportsEffort ? [] : [{ value: PROVIDER_DEFAULT, label: t("Coach.Effort.Default") }]),
    ...(chosen.model ? coachEffortLevels(chosen.model) : COACH_EFFORT_LEVELS).map((level) => ({
      value: level,
      label: effortLabel(level),
    })),
  ];

  return (
    <Stack className={classes.fields} gap="xs">
      {state.problem && (
        <AiConnectionProblem text={errors[state.problem]} onRetry={state.reconnect} />
      )}
      <Select
        size="xs"
        label={t("Coach.Connection")}
        placeholder={t("Coach.Connection")}
        comboboxProps={comboboxProps}
        data={connections.map((item) => ({ value: item.handle, label: item.label }))}
        value={connection}
        allowDeselect={false}
        disabled={connections.length === 0}
        onChange={(handle) => setSelection(selectCoachConnection(handle))}
      />
      <Select
        size="xs"
        searchable
        label={t("Coach.Model")}
        comboboxProps={comboboxProps}
        placeholder={
          modelsState.status === "loading" ? t("Coach.ModelsLoading") : t("Coach.ChooseModel")
        }
        data={modelOptions.data}
        maxDropdownHeight={MODEL_LIST_MAX_HEIGHT}
        onSearchChange={setModelSearch}
        dropdownOpened={modelListOpen}
        onDropdownOpen={() => setModelListOpen(true)}
        onDropdownClose={() => {
          if (keepModelListOpen.current) keepModelListOpen.current = false;
          else setModelListOpen(false);
        }}
        onOptionSubmit={(value) => {
          if (!isListSwitch(value)) return;
          keepModelListOpen.current = true;
          modelOptions.switchList(value);
        }}
        renderOption={({ option }) => {
          if (isListSwitch(option.value))
            return (
              <Text size="xs" c="var(--mantine-color-anchor)">
                {option.label}
              </Text>
            );
          const note = modelOptions.notes.get(option.value);
          return (
            <div>
              <Text size="xs">{option.label}</Text>
              {note && (
                <Text size="xs" c="dimmed">
                  {note}
                </Text>
              )}
            </div>
          );
        }}
        value={chosen.model?.id ?? null}
        allowDeselect={false}
        disabled={!models}
        onChange={(model) => {
          if (!isListSwitch(model)) setSelection({ connection, model, effort: null });
        }}
      />

      <Select
        size="xs"
        label={t("Coach.Effort")}
        comboboxProps={comboboxProps}
        data={effortOptions}
        value={
          panelDefaults
            ? PANEL_DEFAULTS
            : (chosen.effort ?? (reportsEffort ? null : PROVIDER_DEFAULT))
        }
        allowDeselect={false}
        disabled={!chosen.model}
        onChange={(level) =>
          // The model in use is written with the effort: a connection's recommended model is
          // in use before it was chosen, and an effort stored without its model is not read.
          setSelection({
            connection,
            model: chosen.model?.id ?? null,
            effort: level === PROVIDER_DEFAULT || level === PANEL_DEFAULTS ? null : level,
          })
        }
      />
    </Stack>
  );
}

export type AiModelMenu = { opened: boolean; onChange: (opened: boolean) => void };

/**
 * The shared model selector button and its popover (connection, model, effort, and ChatGPT plan
 * notice). Used by the Coach, the Assistant, and the scoresheet photo import pane.
 */
export function AiModelButton({
  state,
  errors,
  position = "top-end",
  disabled = false,
  menu,
}: {
  state: AiModelSelectionState;
  errors: Record<CoachError, string>;
  position?: "top-start" | "top-end";
  disabled?: boolean;
  /** Whether the popover is open, where the place that sends opens it too. */
  menu?: AiModelMenu;
}) {
  const { t } = useTranslation();
  const effortLabel = useEffortLabel();
  const [ownOpened, setOwnOpened] = useState(false);
  const { opened, onChange } = menu ?? { opened: ownOpened, onChange: setOwnOpened };
  // Looking at the menu of a connection that failed tries it again.
  const setOpened = (next: boolean) => {
    if (next) state.reconnect?.();
    onChange(next);
  };
  const { chosen } = state;
  const shown = chosen.model
    ? [chosen.model.name, ...(chosen.effort ? [effortLabel(chosen.effort)] : [])].join(" · ")
    : t(state.connecting ? "Coach.Connecting" : "Coach.ChooseModel");
  const full = [chosen.connection?.label, shown].filter(Boolean).join(" · ");

  return (
    <AppPopover position={position} shadow="md" withinPortal opened={opened} onChange={setOpened}>
      <AppPopover.Target>
        <Button
          className={classes.modelButton}
          classNames={{ label: buttonClasses.ellipsisLabel }}
          variant="subtle"
          color="gray"
          size="compact-sm"
          disabled={disabled}
          onClick={() => setOpened(!opened)}
          aria-label={t("Coach.ModelSettings", { model: full })}
          rightSection={<ChevronDown size="0.875rem" aria-hidden />}
        >
          {shown}
        </Button>
      </AppPopover.Target>
      <AppPopover.Dropdown className={classes.modelPopover}>
        <AiModelFields state={state} errors={errors} inPopover />
        {chosen.connection?.kind === "chatGpt" && (
          <Group gap="xs" mt="xs">
            <Text size="xs" c="dimmed">
              {t("Coach.Plan.Using")}
            </Text>
            <Anchor component="button" type="button" size="xs" onClick={openCoachUsage}>
              {t("Coach.Plan.ManageUsage")}
            </Anchor>
          </Group>
        )}
      </AppPopover.Dropdown>
    </AppPopover>
  );
}

/**
 * The composer's model button, "New conversation" and, where given, the saved conversations. The
 * button names the model that answers
 * (its accessible name adds the connection); it opens the selectors, with the ChatGPT plan notice
 * when that connection is used.
 */
export function AiModelControls({
  state,
  errors,
  menu,
  newConversationDisabled,
  onNewConversation,
  conversations,
}: {
  state: AiModelSelectionState;
  errors: Record<CoachError, string>;
  menu: AiModelMenu;
  newConversationDisabled: boolean;
  onNewConversation: () => void;
  /** The list of saved conversations beside "New conversation", where a panel keeps them. */
  conversations?: ReactNode;
}) {
  const { t } = useTranslation();

  return (
    <>
      <AiModelButton state={state} errors={errors} menu={menu} />
      <IconAction
        label={t("Coach.NewConversation")}
        variant="subtle"
        color="gray"
        disabled={newConversationDisabled}
        onClick={onNewConversation}
      >
        <MessageSquarePlus size="1rem" />
      </IconAction>
      {conversations}
    </>
  );
}
