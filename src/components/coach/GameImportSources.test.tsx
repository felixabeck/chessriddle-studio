import { act } from "react";
import { createRoot } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { GameImportSourcesStatus, type GameImportSourcesState } from "./GameImportSources";

vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

test("sources that could not be loaded name no internal label", async () => {
  installMatchMediaStub();
  const state = {
    sources: {
      status: "failed",
      error: { tag: "backend-error", category: "io", message: "I/O failure" },
    },
    retry: vi.fn(),
  } as unknown as GameImportSourcesState;
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () =>
    root.render(
      <MantineProvider>
        <GameImportSourcesStatus state={state} testIdPrefix="import" onClose={vi.fn()} />
      </MantineProvider>,
    ),
  );
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    "Coach.GameImport.SourcesFailed Common.ConfirmationError.unexpected",
  );
  await act(async () => root.unmount());
});
