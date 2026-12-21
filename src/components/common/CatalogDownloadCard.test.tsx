import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PathRef } from "@/bindings";
import type ProgressButton from "./ProgressButton";
import { runDownloadJob } from "@/hooks/downloadJobs";
import { cancellationError } from "@/platform/tauri";
import CatalogDownloadCard from "./CatalogDownloadCard";

type ProgressButtonProps = ComponentProps<typeof ProgressButton>;

const mocks = vi.hoisted(() => ({
  progressButtonProps: null as ProgressButtonProps | null,
  notify: vi.fn(),
  downloadFile: vi.fn(),
  cancelDownload: vi.fn(),
  cancelDownloadForProgress: vi.fn(),
  clearProgress: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));
vi.mock("@/components/files/notifyError", () => ({
  notifyUnlessCancelled: mocks.notify,
  runUnlessCancelled: async (title: string, run: () => Promise<unknown>, domain?: string) => {
    try {
      return await run();
    } catch (error) {
      mocks.notify(title, error, domain);
      return undefined;
    }
  },
}));
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    cancellationError: actual.cancellationError,
    tauri: {
      downloadFile: mocks.downloadFile,
      cancelDownload: mocks.cancelDownload,
      cancelDownloadForProgress: mocks.cancelDownloadForProgress,
      clearProgress: mocks.clearProgress,
      getProgress: vi.fn(async () => null),
    },
    tauriSubscriptions: { progress: vi.fn(async () => () => {}) },
    withDownloadTicket: (run: (ticket: string) => Promise<unknown>) => run("ticket-1"),
  };
});
vi.mock("@mantine/core", () => ({
  Box: ({ children }: any) => <div>{children}</div>,
  Button: ({ children, onClick }: any) => (
    <button type="button" data-update onClick={onClick}>
      {children}
    </button>
  ),
  Divider: () => <hr />,
  Group: ({ children }: any) => <div>{children}</div>,
  Paper: ({ children }: any) => <div>{children}</div>,
  Stack: ({ children }: any) => <div data-stat>{children}</div>,
  Text: ({ children }: any) => <span>{children}</span>,
}));
vi.mock("./ConfirmModal", () => ({
  default: (props: { title: string; description: string; onConfirm: () => void }) => (
    <div data-confirm>
      <span>{props.title}</span>
      <span>{props.description}</span>
      <button type="button" data-confirm-button onClick={() => props.onConfirm()}>
        confirm
      </button>
    </div>
  ),
}));
vi.mock("./ProgressButton", () => ({
  default: (props: ProgressButtonProps) => {
    mocks.progressButtonProps = props;
    return (
      <button type="button" onClick={() => props.onClick(props.id)}>
        {props.labels.action}
      </button>
    );
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const item = {
  title: "Masters",
  description: "Classical games",
  downloadLink: "https://example.test/masters.db3",
  sha256: "b".repeat(64),
  signature: "sig",
};
const destination: PathRef = { id: "destination" };
const progressId = "catalog:masters";

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.progressButtonProps = null;
  mocks.clearProgress.mockResolvedValue(1n);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(overrides: Record<string, unknown> = {}) {
  const props = {
    item,
    kindLabel: "Kind.Label",
    stats: [
      { label: "Stat.Size", value: "1 KB" },
      { label: "Stat.Games", value: "12" },
    ],
    progressId,
    initInstalled: false,
    resolveDestination: vi.fn(async () => destination),
    leaf: "Masters.db3",
    onInstalled: vi.fn(async () => {}),
    errorDomain: "database",
    ...overrides,
  } as ComponentProps<typeof CatalogDownloadCard>;
  await act(async () => root.render(<CatalogDownloadCard {...props} />));
  return props;
}

test("renders the kind, title, description and each stat in order", async () => {
  await render({ initInstalled: true });
  expect(host.textContent).toContain("Kind.Label");
  expect(host.textContent).toContain("Masters");
  expect(host.textContent).toContain("Classical games");
  expect([...host.querySelectorAll("[data-stat]")].map((stat) => stat.textContent)).toEqual([
    "Stat.Size1 KB",
    "Stat.Games12",
  ]);
  expect(mocks.progressButtonProps).toMatchObject({
    id: progressId,
    initInstalled: true,
    clearOnCancel: false,
    inProgress: false,
    labels: {
      completed: "Common.Installed",
      action: "Common.Install",
      inProgress: "Common.Downloading",
      finalizing: "Common.Extracting",
    },
  });
});

test("resolves the destination inside the job, downloads the leaf, then runs onInstalled", async () => {
  const order: string[] = [];
  mocks.downloadFile.mockImplementation(async () => {
    order.push("download");
  });
  const props = await render({
    resolveDestination: vi.fn(async () => {
      order.push("destination");
      return destination;
    }),
    onInstalled: vi.fn(async () => {
      order.push("installed");
    }),
  });

  await act(async () => host.querySelector("button")!.click());

  expect(order).toEqual(["destination", "download", "installed"]);
  expect(mocks.downloadFile).toHaveBeenCalledExactlyOnceWith(
    progressId,
    item.downloadLink,
    destination,
    "Masters.db3",
    null,
    "ticket-1",
    { sha256: item.sha256, signature: item.signature },
  );
  expect(props.onInstalled).toHaveBeenCalledExactlyOnceWith();
  expect(mocks.notify).not.toHaveBeenCalled();
  expect(mocks.progressButtonProps?.inProgress).toBe(false);
});

test("reports a failed download under the card's error domain", async () => {
  const failure = new Error("network");
  mocks.downloadFile.mockRejectedValue(failure);
  const props = await render({ errorDomain: "puzzle" });

  await act(async () => host.querySelector("button")!.click());

  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("Common.Error", failure, "puzzle");
  expect(props.onInstalled).not.toHaveBeenCalled();
});

test("shows a job started elsewhere for its progress id as in progress", async () => {
  await render();
  let finish!: () => void;
  let job!: Promise<unknown>;
  await act(async () => {
    job = runDownloadJob(progressId, () => new Promise<void>((resolve) => (finish = resolve)));
  });
  expect(mocks.progressButtonProps?.inProgress).toBe(true);

  await act(async () => {
    finish();
    await job;
  });
  expect(mocks.progressButtonProps?.inProgress).toBe(false);
});

test("notifies a failed cancel request under the common error title", async () => {
  const failure = new Error("ipc down");
  mocks.cancelDownloadForProgress.mockRejectedValue(failure);
  await render();

  await expect(act(async () => mocks.progressButtonProps!.onCancel!())).rejects.toMatchObject({
    reason: "request",
  });
  expect(mocks.cancelDownloadForProgress).toHaveBeenCalledExactlyOnceWith(progressId);
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("Common.Error", failure);
});

test("an archive runs its own native job, shows its progress and keeps Cancel", async () => {
  let cancelled!: (error: unknown) => void;
  const run = vi.fn(() =>
    runDownloadJob(progressId, () => new Promise<void>((_, reject) => (cancelled = reject))),
  );
  await render({
    item: { title: "Voice", description: "Reads aloud" },
    resolveDestination: undefined,
    leaf: undefined,
    onInstalled: undefined,
    archive: { run },
  });

  await act(async () => host.querySelector("button")!.click());
  expect(run).toHaveBeenCalledExactlyOnceWith();
  // The card never downloads a file of its own for an archive.
  expect(mocks.downloadFile).not.toHaveBeenCalled();
  expect(mocks.progressButtonProps?.inProgress).toBe(true);
  // Cancel reaches the archive's native download through its job's ticket, which then ends.
  mocks.cancelDownload.mockImplementation(async () => cancelled(cancellationError()));
  await act(async () => mocks.progressButtonProps!.onCancel!());
  expect(mocks.cancelDownload).toHaveBeenCalledWith("ticket-1");
  expect(mocks.progressButtonProps?.inProgress).toBe(false);
});

function installProps(overrides: Record<string, unknown> = {}) {
  return {
    item: { title: "Reference", description: "Built here" },
    resolveDestination: undefined,
    leaf: undefined,
    onInstalled: undefined,
    install: {
      prepare: vi.fn(async () => ({ title: "Build Reference", message: "Downloads Base first." })),
      run: vi.fn(async () => {}),
      inProgressLabel: "Building",
      ...overrides,
    },
  };
}

async function click(selector: string) {
  await act(async () => {
    (host.querySelector(selector) as HTMLButtonElement).click();
  });
}

test("an install confirms what it does, then runs instead of downloading", async () => {
  const props = installProps();
  await render(props);
  expect(mocks.progressButtonProps?.labels.inProgress).toBe("Building");
  expect(mocks.progressButtonProps?.onCancel).toBeUndefined();

  await act(async () => mocks.progressButtonProps!.onClick(progressId));
  expect(props.install.prepare).toHaveBeenCalledTimes(1);
  expect(host.querySelector("[data-confirm]")?.textContent).toContain("Downloads Base first.");
  expect(props.install.run).not.toHaveBeenCalled();

  await click("[data-confirm-button]");
  expect(props.install.run).toHaveBeenCalledTimes(1);
  expect(mocks.downloadFile).not.toHaveBeenCalled();
  expect(host.querySelector("[data-confirm]")).toBeNull();
});

test("an install whose checks fail reports why and runs nothing", async () => {
  const refusal = new Error("Move Base out of its folder");
  const props = installProps({
    prepare: vi.fn(async () => {
      throw refusal;
    }),
  });
  await render(props);

  await act(async () => mocks.progressButtonProps!.onClick(progressId));

  expect(mocks.notify).toHaveBeenCalledWith("Common.Error", refusal, "database");
  expect(host.querySelector("[data-confirm]")).toBeNull();
  expect(props.install.run).not.toHaveBeenCalled();
});

test("an installed copy that differs offers Update, which runs the same checked install", async () => {
  const props = installProps({ updateNote: "Built from other sources." });
  await render({ ...props, initInstalled: true });
  expect(host.textContent).toContain("Built from other sources.");

  await click("[data-update]");
  expect(props.install.prepare).toHaveBeenCalledTimes(1);
  await click("[data-confirm-button]");
  expect(props.install.run).toHaveBeenCalledTimes(1);
});

test("a running install keeps the card busy after it is mounted again and refuses a second start", async () => {
  let finish: () => void = () => {};
  const props = installProps({
    run: vi.fn(() => new Promise<void>((resolve) => (finish = resolve))),
  });
  await render(props);
  await act(async () => mocks.progressButtonProps!.onClick(progressId));
  await click("[data-confirm-button]");
  expect(props.install.run).toHaveBeenCalledTimes(1);

  // The Add database dialog closes and opens again while the build runs.
  act(() => root.unmount());
  root = createRoot(host);
  await render(props);
  expect(mocks.progressButtonProps?.inProgress).toBe(true);

  await act(async () => mocks.progressButtonProps!.onClick(progressId));
  await click("[data-confirm-button]");
  expect(props.install.run).toHaveBeenCalledTimes(1);
  expect(mocks.notify).toHaveBeenCalled();

  await act(async () => finish());
  await render(props);
  expect(mocks.progressButtonProps?.inProgress).toBe(false);
});
