import { Badge, DEFAULT_THEME, MantineProvider, mergeMantineTheme } from "@mantine/core";
import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { createAppTheme } from "@/styles/theme";
import { SwitchRow } from "./SwitchRow";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const theme = mergeMantineTheme(DEFAULT_THEME, createAppTheme({ spellCheck: true, fontSize: 100 }));

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(() => {
  if (root) act(() => root?.unmount());
  host?.remove();
  window.getSelection()?.removeAllRanges();
  root = undefined;
  host = undefined;
});

async function render(node: ReactNode) {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<MantineProvider theme={theme}>{node}</MantineProvider>));
}

function click(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function byText(text: string) {
  const element = [...host!.querySelectorAll("p, span, button")].find(
    (node) => node.textContent === text,
  );
  if (!element) throw new Error(`text ${text} is not rendered`);
  return element;
}

function row() {
  const element = host!.querySelector<HTMLElement>("[data-testid='row']");
  if (!element) throw new Error("SwitchRow is not rendered");
  return element;
}

function input() {
  return host!.querySelector<HTMLInputElement>("input")!;
}

/** A row over local state, with every optional part filled in, recording each change. */
function Harness({
  disabled,
  initial = false,
  onChange,
}: {
  disabled?: boolean;
  initial?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const [checked, setChecked] = useState(initial);
  return (
    <SwitchRow
      data-testid="row"
      label="Lichess games"
      switchLabel="Use Lichess games"
      description="Games downloaded from your account"
      badges={<Badge size="xs">Automatic</Badge>}
      checked={checked}
      disabled={disabled}
      onChange={(next) => {
        onChange(next);
        setChecked(next);
      }}
    >
      <span data-testid="status">
        Status line <button type="button">Details</button> <a href="#help">Help</a>{" "}
        <span role="button" tabIndex={0}>
          Retry
        </span>
      </span>
    </SwitchRow>
  );
}

test("a click on the label, the description, a badge, a status line or the row flips the switch", async () => {
  const onChange = vi.fn();
  await render(<Harness onChange={onChange} />);

  expect(row().hasAttribute("data-switch-row")).toBe(true);
  click(byText("Lichess games"));
  expect(input().checked).toBe(true);
  click(byText("Games downloaded from your account"));
  click(byText("Automatic"));
  click(host!.querySelector("[data-testid='status']")!);
  click(row());
  expect(onChange.mock.calls).toEqual([[true], [false], [true], [false], [true]]);
});

test("a click on the switch itself flips it exactly once", async () => {
  const onChange = vi.fn();
  await render(<Harness onChange={onChange} />);

  click(input());
  expect(onChange.mock.calls).toEqual([[true]]);
  expect(input().checked).toBe(true);
});

test("a click on the switch's track flips it exactly once", async () => {
  const onChange = vi.fn();
  await render(<Harness onChange={onChange} />);

  // Mantine draws the visible track inside a label for the input; the label's own click
  // flips the switch, so the row must not flip it a second time.
  click(host!.querySelector(".mantine-Switch-track")!);
  expect(onChange.mock.calls).toEqual([[true]]);
  expect(input().checked).toBe(true);
});

test("a click on a button, a link or a role=button inside the row is that element's own action", async () => {
  const onChange = vi.fn();
  await render(<Harness onChange={onChange} />);

  click(byText("Details"));
  click(host!.querySelector("a[href]")!);
  click(host!.querySelector("[role='button']")!);
  expect(onChange).not.toHaveBeenCalled();
  expect(input().checked).toBe(false);
});

test("a text selection in the row does not flip the switch", async () => {
  const onChange = vi.fn();
  await render(<Harness onChange={onChange} />);

  const description = byText("Games downloaded from your account");
  const range = document.createRange();
  range.selectNodeContents(description);
  window.getSelection()!.addRange(range);
  click(description);
  expect(onChange).not.toHaveBeenCalled();
});

test("a disabled row does not react anywhere", async () => {
  const onChange = vi.fn();
  await render(<Harness disabled onChange={onChange} />);

  expect(input().disabled).toBe(true);
  // The switch itself is a disabled input, which the browser keeps inert; the row adds nothing.
  click(byText("Lichess games"));
  click(byText("Games downloaded from your account"));
  click(row());
  expect(onChange).not.toHaveBeenCalled();
  expect(input().checked).toBe(false);
});

test("the switch is the row's only tab stop and keeps its own accessible name", async () => {
  await render(<Harness onChange={vi.fn()} />);

  const switchInput = input();
  expect(switchInput.getAttribute("role")).toBe("switch");
  expect(switchInput.getAttribute("aria-label")).toBe("Use Lichess games");
  // The row itself is not focusable; besides the switch only the row's own actions are.
  expect(row().hasAttribute("tabindex")).toBe(false);
  const focusable = [...row().querySelectorAll("input, button, a[href], [tabindex]")];
  expect(focusable).toEqual([
    byText("Details"),
    host!.querySelector("a[href]"),
    host!.querySelector("[role='button']"),
    switchInput,
  ]);
  // Space on a focused switch is the browser's click on its input: it flips once.
  switchInput.focus();
  expect(document.activeElement).toBe(switchInput);
  click(switchInput);
  expect(switchInput.checked).toBe(true);
});

test("the visible label is the accessible name when no other is given", async () => {
  await render(<SwitchRow label="Review my games" checked={false} onChange={vi.fn()} />);
  expect(input().getAttribute("aria-label")).toBe("Review my games");
});
