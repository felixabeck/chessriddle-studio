import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { missedEstimate } from "@/tests/trainingFixtures";
import EvaluationBar from "./EvaluationBar";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let host: HTMLDivElement;
let root: Root;
const onChange = vi.fn();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  onChange.mockReset();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
const render = (props: Partial<Parameters<typeof EvaluationBar>[0]> = {}) =>
  act(async () =>
    root.render(
      <EvaluationBar
        value={1}
        orientation="white"
        disabled={false}
        verdict={null}
        onChange={onChange}
        {...props}
      />,
    ),
  );
const slider = () => host.querySelector<HTMLElement>('[role="slider"]')!;
const press = (key: string) =>
  act(async () => {
    slider().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

test.each([
  ["white", [1.1, 0.9, 2, 0, -5, 5]],
  ["black", [0.9, 1.1, 0, 2, 5, -5]],
] as const)("with %s at the bottom, up moves the handle up", async (orientation, expected) => {
  await render({ orientation });
  for (const key of ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]) await press(key);
  expect(onChange.mock.calls.map(([value]) => value)).toEqual(expected);
});

test.each([
  ["white", 2.5],
  ["black", -2.5],
] as const)("a click a quarter down with %s at the bottom means %d", async (orientation, value) => {
  await render({ orientation });
  const bar = slider();
  bar.setPointerCapture = vi.fn();
  bar.getBoundingClientRect = () => ({ top: 100, height: 400 }) as DOMRect;
  await act(async () => {
    bar.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientY: 200 }));
  });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(value);
});

test("dragging follows the pointer only while the bar holds it", async () => {
  await render();
  const bar = slider();
  bar.getBoundingClientRect = () => ({ top: 100, height: 400 }) as DOMRect;
  let held = false;
  bar.hasPointerCapture = () => held;
  const move = () =>
    act(async () => {
      bar.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientY: 500 }));
    });
  await move();
  expect(onChange).not.toHaveBeenCalled();
  held = true;
  await move();
  expect(onChange).toHaveBeenCalledExactlyOnceWith(-5);
});

test("a disabled bar takes no answer", async () => {
  await render({ disabled: true });
  await press("ArrowUp");
  expect(onChange).not.toHaveBeenCalled();
  expect(slider().tabIndex).toBe(-1);
});

test("the answered bar marks the range, the engine and the estimate", async () => {
  await render({ verdict: missedEstimate });
  expect(slider()).toBeNull();
  const top = (name: string) =>
    host.querySelector<HTMLElement>(`[data-evaluation-${name}]`)?.style.top;
  expect([top("range"), top("actual"), top("guess")]).toEqual(["25%", "32%", "54%"]);
  // A shown solution has no estimate.
  await render({ verdict: { ...missedEstimate, guess: null } });
  expect(top("guess")).toBeUndefined();
});
