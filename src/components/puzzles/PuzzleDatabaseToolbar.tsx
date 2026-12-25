import { Group, Select } from "@mantine/core";
import { Settings, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  PathRef,
  PuzzleDatabaseInfo,
  PuzzleDatabaseProblem,
  UnusablePuzzleDatabase,
} from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { puzzleDatabaseExtension } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";
import ConfirmModal from "../common/ConfirmModal";

const addOptionLabel = (label: string) => `+ ${label}`;
const databaseName = (title: string) => title.split(puzzleDatabaseExtension)[0];

function PuzzleDatabaseToolbar({
  puzzleDbs,
  unusableDbs,
  selectedDb,
  onSelectDb,
  onAdd,
  settingsOpened,
  onToggleSettings,
  onDeleteConfirmed,
}: {
  puzzleDbs: PuzzleDatabaseInfo[];
  /** Files of the folder that cannot be used: shown with their problem, never selectable. */
  unusableDbs: UnusablePuzzleDatabase[];
  selectedDb: PathRef | null;
  onSelectDb: (database: PathRef) => void;
  onAdd: () => void;
  settingsOpened: boolean;
  onToggleSettings: () => void;
  onDeleteConfirmed: (database: PathRef, close: () => void) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [deleteModalOpened, setDeleteModalOpened] = useState(false);
  const problemText = (problem: PuzzleDatabaseProblem) => {
    switch (problem) {
      case "not-puzzle-database":
        return t("Puzzle.DatabaseProblem.NotPuzzleDatabase");
      case "damaged":
        return t("Puzzle.DatabaseProblem.Damaged");
      case "busy":
        return t("Puzzle.DatabaseProblem.Busy");
      case "unreadable":
        return t("Puzzle.DatabaseProblem.Unreadable");
    }
  };

  return (
    <>
      <ConfirmModal
        title={t("Puzzle.DeleteDatabase")}
        description={t("Puzzle.DeleteDatabaseConfirm")}
        opened={deleteModalOpened}
        onClose={() => setDeleteModalOpened(false)}
        onConfirm={async () => {
          if (selectedDb) await onDeleteConfirmed(selectedDb, () => setDeleteModalOpened(false));
        }}
      />
      <Group justify="space-between" pb="sm">
        <Select
          style={{ flex: 1 }}
          data={[
            ...puzzleDbs.map((p) => ({
              label: databaseName(p.title),
              value: capabilityKey(p.path),
            })),
            ...unusableDbs.map((file, index) => ({
              label: `${databaseName(file.title)} (${problemText(file.problem)})`,
              // Two file names can read the same once their unreadable characters are replaced.
              value: `unusable:${index}`,
              disabled: true,
            })),
            { label: addOptionLabel(t("Common.AddNew")), value: "add" },
          ]}
          value={selectedDb ? capabilityKey(selectedDb) : null}
          allowDeselect={false}
          placeholder={t("Puzzle.SelectDatabase")}
          onChange={(v) => {
            if (v === "add") {
              onAdd();
              return;
            }
            const chosen = puzzleDbs.find((database) => capabilityKey(database.path) === v);
            if (chosen) onSelectDb(chosen.path);
          }}
        />
        <Group gap="xs">
          <IconAction
            label={t("Puzzle.DeleteDatabase")}
            color="danger"
            disabled={!selectedDb}
            onClick={() => setDeleteModalOpened(true)}
          >
            <Trash2 size={20} />
          </IconAction>
          <IconAction
            label={t("SideBar.Settings")}
            pressed={settingsOpened}
            onClick={onToggleSettings}
          >
            <Settings size={20} />
          </IconAction>
        </Group>
      </Group>
    </>
  );
}

export default PuzzleDatabaseToolbar;
