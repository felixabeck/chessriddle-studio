import {
  Button,
  Center,
  Collapse,
  Divider,
  Group,
  InputWrapper,
  SegmentedControl,
  Stack,
  TextInput,
} from "@mantine/core";
import { useDisclosure } from "@mantine/hooks";
import { ChevronDown, ChevronRight } from "lucide-react";
import { PersonIcon, EngineIcon } from "@/components/common/iconCatalog";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import GoModeInput from "@/components/common/GoModeInput";
import { searchLimitHelp } from "@/components/common/searchLimitHelp";
import TimeInput from "@/components/common/TimeInput";
import EngineSettingsForm from "@/components/panels/analysis/EngineSettingsForm";
import {
  DEFAULT_TIME_CONTROL,
  switchOpponentType,
  withLinkedTimeControl,
  type OpponentSettings,
} from "@/state/opponentSettings";
import { DEFAULT_GAME_ENGINE_MOVE_TIME_MS, effectiveGameGo } from "@/utils/engines";
import { EngineStrengthInput } from "./EngineStrengthInput";
import { EnginesSelect } from "./EnginesSelect";

export { DEFAULT_TIME_CONTROL, type OpponentSettings } from "@/state/opponentSettings";

export function OpponentForm({
  sameTimeControl,
  opponent,
  otherOpponent,
  setOpponent,
  setOtherOpponent,
  onTypeSwitch,
  sideLabel,
}: {
  sameTimeControl: boolean;
  opponent: OpponentSettings;
  /** The other player, whose clock this player joins under "Same clock for both sides". */
  otherOpponent: OpponentSettings;
  setOpponent: React.Dispatch<React.SetStateAction<OpponentSettings>>;
  setOtherOpponent: React.Dispatch<React.SetStateAction<OpponentSettings>>;
  /** Called just before the user switches this player between human and engine. */
  onTypeSwitch: () => void;
  sideLabel: string;
}) {
  const { t } = useTranslation();
  const timeId = useId();
  const incrementId = useId();
  const advancedId = useId();
  const [advancedOpened, { toggle: toggleAdvanced }] = useDisclosure(false);

  /**
   * Changes this player's clock and, under "Same clock for both sides", the other player's clock with it.
   * An engine that plays per move keeps its own limit (see `withLinkedTimeControl`).
   */
  function updateClock(update: (prev: OpponentSettings) => OpponentSettings) {
    setOpponent(update);
    if (sameTimeControl) {
      const next = update(opponent);
      setOtherOpponent((prev) => withLinkedTimeControl(prev, next));
    }
  }

  /** Under "Same clock for both sides", a player entering the link takes the other player's clock. */
  function joinOther(next: OpponentSettings): OpponentSettings {
    return sameTimeControl ? withLinkedTimeControl(next, otherOpponent) : next;
  }

  function updateType(type: "engine" | "human") {
    if (type === opponent.type) return;
    onTypeSwitch();
    setOpponent((prev) => joinOther(switchOpponentType(prev, type)));
  }

  return (
    <Stack flex={1} role="group" aria-label={sideLabel}>
      <SegmentedControl
        data={[
          {
            value: "human",
            label: (
              <Center style={{ gap: 10 }}>
                <PersonIcon size={16} />
                <span>{t("Board.Opponent.Human")}</span>
              </Center>
            ),
          },
          {
            value: "engine",
            label: (
              <Center style={{ gap: 10 }}>
                <EngineIcon size={16} />
                <span>{t("Common.Engine")}</span>
              </Center>
            ),
          },
        ]}
        value={opponent.type}
        onChange={(v) => updateType(v as "human" | "engine")}
      />

      {opponent.type === "human" && (
        <TextInput
          value={opponent.name ?? ""}
          onChange={(e) => setOpponent((prev) => ({ ...prev, name: e.target.value }))}
          label={t("Common.Name")}
        />
      )}

      {opponent.type === "engine" && (
        <EnginesSelect
          engine={opponent.engine}
          setEngine={(engine) =>
            setOpponent((prev) => {
              const previous = prev.type === "engine" ? prev.engine : null;
              // Per-game settings belong to the player, not to the engine record, so a
              // refreshed record for the same engine keeps them; only a different engine
              // replaces them with that engine's own defaults.
              const sameEngine = engine !== null && previous?.id === engine.id;
              return {
                ...prev,
                engine,
                engineSettings: sameEngine
                  ? prev.type === "engine"
                    ? prev.engineSettings
                    : undefined
                  : engine?.settings || undefined,
              };
            })
          }
        />
      )}

      {opponent.type === "engine" && opponent.engine && (
        <EngineStrengthInput
          key={opponent.engine.id}
          engine={opponent.engine}
          settings={opponent.engineSettings || opponent.engine.settings || []}
          updateSettings={(update) => {
            const engineId = opponent.engine?.id;
            setOpponent((prev) =>
              // A change made for one engine never lands on another chosen meanwhile.
              prev.type === "engine" && prev.engine?.id === engineId
                ? {
                    ...prev,
                    engineSettings: update(prev.engineSettings || prev.engine?.settings || []),
                  }
                : prev,
            );
          }}
        />
      )}

      <Divider variant="dashed" label={t("Board.Opponent.TimeSettings")} />
      {/* Keyed apart: reused across a human/engine switch, Mantine keeps the old segments' refs
          and drops the selection indicator. */}
      {opponent.type === "engine" ? (
        <SegmentedControl
          key="engine-time"
          data={[
            { value: "perMove", label: t("Board.Opponent.PerMove") },
            { value: "clock", label: t("Board.Opponent.Clock") },
          ]}
          value={opponent.timeControl ? "clock" : "perMove"}
          onChange={(v) => {
            if (v === "perMove") {
              setOpponent((prev) => ({ ...prev, timeControl: undefined }));
              return;
            }
            // A clock joins the other player's clock under "Same clock for both sides", or starts at
            // the default when there is none to join; the other player is not changed by it.
            setOpponent((prev) => joinOther({ ...prev, timeControl: DEFAULT_TIME_CONTROL }));
          }}
        />
      ) : (
        <SegmentedControl
          key="human-time"
          data={[
            { value: "time", label: t("GoMode.Time") },
            { value: "unlimited", label: t("Board.Opponent.Unlimited") },
          ]}
          value={opponent.timeControl ? "time" : "unlimited"}
          onChange={(v) =>
            updateClock((prev) => ({
              ...prev,
              timeControl: v === "time" ? DEFAULT_TIME_CONTROL : undefined,
            }))
          }
        />
      )}
      {opponent.type === "engine" && !opponent.timeControl && (
        <GoModeInput
          gameMode
          goMode={effectiveGameGo(opponent.go)}
          timeDefault={DEFAULT_GAME_ENGINE_MOVE_TIME_MS}
          timeUnit="s"
          help={searchLimitHelp(t, "opponent", effectiveGameGo(opponent.go), {
            gameMode: true,
          })}
          setGoMode={(go) =>
            setOpponent((prev) => {
              if (prev.type === "human") {
                return prev;
              }
              return {
                ...prev,
                go,
              };
            })
          }
        />
      )}
      {opponent.timeControl && (
        <Group grow wrap="nowrap">
          <InputWrapper label={t("GoMode.Time")} id={timeId}>
            <TimeInput
              id={timeId}
              unitLabel={t("Board.Opponent.TimeUnit")}
              defaultType="m"
              type={opponent.timeUnit}
              onTypeChange={(unit) => updateClock((prev) => ({ ...prev, timeUnit: unit }))}
              value={opponent.timeControl.seconds}
              setValue={(v) =>
                updateClock((prev) => ({
                  ...prev,
                  timeControl: {
                    seconds: v.t === "Time" ? v.c : 0,
                    increment: prev.timeControl?.increment ?? 0,
                  },
                }))
              }
            />
          </InputWrapper>
          <InputWrapper label={t("Board.Opponent.Increment")} id={incrementId}>
            <TimeInput
              id={incrementId}
              unitLabel={t("Board.Opponent.IncrementUnit")}
              defaultType="s"
              type={opponent.incrementUnit}
              onTypeChange={(unit) => updateClock((prev) => ({ ...prev, incrementUnit: unit }))}
              value={opponent.timeControl.increment ?? 0}
              setValue={(v) =>
                updateClock((prev) => ({
                  ...prev,
                  timeControl: {
                    seconds: prev.timeControl?.seconds ?? 0,
                    increment: v.t === "Time" ? v.c : 0,
                  },
                }))
              }
            />
          </InputWrapper>
        </Group>
      )}

      {opponent.type === "engine" && opponent.engine && (
        <Stack gap="xs">
          <Button
            variant="subtle"
            color="gray"
            size="compact-sm"
            justify="flex-start"
            leftSection={
              advancedOpened ? <ChevronDown size="1rem" /> : <ChevronRight size="1rem" />
            }
            aria-expanded={advancedOpened}
            aria-controls={advancedId}
            onClick={toggleAdvanced}
          >
            {t("Board.Opponent.AdvancedSettings")}
          </Button>
          <Collapse in={advancedOpened} id={advancedId}>
            <EngineSettingsForm
              engine={opponent.engine}
              remote={false}
              gameMode
              settings={{
                go: opponent.go,
                settings: opponent.engineSettings || opponent.engine.settings || [],
                enabled: true,
                synced: false,
              }}
              setSettings={(fn) =>
                setOpponent((prev) => {
                  if (prev.type === "human") {
                    return prev;
                  }
                  const newSettings = fn({
                    go: prev.go,
                    settings: prev.engineSettings || prev.engine?.settings || [],
                    enabled: true,
                    synced: false,
                  });
                  return {
                    ...prev,
                    go: newSettings.go,
                    engineSettings: newSettings.settings,
                  };
                })
              }
              minimal={true}
            />
          </Collapse>
        </Stack>
      )}
    </Stack>
  );
}
