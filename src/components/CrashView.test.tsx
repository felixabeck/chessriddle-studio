import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FeedbackType } from "@/bindings";
import { FEEDBACK_MAX_MESSAGE } from "@/components/feedback/openFeedbackContext";
import CrashView from "./CrashView";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  notify: vi.fn(),
  lastFeedbackProps: null as {
    opened: boolean;
    initialType?: FeedbackType;
    initialMessage?: string;
  } | null,
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (value: string) => value }),
  Trans: ({ components }: { components: Record<string, React.ReactNode> }) => components.github,
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/components/feedback/LazyFeedbackModal", () => ({
  default: ({
    opened,
    onClose,
    initialType,
    initialMessage,
  }: {
    opened: boolean;
    onClose: () => void;
    initialType?: FeedbackType;
    initialMessage?: string;
  }) => {
    mocks.lastFeedbackProps = { opened, initialType, initialMessage };
    return opened ? (
      <div data-testid="feedback-modal">
        <button type="button" data-testid="feedback-modal-close" onClick={onClose}>
          close
        </button>
      </div>
    ) : null;
  },
}));
vi.mock("@mantine/core", () => ({
  Anchor: ({ children, href }: any) => <a href={href}>{children}</a>,
  Button: ({ children, ...props }: any) => <button {...props}>{children}</button>,
  Group: ({ children }: any) => <div>{children}</div>,
  Stack: ({ children }: any) => <div>{children}</div>,
  Text: ({ children }: any) => <p>{children}</p>,
  Title: ({ children }: any) => <h1>{children}</h1>,
}));

let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;

beforeEach(() => {
  mocks.navigate.mockReset();
  mocks.notify.mockReset();
  mocks.lastFeedbackProps = null;
});

afterEach(() => {
  root?.unmount();
  host?.remove();
  vi.unstubAllGlobals();
});

function replaceWindowReload(reload: () => void) {
  vi.stubGlobal("window", { location: { reload } });
}

async function render(element: React.ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(element));
}

function button(label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((candidate) => candidate.textContent === label);
}

/** An error whose message and stack name a file and a token, as a real one could. */
function errorWithSecrets(): Error {
  const error = new Error("cannot read /home/anna/Games/secret.pgn, token=abc123");
  error.stack = `Error: ${error.message}\nrender@tauri://localhost/assets/index-1a2b.js:12:34`;
  return error;
}

function expectNoSecrets(text: string | undefined) {
  expect(text).toBeDefined();
  expect(text).not.toContain("anna");
  expect(text).not.toContain("secret.pgn");
  expect(text).not.toContain("abc123");
}

test("a thrown value without a stack offers no copy button", async () => {
  await render(<CrashView error="boom" place="page /settings" />);
  expect(host.textContent).toContain("Error.Unexpected");
  expect(host.textContent).toContain("boom");
  expect(button("Error.CopyStackTrace")).toBeUndefined();
  expect(button("Menu.View.Reload")).toBeDefined();
});

test("the copy button copies the redacted stack, which the page itself does not show", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await render(<CrashView error={errorWithSecrets()} place="page /settings" />);
  expectNoSecrets(host.textContent ?? undefined);
  expect(host.textContent).not.toContain("tauri://localhost");

  const copy = button("Error.CopyStackTrace")!;
  await act(async () => copy.click());

  expect(writeText).toHaveBeenCalledTimes(1);
  const copied = writeText.mock.calls[0]?.[0] as string;
  expect(copied).toContain("render@tauri://localhost/assets/index-1a2b.js:12:34");
  expectNoSecrets(copied);
  expect(copy.textContent).toBe("Common.Copied");
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("a refused copy is reported and shows no copied feedback", async () => {
  const writeText = vi.fn().mockRejectedValue(new Error("clipboard denied"));
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await render(<CrashView error={new Error("boom")} place="page /settings" />);
  await act(async () => button("Error.CopyStackTrace")!.click());
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({
    message: "Error.CopyFailed",
    color: "danger",
  });
  expect(host.textContent).not.toContain("Common.Copied");
});

test("send feedback opens the form with the redacted message and the place, without the stack", async () => {
  await render(<CrashView error={errorWithSecrets()} place="board tab (analysis)" />);
  expect(host.querySelector("[data-testid='feedback-modal']")).toBeNull();
  await act(async () => button("Menu.Help.SendFeedback")!.click());
  expect(host.querySelector("[data-testid='feedback-modal']")).not.toBeNull();
  const message = mocks.lastFeedbackProps?.initialMessage;
  expect(message).toContain("cannot read [path]");
  expect(message).toContain("board tab (analysis)");
  expect(message).not.toContain("tauri://localhost");
  expectNoSecrets(message);
  await act(async () => {
    host.querySelector<HTMLButtonElement>("[data-testid='feedback-modal-close']")?.click();
  });
  expect(host.querySelector("[data-testid='feedback-modal']")).toBeNull();
});

test("a very long message leaves room to write in the feedback form", async () => {
  await render(<CrashView error={new Error("x".repeat(9000))} place="page /settings" />);
  await act(async () => button("Menu.Help.SendFeedback")!.click());
  const message = mocks.lastFeedbackProps?.initialMessage ?? "";
  expect(message.match(/x+/g)?.map((run) => run.length)).toContain(1000);
  expect(message.length).toBeLessThan(FEEDBACK_MAX_MESSAGE / 2);
  expect(message).toContain("page /settings");
});

test("Retry is offered only where the caller can draw the part again", async () => {
  await render(<CrashView error={new Error("boom")} place="page /settings" />);
  expect(button("Common.Retry")).toBeUndefined();
  const retry = vi.fn();
  await act(async () =>
    root.render(
      <CrashView error={new Error("boom")} place="board tab (analysis)" onRetry={retry} />,
    ),
  );
  await act(async () => button("Common.Retry")!.click());
  expect(retry).toHaveBeenCalledTimes(1);
});

test("routes issue reports to the fork", async () => {
  await render(<CrashView error={new Error("boom")} place="page /settings" />);
  expect(host.querySelector("a")?.getAttribute("href")).toBe(
    "https://github.com/felixabeck/chessriddle-studio/issues/new?assignees=&labels=bug&projects=&template=bug.yml",
  );
});

test("rendered recovery waits for navigation before reloading", async () => {
  const navigation = deferred<void>();
  const reload = vi.fn();
  replaceWindowReload(reload);
  mocks.navigate.mockReturnValue(navigation.promise);

  await render(<CrashView error={new Error("boom")} place="page /settings" />);
  button("Menu.View.Reload")!.click();
  await act(async () => Promise.resolve());
  expect(reload).not.toHaveBeenCalled();

  await act(async () => {
    navigation.resolve(undefined);
    await navigation.promise;
  });
  expect(reload).toHaveBeenCalledTimes(1);
});

test("rendered recovery reports rejected navigation and does not reload", async () => {
  const failure = new Error("navigation failed");
  const reload = vi.fn();
  replaceWindowReload(reload);
  mocks.navigate.mockRejectedValue(failure);

  await render(<CrashView error={new Error("boom")} place="page /settings" />);
  button("Menu.View.Reload")!.click();
  await act(async () => Promise.resolve());

  expect(reload).not.toHaveBeenCalled();
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Common.Error", message: "navigation failed" }),
  );
});

test("rendered recovery reports a thrown reload", async () => {
  const failure = new Error("reload failed");
  const reload = vi.fn(() => {
    throw failure;
  });
  replaceWindowReload(reload);
  mocks.navigate.mockResolvedValue(undefined);

  await render(<CrashView error={new Error("boom")} place="page /settings" />);
  button("Menu.View.Reload")!.click();
  await act(async () => Promise.resolve());

  expect(reload).toHaveBeenCalledTimes(1);
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Common.Error", message: "reload failed" }),
  );
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}
