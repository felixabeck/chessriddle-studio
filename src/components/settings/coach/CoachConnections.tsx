import { Alert, Badge, Box, Button, Group, Loader, Stack, Text } from "@mantine/core";
import { useAtom, useSetAtom } from "jotai";
import { Pencil, Trash2 } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CoachError,
  ConnectionKind,
  ConnectionSaved,
  ConnectionSummary,
  ModelList,
} from "@/bindings";
import { useSingleFlight } from "@/hooks/useSingleFlight";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  coachConnectionProblem,
  coachConnectionsAtom,
  coachPlanNoticeSeenAtom,
  coachSelectionAtom,
  openCoachUsage,
  rereadCoachModelsAtom,
  selectCoachConnection,
} from "@/state/coach";
import AppModal from "../../common/AppModal";
import { SignInLinkFallback } from "../../common/SignInLinkFallback";
import ConfirmModal, { durabilityUncertainMessage } from "../../common/ConfirmModal";
import ExplainedAction from "../../library/ExplainedAction";
import { IconAction } from "../../common/IconAction";
import classes from "../SettingsPage.module.css";
import { CoachConnectionModal } from "./CoachConnectionModal";
import { useChatGptSignIn, useGrokSignIn } from "./useSignIn";
import { useCoachErrorMessages } from "./useCoachErrorMessages";

type CheckResult = { models: ModelList } | { error: CoachError };

function ConnectionRow({
  connection,
  saves,
  onEdit,
  onRemove,
  onReload,
}: {
  connection: ConnectionSummary;
  /** How often this connection was saved here: a check made before the newest save says nothing. */
  saves: number;
  onEdit: () => void;
  onRemove: () => void;
  /** Reads the list again: the keyring did not answer, or a check found the sign-in ended. */
  onReload: () => void;
}) {
  const { t } = useTranslation();
  const messages = useCoachErrorMessages();
  const { pending, run, isMounted } = useSingleFlight();
  const [lastCheck, setLastCheck] = useState<{ result: CheckResult; saves: number } | null>(null);
  const needsRepair = connection.status === "needsRepair";
  const signInAgain = connection.status === "signInAgain";
  // The keyring did not answer: nothing but the name is known, and nothing is wrong with the
  // connection as far as anyone can tell.
  const unreachable = connection.status === "storageUnavailable";
  const signedIn = connection.kind !== "api";
  const grok = connection.kind === "grok";
  // A connection that is not ready says so itself, in place of what a check said before.
  const problem = coachConnectionProblem(connection);
  const checked = problem === null && lastCheck?.saves === saves ? lastCheck.result : null;

  const check = () =>
    run(async () => {
      setLastCheck(null);
      let result: CheckResult;
      try {
        result = { models: await tauri.coachModels(connection.handle) };
      } catch (cause) {
        result = { error: coachErrorCode(cause) };
      }
      // The check found the sign-in ended: the list then says so, and offers to sign in again.
      if ("error" in result && result.error === "signInAgain") onReload();
      if (isMounted()) setLastCheck({ result, saves });
    });

  return (
    <Group
      justify="space-between"
      gap="md"
      className={classes.item}
      role="listitem"
      aria-label={connection.label}
    >
      <div className={classes.settingCopy}>
        <Group gap="xs">
          <Text className={classes.settingTitle}>{connection.label}</Text>
          {needsRepair && (
            <Badge color="danger">{t("Settings.Coach.Connection.NeedsRepair")}</Badge>
          )}
          {signInAgain && (
            <Badge color="warning">{t("Settings.Coach.Connection.SignInAgain")}</Badge>
          )}
          {grok && (
            // The account name takes the note's place below, so the badge carries it.
            <ExplainedAction explanation={t("Settings.Coach.Grok.Note")}>
              <Badge color="gray">{t("Settings.Coach.Grok.Unofficial")}</Badge>
            </ExplainedAction>
          )}
        </Group>
        <Text size="xs" c="dimmed" className="wrap-anywhere">
          {problem !== null
            ? messages[problem]
            : grok
              ? (connection.account ?? t("Settings.Coach.Grok.Note"))
              : signedIn
                ? (connection.account ?? t("Coach.Plan.Using"))
                : connection.address}
        </Text>
        <div role="status" aria-live="polite">
          {checked && "models" in checked && (
            <Text size="xs">
              {checked.models.truncated
                ? t("Settings.Coach.Connection.ModelsTruncated", {
                    total: checked.models.models.length,
                  })
                : t("Settings.Coach.Connection.Models", { total: checked.models.models.length })}
            </Text>
          )}
          {checked && "error" in checked && (
            <Text size="xs" c="danger">
              {messages[checked.error]}
            </Text>
          )}
        </div>
      </div>
      <Group gap="xs" wrap="nowrap">
        {connection.kind === "chatGpt" && !signInAgain && (
          <Button variant="subtle" size="xs" onClick={openCoachUsage}>
            {t("Coach.Plan.ManageUsage")}
          </Button>
        )}
        {unreachable ? (
          <Button variant="default" size="xs" onClick={onReload}>
            {t("Common.Retry")}
          </Button>
        ) : (
          <Button
            variant="default"
            size="xs"
            disabled={needsRepair || signInAgain}
            loading={pending}
            onClick={() => void check()}
          >
            {t("Settings.Coach.Connection.Check")}
          </Button>
        )}
        {/* A sign-in has nothing to edit: it is renewed by signing in again. What kind an
            unread connection is, is not known, so it is not offered for editing either. */}
        {!signedIn && !unreachable && (
          <IconAction label={t("Settings.Coach.Form.EditTitle")} variant="default" onClick={onEdit}>
            <Pencil size="1rem" />
          </IconAction>
        )}
        <IconAction
          label={t("Settings.Coach.Connection.Remove")}
          variant="default"
          onClick={onRemove}
        >
          <Trash2 size="1rem" />
        </IconAction>
      </Group>
    </Group>
  );
}

type Dialog =
  | { kind: "add" }
  | { kind: "edit"; connection: ConnectionSummary }
  | { kind: "remove"; connection: ConnectionSummary };

/** The Coach's connections: what the native side holds, with add, edit, check and remove. */
export function CoachConnections() {
  const { t } = useTranslation();
  const messages = useCoachErrorMessages();
  const [state, reload] = useAtom(coachConnectionsAtom);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [durabilityUncertain, setDurabilityUncertain] = useState(false);
  /** A removed sign-in whose provider did not confirm the sign-out. */
  const [unconfirmedSignOut, setUnconfirmedSignOut] = useState<{
    label: string;
    kind: ConnectionKind;
  } | null>(null);
  const [planNoticeSeen, setPlanNoticeSeen] = useAtom(coachPlanNoticeSeenAtom);
  const [planNotice, setPlanNotice] = useState(false);
  // Not `useSetAtom`: only a mounted atom follows the stored value, which the move below reads.
  const [, setSelection] = useAtom(coachSelectionAtom);
  const rereadModels = useSetAtom(rereadCoachModelsAtom);
  /** Counts the saves per handle, which an edit at the same server and a renewed sign-in can keep. */
  const [saves, setSaves] = useState<Record<string, number>>({});

  const settled = (uncertain: boolean) => {
    setDurabilityUncertain(uncertain);
    void reload();
  };
  const afterSave = ({
    connection: { handle },
    durabilityUncertain: uncertain,
  }: ConnectionSaved) => {
    setSaves((current) => ({ ...current, [handle]: (current[handle] ?? 0) + 1 }));
    // What was read with the old key or sign-in says nothing about the new one.
    void rereadModels(handle);
    settled(uncertain);
  };
  const onConnectionSaved = (edited: ConnectionSummary | null, result: ConnectionSaved) => {
    const { handle } = result.connection;
    // An edit to another provider's address is a new connection natively. The choice follows it,
    // without the old provider's model.
    if (edited && edited.handle !== handle) {
      setSelection((current) =>
        current.connection === edited.handle ? selectCoachConnection(handle) : current,
      );
    }
    afterSave(result);
  };
  const signIn = useChatGptSignIn((result) => {
    afterSave(result);
    // The provider asks for this notice at the first sign-in, and only then.
    if (!planNoticeSeen) setPlanNotice(true);
  });
  const grokSignIn = useGrokSignIn(afterSave);
  const connections = state.status === "ready" ? state.connections : [];
  // One connection per sign-in: its button stays for a first sign-in and for signing in again.
  const signedInWith = (kind: ConnectionKind) =>
    connections.some((connection) => connection.kind === kind && connection.status === "ready");
  const chatGptReady = signedInWith("chatGpt");
  const grokReady = signedInWith("grok");
  const grokCode = grokSignIn.state.status === "waiting" ? grokSignIn.state.shown : null;

  return (
    <Stack gap={0} mb="lg">
      <Text className={classes.settingTitle}>{t("Settings.Coach.Connections")}</Text>
      <Text size="xs" c="dimmed">
        {t("Settings.Coach.Connections.Desc")}
      </Text>
      <Text size="xs" c="dimmed" mt={4}>
        {t("Settings.Coach.Connections.AssistantNote")}
      </Text>
      {state.status === "failed" && (
        <Alert color="danger" px="xs" mt="sm" role="alert">
          <Group justify="space-between" gap="sm">
            <Text size="sm">{messages[state.error]}</Text>
            <Button variant="default" size="xs" onClick={() => void reload()}>
              {t("Common.Retry")}
            </Button>
          </Group>
        </Alert>
      )}
      {state.status === "ready" && state.connections.length === 0 && (
        <Text size="sm" c="dimmed" className={classes.item}>
          {t("Settings.Coach.Connections.Empty")}
        </Text>
      )}
      {state.status === "ready" && state.connections.length > 0 && (
        <div role="list" aria-label={t("Settings.Coach.Connections")}>
          {state.connections.map((connection) => (
            <ConnectionRow
              key={connection.handle}
              connection={connection}
              onEdit={() => setDialog({ kind: "edit", connection })}
              onRemove={() => setDialog({ kind: "remove", connection })}
              saves={saves[connection.handle] ?? 0}
              onReload={() => void reload()}
            />
          ))}
        </div>
      )}
      {durabilityUncertain && (
        <Alert color="warning" px="xs" mt="sm">
          {durabilityUncertainMessage(t)}
        </Alert>
      )}
      {unconfirmedSignOut !== null && (
        <Alert color="warning" px="xs" mt="sm" role="status">
          <Group justify="space-between" gap="sm">
            <Text size="sm">
              {t("Settings.Coach.Connection.RevocationPending", {
                label: unconfirmedSignOut.label,
              })}
            </Text>
            {unconfirmedSignOut.kind === "chatGpt" && (
              <Button variant="default" size="xs" onClick={openCoachUsage}>
                {t("Coach.Plan.ManageUsage")}
              </Button>
            )}
          </Group>
        </Alert>
      )}
      {signIn.state.status === "waiting" && (
        <Alert px="xs" mt="sm" role="status">
          <Group justify="space-between" gap="sm">
            <Text size="sm">{t("Settings.Coach.SignIn.Waiting")}</Text>
            <Button variant="default" size="xs" onClick={signIn.cancel}>
              {t("Common.Cancel")}
            </Button>
          </Group>
          {signIn.link && (
            <Box mt="xs">
              <SignInLinkFallback link={signIn.link} />
            </Box>
          )}
        </Alert>
      )}
      {signIn.state.status === "failed" && (
        <Alert color="danger" px="xs" mt="sm" role="alert">
          {messages[signIn.state.error]}
        </Alert>
      )}
      {grokSignIn.state.status === "failed" && (
        <Alert color="danger" px="xs" mt="sm" role="alert">
          {messages[grokSignIn.state.error]}
        </Alert>
      )}
      {!chatGptReady && (
        <Text size="xs" c="dimmed" mt="sm">
          {t("Settings.Coach.SignIn.ChatGptPlan")}
        </Text>
      )}
      <Group mt="md">
        {!chatGptReady && (
          <Button
            disabled={state.status !== "ready"}
            loading={signIn.state.status === "waiting"}
            onClick={() => void signIn.start()}
          >
            {t("Settings.Coach.SignIn.ChatGpt")}
          </Button>
        )}
        {!grokReady && (
          <Button
            variant="default"
            disabled={state.status !== "ready"}
            loading={grokSignIn.state.status === "waiting"}
            onClick={() => void grokSignIn.start()}
          >
            {t("Settings.Coach.SignIn.Grok")}
          </Button>
        )}
        <Button
          variant="default"
          disabled={state.status !== "ready"}
          onClick={() => setDialog({ kind: "add" })}
        >
          {t("Settings.Coach.Connections.Add")}
        </Button>
      </Group>
      {planNotice && (
        <AppModal
          opened
          onClose={() => {
            setPlanNotice(false);
            setPlanNoticeSeen(true);
          }}
          title={t("Coach.Plan.Notice.Title")}
        >
          <Stack>
            <Text>{t("Coach.Plan.Notice.Body")}</Text>
            <Group justify="space-between">
              <Button variant="default" onClick={openCoachUsage}>
                {t("Coach.Plan.ManageUsage")}
              </Button>
              <Button
                onClick={() => {
                  setPlanNotice(false);
                  setPlanNoticeSeen(true);
                }}
              >
                {t("Coach.Plan.Notice.Accept")}
              </Button>
            </Group>
          </Stack>
        </AppModal>
      )}
      {grokCode && (
        // Closing the dialog ends the sign-in: nothing is waited for behind the user's back.
        <AppModal opened onClose={grokSignIn.cancel} title={t("Settings.Coach.SignIn.Grok")}>
          <Stack>
            <Text>{t("Settings.Coach.Grok.Code.Enter")}</Text>
            <Text
              className={classes.signInCode}
              role="group"
              aria-label={t("Settings.Coach.Grok.Code.Label")}
            >
              {grokCode.userCode}
            </Text>
            <SignInLinkFallback link={grokCode.verificationUrl} />
            <Group gap="xs" role="status">
              <Loader size="xs" />
              <Text size="sm">{t("Settings.Coach.Grok.Code.Waiting")}</Text>
            </Group>
            <Text size="xs" c="dimmed">
              {t("Settings.Coach.Grok.Note")}
            </Text>
            <Group justify="flex-end">
              <Button variant="default" onClick={grokSignIn.cancel}>
                {t("Common.Cancel")}
              </Button>
            </Group>
          </Stack>
        </AppModal>
      )}
      {(dialog?.kind === "add" || dialog?.kind === "edit") && (
        <CoachConnectionModal
          connection={dialog.kind === "edit" ? dialog.connection : null}
          onClose={() => setDialog(null)}
          onSaved={(result) =>
            onConnectionSaved(dialog.kind === "edit" ? dialog.connection : null, result)
          }
        />
      )}
      <ConfirmModal
        title={t("Settings.Coach.Connection.Remove")}
        description={
          dialog?.kind === "remove"
            ? t("Settings.Coach.Connection.RemoveConfirm", { label: dialog.connection.label })
            : ""
        }
        opened={dialog?.kind === "remove"}
        onClose={() => setDialog(null)}
        confirmLabel={t("Common.Remove")}
        onConfirm={async () => {
          if (dialog?.kind !== "remove") return;
          try {
            const removed = await tauri.coachRemoveConnection(dialog.connection.handle);
            const { label, kind } = dialog.connection;
            setUnconfirmedSignOut(removed.revocationPending ? { label, kind } : null);
            settled(removed.durabilityUncertain);
          } catch (cause) {
            // The native list decides what is left, whatever the removal reported.
            void reload();
            throw cause;
          }
        }}
      />
    </Stack>
  );
}
