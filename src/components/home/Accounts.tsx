import {
  Autocomplete,
  Button,
  Checkbox,
  Group,
  InputWrapper,
  Loader,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { Plus } from "lucide-react";
import { useAtom, useAtomValue, useStore } from "jotai";
import { notifications } from "@mantine/notifications";
import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { SignInLinkFallback } from "@/components/common/SignInLinkFallback";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { cancelSignIn, useSignInLink } from "@/hooks/useSignInLink";
import { accountCompletionKey } from "@/state/accountCompletions";
import { clearAccountFetchProblem } from "@/state/accountFetchProblems";
import { sessionsAtom } from "@/state/atoms";
import { getChessComAccount } from "@/utils/chess.com/api";
import { getLichessAccount } from "@/utils/lichess/api";
import { authenticateLichess } from "@/utils/lichess/authentication";
import { failureUnlessCancelled } from "@/platform/errors";
import {
  type ChessComSession,
  type LichessSession,
  sessionPlayerName,
  upsertChessComSession,
  upsertLichessSession,
} from "@/utils/session";
import AccountCards from "./AccountCards";
import GenericCard from "../common/GenericCard";
import AppModal from "../common/AppModal";
import { SiteLogo } from "./SiteLogo";

function Accounts() {
  const { t } = useTranslation();
  const store = useStore();
  const [sessions, setSessions] = useAtom(sessionsAtom);
  const { data, error, isValidating } = useDatabaseList();
  // Import association needs the complete shared listing. Account management remains usable
  // while that evidence is loading, unavailable or conflicting.
  const [open, setOpen] = useState(false);

  const addChessComSession = useCallback(
    (alias: string, session: ChessComSession) => {
      setSessions((sessions) => upsertChessComSession(sessions, alias, session));
      clearAccountFetchProblem(
        store,
        accountCompletionKey({ provider: "chesscom", account: session.username }),
      );
    },
    [setSessions, store],
  );

  const addLichessSession = useCallback(
    (alias: string, session: LichessSession) => {
      setSessions((sessions) => upsertLichessSession(sessions, alias, session));
      clearAccountFetchProblem(
        store,
        accountCompletionKey({ provider: "lichess", account: session.username }),
      );
    },
    [setSessions, store],
  );

  const showAuthenticationFailed = useCallback(() => {
    notifications.show({
      message: t("Home.Accounts.AuthenticationFailed"),
      color: "danger",
    });
  }, [t]);

  const showAccountMismatch = useCallback(
    (username: string) => {
      notifications.show({
        message: t("Home.Accounts.AccountMismatch", { username }),
        color: "danger",
      });
    },
    [t],
  );

  const showLinkDurabilityUncertain = useCallback(() => {
    notifications.show({
      message: t("Home.Accounts.LinkDurabilityUncertain", {
        defaultValue:
          "The account is linked, but the save could not be fully confirmed. Do not retry.",
      }),
      color: "warning",
    });
  }, [t]);

  const addChessCom = useCallback(
    async (alias: string, username: string): Promise<boolean> => {
      try {
        const stats = await getChessComAccount(username);
        if (!stats) return false;
        addChessComSession(alias, { username, stats });
        return true;
      } catch (cause) {
        notifyUnlessCancelled(t("Common.Error"), cause);
        return false;
      }
    },
    [addChessComSession, t],
  );

  const addLichessNoLogin = useCallback(
    async (alias: string, username: string): Promise<boolean> => {
      try {
        const account = await getLichessAccount({ username });
        if (!account) return false;
        addLichessSession(alias, { username: account.username, account });
        return true;
      } catch (cause) {
        notifyUnlessCancelled(t("Common.Error"), cause);
        return false;
      }
    },
    [addLichessSession, t],
  );

  const addLichess = useCallback(
    async (
      alias: string,
      username: string,
      withLogin: boolean,
      onAttempt?: (attempt: string) => void,
    ): Promise<boolean> => {
      if (withLogin) {
        try {
          const result = await authenticateLichess(alias, username, onAttempt);
          if (!result.ok) {
            if (result.reason === "account_mismatch") showAccountMismatch(username);
            // A sign-in the user cancelled needs no message.
            else if (result.reason !== "cancelled") showAuthenticationFailed();
            return false;
          }
          if (result.durabilityUncertain) showLinkDurabilityUncertain();
          return true;
        } catch {
          // Native errors are intentionally not exposed in the interface.
        }
        showAuthenticationFailed();
        return false;
      }
      return addLichessNoLogin(alias, username);
    },
    [addLichessNoLogin, showAccountMismatch, showAuthenticationFailed, showLinkDurabilityUncertain],
  );

  return (
    <>
      <AccountCards
        listing={data}
        listingAvailable={!failureUnlessCancelled(error)}
        listingPending={isValidating}
        onAddAccount={() => setOpen(true)}
      />
      {sessions.length > 0 && (
        <Group>
          <Button
            fullWidth
            className="wrap-button"
            variant="light"
            rightSection={<Plus size="1rem" />}
            onClick={() => setOpen(true)}
          >
            {t("Home.Accounts.Add")}
          </Button>
        </Group>
      )}
      <AccountModal
        open={open}
        setOpen={setOpen}
        addLichess={addLichess}
        addChessCom={addChessCom}
      />
    </>
  );
}

export default Accounts;

function AccountModal({
  open,
  setOpen,
  addLichess,
  addChessCom,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  addLichess: (
    alias: string,
    username: string,
    withLogin: boolean,
    onAttempt?: (attempt: string) => void,
  ) => Promise<boolean>;
  addChessCom: (alias: string, username: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const sessions = useAtomValue(sessionsAtom);
  const [username, setUsername] = useState("");
  const [alias, setAlias] = useState<string>("");
  const [website, setWebsite] = useState<"lichess" | "chesscom">("lichess");
  const [withLogin, setWithLogin] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const submitLock = useRef(false);
  // The browser sign-in this modal waits for; its link is shown in case the browser never opened.
  const [signInAttempt, setSignInAttempt] = useState<string | null>(null);
  const signInLink = useSignInLink(signInAttempt);

  const players = new Set(sessions.map(sessionPlayerName));

  function closeAndClear() {
    setOpen(false);
    setUsername("");
    setAlias("");
    setWebsite("lichess");
    setWithLogin(false);
  }

  // Closing the dialog while it waits for the browser gives the sign-in up. The form stays locked
  // until the native side has ended it; a sign-in that succeeded meanwhile is still taken.
  function close() {
    if (signInAttempt) cancelSignIn(signInAttempt);
    else if (isPending) return;
    setOpen(false);
  }

  async function addAccount() {
    const name = username.trim();
    if (submitLock.current || name === "") return;
    submitLock.current = true;
    setIsPending(true);
    try {
      // An explicit selection instead of awaits inside a conditional expression: V8's coverage
      // converter otherwise reports a negative branch count here (d-20261023-13).
      const add =
        website === "lichess"
          ? () => addLichess(alias, name, withLogin, setSignInAttempt)
          : () => addChessCom(alias, name);
      const success = await add();
      if (success) closeAndClear();
    } catch {
      // Account providers own their lookup failure notifications.
    } finally {
      submitLock.current = false;
      setIsPending(false);
      setSignInAttempt(null);
    }
  }

  return (
    <AppModal opened={open} onClose={close} title={t("Home.Accounts.Add")}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          addAccount();
        }}
      >
        <Stack>
          <Autocomplete
            label={t("Home.Accounts.PlayerName")}
            description={t("Home.Accounts.PlayerName.Desc")}
            data={Array.from(players)}
            value={alias}
            onChange={(value) => setAlias(value)}
            placeholder={t("Home.Accounts.SelectPlayer")}
          />
          <InputWrapper label={t("Home.Accounts.Website")} required>
            <Group grow>
              <GenericCard
                id={"lichess"}
                isSelected={website === "lichess"}
                setSelected={() => setWebsite("lichess")}
                Header={
                  <Group>
                    <SiteLogo site="lichess" />
                    Lichess
                  </Group>
                }
              />
              <GenericCard
                id={"chesscom"}
                isSelected={website === "chesscom"}
                setSelected={() => setWebsite("chesscom")}
                Header={
                  <Group>
                    <SiteLogo site="chesscom" />
                    Chess.com
                  </Group>
                }
              />
            </Group>
          </InputWrapper>

          <TextInput
            label={t("Home.Accounts.Username")}
            placeholder={t("Home.Accounts.EnterUsername")}
            required
            value={username}
            onChange={(e) => setUsername(e.currentTarget.value)}
          />
          {website === "lichess" && (
            <Checkbox
              label={t("Home.Accounts.LoginWithBrowser")}
              description={t("Home.Accounts.LoginWithBrowser.Desc")}
              checked={withLogin}
              onChange={(e) => setWithLogin(e.currentTarget.checked)}
            />
          )}
          <Button
            mt="1rem"
            type="submit"
            className="wrap-button"
            loading={isPending}
            disabled={isPending}
          >
            {t("Common.Add")}
          </Button>
          {isPending && (
            <Group gap="xs" role="status" aria-live="polite">
              <Loader size="sm" />
              <Text size="sm">{t("Common.Loading")}</Text>
            </Group>
          )}
          {isPending && signInLink && <SignInLinkFallback link={signInLink} />}
          {signInAttempt && (
            <Button variant="default" className="wrap-button" onClick={close}>
              {t("Common.Cancel")}
            </Button>
          )}
        </Stack>
      </form>
    </AppModal>
  );
}
