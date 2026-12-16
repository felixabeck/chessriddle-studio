import { MantineProvider } from "@mantine/core";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { DrawingColorHint } from "./DrawingColorHint";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
installMatchMediaStub();

let root: Root;

function TestBoard() {
  const boardRef = useRef<HTMLDivElement>(null);
  return (
    <MantineProvider>
      <div ref={boardRef} data-board />
      <input />
      <DrawingColorHint boardRef={boardRef} />
    </MantineProvider>
  );
}

beforeEach(async () => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(<TestBoard />));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

const dot = () => document.querySelector<HTMLElement>("[data-drawing-color-hint]");
const color = () => dot()?.dataset.drawingColorHint;

async function pointer(type: string, init: PointerEventInit = {}) {
  const board = document.querySelector("[data-board]")!;
  await act(async () => {
    board.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: "mouse", ...init }));
  });
}

async function key(type: "keydown" | "keyup", init: KeyboardEventInit, target?: Element) {
  await act(async () => {
    (target ?? document.body).dispatchEvent(new KeyboardEvent(type, { bubbles: true, ...init }));
  });
}

test("a modifier pressed over a resting mouse shows its colour there until it is released", async () => {
  await pointer("pointermove", { clientX: 120, clientY: 80 });
  expect(dot()).toBeNull();
  await key("keydown", { key: "Shift", shiftKey: true });
  expect(color()).toBe("red");
  expect(dot()!.style.left).toBe("120px");
  expect(dot()!.style.top).toBe("80px");
  await key("keydown", { key: "Alt", shiftKey: true, altKey: true });
  expect(color()).toBe("yellow");
  await key("keyup", { key: "Shift", altKey: true });
  expect(color()).toBe("blue");
  await key("keyup", { key: "Alt" });
  expect(dot()).toBeNull();
});

test("the dot follows the mouse and goes when it leaves the board", async () => {
  await pointer("pointermove", { clientX: 10, clientY: 20, ctrlKey: true });
  expect(color()).toBe("orange");
  await pointer("pointermove", { clientX: 30, clientY: 40, ctrlKey: true });
  expect(dot()!.style.left).toBe("30px");
  await pointer("pointerleave", { ctrlKey: true });
  expect(dot()).toBeNull();
  await key("keydown", { key: "Alt", altKey: true });
  expect(dot()).toBeNull();
});

test("the dot hides while a button is pressed and returns on release", async () => {
  await pointer("pointermove", { altKey: true });
  await pointer("pointerdown", { altKey: true, button: 2, buttons: 2 });
  expect(dot()).toBeNull();
  await key("keydown", { key: "Shift", altKey: true, shiftKey: true });
  expect(dot()).toBeNull();
  await pointer("pointerup", { altKey: true, button: 2, buttons: 0 });
  expect(color()).toBe("blue");
});

test("leaving the window clears the dot without a keyup", async () => {
  await pointer("pointermove", { altKey: true });
  expect(color()).toBe("blue");
  await act(async () => window.dispatchEvent(new Event("blur")));
  expect(dot()).toBeNull();
});

test("typing in a text field shows no dot", async () => {
  await pointer("pointermove");
  const field = document.querySelector("input")!;
  await key("keydown", { key: "Shift", shiftKey: true }, field);
  expect(dot()).toBeNull();
  // Releasing one of two held keys leaves a modifier held.
  await key("keyup", { key: "Shift", altKey: true }, field);
  expect(dot()).toBeNull();
});

test("a key in a text field clears a dot shown before the focus moved there", async () => {
  await pointer("pointermove", { shiftKey: true });
  expect(color()).toBe("red");
  await key("keyup", { key: "Tab", shiftKey: true }, document.querySelector("input")!);
  expect(dot()).toBeNull();
});

test("a touch shows no dot", async () => {
  await pointer("pointermove", { pointerType: "touch", shiftKey: true });
  expect(dot()).toBeNull();
});
