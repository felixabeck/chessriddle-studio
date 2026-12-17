import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TrainingExplanation } from "@/bindings";
import { moveNotationTypeAtom } from "@/state/atoms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { conversionExplanation, conversionPuzzle } from "@/tests/trainingFixtures";
import TrainingExplanationCard from "./TrainingExplanationCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "de-DE" } }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  installMatchMediaStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function render(
  explanation: TrainingExplanation,
  answer: "own" | "alternative" | "solution",
  onShowMove = vi.fn(),
) {
  const store = createStore();
  store.set(moveNotationTypeAtom, "letters");
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <TrainingExplanationCard
            explanation={explanation}
            decisionFen={conversionPuzzle.decisionFen}
            answer={answer}
            onShowMove={onShowMove}
          />
        </MantineProvider>
      </Provider>,
    ),
  );
  return onShowMove;
}

test("names the move by the answer and shows every move in the reader's letters", async () => {
  const onShowMove = await render(conversionExplanation, "alternative");
  expect(host.textContent).toContain("Training.Explanation.AlternativeSolution");
  const button = host.querySelector("button")!;
  expect(button.textContent).toBe("Sxe5");
  const text = host.querySelector("[role=region]")!;
  expect(text.getAttribute("lang")).toBe("en");
  expect(text.textContent).toContain("After fxe5 Dh5+ g6 Dxe5+ White");
  act(() => button.click());
  expect(onShowMove).toHaveBeenCalledOnce();
  await render(conversionExplanation, "own");
  expect(host.textContent).toContain("Training.Explanation.OwnMove");
  await render(conversionExplanation, "solution");
  expect(host.textContent).toContain("Training.Explanation.OneSolution");
});

test("an evaluation is explained without a move", async () => {
  await render({ ...conversionExplanation, referenceMove: null }, "solution");
  expect(host.querySelector("button")).toBeNull();
  expect(host.textContent).not.toContain("Training.Explanation.OneSolution");
});
