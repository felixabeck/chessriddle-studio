import { WorkspaceTabScope } from "@/state/tabScope";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import OwnerFileInfo from "./FileInfo";

function FileInfo(props: React.ComponentProps<typeof OwnerFileInfo>) {
  return (
    <WorkspaceTabScope tabId={mocks.currentTab.value}>
      <OwnerFileInfo {...props} />
    </WorkspaceTabScope>
  );
}
import { getTabStoredFile } from "@/utils/tabs";

const mocks = vi.hoisted(() => {
  const currentTab = {
    value: "tab-a",
    gameOrigin: {
      kind: "file" as const,
      gameNumber: 0,
      file: {
        type: "file" as const,
        handle: { id: { id: "workspace-token" }, kind: "fileWorkspace" as const },
        name: "games.pgn",
        numGames: 3,
        metadata: { type: "game" as const, tags: [] },
        lastModified: 1,
      },
    },
  };
  return {
    countPgnGames: vi.fn(),
    formatNumber: vi.fn((value: number) => String(value)),
    notify: vi.fn(),
    setCurrentTab: vi.fn(),
    setGames: vi.fn(),
    currentTabAtom: {},
    currentTab,
    activeTab: currentTab as typeof currentTab | undefined,
  };
});
const currentTab = mocks.currentTab;

vi.mock("@/platform/tauri", () => ({ tauri: { countPgnGames: mocks.countPgnGames } }));
vi.mock("@/state/atoms", () => ({
  tabsAtom: mocks.currentTabAtom,
  updateTabById: (_setTabs: unknown, _id: string, update: unknown) => mocks.setCurrentTab(update),
}));
vi.mock("jotai", () => ({
  useAtomValue: () => (mocks.activeTab ? [mocks.activeTab] : []),
  useSetAtom: () => vi.fn(),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@mantine/core", () => {
  const element = ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
    <div {...props}>{children}</div>
  );
  return {
    Code: element,
    Divider: element,
    Group: element,
    Text: element,
    Tooltip: element,
  };
});
vi.mock("lucide-react", () => ({ RotateCcw: () => null }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@/components/common/IconAction", () => ({
  IconAction: ({
    children,
    label,
    onClick,
  }: {
    children: React.ReactNode;
    label: string;
    onClick: () => void;
  }) => (
    <button type="button" aria-label={label} onClick={onClick}>
      {children}
    </button>
  ),
}));
vi.mock("@/utils/format", () => ({ formatNumber: mocks.formatNumber }));
vi.mock("@/utils/tabs", () => ({
  getTabFile: vi.fn((tab?: typeof currentTab) => tab?.gameOrigin.file),
  getTabStoredFile: vi.fn((tab?: typeof currentTab) => tab?.gameOrigin.file),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.countPgnGames.mockRejectedValue(new Error("permission denied"));
  mocks.setCurrentTab.mockReturnValue(true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mocks.setCurrentTab.mockImplementation(
    (update: (tab: typeof currentTab) => typeof currentTab) => {
      update(currentTab);
      return true;
    },
  );

  await act(async () => root.render(<FileInfo setGames={mocks.setGames} />));
});

afterEach(async () => {
  mocks.activeTab = currentTab;
  currentTab.value = "tab-a";
  currentTab.gameOrigin.file.numGames = 3;
  await act(async () => root.unmount());
  container.remove();
});

async function clickReload() {
  await act(async () => {
    container.querySelector("button")!.click();
    await Promise.resolve();
  });
}

test("notifies when reloading a file fails without clearing its games", async () => {
  await clickReload();

  expect(mocks.notify).toHaveBeenCalledWith({
    color: "danger",
    title: "Common.Error",
    message: "permission denied",
  });
  expect(mocks.setGames).not.toHaveBeenCalled();
});

test("reloads the game count after a successful native count", async () => {
  mocks.countPgnGames.mockResolvedValueOnce(7);
  await clickReload();

  expect(mocks.countPgnGames).toHaveBeenCalledWith(currentTab.gameOrigin.file.handle, {
    signal: expect.any(AbortSignal),
  });
  expect(mocks.setGames).toHaveBeenCalledWith(new Map());
  expect(mocks.setCurrentTab).toHaveBeenCalledOnce();
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("keeps cached games when count metadata is refused and clears them after retry", async () => {
  mocks.countPgnGames.mockResolvedValue(7);
  mocks.setCurrentTab
    .mockImplementationOnce((update: (tab: typeof currentTab) => typeof currentTab) => {
      update(currentTab);
      return false;
    })
    .mockImplementationOnce((update: (tab: typeof currentTab) => typeof currentTab) => {
      update(currentTab);
      return true;
    });

  await clickReload();
  expect(mocks.setGames).not.toHaveBeenCalled();

  await clickReload();
  expect(mocks.setGames).toHaveBeenCalledWith(new Map());
});

test("keeps a cancelled reload silent", async () => {
  mocks.countPgnGames.mockRejectedValueOnce(new Error("Cancellation"));
  await clickReload();

  expect(mocks.notify).not.toHaveBeenCalled();
  expect(mocks.setGames).not.toHaveBeenCalled();
});

test("rapid reload or unmount aborts previous count signal", async () => {
  const signals: AbortSignal[] = [];
  mocks.countPgnGames.mockImplementation((_handle: unknown, options?: { signal?: AbortSignal }) => {
    if (options?.signal) signals.push(options.signal);
    return new Promise(() => {});
  });

  await clickReload();
  expect(signals).toHaveLength(1);
  expect(signals[0].aborted).toBe(false);

  // Second reload click cancels first
  await clickReload();
  expect(signals).toHaveLength(2);
  expect(signals[0].aborted).toBe(true);
  expect(signals[1].aborted).toBe(false);

  // Unmount cancels second
  await act(async () => root.unmount());
  expect(signals[1].aborted).toBe(true);
});

test("reload updater leaves a non-file tab unchanged", async () => {
  mocks.countPgnGames.mockResolvedValueOnce(9);
  await clickReload();
  const updater = mocks.setCurrentTab.mock.calls[0][0] as (prev: unknown) => unknown;
  const playTab = { value: "tab-a", gameOrigin: { kind: "play" } };
  expect(updater(playTab)).toBe(playTab);
  const otherTab = { ...currentTab, value: "tab-b" };
  expect(updater(otherTab)).toBe(otherTab);
  const next = updater(currentTab) as typeof currentTab;
  expect(next.gameOrigin.file.numGames).toBe(9);
});

test("reload ignores a count that finished after the tab changed", async () => {
  let resolveCount!: (value: number) => void;
  mocks.countPgnGames.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveCount = resolve;
      }),
  );
  act(() => {
    container.querySelector("button")!.click();
  });
  currentTab.value = "tab-b";
  await act(async () => root.render(<FileInfo setGames={mocks.setGames} />));
  await act(async () => resolveCount(11));
  expect(mocks.setCurrentTab).not.toHaveBeenCalled();
  expect(mocks.setGames).not.toHaveBeenCalled();
});

test("reload aborts and ignores count when file changes within the same tab", async () => {
  let capturedSignal!: AbortSignal;
  let resolveCount!: (value: number) => void;
  mocks.countPgnGames.mockImplementationOnce(
    (_handle: unknown, options?: { signal?: AbortSignal }) => {
      if (options?.signal) capturedSignal = options.signal;
      return new Promise((resolve) => {
        resolveCount = resolve;
      });
    },
  );
  act(() => {
    container.querySelector("button")!.click();
  });
  expect(capturedSignal.aborted).toBe(false);

  // Switch file within same tab
  currentTab.gameOrigin.file = {
    ...currentTab.gameOrigin.file,
    handle: { id: { id: "workspace-token-2" }, kind: "fileWorkspace" as const },
    name: "other.pgn",
    numGames: 5,
  };
  await act(async () => root.render(<FileInfo setGames={mocks.setGames} />));
  expect(capturedSignal.aborted).toBe(true);

  // Stale resolve should not apply
  await act(async () => resolveCount(99));
  expect(mocks.setCurrentTab).not.toHaveBeenCalled();
  expect(mocks.setGames).not.toHaveBeenCalled();
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("renders a zero game count when the file has none recorded", async () => {
  currentTab.gameOrigin.file.numGames = undefined as unknown as number;

  await act(async () => root.render(<FileInfo setGames={mocks.setGames} />));
  expect(mocks.formatNumber).toHaveBeenCalledWith(0, "en-US");
});

test("renders nothing when no tab is selected", async () => {
  mocks.activeTab = undefined;

  await act(async () => root.render(<FileInfo setGames={mocks.setGames} />));
  expect(container.querySelector("button")).toBeNull();
});

test("renders nothing when the tab has no file", async () => {
  vi.mocked(getTabStoredFile).mockReturnValueOnce(undefined);

  await act(async () => root.render(<FileInfo setGames={mocks.setGames} />));
  expect(container.querySelector("button")).toBeNull();
});
