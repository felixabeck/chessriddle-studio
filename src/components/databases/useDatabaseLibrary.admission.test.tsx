import { act, useState, type ElementType, type MouseEvent, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Provider as JotaiProvider, createStore } from "jotai";
import { tabsAtom } from "@/state/atoms";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { photoGameDialogAtom } from "@/state/photoGame";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PAGE_TABS_STORAGE_KEY } from "@/state/pageTabs";
import { databaseTabStore } from "@/state/store/database";
import { readDatabaseTabs, resetDatabaseTabs } from "@/tests/databaseTabs";
import type { DatabaseList, SuccessDatabaseInfo } from "@/utils/db";
import { DatabaseLibraryDetail } from "./DatabaseLibraryDetail";
import { DatabaseLibraryRow } from "./DatabaseLibraryRow";
import { useDatabaseLibrary } from "./useDatabaseLibrary";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  report: vi.fn(),
  data: undefined as DatabaseList | undefined,
  mutate: vi.fn(),
  owner: { run: vi.fn(), supersede: vi.fn() },
}));
vi.mock("@/state/persistError", () => ({ reportPersistError: mocks.report }));
vi.mock("@/state/coachAvailability", async (importOriginal) => {
  const { atom } = await import("jotai");
  return {
    ...(await importOriginal<typeof import("@/state/coachAvailability")>()),
    coachEnabledAtom: atom(false),
  };
});
vi.mock("@/hooks/useDatabaseList", () => ({
  useDatabaseList: () => ({ data: mocks.data, owner: mocks.owner, mutate: mocks.mutate }),
  revalidateDatabaseList: vi.fn(),
  refreshDatabaseList: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
  Link: ({
    children,
    onClick,
    to,
    params,
  }: {
    children: ReactNode;
    onClick?: (event: MouseEvent<HTMLAnchorElement>) => void;
    to: string;
    params?: { databaseId: string };
  }) => (
    <a
      href={to}
      onClick={(event) => {
        onClick?.(event);
        // TanStack composeHandlers ignores return values and honors preventDefault.
        if (!event.defaultPrevented) mocks.navigate({ to, params });
        event.preventDefault();
      }}
    >
      {children}
    </a>
  ),
}));
vi.mock("@/components/common/IconAction", () => ({
  IconAction: ({ label, onClick }: { label: string; onClick?: () => void }) => (
    <button type="button" aria-label={label} onClick={onClick} />
  ),
}));
vi.mock("@mantine/core", async () => {
  const box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    Box: box,
    Badge: box,
    Divider: () => null,
    Group: box,
    Loader: () => null,
    Stack: box,
    Menu: (await import("@/tests/mantineMenuStub")).MenuStub,
    Text: box,
    Tooltip: box,
    Checkbox: () => null,
    Textarea: () => null,
    TextInput: () => null,
    Button: ({
      component: Component = "button",
      children,
      onClick,
      to,
      params,
    }: {
      component?: ElementType;
      children: ReactNode;
      onClick?: (event: MouseEvent) => void;
      to?: string;
      params?: { databaseId: string };
    }) => (
      <Component onClick={onClick} to={to} params={params}>
        {children}
      </Component>
    ),
  };
});
vi.mock("@/components/common/ConfirmModal", () => ({ default: () => null }));
vi.mock("@/components/common/AppModal", () => ({ default: () => null }));
vi.mock("@/components/common/GenericCard", () => ({
  default: ({
    Header,
    onDoubleClick,
    footer,
  }: {
    Header: ReactNode;
    onDoubleClick: () => void;
    footer?: ReactNode;
  }) => (
    <div>
      <button data-card onDoubleClick={onDoubleClick}>
        {Header}
      </button>
      {footer}
    </div>
  ),
}));
// The catalog credit verifies the signed catalog natively; it has its own tests.
vi.mock("./DatabaseCredit", () => ({ InstalledDatabaseCredit: () => null }));
vi.mock("./AddDatabase", () => ({ default: () => null }));
vi.mock("./PlayerSearchInput", () => ({ PlayerSearchInput: () => null }));

const database: SuccessDatabaseInfo = {
  type: "success",
  file: { id: { id: "next" }, kind: "database" },
  filename: "next.db3",
  title: "Next database",
  description: "",
  player_count: 1,
  event_count: 1,
  game_count: 1,
  storage_size: "0",
  indexed: false,
};

function Harness() {
  const [selected, setSelected] = useState<string | null>("next");
  const library = useDatabaseLibrary(selected, setSelected);
  return (
    <>
      <button data-open onClick={() => library.openDatabase(database)}>
        Open
      </button>
      <DatabaseLibraryRow library={library} item={database} />
      <DatabaseLibraryDetail library={library} />
    </>
  );
}

let host: HTMLDivElement;
let root: Root;

test("New game in database detail creates an analysis draft for the selected database", async () => {
  const workspace = createStore();
  await act(async () =>
    root.render(
      <JotaiProvider store={workspace}>
        <Harness />
      </JotaiProvider>,
    ),
  );
  const button = [...host.querySelectorAll("button")].find(
    (item) => item.textContent === "Databases.NewGame",
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
  expect(
    workspace
      .get(tabsAtom)
      .some(
        (tab) =>
          tab.type === "analysis" &&
          tab.gameOrigin.kind === "databaseDraft" &&
          tab.gameOrigin.database.id.id === database.file.id.id,
      ),
  ).toBe(true);
  expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
});
test("Game from photo follows New game only with AI features on and asks for this database", async () => {
  const workspace = createStore();
  const render = () =>
    act(async () =>
      root.render(
        <JotaiProvider store={workspace}>
          <Harness />
        </JotaiProvider>,
      ),
    );
  const labels = () => [...host.querySelectorAll("button")].map((item) => item.textContent);

  await render();
  expect(labels()).toContain("Databases.NewGame");
  expect(labels()).not.toContain("Import.PhotoGame");

  workspace.set(coachEnabledAtom as never, true as never);
  await render();
  const order = labels();
  expect(order.indexOf("Import.PhotoGame")).toBe(order.indexOf("Databases.NewGame") + 1);

  const button = [...host.querySelectorAll("button")].find(
    (item) => item.textContent === "Import.PhotoGame",
  )!;
  await act(async () => button.click());
  expect(workspace.get(photoGameDialogAtom)).toEqual({
    origin: { kind: "databaseDraft", database: database.file },
  });
  // The draft opens only after a reading; the click alone creates no tab.
  expect(workspace.get(tabsAtom).some((tab) => tab.gameOrigin.kind === "databaseDraft")).toBe(
    false,
  );
});

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  resetDatabaseTabs();
  mocks.data = {
    databases: [database],
    unread: [],
    folders: [],
    workspaceFilenames: [],
    root: { id: { id: "root" }, kind: "databaseRoot" },
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => root.unmount());
  host.remove();
  resetDatabaseTabs();
  sessionStorage.clear();
});

test.each(["openDatabase", "detail button", "Open button", "double-click"])(
  "%s refuses navigation when the tab cannot be stored, opens a new tab after retry, and a new one again",
  async (gesture) => {
    await act(async () =>
      root.render(
        <JotaiProvider>
          <Harness />
        </JotaiProvider>,
      ),
    );
    const seeded = sessionStorage.getItem(PAGE_TABS_STORAGE_KEY);
    const nativeSetItem = Storage.prototype.setItem;
    const refused = vi.fn(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(function (this: Storage, key, value) {
        if (this === sessionStorage && key === PAGE_TABS_STORAGE_KEY) return refused();
        return nativeSetItem.call(this, key, value);
      });
    const open = () => {
      if (gesture === "detail button")
        Array.from(host.querySelectorAll("button"))
          .findLast((button) => button.textContent === "Databases.OpenDatabase")!
          .click();
      else if (gesture === "double-click")
        host
          .querySelector("[data-card]")!
          .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      else if (gesture === "Open button")
        Array.from(host.querySelectorAll("button"))
          .find((button) => button.textContent === "Databases.OpenDatabase")!
          .click();
      else host.querySelector<HTMLButtonElement>("[data-open]")!.click();
    };
    try {
      for (let attempt = 1; attempt <= 2; attempt++) {
        await act(async () => open());
        expect(mocks.navigate).not.toHaveBeenCalled();
        expect(readDatabaseTabs()).toEqual([]);
        expect(sessionStorage.getItem(PAGE_TABS_STORAGE_KEY)).toBe(seeded);
        expect(refused).toHaveBeenCalledTimes(attempt);
        expect(mocks.report).toHaveBeenCalledTimes(attempt);
      }
    } finally {
      setItem.mockRestore();
    }
    await act(async () => open());
    const [tab] = readDatabaseTabs();
    expect(tab?.database).toEqual(database.file);
    expect(databaseTabStore(tab!.id)!.getState().database).toEqual(database);
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({
      to: "/database-tabs/$tabId",
      params: { tabId: tab!.id },
    });
    // A second open of the same database is a second tab.
    await act(async () => open());
    expect(readDatabaseTabs()).toHaveLength(2);
    expect(mocks.navigate).toHaveBeenCalledTimes(2);
    expect(mocks.report).toHaveBeenCalledTimes(2);
  },
);
