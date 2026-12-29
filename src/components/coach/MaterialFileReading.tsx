import { Button, Group, Loader, Text } from "@mantine/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * Running native readings of materials' files, at most one per `key`. `run` drops further readings
 * of a key until its reading has settled, also after a cancel, so a retry never meets a reading
 * that is still ending. Unmounting cancels them all.
 */
export function useMaterialFileReadings() {
  const [readings, setReadings] = useState<ReadonlyMap<string, { cancelling: boolean }>>(new Map());
  const controllersRef = useRef(new Map<string, AbortController>());

  const cancel = useCallback((key: string) => {
    const controller = controllersRef.current.get(key);
    if (!controller || controller.signal.aborted) return;
    controller.abort();
    setReadings((prev) => new Map(prev).set(key, { cancelling: true }));
  }, []);

  useEffect(() => {
    const controllers = controllersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
    };
  }, []);

  const run = useCallback(async (key: string, read: (signal: AbortSignal) => Promise<void>) => {
    if (controllersRef.current.has(key)) return;
    const controller = new AbortController();
    controllersRef.current.set(key, controller);
    setReadings((prev) => new Map(prev).set(key, { cancelling: false }));
    try {
      await read(controller.signal);
    } finally {
      controllersRef.current.delete(key);
      setReadings((prev) => {
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    }
  }, []);

  return { readings, run, cancel };
}

const ONLY_READING = "only";

/** The one running native reading of a dialog's file (see `useMaterialFileReadings`). */
export function useMaterialFileReading() {
  const { readings, run: runKeyed, cancel: cancelKeyed } = useMaterialFileReadings();
  const current = readings.get(ONLY_READING);
  const run = useCallback(
    (read: (signal: AbortSignal) => Promise<void>) => runKeyed(ONLY_READING, read),
    [runKeyed],
  );
  const cancel = useCallback(() => cancelKeyed(ONLY_READING), [cancelKeyed]);
  return {
    reading: current !== undefined,
    cancelling: current?.cancelling ?? false,
    run,
    cancel,
  };
}

/** "Reading the file…" with its Cancel. */
export function MaterialFileReading({
  cancelling,
  onCancel,
}: {
  cancelling: boolean;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Group gap="xs" wrap="wrap" data-testid="training-material-file-reading">
      <Loader size="xs" />
      <Text size="xs" c="dimmed">
        {t("Coach.Training.Materials.File.Reading")}
      </Text>
      <Button
        size="compact-xs"
        variant="subtle"
        disabled={cancelling}
        onClick={onCancel}
        data-testid="training-material-file-cancel"
      >
        {t("Common.Cancel")}
      </Button>
    </Group>
  );
}
