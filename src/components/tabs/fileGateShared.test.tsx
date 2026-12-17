import { MantineProvider } from "@mantine/core";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { initializeI18n } from "@/i18n";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { GateRecovery, GateWaiting } from "./fileGateShared";

installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;

beforeAll(() => initializeI18n());
beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function textOf(node: ReactNode): Promise<string> {
  await act(async () => root.render(<MantineProvider>{node}</MantineProvider>));
  return host.textContent ?? "";
}

test.each([
  [undefined, "This game"],
  ["chapter", "This chapter"],
  ["tree", "This repertoire"],
] as const)("a gate over %s names what the tab shows", async (subject, named) => {
  const waiting = { errorMessage: null, onRetry: vi.fn(), subject };
  const recovery = {
    appendAttempted: false,
    errorMessage: null,
    disabled: false,
    onReload: vi.fn(),
    onSaveAsNew: vi.fn(),
    onClose: vi.fn(),
    subject,
  };
  expect(await textOf(<GateWaiting state="overdue" {...waiting} />)).toContain(named);
  expect(await textOf(<GateRecovery conflict {...recovery} />)).toContain(named);
  expect(await textOf(<GateRecovery conflict={false} {...recovery} />)).toContain(named);

  // These three concern one stored game, which is a chapter in a repertoire's tree tab too.
  const game = subject ? "chapter" : "game";
  expect(await textOf(<GateWaiting state="appending" {...waiting} />)).toContain(`Adding ${game}`);
  expect(await textOf(<GateRecovery conflict lossySource {...recovery} />)).toContain(
    `The ${game} in the file`,
  );
  expect(await textOf(<GateRecovery conflict={false} gameReplaced {...recovery} />)).toContain(
    `Open the ${game} now at this position`,
  );
});
