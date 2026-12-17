import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  boardBorderAtom,
  boardBorderColorAtom,
  boardWoodTextureAtom,
  showCoordinatesAtom,
} from "@/state/atoms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import BoardSurround from "./BoardSurround";

vi.mock("@/platform/native", () => ({ warn: vi.fn() }));
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub({ matches: () => false, media: (query) => query });

let root: Root;
let host: HTMLDivElement;
let store: ReturnType<typeof createStore>;

beforeEach(() => {
  localStorage.clear();
  store = createStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function render(orientation: "white" | "black" = "white") {
  act(() =>
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <BoardSurround orientation={orientation} />
        </Provider>
      </MantineProvider>,
    ),
  );
  return host.querySelector<HTMLElement>("[data-board-surround]");
}

const labels = (name: string) =>
  [...host.querySelectorAll(`[data-outside-${name}] > span`)].map((label) => label.textContent);

test.each(["no", "edge", "all"] as const)("draws nothing for %s without a border", (mode) => {
  store.set(showCoordinatesAtom, mode);
  expect(render()).toBeNull();
});

test("outside coordinates need no border and follow the orientation", () => {
  store.set(showCoordinatesAtom, "outside");
  const surround = render()!;
  expect(surround.dataset.boardSurround).toBe("coordinates");
  expect(surround.style.backgroundColor).toBe("");
  expect(labels("files").join("")).toBe("abcdefgh");
  expect(labels("ranks").join("")).toBe("87654321");
  render("black");
  expect(labels("files").join("")).toBe("hgfedcba");
  expect(labels("ranks").join("")).toBe("12345678");
});

test("a border alone shows no coordinates and follows the wood texture", () => {
  store.set(boardBorderAtom, true);
  store.set(boardWoodTextureAtom, true);
  const surround = render()!;
  expect(surround.dataset.boardSurround).toBe("border");
  expect(surround.style.backgroundImage).toContain("wood4-square.png");
  expect(labels("files")).toEqual([]);
  act(() => store.set(boardWoodTextureAtom, false));
  expect(surround.style.backgroundImage).toBe("");
});

test.each([
  ["#5d4037", "white"],
  ["#f0e0c0", "black"],
])("labels in a %s border are %s", (color, text) => {
  store.set(boardBorderAtom, true);
  store.set(boardBorderColorAtom, color);
  store.set(showCoordinatesAtom, "outside");
  expect(render()!.style.color).toBe(`var(--mantine-color-${text})`);
});
