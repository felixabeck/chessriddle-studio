import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { OpeningFilter } from "@/bindings";
import type { TrainingSession } from "@/state/chessRiddleTraining";
import { defaultTrainingSettings, trainingSettings } from "@/state/chessRiddleTrainingSettings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import type { VisualizationType } from "@/utils/trainingVisualization";
import TrainingVisualizationCard from "./TrainingVisualizationCard";

const mocks = vi.hoisted(() => ({
  next: vi.fn(),
  choose: null as ((opening: unknown) => void) | null,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));
vi.mock("@/state/chessRiddleTraining", () => ({
  chessRiddleTrainingSessions: { next: mocks.next },
}));
vi.mock("./OpeningPicker", () => ({
  default: ({
    disabled,
    onChange,
  }: {
    disabled: boolean;
    onChange: (opening: OpeningFilter | null) => void;
  }) => {
    mocks.choose = onChange as (opening: unknown) => void;
    return <div data-picker data-disabled={disabled} />;
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let root: Root;
let host: HTMLElement;
beforeEach(() => {
  installMatchMediaStub();
  installResizeObserverStub();
  trainingSettings.reset();
  mocks.next.mockReset();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = (type: VisualizationType, state: Partial<TrainingSession>) =>
  act(async () =>
    root.render(
      <MantineProvider env="test">
        <TrainingVisualizationCard
          id="tab"
          type={type}
          state={
            {
              puzzle: null,
              game: null,
              opening: null,
              phase: "solving",
              source: "tactics",
              exercise: null,
              ...state,
            } as TrainingSession
          }
          values={defaultTrainingSettings}
          settingsReady
          voice={null}
        />
      </MantineProvider>,
    ),
  );

test("choosing an opening keeps it and loads another puzzle", async () => {
  await render("openingBlunder", {});
  const opening = { opening: "sicilian-defense", variation: null };
  mocks.next.mockImplementation(() => expect(trainingSettings.get().opening).toEqual(opening));
  await act(async () => mocks.choose!(opening));
  expect(mocks.next).toHaveBeenCalledExactlyOnceWith("tab");
});

test.each([
  ["another mode", "preMoves", {}],
  ["a mistake, which was picked already", "openingBlunder", { source: "mistakes" }],
  ["a training session, which asks for its own", "openingBlunder", { exercise: {} }],
] as const)("%s offers no opening", async (_, type, state) => {
  await render(type, state as unknown as Partial<TrainingSession>);
  expect(host.querySelector("[data-training-visualization]")).not.toBeNull();
  expect(host.querySelector("[data-picker]")).toBeNull();
});

test("no other opening can be chosen while the answer is being checked", async () => {
  const disabled = () => host.querySelector("[data-picker]")!.getAttribute("data-disabled");
  await render("openingBlunder", {});
  expect(disabled()).toBe("false");
  await render("openingBlunder", { phase: "submitting" });
  expect(disabled()).toBe("true");
});
