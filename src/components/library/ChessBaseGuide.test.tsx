import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createInstance } from "i18next";
import { I18nextProvider } from "react-i18next";
import en from "@/translation/en-US.json";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import ChessBaseGuide from "./ChessBaseGuide";
import { ChessBaseGuideLink } from "./ChessBaseGuideLink";
import { chessBaseGuideAtom, pendingDatabaseImportAtom } from "./chessBaseGuideState";
import type { NativeDatabaseSelected } from "@/bindings";

const native = vi.hoisted(() => ({
  subscribe: vi.fn(),
  unlisten: vi.fn(),
  navigate: vi.fn(),
  notify: vi.fn(),
  showNotification: vi.fn(),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: native.showNotification } }));
vi.mock("@/platform/tauri", () => ({
  tauriSubscriptions: { nativeDatabaseSelected: native.subscribe },
}));
vi.mock("@/components/files/notifyError", () => ({ notifyUnlessCancelled: native.notify }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => native.navigate }));

let root: Root;
let host: HTMLDivElement;
let store: ReturnType<typeof createStore>;
let onDrop: (event: { payload: NativeDatabaseSelected }) => void;

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  installMatchMediaStub();
  installResizeObserverStub();
  native.unlisten.mockClear();
  native.navigate.mockClear();
  native.notify.mockClear();
  native.showNotification.mockClear();
  native.subscribe.mockReset().mockImplementation((callback: typeof onDrop) => {
    onDrop = callback;
    return Promise.resolve(native.unlisten);
  });
  store = createStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const i18n = createInstance();
  await i18n.init({ lng: "en-US", fallbackLng: false, resources: { "en-US": en } });
  await act(async () =>
    root.render(
      <Provider store={store}>
        <I18nextProvider i18n={i18n}>
          <MantineProvider env="test">
            <ChessBaseGuideLink />
            <ChessBaseGuide />
          </MantineProvider>
        </I18nextProvider>
      </Provider>,
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("link opens the complete guide without the selected-file line", async () => {
  await act(async () => host.querySelector("button")?.click());
  const modal = document.querySelector('[role="dialog"]');
  expect(store.get(chessBaseGuideAtom)).toBe("link");
  expect(modal?.textContent).toContain(en.translation["ChessBaseGuide.Intro"]);
  expect(modal?.textContent).not.toContain(en.translation["ChessBaseGuide.Selected"]);
  expect(modal?.querySelectorAll("ol > li")).toHaveLength(3);
  expect(modal?.querySelectorAll("ul > li")).toHaveLength(4);
  expect(modal?.textContent).toContain(en.translation["Library.AddDatabase"]);
  expect(modal?.textContent).toContain(en.translation["Common.Local"]);
});

test("the root-owned event listener opens selected mode and unsubscribes", async () => {
  expect(native.subscribe).toHaveBeenCalledOnce();
  await act(async () => onDrop({ payload: { kind: "unsupported" } }));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
    en.translation["ChessBaseGuide.Selected"],
  );
  await act(async () =>
    document.querySelector<HTMLButtonElement>('button[aria-label="Close dialog"]')?.click(),
  );
  expect(store.get(chessBaseGuideAtom)).toBe("closed");
  // Replace the mounted owner so afterEach can still unmount the root normally.
  await act(async () => root.render(null));
  expect(native.unlisten).toHaveBeenCalledOnce();
  await act(async () => onDrop({ payload: { kind: "unsupported" } }));
  expect(store.get(chessBaseGuideAtom)).toBe("closed");
});

const file = {
  handle: { id: { id: "dropped" }, kind: "fileWorkspace" as const },
  displayName: "Repertoire.cbh",
  availability: "available" as const,
};

test("a granted drop hands its file to the Library's import instead of the guide", async () => {
  await act(async () => onDrop({ payload: { kind: "import", file, skipped: 0 } }));
  expect(store.get(pendingDatabaseImportAtom)).toEqual(file);
  expect(native.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/library" });
  expect(store.get(chessBaseGuideAtom)).toBe("closed");
  expect(native.notify).not.toHaveBeenCalled();
  expect(native.showNotification).not.toHaveBeenCalled();
});

test.each([
  [1, "DatabaseImport.DropSkipped_one"],
  [2, "DatabaseImport.DropSkipped_other"],
] as const)(
  "a drop that left out %i databases opens the import and says so",
  async (skipped, key) => {
    await act(async () => onDrop({ payload: { kind: "import", file, skipped } }));
    expect(store.get(pendingDatabaseImportAtom)).toEqual(file);
    expect(native.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/library" });
    expect(native.showNotification).toHaveBeenCalledExactlyOnceWith({
      color: "warning",
      message: en.translation[key].replace("{{count}}", String(skipped)),
    });
  },
);

test("a drop that could not be granted notifies instead of opening the guide", async () => {
  await act(async () => onDrop({ payload: { kind: "failed" } }));
  expect(native.notify).toHaveBeenCalledOnce();
  expect(String(native.notify.mock.calls[0]?.[1])).toContain(
    en.translation["DatabaseImport.DropFailed"],
  );
  expect(store.get(chessBaseGuideAtom)).toBe("closed");
  expect(store.get(pendingDatabaseImportAtom)).toBeNull();
});

const catalogues = import.meta.glob<{ translation: Record<string, string> }>(
  "../../translation/*.json",
  { eager: true, import: "default" },
);
const keys = [
  "Title",
  "Selected",
  "Intro",
  "Step1",
  "Step2",
  "Step3",
  "Tips",
  "Tip1",
  "Tip2",
  "Tip3",
  "Tip4",
];

test("every catalogue translates the guide with fallback disabled", async () => {
  for (const [locale, catalogue] of Object.entries(catalogues)) {
    const i18n = createInstance();
    await i18n.init({ lng: locale, fallbackLng: false, resources: { [locale]: catalogue } });
    for (const key of keys) {
      const literal = `ChessBaseGuide.${key}`;
      expect(i18n.exists(literal)).toBe(true);
      expect(i18n.t(literal).trim()).not.toBe("");
    }
    // The drop failure the guide reports is shared by ChessBase and SCID drops.
    expect(i18n.exists("DatabaseImport.DropFailed")).toBe(true);
    expect(i18n.t("DatabaseImport.DropFailed").trim()).not.toBe("");
    for (const [key, names] of [
      ["Selected", ["ChessBase", ".cbh", ".cbz"]],
      ["Intro", ["ChessBase", "ChessRiddle Studio", ".cbh", ".2cbh", ".cbv", ".cbz"]],
      ["Tip2", ["Mega Database"]],
      ["Tip4", [".cbone", ".cbf", ".cbh", "PGN"]],
    ] as const) {
      for (const name of names) expect(i18n.t(`ChessBaseGuide.${key}`)).toContain(name);
    }
  }
});
