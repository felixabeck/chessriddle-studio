import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { labelledByText } from "@/tests/accessibleText";
import { installMatchMediaStub } from "@/tests/matchMedia";
import FileInput from "./FileInput";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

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

function show(filename: string | null, placeholder?: string) {
  act(() =>
    root.render(
      <MantineProvider env="test">
        <FileInput
          label="Import file"
          description="Click to select"
          error="Required"
          filename={filename}
          placeholder={placeholder}
          onClick={vi.fn()}
        />
      </MantineProvider>,
    ),
  );
  return host.querySelector("button")!;
}

test("the button is named by its label and the chosen file", () => {
  expect(labelledByText(show(null))).toBe("Import file");
  expect(labelledByText(show("mega.pgn"))).toBe("Import file mega.pgn");
});

test("a placeholder stands in until a file is chosen", () => {
  expect(labelledByText(show(null, "Select"))).toBe("Import file Select");
  expect(labelledByText(show("mega.pgn", "Select"))).toBe("Import file mega.pgn");
});

test("the label still belongs to the button, and description and error describe it", () => {
  const button = show("mega.pgn");
  expect(document.getElementById(host.querySelector("label")!.htmlFor)).toBe(button);
  const described = button
    .getAttribute("aria-describedby")!
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent);
  expect(described).toEqual(expect.arrayContaining(["Click to select", "Required"]));
});
