import type { FileWorkspaceHandle, VersionHistoryOverview } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import enUS from "@/translation/en-US.json";
import { MantineProvider } from "@mantine/core";
import i18next from "i18next";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { VersionHistorySetting } from "./VersionHistorySetting";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

const workspace = { id: { id: "workspace" } } as FileWorkspaceHandle;

const mocks = vi.hoisted(() => ({
  versionHistoryOverview: vi.fn(),
  restoreVersionAsCopy: vi.fn(),
  deleteRemovedVersions: vi.fn(),
  deleteAllVersions: vi.fn(),
  getDatabaseWorkspace: vi.fn(),
  ensureFileWorkspace: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    versionHistoryOverview: mocks.versionHistoryOverview,
    restoreVersionAsCopy: mocks.restoreVersionAsCopy,
    deleteRemovedVersions: mocks.deleteRemovedVersions,
    deleteAllVersions: mocks.deleteAllVersions,
    getDatabaseWorkspace: mocks.getDatabaseWorkspace,
  },
}));
vi.mock("@/utils/files", () => ({ ensureFileWorkspace: mocks.ensureFileWorkspace }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/components/common/AppModal", () => ({
  default: ({ opened, children }: { opened: boolean; children: ReactNode }) =>
    opened ? <div role="dialog">{children}</div> : null,
}));

const overview: VersionHistoryOverview = {
  pgnBytes: 2048,
  databaseBytes: 0,
  removed: [
    {
      bucket: "a".repeat(64),
      kind: "pgn",
      displayName: "Old repertoire.pgn",
      metadata: { type: "repertoire", tags: ["black"] },
      bytes: 2048,
      versions: [
        {
          id: "0000000000000001-aaaaaaaa",
          createdAt: "2026-11-30T09:05:00",
          gameCount: 3,
          size: 2048,
          hasPractice: true,
          reason: "edit",
        },
      ],
    },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeAll(async () => {
  await i18next.use(initReactI18next).init({
    lng: "en-US",
    resources: { "en-US": enUS },
    interpolation: { escapeValue: false },
  });
});

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.versionHistoryOverview.mockResolvedValue(overview);
  mocks.ensureFileWorkspace.mockResolvedValue(workspace);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function render() {
  await act(async () => {
    root.render(
      <MantineProvider>
        <I18nextProvider i18n={i18next}>
          <VersionHistorySetting />
        </I18nextProvider>
      </MantineProvider>,
    );
  });
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!found) throw new Error(`no button ${label}`);
  return found;
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
  });
}

it("announces that the space used could not be read", async () => {
  mocks.versionHistoryOverview.mockRejectedValue(new Error("store unreadable"));
  await render();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "The action could not be completed. Please try again.",
  );
});

it("shows the space used and restores a removed file's version into the Library root", async () => {
  mocks.restoreVersionAsCopy.mockResolvedValue({ kind: "file", entry: {}, practiceMissing: false });
  await render();
  expect(container.textContent).toContain("Files: 2 KB");
  await click(button("Versions of removed files (1)"));
  expect(container.textContent).toContain("Old repertoire.pgn");
  expect(container.textContent).toContain("Chapters: 3 · 2 KB · with practice progress");
  await click(button("Restore as copy"));
  expect(mocks.restoreVersionAsCopy).toHaveBeenCalledWith(
    { kind: "removed", bucket: "a".repeat(64) },
    "0000000000000001-aaaaaaaa",
    {
      kind: "file",
      workspace,
      parent: workspace,
      name: "Old repertoire (version 2026-11-30 09.05)",
      metadata: { type: "repertoire", tags: ["black"] },
    },
  );
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      color: "success",
      message: expect.stringMatching(/is now a separate file in the Library\.$/),
    }),
  );
});

it("says when the practice progress of a restored file is missing", async () => {
  mocks.restoreVersionAsCopy.mockResolvedValue({
    kind: "file",
    entry: {},
    practiceMissing: true,
  });
  await render();
  await click(button("Versions of removed files (1)"));
  await click(button("Restore as copy"));
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      color: "warning",
      message: expect.stringMatching(/Its practice progress could not be restored\.$/),
    }),
  );
});

const removedDatabase = {
  bucket: "b".repeat(64),
  kind: "database" as const,
  displayName: "Tournament games.db3",
  metadata: null,
  bytes: 4096,
  versions: [
    {
      id: "0000000000000002-bbbbbbbb",
      createdAt: "2026-11-29T18:30:00",
      gameCount: 40,
      size: 4096,
      hasPractice: false,
      reason: "edit" as const,
    },
  ],
};

it("restores a removed database's version into the Databases root with its own title", async () => {
  const databaseRoot = { id: { id: "databases" } };
  mocks.versionHistoryOverview.mockResolvedValue({ ...overview, removed: [removedDatabase] });
  mocks.getDatabaseWorkspace.mockResolvedValue({ root: databaseRoot });
  mocks.restoreVersionAsCopy.mockResolvedValue({ kind: "database", file: {} });
  await render();
  await click(button("Versions of removed files (1)"));
  expect(container.textContent).toContain("Games: 40 · 4 KB");
  expect(container.textContent).not.toContain("with practice progress");
  await click(button("Restore as copy"));
  expect(mocks.restoreVersionAsCopy).toHaveBeenCalledWith(
    { kind: "removed", bucket: "b".repeat(64) },
    "0000000000000002-bbbbbbbb",
    expect.objectContaining({
      kind: "database",
      root: databaseRoot,
      target: { kind: "root" },
      title: "Tournament games (version 2026-11-29 18.30)",
    }),
  );
});

it("restores a removed file of games as games", async () => {
  mocks.versionHistoryOverview.mockResolvedValue({
    ...overview,
    removed: [{ ...overview.removed[0], metadata: { type: "tournament", tags: [] } }],
  });
  mocks.restoreVersionAsCopy.mockResolvedValue({ kind: "file", entry: {}, practiceMissing: false });
  await render();
  await click(button("Versions of removed files (1)"));
  expect(container.textContent).toContain("Games: 3 · 2 KB");
  await click(button("Restore as copy"));
  expect(mocks.restoreVersionAsCopy).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    expect.objectContaining({ kind: "file", metadata: { type: "tournament", tags: [] } }),
  );
});

it("says where the copy goes when no Library folder is chosen", async () => {
  mocks.ensureFileWorkspace.mockResolvedValue(null);
  await render();
  await click(button("Versions of removed files (1)"));
  await click(button("Restore as copy"));
  expect(mocks.restoreVersionAsCopy).not.toHaveBeenCalled();
  expect(mocks.notify).toHaveBeenCalledWith(
    expect.objectContaining({
      message: "Choose a Library folder first. The copy is created there.",
    }),
  );
});

it("deletes one removed file's versions after confirming", async () => {
  mocks.deleteRemovedVersions.mockResolvedValue(null);
  await render();
  await click(button("Versions of removed files (1)"));
  await click(button("Delete"));
  expect(mocks.deleteRemovedVersions).not.toHaveBeenCalled();
  expect(container.textContent?.match(/cannot be undone/g)).toHaveLength(1);
  const confirm = [...container.querySelectorAll('[role="dialog"] button')].filter(
    (candidate) => candidate.textContent?.trim() === "Delete",
  );
  await click(confirm[confirm.length - 1] as HTMLButtonElement);
  expect(mocks.deleteRemovedVersions).toHaveBeenCalledWith("a".repeat(64));
  expect(mocks.versionHistoryOverview).toHaveBeenCalledTimes(2);
});

it("deletes every version only after confirming", async () => {
  mocks.deleteAllVersions.mockResolvedValue(null);
  await render();
  await click(button("Delete all versions"));
  expect(mocks.deleteAllVersions).not.toHaveBeenCalled();
  expect(container.textContent?.match(/cannot be undone/g)).toHaveLength(1);
  const confirm = [...container.querySelectorAll('[role="dialog"] button')].find(
    (candidate) => candidate.textContent?.trim() === "Delete all versions",
  ) as HTMLButtonElement;
  await click(confirm);
  expect(mocks.deleteAllVersions).toHaveBeenCalledTimes(1);
  expect(mocks.versionHistoryOverview).toHaveBeenCalledTimes(2);
});
