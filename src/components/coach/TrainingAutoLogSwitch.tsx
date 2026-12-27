import { Switch, Text } from "@mantine/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AutoLogSettings, NotebookError } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { formatTrainingErrorMessage } from "./trainingErrors";

type SwitchError = { kind: "read" | "save"; code: NotebookError };

/**
 * The switches of the automatic training log (#21): what Studio sees the player train becomes
 * log entries while the first is on, and the second counts online blitz and bullet games too. The
 * Coach sets both through `write_calendar`'s
 * `set_auto_log`; these are the same notebook values.
 */
export function TrainingAutoLogSwitch({
  reloadKey,
  onStoreFatal,
}: {
  reloadKey: number;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}) {
  const { t } = useTranslation();
  const [settings, setSettings] = useState<AutoLogSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<SwitchError | null>(null);
  // The newest read or save owns the shown value; the newest save owns `saving`.
  const valueTokenRef = useRef(0);
  const saveTokenRef = useRef(0);
  // Whether a save is out: a read started meanwhile leaves that save's failure message alone.
  const savePendingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const fail = useCallback(
    (kind: SwitchError["kind"], caught: unknown) => {
      const code = notebookErrorCode(caught);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        onStoreFatal(code);
        return;
      }
      setError({ kind, code });
    },
    [onStoreFatal],
  );

  useEffect(() => {
    const token = ++valueTokenRef.current;
    const startedDuringSave = savePendingRef.current;
    tauri
      .notebookGetAutoLog()
      .then((value) => {
        if (!mountedRef.current || valueTokenRef.current !== token) return;
        setSettings(value);
        setError((previous) => (startedDuringSave && previous?.kind === "save" ? previous : null));
      })
      .catch((caught: unknown) => {
        if (mountedRef.current && valueTokenRef.current === token) fail("read", caught);
      });
  }, [reloadKey, fail]);

  const change = async (next: AutoLogSettings) => {
    const token = ++valueTokenRef.current;
    const saveToken = ++saveTokenRef.current;
    const before = settings;
    savePendingRef.current = true;
    setSettings(next);
    setSaving(true);
    setError(null);
    try {
      const saved = await tauri.notebookSetAutoLog(next);
      if (mountedRef.current && valueTokenRef.current === token) {
        setSettings(saved);
        setError(null);
      }
    } catch (caught) {
      if (!mountedRef.current) return;
      // A newer read or save owns the shown value; the failure is still said.
      if (valueTokenRef.current === token) setSettings(before);
      fail("save", caught);
    } finally {
      if (saveTokenRef.current === saveToken) {
        savePendingRef.current = false;
        if (mountedRef.current) setSaving(false);
      }
    }
  };

  return (
    <div data-testid="training-auto-log">
      <Switch
        size="sm"
        checked={settings?.on ?? false}
        disabled={settings === null || saving}
        onChange={(event) =>
          settings && void change({ ...settings, on: event.currentTarget.checked })
        }
        label={t("Coach.Training.AutoLog.Label")}
        description={t("Coach.Training.AutoLog.Description")}
        data-testid="training-auto-log-switch"
      />
      {settings?.on && (
        <Switch
          size="sm"
          mt="xs"
          checked={settings.fastGames}
          disabled={saving}
          onChange={(event) => void change({ ...settings, fastGames: event.currentTarget.checked })}
          label={t("Coach.Training.AutoLog.FastGames")}
          data-testid="training-auto-log-fast-games"
        />
      )}
      {error && (
        <Text size="xs" c="danger" mt={4} data-testid="training-auto-log-error">
          {error.kind === "save"
            ? t("Coach.Training.AutoLog.Failed")
            : formatTrainingErrorMessage(t, error.code)}
        </Text>
      )}
    </div>
  );
}
