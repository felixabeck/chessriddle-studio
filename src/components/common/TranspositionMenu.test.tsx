import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import { initializeI18n } from "@/i18n";
import type { TranspositionChoices } from "@/state/transpositionChoices";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { TranspositionMenu } from "./TranspositionMenu";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeAll(() => initializeI18n());
beforeEach(() => {
  installMatchMediaStub();
  installResizeObserverStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const choices: TranspositionChoices = {
  openPath: [1, 0],
  otherOrder: [{ chapter: 3, chapterName: "Italian", path: [0], date: "2024.??.??" }],
  sameMoves: [],
};

async function openMenu(repertoire: boolean) {
  const onOpenPath = vi.fn();
  const onGame = vi.fn();
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <TranspositionMenu
          choices={choices}
          repertoire={repertoire}
          onOpenPath={onOpenPath}
          onGame={onGame}
        >
          <button type="button">marker</button>
        </TranspositionMenu>
      </MantineProvider>,
    ),
  );
  await act(async () => host.querySelector("button")!.click());
  const rows = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  return { onOpenPath, onGame, rows };
}

test("the open game's own line comes first and jumps there, not into a game", async () => {
  const { onOpenPath, onGame, rows } = await openMenu(false);
  expect(rows.map((row) => row.textContent)).toEqual(["Another line in this game", "Italian2024"]);
  await act(async () => rows[0].click());
  expect(onOpenPath).toHaveBeenCalledExactlyOnceWith([1, 0]);
  expect(onGame).not.toHaveBeenCalled();
});

test("in a repertoire the list speaks of chapters", async () => {
  const { onGame, rows } = await openMenu(true);
  expect(rows[0].textContent).toBe("Another line in this chapter");
  await act(async () => rows[1].click());
  expect(onGame).toHaveBeenCalledExactlyOnceWith(choices.otherOrder[0]);
});
