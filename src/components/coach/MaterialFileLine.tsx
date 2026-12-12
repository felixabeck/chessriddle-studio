import { Button, Group, Loader, Stack, Text, Textarea } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { FileText } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MaterialFileInfo, MaterialFilePartView, TrainingMaterial } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { useMaterialFileErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { CoachCommandError, coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";

/**
 * The attached file of one training material (Coach step 6): the attach action while the personal
 * Coach is on, "Reading the file…" with Cancel while the native read runs, and the file's name and
 * parts with Open, Replace and Remove. Open loads parts into the reader modal; a text file's editor
 * concatenates every part and Save sends that full string.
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
  const [readerOpen, setReaderOpen] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const closeReader = useCallback(() => setReaderOpen(false), []);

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
          <Button
            size="compact-xs"
            variant="subtle"
            onClick={() => setReaderOpen(true)}
            data-testid="training-material-file-open"
          >
            {t("Coach.Training.Materials.File.Open")}
          </Button>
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
      <MaterialFileReader
        materialId={material.id}
        file={file}
        opened={readerOpen}
        onClose={closeReader}
        onChanged={onChanged}
        showError={showError}
      />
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

type LoadedMaterialFile = {
  info: MaterialFileInfo;
  part: MaterialFilePartView | null;
  draft: string | null;
};

function missingPartError(): CoachCommandError {
  return new CoachCommandError("notFound");
}

/** First part for the pager, and the concatenated text of a text file for the editor. */
async function loadFirstAndDraft(materialId: string): Promise<LoadedMaterialFile> {
  const first = await tauri.coachReadMaterialFile(materialId, 1);
  if (first.part == null) {
    throw missingPartError();
  }
  if (first.info.kind !== "text") {
    return { info: first.info, part: first.part, draft: null };
  }
  if (first.info.parts <= 1) {
    return { info: first.info, part: first.part, draft: first.part.text };
  }
  const rest = await Promise.all(
    Array.from({ length: first.info.parts - 1 }, (_, index) =>
      tauri.coachReadMaterialFile(materialId, index + 2),
    ),
  );
  const texts = [first.part.text];
  for (const read of rest) {
    if (read.part == null) throw missingPartError();
    texts.push(read.part.text);
  }
  return { info: first.info, part: first.part, draft: texts.join("\n") };
}

function MaterialFileReader({
  materialId,
  file,
  opened,
  onClose,
  onChanged,
  showError,
}: {
  materialId: string;
  file: MaterialFileInfo;
  opened: boolean;
  onClose: () => void;
  onChanged: () => void;
  showError: (cause: unknown) => void;
}) {
  const { t } = useTranslation();
  const [info, setInfo] = useState(file);
  const [partNumber, setPartNumber] = useState(1);
  const [part, setPart] = useState<MaterialFilePartView | null>(null);
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(false);
  const [paging, setPaging] = useState(false);
  const [saving, setSaving] = useState(false);
  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const showErrorRef = useRef(showError);
  showErrorRef.current = showError;
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const fileRef = useRef(file);
  fileRef.current = file;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyRead = (number: number, next: MaterialFileInfo, view: MaterialFilePartView | null) => {
    setInfo(next);
    setPartNumber(number);
    setPart(view);
  };

  useEffect(() => {
    if (!opened) {
      loadSeqRef.current += 1;
      setLoading(false);
      setPaging(false);
      setSaving(false);
      setPart(null);
      setDraft("");
      setPartNumber(1);
      setInfo(fileRef.current);
      return;
    }
    const seq = ++loadSeqRef.current;
    const snapshot = fileRef.current;
    setLoading(true);
    setPaging(false);
    setInfo(snapshot);
    setPartNumber(1);
    setPart(null);
    setDraft("");
    void (async () => {
      try {
        const loaded = await loadFirstAndDraft(materialId);
        if (loadSeqRef.current !== seq || !mountedRef.current) return;
        applyRead(1, loaded.info, loaded.part);
        if (loaded.draft != null) setDraft(loaded.draft);
      } catch (cause) {
        if (loadSeqRef.current !== seq || !mountedRef.current) return;
        showErrorRef.current(cause);
        onCloseRef.current();
      } finally {
        if (loadSeqRef.current === seq && mountedRef.current) setLoading(false);
      }
    })();
  }, [opened, materialId]);

  const goToPart = async (number: number) => {
    if (number < 1 || number > info.parts || paging || loading || saving) return;
    const seq = ++loadSeqRef.current;
    setPaging(true);
    try {
      const read = await tauri.coachReadMaterialFile(materialId, number);
      if (loadSeqRef.current !== seq || !mountedRef.current) return;
      if (read.part == null) {
        showErrorRef.current(missingPartError());
        return;
      }
      applyRead(number, read.info, read.part);
    } catch (cause) {
      if (loadSeqRef.current === seq && mountedRef.current) showErrorRef.current(cause);
    } finally {
      if (loadSeqRef.current === seq && mountedRef.current) setPaging(false);
    }
  };

  const save = async () => {
    if (saving || paging || loading || info.kind !== "text") return;
    const seq = ++loadSeqRef.current;
    setSaving(true);
    try {
      const saved = await tauri.coachSaveMaterialText(materialId, draft);
      if (!mountedRef.current) return;
      if (loadSeqRef.current !== seq) return;
      setInfo(saved);
      onChangedRef.current();
      const loaded = await loadFirstAndDraft(materialId);
      if (loadSeqRef.current !== seq || !mountedRef.current) return;
      applyRead(1, loaded.info, loaded.part);
      if (loaded.draft != null) setDraft(loaded.draft);
    } catch (cause) {
      if (mountedRef.current) showErrorRef.current(cause);
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  };

  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      pending={saving}
      title={info.name}
      size="lg"
      centered
    >
      <Stack gap="md" data-testid="training-material-file-reader">
        {loading ? (
          <Group
            gap="xs"
            justify="center"
            py="md"
            data-testid="training-material-file-reader-loading"
          >
            <Loader size="sm" />
          </Group>
        ) : (
          <>
            <Group gap="xs" wrap="nowrap" justify="space-between">
              <Button
                size="compact-xs"
                variant="subtle"
                disabled={partNumber <= 1 || paging || saving}
                onClick={() => void goToPart(partNumber - 1)}
                data-testid="training-material-file-part-previous"
              >
                {t("Coach.Training.Materials.File.Previous")}
              </Button>
              <Text size="sm" data-testid="training-material-file-part-label">
                {t("Coach.Training.Materials.File.Part", { n: partNumber, total: info.parts })}
              </Text>
              <Button
                size="compact-xs"
                variant="subtle"
                disabled={partNumber >= info.parts || paging || saving}
                onClick={() => void goToPart(partNumber + 1)}
                data-testid="training-material-file-part-next"
              >
                {t("Coach.Training.Materials.File.Next")}
              </Button>
            </Group>
            <Text
              size="sm"
              data-testid="training-material-file-part"
              style={{
                maxHeight: "12rem",
                overflow: "auto",
                whiteSpace: "pre-wrap",
                overflowWrap: "anywhere",
                background: "var(--cf-surface-inset)",
                border: "1px solid var(--cf-border)",
                borderRadius: "var(--cf-radius-lg)",
                padding: "var(--mantine-spacing-sm)",
                color: "var(--cf-foreground)",
              }}
            >
              {part?.text ?? ""}
            </Text>
            {info.kind === "text" && (
              <>
                <Textarea
                  value={draft}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                  autosize
                  minRows={8}
                  maxRows={20}
                  disabled={saving}
                  data-testid="training-material-file-editor"
                />
                <Group justify="flex-end">
                  <Button
                    variant="filled"
                    loading={saving}
                    disabled={paging}
                    onClick={() => void save()}
                    data-testid="training-material-file-save"
                  >
                    {t("Common.Save")}
                  </Button>
                </Group>
              </>
            )}
          </>
        )}
      </Stack>
    </AppModal>
  );
}
