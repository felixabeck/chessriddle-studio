import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import ExplorerSourceHeader from "./ExplorerSourceHeader";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      [key, ...Object.values(options ?? {})].join(" "),
  }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  installMatchMediaStub();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

async function filterButton(filterLabel?: string) {
  await act(async () => {
    root.render(
      <MantineProvider>
        <ExplorerSourceHeader filterLabel={filterLabel} filters={null} />
      </MantineProvider>,
    );
  });
  return container.querySelector<HTMLButtonElement>("button[data-explorer-filter-button]")!;
}

test("without a label the button reads and is named plain Filters", async () => {
  const button = await filterButton();
  expect(button.textContent).toBe("Board.Database.Filters");
  expect(button.getAttribute("aria-label")).toBe("Board.Database.Filters");
});

test("a label is shown and named as the active filters", async () => {
  const button = await filterButton("Elo 1900–2500");
  expect(button.textContent).toBe("Elo 1900–2500");
  expect(button.getAttribute("aria-label")).toBe("Board.Database.FilterButton Elo 1900–2500");
});
