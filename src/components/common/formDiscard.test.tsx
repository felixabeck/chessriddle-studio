import { MantineProvider } from "@mantine/core";
import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { FeedbackOutcome } from "@/bindings";
import { askChangedForm, hasChangedForm } from "@/state/openForms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import type { LocalEngine } from "@/utils/engines";

const mocks = vi.hoisted(() => ({
  tauri: {
    submitFeedback: vi.fn(),
    listGamePatterns: vi.fn(),
    getEngineConfig: vi.fn(),
    issueEngineBinary: vi.fn(),
    issueEngineImage: vi.fn(),
    reconcileEngineAttachments: vi.fn(),
    fileExists: vi.fn(),
  },
  engines: [] as unknown[],
  saveEngines: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
}));
vi.mock("@/platform/tauri", async (original) => ({
  ...(await original<typeof import("@/platform/tauri")>()),
  tauri: mocks.tauri,
}));
vi.mock("html-to-image", () => ({ toPng: async () => "data:image/png;base64,aGVsbG8=" }));
vi.mock("@/state/atoms", () => ({ enginesAtom: Symbol("enginesAtom") }));
vi.mock("jotai", async (original) => ({
  ...(await original<typeof import("jotai")>()),
  useAtom: () => [mocks.engines, mocks.saveEngines],
  useStore: () => ({ get: () => mocks.engines }),
}));
vi.mock("@/utils/engines", async (original) => ({
  ...(await original<typeof import("@/utils/engines")>()),
  useDefaultEngines: () => ({ defaultEngines: [], error: undefined, isLoading: false }),
}));
vi.mock("@/utils/files", () => ({ usePlatform: () => ({ os: "linux" }) }));
vi.mock("@/state/catalogEngineCompletion", () => ({
  installCatalogEngineJob: vi.fn(),
  usePendingEngineCompletion: () => undefined,
}));
vi.mock("@/components/engines/EnginePortraitPicker", () => ({ EnginePortraitPicker: () => null }));
vi.mock("@/components/engines/EngineColorPicker", () => ({ EngineColorPicker: () => null }));
vi.mock("@/components/engines/UpgradeEngineModal", () => ({ default: () => null }));
vi.mock("@/components/common/GoModeInput", () => ({ default: () => null }));

import { GamePatternEditor } from "@/components/databases/GamePatternEditor";
import AddEngine from "@/components/engines/AddEngine";
import EngineSettings from "@/components/engines/EngineSettings";
import FeedbackModal from "@/components/feedback/FeedbackModal";
import { useDiscardGuard } from "./useDiscardGuard";
import LazyFeedbackModal from "@/components/feedback/LazyFeedbackModal";

installMatchMediaStub();
installResizeObserverStub();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const engine: LocalEngine = {
  type: "local",
  id: "engine-id",
  name: "Stockfish",
  version: "17",
  handle: { id: { id: "binary" }, kind: "engine" },
  filename: "stockfish",
  settings: [],
};
const saved = { operationId: "save", key: "engines", saved: true, synchronized: true };

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  mocks.engines = [engine];
  mocks.saveEngines.mockResolvedValue(saved);
  mocks.tauri.submitFeedback.mockResolvedValue("sent" satisfies FeedbackOutcome);
  mocks.tauri.listGamePatterns.mockResolvedValue([]);
  mocks.tauri.getEngineConfig.mockResolvedValue({ name: "Lc0", options: [] });
  mocks.tauri.issueEngineBinary.mockResolvedValue({ id: { id: "picked" }, kind: "engine" });
  mocks.tauri.reconcileEngineAttachments.mockResolvedValue(undefined);
  mocks.tauri.fileExists.mockResolvedValue(true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(node: ReactNode) {
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
          {node}
        </SWRConfig>
      </MantineProvider>,
    );
  });
  await settle();
}
const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const escape = () =>
  act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
  });
const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) =>
      candidate.textContent === label ||
      candidate.getAttribute("aria-label")?.startsWith(label) === true,
  )!;
const click = async (label: string) => {
  await act(async () => button(label).click());
  await settle();
};
const dialog = (title: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((element) =>
    element.textContent?.includes(title),
  );
const labelled = (label: string) =>
  [...document.querySelectorAll<HTMLInputElement>("input, textarea")].find((input) =>
    document.querySelector(`label[for="${input.id}"]`)?.textContent?.startsWith(label),
  )!;
async function type(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(
      element,
      value,
    );
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Holds a form open or closed the way its owner does, with a button that opens it again. */
function Owner({
  children,
}: {
  children: (opened: boolean, setOpened: (opened: boolean) => void) => ReactNode;
}) {
  const [opened, setOpened] = useState(true);
  return (
    <>
      <button type="button" onClick={() => setOpened(true)}>
        reopen
      </button>
      {children(opened, setOpened)}
    </>
  );
}

const jsonField = () =>
  dialog("Engines.Settings.EditJSON")!.querySelector<HTMLInputElement>("textarea")!;

const forms: {
  name: string;
  title: string;
  question: string;
  node: () => ReactNode;
  /** The way from the freshly rendered owner to the open form. */
  open: () => Promise<void>;
  change: () => Promise<void>;
  isChanged: () => boolean;
}[] = [
  {
    name: "feedback",
    title: "Feedback.Title",
    question: "feedback-discard",
    node: () => (
      <Owner>
        {(opened, setOpened) => (
          <LazyFeedbackModal opened={opened} onClose={() => setOpened(false)} />
        )}
      </Owner>
    ),
    open: () => click("reopen"),
    change: () => type(labelled("Feedback.Message"), "The board is upside down."),
    isChanged: () => labelled("Feedback.Message").value === "The board is upside down.",
  },
  {
    name: "pattern editor",
    title: "Databases.Patterns.Custom",
    question: "pattern-discard",
    node: () => (
      <Owner>
        {(opened, setOpened) => (
          <GamePatternEditor
            opened={opened}
            value={null}
            onApply={vi.fn()}
            onClear={vi.fn()}
            onClose={() => setOpened(false)}
          />
        )}
      </Owner>
    ),
    open: () => click("reopen"),
    change: () => click("d4:"),
    isChanged: () =>
      button("d4:").getAttribute("aria-label") === "d4: Databases.Patterns.Square.WhitePawn",
  },
  {
    name: "engine JSON",
    title: "Engines.Settings.EditJSON",
    question: "engine-json-discard",
    node: () => <EngineSettings engine={engine} selected={0} setSelected={vi.fn()} compact />,
    open: () => click("Engines.Settings.EditJSON"),
    change: () => type(jsonField(), "{}"),
    isChanged: () => jsonField().value === "{}",
  },
  {
    name: "engine from file",
    title: "Engines.Add.Title",
    question: "add-engine-discard",
    node: () => (
      <Owner>{(opened, setOpened) => <AddEngine opened={opened} setOpened={setOpened} />}</Owner>
    ),
    open: async () => {
      await click("reopen");
      await click("Engines.Add.FromFile");
    },
    change: () => type(labelled("Engines.Add.Name"), "Lc0"),
    isChanged: () => labelled("Engines.Add.Name").value === "Lc0",
  },
];

describe.each(forms)("$name", ({ title, question, node, open, change, isChanged }) => {
  test("an untouched form closes at the first Escape", async () => {
    await render(node());
    await open();
    expect(dialog(title)).toBeDefined();
    await escape();
    expect(byTestId(`${question}-keep`)).toBeNull();
    expect(dialog(title)).toBeUndefined();
  });

  test("a changed form asks, keeps everything on Keep, and closes and starts afresh on Discard", async () => {
    await render(node());
    await open();
    await change();
    await escape();
    expect(byTestId(`${question}-keep`)).not.toBeNull();
    await act(async () => byTestId(`${question}-keep`)!.click());
    expect(byTestId(`${question}-keep`)).toBeNull();
    expect(isChanged()).toBe(true);

    await escape();
    await act(async () => byTestId(`${question}-confirm`)!.click());
    expect(dialog(title)).toBeUndefined();

    // The next visit is an untouched form again.
    await open();
    expect(isChanged()).toBe(false);
    await escape();
    expect(byTestId(`${question}-keep`)).toBeNull();
    expect(dialog(title)).toBeUndefined();
  });

  test("a quit asks over a changed form only, goes on once after Discard, and forgets a form that is gone", async () => {
    const quit = vi.fn();
    await render(node());
    await open();
    expect(hasChangedForm()).toBe(false);
    await change();
    await act(async () => void askChangedForm(quit));
    await act(async () => byTestId(`${question}-keep`)!.click());
    expect(quit).not.toHaveBeenCalled();
    expect(isChanged()).toBe(true);

    await act(async () => void askChangedForm(quit));
    await act(async () => byTestId(`${question}-confirm`)!.click());
    expect(quit).toHaveBeenCalledOnce();
    expect(hasChangedForm()).toBe(false);

    await open();
    await change();
    expect(hasChangedForm()).toBe(true);
    await render(null);
    expect(hasChangedForm()).toBe(false);
  });
});

test("a question whose changes were saved meanwhile stays gone when the form changes again", async () => {
  const quit = vi.fn();
  function Form({ changed }: { changed: boolean }) {
    return useDiscardGuard({ opened: true, changed, onClose: vi.fn(), testId: "form" }).question;
  }
  await render(<Form changed />);
  await act(async () => void askChangedForm(quit));
  expect(byTestId("form-keep")).not.toBeNull();
  await render(<Form changed={false} />);
  await render(<Form changed />);
  expect(byTestId("form-keep")).toBeNull();
  expect(quit).not.toHaveBeenCalled();
});

describe("feedback", () => {
  test("a prefilled text is no change, a changed type, email or picture is", async () => {
    const onClose = vi.fn();
    await render(
      <FeedbackModal
        opened
        initialType="suggestion"
        initialMessage="Prefilled by the Coach."
        onClose={onClose}
      />,
    );
    await escape();
    expect(onClose).toHaveBeenCalledTimes(1);

    const asks = async () => {
      await escape();
      const asked = byTestId("feedback-discard-keep") !== null;
      if (asked) await act(async () => byTestId("feedback-discard-keep")!.click());
      return asked;
    };
    await type(labelled("Feedback.Email"), "me@example.com");
    expect(await asks()).toBe(true);
    await type(labelled("Feedback.Email"), "");
    await act(async () =>
      document.querySelector<HTMLInputElement>('input[type="radio"][value="praise"]')!.click(),
    );
    expect(await asks()).toBe(true);
    await act(async () =>
      document.querySelector<HTMLInputElement>('input[type="radio"][value="bug"]')!.click(),
    );
    await click("Feedback.TakeScreenshot");
    await vi.waitFor(() => expect(byTestId("feedback-image")).not.toBeNull());
    expect(await asks()).toBe(true);
    await click("Feedback.RemoveImage");
    await escape();
    expect(byTestId("feedback-discard-keep")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  test("a running send can be neither left nor discarded", async () => {
    const onClose = vi.fn();
    let finish!: (outcome: FeedbackOutcome) => void;
    mocks.tauri.submitFeedback.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await render(<FeedbackModal opened onClose={onClose} />);
    await type(labelled("Feedback.Message"), "The board is upside down.");
    await click("Feedback.Submit");
    await escape();
    expect(byTestId("feedback-discard-keep")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finish("sent"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("a send that succeeds takes a quit's question with it, and the quit does not go on", async () => {
    const quit = vi.fn();
    let finish!: (outcome: FeedbackOutcome) => void;
    mocks.tauri.submitFeedback.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    await render(
      <Owner>
        {(opened, setOpened) => (
          <LazyFeedbackModal
            opened={opened}
            initialMessage="Prefilled by the Coach."
            onClose={() => setOpened(false)}
          />
        )}
      </Owner>,
    );
    expect(hasChangedForm()).toBe(false);
    await type(labelled("Feedback.Message"), "The board is upside down.");
    await click("Feedback.Submit");
    await act(async () => void askChangedForm(quit));
    expect(byTestId("feedback-discard-keep")).not.toBeNull();
    await act(async () => finish("sent"));
    expect(byTestId("feedback-discard-keep")).toBeNull();
    expect(hasChangedForm()).toBe(false);
    expect(quit).not.toHaveBeenCalled();
  });

  test("a failed send still asks, a successful one does not", async () => {
    const onClose = vi.fn();
    mocks.tauri.submitFeedback.mockResolvedValueOnce("deliveryFailed" satisfies FeedbackOutcome);
    await render(<FeedbackModal opened onClose={onClose} />);
    await type(labelled("Feedback.Message"), "The board is upside down.");
    await click("Feedback.Submit");
    await escape();
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => byTestId("feedback-discard-keep")!.click());
    await click("Feedback.Submit");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(byTestId("feedback-discard-keep")).toBeNull();
  });
});

describe("pattern editor", () => {
  const pattern = {
    whitePawns: { required: ["d4"], forbidden: [] },
    minPlies: 10,
  };
  async function renderEditor() {
    const actions = { onApply: vi.fn(), onClear: vi.fn(), onClose: vi.fn() };
    await render(<GamePatternEditor opened value={pattern} {...actions} />);
    return actions;
  }

  test("a loaded pattern and another brush are no change", async () => {
    const { onClose } = await renderEditor();
    await act(async () =>
      document.querySelector<HTMLInputElement>('input[type="radio"][value="noPawn"]')!.click(),
    );
    await click("Common.Cancel");
    expect(byTestId("pattern-discard-keep")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Cancel asks for a changed pattern; Apply and Remove do not", async () => {
    const { onApply, onClear, onClose } = await renderEditor();
    await click("e5:");
    await click("Common.Cancel");
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => byTestId("pattern-discard-keep")!.click());
    await click("Databases.Patterns.Apply");
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    await click("Databases.Patterns.Remove");
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(byTestId("pattern-discard-keep")).toBeNull();
  });
});

/** A save that ends when the test says so. */
function heldSave(receipt = saved) {
  let finish!: () => void;
  mocks.saveEngines.mockImplementationOnce(
    (update: (current: unknown[]) => unknown[]) =>
      new Promise((resolve) => {
        update(mocks.engines);
        finish = () => resolve(receipt);
      }),
  );
  return () => act(async () => finish());
}

test("engine JSON: closing during a running save asks nothing, a save that ends closes the dialog", async () => {
  await render(<EngineSettings engine={engine} selected={0} setSelected={vi.fn()} compact />);
  const save = async (name: string) => {
    await click("Engines.Settings.EditJSON");
    await type(jsonField(), JSON.stringify({ ...engine, name }));
    const finish = heldSave();
    await click("Common.Save");
    return finish;
  };
  const finishFirst = await save("Closed during the save");
  await escape();
  expect(byTestId("engine-json-discard-keep")).toBeNull();
  expect(dialog("Engines.Settings.EditJSON")).toBeUndefined();
  await finishFirst();

  const finishSecond = await save("Closed by the save");
  expect(dialog("Engines.Settings.EditJSON")).toBeDefined();
  await finishSecond();
  expect(byTestId("engine-json-discard-keep")).toBeNull();
  expect(dialog("Engines.Settings.EditJSON")).toBeUndefined();
  expect(mocks.saveEngines).toHaveBeenCalledTimes(2);
});

describe("engine from file", () => {
  async function openFileForm(setOpened = vi.fn()) {
    await render(<AddEngine opened setOpened={setOpened} />);
    await click("Engines.Add.FromFile");
    return setOpened;
  }

  test("Back asks for a changed form and returns to the sections with the dialog open", async () => {
    const setOpened = await openFileForm();
    await type(labelled("Engines.Add.Elo"), "3000");
    await click("Common.Back");
    await act(async () => byTestId("add-engine-discard-keep")!.click());
    expect(labelled("Engines.Add.Elo").value).toBe("3000");
    await click("Common.Back");
    await act(async () => byTestId("add-engine-discard-confirm")!.click());
    expect(button("Engines.Add.FromFile")).toBeDefined();
    expect(setOpened).not.toHaveBeenCalled();
    // The sections hold nothing to lose, and neither does a second, empty form.
    await click("Engines.Add.FromFile");
    await click("Common.Back");
    expect(byTestId("add-engine-discard-keep")).toBeNull();
    await escape();
    expect(setOpened).toHaveBeenCalledExactlyOnceWith(false);
  });

  async function fillAndSave(receipt = saved) {
    await act(async () => document.getElementById(labelledId("Engines.Add.BinaryFile"))!.click());
    await settle();
    expect(labelled("Engines.Add.Name").value).toBe("Lc0");
    const finish = heldSave(receipt);
    mocks.saveEngines.mockClear();
    await click("Common.Add");
    expect(mocks.saveEngines).toHaveBeenCalledTimes(1);
    return finish;
  }

  test("a save that ends closes the dialog without a question", async () => {
    const setOpened = await openFileForm();
    const finish = await fillAndSave();
    await finish();
    await settle();
    expect(byTestId("add-engine-discard-keep")).toBeNull();
    expect(setOpened).toHaveBeenCalledExactlyOnceWith(false);
  });

  test("a refused save keeps the form, and closing it asks again", async () => {
    const setOpened = await openFileForm();
    const finish = await fillAndSave({ ...saved, saved: false });
    await finish();
    await settle();
    expect(setOpened).not.toHaveBeenCalled();
    await escape();
    expect(byTestId("add-engine-discard-keep")).not.toBeNull();
    expect(setOpened).not.toHaveBeenCalled();
  });

  test("closing during a running save asks nothing, and the next form asks again", async () => {
    const setOpened = await openFileForm();
    const finish = await fillAndSave();
    await escape();
    expect(byTestId("add-engine-discard-keep")).toBeNull();
    expect(setOpened).toHaveBeenCalledExactlyOnceWith(false);
    await click("Engines.Add.FromFile");
    await type(labelled("Engines.Add.Name"), "Another engine");
    await escape();
    await act(async () => byTestId("add-engine-discard-keep")!.click());

    // The older save ends while the newer form's own save is running.
    const finishNewer = await fillAndSave();
    await finish();
    expect(labelled("Engines.Add.Name").value).toBe("Lc0");
    expect(setOpened).toHaveBeenCalledTimes(1);
    await escape();
    expect(byTestId("add-engine-discard-keep")).toBeNull();
    expect(setOpened).toHaveBeenCalledTimes(2);
    await finishNewer();
  });
});

function labelledId(label: string) {
  return [...document.querySelectorAll("label")].find((element) =>
    element.textContent?.startsWith(label),
  )!.htmlFor;
}
