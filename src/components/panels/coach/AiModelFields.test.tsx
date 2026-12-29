import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CoachError, ConnectionSummary, ModelInfo } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { stubScrollIntoView } from "@/tests/scrollIntoView";

const mocks = vi.hoisted(() => ({
  coachConnections: vi.fn(),
  coachModels: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({ tauri: mocks }));
vi.mock("@/platform/native", () => ({ warn: vi.fn(() => Promise.resolve()), error: vi.fn() }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && ("total" in options || "model" in options)
        ? `${key}:${String(options.total ?? options.model)}`
        : key,
    i18n: { language: "en-US" },
  }),
}));

const { coachSelectionAtom } = await import("@/state/coach");
const { AiModelFields, AiModelSwitch, useAiModelSelection } = await import("./AiModelSelection");
const { CoachModelSetting } = await import("@/components/settings/coach/CoachModelSetting");
const { AiAnswerStatus } = await import("./AiTranscriptFrame");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

const gemini: ConnectionSummary = {
  handle: "gemini",
  kind: "api",
  label: "Google Gemini",
  address: "https://generativelanguage.googleapis.com/v1beta/openai",
  hasKey: true,
  account: null,
  status: "ready",
};

function model(id: string, name: string): ModelInfo {
  return { id, name, effortLevels: [], defaultEffort: null };
}

const MODELS = [
  model("models/gemini-2.5-flash", "Gemini 2.5 Flash"),
  model("models/gemini-3.8-flash", "Gemini 3.8 Flash"),
  model("models/text-embedding-004", "Text Embedding 004"),
  model("models/gemini-4-hydrogen", "Gemini 4 Hydrogen"),
  model("models/gemini-helium", "Gemini Helium"),
];

const errors = new Proxy({} as Record<CoachError, string>, { get: (_, key) => String(key) });

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

function Fields() {
  return <AiModelFields state={useAiModelSelection()} errors={errors} />;
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  mocks.coachConnections.mockResolvedValue([gemini]);
  mocks.coachModels.mockResolvedValue({ models: MODELS, truncated: false });
  store = createStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(node: React.ReactNode) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">{node}</MantineProvider>
      </Provider>,
    ),
  );
  await act(async () => {});
}

function input(name: string) {
  const label = [...host.querySelectorAll("label")].find((node) => node.textContent === name)!;
  return document.getElementById(label.htmlFor) as HTMLInputElement;
}

function modelInput() {
  return input("Coach.Model");
}

async function click(node: HTMLElement) {
  await act(async () => node.click());
}

function shownOptions() {
  const list = document.getElementById(modelInput().getAttribute("aria-controls") ?? "");
  return [...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])].map(
    (node) => node.textContent,
  );
}

function option(text: string) {
  const list = document.getElementById(modelInput().getAttribute("aria-controls")!)!;
  return [...list.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (node) => node.textContent === text,
  )!;
}

async function options() {
  const restore = stubScrollIntoView();
  try {
    await click(modelInput());
    return shownOptions();
  } finally {
    restore();
  }
}

function button(name: string) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (node) => node.textContent === name,
  );
}

test("a new Gemini connection starts at Helium, medium, and shows the recommended models first", async () => {
  await render(<Fields />);

  expect(modelInput().value).toBe("Gemini Helium");
  expect(effortInput().value).toBe("Coach.Effort.Medium");
  // Recommended models only, each with its note, then the way to the rest; models that cannot
  // chat are not counted.
  expect(await options()).toEqual([
    "Gemini HeliumCoach.ModelNote.FreePlan",
    "Gemini 4 HydrogenCoach.ModelNote.OwnDailyLimit",
    "Gemini 3.8 FlashCoach.ModelNote.OwnDailyLimit",
    "Coach.Models.ShowAll:4",
  ]);

  // The switch keeps the list open and chooses nothing.
  await click(option("Coach.Models.ShowAll:4"));
  expect(shownOptions()).toEqual([
    "Gemini HeliumCoach.ModelNote.FreePlan",
    "Gemini 4 HydrogenCoach.ModelNote.OwnDailyLimit",
    "Gemini 3.8 FlashCoach.ModelNote.OwnDailyLimit",
    "Gemini 2.5 Flash",
    "Coach.Models.ShowRecommended",
  ]);
  expect(store.get(coachSelectionAtom).model).toBeNull();
  expect(modelInput().value).toBe("Gemini Helium");
  expect(document.body.textContent).toContain("Coach.Models.Recommended");
  expect(document.body.textContent).toContain("Coach.Models.All");
  expect(document.body.textContent).not.toContain("Text Embedding 004");

  await click(option("Coach.Models.ShowRecommended"));
  expect(shownOptions()).toHaveLength(4);

  // A model chosen from the list closes it, as before.
  await click(option("Gemini 3.8 FlashCoach.ModelNote.OwnDailyLimit"));
  expect(store.get(coachSelectionAtom).model).toBe("models/gemini-3.8-flash");
  expect(shownOptions()).toEqual([]);
});

test("a chosen model outside the recommendation keeps the full list open", async () => {
  store.set(coachSelectionAtom, {
    connection: "gemini",
    model: "models/gemini-2.5-flash",
    effort: null,
  });
  await render(<Fields />);

  expect(modelInput().value).toBe("Gemini 2.5 Flash");
  // The chosen model is among all models, so there is no way back to the shorter list.
  expect(await options()).toEqual([
    "Gemini HeliumCoach.ModelNote.FreePlan",
    "Gemini 4 HydrogenCoach.ModelNote.OwnDailyLimit",
    "Gemini 3.8 FlashCoach.ModelNote.OwnDailyLimit",
    "Gemini 2.5 Flash",
  ]);
  // Not a recommended model: the provider's default effort stays offered and applies.
  expect(effortInput().value).toBe("Coach.Effort.Default");
});

const HELIUM = "models/gemini-helium";

function switchOffers() {
  return [...host.querySelectorAll("button")]
    .filter((node) => node.textContent?.startsWith("Coach.SwitchModel"))
    .map((node) => node.textContent);
}

test.each(["rateLimited", "requestTooLong"] as const)(
  "after %s, one click moves to the next recommended model and the offer goes",
  async (error) => {
    const failure = <AiModelSwitch error={error} failedModel={HELIUM} />;
    await render(
      <>
        <Fields />
        {failure}
      </>,
    );

    await click(button("Coach.SwitchModel:Gemini 4 Hydrogen")!);
    expect(store.get(coachSelectionAtom)).toEqual({
      connection: "gemini",
      model: "models/gemini-4-hydrogen",
      effort: null,
    });
    expect(modelInput().value).toBe("Gemini 4 Hydrogen");
    expect(switchOffers()).toEqual([]);

    // Shown again after the panel was closed and opened: the failure names its model, so it does
    // not offer to go back to the model that failed.
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(
      <>
        <Fields />
        {failure}
      </>,
    );
    expect(modelInput().value).toBe("Gemini 4 Hydrogen");
    expect(switchOffers()).toEqual([]);
  },
);

test("a failure another model does not lift, or one without its model, offers no switch", async () => {
  await render(
    <>
      <Fields />
      <AiModelSwitch error="keyRejected" failedModel={HELIUM} />
      <AiModelSwitch error="rateLimited" failedModel={undefined} />
      <AiModelSwitch error="rateLimited" failedModel="models/gemini-2.5-flash" />
    </>,
  );
  expect(switchOffers()).toEqual([]);
});

test("only the newest failed answer offers the switch", async () => {
  await render(
    <>
      <Fields />
      <AiAnswerStatus
        state="failed"
        error="modelUnavailable"
        errorText="older"
        failedModel={HELIUM}
      />
      <AiAnswerStatus
        state="failed"
        error="modelUnavailable"
        errorText="newest"
        failedModel={HELIUM}
        newest
      />
    </>,
  );
  expect(switchOffers()).toEqual(["Coach.SwitchModel:Gemini 4 Hydrogen"]);
});

function effortInput() {
  const label = [...host.querySelectorAll("label")].find(
    (node) => node.textContent === "Coach.Effort",
  )!;
  return document.getElementById(label.htmlFor) as HTMLInputElement;
}

test("an effort picked for the recommended model before any model was chosen is kept", async () => {
  await render(<Fields />);
  expect(effortInput().value).toBe("Coach.Effort.Medium");

  const restore = stubScrollIntoView();
  try {
    await click(effortInput());
    const list = document.getElementById(effortInput().getAttribute("aria-controls")!)!;
    await click(
      [...list.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (node) => node.textContent === "Coach.Effort.High",
      )!,
    );
  } finally {
    restore();
  }
  // The model in use is stored with the effort, so the reader keeps it.
  expect(store.get(coachSelectionAtom)).toEqual({
    connection: "gemini",
    model: HELIUM,
    effort: "high",
  });
  expect(effortInput().value).toBe("Coach.Effort.High");
});

async function typeModel(text: string) {
  const restore = stubScrollIntoView();
  try {
    await act(async () => {
      const input = modelInput();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  } finally {
    restore();
  }
}

test("typing searches every model, with no switch entry", async () => {
  await render(<Fields />);
  await options();
  await typeModel("2.5");
  expect(shownOptions()).toEqual(["Gemini 2.5 Flash"]);
  await typeModel("Flash");
  expect(shownOptions()).toEqual([
    "Gemini 3.8 FlashCoach.ModelNote.OwnDailyLimit",
    "Gemini 2.5 Flash",
  ]);
});

test("a provider that lists only recommended models shows them best first, with no switch", async () => {
  mocks.coachModels.mockResolvedValue({
    models: [
      model("models/gemini-3.8-flash", "Gemini 3.8 Flash"),
      model("models/gemini-4-hydrogen", "Gemini 4 Hydrogen"),
      model("models/gemini-helium", "Gemini Helium"),
    ],
    truncated: false,
  });
  await render(<Fields />);
  expect(await options()).toEqual([
    "Gemini HeliumCoach.ModelNote.FreePlan",
    "Gemini 4 HydrogenCoach.ModelNote.OwnDailyLimit",
    "Gemini 3.8 FlashCoach.ModelNote.OwnDailyLimit",
  ]);
});

test("ChatGPT and Gemini start at medium, also in a panel that prefers high", async () => {
  const chatGpt: ConnectionSummary = { ...gemini, handle: "g", kind: "chatGpt", address: null };
  mocks.coachConnections.mockResolvedValue([chatGpt]);
  mocks.coachModels.mockResolvedValue({
    models: [model("gpt-6.2-sol", "GPT-6.2 Sol"), model("gpt-6.3-astra", "GPT-6.3 Astra")],
    truncated: false,
  });
  function HighPanel() {
    const { chosen } = useAiModelSelection({ defaultEffort: "high" });
    return <output>{`${chosen.model?.id} ${chosen.effort}`}</output>;
  }
  await render(<HighPanel />);
  expect(host.querySelector("output")!.textContent).toBe("gpt-6.3-astra medium");

  // A level the user chose still wins.
  await act(async () =>
    store.set(coachSelectionAtom, { connection: "g", model: "gpt-6.3-astra", effort: "high" }),
  );
  expect(host.querySelector("output")!.textContent).toBe("gpt-6.3-astra high");

  localStorage.clear();
  mocks.coachConnections.mockResolvedValue([gemini]);
  mocks.coachModels.mockResolvedValue({ models: MODELS, truncated: false });
  store = createStore();
  await render(<HighPanel />);
  expect(host.querySelector("output")!.textContent).toBe("models/gemini-helium medium");

  // Another provider keeps the panel's preference.
  localStorage.clear();
  mocks.coachConnections.mockResolvedValue([{ ...gemini, kind: "grok", address: null }]);
  mocks.coachModels.mockResolvedValue({
    models: [model("grok-4.6", "Grok 4.6")],
    truncated: false,
  });
  store = createStore();
  await render(<HighPanel />);
  expect(host.querySelector("output")!.textContent).toBe("grok-4.6 high");
});

test("Settings names both default efforts while they differ, and Medium can be stored", async () => {
  mocks.coachConnections.mockResolvedValue([{ ...gemini, kind: "grok", address: null }]);
  mocks.coachModels.mockResolvedValue({
    models: [model("grok-4.6", "Grok 4.6")],
    truncated: false,
  });
  await render(<CoachModelSetting />);
  const effort = () => input("Coach.Effort");
  expect(effort().value).toBe(
    "PersonalCoach.Title: Coach.Effort.High · Assistant.Title: Coach.Effort.Medium",
  );
  const restore = stubScrollIntoView();
  try {
    await click(effort());
    const list = document.getElementById(effort().getAttribute("aria-controls")!)!;
    await click(
      [...list.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (node) => node.textContent === "Coach.Effort.Medium",
      )!,
    );
  } finally {
    restore();
  }
  expect(store.get(coachSelectionAtom)).toEqual({
    connection: "gemini",
    model: "grok-4.6",
    effort: "medium",
  });
  expect(effort().value).toBe("Coach.Effort.Medium");
});

test("Settings shows the plain level where the Coach and the Assistant start alike", async () => {
  await render(<CoachModelSetting />);
  expect(input("Coach.Effort").value).toBe("Coach.Effort.Medium");
});

test("all models shown for one connection does not carry over to the next", async () => {
  const chatGpt: ConnectionSummary = {
    ...gemini,
    handle: "chatgpt",
    kind: "chatGpt",
    label: "ChatGPT",
    address: null,
  };
  mocks.coachConnections.mockResolvedValue([gemini, chatGpt]);
  mocks.coachModels.mockImplementation((handle: string) =>
    Promise.resolve(
      handle === "chatgpt"
        ? {
            models: [model("gpt-5.4", "GPT-5.4"), model("gpt-6.2-sol", "GPT-6.2 Sol")],
            truncated: false,
          }
        : { models: MODELS, truncated: false },
    ),
  );
  store.set(coachSelectionAtom, { connection: "gemini", model: null, effort: null });
  await render(<Fields />);
  await options();
  await click(option("Coach.Models.ShowAll:4"));
  expect(shownOptions()).toHaveLength(5);

  await act(async () =>
    store.set(coachSelectionAtom, { connection: "chatgpt", model: null, effort: null }),
  );
  await act(async () => {});
  expect(modelInput().value).toBe("GPT-6.2 Sol");
  expect(await options()).toEqual([
    "GPT-6.2 SolCoach.ModelNote.Recommended",
    "Coach.Models.ShowAll:2",
  ]);
});
