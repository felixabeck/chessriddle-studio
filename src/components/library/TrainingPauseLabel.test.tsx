import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle } from "@/bindings";
import { recordFileWrite } from "@/platform/fileWrites";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({ useRepertoireDocument: vi.fn() }));
vi.mock("@/components/panels/practice/useRepertoireDocument", () => ({
  useRepertoireDocument: mocks.useRepertoireDocument,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import TrainingPauseLabel from "./TrainingPauseLabel";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const handle = { id: { id: "sicilian" }, kind: "fileWorkspace" } as FileWorkspaceHandle;
const documentOf = (...paused: boolean[]) => ({
  status: "ready",
  complete: true,
  games: paused.map((trainingPaused) => ({ tree: {}, trainingPaused })),
});

let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
});

test("a write of the file, and of no other file, reads the file's document again and updates its label", async () => {
  // The document read at a revision: paused from revision 1 on.
  mocks.useRepertoireDocument.mockImplementation((_handle: unknown, revision: number) =>
    documentOf(revision > 0, revision > 0),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () =>
    root!.render(
      <MantineProvider>
        <TrainingPauseLabel handle={handle} />
      </MantineProvider>,
    ),
  );
  expect(container.querySelector("[data-training-paused]")).toBeNull();
  expect(mocks.useRepertoireDocument).toHaveBeenLastCalledWith(handle, 0);

  await act(async () =>
    recordFileWrite({ id: { id: "caro-kann" }, kind: "fileWorkspace" } as FileWorkspaceHandle),
  );
  expect(mocks.useRepertoireDocument).toHaveBeenLastCalledWith(handle, 0);
  await act(async () => recordFileWrite(handle));
  expect(mocks.useRepertoireDocument).toHaveBeenLastCalledWith(handle, 1);
  expect(
    container.querySelector("[data-training-paused]")?.getAttribute("data-training-paused"),
  ).toBe("all");
});
