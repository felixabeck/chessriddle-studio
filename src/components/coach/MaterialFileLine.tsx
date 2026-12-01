import { Button, Group, Loader, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { FileText } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MaterialFileInfo, TrainingMaterial } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { useMaterialFileErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";

/**
 * The attached file of one training material (Coach step 6): the attach action while the personal
 * Coach is on, "Reading the file…" with Cancel while the native read runs, and the file's name and
 * parts with Replace and Remove. The file's text never reaches the renderer; only its summary.
 */
export function MaterialFileLine({
  material,
  file,
  personalCoachOn,
  filesUnavailable,
  onChanged,
}: {
  material: TrainingMaterial;
  file: MaterialFileInfo | undefined;
  personalCoachOn: boolean;
  filesUnavailable: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const errors = useMaterialFileErrorMessages();
  const [reading, setReading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
    };
  }, []);

  const showError = useCallback(
    (cause: unknown) => {
      const code = coachErrorCode(cause);
      if (code === "cancelled") return;
      notifications.show({ color: "danger", message: errors[code] });
    },
    [errors],
  );

  const attach = useCallback(async () => {
    if (controllerRef.current) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    setReading(true);
    setCancelling(false);
    try {
      await tauri.coachAttachMaterialFile(material.id, { signal: controller.signal });
      if (!mountedRef.current || controller.signal.aborted) return;
      onChanged();
    } catch (cause) {
      if (!mountedRef.current || controller.signal.aborted) return;
      showError(cause);
    } finally {
      // The actions stay held until the command has settled, also after Cancel, so a retry never
      // meets the material's busy guard.
      if (controllerRef.current === controller) controllerRef.current = null;
      if (mountedRef.current) {
        setReading(false);
        setCancelling(false);
      }
    }
  }, [material.id, onChanged, showError]);

  const cancel = () => {
    setCancelling(true);
    controllerRef.current?.abort();
  };

  const remove = async () => {
    setRemoving(true);
    try {
      await tauri.coachRemoveMaterialFile(material.id);
      if (!mountedRef.current) return;
      setConfirmRemove(false);
      onChanged();
    } catch (cause) {
      if (!mountedRef.current) return;
      showError(cause);
    } finally {
      if (mountedRef.current) setRemoving(false);
    }
  };

  if (reading) {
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
          onClick={cancel}
          data-testid="training-material-file-cancel"
        >
          {t("Common.Cancel")}
        </Button>
      </Group>
    );
  }

  if (!file) {
    if (!personalCoachOn || filesUnavailable) return null;
    return (
      <Group gap="xs">
        <Button
          size="compact-xs"
          variant="subtle"
          leftSection={<FileText size="0.875rem" strokeWidth={2} aria-hidden />}
          onClick={() => void attach()}
          data-testid="training-material-file-attach"
        >
          {t("Coach.Training.Materials.File.Attach")}
        </Button>
      </Group>
    );
  }

  return (
    <Stack gap={4} data-testid="training-material-file">
      <Group gap="xs" wrap="wrap" align="center">
        <Group gap={6} wrap="nowrap" align="center" style={{ minWidth: 0, flex: "1 1 12rem" }}>
          <FileText
            size="0.875rem"
            strokeWidth={2}
            aria-hidden
            style={{ flexShrink: 0, color: "var(--mantine-color-dimmed)" }}
          />
          <Text
            size="xs"
            style={{ overflowWrap: "anywhere" }}
            data-testid="training-material-file-summary"
          >
            {t("Coach.Training.Materials.File.Summary", { name: file.name, count: file.parts })}
          </Text>
        </Group>
        <Group gap={4} wrap="nowrap">
          {personalCoachOn && (
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => void attach()}
              data-testid="training-material-file-replace"
            >
              {t("Coach.Training.Materials.File.Replace")}
            </Button>
          )}
          <Button
            size="compact-xs"
            variant="subtle"
            onClick={() => setConfirmRemove(true)}
            data-testid="training-material-file-remove"
          >
            {t("Coach.Training.Materials.File.Remove")}
          </Button>
        </Group>
      </Group>
      {file.cut && (
        <Text size="xs" c="dimmed" data-testid="training-material-file-cut">
          {t("Coach.Training.Materials.File.Cut")}
        </Text>
      )}
      {file.unreadablePages > 0 && (
        <Text size="xs" c="dimmed" data-testid="training-material-file-unreadable">
          {t("Coach.Training.Materials.File.UnreadablePages", { count: file.unreadablePages })}
        </Text>
      )}
      <AppModal
        opened={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        pending={removing}
        title={t("Coach.Training.Materials.File.Remove")}
        size="sm"
        centered
      >
        <Stack gap="md" data-testid="training-material-file-remove-dialog">
          <Text size="sm" style={{ overflowWrap: "anywhere" }}>
            {t("Coach.Training.Materials.File.RemoveConfirm", { name: file.name })}
          </Text>
          <Group justify="flex-end" gap="sm">
            <Button variant="default" onClick={() => setConfirmRemove(false)} disabled={removing}>
              {t("Common.Cancel")}
            </Button>
            <Button
              color="danger"
              loading={removing}
              onClick={() => void remove()}
              data-testid="training-material-file-confirm-remove"
            >
              {t("Common.Remove")}
            </Button>
          </Group>
        </Stack>
      </AppModal>
    </Stack>
  );
}
