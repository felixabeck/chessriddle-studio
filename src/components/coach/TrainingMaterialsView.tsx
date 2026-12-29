import {
  Alert,
  Button,
  Card,
  Group,
  Loader,
  SegmentedControl,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { AlertCircle, Plus } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  NotebookError,
  TrainingMaterial,
  TrainingMaterialListResult,
  TrainingMaterialStatus,
} from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { assistantAvailableAtom } from "@/state/coachAvailability";
import { countByStatus, groupMaterials, MATERIAL_STATUSES } from "@/utils/coach/materialGroups";
import classes from "./CoachPage.module.css";
import {
  coachMaterialFilterAtom,
  coachTrainingSnapshotAtom,
  isNotebookStoreFatalError,
  type MaterialStatusFilter,
  type NotebookStoreFatalState,
} from "./coachPageState";
import { useMaterialFiles } from "./MaterialFileLine";
import { useMaterialStatusLabel } from "./MaterialStatusSelect";
import { readTrainingMaterials } from "./readTrainingMaterials";
import { TrainingDeleteConfirmModal } from "./TrainingDeleteConfirmModal";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { TrainingMaterialCard } from "./TrainingMaterialCard";
import { TrainingMaterialDialog } from "./TrainingMaterialDialog";
import { TrainingMaterialGroups } from "./TrainingMaterialGroups";

const NO_MATERIALS: TrainingMaterial[] = [];

/** The spellings of a source or series in use, each once, for the dialog's suggestions. */
function namesInUse(materials: readonly TrainingMaterial[], field: "source" | "series"): string[] {
  const names = materials.map((material) => material[field]).filter((name) => name !== null);
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}

export function TrainingMaterialsView({
  reloadKey,
  onStoreFatal,
}: {
  reloadKey: number;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}) {
  const { t } = useTranslation();
  const statusLabel = useMaterialStatusLabel();
  const [chosenFilter, setChosenFilter] = useAtom(coachMaterialFilterAtom);
  const [localReload, setLocalReload] = useState(0);

  const [loaded, setLoaded] = useState<TrainingMaterialListResult | null>(null);
  const [listError, setListError] = useState<NotebookError | null>(null);
  const [pendingIds, setPendingIds] = useState<ReadonlySet<string>>(new Set());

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

  // A reload keeps the list on screen.
  const fetchMaterials = useCallback(async () => {
    const token = ++requestTokenRef.current;
    const isCurrent = () => mountedRef.current && requestTokenRef.current === token;
    setListError(null);
    try {
      const result = await readTrainingMaterials(true, isCurrent);
      if (result) setLoaded(result);
    } catch (error) {
      if (!isCurrent()) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        onStoreFatal(code);
      } else {
        setListError(code);
      }
    }
  }, [onStoreFatal]);

  useEffect(() => {
    void fetchMaterials();
  }, [fetchMaterials, reloadKey, localReload]);

  const materials = loaded?.materials ?? NO_MATERIALS;
  // Only a first load of the list waits visibly: a reload keeps what it showed, empty included.
  const firstLoading = loaded === null && listError === null;
  const filesUnavailable = loaded?.filesUnavailable ?? false;
  const fileByMaterial = useMemo(
    () => new Map((loaded?.files ?? []).map((file) => [file.materialId, file])),
    [loaded],
  );
  const areaNameById = useMemo(
    () => new Map((loaded?.areas ?? []).map((area) => [area.id, area.name])),
    [loaded],
  );
  const coachUsable = useAtomValue(assistantAvailableAtom);
  const showFileHelper =
    materials.length > 0 && !filesUnavailable && (coachUsable || fileByMaterial.size > 0);
  const reloadList = useCallback(() => setLocalReload((n) => n + 1), []);
  const materialFiles = useMaterialFiles({
    materials: loaded?.materials ?? null,
    onChanged: reloadList,
  });

  const counts = useMemo(() => countByStatus(materials), [materials]);
  const filter = chosenFilter ?? (counts.active > 0 ? "active" : "all");
  const entries = useMemo(
    () =>
      groupMaterials(
        filter === "all" ? materials : materials.filter((material) => material.status === filter),
      ),
    [filter, materials],
  );
  const sources = useMemo(() => namesInUse(materials, "source"), [materials]);
  const series = useMemo(() => namesInUse(materials, "series"), [materials]);

  const setPending = (id: string, pending: boolean) =>
    setPendingIds((prev) => {
      const next = new Set(prev);
      if (pending) next.add(id);
      else next.delete(id);
      return next;
    });

  const handleStatus = async (
    material: TrainingMaterial,
    status: TrainingMaterialStatus | null,
  ) => {
    setPending(material.id, true);
    try {
      await tauri.notebookSetMaterialStatus(material.id, status);
      if (!mountedRef.current) return;
      reloadList();
    } catch (error) {
      if (!mountedRef.current) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        onStoreFatal(code);
        return;
      }
      const message = formatTrainingErrorMessage(t, code, "materials");
      notifications.show({ color: "danger", message });
    } finally {
      if (mountedRef.current) setPending(material.id, false);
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
        {materials.length > 0 ? (
          <SegmentedControl
            size="xs"
            className={classes.materialFilter}
            aria-label={t("Coach.Training.Materials.FilterLabel")}
            data={[
              { value: "all", label: `${t("Common.All")} (${materials.length})` },
              ...MATERIAL_STATUSES.map((status) => ({
                value: status,
                label: `${statusLabel(status)} (${counts[status]})`,
              })),
            ]}
            value={filter}
            onChange={(value) => setChosenFilter(value as MaterialStatusFilter)}
            data-testid="training-materials-filter"
          />
        ) : (
          <span />
        )}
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
              onClick={reloadList}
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
          {entries.length === 0 && (
            <Text size="sm" c="dimmed" data-testid="training-materials-filter-empty">
              {t("Coach.Training.Materials.FilterEmpty")}
            </Text>
          )}
          <TrainingMaterialGroups
            entries={entries}
            renderMaterial={(material, groupNames) => (
              <TrainingMaterialCard
                key={material.id}
                material={material}
                areaName={material.areaId ? areaNameById.get(material.areaId) : undefined}
                groupNames={groupNames}
                file={fileByMaterial.get(material.id)}
                fileActions={materialFiles.actionsOf(material.id)}
                coachUsable={coachUsable}
                filesUnavailable={filesUnavailable}
                pending={pendingIds.has(material.id)}
                onStatus={(target, status) => void handleStatus(target, status)}
                onEdit={(target) =>
                  setDialogState({ opened: true, mode: "edit", material: target })
                }
                onDelete={setDeleteTarget}
              />
            )}
          />
        </Stack>
      )}

      {materialFiles.reader}

      <TrainingMaterialDialog
        opened={dialogState.opened}
        mode={dialogState.opened ? dialogState.mode : "create"}
        material={dialogState.opened && dialogState.mode === "edit" ? dialogState.material : null}
        kinds={loaded?.kinds ?? []}
        sources={sources}
        series={series}
        areas={loaded?.areas ?? []}
        canChooseFile={coachUsable && loaded !== null && !filesUnavailable}
        onClose={() => setDialogState({ opened: false })}
        onSaved={() => {
          setDialogState({ opened: false });
          reloadList();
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
        onDeleted={reloadList}
        onStoreFatal={onStoreFatal}
      />
    </Stack>
  );
}
