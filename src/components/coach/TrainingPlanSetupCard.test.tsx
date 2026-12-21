import { RUNNING_TURN_IDENTITY } from "@/tests/runningTurn";
import { MantineProvider } from "@mantine/core";
import { atom, createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";

const personalCoachOnTestAtom = atom(false);

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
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

vi.mock("@/state/coachAvailability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/coachAvailability")>()),
  assistantAvailableAtom: personalCoachOnTestAtom,
}));

const { TrainingPlanSetupCard } = await import("./TrainingPlanSetupCard");
const { assistantDockModeAtom, assistantPanelOpenAtom } = await import("@/state/coachAvailability");
const { personalDraftAtom, personalRunningTurnAtom, personalStartRequestAtom } =
  await import("@/state/personalCoach");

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

  test("Plan it with the Coach places a start request for the Coach in the side panel (step 8, R3.3)", async () => {
    store.set(personalCoachOnTestAtom, true);
    store.set(personalDraftAtom, "My own words");
    await renderCard();

    await act(async () => byTestId("training-setup-plan-with-coach")!.click());

    expect(store.get(assistantDockModeAtom)).toBe("coach");
    expect(store.get(assistantPanelOpenAtom)).toBe(true);
    // The start procedure in the dock takes the request: it asks before it replaces a
    // conversation, and it fills only an empty composer when the Coach cannot send yet.
    expect(store.get(personalStartRequestAtom)).toMatchObject({
      kind: "planWithCoach",
      question: "Coach.Training.Setup.CoachMessage",
    });
    expect(store.get(personalDraftAtom)).toBe("My own words");
  });

  test("the button is disabled while a Coach turn is running", async () => {
    store.set(personalCoachOnTestAtom, true);
    store.set(personalRunningTurnAtom, {
      question: "q",
      text: "",
      activity: null,
      stopping: false,
      orphaned: false,
      ...RUNNING_TURN_IDENTITY,
    });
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

  test("the template path asks for hours and a rating, then builds the template for that band", async () => {
    await renderCard();

    await act(async () => byTestId("training-setup-template")!.click());
    expect(host.textContent).toContain("Coach.Training.Setup.TemplateHint");
    const useTemplate = byTestId("training-setup-use-template");
    expect(useTemplate?.textContent).toBe("Coach.Training.Setup.UseTemplate");

    // No band is chosen in advance: the first click asks for one and builds nothing.
    await act(async () => useTemplate!.click());
    expect(onSuggestionReady).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Coach.Training.Setup.RatingError");

    const band = byTestId("training-setup-rating-1000to1500") as HTMLInputElement;
    await act(async () => band.click());
    expect(host.textContent).not.toContain("Coach.Training.Setup.RatingError");

    await act(async () => useTemplate!.click());
    expect(onSuggestionReady).toHaveBeenCalledTimes(1);
    const suggestion = onSuggestionReady.mock.calls[0][0];
    expect(suggestion.hoursPerWeek).toBe(5);
    expect(suggestion.ratingBand).toBe("1000to1500");
    expect(
      suggestion.areas.map((a: { weeklyTargetMinutes: number }) => a.weeklyTargetMinutes),
    ).toEqual([90, 45, 135, 30]);
  });

  test("hours outside 1..40 show the hours error and build nothing, even with a rating", async () => {
    await renderCard();

    await act(async () => byTestId("training-setup-template")!.click());
    await act(async () => (byTestId("training-setup-rating-2000plus") as HTMLInputElement).click());
    const hours = byTestId("training-setup-hours-input") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(hours, "41");
      hours.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => byTestId("training-setup-use-template")!.click());

    expect(onSuggestionReady).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Coach.Training.Setup.HoursError");
    expect(host.textContent).not.toContain("Coach.Training.Setup.RatingError");
  });
});
