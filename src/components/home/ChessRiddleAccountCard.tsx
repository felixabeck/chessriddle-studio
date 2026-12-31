import { Alert, Button, Card, Group, Stack, Text } from "@mantine/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { AccountError, AccountStatus, DisconnectOutcome, WaitingSignIn } from "@/bindings";
import { SignInLinkFallback } from "@/components/common/SignInLinkFallback";
import { cancelSignIn, useSignInLink } from "@/hooks/useSignInLink";
import { ChessRiddleCommandError } from "@/platform/chessriddle";
import { tauri } from "@/platform/tauri";
import { trainingSettings } from "@/state/chessRiddleTrainingSettings";
import { trainingSummary } from "@/state/chessRiddleTrainingSummary";

type Action = "refresh" | "connect" | "disconnect";

export function ChessRiddleAccountCard({ onConnected }: { onConnected?: () => void } = {}) {
  const { t } = useTranslation();
  const [status, setStatus] = useState<AccountStatus | null>(null);
  const [pending, setPending] = useState<Action | null>("refresh");
  const [error, setError] = useState<AccountError | null>(null);
  const [removed, setRemoved] = useState<Extract<DisconnectOutcome, { status: "removed" }> | null>(
    null,
  );
  const [unavailable, setUnavailable] = useState(false);
  // The sign-in that waits for the browser: this card's own, whose link the native side sends back
  // under its id, or one that was running when the card was opened.
  const [signIn, setSignIn] = useState<WaitingSignIn | null>(null);
  const receivedLink = useSignInLink(signIn?.attempt ?? null);
  const signInLink = receivedLink ?? signIn?.url ?? null;
  const owner = useRef<symbol | null>(null);
  const running = useRef(false);
  const onConnectedRef = useRef(onConnected);
  onConnectedRef.current = onConnected;

  const run = useCallback(
    async (action: Action, identity = owner.current, userTriggered = true) => {
      if (!identity || identity !== owner.current || running.current) return;
      running.current = true;
      setPending(action);
      setError(null);
      const current = () => owner.current === identity;
      const started = trainingSummary.readMark();
      let connected = false;
      // Whether a sign-in that already ran was waited for, which counts as this card's connect.
      let joined = false;
      const accept = (next: AccountStatus) => {
        if (!current()) return;
        setStatus(next);
        const previousHandle = trainingSummary.get().handle;
        trainingSummary.accept(next, started);
        if (
          next.status === "disconnected" ||
          next.status === "reconnectNeeded" ||
          (next.status === "connected" && previousHandle !== next.account.handle)
        )
          trainingSettings.reset();
        connected = next.status === "connected" && !next.durability_uncertain;
      };
      const clearRemovalIfConnected = (next: AccountStatus) => {
        if (current() && next.status === "connected") setRemoved(null);
      };
      const report = (cause: unknown) => {
        if (!current()) return;
        connected = false;
        const code = new ChessRiddleCommandError(cause).code;
        if (code === "unavailable") setUnavailable(true);
        else setError(code);
      };
      try {
        if (action === "disconnect") {
          const outcome = await tauri.disconnectChessriddle();
          if (!current()) return;
          trainingSettings.reset();
          trainingSummary.reset();
          setRemoved(outcome.status === "removed" ? outcome : null);
          // Removal has settled, but only a native status read decides the next account action.
          setStatus(null);
          const next = await tauri.chessriddleAccount();
          accept(next);
        } else if (action === "connect") {
          const attempt = crypto.randomUUID();
          setSignIn({ attempt, url: null });
          try {
            const next = await tauri.connectChessriddle(attempt);
            accept(next);
            clearRemovalIfConnected(next);
          } catch (cause) {
            if (!current()) return;
            const cancelled = new ChessRiddleCommandError(cause).code === "cancelled";
            // The native owner may have linked before a profile fetch failed. Reconcile once,
            // after connect settles, so a retry never assumes that no credential exists.
            try {
              const next = await tauri.chessriddleAccount();
              accept(next);
              clearRemovalIfConnected(next);
              // This read stored the sign-in that the keyring had just refused; the profile may
              // still be unreadable, which has its own message.
              if (
                (next.status === "connected" || next.status === "statusUnreadable") &&
                new ChessRiddleCommandError(cause).code === "storage"
              )
                return;
            } catch (refreshCause) {
              report(refreshCause);
            }
            // A sign-in the user cancelled needs no message.
            if (!cancelled) report(cause);
          }
        } else {
          if (!userTriggered) {
            // The status read below waits behind a sign-in that already runs, so this shows it.
            const waiting = await tauri.waitingChessriddleSignIn();
            if (!current()) return;
            if (waiting) {
              joined = true;
              setSignIn(waiting);
              setPending("connect");
            }
          }
          const next = await tauri.chessriddleAccount();
          accept(next);
        }
      } catch (cause) {
        report(cause);
      } finally {
        if (current()) {
          setSignIn(null);
          running.current = false;
          setPending(null);
          if ((userTriggered || joined) && action !== "disconnect" && connected)
            onConnectedRef.current?.();
        }
      }
    },
    [],
  );

  useEffect(() => {
    const identity = Symbol("ChessRiddle account card");
    owner.current = identity;
    running.current = false;
    void run("refresh", identity, false);
    return () => {
      // Native owns the action, including the browser round trip. Retire only this view.
      owner.current = null;
    };
  }, [run]);

  const errors: Record<AccountError, string> = {
    noMatch: t("Home.ChessRiddle.Error.Server"),
    notConnected: t("Home.ChessRiddle.Error.Server"),
    dailyLimit: t("Home.ChessRiddle.Error.Server"),
    updateRequired: t("Home.ChessRiddle.Error.Server"),
    invalidRequest: t("Home.ChessRiddle.Error.Server"),
    submissionInProgress: t("Home.ChessRiddle.Error.Server"),
    engineTimeout: t("Home.ChessRiddle.Error.Server"),
    evaluationPending: t("Home.ChessRiddle.Error.Server"),
    evaluationUnverifiable: t("Home.ChessRiddle.Error.Server"),
    engineBusy: t("Home.ChessRiddle.Error.Server"),
    engineUnavailable: t("Home.ChessRiddle.Error.Server"),
    unavailable: t("Home.ChessRiddle.Error.Server"),
    busy: t("Home.ChessRiddle.Error.Busy"),
    storage: t("Home.ChessRiddle.Error.Storage"),
    network: t("Home.ChessRiddle.Error.Network"),
    rateLimited: t("Home.ChessRiddle.Error.RateLimited"),
    server: t("Home.ChessRiddle.Error.Server"),
    invalidGrant: t("Home.ChessRiddle.Error.Server"),
    authentication: t("Home.ChessRiddle.Error.Authentication"),
    invalidLink: t("Home.ChessRiddle.Error.Server"),
    browser: t("Home.ChessRiddle.Error.Browser"),
    alreadyConnected: t("Home.ChessRiddle.Error.AlreadyConnected"),
    goldRequired: t("Home.ChessRiddle.Error.Server"),
    notFound: t("Home.ChessRiddle.Error.Server"),
    cancelled: t("Home.ChessRiddle.Error.Server"),
  };

  if (unavailable || (!status && !error && !signIn)) return null;
  const hasAccount = status?.status === "connected" || status?.status === "statusUnreadable";
  const visibleError = error ?? (status?.status === "statusUnreadable" ? status.error : null);

  return (
    <Card
      component="section"
      aria-label={t("Home.ChessRiddle.Title")}
      withBorder
      radius="md"
      padding="lg"
      px={{ base: "xs", xs: "lg" }}
      mt="md"
      miw={0}
      className="wrap-anywhere"
      style={{ flexShrink: 0 }}
    >
      <Stack gap="sm" miw={0}>
        <Text fw={600} size="sm">
          {t("Home.ChessRiddle.Title")}
        </Text>
        <div role="status" aria-live="polite">
          {pending === "connect" ? (
            <Text size="sm">{t("Home.ChessRiddle.Connecting")}</Text>
          ) : status?.status === "connected" ? (
            <Stack gap={4}>
              <Text size="sm" className="wrap-anywhere">
                {status.account.username
                  ? t("Home.ChessRiddle.ConnectedAs", { username: status.account.username })
                  : t("Home.ChessRiddle.Connected")}
              </Text>
              <Text size="sm" c="dimmed">
                {status.account.plan === "gold"
                  ? t("Home.ChessRiddle.PlanGold")
                  : t("Home.ChessRiddle.PlanFree")}
              </Text>
            </Stack>
          ) : status?.status === "statusUnreadable" ? (
            <Text size="sm">{t("Home.ChessRiddle.StatusUnreadable")}</Text>
          ) : status?.status === "reconnectNeeded" ? (
            <Text size="sm">{t("Home.ChessRiddle.ReconnectNeeded")}</Text>
          ) : status?.status === "disconnected" ? (
            <Text size="sm">{t("Home.ChessRiddle.Disconnected")}</Text>
          ) : null}
        </div>
        {pending === "connect" && signInLink && <SignInLinkFallback link={signInLink} />}
        {visibleError && (
          <Alert color="danger" px="xs">
            {errors[visibleError]}
          </Alert>
        )}
        {removed?.revocation_pending && (
          <Alert color="warning" px="xs">
            {t("Home.ChessRiddle.RevocationPending")}
          </Alert>
        )}
        {removed?.durability_uncertain && (
          <Alert color="warning" px="xs">
            {t("Home.ChessRiddle.RemovalDurabilityUncertain")}
          </Alert>
        )}
        {status?.status === "connected" && status.durability_uncertain && (
          <Alert color="warning" px="xs">
            {t("Home.ChessRiddle.ConnectionDurabilityUncertain")}
          </Alert>
        )}
        <Group gap="xs">
          {pending === "connect" && signIn && (
            <Button
              className="wrap-button"
              miw={0}
              maw="100%"
              variant="default"
              onClick={() => cancelSignIn(signIn.attempt)}
            >
              {t("Common.Cancel")}
            </Button>
          )}
          {status && (
            <Button
              className="wrap-button"
              miw={0}
              maw="100%"
              variant={hasAccount ? "default" : "filled"}
              disabled={pending !== null}
              loading={pending === "connect" || pending === "disconnect"}
              onClick={() => void run(hasAccount ? "disconnect" : "connect")}
            >
              {hasAccount
                ? t("Home.ChessRiddle.Disconnect")
                : status.status === "reconnectNeeded"
                  ? t("Home.ChessRiddle.Reconnect")
                  : t("Home.ChessRiddle.Connect")}
            </Button>
          )}
          <Button
            className="wrap-button"
            miw={0}
            maw="100%"
            variant="subtle"
            disabled={pending !== null}
            loading={pending === "refresh"}
            onClick={() => void run("refresh")}
          >
            {t("Home.ChessRiddle.Refresh")}
          </Button>
        </Group>
      </Stack>
    </Card>
  );
}
