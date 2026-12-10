import { Button, MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";
import type { ManagedDatabaseInfo } from "@/utils/db";
import FindPlayerPopover from "./FindPlayerPopover";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      [key, ...Object.values(options ?? {})].join(" "),
  }),
}));

vi.mock("@/components/databases/useDatabaseNameSearch", () => ({
  useDatabaseNameSearch: () => ({ text: "", change: () => undefined, data: [] }),
}));

function database(id: string, title: string): ManagedDatabaseInfo {
  return {
    type: "success",
    file: { id: { id }, kind: "database" },
    title,
    filename: `${id}.db3`,
    description: "",
    indexed: false,
    player_count: 1,
    event_count: 1,
    game_count: 1,
    storage_size: "4096",
  };
}

const primary = database("primary", "Primary");
const other = database("other", "Other");

let container: HTMLDivElement;
let root: Root;
let restoreScrollIntoView: () => void;

beforeEach(() => {
  installMatchMediaStub();
  installResizeObserverStub();
  restoreScrollIntoView = stubScrollIntoView();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  restoreScrollIntoView();
});

async function render(databases: ManagedDatabaseInfo[], defaultDatabase: DatabaseHandle | null) {
  await act(async () => {
    root.render(
      <MantineProvider>
        <FindPlayerPopover
          target={<Button>open</Button>}
          opened
          onClose={() => undefined}
          databases={databases}
          defaultDatabase={defaultDatabase}
          canAdd
          onPick={() => undefined}
        />
      </MantineProvider>,
    );
  });
}

const databaseSelect = () =>
  document.querySelector<HTMLInputElement>(
    '[data-find-player] input[aria-label="Board.Database.Players.Database"]',
  )!;

test("a chosen database that is no longer listed falls back to the default database", async () => {
  await render([primary, other], primary.file);
  await vi.waitFor(() => expect(databaseSelect()).not.toBeNull());
  expect(databaseSelect().value).toBe("Primary");

  await act(async () => databaseSelect().click());
  const option = await vi.waitFor(() => {
    const found = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]')).find(
      (candidate) => candidate.textContent === "Other",
    );
    expect(found).toBeDefined();
    return found!;
  });
  await act(async () => option.click());
  expect(databaseSelect().value).toBe("Other");

  // The chosen database is removed from the Library while the choice is still kept.
  await render([primary], primary.file);
  expect(databaseSelect().value).toBe("Primary");
  expect(document.querySelector("[data-find-player]")?.textContent).not.toContain(
    "Board.Database.Players.NoDatabase",
  );
  expect(
    document.querySelector(
      '[data-find-player] input[aria-label="Board.Database.Players.SearchName"]',
    ),
  ).not.toBeNull();
});
