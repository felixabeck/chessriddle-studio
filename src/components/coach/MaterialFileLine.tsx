import { Button, Group, Loader, Stack, Text, Textarea } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { FileText } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MaterialFileInfo, MaterialFilePartView, TrainingMaterial } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import { useMaterialFileErrorMessages } from "@/components/settings/coach/useCoachErrorMessages";
import { CoachCommandError, coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { editBaseOf, isEditConflict } from "./editBase";
import { MaterialFileReading, useMaterialFileReadings } from "./MaterialFileReading";

/** A file's name and its parts, with its pictures when a Word document brought some. */
export function useMaterialFileSummary() {
  const { t } = useTranslation();
  return (file: Pick<MaterialFileInfo, "name" | "parts" | "pictures">) => {
    const parts = t("Coach.Training.Materials.File.Summary", {
      name: file.name,
      count: file.parts,
    });
    if (file.pictures === 0) return parts;
    return `${parts} · ${t("Coach.Training.Materials.File.Pictures", { count: file.pictures })}`;
  };
}

/** Shows why a command about a material's file failed; a cancelled one says nothing. */
function useShowMaterialFileError() {
  const errors = useMaterialFileErrorMessages();
  return useCallback(
    (cause: unknown) => {
      const code = coachErrorCode(cause);
      if (code === "cancelled") return;
      notifications.show({ color: "danger", message: errors[code] });
    },
    [errors],
  );
}

/** What a material's card shows of its file's reading, and what it can start. */
export type MaterialFileActions = {
  reading: { cancelling: boolean } | undefined;
  onAttach: () => void;
  onCancelReading: () => void;
  onOpen: (file: MaterialFileInfo) => void;
  /** Whether the file was removed; a failure has been shown. */
  onRemove: () => Promise<boolean>;
};

/**
 * The running file readings of a list of materials and its one open reader. They belong to the
 * list and not to a material's card, because a card goes away when a filter leaves the material
 * out or the material moves into another group. Leaving the list cancels every reading; a material
 * that is no longer in `materials` (`null` before they are loaded) loses its reading and reader.
 */
export function useMaterialFiles({
  materials,
  onChanged,
}: {
  materials: readonly TrainingMaterial[] | null;
  onChanged: () => void;
}): { actionsOf: (materialId: string) => MaterialFileActions; reader: ReactNode } {
  const { t } = useTranslation();
  const showError = useShowMaterialFileError();
  const { readings, run, cancel } = useMaterialFileReadings();
  // The last opened file stays while its reader closes.
  const [reader, setReader] = useState<{ file: MaterialFileInfo; opened: boolean } | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const closeReader = useCallback(
    () => setReader((prev) => prev && { ...prev, opened: false }),
    [],
  );

  useEffect(() => {
    if (!materials) return;
    const ids = new Set(materials.map(({ id }) => id));
    for (const id of readings.keys()) if (!ids.has(id)) cancel(id);
    if (reader?.opened && !ids.has(reader.file.materialId)) closeReader();
  }, [materials, readings, cancel, reader, closeReader]);

  const attach = (materialId: string) =>
    run(materialId, async (signal) => {
      try {
        await tauri.coachAttachMaterialFile(materialId, t("FilePicker.Documents"), { signal });
      } catch (cause) {
        if (mountedRef.current && !signal.aborted) showError(cause);
      }
      // Also after a cancel: the file may have been stored while the cancel was on its way.
      if (mountedRef.current) onChanged();
    });

  const remove = async (materialId: string) => {
    try {
      await tauri.coachRemoveMaterialFile(materialId);
    } catch (cause) {
      if (mountedRef.current) showError(cause);
      return false;
    }
    if (mountedRef.current) onChanged();
    return true;
  };

  return {
    actionsOf: (materialId) => ({
      reading: readings.get(materialId),
      onAttach: () => void attach(materialId),
      onCancelReading: () => cancel(materialId),
      onOpen: (file) => setReader({ file, opened: true }),
      onRemove: () => remove(materialId),
    }),
    reader: reader && (
      <MaterialFileReader
        materialId={reader.file.materialId}
        file={reader.file}
        opened={reader.opened}
        onClose={closeReader}
        onChanged={onChanged}
        showError={showError}
      />
    ),
  };
}

/**
 * The attached file of one training material (Coach step 6): the attach action while the personal
 * Coach is on, "Reading the file…" with Cancel while the native read runs, and the file's name and
 * parts with Open, Replace and Remove. The reading and the reader Open shows belong to the list
 * (`useMaterialFiles`).
 */
export function MaterialFileLine({
  file,
  actions,
  coachUsable,
  filesUnavailable,
}: {
  file: MaterialFileInfo | undefined;
  actions: MaterialFileActions;
  coachUsable: boolean;
  filesUnavailable: boolean;
}) {
  const { t } = useTranslation();
  const summary = useMaterialFileSummary();
  const { reading, onAttach, onCancelReading, onOpen, onRemove } = actions;
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [removing, setRemoving] = useState(false);

  const remove = async () => {
    setRemoving(true);
    if (await onRemove()) setConfirmRemove(false);
    setRemoving(false);
  };

  if (reading) {
    return <MaterialFileReading cancelling={reading.cancelling} onCancel={onCancelReading} />;
  }

  if (!file) {
    if (!coachUsable || filesUnavailable) return null;
    return (
      <Group gap="xs">
        <Text size="xs" c="dimmed" data-testid="training-material-file-none">
          {t("Coach.Training.Materials.File.None")}
        </Text>
        <Button
          size="compact-xs"
          variant="subtle"
          leftSection={<FileText size="0.875rem" strokeWidth={2} aria-hidden />}
          onClick={onAttach}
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
            {summary(file)}
          </Text>
        </Group>
        <Group gap={4} wrap="nowrap">
          <Button
            size="compact-xs"
            variant="subtle"
            onClick={() => onOpen(file)}
            data-testid="training-material-file-open"
          >
            {t("Coach.Training.Materials.File.Open")}
          </Button>
          {coachUsable && (
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={onAttach}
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
      {file.picturesMissing && (
        <Text size="xs" c="dimmed" data-testid="training-material-file-pictures-missing">
          {t("Coach.Training.Materials.File.PicturesMissing")}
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

type LoadedMaterialFile = {
  info: MaterialFileInfo;
  part: MaterialFilePartView | null;
  draft: string | null;
};

function missingPartError(): CoachCommandError {
  return new CoachCommandError("notFound");
}

/** Reads of a file that is written again and again while it loads, before the load gives up. */
const MAX_LOAD_ATTEMPTS = 3;

/** First part for the pager, and the concatenated text of a text file for the editor. */
async function loadFirstAndDraft(materialId: string): Promise<LoadedMaterialFile> {
  for (let attempt = 0; attempt < MAX_LOAD_ATTEMPTS; attempt += 1) {
    const loaded = await readFirstAndDraft(materialId);
    if (loaded !== null) return loaded;
  }
  throw new CoachCommandError("busy");
}

/** `null` when the file was written between two of the reads, so the parts do not belong together. */
async function readFirstAndDraft(materialId: string): Promise<LoadedMaterialFile | null> {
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
  if (rest.some((read) => read.info.addedAt !== first.info.addedAt)) return null;
  let draft = first.part.text;
  let previous = first.part;
  for (const read of rest) {
    if (read.part == null) throw missingPartError();
    // A line longer than one part is split across parts: a line break there would change the text.
    draft += previous.lineContinues ? read.part.text : `\n${read.part.text}`;
    previous = read.part;
  }
  return { info: first.info, part: first.part, draft };
}

/**
 * The reader of one file: its parts to page through, and a text file's editor, which holds every
 * part joined and saves that whole text.
 */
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
  // The version the draft was read from. A page turn may show a newer one, which `info` then names.
  const [draftVersion, setDraftVersion] = useState<number | null>(null);
  const [replaceChange, setReplaceChange] = useState(false);
  const [loading, setLoading] = useState(false);
  const [paging, setPaging] = useState(false);
  const [saving, setSaving] = useState(false);
  const { changed, markFilled } = useFilledDraft(draft);
  const { requestClose, question } = useDiscardGuard({
    opened,
    changed,
    onClose,
    testId: "training-material-file-discard",
  });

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

  const applyRead = useCallback(
    (number: number, next: MaterialFileInfo, view: MaterialFilePartView | null) => {
      setInfo(next);
      setPartNumber(number);
      setPart(view);
    },
    [],
  );

  const applyLoaded = useCallback(
    (loaded: LoadedMaterialFile) => {
      applyRead(1, loaded.info, loaded.part);
      if (loaded.draft != null) setDraft(loaded.draft);
      setDraftVersion(loaded.info.addedAt);
      markFilled();
    },
    [applyRead, markFilled],
  );

  useEffect(() => {
    setReplaceChange(false);
    setDraftVersion(null);
    // Opening and closing both empty the draft below.
    markFilled();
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
        applyLoaded(loaded);
      } catch (cause) {
        if (loadSeqRef.current !== seq || !mountedRef.current) return;
        showErrorRef.current(cause);
        onCloseRef.current();
      } finally {
        if (loadSeqRef.current === seq && mountedRef.current) setLoading(false);
      }
    })();
  }, [opened, materialId, applyLoaded, markFilled]);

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
      const saved = await tauri.coachSaveMaterialText(
        materialId,
        draft,
        editBaseOf(draftVersion, replaceChange),
      );
      if (!mountedRef.current) return;
      if (loadSeqRef.current !== seq) return;
      setInfo(saved);
      setDraftVersion(saved.addedAt);
      markFilled();
      setReplaceChange(false);
      onChangedRef.current();
      const loaded = await loadFirstAndDraft(materialId);
      if (loadSeqRef.current !== seq || !mountedRef.current) return;
      applyLoaded(loaded);
    } catch (cause) {
      // The reader may show another file by now.
      if (loadSeqRef.current !== seq || !mountedRef.current) return;
      if (isEditConflict(coachErrorCode(cause))) setReplaceChange(true);
      else showErrorRef.current(cause);
    } finally {
      if (loadSeqRef.current === seq && mountedRef.current) setSaving(false);
    }
  };

  return (
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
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
                  {replaceChange && (
                    <Text
                      size="sm"
                      c="danger"
                      role="alert"
                      data-testid="training-material-file-conflict"
                    >
                      {t("Coach.Notebook.Error.Conflict")}
                    </Text>
                  )}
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
      {question}
    </>
  );
}
