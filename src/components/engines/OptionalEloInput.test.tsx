import { MantineProvider } from "@mantine/core";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { OptionalEloInput } from "./OptionalEloInput";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let stored: number | null | undefined;

function Field({ initial }: { initial?: number | null }) {
  const [elo, setElo] = useState(initial);
  stored = elo;
  return (
    <MantineProvider>
      <OptionalEloInput label="ELO" value={elo} onChange={setElo} />
    </MantineProvider>
  );
}

function input() {
  return host.querySelector("input")!;
}

async function type(text: string) {
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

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

test("a typed Elo is a number and a cleared one is absent, with an empty field", async () => {
  await act(async () => root.render(<Field />));
  expect(input().value).toBe("");
  for (const text of ["3", "35", "350", "3500"]) await type(text);
  expect(stored).toBe(3500);

  await type("");
  expect(stored).toBeUndefined();
  expect(input().value).toBe("");
});

test("a stored null shows an empty field", async () => {
  await act(async () => root.render(<Field initial={null} />));
  expect(input().value).toBe("");
});
