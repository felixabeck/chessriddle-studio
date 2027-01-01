import { MantineProvider } from "@mantine/core";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { MoveDialog, NameDialog } from "./LibraryDialogs";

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

test("NameDialog submits via form, blocks pending and blank names with Common.RequireName, and clears on edit", async () => {
  const onSubmit = vi.fn();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);

  function Harness({ pending = false }: { pending?: boolean }) {
    const [name, setName] = useState("");
    return (
      <MantineProvider>
        <NameDialog
          opened
          title="New folder"
          name={name}
          onNameChange={setName}
          error=""
          pending={pending}
          fullScreen={false}
          onClose={vi.fn()}
          onSubmit={onSubmit}
        />
      </MantineProvider>
    );
  }

  try {
    await act(async () => root.render(<Harness />));
    const input = document.querySelector<HTMLInputElement>("input")!;
    const form = input.form!;
    const confirm = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Confirm",
    )!;
    expect(confirm.type).toBe("submit");
    expect(confirm.form).toBe(form);
    expect(form.querySelector('button[type="submit"]')).toBe(confirm);

    // Blank submit shows Common.RequireName even when caller passes error=""
    await act(async () => form.requestSubmit());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("Common.RequireName");

    // Typing clears the blank-name error and allows submit once
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "Openings",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(document.body.textContent).not.toContain("Common.RequireName");

    await act(async () => form.requestSubmit());
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Pending blocks submit even via form.requestSubmit()
    onSubmit.mockClear();
    await act(async () => root.render(<Harness pending />));
    await act(async () => document.querySelector("form")!.requestSubmit());
    expect(onSubmit).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
