import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { moveNotationTypeAtom } from "@/state/atoms";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { MoveNotationType } from "@/utils/moveNotation";
import { defaultTree } from "@/utils/treeReducer";
import MoveInput from "./MoveInput";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const language = vi.hoisted(() => ({ current: "fr-FR" }));
vi.mock("react-i18next", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-i18next")>()),
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en", resolvedLanguage: language.current },
  }),
}));

const KING_OR_ROOK = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";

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

async function type(text: string, notation: MoveNotationType) {
  const onMove = vi.fn(() => true);
  const store = createStore();
  store.set(moveNotationTypeAtom, notation);
  const node = defaultTree(KING_OR_ROOK).root;
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider>
          <MoveInput currentNode={node} onMove={onMove} />
        </MantineProvider>
      </Provider>,
    ),
  );
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  return { input, onMove };
}

test("the field reads the app language's letters under the notation setting", async () => {
  language.current = "fr-FR";
  const { input, onMove } = await type("Rf1", "letters");
  expect(onMove).toHaveBeenCalledExactlyOnceWith({ from: 6, to: 5 });
  expect(input.value).toBe("");
});

test("English notation keeps the English rook in a French app", async () => {
  language.current = "fr-FR";
  const { onMove } = await type("Rf1", "english");
  expect(onMove).toHaveBeenCalledExactlyOnceWith({ from: 0, to: 5 });
});

test("with figurines a letter for two pieces plays nothing and asks for the squares", async () => {
  language.current = "fr-FR";
  const { input, onMove } = await type("Rf1", "symbols");
  expect(onMove).not.toHaveBeenCalled();
  expect(input.value).toBe("Rf1");
  expect(host.textContent).toContain("MoveInput.AmbiguousMove");
});

test("the same letter in German names only the English rook", async () => {
  language.current = "de-DE";
  const { onMove } = await type("Rf1", "symbols");
  expect(onMove).toHaveBeenCalledExactlyOnceWith({ from: 0, to: 5 });
});
