import { act, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import "./Accounts";

const mocks = vi.hoisted(() => ({
  accountCards: vi.fn(),
  authenticate: vi.fn(),
  cancelSignIn: vi.fn(),
  authenticateLichess: vi.fn(),
  getAuthenticationStatus: vi.fn(),
  migrateLegacyLichessToken: vi.fn(),
  getChessComAccount: vi.fn(),
  getDatabases: vi.fn(),
  getLichessAccount: vi.fn(),
  notificationsShow: vi.fn(),
}));

vi.mock("@/bindings/generated", () => ({
  commands: {
    authenticate: mocks.authenticate,
    cancelSignIn: mocks.cancelSignIn,
    getAuthenticationStatus: mocks.getAuthenticationStatus,
    migrateLegacyLichessToken: mocks.migrateLegacyLichessToken,
  },
}));
const links = vi.hoisted(() => ({
  listeners: new Set<(event: { payload: { attempt: string; url: string } }) => void>(),
}));
vi.mock("@/platform/tauri", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/tauri")>()),
  tauriSubscriptions: {
    signInLink: async (
      listener: (event: { payload: { attempt: string; url: string } }) => void,
    ) => {
      links.listeners.add(listener);
      return () => links.listeners.delete(listener);
    },
  },
}));
vi.mock("@/components/common/SignInLinkFallback", () => ({
  SignInLinkFallback: ({ link }: { link: string }) => <p data-testid="sign-in-link">{link}</p>,
}));
vi.mock("@/utils/chess.com/api", () => ({ getChessComAccount: mocks.getChessComAccount }));
vi.mock("@/utils/db", () => ({ getDatabases: mocks.getDatabases }));
vi.mock("@/utils/lichess/api", () => ({ getLichessAccount: mocks.getLichessAccount }));
vi.mock("@/utils/lichess/authentication", () => ({
  authenticateLichess: mocks.authenticateLichess,
}));
vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, values?: { username?: string }) =>
      values?.username ? `${key}(${values.username})` : key,
  }),
}));
vi.mock("lucide-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react")>()),
  Plus: () => null,
}));
vi.mock("./AccountCards", () => ({
  default: (props: {
    listingAvailable: boolean;
    listingPending: boolean;
    onAddAccount: () => void;
  }) => {
    mocks.accountCards(props);
    return (
      <button type="button" onClick={props.onAddAccount}>
        Add account
      </button>
    );
  },
}));
vi.mock("../common/GenericCard", () => ({
  default: ({ Header, setSelected }: { Header: React.ReactNode; setSelected: () => void }) => (
    <button type="button" onClick={setSelected}>
      {Header}
    </button>
  ),
}));
vi.mock("./LichessLogo", () => ({ default: () => null }));
vi.mock("@mantine/core", () => ({
  Autocomplete: ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
  }) => (
    <label>
      {label}
      <input
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </label>
  ),
  Button: ({
    children,
    loading,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean }) => (
    <button {...props} disabled={props.disabled || loading}>
      {children}
    </button>
  ),
  Checkbox: ({
    label,
    checked,
    onChange,
  }: {
    label: string;
    checked: boolean;
    onChange: React.ChangeEventHandler<HTMLInputElement>;
  }) => (
    <label>
      {label}
      <input aria-label={label} type="checkbox" checked={checked} onChange={onChange} />
    </label>
  ),
  Group: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement> & { gap?: string }) => (
    <div {...props}>{children}</div>
  ),
  InputWrapper: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Loader: () => <span data-testid="loader" />,
  Text: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Modal: ({
    opened,
    title,
    children,
  }: {
    opened: boolean;
    title: string;
    children: React.ReactNode;
  }) =>
    opened ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
  Stack: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TextInput: ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: string;
    onChange: React.ChangeEventHandler<HTMLInputElement>;
  }) => (
    <label>
      {label}
      <input aria-label={label} value={value} onChange={onChange} />
    </label>
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
let Accounts: ComponentType;

function click(element: Element) {
  act(() => element.dispatchEvent(new MouseEvent("click", { bubbles: true })));
}

async function submit() {
  await act(async () => {
    document
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

function fillUsername(username = "player") {
  const input = document.querySelector<HTMLInputElement>(
    "input[aria-label='Home.Accounts.Username']",
  )!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
      input,
      username,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function fillPlayerName(player: string) {
  const input = document.querySelector<HTMLInputElement>(
    "input[aria-label='Home.Accounts.PlayerName']",
  )!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, player);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function openModal() {
  const addButton = container.querySelector("button");
  expect(addButton).not.toBeNull();
  click(addButton!);
  fillUsername();
}

function chooseBrowserLogin() {
  click(document.querySelector("input[aria-label='Home.Accounts.LoginWithBrowser']")!);
}

function chooseChessCom() {
  click(
    Array.from(document.querySelectorAll("button")).find(
      (button) => button.textContent === "Chess.com",
    )!,
  );
}

function assertNoLichessAuthentication() {
  expect(mocks.authenticateLichess).not.toHaveBeenCalled();
}

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  vi.clearAllMocks();
  mocks.getDatabases.mockResolvedValue({
    databases: [],
    unread: [],
    root: { id: { id: "listing-test-root" }, kind: "databaseRoot" as const },
  });
  mocks.getLichessAccount.mockResolvedValue({ username: "player" });
  mocks.getChessComAccount.mockResolvedValue({});
  mocks.cancelSignIn.mockResolvedValue({ status: "ok", data: null });
  mocks.authenticateLichess.mockResolvedValue({ ok: false, reason: "other" });
  mocks.migrateLegacyLichessToken.mockResolvedValue({ status: "ok", data: { handle: "handle" } });
  vi.resetModules();
  Accounts = (await import("./Accounts")).default;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => {
    root.render(<Accounts />);
    await Promise.resolve();
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe("account authentication", () => {
  test.each([
    {
      provider: "Chess.com",
      lookup: mocks.getChessComAccount,
      setup: chooseChessCom,
      assertion: undefined,
    },
    {
      provider: "Lichess",
      lookup: mocks.getLichessAccount,
      setup: undefined,
      assertion: assertNoLichessAuthentication,
    },
  ])(
    "notifies a rejected $provider lookup and keeps the add modal open",
    async ({ provider, lookup, setup, assertion }) => {
      const { sessionsAtom } = await import("@/state/atoms");
      const { getDefaultStore } = await import("jotai");
      const store = getDefaultStore();
      const sessionsBefore = store.get(sessionsAtom);
      lookup.mockRejectedValue(new Error(`${provider} lookup failed`));
      openModal();
      setup?.();

      await submit();

      expect(store.get(sessionsAtom)).toEqual(sessionsBefore);
      expect(lookup).toHaveBeenCalledTimes(1);
      assertion?.();
      expect(mocks.notificationsShow).toHaveBeenCalledExactlyOnceWith({
        color: "danger",
        title: "Common.Error",
        message: `${provider} lookup failed`,
      });
      expect(document.querySelector("[role='dialog']")).not.toBeNull();
      expect(document.querySelector<HTMLButtonElement>("button[type='submit']")?.disabled).toBe(
        false,
      );
    },
  );

  test("closes on success with a durability warning and hides native text", async () => {
    mocks.authenticateLichess.mockResolvedValue({ ok: true, durabilityUncertain: true });

    openModal();
    chooseBrowserLogin();
    await submit();

    // An empty Player Name reaches the login as no alias, not as the username.
    expect(mocks.authenticateLichess.mock.calls[0]?.[0]).toBe("");
    expect(document.querySelector("[role='dialog']")).toBeNull();
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      message: "Home.Accounts.LinkDurabilityUncertain",
      color: "warning",
    });
    expect(JSON.stringify(mocks.notificationsShow.mock.calls)).not.toContain(
      "Home.Accounts.AuthenticationFailed",
    );
    expect(JSON.stringify(mocks.notificationsShow.mock.calls)).not.toContain("native");
  });

  test("keeps the modal open and hides native authentication errors", async () => {
    const backendError = "backend error containing token=private-token";
    mocks.authenticateLichess.mockRejectedValue(new Error(backendError));

    openModal();
    chooseBrowserLogin();
    await submit();

    expect(document.querySelector("[role='dialog']")).not.toBeNull();
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      message: "Home.Accounts.AuthenticationFailed",
      color: "danger",
    });
    expect(JSON.stringify(mocks.notificationsShow.mock.calls)).not.toContain(backendError);
    expect(JSON.stringify(mocks.notificationsShow.mock.calls)).not.toContain("private-token");

    mocks.getLichessAccount.mockResolvedValue(null);
    chooseBrowserLogin();
    await submit();
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
    expect(mocks.notificationsShow).toHaveBeenCalledTimes(1);
  });

  test("names the typed account when another one was approved, and stays generic otherwise", async () => {
    for (const [reason, message] of [
      ["account_mismatch", "Home.Accounts.AccountMismatch(player)"],
      ["other", "Home.Accounts.AuthenticationFailed"],
    ]) {
      mocks.notificationsShow.mockClear();
      mocks.authenticateLichess.mockResolvedValue({ ok: false, reason });
      if (reason === "account_mismatch") {
        openModal();
        chooseBrowserLogin();
      }
      await submit();
      expect(mocks.notificationsShow).toHaveBeenCalledExactlyOnceWith({
        message,
        color: "danger",
      });
      expect(document.querySelector("[role='dialog']")).not.toBeNull();
    }
  });

  test("sends a typed name without the spaces around it, and nothing for an empty one", async () => {
    const { sessionsAtom } = await import("@/state/atoms");
    const { getDefaultStore } = await import("jotai");
    mocks.getLichessAccount.mockResolvedValue({ id: "alice", username: "Alice" });

    openModal();
    fillUsername("   ");
    await submit();
    expect(mocks.getLichessAccount).not.toHaveBeenCalled();

    fillUsername("alice ");
    chooseBrowserLogin();
    await submit();
    expect(mocks.authenticateLichess.mock.calls[0]?.[1]).toBe("alice");

    chooseBrowserLogin();
    await submit();
    expect(mocks.getLichessAccount).toHaveBeenCalledExactlyOnceWith({ username: "alice" });
    expect(getDefaultStore().get(sessionsAtom)[0]?.lichess?.username).toBe("Alice");

    openModal();
    fillUsername(" bob ");
    chooseChessCom();
    await submit();
    expect(mocks.getChessComAccount).toHaveBeenCalledExactlyOnceWith("bob");
    expect(getDefaultStore().get(sessionsAtom)[1]?.chessCom?.username).toBe("bob");
  });

  test("reports one generic notification when authenticate throws", async () => {
    mocks.authenticateLichess.mockRejectedValue(new Error("token=private-token"));

    openModal();
    chooseBrowserLogin();
    await submit();

    expect(mocks.notificationsShow).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(mocks.notificationsShow.mock.calls)).not.toContain("private-token");
  });

  test("locks duplicate submits while authentication is pending", async () => {
    let resolveAuthentication: ((result: { ok: false; reason: "other" }) => void) | undefined;
    mocks.authenticateLichess.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAuthentication = resolve;
        }),
    );

    openModal();
    chooseBrowserLogin();
    act(() =>
      document
        .querySelector("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
    );
    await submit();

    expect(mocks.authenticateLichess).toHaveBeenCalledTimes(1);
    expect(document.querySelector<HTMLButtonElement>("button[type='submit']")?.disabled).toBe(true);
    const status = container.querySelector('[role="status"]');
    expect(status?.querySelector('[data-testid="loader"]')).not.toBeNull();
    expect(status?.textContent).toBe("Common.Loading");

    await act(async () => resolveAuthentication?.({ ok: false, reason: "other" }));
    expect(container.querySelector('[role="status"]')).toBeNull();
    await act(async () => root.unmount());
  });

  test("a waiting browser login shows its own sign-in link until it settles", async () => {
    let finish: ((result: { ok: false; reason: "other" }) => void) | undefined;
    mocks.authenticateLichess.mockImplementation(
      (_alias: string, _username: string, onAttempt: (attempt: string) => void) => {
        onAttempt("attempt-1");
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    );
    const send = (attempt: string, url: string) => {
      for (const listener of links.listeners) listener({ payload: { attempt, url } });
    };
    const shown = () => container.querySelector('[data-testid="sign-in-link"]')?.textContent;

    openModal();
    chooseBrowserLogin();
    await submit();
    expect(shown()).toBeUndefined();

    await act(async () => send("another-attempt", "https://elsewhere.test/"));
    expect(shown()).toBeUndefined();

    const url = "https://lichess.org/oauth?response_type=code&state=s";
    await act(async () => send("attempt-1", url));
    expect(shown()).toBe(url);

    await act(async () => finish?.({ ok: false, reason: "other" }));
    expect(shown()).toBeUndefined();
  });

  const pressEscape = () =>
    act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));

  test.each([
    { by: "Cancel", leave: (cancel: () => Element | undefined) => click(cancel()!) },
    { by: "Escape", leave: pressEscape },
  ])("$by ends a waiting browser login by its id without an error", async ({ leave }) => {
    let finish!: (result: { ok: false; reason: "cancelled" }) => void;
    mocks.authenticateLichess.mockImplementation(
      (_alias: string, _username: string, onAttempt: (attempt: string) => void) => {
        onAttempt("attempt-1");
        return new Promise((resolve) => {
          finish = resolve;
        });
      },
    );
    const cancel = () =>
      [...document.querySelectorAll("button")].find((node) => node.textContent === "Common.Cancel");
    const dialog = () => document.querySelector("[role='dialog']");
    openModal();
    expect(cancel()).toBeUndefined();
    chooseBrowserLogin();
    await submit();
    leave(cancel);
    expect(mocks.cancelSignIn).toHaveBeenCalledExactlyOnceWith("attempt-1");
    expect(dialog()).toBeNull();

    // The form is free again only once the native side has ended the sign-in.
    click(container.querySelector("button")!);
    await submit();
    expect(mocks.authenticateLichess).toHaveBeenCalledOnce();
    await act(async () => finish({ ok: false, reason: "cancelled" }));
    expect(cancel()).toBeUndefined();
    expect(mocks.notificationsShow).not.toHaveBeenCalled();
    await submit();
    expect(mocks.authenticateLichess).toHaveBeenCalledTimes(2);
  });

  test("a lookup that waits for no browser has nothing to cancel", async () => {
    mocks.getChessComAccount.mockReturnValue(new Promise(() => {}));
    openModal();
    chooseChessCom();
    await submit();
    expect(container.querySelector('[role="status"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain("Common.Cancel");
    pressEscape();
    expect(document.querySelector("[role='dialog']")).not.toBeNull();
    expect(mocks.cancelSignIn).not.toHaveBeenCalled();
  });

  test("adding one username on Lichess and Chess.com without a player name keeps two players", async () => {
    const { sessionsAtom } = await import("@/state/atoms");
    const { getDefaultStore } = await import("jotai");
    const { playerGroups } = await import("@/utils/session");
    const { accountFetchStatesAtom } = await import("@/state/accountFetchProblems");
    const store = getDefaultStore();
    const failed = { problem: "other", connectionFailures: 0 } as const;
    store.set(
      accountFetchStatesAtom,
      new Map([
        ["lichess_alex", failed],
        ["chesscom_alex", failed],
      ]),
    );
    mocks.getLichessAccount.mockResolvedValue({ id: "alex", username: "alex" });

    openModal();
    fillUsername("alex");
    await submit();

    openModal();
    fillUsername("alex");
    chooseChessCom();
    await submit();

    const sessions = store.get(sessionsAtom);
    expect(sessions.map((session) => session.alias)).toEqual([undefined, undefined]);
    expect(playerGroups(sessions).map(({ key, sites }) => [key, sites])).toEqual([
      ["lichess:alex", ["lichess"]],
      ["chesscom:alex", ["chesscom"]],
    ]);
    // An account added again starts without the old one's line about missing games.
    expect([...store.get(accountFetchStatesAtom).values()].map(({ problem }) => problem)).toEqual([
      null,
      null,
    ]);
  });

  test("adding Lichess and Chess.com accounts under one typed player name makes one player", async () => {
    const { sessionsAtom } = await import("@/state/atoms");
    const { getDefaultStore } = await import("jotai");
    const { playerGroups } = await import("@/utils/session");
    const store = getDefaultStore();
    mocks.getLichessAccount.mockResolvedValue({ id: "casual", username: "casual" });

    openModal();
    fillPlayerName("Felix");
    fillUsername("casual");
    await submit();

    openModal();
    fillPlayerName("Felix");
    fillUsername("serious");
    chooseChessCom();
    await submit();

    expect(playerGroups(store.get(sessionsAtom)).map(({ key, sites }) => [key, sites])).toEqual([
      ["alias:Felix", ["lichess", "chesscom"]],
    ]);
  });

  test("deduplicates Chess.com accounts case-insensitively when adding Felix then felix", async () => {
    const { sessionsAtom } = await import("@/state/atoms");
    const { getDefaultStore } = await import("jotai");
    const store = getDefaultStore();

    openModal();
    fillUsername("Felix");
    chooseChessCom();
    await submit();

    openModal();
    fillPlayerName("Updated Alias");
    fillUsername("felix");
    chooseChessCom();
    await submit();

    expect(store.get(sessionsAtom)).toEqual([
      expect.objectContaining({
        alias: "Updated Alias",
        chessCom: { username: "felix", stats: {} },
      }),
    ]);
  });
});

test("treats database listing cancellation as available and real failures as unavailable", async () => {
  const { SWRConfig } = await import("swr");
  mocks.accountCards.mockClear();
  mocks.getDatabases.mockClear();
  mocks.getDatabases.mockRejectedValue(new DOMException("Cancellation", "AbortError"));
  await act(async () => {
    root.render(
      <SWRConfig
        key="cancelled"
        value={{
          provider: () => new Map(),
          dedupingInterval: 0,
          shouldRetryOnError: false,
          errorRetryInterval: 60_000,
        }}
      >
        <Accounts />
      </SWRConfig>,
    );
  });
  await vi.waitFor(() => expect(mocks.getDatabases).toHaveBeenCalledTimes(1));
  await vi.waitFor(() =>
    expect(mocks.accountCards.mock.calls.at(-1)?.[0]).toMatchObject({
      listingPending: false,
      listingAvailable: true,
    }),
  );

  mocks.accountCards.mockClear();
  mocks.getDatabases.mockRejectedValue(new Error("disk failed"));
  await act(async () => {
    root.render(
      <SWRConfig
        key="failure"
        value={{
          provider: () => new Map(),
          dedupingInterval: 0,
          shouldRetryOnError: false,
          errorRetryInterval: 60_000,
        }}
      >
        <Accounts />
      </SWRConfig>,
    );
  });
  await vi.waitFor(() => expect(mocks.getDatabases).toHaveBeenCalledTimes(2));
  await vi.waitFor(() =>
    expect(mocks.accountCards.mock.calls.at(-1)?.[0]).toMatchObject({
      listingPending: false,
      listingAvailable: false,
    }),
  );
});
