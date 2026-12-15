import { Indicator, Menu, Pill, Text } from "@mantine/core";
import { Check, Shapes } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GamePatternPreset, GamePatternPresetInfo } from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { tauri } from "@/platform/tauri";
import { categoryLabel, GAME_PATTERN_CATEGORIES, presetLabel } from "@/state/gamePatterns";

/** The preset catalogue of the native side: fixed for the life of the app, so read once. */
let presetCatalogue: Promise<GamePatternPresetInfo[]> | null = null;

/**
 * The preset catalogue. `attempt` asks again after a failure: the menu passes its opening count,
 * the editor its open state.
 */
export function useGamePatternPresets(attempt: unknown): {
  data: GamePatternPresetInfo[] | undefined;
  error: unknown;
} {
  const [state, setState] = useState<{ data?: GamePatternPresetInfo[]; error?: unknown }>({});
  useEffect(() => {
    let live = true;
    presetCatalogue ??= tauri.listGamePatterns();
    const request = presetCatalogue;
    request.then(
      (data) => {
        if (live) setState({ data });
      },
      (error: unknown) => {
        // A failed read is not kept: the next attempt asks again.
        if (presetCatalogue === request) presetCatalogue = null;
        if (live) setState({ error });
      },
    );
    return () => {
      live = false;
    };
  }, [attempt]);
  return { data: state.data, error: state.error };
}

/**
 * Mantine hides a Pill's remove button from the keyboard and assistive technology; a filter chip
 * is removed with it, so it stays reachable and named.
 */
const REACHABLE_REMOVE = { tabIndex: 0, "aria-hidden": false } as const;

/**
 * Mantine's Menu.Item writes `role="menuitem"` after its props, so a `role` prop is lost and
 * `aria-checked` would sit on an item that cannot be checked. React leaves the attribute alone
 * after mounting (the rendered prop never changes), so setting it once holds.
 */
function asCheckboxItem(node: HTMLButtonElement | null) {
  node?.setAttribute("role", "menuitemcheckbox");
}

/** Forgets the cached catalogue; tests only. */
export function resetGamePatternPresetsForTests() {
  presetCatalogue = null;
}

/**
 * The game list's pattern filters: presets grouped by category, toggled on and off, and the
 * entry to the custom pattern editor.
 */
export function GamePatternMenu({
  active,
  customActive,
  onToggle,
  onCustom,
}: {
  active: readonly GamePatternPreset[];
  customActive: boolean;
  onToggle: (preset: GamePatternPreset) => void;
  onCustom: () => void;
}) {
  const { t } = useTranslation();
  const [openings, setOpenings] = useState(0);
  const presets = useGamePatternPresets(openings);
  const anyActive = active.length > 0 || customActive;
  return (
    <Menu
      position="bottom-end"
      shadow="md"
      withinPortal
      closeOnItemClick={false}
      onOpen={() => setOpenings((count) => count + 1)}
    >
      {/* The menu's ARIA attributes belong on the button, so the indicator stays outside. */}
      <Indicator disabled={!anyActive} size={8} offset={4}>
        <Menu.Target>
          <IconAction
            label={
              anyActive ? t("Databases.Patterns.MenuFiltersSet") : t("Databases.Patterns.Menu")
            }
            pressed={anyActive}
          >
            <Shapes size="1rem" />
          </IconAction>
        </Menu.Target>
      </Indicator>
      <Menu.Dropdown mah="70vh" style={{ overflowY: "auto" }}>
        {presets.error ? (
          <Text size="sm" c="danger" px="sm" py="xs" maw="20rem">
            {t("Databases.Patterns.LoadFailed")}
          </Text>
        ) : (
          GAME_PATTERN_CATEGORIES.map((category, index) => {
            const inCategory = (presets.data ?? []).filter(
              (preset) => preset.category === category,
            );
            if (inCategory.length === 0) return null;
            return (
              <Fragment key={category}>
                {index > 0 && <Menu.Divider />}
                <Menu.Label>{categoryLabel(t, category)}</Menu.Label>
                {inCategory.map((preset) => {
                  const on = active.includes(preset.id);
                  return (
                    <Menu.Item
                      key={preset.id}
                      ref={asCheckboxItem}
                      aria-checked={on}
                      leftSection={
                        <Check size="1rem" style={{ visibility: on ? "visible" : "hidden" }} />
                      }
                      onClick={() => onToggle(preset.id)}
                    >
                      {presetLabel(t, preset.id)}
                    </Menu.Item>
                  );
                })}
              </Fragment>
            );
          })
        )}
        <Menu.Divider />
        <Menu.Item closeMenuOnClick onClick={onCustom}>
          {t("Databases.Patterns.CustomEllipsis")}
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

/** The active pattern filters as removable chips; the menu's custom entry edits the custom one. */
export function GamePatternChips({
  active,
  customActive,
  onRemove,
  onRemoveCustom,
}: {
  active: readonly GamePatternPreset[];
  customActive: boolean;
  onRemove: (preset: GamePatternPreset) => void;
  onRemoveCustom: () => void;
}) {
  const { t } = useTranslation();
  if (active.length === 0 && !customActive) return null;
  return (
    <Pill.Group mt="xs" aria-label={t("Databases.Patterns.Active")}>
      {active.map((preset) => (
        <Pill
          key={preset}
          withRemoveButton
          onRemove={() => onRemove(preset)}
          removeButtonProps={{
            ...REACHABLE_REMOVE,
            "aria-label": t("Databases.Patterns.Remove", { pattern: presetLabel(t, preset) }),
          }}
        >
          {presetLabel(t, preset)}
        </Pill>
      ))}
      {customActive && (
        <Pill
          withRemoveButton
          onRemove={onRemoveCustom}
          removeButtonProps={{
            ...REACHABLE_REMOVE,
            "aria-label": t("Databases.Patterns.Remove", {
              pattern: t("Databases.Patterns.Custom"),
            }),
          }}
        >
          {t("Databases.Patterns.Custom")}
        </Pill>
      )}
    </Pill.Group>
  );
}
