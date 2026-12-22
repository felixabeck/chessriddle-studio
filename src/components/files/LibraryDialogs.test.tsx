import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { MoveDialog } from "./LibraryDialogs";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

test("a running move cannot be closed, so its failure is still shown", async () => {
  const onClose = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = (pending: boolean) =>
    act(async () =>
      root.render(
        <MantineProvider>
          <MoveDialog
            opened
            title="Move file"
            destinations={[{ key: "white", label: "White" }]}
            value="white"
            onChange={() => {}}
            pending={pending}
            fullScreen={false}
            onClose={onClose}
            onConfirm={() => {}}
          />
        </MantineProvider>,
      ),
    );
  const escape = () =>
    act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
  const closeButton = () => document.querySelector('[aria-label="Close dialog"]');

  try {
    await render(true);
    await escape();
    expect(onClose).not.toHaveBeenCalled();
    expect(closeButton()).toBeNull();

    await render(false);
    expect(closeButton()).not.toBeNull();
    await escape();
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
