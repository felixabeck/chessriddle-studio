import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig, useSWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { useAddGamesToDatabase } from "./useAddGamesToDatabase";

const mocks = vi.hoisted(() => ({
  addGamesToDatabase: vi.fn(),
  publishDatabaseList: vi.fn(async () => undefined),
  pickPgnFile: vi.fn(),
}));

vi.mock("./databaseMutation", () => ({ addGamesToDatabase: mocks.addGamesToDatabase }));
vi.mock("@/hooks/useDatabaseList", () => ({ publishDatabaseList: mocks.publishDatabaseList }));
vi.mock("@/utils/files", () => ({ pickPgnFile: mocks.pickPgnFile }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const database: Pick<SuccessDatabaseInfo, "file" | "title"> = {
  file: { id: { id: "db-1" }, kind: "database" },
  title: "Meine Partien",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

async function mount(refreshList?: Parameters<typeof useAddGamesToDatabase>[0]) {
  let add!: ReturnType<typeof useAddGamesToDatabase>;
  let swr!: ReturnType<typeof useSWRConfig>;
  function Probe() {
    add = useAddGamesToDatabase(refreshList);
    swr = useSWRConfig();
    return null;
  }
  await act(async () => {
    root.render(
      <Provider store={createStore()}>
        <SWRConfig value={{ provider: () => new Map() }}>
          <Probe />
        </SWRConfig>
      </Provider>,
    );
  });
  return { add, swr };
}

test("adds games from a picked file through the shared import, with this cache's lists", async () => {
  const { add, swr } = await mount();
  add(database);
  const args = mocks.addGamesToDatabase.mock.calls[0][0];
  expect(args).toMatchObject({
    database,
    pgnSource: mocks.pickPgnFile,
    cache: swr.cache,
    mutate: swr.mutate,
    viewRefreshFailedTitle: "Databases.AddGames.RefreshFailed",
    errorTitle: "Common.Error",
  });
  await args.refresh();
  expect(mocks.publishDatabaseList).toHaveBeenCalledWith(swr.mutate);
});

test("a caller's own list reload and PGN source replace the defaults", async () => {
  const own = vi.fn(async () => undefined);
  const source = vi.fn();
  const { add, swr } = await mount(own);
  add(database, source);
  const args = mocks.addGamesToDatabase.mock.calls[0][0];
  expect(args.pgnSource).toBe(source);
  await args.refresh();
  expect(own).toHaveBeenCalledWith(swr.mutate);
  expect(mocks.publishDatabaseList).not.toHaveBeenCalled();
});
