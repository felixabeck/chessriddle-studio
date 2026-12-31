import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { changeLocale, initializeI18n } from "@/i18n";
import { spellCheckAtom, spellCheckDictionaryMissingAtom } from "@/state/atoms";
import { useSpellCheck } from "./useSpellCheck";

const mocks = vi.hoisted(() => ({ setSpellCheck: vi.fn(), warnSafely: vi.fn() }));
vi.mock("@/platform/tauri", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  tauri: { setSpellCheck: mocks.setSpellCheck },
}));
vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  warnSafely: mocks.warnSafely,
}));

function Probe() {
  useSpellCheck();
  return null;
}

let root: Root;
let store: ReturnType<typeof createStore>;

const missing = () => store.get(spellCheckDictionaryMissingAtom);

async function mount() {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    ),
  );
}

beforeEach(async () => {
  localStorage.clear();
  await initializeI18n();
  await changeLocale("en-US");
  store = createStore();
  root = createRoot(document.createElement("div"));
  mocks.setSpellCheck.mockReset().mockResolvedValue("applied");
  mocks.warnSafely.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  await changeLocale("en-US");
});

test("applies the setting at the start, when it changes and when the language changes", async () => {
  await mount();
  await act(async () => store.set(spellCheckAtom, true));
  await act(async () => void (await changeLocale("de-DE")));
  expect(mocks.setSpellCheck.mock.calls).toEqual([
    [false, "en-US"],
    [true, "en-US"],
    [true, "de-DE"],
  ]);

  await act(async () => root.unmount());
  await changeLocale("fr-FR");
  expect(mocks.setSpellCheck).toHaveBeenCalledTimes(3);
  root = createRoot(document.createElement("div"));
});

test("publishes a missing dictionary and withdraws it when the setting goes off", async () => {
  mocks.setSpellCheck.mockImplementation(async (enabled: boolean) =>
    enabled ? "noDictionary" : "applied",
  );
  await mount();
  expect(missing()).toBe(false);
  await act(async () => store.set(spellCheckAtom, true));
  expect(missing()).toBe(true);
  await act(async () => store.set(spellCheckAtom, false));
  expect(missing()).toBe(false);
});

test("changes run one after another, and an overtaken answer is not published", async () => {
  await mount();
  const first = Promise.withResolvers<string>();
  mocks.setSpellCheck.mockReturnValueOnce(first.promise);
  await act(async () => store.set(spellCheckAtom, true));
  await act(async () => store.set(spellCheckAtom, false));
  expect(mocks.setSpellCheck).toHaveBeenCalledTimes(2);

  // The second answer stays out, so only the guard keeps the first one from being published.
  const second = Promise.withResolvers<string>();
  mocks.setSpellCheck.mockReturnValueOnce(second.promise);
  await act(async () => first.resolve("noDictionary"));
  expect(mocks.setSpellCheck.mock.calls.at(-1)).toEqual([false, "en-US"]);
  expect(missing()).toBe(false);
  await act(async () => second.resolve("applied"));
  expect(missing()).toBe(false);
});

test("a failed change is logged and does not stop the next one", async () => {
  mocks.setSpellCheck.mockRejectedValueOnce(new Error("no web view"));
  await mount();
  expect(mocks.warnSafely).toHaveBeenCalledOnce();
  await act(async () => store.set(spellCheckAtom, true));
  expect(mocks.setSpellCheck.mock.calls.at(-1)).toEqual([true, "en-US"]);
});
