import { Button, Group, Loader, Text } from "@mantine/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

/**
 * The one running native reading of a material's file. `run` holds further readings until this one
 * has settled, also after a cancel, so a retry never meets a reading that is still ending.
 * Unmounting cancels it.
 */
export function useMaterialFileReading() {
  const [reading, setReading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    if (!controllerRef.current) return;
    setCancelling(true);
    controllerRef.current.abort();
  }, []);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const run = useCallback(async (read: (signal: AbortSignal) => Promise<void>) => {
    if (controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setReading(true);
    setCancelling(false);
    try {
      await read(controller.signal);
    } finally {
      controllerRef.current = null;
      setReading(false);
      setCancelling(false);
    }
  }, []);

  return { reading, cancelling, run, cancel };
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
