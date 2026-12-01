import { Button, Group, Stack, TextInput } from "@mantine/core";
import { useCallback, useContext, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";
import { focusTokens, resolveFocusPath } from "@/components/common/notationRows";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { wrappingButton } from "@/components/common/wrappingButton";
import { normalizePositionName } from "@/utils/pgnComment";
import { MAX_POSITION_NAME_LENGTH } from "@/utils/treeReducer";

// The limit counts characters; one character can take two UTF-16 units, which is what the input's
// maxLength counts. The exact limit is checked on the normalised name.
const NAME_INPUT_MAX_UNITS = MAX_POSITION_NAME_LENGTH * 2;

/**
 * Names or renames one position of a repertoire. Mounted per opening, so the field starts from
 * the name at that moment. An empty name is not offered for saving: removing a name has its own
 * action.
 */
export default function PositionNameModal({
  initialName,
  onSave,
  onClose,
}: {
  initialName?: string;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initialName ?? "");
  const normalized = normalizePositionName(name);
  const tooLong = [...normalized].length > MAX_POSITION_NAME_LENGTH;

  return (
    <AppModal
      opened
      onClose={onClose}
      title={initialName ? t("Notation.Name.RenameTitle") : t("Notation.Name.Title")}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (normalized === "" || tooLong) return;
          onSave(normalized);
        }}
      >
        <Stack>
          <TextInput
            data-autofocus
            label={t("Notation.Name.Label")}
            placeholder={t("Notation.Name.Placeholder")}
            value={name}
            maxLength={NAME_INPUT_MAX_UNITS}
            error={tooLong ? t("Notation.Name.TooLong", { max: MAX_POSITION_NAME_LENGTH }) : null}
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <Group justify="end">
            <Button styles={wrappingButton} variant="default" onClick={onClose}>
              {t("Common.Cancel")}
            </Button>
            <Button styles={wrappingButton} type="submit" disabled={normalized === "" || tooLong}>
              {t("Common.Save")}
            </Button>
          </Group>
        </Stack>
      </form>
    </AppModal>
  );
}

/**
 * The naming dialog for the tree of the surrounding `TreeStateContext`. `open(path)` asks for the
 * name of the position at `path`; the request remembers the position by its moves, so a line
 * promoted or reordered meanwhile still gets the name, and a deleted one, or another document,
 * gets nothing.
 */
export function usePositionNameDialog(): { open: (path: number[]) => void; dialog: ReactNode } {
  const store = useContext(TreeStateContext)!;
  const [request, setRequest] = useState<{
    documentId: number;
    tokens: string[];
    initialName?: string;
  } | null>(null);

  const open = useCallback(
    (path: number[]) => {
      const state = store.getState();
      const tokens = focusTokens(state.root, path);
      if (tokens.length === 0 || tokens.length !== path.length) return;
      setRequest({
        documentId: state.documentId,
        tokens,
        initialName: state.getNode(path)?.positionName,
      });
    },
    [store],
  );

  const dialog = request ? (
    <PositionNameModal
      initialName={request.initialName}
      onClose={() => setRequest(null)}
      onSave={(name) => {
        const state = store.getState();
        const path = resolveFocusPath(state.root, request.tokens);
        if (state.documentId === request.documentId && path.length === request.tokens.length) {
          state.setPositionName(path, name);
        }
        setRequest(null);
      }}
    />
  ) : null;

  return { open, dialog };
}
