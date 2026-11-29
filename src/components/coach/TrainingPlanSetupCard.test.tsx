import { MantineProvider } from "@mantine/core";
import { atom, createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";

const personalCoachOnTestAtom = atom(false);

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  send: vi.fn(),
  sender: { ready: true, running: false, connectionAccepted: true },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => mocks.navigate,
}));

vi.mock("@/components/panels/coach/AiModelSelection", () => ({
  useAiModelSelection: () => ({}),
}));

vi.mock("@/components/assistant/usePersonalCoachSend", () => ({
  usePersonalCoachSend: () => ({ ...mocks.sender, send: mocks.send }),
}));

vi.mock("@/state/coachAvailability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/coachAvailability")>()),
  personalCoachOnAtom: personalCoachOnTestAtom,
}));

const { TrainingPlanSetupCard } = await import("./TrainingPlanSetupCard");
const { assistantDockModeAtom, assistantPanelOpenAtom } = await import("@/state/coachAvailability");
const { personalDraftAtom } = await import("@/state/personalCoach");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;
const onSuggestionReady = vi.fn();

async function renderCard() {
  await act(async () => {
    root.render(
      <Provider store={store}>
        <MantineProvider>
          <TrainingPlanSetupCard
            dismissing={false}
            dismissError={null}
            onOwnPlan={() => {}}
            onSuggestionReady={onSuggestionReady}
            onNotNow={() => {}}
          />
        </MantineProvider>
      </Provider>,
    );
  });
}

const byTestId = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sender = { ready: true, running: false, connectionAccepted: true };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createStore();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("TrainingPlanSetupCard", () => {
  test("with the personal Coach: three choices, Plan it with the Coach first, no settings hint", async () => {
    store.set(personalCoachOnTestAtom, true);
    await renderCard();

    const buttons = Array.from(host.querySelectorAll("button")).map((b) => b.dataset.testid);
    expect(buttons.slice(0, 3)).toEqual([
      "training-setup-plan-with-coach",
      "training-setup-template",
      "training-setup-own",
    ]);
    expect(byTestId("training-setup-not-now")).not.toBeNull();
    expect(byTestId("training-setup-coach-hint")).toBeNull();
  });

  test("Plan it with the Coach opens the Coach in the side panel and sends the starting question", async () => {
    store.set(personalCoachOnTestAtom, true);
    await renderCard();

    await act(async () => byTestId("training-setup-plan-with-coach")!.click());

    expect(store.get(assistantDockModeAtom)).toBe("coach");
    expect(store.get(assistantPanelOpenAtom)).toBe(true);
    expect(mocks.send).toHaveBeenCalledTimes(1);
    expect(mocks.send).toHaveBeenCalledWith("Coach.Training.Setup.CoachMessage");
    expect(store.get(personalDraftAtom)).toBe("");
  });

  test("when no question can be sent yet, the starting question waits in an empty composer", async () => {
    store.set(personalCoachOnTestAtom, true);
    mocks.sender = { ready: false, running: false, connectionAccepted: false };
    await renderCard();

    await act(async () => byTestId("training-setup-plan-with-coach")!.click());

    expect(mocks.send).not.toHaveBeenCalled();
    expect(store.get(assistantPanelOpenAtom)).toBe(true);
    expect(store.get(personalDraftAtom)).toBe("Coach.Training.Setup.CoachMessage");
  });

  test("a draft the player already typed is never replaced", async () => {
    store.set(personalCoachOnTestAtom, true);
    store.set(personalDraftAtom, "My own words");
    mocks.sender = { ready: false, running: false, connectionAccepted: true };
    await renderCard();

    await act(async () => byTestId("training-setup-plan-with-coach")!.click());

    expect(store.get(personalDraftAtom)).toBe("My own words");
  });

  test("the button is disabled while a Coach turn is running", async () => {
    store.set(personalCoachOnTestAtom, true);
    mocks.sender = { ready: true, running: true, connectionAccepted: true };
    await renderCard();

    const button = byTestId("training-setup-plan-with-coach") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  test("without the personal Coach: no Coach button, template first, one hint line to the AI settings", async () => {
    await renderCard();

    expect(byTestId("training-setup-plan-with-coach")).toBeNull();
    expect(byTestId("training-setup-template")?.getAttribute("data-variant")).toBe("filled");
    expect(byTestId("training-setup-coach-hint")?.textContent).toContain(
      "Coach.Training.Setup.CoachHint",
    );

    await act(async () => byTestId("training-setup-coach-settings")!.click());
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/settings",
      search: { category: "coach" },
    });
  });

  test("the template path asks for hours, then builds the unchanged template", async () => {
    await renderCard();

    await act(async () => byTestId("training-setup-template")!.click());
    expect(host.textContent).toContain("Coach.Training.Setup.TemplateHint");
    const useTemplate = byTestId("training-setup-use-template");
    expect(useTemplate?.textContent).toBe("Coach.Training.Setup.UseTemplate");

    await act(async () => useTemplate!.click());
    expect(onSuggestionReady).toHaveBeenCalledTimes(1);
    expect(onSuggestionReady.mock.calls[0][0].hoursPerWeek).toBe(5);
  });
});
