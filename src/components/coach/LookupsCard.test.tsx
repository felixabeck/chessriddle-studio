import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { coachLookupAtom } from "@/state/atoms";
import { COACH_LOOKUP_STORAGE_KEY, MAX_LOOKUP_OFF } from "@/state/coachLookup";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { ManagedDatabaseInfo } from "@/utils/db";
import { LookupsCard } from "./LookupsCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: object) => (options ? `${key}:${JSON.stringify(options)}` : key),
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const handle = (id: string): DatabaseHandle => ({ id: { id }, kind: "database" });
const mega = {
  type: "success",
  filename: "mega.db3",
  title: "Mega",
  file: handle("mega.db3"),
} as unknown as ManagedDatabaseInfo;

let host: HTMLDivElement;
let root: Root;

async function render(
  store: ReturnType<typeof createStore>,
  databases: ManagedDatabaseInfo[] = [mega],
  unreadFileNames: string[] = [],
) {
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <LookupsCard
            databases={databases}
            unreadFileNames={unreadFileNames}
            loadError={null}
            onRetry={vi.fn()}
          />
        </Provider>
      </MantineProvider>,
    ),
  );
}

const button = (text: string) =>
  [...host.querySelectorAll("button")].find((node) => node.textContent?.includes(text))!;

describe("LookupsCard", () => {
  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    localStorage.clear();
  });

  test("an unreadable list switches every look-up off until it is reset", async () => {
    // Bytes that cannot be parsed, as a damaged or newer value leaves them.
    localStorage.setItem(COACH_LOOKUP_STORAGE_KEY, "{");
    const store = createStore();
    await render(store);
    expect(host.querySelector('[data-testid="coach-lookups-unreadable"]')).not.toBeNull();
    expect(localStorage.getItem(COACH_LOOKUP_STORAGE_KEY)).toBe("{");
    expect(host.querySelector('[data-testid="coach-lookup-row"]')).toBeNull();
    await act(async () => button("Coach.Lookups.Reset").click());
    expect(store.get(coachLookupAtom)).toEqual({ off: [] });
    const row = host.querySelector<HTMLInputElement>('[data-testid="coach-lookup-row"] input')!;
    expect(row.checked).toBe(true);
  });

  test("a switched-off database that is gone offers Remove, and a full list refuses one more", async () => {
    const store = createStore();
    store.set(coachLookupAtom, { off: [{ kind: "collection", id: "gone-collection" }] });
    await render(store);
    expect(host.textContent).toContain("gone-collection");
    expect(host.textContent).toContain("Coach.Lookups.Missing");
    await act(async () => button("Coach.YourGames.RemoveMissingSource").click());
    expect(store.get(coachLookupAtom)).toEqual({ off: [] });

    const full = Array.from({ length: MAX_LOOKUP_OFF }, (_, i) => ({
      kind: "collection" as const,
      id: `c${i}`,
    }));
    store.set(coachLookupAtom, { off: full });
    await render(store);
    const mega = [...host.querySelectorAll<HTMLElement>('[data-testid="coach-lookup-row"] p')].find(
      (node) => node.textContent === "Mega",
    )!;
    await act(async () => mega.click());
    expect(store.get(coachLookupAtom).off).toHaveLength(MAX_LOOKUP_OFF);
    expect(host.querySelector('[data-testid="coach-lookups-full"]')).not.toBeNull();
  });

  test("a database that failed to open keeps its switch, and an unreadable one is not missing", async () => {
    const store = createStore();
    store.set(coachLookupAtom, { off: [{ kind: "database", fileName: "unread.db3" }] });
    const broken = {
      type: "error",
      filename: "broken.db3",
      file: handle("broken.db3"),
    } as unknown as ManagedDatabaseInfo;
    await render(store, [mega, broken], ["unread.db3"]);
    const rows = [...host.querySelectorAll('[data-testid="coach-lookup-row"]')].map(
      (row) => row.textContent,
    );
    expect(rows.map((text) => text?.replace("Common.On", ""))).toEqual(["Mega", "broken.db3"]);
    expect(host.textContent).not.toContain("Coach.Lookups.Missing");
  });
});
