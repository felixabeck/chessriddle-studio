import type {
  FileWorkspaceHandle,
  LibrarySyncAttemptFailure,
  LibrarySyncDatabaseFolderAnswer,
  LibrarySyncError,
  LibrarySyncFile,
  LibrarySyncFileStatus,
  LibrarySyncGameProblem,
  LibrarySyncHandle,
  LibrarySyncRefusal,
  LibrarySyncRemoteFile,
  LibrarySyncResolution,
  LibrarySyncSnapshot,
  LibrarySyncState,
  LibrarySyncTransferProblem,
  LibrarySyncTurnOffMode,
} from "@/bindings";
import AppModal from "@/components/common/AppModal";
import { useScaledMaxWidth } from "@/hooks/useScaledMaxWidth";
import { capabilityKey } from "@/utils/pathCapabilities";
import { Alert, Box, Button, Checkbox, Group, Progress, Radio, Stack, Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { folderPathDisplayName } from "./fileLabels";
import { LibrarySyncBadge, type LibrarySyncBadgeColor } from "./LibrarySyncBadge";
import { libraryButtonProps, libraryDangerButtonProps } from "./presentation";
import { COMPACT_DIALOG_WIDTH_EM } from "../files/LibraryDialogs";
import { MoveToTrashConfirm } from "../files/MoveToTrashConfirm";

export type LibrarySyncDialogProps = {
  opened: boolean;
  onClose: () => void;
  snapshot: LibrarySyncSnapshot;
  busy: boolean;
  error: LibrarySyncError | null;
  onTurnOn: (deselected: LibrarySyncHandle[]) => Promise<void>;
  onTurnOff: (mode: LibrarySyncTurnOffMode) => Promise<void>;
  onSetFileSelected: (file: LibrarySyncHandle, selected: boolean) => Promise<void>;
  onSyncNow: () => Promise<void>;
  onGetRemote: (ids: string[]) => Promise<void>;
  onAnswerDatabaseFolder: (answer: LibrarySyncDatabaseFolderAnswer) => Promise<void>;
  onResolveConflict: (
    file: LibrarySyncHandle,
    choice: LibrarySyncResolution,
    serverVersion: number,
    localSha: string,
  ) => Promise<void>;
  trashActionFor: TrashActionFor;
};

/** The Library's trash action for a file it lists, or `null` for one it does not. */
export type TrashActionFor = (file: FileWorkspaceHandle) => (() => Promise<void>) | null;

type FileStatusBadge = {
  label: string;
  color: LibrarySyncBadgeColor;
};

function fileStatusPresentation(status: LibrarySyncFileStatus, t: TFunction): FileStatusBadge {
  switch (status.kind) {
    case "synced":
      return {
        label: t("Library.Sync.File.Synced", { defaultValue: "Synced" }),
        color: "success",
      };
    case "pending":
      return {
        label: t("Library.Sync.File.Pending", { defaultValue: "Waiting" }),
        color: "gray",
      };
    case "uploading":
      return {
        label: t("Library.Sync.File.Uploading", { defaultValue: "Uploading" }),
        color: "gold",
      };
    case "notSelected":
      return {
        label: t("Library.Sync.File.NotSelected", { defaultValue: "Not selected" }),
        color: "gray",
      };
    case "tooLarge":
      return {
        label: t("Library.Sync.File.TooLarge", { defaultValue: "Too large" }),
        color: "warning",
      };
    case "tooManyMoves":
      return {
        label: t("Library.Sync.File.TooManyMoves", { defaultValue: "Too many moves" }),
        color: "warning",
      };
    case "tooManyGames":
      return {
        label: t("Library.Sync.File.TooManyGames", { defaultValue: "Too many games" }),
        color: "warning",
      };
    case "invalidPgn":
      return {
        label:
          status.gameNumber !== null
            ? t("Library.Sync.File.InvalidPgnGame", {
                defaultValue: "Game {{gameNumber}} could not be read",
                gameNumber: status.gameNumber,
              })
            : t("Library.Sync.File.InvalidPgn", { defaultValue: "Could not be read as PGN" }),
        color: "danger",
      };
    case "unsupportedVariant":
      return {
        label: t("Library.Sync.File.UnsupportedVariant", {
          defaultValue: "Variant not supported",
        }),
        color: "warning",
      };
    case "tooComplex":
      return {
        label: t("Library.Sync.File.TooComplex", { defaultValue: "Too complex" }),
        color: "warning",
      };
    case "commentTooLong":
      return {
        label: t("Library.Sync.File.CommentTooLong", { defaultValue: "Comment too long" }),
        color: "warning",
      };
    case "empty":
      return {
        label: t("Library.Sync.File.Empty", { defaultValue: "No games" }),
        color: "warning",
      };
    case "noGamesYet":
      return {
        label: t("Library.Sync.File.Empty", { defaultValue: "No games" }),
        color: "gray",
      };
    case "libraryFull":
      return {
        label: t("Library.Sync.File.LibraryFull", { defaultValue: "Library is full" }),
        color: "warning",
      };
    case "storageFull":
      return {
        label: t("Library.Sync.File.StorageFull", { defaultValue: "Storage is full" }),
        color: "warning",
      };
    case "unreadable":
      return {
        label: t("Library.Sync.File.Unreadable", {
          defaultValue: "File could not be read",
        }),
        color: "danger",
      };
    case "rejected":
      return {
        label: t("Library.Sync.File.Rejected", {
          defaultValue: "Not accepted by the website",
        }),
        color: "danger",
      };
    case "conflict":
      return {
        label: status.sameName
          ? t("Library.Sync.File.SameName", { defaultValue: "Same name, different content" })
          : t("Library.Sync.File.Conflict", {
              defaultValue: "Changed on another device",
            }),
        color: "warning",
      };
    case "removedElsewhere":
      return {
        label: t("Library.Sync.File.RemovedElsewhere", {
          defaultValue: "Removed on another computer",
        }),
        color: "warning",
      };
    case "downloading":
      return {
        label: t("Library.Sync.File.Downloading", {
          defaultValue: "Updating from ChessRiddle",
        }),
        color: "gold",
      };
    case "downloadFailed":
    case "updateFailed":
      return {
        label: transferProblemText(status.problem, t),
        color: "danger",
      };
  }
}

function transferProblemText(problem: LibrarySyncTransferProblem, t: TFunction): string {
  switch (problem) {
    case "gone":
      return t("Library.Sync.Transfer.Gone", {
        defaultValue: "No longer on ChessRiddle",
      });
    case "tooLarge":
      return t("Library.Sync.Transfer.TooLarge", {
        defaultValue: "Too large to download",
      });
    case "corrupt":
      return t("Library.Sync.Transfer.Corrupt", {
        defaultValue: "Download failed",
      });
    case "invalid":
      return t("Library.Sync.Transfer.Invalid", {
        defaultValue: "Downloaded file cannot be read",
      });
    case "needsNewerWebsite":
      return t("Library.Sync.Transfer.NeedsNewerWebsite", {
        defaultValue: "Newer version on ChessRiddle, download not available yet",
      });
    case "safetyVersion":
      return t("Library.Sync.Transfer.SafetyVersion", {
        defaultValue: "Not updated: the current version could not be saved first",
      });
    case "localWrite":
      return t("Library.Sync.Transfer.LocalWrite", {
        defaultValue: "Download could not be saved",
      });
  }
}

function refusalStatus(refusal: LibrarySyncRefusal): LibrarySyncFileStatus | null {
  switch (refusal) {
    case "tooLarge":
      return { kind: "tooLarge" };
    case "tooManyGames":
      return { kind: "tooManyGames" };
    case "tooManyMoves":
      return { kind: "tooManyMoves" };
    case "invalidPgn":
      return { kind: "invalidPgn", gameNumber: null, problem: null, header: null };
    case "libraryFull":
      return { kind: "libraryFull" };
    case "storageFull":
      return { kind: "storageFull" };
    case "other":
      return null;
  }
}

function attemptFailureText(failure: LibrarySyncAttemptFailure, t: TFunction): string {
  if (failure.kind === "transfer") return transferProblemText(failure.problem, t);
  const refused = t("Library.Sync.Conflict.Refused", {
    defaultValue: "ChessRiddle did not accept your version.",
  });
  const status = refusalStatus(failure.status);
  return status ? `${refused} ${fileStatusPresentation(status, t).label}` : refused;
}

function RemoteFilesSection({
  files,
  busy,
  onGet,
  t,
}: {
  files: LibrarySyncRemoteFile[];
  busy: boolean;
  onGet: (ids: string[]) => void;
  t: TFunction;
}) {
  const [unchecked, setUnchecked] = useState<Set<string>>(() => new Set());
  const chosen = files
    .filter((file) => file.status.kind !== "downloading" && !unchecked.has(file.id))
    .map((file) => file.id);
  return (
    <Stack gap="xs" miw={0}>
      <Text size="sm" fw={500}>
        {t("Library.Sync.Remote.Title", {
          total: files.length,
          defaultValue: "On ChessRiddle, not on this device ({{total}})",
        })}
      </Text>
      <Box mah="12rem" style={{ overflowY: "auto" }}>
        <Stack gap="xs" miw={0}>
          {files.map((file) => (
            <Group
              key={file.id}
              justify="space-between"
              align="center"
              gap="xs"
              wrap="wrap"
              miw={0}
            >
              <Checkbox
                miw={0}
                checked={!unchecked.has(file.id)}
                disabled={busy || file.status.kind === "downloading"}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  setUnchecked((previous) => {
                    const next = new Set(previous);
                    if (checked) next.delete(file.id);
                    else next.add(file.id);
                    return next;
                  });
                }}
                label={file.name}
                description={
                  file.source === "database"
                    ? t("Library.Sync.Remote.Database", { defaultValue: "Game database" })
                    : t("Library.Sync.Remote.File", { defaultValue: "PGN file" })
                }
                classNames={{ label: "wrap-anywhere" }}
                styles={{ root: { flex: "1 1 12rem", minWidth: 0 }, label: { minWidth: 0 } }}
              />
              {file.status.kind === "downloading" && (
                <LibrarySyncBadge color="gold">
                  {t("Library.Sync.Remote.Downloading", { defaultValue: "Downloading" })}
                </LibrarySyncBadge>
              )}
              {file.status.kind === "failed" && (
                <LibrarySyncBadge color="danger">
                  {transferProblemText(file.status.problem, t)}
                </LibrarySyncBadge>
              )}
            </Group>
          ))}
        </Stack>
      </Box>
      <Group justify="flex-end">
        <Button
          miw={0}
          {...libraryButtonProps}
          disabled={busy || chosen.length === 0}
          onClick={() => onGet(chosen)}
        >
          {t("Library.Sync.Remote.Get", { defaultValue: "Get from ChessRiddle" })}
        </Button>
      </Group>
    </Stack>
  );
}

function ConflictModal({
  file,
  busy,
  onClose,
  onChoose,
  t,
}: {
  file: LibrarySyncFile;
  busy: boolean;
  onClose: () => void;
  onChoose: (choice: LibrarySyncResolution) => void;
  t: TFunction;
}) {
  const lastAttempt = file.status.kind === "conflict" ? file.status.lastAttempt : null;
  const sameName = file.status.kind === "conflict" && file.status.sameName;
  const keepBothLabel = t("Library.Sync.Conflict.KeepBoth", { defaultValue: "Keep both" });
  const choices: { choice: LibrarySyncResolution; label: string; detail: string }[] = [
    {
      choice: "useWebsite",
      label: t("Library.Sync.Conflict.UseWebsite", { defaultValue: "Use the website version" }),
      detail: t("Library.Sync.Conflict.UseWebsiteDetail", {
        defaultValue:
          "Your changes on this device are replaced. Studio saves them as a version first.",
      }),
    },
    {
      choice: "keepMine",
      label: t("Library.Sync.Conflict.KeepMine", { defaultValue: "Keep mine" }),
      detail: t("Library.Sync.Conflict.KeepMineDetail", {
        defaultValue: "The changes from the other device are replaced on ChessRiddle.",
      }),
    },
    {
      choice: "keepBoth",
      label: keepBothLabel,
      detail: t("Library.Sync.Conflict.KeepBothDetail", {
        defaultValue: "The website version is saved as a copy next to your file. Both are synced.",
      }),
    },
  ];
  return (
    <AppModal
      opened
      onClose={onClose}
      title={
        sameName
          ? t("Library.Sync.File.SameName", { defaultValue: "Same name, different content" })
          : t("Library.Sync.Conflict.Title", { defaultValue: "Changed on two devices" })
      }
      size={`${COMPACT_DIALOG_WIDTH_EM}em`}
    >
      <Stack gap="sm" miw={0}>
        <Text size="sm">
          {sameName
            ? t("Library.Sync.Conflict.SameNameMessage", {
                name: file.name,
                keepBoth: keepBothLabel,
                defaultValue:
                  '"{{name}}" on this device and the file with this name on ChessRiddle have different content. Which version do you want to keep? If they are different files, choose "{{keepBoth}}".',
              })
            : t("Library.Sync.Conflict.Message", {
                name: file.name,
                defaultValue:
                  '"{{name}}" was changed on this device and on another device. Which version do you want to keep?',
              })}
        </Text>
        {lastAttempt && (
          <Alert color="danger" px="sm" role="status">
            {attemptFailureText(lastAttempt, t)}
          </Alert>
        )}
        {choices.map(({ choice, label, detail }) => (
          <Stack key={choice} gap={2} miw={0}>
            <Button
              miw={0}
              {...libraryButtonProps}
              variant="default"
              disabled={busy}
              onClick={() => onChoose(choice)}
            >
              {label}
            </Button>
            <Text size="xs" c="dimmed">
              {detail}
            </Text>
          </Stack>
        ))}
      </Stack>
    </AppModal>
  );
}

function stateSummary(
  state: LibrarySyncState,
  t: TFunction,
): { message: string; tone: "neutral" | "success" | "warning" | "danger" } {
  switch (state.status) {
    case "off":
      return { message: "", tone: "neutral" };
    case "otherFolder":
      return {
        message: t("Library.Sync.OtherFolder.Description", {
          defaultValue:
            "Sync is on for another Library folder. Turn off sync there before turning it on for this folder.",
        }),
        tone: "warning",
      };
    case "syncing":
      return {
        message: t("Library.Sync.Status.Syncing", {
          defaultValue: "Syncing {{done}} of {{total}}…",
          done: state.done,
          total: state.total,
        }),
        tone: "neutral",
      };
    case "synced":
      return {
        message: t("Library.Sync.Status.Synced", {
          defaultValue: "All selected files are synced.",
        }),
        tone: "success",
      };
    case "attention":
      return {
        message: t("Library.Sync.Status.Attention", {
          count: state.count,
          defaultValue: "{{count}} files could not be synced.",
        }),
        tone: "warning",
      };
    case "removing":
      return {
        message: t("Library.Sync.Status.Removing", {
          defaultValue: "Removing synced files from ChessRiddle ({{done}} of {{total}})…",
          done: state.done,
          total: state.total,
        }),
        tone: "warning",
      };
    case "offline":
      return {
        message: t("Library.Sync.Status.Offline", {
          defaultValue: "Offline. Sync will continue when ChessRiddle is reachable.",
        }),
        tone: "warning",
      };
    case "serverBusy":
      return {
        message: t("Library.Sync.Status.ServerBusy", {
          defaultValue: "ChessRiddle is busy. Sync will retry automatically.",
        }),
        tone: "warning",
      };
    case "serverError":
      return {
        message: t("Library.Sync.Status.ServerError", {
          defaultValue:
            "ChessRiddle could not complete the request. Sync will retry automatically.",
        }),
        tone: "danger",
      };
    case "signInNeeded":
      return {
        message: t("Library.Sync.Status.SignInNeeded", {
          defaultValue:
            "Your ChessRiddle session expired. Sign in again under Accounts to continue syncing.",
        }),
        tone: "danger",
      };
    case "unavailable":
      return {
        message: t("Library.Sync.Status.Unavailable", {
          defaultValue: "Library sync is not available on ChessRiddle yet.",
        }),
        tone: "warning",
      };
    case "folderUnavailable":
      return {
        message: t("Library.Sync.Status.FolderUnavailable", {
          defaultValue:
            "This Library folder is currently unavailable. No files were removed from ChessRiddle.",
        }),
        tone: "danger",
      };
    case "databaseFolderUnavailable":
      return {
        message: t("Library.Sync.Status.DatabaseFolderUnavailable", {
          defaultValue:
            "The database folder is currently unavailable, so its databases are not synced. Nothing was removed from ChessRiddle.",
        }),
        tone: "warning",
      };
    case "databaseFolderChanged":
      return {
        message: t("Library.Sync.Status.DatabaseFolderChanged", {
          defaultValue:
            "Synced databases that are not in the new database folder: {{total}}. Database sync is paused until you choose.",
          total: state.count,
        }),
        tone: "warning",
      };
    case "localError":
      return {
        message: t("Library.Sync.Status.LocalError", {
          defaultValue: "Could not read or save local sync state.",
        }),
        tone: "danger",
      };
    case "keyringError":
      return {
        message: t("Library.Sync.Status.KeyringError", {
          defaultValue:
            'This computer\'s keyring could not be read or written, so sync cannot use your ChessRiddle sign-in. Unlock the keyring, then choose "Sync now".',
        }),
        tone: "danger",
      };
  }
}

function commandErrorMessage(error: LibrarySyncError, t: TFunction): string {
  switch (error) {
    case "busy":
      return t("Library.Sync.CommandError.Busy", {
        defaultValue: "Sync is busy. Try again in a moment.",
      });
    case "localStorage":
      return stateSummary({ status: "localError" }, t).message;
    case "invalidWorkspace":
      return stateSummary({ status: "folderUnavailable" }, t).message;
    case "notActive":
      return t("Library.Sync.CommandError.NotActive", {
        defaultValue: "Sync is currently turned off.",
      });
    case "unavailable":
      return stateSummary({ status: "unavailable" }, t).message;
  }
}

/** Names the game the website rejected (players, event, date, round) and why, so it can be found. */
function rejectedGameDetail(status: LibrarySyncFileStatus, t: TFunction): string | null {
  if (status.kind !== "invalidPgn") return null;
  const { header, problem } = status;
  const parts: string[] = [];
  if (header) {
    if (header.white || header.black) {
      parts.push(`${header.white ?? "?"} – ${header.black ?? "?"}`);
    }
    if (header.event) parts.push(header.event);
    if (header.date) parts.push(header.date);
    if (header.round) {
      parts.push(
        t("Library.Sync.File.Round", { defaultValue: "Round {{round}}", round: header.round }),
      );
    }
  }
  const identity = parts.join(", ");
  const reason = problem === null ? null : gameProblemText(problem, t);
  if (identity && reason) return `${identity} · ${reason}`;
  return identity || reason;
}

function gameProblemText(problem: LibrarySyncGameProblem, t: TFunction): string {
  switch (problem) {
    case "illegalMove":
      return t("Library.Sync.File.Problem.IllegalMove", { defaultValue: "Illegal move" });
    case "invalidPosition":
      return t("Library.Sync.File.Problem.InvalidPosition", {
        defaultValue: "Invalid starting position",
      });
    case "emptyGame":
      return t("Library.Sync.File.Problem.EmptyGame", {
        defaultValue: "No headers and no moves",
      });
  }
}

function SyncFileList({
  files,
  isChecked,
  onToggle,
  busy,
  showBadge,
  t,
  renderActions,
}: {
  files: LibrarySyncFile[];
  isChecked: (file: LibrarySyncFile, key: string) => boolean;
  onToggle: (file: LibrarySyncFile, key: string, checked: boolean) => void;
  busy: boolean;
  showBadge: (status: LibrarySyncFileStatus) => boolean;
  t: TFunction;
  renderActions?: (file: LibrarySyncFile) => ReactNode;
}) {
  return (
    <Box mah="18rem" style={{ overflowY: "auto" }}>
      <Stack gap="xs" miw={0}>
        {files.map((file) => {
          const key = capabilityKey(file.handle);
          const badge = showBadge(file.status) ? fileStatusPresentation(file.status, t) : null;
          const detail = badge ? rejectedGameDetail(file.status, t) : null;
          return (
            <Stack key={key} gap={2} miw={0}>
              <Group justify="space-between" align="center" gap="xs" wrap="wrap" miw={0}>
                <Checkbox
                  miw={0}
                  checked={isChecked(file, key)}
                  disabled={busy}
                  onChange={(event) => onToggle(file, key, event.currentTarget.checked)}
                  label={file.name}
                  description={folderPathDisplayName(file.folderLabel, t) || undefined}
                  classNames={{ label: "wrap-anywhere" }}
                  styles={{
                    root: { flex: "1 1 12rem", minWidth: 0 },
                    labelWrapper: { minWidth: 0 },
                    label: { minWidth: 0 },
                  }}
                />
                {badge && <LibrarySyncBadge color={badge.color}>{badge.label}</LibrarySyncBadge>}
                {renderActions?.(file)}
              </Group>
              {detail && (
                <Text size="xs" c="dimmed" ta="right" className="wrap-anywhere">
                  {detail}
                </Text>
              )}
            </Stack>
          );
        })}
      </Stack>
    </Box>
  );
}

const showPreCheckBadge = (status: LibrarySyncFileStatus) =>
  status.kind === "tooLarge" || status.kind === "tooManyGames" || status.kind === "unreadable";

const showAllBadges = () => true;

function initialDeselectedKeys(files: LibrarySyncFile[]): Set<string> {
  return new Set(files.filter((file) => !file.selected).map((file) => capabilityKey(file.handle)));
}

export function LibrarySyncDialog({
  opened,
  onClose,
  snapshot,
  busy,
  error,
  onTurnOn,
  onTurnOff,
  onSetFileSelected,
  onSyncNow,
  onGetRemote,
  onResolveConflict,
  onAnswerDatabaseFolder,
  trashActionFor,
}: LibrarySyncDialogProps) {
  const [conflictKey, setConflictKey] = useState<string | null>(null);
  const [trashTarget, setTrashTarget] = useState<{
    name: string;
    trash: () => Promise<void>;
  } | null>(null);
  const databaseFolderPromptId = useId();
  const { t } = useTranslation();
  const compactDialog = useScaledMaxWidth(COMPACT_DIALOG_WIDTH_EM);
  const filesRef = useRef(snapshot.files);
  filesRef.current = snapshot.files;
  const [deselectedKeys, setDeselectedKeys] = useState<Set<string>>(() =>
    initialDeselectedKeys(snapshot.files),
  );
  const [turnOffConfirm, setTurnOffConfirm] = useState(false);
  const [turnOffMode, setTurnOffMode] = useState<LibrarySyncTurnOffMode>("keep");
  const workspaceKey = capabilityKey(snapshot.workspace);
  const status = snapshot.state.status;
  const active = snapshot.active;
  const conflictFile =
    conflictKey === null
      ? undefined
      : snapshot.files.find((file) => capabilityKey(file.handle) === conflictKey);

  useEffect(() => {
    setDeselectedKeys(initialDeselectedKeys(filesRef.current));
    setTurnOffConfirm(false);
    setTurnOffMode("keep");
    setConflictKey(null);
    setTrashTarget(null);
  }, [workspaceKey, opened]);

  useEffect(() => {
    if (!active || status === "removing") {
      setTurnOffConfirm(false);
      setTurnOffMode("keep");
      setConflictKey(null);
      setTrashTarget(null);
    }
    if (active) {
      setDeselectedKeys(new Set());
    } else {
      setDeselectedKeys(initialDeselectedKeys(filesRef.current));
    }
  }, [active, status]);

  const renderFileActions = (file: LibrarySyncFile) => {
    const buttonProps = {
      ...libraryButtonProps,
      size: "compact-sm",
      variant: "default",
      miw: 0,
      disabled: busy,
    };
    if (file.status.kind === "conflict") {
      return (
        <Button {...buttonProps} onClick={() => setConflictKey(capabilityKey(file.handle))}>
          {t("Library.Sync.Conflict.Resolve", { defaultValue: "Choose version" })}
        </Button>
      );
    }
    if (file.status.kind !== "removedElsewhere") return null;
    // Databases have no trash in Studio.
    const trash = file.handle.kind === "fileWorkspace" ? trashActionFor(file.handle) : null;
    return (
      <Group gap="xs" wrap="wrap" miw={0} ml="auto">
        <Button {...buttonProps} onClick={() => void onSetFileSelected(file.handle, true)}>
          {t("Library.Sync.File.UploadAgain", { defaultValue: "Upload again" })}
        </Button>
        {trash && (
          <Button {...buttonProps} onClick={() => setTrashTarget({ name: file.name, trash })}>
            {t("Files.MoveToTrash", { defaultValue: "Move to trash" })}
          </Button>
        )}
      </Group>
    );
  };

  const summary = stateSummary(snapshot.state, t);
  const turnOffChoiceSection = (
    <Stack gap="sm" pt="xs">
      <Radio.Group
        miw={0}
        label={t("Library.Sync.TurnOff.Prompt", {
          defaultValue: "What should happen to the synced files on ChessRiddle?",
        })}
        value={turnOffMode}
        onChange={(value) => setTurnOffMode(value as LibrarySyncTurnOffMode)}
      >
        <Stack gap="xs" mt="xs">
          <Radio
            miw={0}
            value="keep"
            disabled={busy}
            label={t("Library.Sync.TurnOff.Keep", {
              defaultValue: "Keep files on ChessRiddle (readable on the website)",
            })}
            classNames={{ label: "wrap-anywhere" }}
            styles={{ labelWrapper: { minWidth: 0 }, label: { minWidth: 0 } }}
          />
          <Radio
            miw={0}
            value="remove"
            disabled={busy}
            label={t("Library.Sync.TurnOff.Remove", {
              defaultValue: "Remove synced files from ChessRiddle",
            })}
            classNames={{ label: "wrap-anywhere" }}
            styles={{ labelWrapper: { minWidth: 0 }, label: { minWidth: 0 } }}
          />
        </Stack>
      </Radio.Group>
      <Group gap="xs" wrap="wrap">
        <Button
          miw={0}
          {...libraryDangerButtonProps}
          loading={busy}
          onClick={() => void onTurnOff(turnOffMode)}
        >
          {t("Library.Sync.TurnOff.Confirm", { defaultValue: "Turn off sync" })}
        </Button>
        <Button
          miw={0}
          variant="subtle"
          disabled={busy}
          onClick={() => {
            setTurnOffConfirm(false);
            setTurnOffMode("keep");
          }}
        >
          {t("Common.Cancel", { defaultValue: "Cancel" })}
        </Button>
      </Group>
    </Stack>
  );

  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      fullScreen={compactDialog}
      size="lg"
      pending={busy}
      className="wrap-anywhere"
      title={t("Library.Sync.Action", { defaultValue: "Sync with ChessRiddle" })}
    >
      <Stack gap="md" miw={0}>
        {error && (
          <Alert color="danger" role="alert" px="sm">
            {commandErrorMessage(error, t)}
          </Alert>
        )}

        {!active ? (
          snapshot.state.status === "folderUnavailable" ? (
            <Alert color="danger" role="status" px="sm">
              {summary.message}
            </Alert>
          ) : (
            <>
              <Stack gap="xs">
                <Text size="sm">
                  {t("Library.Sync.Off.Overview", {
                    defaultValue:
                      "Selected PGN files and game databases in this Library are uploaded to your private Library on ChessRiddle. Only your account can see them, and the website only reads them.",
                  })}
                </Text>
                <Text size="sm" c="dimmed">
                  {t("Library.Sync.Off.Excluded", {
                    defaultValue: "Downloaded game histories are not synced.",
                  })}
                </Text>
                <Text size="sm" c="dimmed">
                  {t("Library.Sync.Off.Limits", {
                    defaultValue:
                      "Limits: up to 100 files, 5 MB, 40,000 moves and 5,000 games per file.",
                  })}
                </Text>
              </Stack>

              {snapshot.files.length === 0 ? (
                <Text size="sm" c="dimmed">
                  {t("Library.Sync.EmptyFiles", {
                    defaultValue:
                      "No PGN files or game databases yet. New ones added later will sync automatically when selected by default.",
                  })}
                </Text>
              ) : (
                <SyncFileList
                  files={snapshot.files}
                  isChecked={(_file, key) => !deselectedKeys.has(key)}
                  onToggle={(_file, key, nextChecked) => {
                    setDeselectedKeys((current) => {
                      const next = new Set(current);
                      if (nextChecked) next.delete(key);
                      else next.add(key);
                      return next;
                    });
                  }}
                  busy={busy}
                  showBadge={showPreCheckBadge}
                  t={t}
                />
              )}

              <Group justify="flex-end" gap="xs" wrap="wrap">
                <Button
                  miw={0}
                  {...libraryButtonProps}
                  loading={busy}
                  onClick={() => {
                    const deselected = snapshot.files
                      .filter((file) => deselectedKeys.has(capabilityKey(file.handle)))
                      .map((file) => file.handle);
                    void onTurnOn(deselected);
                  }}
                >
                  {t("Library.Sync.TurnOn", { defaultValue: "Turn on sync" })}
                </Button>
              </Group>
            </>
          )
        ) : snapshot.state.status === "otherFolder" ? (
          <>
            <Alert color="warning" px="sm">
              {summary.message}
            </Alert>
            {turnOffConfirm ? (
              turnOffChoiceSection
            ) : (
              <Group gap="xs" wrap="wrap">
                <Button
                  miw={0}
                  {...libraryDangerButtonProps}
                  disabled={busy}
                  onClick={() => setTurnOffConfirm(true)}
                >
                  {t("Library.Sync.TurnOff", { defaultValue: "Turn off sync" })}
                </Button>
              </Group>
            )}
          </>
        ) : snapshot.state.status === "removing" ? (
          <Stack gap="sm" miw={0}>
            <Text size="sm" role="status">
              {summary.message}
            </Text>
            <Progress
              value={
                snapshot.state.total > 0
                  ? Math.round((snapshot.state.done / snapshot.state.total) * 100)
                  : 0
              }
              aria-label={summary.message}
            />
          </Stack>
        ) : (
          <>
            {summary.tone === "warning" || summary.tone === "danger" ? (
              <Alert color={summary.tone} role="status" px="sm">
                {summary.message}
              </Alert>
            ) : (
              <Text size="sm" role="status" fw={500}>
                {summary.message}
              </Text>
            )}

            {status === "databaseFolderChanged" && (
              <Stack gap="xs" role="group" aria-labelledby={databaseFolderPromptId}>
                <Text size="sm" id={databaseFolderPromptId}>
                  {t("Library.Sync.DatabaseFolder.Prompt", {
                    defaultValue:
                      "What should happen to their copies on ChessRiddle? Databases on this computer are not touched.",
                  })}
                </Text>
                <Group gap="xs" wrap="wrap">
                  <Button
                    miw={0}
                    {...libraryButtonProps}
                    disabled={busy}
                    onClick={() => void onAnswerDatabaseFolder("keep")}
                  >
                    {t("Library.Sync.DatabaseFolder.Keep", { defaultValue: "Keep copies" })}
                  </Button>
                  <Button
                    miw={0}
                    {...libraryDangerButtonProps}
                    disabled={busy}
                    onClick={() => void onAnswerDatabaseFolder("remove")}
                  >
                    {t("Library.Sync.DatabaseFolder.Remove", { defaultValue: "Remove copies" })}
                  </Button>
                </Group>
              </Stack>
            )}

            {snapshot.files.length > 0 && (
              <SyncFileList
                files={snapshot.files}
                isChecked={(file) => file.selected}
                onToggle={(file, _key, nextChecked) =>
                  void onSetFileSelected(file.handle, nextChecked)
                }
                busy={busy}
                showBadge={showAllBadges}
                t={t}
                renderActions={renderFileActions}
              />
            )}

            {snapshot.remoteFiles.length > 0 && (
              <RemoteFilesSection
                files={snapshot.remoteFiles}
                busy={busy}
                onGet={(ids) => void onGetRemote(ids)}
                t={t}
              />
            )}

            {conflictFile && conflictFile.status.kind === "conflict" && (
              <ConflictModal
                file={conflictFile}
                busy={busy}
                onClose={() => setConflictKey(null)}
                onChoose={(choice) => {
                  if (conflictFile.status.kind !== "conflict") return;
                  setConflictKey(null);
                  void onResolveConflict(
                    conflictFile.handle,
                    choice,
                    conflictFile.status.serverVersion,
                    conflictFile.status.localSha,
                  );
                }}
                t={t}
              />
            )}

            {trashTarget && (
              <MoveToTrashConfirm
                name={trashTarget.name}
                onClose={() => setTrashTarget(null)}
                onConfirm={async () => {
                  await trashTarget.trash();
                  // The list follows at once instead of at the next scan.
                  void onSyncNow();
                }}
              />
            )}

            {turnOffConfirm ? (
              turnOffChoiceSection
            ) : (
              <Group justify="space-between" gap="xs" wrap="wrap">
                <Button
                  miw={0}
                  {...libraryDangerButtonProps}
                  disabled={busy}
                  onClick={() => setTurnOffConfirm(true)}
                >
                  {t("Library.Sync.TurnOff", { defaultValue: "Turn off sync" })}
                </Button>
                <Button
                  miw={0}
                  {...libraryButtonProps}
                  loading={busy}
                  onClick={() => void onSyncNow()}
                >
                  {t("Library.Sync.SyncNow", { defaultValue: "Sync now" })}
                </Button>
              </Group>
            )}
          </>
        )}
      </Stack>
    </AppModal>
  );
}

export default LibrarySyncDialog;
