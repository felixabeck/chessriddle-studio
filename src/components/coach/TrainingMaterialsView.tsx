import {
  Alert,
  Badge,
  Button,
  Card,
  Group,
  Loader,
  Stack,
  Switch,
  Text,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import {
  AlertCircle,
  Check,
  ExternalLink as ExternalLinkIcon,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MaterialFileInfo, NotebookError, TrainingArea, TrainingMaterial } from "@/bindings";
import { ExternalLink } from "@/components/common/ExternalLink";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { personalCoachOnAtom } from "@/state/coachAvailability";
import { readNotebookRows } from "@/utils/coach/notebook";
import { parseExternalMaterialLocation, TRAINING_LIST_PAGE_SIZE } from "@/utils/coach/training";
import classes from "./CoachPage.module.css";
import {
  coachTrainingShowFinishedMaterialsAtom,
  coachTrainingSnapshotAtom,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
} from "./coachPageState";
import { TrainingDeleteConfirmModal } from "./TrainingDeleteConfirmModal";
import { MaterialFileLine } from "./MaterialFileLine";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { TrainingMaterialDialog } from "./TrainingMaterialDialog";

type LoadedMaterialsPage = {
  queryKey: string;
  materials: TrainingMaterial[];
  total: number;
  files: MaterialFileInfo[];
  filesUnavailable: boolean;
};

export function TrainingMaterialsView({
  reloadKey,
  onStoreFatal,
}: {
  reloadKey: number;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}) {
  const { t } = useTranslation();
  const [showFinished, setShowFinished] = useAtom(coachTrainingShowFinishedMaterialsAtom);
  const [localReload, setLocalReload] = useState(0);

  const [loadedPage, setLoadedPage] = useState<LoadedMaterialsPage | null>(null);
  const loadedPageRef = useRef(loadedPage);
  loadedPageRef.current = loadedPage;
  const [kinds, setKinds] = useState<string[]>([]);
  const [areas, setAreas] = useState<TrainingArea[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<NotebookError | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const [dialogState, setDialogState] = useState<
    | { opened: false }
    | { opened: true; mode: "create" }
    | { opened: true; mode: "edit"; material: TrainingMaterial }
  >({ opened: false });
  const [deleteTarget, setDeleteTarget] = useState<TrainingMaterial | null>(null);

  const requestTokenRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestTokenRef.current += 1;
    };
  }, []);

  const currentQueryKey = showFinished ? "all" : "active";

  const fetchPage = useCallback(
    async (offset: number, append: boolean) => {
      const token = ++requestTokenRef.current;
      const queryKey = currentQueryKey;
      setListError(null);
      // A reload reads as many materials as the list shows, so it does not shrink (2026-12-10).
      const shown =
        !append && loadedPageRef.current?.queryKey === queryKey
          ? loadedPageRef.current.materials.length
          : 0;
      if (append) {
        setLoadingMore(true);
      } else {
        // A reload of the same list keeps the cards mounted, so a file that is still being read
        // on another material keeps its read (and its ticket).
        setLoadedPage((prev) => (prev?.queryKey === queryKey ? prev : null));
        setLoading(true);
      }

      try {
        const isCurrent = () => mountedRef.current && requestTokenRef.current === token;
        // Each page's files and whether they could be read belong to the materials read with it.
        const pageFiles: MaterialFileInfo[] = [];
        let pageFilesUnavailable = false;
        const read = await readNotebookRows(
          async (from) => {
            const page = await tauri.notebookListMaterials({
              includeFinished: showFinished,
              limit: TRAINING_LIST_PAGE_SIZE,
              offset: from,
            });
            pageFiles.push(...page.files);
            pageFilesUnavailable ||= page.filesUnavailable;
            return page;
          },
          (page) => page.materials,
          TRAINING_LIST_PAGE_SIZE,
          offset,
          shown,
          isCurrent,
        );
        if (!read) return;
        const { result, rows } = read;
        setLoadedPage((prev) => ({
          queryKey,
          materials:
            append && prev && prev.queryKey === queryKey ? [...prev.materials, ...rows] : rows,
          total: result.total,
          files:
            append && prev && prev.queryKey === queryKey
              ? [...prev.files, ...pageFiles]
              : pageFiles,
          filesUnavailable:
            append && prev && prev.queryKey === queryKey
              ? prev.filesUnavailable || pageFilesUnavailable
              : pageFilesUnavailable,
        }));
        setKinds(result.kinds);
        setAreas(result.areas);
        setListError(null);
      } catch (error) {
        if (!mountedRef.current || requestTokenRef.current !== token) return;
        const code = notebookErrorCode(error);
        if (code === "cancelled") return;
        if (isNotebookStoreFatalError(code)) {
          onStoreFatal(code);
          setListError(null);
        } else {
          setListError(code);
        }
      } finally {
        if (mountedRef.current && requestTokenRef.current === token) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [currentQueryKey, onStoreFatal, showFinished],
  );

  useEffect(() => {
    void fetchPage(0, false);
  }, [fetchPage, reloadKey, localReload]);

  const materials = loadedPage?.queryKey === currentQueryKey ? loadedPage.materials : [];
  // Only a first load of the list waits visibly: a reload keeps what it showed, empty included.
  const firstLoading = loading && loadedPage?.queryKey !== currentQueryKey;
  const total = loadedPage?.queryKey === currentQueryKey ? loadedPage.total : 0;
  const filesUnavailable =
    loadedPage?.queryKey === currentQueryKey ? loadedPage.filesUnavailable : false;
  const fileByMaterial = useMemo(() => {
    const map = new Map<string, MaterialFileInfo>();
    if (loadedPage?.queryKey === currentQueryKey) {
      for (const file of loadedPage.files) map.set(file.materialId, file);
    }
    return map;
  }, [currentQueryKey, loadedPage]);
  const personalCoachOn = useAtomValue(personalCoachOnAtom);
  const showFileHelper =
    materials.length > 0 && !filesUnavailable && (personalCoachOn || fileByMaterial.size > 0);
  const reloadList = useCallback(() => setLocalReload((n) => n + 1), []);

  const areaNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const area of areas) {
      map.set(area.id, area.name);
    }
    return map;
  }, [areas]);

  const handleToggleFinished = async (material: TrainingMaterial) => {
    setPendingId(material.id);
    try {
      await tauri.notebookSetMaterialFinished(material.id, !material.finished);
      if (!mountedRef.current) return;
      setLocalReload((n) => n + 1);
    } catch (error) {
      if (!mountedRef.current) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        onStoreFatal(code);
        return;
      }
      const message = formatTrainingErrorMessage(t, code, "materials");
      notifications.show({
        color: "danger",
        message,
      });
    } finally {
      if (mountedRef.current) {
        setPendingId(null);
      }
    }
  };

  const listErrorMessage = listError ? formatTrainingErrorMessage(t, listError, "materials") : null;
  const setTrainingSnapshot = useSetAtom(coachTrainingSnapshotAtom);
  useEffect(() => {
    setTrainingSnapshot({
      period: null,
      loading: firstLoading,
      error: listError,
      storeFatal: null,
    });
  }, [firstLoading, listError, setTrainingSnapshot]);

  return (
    <Stack gap="md" data-testid="training-materials-view">
      <div className={classes.notebookToolbar}>
        <Switch
          label={t("Coach.Training.Materials.ShowFinished")}
          checked={showFinished}
          onChange={(event) => setShowFinished(event.currentTarget.checked)}
          data-testid="training-materials-show-finished"
        />
        <Button
          leftSection={<Plus size="1rem" strokeWidth={2} aria-hidden />}
          onClick={() => setDialogState({ opened: true, mode: "create" })}
          data-testid="training-materials-add-button"
        >
          {t("Coach.Training.Materials.Add")}
        </Button>
      </div>

      {filesUnavailable && materials.length > 0 && (
        <Text size="xs" c="dimmed" data-testid="training-materials-files-unavailable">
          {t("Coach.Training.Materials.File.Unavailable")}
        </Text>
      )}
      {showFileHelper && (
        <Text size="xs" c="dimmed" data-testid="training-materials-file-helper">
          {t("Coach.Training.Materials.File.Helper")}
        </Text>
      )}

      {listErrorMessage && (
        <Alert
          color="danger"
          variant="light"
          icon={<AlertCircle size="1rem" />}
          data-testid="training-materials-error"
        >
          <Group justify="space-between" align="center" gap="sm" wrap="wrap">
            <Text size="sm">{listErrorMessage}</Text>
            <Button
              size="xs"
              variant="default"
              onClick={() => setLocalReload((n) => n + 1)}
              data-testid="training-materials-retry"
            >
              {t("Common.Retry")}
            </Button>
          </Group>
        </Alert>
      )}

      {firstLoading && !listError && (
        <Group justify="center" py="lg" data-testid="training-materials-loading">
          <Loader size="sm" />
        </Group>
      )}

      {!firstLoading && !listError && materials.length === 0 && (
        <Card
          withBorder
          radius="lg"
          padding="lg"
          className={classes.card}
          data-testid="training-materials-empty"
        >
          <Stack gap="xs">
            <Title order={2} size="h4">
              {t("Coach.Training.Materials.EmptyTitle")}
            </Title>
            <Text size="sm" c="dimmed">
              {t("Coach.Training.Materials.EmptyBody")}
            </Text>
          </Stack>
        </Card>
      )}

      {materials.length > 0 && (
        <Stack gap="sm" data-testid="training-materials-list">
          {materials.map((material) => {
            const externalHref = parseExternalMaterialLocation(material.location);
            const areaName = material.areaId ? areaNameById.get(material.areaId) : undefined;
            const isPending = pendingId === material.id;
            return (
              <Card
                key={material.id}
                withBorder
                radius="lg"
                padding="md"
                className={classes.card}
                data-testid="training-material-card"
              >
                <Stack gap="xs">
                  <div className={classes.notebookCardHeader}>
                    <div className={classes.notebookCardTitleBlock}>
                      <Text size="sm" fw={600} className={classes.notebookCardTitle}>
                        {material.title}
                      </Text>
                      <Group gap="xs" mt={4} wrap="wrap">
                        {material.kind && (
                          <Badge size="sm" variant="light" color="gray">
                            {material.kind}
                          </Badge>
                        )}
                        {areaName && (
                          <Badge size="sm" variant="light" color="gray">
                            {areaName}
                          </Badge>
                        )}
                        {material.finished && (
                          <Badge size="sm" variant="light" color="success">
                            {t("Coach.Training.Materials.FinishedBadge")}
                          </Badge>
                        )}
                      </Group>
                    </div>

                    <div className={classes.notebookCardActions}>
                      <IconAction
                        variant="subtle"
                        size="sm"
                        label={t("Coach.Notebook.Action.Edit")}
                        disabled={isPending}
                        onClick={() => setDialogState({ opened: true, mode: "edit", material })}
                        data-testid="training-material-edit"
                      >
                        <Pencil size="0.875rem" strokeWidth={2} aria-hidden />
                      </IconAction>
                      <IconAction
                        variant="subtle"
                        size="sm"
                        label={
                          material.finished
                            ? t("Coach.Training.Materials.Reopen")
                            : t("Coach.Training.Materials.Finish")
                        }
                        disabled={isPending}
                        onClick={() => void handleToggleFinished(material)}
                        data-testid="training-material-toggle-finished"
                      >
                        {material.finished ? (
                          <RotateCcw size="0.875rem" strokeWidth={2} aria-hidden />
                        ) : (
                          <Check size="0.875rem" strokeWidth={2} aria-hidden />
                        )}
                      </IconAction>
                      <IconAction
                        variant="subtle"
                        color="danger"
                        size="sm"
                        label={t("Common.Delete")}
                        disabled={isPending}
                        onClick={() => setDeleteTarget(material)}
                        data-testid="training-material-delete"
                      >
                        <Trash2 size="0.875rem" strokeWidth={2} aria-hidden />
                      </IconAction>
                    </div>
                  </div>

                  {material.location && (
                    <div className={classes.notebookCardSource}>
                      {externalHref ? (
                        <ExternalLink
                          href={externalHref}
                          size="xs"
                          data-testid="training-material-link"
                        >
                          <Group gap={4} display="inline-flex" align="center" wrap="nowrap">
                            <span>{material.location}</span>
                            <ExternalLinkIcon size="0.75rem" strokeWidth={2} aria-hidden />
                          </Group>
                        </ExternalLink>
                      ) : (
                        <Text size="xs" c="dimmed" data-testid="training-material-location-text">
                          {material.location}
                        </Text>
                      )}
                    </div>
                  )}

                  {material.note.trim().length > 0 && (
                    <Text size="sm" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
                      {material.note}
                    </Text>
                  )}

                  <MaterialFileLine
                    material={material}
                    file={fileByMaterial.get(material.id)}
                    personalCoachOn={personalCoachOn}
                    filesUnavailable={filesUnavailable}
                    onChanged={reloadList}
                  />
                </Stack>
              </Card>
            );
          })}

          {materials.length < total && (
            <Group justify="center">
              <Button
                variant="default"
                size="sm"
                loading={loadingMore}
                disabled={loading || loadingMore || listError !== null}
                onClick={() => void fetchPage(materials.length, true)}
                data-testid="training-materials-load-more"
              >
                {t("Coach.Notebook.Action.LoadMore")}
              </Button>
            </Group>
          )}
        </Stack>
      )}

      <TrainingMaterialDialog
        opened={dialogState.opened}
        mode={dialogState.opened ? dialogState.mode : "create"}
        material={dialogState.opened && dialogState.mode === "edit" ? dialogState.material : null}
        kinds={kinds}
        areas={areas}
        onClose={() => setDialogState({ opened: false })}
        onSaved={() => {
          setDialogState({ opened: false });
          setLocalReload((n) => n + 1);
        }}
      />

      <TrainingDeleteConfirmModal
        target={deleteTarget}
        onClearTarget={() => setDeleteTarget(null)}
        title={t("Coach.Training.Materials.DeleteTitle")}
        confirmMessage={t("Coach.Training.Materials.DeleteConfirm", {
          title: deleteTarget?.title ?? "",
        })}
        dialogTestId="training-material-delete-dialog"
        confirmTestId="training-material-confirm-delete"
        onDelete={(material) => tauri.notebookDeleteMaterial(material.id)}
        onDeleted={() => setLocalReload((n) => n + 1)}
        onStoreFatal={onStoreFatal}
      />
    </Stack>
  );
}
