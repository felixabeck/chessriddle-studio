import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { DEFAULT_THEME, MantineProvider, mergeMantineTheme } from "@mantine/core";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { createAppTheme } from "@/styles/theme";
import HexColorInput from "./HexColorInput";
import { SettingLabelContext } from "./SettingsLayout";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

const theme = mergeMantineTheme(DEFAULT_THEME, createAppTheme({ spellCheck: true, fontSize: 100 }));

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
});

async function renderHexColorInput(initialColor = "#ffff00") {
  const onChange = vi.fn<(color: string) => void>();
  function Harness() {
    const [color, setColor] = useState(initialColor);
    return (
      <MantineProvider theme={theme}>
        <SettingLabelContext.Provider value="Last move highlight">
          <HexColorInput
            color={color}
            presets={["#ffff00", "#ff9500", "#0095ff"]}
            onChange={(next) => {
              onChange(next);
              setColor(next);
            }}
          />
        </SettingLabelContext.Provider>
      </MantineProvider>
    );
  }
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Harness />));
  const input = host.querySelector<HTMLInputElement>("input")!;
  return { input, onChange };
}

function typeValue(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("stores ff8800 and #fff on blur while keeping #fff uncommitted during typing", async () => {
  const { input, onChange } = await renderHexColorInput();

  typeValue(input, "ff8800");
  expect(onChange).not.toHaveBeenCalled();
  act(() => {
    input.focus();
    input.blur();
  });
  expect(onChange).toHaveBeenLastCalledWith("#ff8800");
  expect(input.value).toBe("#ff8800");

  onChange.mockClear();
  typeValue(input, "#fff");
  expect(onChange).not.toHaveBeenCalled();
  act(() => {
    input.focus();
    input.blur();
  });
  expect(onChange).toHaveBeenLastCalledWith("#ffffff");
  expect(input.value).toBe("#ffffff");
});

test("commits lenient hex on Enter, leaves invalid text for editing on Enter, and reverts invalid text on blur", async () => {
  const { input, onChange } = await renderHexColorInput();

  typeValue(input, "abc");
  expect(onChange).not.toHaveBeenCalled();
  act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(onChange).toHaveBeenLastCalledWith("#aabbcc");
  expect(input.value).toBe("#aabbcc");

  onChange.mockClear();
  typeValue(input, "#ff95");
  act(() => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  expect(onChange).not.toHaveBeenCalled();
  expect(input.value).toBe("#ff95");

  act(() => {
    input.focus();
    input.blur();
  });
  expect(onChange).not.toHaveBeenCalled();
  expect(input.value).toBe("#aabbcc");
});
