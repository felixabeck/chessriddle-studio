import { Alert, Button, Group, Paper, Stack, Text, TextInput } from "@mantine/core";
import { AlertCircle, Check, ChevronDown, ChevronUp, Pencil, Plus, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MistakeCategory, NotebookError } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { DialogSaveAlert } from "@/components/common/DialogSaveAlert";
import { useDiscardGuard } from "@/components/common/useDiscardGuard";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  GAME_NOTE_MAX_CATEGORIES,
  GAME_NOTE_MAX_CATEGORY_NAME_CHARS,
  type MistakeCategoryNameError,
  validateMistakeCategoryName,
} from "@/utils/coach/notebook";
import { getDefaultMistakeCategoryNames } from "./mistakeCategoryNames";
import { formatNotebookErrorMessage } from "./notebookErrorText";

function formatCategoryNameError(
  t: ReturnType<typeof useTranslation>["t"],
  code: MistakeCategoryNameError | "invalidInput" | null,
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "nameRequired":
      return t("Coach.Notebook.Categories.NameRequired");
    case "nameTooLong":
      return t("Coach.Notebook.Categories.NameTooLong", {
        max: GAME_NOTE_MAX_CATEGORY_NAME_CHARS,
      });
    case "nameControlChars":
      return t("Coach.Notebook.Validation.SingleLineOnly");
    case "nameDuplicate":
      return t("Coach.Notebook.Categories.NameDuplicate");
    case "invalidInput":
      return t("Coach.Notebook.Categories.NameInvalid");
  }
}

export function MistakeCategoriesDialog({
  opened,
  onClose,
}: {
  opened: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();

  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<NotebookError | null>(null);
  const [categories, setCategories] = useState<MistakeCategory[]>([]);
  const [topError, setTopError] = useState<NotebookError | null>(null);
  const [mutating, setMutating] = useState(false);

  const [newName, setNewName] = useState("");
  const [addFieldError, setAddFieldError] = useState<
    MistakeCategoryNameError | "invalidInput" | null
  >(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [editFieldError, setEditFieldError] = useState<
    MistakeCategoryNameError | "invalidInput" | null
  >(null);

  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);

  // A category that is gone meanwhile has no row to rename.
  const renaming = categories.find(({ id }) => id === editingId);
  const renamed = renaming !== undefined && renaming.name !== editingName;
  const { requestClose, question } = useDiscardGuard({
    opened,
    changed: loaded && (newName.trim() !== "" || renamed),
    onClose,
    testId: "mistake-categories-discard",
  });

  const loadTokenRef = useRef(0);
  const openedRef = useRef(opened);
  openedRef.current = opened;
  const tRef = useRef(t);
  tRef.current = t;

  const loadCategories = useCallback(async () => {
    const token = ++loadTokenRef.current;
    setLoading(true);
    setLoaded(false);
    setLoadError(null);
    try {
      const result = await tauri.notebookListMistakeCategories(
        getDefaultMistakeCategoryNames(tRef.current),
      );
      if (!openedRef.current || loadTokenRef.current !== token) return;
      setCategories(result);
      setLoaded(true);
      setLoading(false);
    } catch (error) {
      if (!openedRef.current || loadTokenRef.current !== token) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      setLoading(false);
      setLoadError(code);
    }
  }, []);

  useEffect(() => {
    if (!opened) {
      loadTokenRef.current += 1;
      setLoaded(false);
      return;
    }
    setTopError(null);
    setMutating(false);
    setNewName("");
    setAddFieldError(null);
    setEditingId(null);
    setEditingName("");
    setEditFieldError(null);
    setConfirmRemoveId(null);
    void loadCategories();
  }, [opened, loadCategories]);

  const reloadAfterMutationError = useCallback(async () => {
    const token = ++loadTokenRef.current;
    try {
      const result = await tauri.notebookListMistakeCategories(
        getDefaultMistakeCategoryNames(tRef.current),
      );
      if (!openedRef.current || loadTokenRef.current !== token) return;
      setCategories(result);
    } catch {
      // Top error from the failed mutation stays visible.
    }
  }, []);

  const handleAdd = async () => {
    const clientError = validateMistakeCategoryName(newName, categories);
    if (clientError) {
      setAddFieldError(clientError);
      return;
    }
    setAddFieldError(null);
    setTopError(null);
    setMutating(true);
    try {
      const created = await tauri.notebookCreateMistakeCategory(newName.trim());
      if (!openedRef.current) return;
      setCategories((prev) => [...prev, created]);
      setNewName("");
    } catch (error) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      if (code === "invalidInput") {
        setAddFieldError("invalidInput");
      } else {
        setTopError(code);
        void reloadAfterMutationError();
      }
    } finally {
      if (openedRef.current) {
        setMutating(false);
      }
    }
  };

  const handleSaveRename = async () => {
    if (!editingId) return;
    const clientError = validateMistakeCategoryName(editingName, categories, editingId);
    if (clientError) {
      setEditFieldError(clientError);
      return;
    }
    setEditFieldError(null);
    setTopError(null);
    setMutating(true);
    try {
      const updated = await tauri.notebookRenameMistakeCategory(editingId, editingName.trim());
      if (!openedRef.current) return;
      setCategories((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
      setEditingId(null);
      setEditingName("");
    } catch (error) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      if (code === "invalidInput") {
        setEditFieldError("invalidInput");
      } else {
        setTopError(code);
        setEditingId(null);
        setEditingName("");
        void reloadAfterMutationError();
      }
    } finally {
      if (openedRef.current) {
        setMutating(false);
      }
    }
  };

  const handleMove = async (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= categories.length) return;
    const next = [...categories];
    const [moved] = next.splice(index, 1);
    next.splice(targetIndex, 0, moved);

    setTopError(null);
    setMutating(true);
    try {
      const reordered = await tauri.notebookReorderMistakeCategories(next.map((c) => c.id));
      if (!openedRef.current) return;
      setCategories(reordered);
    } catch (error) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      setTopError(code);
      void reloadAfterMutationError();
    } finally {
      if (openedRef.current) {
        setMutating(false);
      }
    }
  };

  const handleConfirmRemove = async (id: string) => {
    setTopError(null);
    setMutating(true);
    try {
      await tauri.notebookDeleteMistakeCategory(id);
      if (!openedRef.current) return;
      setCategories((prev) => prev.filter((c) => c.id !== id));
      setConfirmRemoveId(null);
      if (editingId === id) {
        setEditingId(null);
        setEditingName("");
      }
    } catch (error) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      setTopError(code);
      setConfirmRemoveId(null);
      void reloadAfterMutationError();
    } finally {
      if (openedRef.current) {
        setMutating(false);
      }
    }
  };

  const canRetryLoad = loadError !== null && loadError !== "damaged" && loadError !== "tooNew";

  return (
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
        pending={mutating}
        title={t("Coach.Notebook.Categories.Title")}
        size="md"
        centered
      >
        <Stack gap="sm" data-testid="mistake-categories-dialog">
          {loadError && (
            <Stack gap="sm" data-testid="mistake-categories-load-error">
              <Alert color="danger" variant="light" icon={<AlertCircle size="1rem" />}>
                <Text size="sm">{formatNotebookErrorMessage(t, loadError)}</Text>
              </Alert>
              <Group justify="flex-end" gap="sm">
                <Button variant="default" onClick={onClose}>
                  {t("Common.Close")}
                </Button>
                {canRetryLoad && (
                  <Button
                    onClick={() => void loadCategories()}
                    data-testid="mistake-categories-retry"
                  >
                    {t("Common.Retry")}
                  </Button>
                )}
              </Group>
            </Stack>
          )}

          {!loadError && (loading || !loaded) && (
            <Text size="sm" c="dimmed" data-testid="mistake-categories-loading">
              {t("Common.Loading")}
            </Text>
          )}

          {!loadError && !loading && loaded && (
            <>
              {topError && (
                <DialogSaveAlert testId="mistake-categories-error">
                  {topError === "full"
                    ? t("Coach.Notebook.Categories.LimitReached", { max: GAME_NOTE_MAX_CATEGORIES })
                    : formatNotebookErrorMessage(t, topError)}
                </DialogSaveAlert>
              )}

              {categories.length === 0 ? (
                <Text size="sm" c="dimmed" data-testid="mistake-categories-empty">
                  {t("Coach.Notebook.Categories.Empty")}
                </Text>
              ) : (
                <Stack gap="xs" data-testid="mistake-categories-list">
                  {categories.map((cat, index) => {
                    const isEditing = editingId === cat.id;
                    const isConfirmingRemove = confirmRemoveId === cat.id;

                    return (
                      <Paper
                        key={cat.id}
                        withBorder
                        variant="inset"
                        p="xs"
                        data-testid={`mistake-category-row-${cat.id}`}
                      >
                        {isEditing ? (
                          <form
                            onSubmit={(event) => {
                              event.preventDefault();
                              if (mutating) return;
                              void handleSaveRename();
                            }}
                          >
                            <Stack gap="xs">
                              <TextInput
                                aria-label={t("Coach.Notebook.Categories.RenameLabel")}
                                value={editingName}
                                onChange={(event) => {
                                  setEditingName(event.currentTarget.value);
                                  if (editFieldError) setEditFieldError(null);
                                }}
                                error={formatCategoryNameError(t, editFieldError)}
                                disabled={mutating}
                                data-testid={`mistake-category-rename-input-${cat.id}`}
                              />
                              <Group justify="flex-end" gap="xs">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="default"
                                  leftSection={<X size="0.875rem" aria-hidden />}
                                  onClick={() => {
                                    setEditingId(null);
                                    setEditingName("");
                                    setEditFieldError(null);
                                  }}
                                  disabled={mutating}
                                >
                                  {t("Common.Cancel")}
                                </Button>
                                <Button
                                  type="submit"
                                  size="xs"
                                  leftSection={<Check size="0.875rem" aria-hidden />}
                                  disabled={mutating}
                                  data-testid={`mistake-category-rename-save-${cat.id}`}
                                >
                                  {t("Common.Save")}
                                </Button>
                              </Group>
                            </Stack>
                          </form>
                        ) : isConfirmingRemove ? (
                          <Stack gap="xs" data-testid={`mistake-category-remove-confirm-${cat.id}`}>
                            <Text size="sm">
                              {t("Coach.Notebook.Categories.RemoveConfirm", { name: cat.name })}
                            </Text>
                            <Group justify="flex-end" gap="xs">
                              <Button
                                size="xs"
                                variant="default"
                                onClick={() => setConfirmRemoveId(null)}
                                disabled={mutating}
                              >
                                {t("Common.Cancel")}
                              </Button>
                              <Button
                                size="xs"
                                color="danger"
                                onClick={() => void handleConfirmRemove(cat.id)}
                                disabled={mutating}
                                data-testid={`mistake-category-remove-yes-${cat.id}`}
                              >
                                {t("Common.Delete")}
                              </Button>
                            </Group>
                          </Stack>
                        ) : (
                          <Group justify="space-between" gap="xs" wrap="nowrap">
                            <Text
                              size="sm"
                              style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}
                            >
                              {cat.name}
                            </Text>
                            <Group gap={4} wrap="nowrap">
                              <IconAction
                                label={t("Coach.Notebook.Categories.MoveUp")}
                                size="sm"
                                variant="subtle"
                                disabled={mutating || index === 0}
                                onClick={() => void handleMove(index, -1)}
                                data-testid={`mistake-category-up-${cat.id}`}
                              >
                                <ChevronUp size="0.875rem" aria-hidden />
                              </IconAction>
                              <IconAction
                                label={t("Coach.Notebook.Categories.MoveDown")}
                                size="sm"
                                variant="subtle"
                                disabled={mutating || index === categories.length - 1}
                                onClick={() => void handleMove(index, 1)}
                                data-testid={`mistake-category-down-${cat.id}`}
                              >
                                <ChevronDown size="0.875rem" aria-hidden />
                              </IconAction>
                              <IconAction
                                label={t("Coach.Notebook.Categories.Rename")}
                                size="sm"
                                variant="subtle"
                                disabled={mutating}
                                onClick={() => {
                                  setConfirmRemoveId(null);
                                  setEditingId(cat.id);
                                  setEditingName(cat.name);
                                  setEditFieldError(null);
                                }}
                                data-testid={`mistake-category-rename-${cat.id}`}
                              >
                                <Pencil size="0.875rem" aria-hidden />
                              </IconAction>
                              <IconAction
                                label={t("Common.Delete")}
                                size="sm"
                                variant="subtle"
                                color="danger"
                                disabled={mutating}
                                onClick={() => {
                                  setEditingId(null);
                                  setConfirmRemoveId(cat.id);
                                }}
                                data-testid={`mistake-category-remove-${cat.id}`}
                              >
                                <Trash2 size="0.875rem" aria-hidden />
                              </IconAction>
                            </Group>
                          </Group>
                        )}
                      </Paper>
                    );
                  })}
                </Stack>
              )}

              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (mutating || categories.length >= GAME_NOTE_MAX_CATEGORIES) return;
                  void handleAdd();
                }}
              >
                <Group align="flex-start" gap="xs" wrap="wrap">
                  <TextInput
                    style={{ flex: 1, minWidth: "12rem" }}
                    aria-label={t("Coach.Notebook.Categories.AddLabel")}
                    placeholder={t("Coach.Notebook.Categories.AddPlaceholder")}
                    value={newName}
                    onChange={(event) => {
                      setNewName(event.currentTarget.value);
                      if (addFieldError) setAddFieldError(null);
                    }}
                    error={formatCategoryNameError(t, addFieldError)}
                    disabled={mutating || categories.length >= GAME_NOTE_MAX_CATEGORIES}
                    data-testid="mistake-category-add-input"
                  />
                  <Button
                    type="submit"
                    variant="default"
                    leftSection={<Plus size="0.875rem" aria-hidden />}
                    disabled={mutating || categories.length >= GAME_NOTE_MAX_CATEGORIES}
                    data-testid="mistake-category-add-button"
                  >
                    {t("Coach.Notebook.Categories.Add")}
                  </Button>
                </Group>
              </form>

              <Group justify="flex-end" mt="xs">
                <Button variant="default" onClick={requestClose} disabled={mutating}>
                  {t("Common.Close")}
                </Button>
              </Group>
            </>
          )}
        </Stack>
      </AppModal>
      {question}
    </>
  );
}
