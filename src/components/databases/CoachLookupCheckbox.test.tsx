import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { coachLookupAtom } from "@/state/atoms";
import { COACH_LOOKUP_STORAGE_KEY, MAX_LOOKUP_OFF } from "@/state/coachLookup";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { CoachLookupCheckbox } from "./DatabaseLibraryDetail";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;

async function render(store: ReturnType<typeof createStore>, collection?: { id: string }) {
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <CoachLookupCheckbox database={{ filename: "mega.db3", collection }} />
        </Provider>
      </MantineProvider>,
    ),
  );
}

const box = () => host.querySelector<HTMLInputElement>('[data-testid="database-coach-lookup"]')!;

describe("CoachLookupCheckbox", () => {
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

  test("switches the database off and on by its name, or a collection by its id", async () => {
    const store = createStore();
    await render(store);
    expect(box().checked).toBe(true);
    await act(async () => box().click());
    expect(store.get(coachLookupAtom)).toEqual({
      off: [{ kind: "database", fileName: "mega.db3" }],
    });
    expect(box().checked).toBe(false);
    await act(async () => box().click());
    expect(store.get(coachLookupAtom)).toEqual({ off: [] });

    await render(store, { id: "col-1" });
    await act(async () => box().click());
    expect(store.get(coachLookupAtom)).toEqual({ off: [{ kind: "collection", id: "col-1" }] });
  });

  test("is off and disabled while the switch list is unreadable, and a full list says so", async () => {
    // Bytes that cannot be parsed, as a damaged or newer value leaves them.
    localStorage.setItem(COACH_LOOKUP_STORAGE_KEY, "{");
    const store = createStore();
    await render(store);
    expect(box().checked).toBe(false);
    expect(box().disabled).toBe(true);
    expect(host.textContent).toContain("Coach.Lookups.Unreadable");

    store.set(coachLookupAtom, {
      off: Array.from({ length: MAX_LOOKUP_OFF }, (_, i) => ({
        kind: "collection" as const,
        id: `c${i}`,
      })),
    });
    await render(store);
    await act(async () => box().click());
    expect(store.get(coachLookupAtom).off).toHaveLength(MAX_LOOKUP_OFF);
    expect(host.textContent).toContain("Coach.Lookups.Full");
  });
});
