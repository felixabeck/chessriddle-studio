import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import GoModeInput from "./GoModeInput";

const mocks = vi.hoisted(() => ({ select: vi.fn() }));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@mantine/core", () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Input: {
    Description: ({ children }: { children: React.ReactNode }) => (
      <p data-testid="go-help">{children}</p>
    ),
  },
  Stack: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  NumberInput: ({
    value,
    rightSection,
    onChange,
    onBlur,
    "aria-label": ariaLabel,
  }: {
    value: number | string;
    rightSection?: React.ReactNode;
    onChange: (value: number | string) => void;
    onBlur?: () => void;
    "aria-label"?: string;
  }) => (
    <>
      <input
        type="number"
        aria-label={ariaLabel}
        value={value}
        onBlur={onBlur}
        // Mantine reports a cleared field as "", not as a number.
        onChange={(event) =>
          onChange(event.currentTarget.value === "" ? "" : Number(event.currentTarget.value))
        }
      />
      {rightSection}
    </>
  ),
  Select: (props: {
    data: (string | { value: string; label: string })[];
    value: string;
    onChange: (value: string | null) => void;
    allowDeselect?: boolean;
    "aria-label"?: string;
  }) => {
    mocks.select(props);
    return (
      <select
        aria-label={props["aria-label"]}
        value={props.value}
        onChange={(event) => props.onChange(event.currentTarget.value)}
      >
        {props.data.map((option) => {
          const item = typeof option === "string" ? { value: option, label: option } : option;
          return (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          );
        })}
      </select>
    );
  },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

test("typing 100000000 into Nodes keeps the node count", () => {
  const setGoMode = vi.fn();
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Nodes", c: 1_000_000 }} setGoMode={setGoMode} />);
  });
  act(() => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "100000000",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(setGoMode).toHaveBeenCalledExactlyOnceWith({ t: "Nodes", c: 100000000 });
});

test("a fractional Nodes value is stored as an integer", () => {
  const setGoMode = vi.fn();
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Nodes", c: 1_000_000 }} setGoMode={setGoMode} />);
  });
  act(() => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "1.5");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(setGoMode).toHaveBeenCalledExactlyOnceWith({ t: "Nodes", c: 1 });
});

test("a Depth value above 24h in ms is clamped to 86400000", () => {
  const setGoMode = vi.fn();
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Depth", c: 20 }} setGoMode={setGoMode} />);
  });
  act(() => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "86400001",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(setGoMode).toHaveBeenCalledExactlyOnceWith({ t: "Depth", c: 86_400_000 });
});

test("a Time value above 24h is clamped to 86400000", () => {
  const setGoMode = vi.fn();
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Time", c: 500 }} setGoMode={setGoMode} />);
  });
  act(() => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "86400001",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(setGoMode).toHaveBeenCalledExactlyOnceWith({ t: "Time", c: 86_400_000 });
});

test("a Nodes value above u32::MAX is clamped to 4294967295", () => {
  const setGoMode = vi.fn();
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Nodes", c: 1_000_000 }} setGoMode={setGoMode} />);
  });
  act(() => {
    const input = host.querySelector("input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "4294967296",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(setGoMode).toHaveBeenCalledExactlyOnceWith({ t: "Nodes", c: 4294967295 });
});

test.each(["Time", "Depth", "Nodes"] as const)(
  "typing zero into the %s input emits a minimum of one",
  (t) => {
    const setGoMode = vi.fn();
    act(() => {
      root.render(<GoModeInput goMode={{ t, c: 500 }} setGoMode={setGoMode} />);
    });
    act(() => {
      const input = host.querySelector("input")!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "0");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(setGoMode).toHaveBeenCalledExactlyOnceWith({ t, c: 1 });
  },
);

test.each([undefined, 500])("Time switches use the configured default %s", (timeDefault) => {
  const setGoMode = vi.fn();
  act(() => {
    root.render(
      <GoModeInput
        gameMode
        timeDefault={timeDefault}
        goMode={{ t: "Depth", c: 30 }}
        setGoMode={setGoMode}
      />,
    );
  });
  act(() => {
    const select = host.querySelector("select")!;
    select.value = "Time";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(setGoMode).toHaveBeenCalledExactlyOnceWith({ t: "Time", c: timeDefault ?? 8000 });
});

test.each([
  ["Depth", 20],
  ["Nodes", 1000000],
])("%s switches keep their shared default", (type, count) => {
  const goMode = { t: "Time" as const, c: 500 };
  const setGoMode = vi.fn();
  act(() => {
    root.render(<GoModeInput gameMode goMode={goMode} setGoMode={setGoMode} />);
  });
  act(() => {
    const select = host.querySelector("select")!;
    select.value = type;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(setGoMode).toHaveBeenCalledExactlyOnceWith({ t: type, c: count });
  expect(setGoMode.mock.calls[0][0]).not.toBe(goMode);
  expect(goMode).toEqual({ t: "Time", c: 500 });
});

test.each([
  ["Depth", "GoMode.Depth"],
  ["Nodes", "GoMode.Nodes"],
] as const)("%s mode names the limit Select and the value control", (mode, valueName) => {
  act(() => {
    root.render(<GoModeInput goMode={{ t: mode, c: 20 }} setGoMode={vi.fn()} />);
  });
  expect(host.querySelector("select")!.getAttribute("aria-label")).toBe("GoMode.Limit");
  expect(host.querySelector("input")!.getAttribute("aria-label")).toBe(valueName);
});

test("Time mode names the limit Select, the time field, and the unit Select", () => {
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Time", c: 20 }} setGoMode={vi.fn()} />);
  });
  const selects = host.querySelectorAll("select");
  expect(selects[0]!.getAttribute("aria-label")).toBe("GoMode.Limit");
  expect(host.querySelector("input")!.getAttribute("aria-label")).toBe("GoMode.Time");
  expect(selects[1]!.getAttribute("aria-label")).toBe("GoMode.TimeUnit");
});

test("a Time limit is shown in the unit the place asks for, milliseconds otherwise", () => {
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Time", c: 3_000 }} timeUnit="s" setGoMode={vi.fn()} />);
  });
  expect(host.querySelector("input")!.value).toBe("3");
  expect(host.querySelectorAll("select")[1]!.value).toBe("s");

  act(() => root.unmount());
  root = createRoot(host);
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Time", c: 3_000 }} setGoMode={vi.fn()} />);
  });
  expect(host.querySelector("input")!.value).toBe("3000");
});

test.each([true, false])("the type Select cannot be deselected with gameMode %s", (gameMode) => {
  act(() => {
    root.render(
      <GoModeInput gameMode={gameMode} goMode={{ t: "Depth", c: 20 }} setGoMode={vi.fn()} />,
    );
  });
  expect(mocks.select).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ allowDeselect: false }),
  );
  expect(Array.from(host.querySelector("select")!.options, (option) => option.value)).toEqual(
    gameMode ? ["Time", "Depth", "Nodes"] : ["Time", "Depth", "Nodes", "Infinite"],
  );
});

test.each(["Time", "Depth", "Nodes"] as const)(
  "clearing %s stores nothing until a number is typed",
  (t) => {
    const setGoMode = vi.fn();
    act(() => {
      root.render(<GoModeInput goMode={{ t, c: 20 }} setGoMode={setGoMode} />);
    });
    const input = host.querySelector("input")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(setGoMode).not.toHaveBeenCalled();
    // The field holds the cleared draft instead of snapping back to the stored limit.
    expect(input.value).toBe("");
  },
);

test("a cleared Depth shows the stored limit again on blur, and switching mode drops the draft", async () => {
  const setGoMode = vi.fn();
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Depth", c: 20 }} setGoMode={setGoMode} />);
  });
  const field = () => host.querySelector("input")!;
  const clear = () =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), "");
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  clear();
  act(() => {
    field().focus();
    field().blur();
  });
  expect(field().value).toBe("20");

  clear();
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Nodes", c: 1_000_000 }} setGoMode={setGoMode} />);
  });
  expect(field().value).toBe("1000000");
});

test("a cleared Time shows the stored limit again on blur", () => {
  const setGoMode = vi.fn();
  act(() => {
    root.render(
      <GoModeInput goMode={{ t: "Time", c: 3_000 }} timeUnit="s" setGoMode={setGoMode} />,
    );
  });
  const field = host.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(field.value).toBe("");
  act(() => {
    field.focus();
    field.blur();
  });
  expect(field.value).toBe("3");
  expect(setGoMode).not.toHaveBeenCalled();
});

test("the help line reads under the row only when the place supplies one", () => {
  act(() => {
    root.render(<GoModeInput goMode={{ t: "Depth", c: 20 }} setGoMode={vi.fn()} />);
  });
  expect(host.querySelector("[data-testid='go-help']")).toBeNull();
  act(() => {
    root.render(
      <GoModeInput goMode={{ t: "Depth", c: 20 }} setGoMode={vi.fn()} help="Looks 20 ahead." />,
    );
  });
  expect(host.querySelector("[data-testid='go-help']")?.textContent).toBe("Looks 20 ahead.");
});

test("a missing limit shows Time in a game and Infinite elsewhere", () => {
  act(() => {
    root.render(<GoModeInput gameMode goMode={null} setGoMode={vi.fn()} />);
  });
  expect(host.querySelector("select")?.value).toBe("Time");
  act(() => {
    root.render(<GoModeInput goMode={null} setGoMode={vi.fn()} />);
  });
  expect(host.querySelector("select")?.value).toBe("Infinite");
});

test.each([
  { gameMode: true, timeLabel: "GoMode.ThinkingTime" },
  { gameMode: false, timeLabel: "GoMode.Time" },
])(
  "a time limit reads $timeLabel when gameMode is $gameMode, in the list and on its field",
  ({ gameMode, timeLabel }) => {
    act(() => {
      root.render(
        <GoModeInput gameMode={gameMode} goMode={{ t: "Time", c: 3_000 }} setGoMode={vi.fn()} />,
      );
    });
    const labels = Array.from(host.querySelector("select")!.options, (option) => option.text);
    expect(labels[0]).toBe(timeLabel);
    expect(labels.slice(1, 3)).toEqual(["GoMode.Depth", "GoMode.Nodes"]);
    expect(host.querySelector(`input[aria-label="${timeLabel}"]`)).not.toBeNull();
  },
);
