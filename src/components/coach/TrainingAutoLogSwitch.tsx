import { Switch, Text } from "@mantine/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { formatTrainingErrorMessage } from "./trainingErrors";

type SwitchError = { kind: "read" | "save"; code: NotebookError };

/**
 * The switch for the automatic training log (#21): finished practice sessions become training
 * log entries while it is on. The Coach turns it on and off through `write_calendar`'s
 * `set_auto_log`; this is the same notebook value.
 */
export function TrainingAutoLogSwitch({
  reloadKey,
  onStoreFatal,
}: {
  reloadKey: number;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}) {
  const { t } = useTranslation();
  const [on, setOn] = useState<boolean | null>(null);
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
        setOn(value);
        setError((previous) => (startedDuringSave && previous?.kind === "save" ? previous : null));
      })
      .catch((caught: unknown) => {
        if (mountedRef.current && valueTokenRef.current === token) fail("read", caught);
      });
  }, [reloadKey, fail]);

  const change = async (next: boolean) => {
    const token = ++valueTokenRef.current;
    const saveToken = ++saveTokenRef.current;
    const before = on;
    savePendingRef.current = true;
    setOn(next);
    setSaving(true);
    setError(null);
    try {
      const saved = await tauri.notebookSetAutoLog(next);
      if (mountedRef.current && valueTokenRef.current === token) {
        setOn(saved);
        setError(null);
      }
    } catch (caught) {
      if (!mountedRef.current) return;
      // A newer read or save owns the shown value; the failure is still said.
      if (valueTokenRef.current === token) setOn(before);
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
        checked={on ?? false}
        disabled={on === null || saving}
        onChange={(event) => void change(event.currentTarget.checked)}
        label={t("Coach.Training.AutoLog.Label")}
        description={t("Coach.Training.AutoLog.Description")}
        data-testid="training-auto-log-switch"
      />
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
