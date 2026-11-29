import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { moveNotationTypeAtom } from "@/state/atoms";
import type { MoveNotationType } from "@/utils/moveNotation";

const language = vi.hoisted(() => ({ current: "de-DE" }));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { resolvedLanguage: language.current, language: language.current },
  }),
}));

import { useFormatSan } from "./useFormatSan";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Probe() {
  const formatSan = useFormatSan();
  return <span>{["Nf3", "Qxd8+", "e8=Q", "O-O", "exd5"].map(formatSan).join(" ")}</span>;
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(type: MoveNotationType, locale: string) {
  // A fresh root per case: the mocked useTranslation does not subscribe to language changes.
  act(() => root.unmount());
  root = createRoot(host);
  language.current = locale;
  const store = createStore();
  store.set(moveNotationTypeAtom, type);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <Probe />
      </Provider>,
    ),
  );
  return host.textContent;
}

test("letters follow the app language", async () => {
  expect(await render("letters", "de-DE")).toBe("Sf3 Dxd8+ e8=D O-O exd5");
  expect(await render("letters", "fr-FR")).toBe("Cf3 Dxd8+ e8=D O-O exd5");
  expect(await render("letters", "en-US")).toBe("Nf3 Qxd8+ e8=Q O-O exd5");
});

test("english letters ignore the app language", async () => {
  expect(await render("english", "de-DE")).toBe("Nf3 Qxd8+ e8=Q O-O exd5");
});

test("symbols draw figurines", async () => {
  expect(await render("symbols", "de-DE")).toBe("♘f3 ♕xd8+ e8=♕ O-O exd5");
});
