import { MantineProvider } from "@mantine/core";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  appUpdateAtom,
  checkForAppUpdate,
  type DownloadEvent,
  UPDATE_CHECK_TIMEOUT_MS,
} from "@/state/appUpdate";
import { tabsAtom } from "@/state/atoms";
import { registerChangedForm } from "@/state/openForms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { UpdateNotice } from "./UpdateNotice";

const mocks = vi.hoisted(() => ({
  ask: vi.fn(),
  check: vi.fn(),
  platform: vi.fn(),
  restartStudio: vi.fn(),
  shutDownBeforeUpdate: vi.fn(),
  warn: vi.fn(),
  scanBlockingTabs: vi.fn(),
  isQuitGateInProgress: vi.fn(),
  settleBeforeExit: vi.fn(),
  drainWorkspaceSession: vi.fn(),
  t: (key: string, options?: { version?: string }) =>
    options?.version ? `${key}:${options.version}` : key,
}));
vi.mock("@/platform/native", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/native")>()),
  ask: mocks.ask,
  check: mocks.check,
  platform: mocks.platform,
  warn: mocks.warn,
}));
vi.mock("@/platform/tauri", () => ({
  tauri: { shutDownBeforeUpdate: mocks.shutDownBeforeUpdate },
}));
vi.mock("@/state/quitWindow", () => ({ restartStudio: mocks.restartStudio }));
vi.mock("@/i18n", () => ({ default: { t: mocks.t } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("@/state/quitGate", () => ({
  scanBlockingTabs: mocks.scanBlockingTabs,
  isQuitGateInProgress: mocks.isQuitGateInProgress,
  settleBeforeExit: mocks.settleBeforeExit,
}));
vi.mock("@/state/workspaceSession", () => ({
  drainWorkspaceSession: mocks.drainWorkspaceSession,
}));

const BLOCKING = [{ value: "t1", name: "Analysis", uninspectable: false }];

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let controller: AbortController;

/** An available update whose download and install the test can drive. */
function mockUpdate({
  download = async () => {},
  install = async () => {},
}: {
  download?: (onEvent: (event: DownloadEvent) => void) => Promise<void>;
  install?: () => Promise<void>;
} = {}) {
  const update = {
    version: "9.9.9",
    download: vi.fn(download),
    install: vi.fn(install),
    close: vi.fn(async () => {}),
  };
  mocks.check.mockResolvedValue(update);
  return update;
}

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

/** Models Windows `install()`, which ends the process and never returns. */
const neverResolves = () => new Promise<void>(() => undefined);

const start = () => act(async () => void checkForAppUpdate(controller.signal));
/** The notice's text, without the style sheets the provider renders beside it. */
const shownText = () => host.querySelector("[data-notice]")!.textContent;
const button = (name: string) =>
  [...host.querySelectorAll("button")].find(({ textContent }) => textContent === name);
const press = (name: string) =>
  act(async () => {
    const found = button(name);
    if (!found) throw new Error(`no button ${name} in: ${shownText()}`);
    found.click();
  });

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  installMatchMediaStub();
  mocks.ask.mockReset().mockResolvedValue(true);
  mocks.check.mockReset().mockResolvedValue(null);
  mocks.platform.mockReset().mockReturnValue("linux");
  mocks.restartStudio.mockReset().mockResolvedValue(undefined);
  mocks.shutDownBeforeUpdate.mockReset().mockResolvedValue(null);
  mocks.warn.mockReset().mockResolvedValue(undefined);
  mocks.scanBlockingTabs.mockReset().mockReturnValue([]);
  mocks.isQuitGateInProgress.mockReset().mockReturnValue(false);
  mocks.drainWorkspaceSession.mockReset().mockResolvedValue({ finished: true });
  mocks.settleBeforeExit
    .mockReset()
    .mockImplementation(async (drain: () => Promise<unknown>) => void (await drain()));
  getDefaultStore().set(appUpdateAtom, null);
  controller = new AbortController();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <MantineProvider>
        <div data-notice="">
          <UpdateNotice />
        </div>
      </MantineProvider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => controller.abort());
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("tells nothing when no update is available", async () => {
  await start();
  expect(mocks.check).toHaveBeenCalledOnce();
  expect(mocks.ask).not.toHaveBeenCalled();
  expect(shownText()).toBe("");
});

test("downloads nothing when the player declines", async () => {
  const update = mockUpdate();
  mocks.ask.mockResolvedValue(false);
  await start();
  expect(mocks.ask).toHaveBeenCalledWith("Updater.Available:9.9.9", expect.any(Object));
  expect(update.download).not.toHaveBeenCalled();
  expect(update.close).toHaveBeenCalledOnce();
  expect(shownText()).toBe("");
});

test("shows the download's progress and drops an event that arrives after its end", async () => {
  const transfer = deferred();
  let send: (event: DownloadEvent) => void = () => {};
  mockUpdate({
    download: (onEvent) => {
      send = onEvent;
      return transfer.promise;
    },
  });
  await start();
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Updater.Downloading:9.9.9");
  expect(host.querySelector('[role="progressbar"]')).toBeNull();

  const chunk: DownloadEvent = { event: "Progress", data: { chunkLength: 50 } };
  await act(async () => send({ event: "Started", data: { contentLength: 200 } }));
  await act(async () => send(chunk));
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("25");
  await act(async () => send(chunk));
  expect(host.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe("50");
  expect(shownText()).toContain("50%");
  expect(host.querySelector("button")).toBeNull();

  await act(async () => transfer.resolve());
  await act(async () => send(chunk));
  expect(shownText()).toContain("Updater.Ready:9.9.9");
  expect(host.querySelector('[role="progressbar"]')).toBeNull();
});

test("shows no made-up percent when the size of the download is unknown", async () => {
  mockUpdate({
    download: (onEvent) => {
      onEvent({ event: "Started", data: {} });
      onEvent({ event: "Progress", data: { chunkLength: 50 } });
      return neverResolves();
    },
  });
  await start();
  expect(shownText()).toBe("Updater.Downloading:9.9.9");
});

test("never restarts by itself: only Restart now does, after the last changes are stored", async () => {
  const update = mockUpdate();
  await start();
  expect(update.install).toHaveBeenCalledOnce();
  expect(shownText()).toContain("Updater.ReadyInstalled");
  expect(mocks.restartStudio).not.toHaveBeenCalled();
  expect(mocks.drainWorkspaceSession).not.toHaveBeenCalled();
  expect(update.close).not.toHaveBeenCalled();

  await press("Updater.RestartNow");
  expect(mocks.restartStudio).toHaveBeenCalledOnce();
  expect(mocks.scanBlockingTabs).toHaveBeenCalledWith(getDefaultStore().get(tabsAtom));
  const [stored] = mocks.drainWorkspaceSession.mock.invocationCallOrder;
  expect(stored).toBeLessThan(mocks.scanBlockingTabs.mock.invocationCallOrder[0]!);
  expect(shownText()).toBe("Updater.Restarting");
  expect(update.close).toHaveBeenCalledOnce();
});

test("shows the install while it runs", async () => {
  mockUpdate({ install: neverResolves });
  await start();
  expect(shownText()).toBe("Updater.Installing:9.9.9");
});

test("on Windows installs only at Restart now, with the handle still open", async () => {
  mocks.platform.mockReturnValue("windows");
  const shutdown = deferred<null>();
  mocks.shutDownBeforeUpdate.mockReturnValue(shutdown.promise);
  const update = mockUpdate({ install: neverResolves });
  await start();
  expect(shownText()).toContain("Updater.ReadyToInstall");
  expect(update.install).not.toHaveBeenCalled();
  expect(update.close).not.toHaveBeenCalled();

  await press("Updater.RestartNow");
  // `install()` ends the process, so Studio's own shutdown has to be over by then.
  expect(mocks.shutDownBeforeUpdate).toHaveBeenCalledOnce();
  expect(mocks.scanBlockingTabs).toHaveBeenCalledOnce();
  expect(update.install).not.toHaveBeenCalled();
  await act(async () => shutdown.resolve(null));
  expect(update.install).toHaveBeenCalledOnce();
  const [installed] = update.install.mock.invocationCallOrder;
  expect(mocks.drainWorkspaceSession.mock.invocationCallOrder[0]).toBeLessThan(installed!);
  expect(mocks.scanBlockingTabs.mock.invocationCallOrder[0]).toBeLessThan(installed!);
  expect(mocks.restartStudio).not.toHaveBeenCalled();
  expect(update.close).not.toHaveBeenCalled();
});

test.each(["linux", "windows"])("on %s Later ends the notice and the handle", async (os) => {
  mocks.platform.mockReturnValue(os);
  const update = mockUpdate();
  await start();
  await press("Updater.Later");
  expect(shownText()).toBe("");
  expect(update.install).toHaveBeenCalledTimes(os === "windows" ? 0 : 1);
  expect(mocks.restartStudio).not.toHaveBeenCalled();
  expect(update.close).toHaveBeenCalledOnce();
});

test.each([
  ["unsaved work", () => mocks.scanBlockingTabs.mockReturnValue(BLOCKING)],
  ["a quit in progress", () => mocks.isQuitGateInProgress.mockReturnValue(true)],
  [
    "a scan that fails",
    () =>
      mocks.scanBlockingTabs.mockImplementation(() => {
        throw new Error("store unavailable");
      }),
  ],
])("%s holds the restart back until a later press", async (_name, block) => {
  for (const os of ["linux", "windows"]) {
    mocks.platform.mockReturnValue(os);
    mocks.restartStudio.mockClear();
    const update = mockUpdate();
    block();
    await start();
    update.install.mockClear();
    await press("Updater.RestartNow");
    expect(shownText()).toContain("Updater.SaveFirst");
    expect(update.install).not.toHaveBeenCalled();
    expect(mocks.restartStudio).not.toHaveBeenCalled();
    expect(update.close).not.toHaveBeenCalled();

    mocks.scanBlockingTabs.mockReset().mockReturnValue([]);
    mocks.isQuitGateInProgress.mockReturnValue(false);
    await press("Updater.RestartNow");
    expect(os === "windows" ? update.install : mocks.restartStudio).toHaveBeenCalledOnce();
  }
});

test("a changed form holds the restart back until it is closed", async () => {
  mocks.platform.mockReturnValue("linux");
  mockUpdate();
  const closeForm = registerChangedForm(vi.fn());
  await start();
  await press("Updater.RestartNow");
  expect(shownText()).toContain("Updater.SaveFirst");
  expect(mocks.restartStudio).not.toHaveBeenCalled();
  closeForm();
  await press("Updater.RestartNow");
  expect(mocks.restartStudio).toHaveBeenCalledOnce();
});

test("a failed download replaces the progress and can be closed", async () => {
  const update = mockUpdate({ download: () => Promise.reject(new Error("signature mismatch")) });
  await start();
  const notice = host.querySelector('[role="alert"]');
  expect(notice?.textContent).toContain("Updater.InstallFailed");
  expect(notice?.textContent).toContain("signature mismatch");
  // The message itself, not the raw "Error: …" text.
  expect(notice?.textContent).not.toContain("Error:");
  expect(button("Updater.RestartNow")).toBeUndefined();
  expect(update.install).not.toHaveBeenCalled();
  expect(update.close).toHaveBeenCalledOnce();
  await press("Updater.CloseNotice");
  expect(shownText()).toBe("");
});

test("a failed install replaces the notice", async () => {
  const update = mockUpdate({ install: () => Promise.reject(new Error("installer refused")) });
  await start();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("installer refused");
  expect(button("Updater.RestartNow")).toBeUndefined();
  expect(mocks.restartStudio).not.toHaveBeenCalled();
  expect(update.close).toHaveBeenCalledOnce();
});

test("on Windows Studio starts again when the installer fails, because its backend is closed", async () => {
  mocks.platform.mockReturnValue("windows");
  mockUpdate({ install: () => Promise.reject(new Error("installer refused")) });
  await start();
  await press("Updater.RestartNow");
  expect(mocks.restartStudio).toHaveBeenCalledOnce();
  expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("installer refused"));
  expect(shownText()).toBe("Updater.Restarting");
});

test("on Windows a shutdown refused by a running exit neither installs nor restarts", async () => {
  mocks.platform.mockReturnValue("windows");
  mocks.shutDownBeforeUpdate.mockRejectedValue(new Error("already closing"));
  const update = mockUpdate();
  await start();
  await press("Updater.RestartNow");
  expect(update.install).not.toHaveBeenCalled();
  expect(mocks.restartStudio).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("already closing");
});

test("on Windows a failed install and a failed restart show the install's cause", async () => {
  mocks.platform.mockReturnValue("windows");
  mockUpdate({ install: () => Promise.reject(new Error("installer refused")) });
  mocks.restartStudio.mockRejectedValue(new Error("exit refused"));
  await start();
  await press("Updater.RestartNow");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("installer refused");
  expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("exit refused"));
});

test("a failed restart says that the new version waits for the next start", async () => {
  mockUpdate();
  mocks.restartStudio.mockRejectedValue(new Error("spawn refused"));
  await start();
  await press("Updater.RestartNow");
  expect(shownText()).toContain("Updater.RestartToApply:9.9.9");
  expect(button("Updater.RestartNow")).toBeUndefined();
  expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("spawn refused"));
  await press("Updater.CloseNotice");
  expect(shownText()).toBe("");
});

test("an unmount while the question is open downloads nothing", async () => {
  const answer = deferred<boolean>();
  mocks.ask.mockReturnValue(answer.promise);
  const update = mockUpdate();
  await start();
  await act(async () => controller.abort());
  await act(async () => answer.resolve(true));
  expect(update.download).not.toHaveBeenCalled();
  expect(shownText()).toBe("");
  expect(update.close).toHaveBeenCalledOnce();
});

test.each(["resolves", "rejects"])(
  "an unmount during a download that %s shows nothing more and installs nothing",
  async (end) => {
    const transfer = deferred();
    let send: (event: DownloadEvent) => void = () => {};
    const update = mockUpdate({
      download: (onEvent) => {
        send = onEvent;
        return transfer.promise;
      },
    });
    await start();
    await act(async () => controller.abort());
    await act(async () => {
      send({ event: "Started", data: { contentLength: 200 } });
      send({ event: "Progress", data: { chunkLength: 50 } });
    });
    expect(shownText()).toBe("");
    await act(async () =>
      end === "resolves" ? transfer.resolve() : transfer.reject(new Error("connection lost")),
    );
    expect(update.install).not.toHaveBeenCalled();
    expect(shownText()).toBe("");
    expect(update.close).toHaveBeenCalledOnce();
  },
);

test.each(["resolves", "rejects"])(
  "an unmount during an install that %s shows nothing more",
  async (end) => {
    const install = deferred();
    const update = mockUpdate({ install: () => install.promise });
    await start();
    await act(async () => controller.abort());
    await act(async () =>
      end === "resolves" ? install.resolve() : install.reject(new Error("installer refused")),
    );
    expect(shownText()).toBe("");
    expect(update.close).toHaveBeenCalledOnce();
  },
);

test("an unmount during a restart that fails shows nothing more", async () => {
  const restart = deferred();
  mocks.restartStudio.mockReturnValue(restart.promise);
  mockUpdate();
  await start();
  await press("Updater.RestartNow");
  await act(async () => controller.abort());
  await act(async () => restart.reject(new Error("spawn refused")));
  expect(shownText()).toBe("");
});

test("an unmount while the restart is offered ends the offer and releases the handle", async () => {
  const update = mockUpdate();
  await start();
  await act(async () => controller.abort());
  expect(shownText()).toBe("");
  expect(update.close).toHaveBeenCalledOnce();
  expect(mocks.restartStudio).not.toHaveBeenCalled();
});

test("an unmount while the last changes are stored stops the restart", async () => {
  const stored = deferred<{ finished: boolean }>();
  mocks.drainWorkspaceSession.mockReturnValue(stored.promise);
  mockUpdate();
  await start();
  await press("Updater.RestartNow");
  await act(async () => controller.abort());
  await act(async () => stored.resolve({ finished: true }));
  expect(mocks.restartStudio).not.toHaveBeenCalled();
  expect(shownText()).toBe("");
});

test("warns and tells the player nothing when the check fails", async () => {
  mocks.check.mockRejectedValue(new Error("latest.json missing"));
  await start();
  expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("latest.json missing"));
  expect(shownText()).toBe("");
});

test("closes an update delivered after an unmount without asking", async () => {
  const found = deferred<unknown>();
  const update = mockUpdate();
  mocks.check.mockReturnValue(found.promise);
  await start();
  await act(async () => controller.abort());
  await act(async () => found.resolve(update));
  expect(update.close).toHaveBeenCalledOnce();
  expect(mocks.ask).not.toHaveBeenCalled();
});

test.each([false, true])(
  "gives up a hanging check and closes an update it delivers later (unmounted: %s)",
  async (unmount) => {
    vi.useFakeTimers();
    const found = deferred<unknown>();
    const update = mockUpdate();
    mocks.check.mockReturnValue(found.promise);
    await start();
    expect(mocks.warn).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(UPDATE_CHECK_TIMEOUT_MS));
    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("Update check failed"));
    expect(update.close).not.toHaveBeenCalled();
    if (unmount) await act(async () => controller.abort());
    await act(async () => found.resolve(update));
    expect(update.close).toHaveBeenCalledOnce();
    expect(mocks.ask).not.toHaveBeenCalled();
  },
);

test("consumes a check that is refused after the timeout", async () => {
  vi.useFakeTimers();
  const found = deferred<unknown>();
  mocks.check.mockReturnValue(found.promise);
  await start();
  await act(async () => vi.advanceTimersByTimeAsync(UPDATE_CHECK_TIMEOUT_MS));
  await act(async () => found.reject(new Error("late network failure")));
  expect(mocks.warn).toHaveBeenCalledOnce();
  expect(mocks.ask).not.toHaveBeenCalled();
});
