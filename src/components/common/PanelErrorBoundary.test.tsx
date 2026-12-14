import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PanelErrorBoundary, RetryableLazyPanel } from "./PanelErrorBoundary";

const logFailureSafely = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("@/platform/errors", () => ({
  logFailureSafely,
  safeFailureContext: (error: unknown) => ({
    category: "unexpected",
    message: error instanceof Error ? error.message : String(error),
  }),
}));

vi.mock("@mantine/core", () => ({
  Box: ({ children, w, ...props }: any) => (
    <div data-width={w} {...props}>
      {children}
    </div>
  ),
  Button: ({ children, ...props }: any) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
  Stack: ({ children, ...props }: any) => <div {...props}>{children}</div>,
  Text: ({ children, ...props }: any) => <div {...props}>{children}</div>,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  logFailureSafely.mockClear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

test("catches panel load failures, logs safely, and recovers on retry", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let shouldThrow = true;
  const onRetry = vi.fn(() => {
    shouldThrow = false;
  });

  function FlakyPanel() {
    if (shouldThrow) throw new Error("chunk failed");
    return <div data-recovered="true">ok</div>;
  }

  await act(async () => {
    root.render(
      <PanelErrorBoundary
        operation="photo-panel-load"
        logLabel="Photo panel failed to load"
        loadFailedText="Could not load"
        retryLabel="Retry"
        onRetry={onRetry}
      >
        <FlakyPanel />
      </PanelErrorBoundary>,
    );
  });

  const alert = host.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("Could not load");
  expect(logFailureSafely).toHaveBeenCalledWith(
    "Photo panel failed to load: chunk failed",
    expect.objectContaining({ operation: "photo-panel-load" }),
    "photo-panel-load",
  );

  await act(async () => {
    host.querySelector<HTMLButtonElement>("button")!.click();
  });

  expect(onRetry).toHaveBeenCalledTimes(1);
  expect(host.querySelector('[data-recovered="true"]')).not.toBeNull();
  expect(host.querySelector('[role="alert"]')).toBeNull();
});

test("a failed panel shows its lead at full width above the message", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  function BrokenPanel(): never {
    throw new Error("chunk failed");
  }
  await act(async () => {
    root.render(
      <PanelErrorBoundary
        operation="lesson-training-load"
        logLabel="Lesson training failed to load"
        loadFailedText="Could not load"
        retryLabel="Retry"
        onRetry={() => {}}
        lead={<div data-testid="source-switch">sources</div>}
      >
        <BrokenPanel />
      </PanelErrorBoundary>,
    );
  });
  const alert = host.querySelector('[role="alert"]')!;
  const lead = alert.querySelector("[data-panel-error-lead]")!;
  expect(lead.getAttribute("data-width")).toBe("100%");
  expect(lead.querySelector('[data-testid="source-switch"]')).not.toBeNull();
  expect(alert.firstElementChild).toBe(lead);
  expect(alert.textContent).toContain("Could not load");
});

test("a retryable lazy panel whose load fails shows the lead it was given", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const load = vi.fn(() => Promise.reject(new Error("chunk failed")));
  await act(async () => {
    root.render(
      <RetryableLazyPanel
        load={load}
        panelProps={{}}
        operation="lesson-training-load"
        logLabel="Lesson training failed to load"
        loadFailedText="Could not load"
        retryLabel="Retry"
        lead={<div data-testid="source-switch">sources</div>}
      />,
    );
  });
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
  expect(
    host.querySelector('[data-panel-error-lead] [data-testid="source-switch"]'),
  ).not.toBeNull();
});

test("an empty lead adds nothing", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  function BrokenPanel(): never {
    throw new Error("chunk failed");
  }
  await act(async () => {
    root.render(
      <PanelErrorBoundary
        operation="x"
        logLabel="x"
        loadFailedText="Could not load"
        retryLabel="Retry"
        onRetry={() => {}}
        lead={null}
      >
        <BrokenPanel />
      </PanelErrorBoundary>,
    );
  });
  expect(host.querySelector("[data-panel-error-lead]")).toBeNull();
});
