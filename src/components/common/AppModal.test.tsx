import { MantineProvider, Popover } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, onTestFinished, vi } from "vitest";
import { installRealmBridge } from "@/secondWindow/realm";
import SecondWindowScope from "@/secondWindow/SecondWindowScope";
import { secondWindowViewAtom } from "@/state/secondWindow";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { dispatchEscape } from "@/tests/keyboard";
import { openSecondDocument } from "@/tests/secondDocument";
import AppModal from "./AppModal";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (value: string) => value }) }));

// As the app does at its start: keys pressed in a second window reach the main window's listeners.
installRealmBridge();

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  installMatchMediaStub();
  installResizeObserverStub();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

test("pending work hides the close button regardless of the caller default", async () => {
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened pending onClose={vi.fn()} title="Pending" />
      </MantineProvider>,
    );
  });

  expect(host.querySelector('button[aria-label="Common.Close"]')).toBeNull();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={vi.fn()} title="Ready" />
      </MantineProvider>,
    );
  });
  expect(host.querySelector('button[aria-label="Common.Close"]')).not.toBeNull();
});

test("pending work refuses Escape and outside-click dismissal", async () => {
  const onClose = vi.fn();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened pending onClose={onClose} title="Pending">
          <button type="button">Inside</button>
        </AppModal>
      </MantineProvider>,
    );
  });

  const pendingOverlay = host.querySelector<HTMLElement>(".mantine-Modal-overlay");
  expect(pendingOverlay).not.toBeNull();
  await act(async () => {
    pendingOverlay?.click();
  });
  dispatchEscape(host.querySelector("button") ?? document.body);
  expect(onClose).not.toHaveBeenCalled();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={onClose} title="Ready">
          <button type="button">Inside</button>
        </AppModal>
      </MantineProvider>,
    );
  });

  const readyOverlay = host.querySelector<HTMLElement>(".mantine-Modal-overlay");
  await act(async () => {
    readyOverlay?.click();
  });
  expect(onClose).toHaveBeenCalledTimes(1);

  dispatchEscape(host.querySelector("button") ?? document.body);
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("plain Escape closes while defaultPrevented, stopped, composing, and marked targets do not", async () => {
  const onClose = vi.fn();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={onClose} title="Dialog">
          <button
            type="button"
            data-testid="prevent"
            onKeyDown={(event) => {
              event.preventDefault();
            }}
          >
            Prevent
          </button>
          <button
            type="button"
            data-testid="stop"
            onKeyDown={(event) => {
              event.stopPropagation();
            }}
          >
            Stop
          </button>
          <input data-testid="marked" data-mantine-stop-propagation="true" />
          <button type="button" data-testid="plain">
            Plain
          </button>
        </AppModal>
      </MantineProvider>,
    );
  });

  const preventBtn = host.querySelector<HTMLButtonElement>('[data-testid="prevent"]')!;
  const stopBtn = host.querySelector<HTMLButtonElement>('[data-testid="stop"]')!;
  const markedInput = host.querySelector<HTMLInputElement>('[data-testid="marked"]')!;
  const plainBtn = host.querySelector<HTMLButtonElement>('[data-testid="plain"]')!;

  dispatchEscape(preventBtn);
  dispatchEscape(stopBtn);
  dispatchEscape(markedInput);
  dispatchEscape(plainBtn, { isComposing: true });
  dispatchEscape(plainBtn, { keyCode: 229 });
  expect(onClose).not.toHaveBeenCalled();

  dispatchEscape(plainBtn);
  expect(onClose).toHaveBeenCalledTimes(1);
});

type ListState = "shown" | "hidden" | "missing";

/** A field with an open list; as after a real key press, the marker is gone before the bubble phase. */
function FieldWithList({ list }: { list: ListState }) {
  return (
    <>
      <input
        aria-controls="list"
        data-mantine-stop-propagation="true"
        onKeyDown={(event) => event.currentTarget.removeAttribute("data-mantine-stop-propagation")}
      />
      {list !== "missing" && (
        <div
          id="list"
          ref={(element) => {
            if (element) {
              const rects = list === "shown" ? [new DOMRect(0, 0, 100, 20)] : [];
              element.getClientRects = () => rects as unknown as DOMRectList;
            }
          }}
        />
      )}
    </>
  );
}

test.each<{ list: ListState; closedAfter: number[] }>([
  { list: "shown", closedAfter: [0, 1] },
  { list: "hidden", closedAfter: [1, 2] },
  { list: "missing", closedAfter: [1, 2] },
])(
  "only a list on screen keeps the Escape from the dialog: $list",
  async ({ list, closedAfter }) => {
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <AppModal opened onClose={onClose} title="Dialog">
            <FieldWithList list={list} />
          </AppModal>
        </MantineProvider>,
      );
    });

    const field = host.querySelector("input")!;
    for (const calls of closedAfter) {
      dispatchEscape(field);
      expect(onClose).toHaveBeenCalledTimes(calls);
    }
  },
);

test("a closed dialog leaves no keydown listener on the window", async () => {
  const add = vi.spyOn(window, "addEventListener");
  const remove = vi.spyOn(window, "removeEventListener");
  onTestFinished(() => {
    add.mockRestore();
    remove.mockRestore();
  });
  const keydownCalls = (calls: typeof add.mock.calls) =>
    calls.filter(([type]) => type === "keydown");
  const render = (opened: boolean) =>
    act(async () => {
      root.render(
        <MantineProvider env="test">
          <AppModal opened={opened} onClose={vi.fn()} title="Dialog" />
        </MantineProvider>,
      );
    });

  await render(false);
  add.mockClear();
  remove.mockClear();
  await render(true);
  const added = keydownCalls(add.mock.calls);
  expect(added.length).toBeGreaterThanOrEqual(2);
  await render(false);
  expect(keydownCalls(remove.mock.calls)).toEqual(expect.arrayContaining(added));
});

test("non-Escape keydown on window or body does not call onClose", async () => {
  const onClose = vi.fn();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={onClose} title="Dialog">
          <div>Body</div>
        </AppModal>
      </MantineProvider>,
    );
  });

  dispatchEscape(window, { key: "Enter" });
  dispatchEscape(document.body, { key: "Enter" });
  expect(onClose).not.toHaveBeenCalled();
});

test("a mounted dialog with opened={false} does not call onClose on Escape", async () => {
  const onClose = vi.fn();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened={false} onClose={onClose} title="Closed">
          <div>Body</div>
        </AppModal>
      </MantineProvider>,
    );
  });

  dispatchEscape(document.body);
  expect(onClose).not.toHaveBeenCalled();
});

test("updates and cleans up the window Escape listener across onClose and unmount", async () => {
  const firstClose = vi.fn();
  const secondClose = vi.fn();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={firstClose} title="Dialog">
          <button type="button">Action</button>
        </AppModal>
      </MantineProvider>,
    );
  });

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={secondClose} title="Dialog">
          <button type="button">Action</button>
        </AppModal>
      </MantineProvider>,
    );
  });

  dispatchEscape(host.querySelector("button") ?? document.body);
  expect(firstClose).not.toHaveBeenCalled();
  expect(secondClose).toHaveBeenCalledTimes(1);

  await act(async () => {
    root.unmount();
  });
  dispatchEscape(document.body);
  expect(secondClose).toHaveBeenCalledTimes(1);
});

test("nested open modals close one at a time on Escape, topmost first", async () => {
  const outerClose = vi.fn();
  const innerClose = vi.fn();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={outerClose} title="Outer">
          <AppModal opened onClose={innerClose} title="Inner">
            <div>Inner body</div>
          </AppModal>
        </AppModal>
      </MantineProvider>,
    );
  });

  const firstEvent = dispatchEscape(document.body);
  expect(firstEvent.defaultPrevented).toBe(true);
  expect(innerClose).toHaveBeenCalledTimes(1);
  expect(outerClose).not.toHaveBeenCalled();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={outerClose} title="Outer">
          <div>Outer body</div>
        </AppModal>
      </MantineProvider>,
    );
  });

  const secondEvent = dispatchEscape(document.body);
  expect(secondEvent.defaultPrevented).toBe(true);
  expect(outerClose).toHaveBeenCalledTimes(1);
});

test("pending modal on top of an open modal blocks Escape from dismissing the modal underneath", async () => {
  const underClose = vi.fn();
  const topClose = vi.fn();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={underClose} title="Under">
          <div>Under</div>
        </AppModal>
        <AppModal opened={false} pending onClose={topClose} title="Top">
          <div>Top</div>
        </AppModal>
      </MantineProvider>,
    );
  });

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={underClose} title="Under">
          <div>Under</div>
        </AppModal>
        <AppModal opened pending onClose={topClose} title="Top">
          <div>Top</div>
        </AppModal>
      </MantineProvider>,
    );
  });

  const event = dispatchEscape(document.body);
  expect(event.defaultPrevented).toBe(true);
  expect(topClose).not.toHaveBeenCalled();
  expect(underClose).not.toHaveBeenCalled();
});

test("a root-level modal opened after a nested pair closes before the nested pair on Escape", async () => {
  const outerClose = vi.fn();
  const innerClose = vi.fn();
  const rootClose = vi.fn();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={outerClose} title="Outer">
          <AppModal opened onClose={innerClose} title="Inner">
            <div>Inner</div>
          </AppModal>
        </AppModal>
        <AppModal opened={false} onClose={rootClose} title="Root">
          <div>Root</div>
        </AppModal>
      </MantineProvider>,
    );
  });

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={outerClose} title="Outer">
          <AppModal opened onClose={innerClose} title="Inner">
            <div>Inner</div>
          </AppModal>
        </AppModal>
        <AppModal opened onClose={rootClose} title="Root">
          <div>Root</div>
        </AppModal>
      </MantineProvider>,
    );
  });

  dispatchEscape(document.body);
  expect(rootClose).toHaveBeenCalledTimes(1);
  expect(innerClose).not.toHaveBeenCalled();
  expect(outerClose).not.toHaveBeenCalled();
});

test("two sibling modals opened in sequence close the later one first on Escape", async () => {
  const firstClose = vi.fn();
  const secondClose = vi.fn();

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={firstClose} title="First">
          <div>First</div>
        </AppModal>
        <AppModal opened={false} onClose={secondClose} title="Second">
          <div>Second</div>
        </AppModal>
      </MantineProvider>,
    );
  });

  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <AppModal opened onClose={firstClose} title="First">
          <div>First</div>
        </AppModal>
        <AppModal opened onClose={secondClose} title="Second">
          <div>Second</div>
        </AppModal>
      </MantineProvider>,
    );
  });

  dispatchEscape(document.body);
  expect(secondClose).toHaveBeenCalledTimes(1);
  expect(firstClose).not.toHaveBeenCalled();
});

test("re-opening a mounted modal after another modal opens puts it on top for Escape", async () => {
  const xClose = vi.fn();
  const yClose = vi.fn();

  const renderPair = async (xOpened: boolean, yOpened: boolean) => {
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <AppModal opened={xOpened} onClose={xClose} title="Modal X">
            <div>X</div>
          </AppModal>
          <AppModal opened={yOpened} onClose={yClose} title="Modal Y">
            <div>Y</div>
          </AppModal>
        </MantineProvider>,
      );
    });
  };

  // X opens, closes, Y opens, then X re-opens while Y stays open -> X is now topmost.
  await renderPair(true, false);
  await renderPair(false, false);
  await renderPair(false, true);
  await renderPair(true, true);

  dispatchEscape(document.body);
  expect(xClose).toHaveBeenCalledTimes(1);
  expect(yClose).not.toHaveBeenCalled();
});

function openSecondWindow() {
  const { page, view, close: detach } = openSecondDocument();
  onTestFinished(detach);
  const focus = vi.spyOn(page, "hasFocus").mockReturnValue(true);
  const portalRoot = page.body.appendChild(page.createElement("div"));
  const store = createStore();
  store.set(secondWindowViewAtom, {
    window: view,
    root: page.createElement("div"),
    portalRoot,
    slot: () => page.createElement("div"),
  });
  return {
    page,
    store,
    setFocused: (focused: boolean) => focus.mockReturnValue(focused),
    close: () => act(async () => store.set(secondWindowViewAtom, null)),
  };
}

const dialogsIn = (page: Document) => page.querySelectorAll('[aria-modal="true"]').length;

/** Mantine draws in place of a portal under `env="test"`, so these tests use the real one. */
function renderWithStore(
  store: ReturnType<typeof createStore>,
  content: React.ReactNode,
): Promise<void> {
  return act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider>{content}</MantineProvider>
      </Provider>,
    ),
  );
}

function NoteDialog({ opened, onClose = vi.fn() }: { opened: boolean; onClose?: () => void }) {
  const [text, setText] = useState("");
  return (
    <AppModal opened={opened} onClose={onClose} title="Note" transitionProps={{ duration: 0 }}>
      <input value={text} onChange={(event) => setText(event.currentTarget.value)} />
      <Popover opened transitionProps={{ duration: 0 }}>
        <Popover.Target>
          <button type="button">List</button>
        </Popover.Target>
        <Popover.Dropdown>
          <span data-list="" />
        </Popover.Dropdown>
      </Popover>
    </AppModal>
  );
}

test("each opening goes to the window the player works in and stays there until it closes", async () => {
  const second = openSecondWindow();
  await renderWithStore(second.store, <NoteDialog opened={false} />);
  await renderWithStore(second.store, <NoteDialog opened />);
  expect([dialogsIn(document), dialogsIn(second.page)]).toEqual([0, 1]);
  expect(second.page.querySelectorAll("[data-list]")).toHaveLength(1);
  second.setFocused(false);
  await renderWithStore(second.store, <NoteDialog opened />);
  expect([dialogsIn(document), dialogsIn(second.page)]).toEqual([0, 1]);

  await renderWithStore(second.store, <NoteDialog opened={false} />);
  await renderWithStore(second.store, <NoteDialog opened />);
  expect([dialogsIn(document), dialogsIn(second.page)]).toEqual([1, 0]);
  expect(document.querySelectorAll("[data-list]")).toHaveLength(1);

  second.setFocused(true);
  await renderWithStore(second.store, <NoteDialog opened={false} />);
  await renderWithStore(second.store, <NoteDialog opened />);
  expect([dialogsIn(document), dialogsIn(second.page)]).toEqual([0, 1]);
});

test("a dialog mounted open goes to the window the player works in", async () => {
  const second = openSecondWindow();
  await renderWithStore(second.store, <NoteDialog opened />);
  expect([dialogsIn(document), dialogsIn(second.page)]).toEqual([0, 1]);
});

test.each([true, false])(
  "a dialog of a panel in the second window opens there, focused: %s",
  async (focused) => {
    const second = openSecondWindow();
    second.setFocused(focused);
    await renderWithStore(
      second.store,
      <SecondWindowScope>
        <NoteDialog opened />
      </SecondWindowScope>,
    );
    expect([dialogsIn(document), dialogsIn(second.page)]).toEqual([0, 1]);
  },
);

test("the second window closes: its open dialog comes back with the typed text", async () => {
  const second = openSecondWindow();
  await renderWithStore(second.store, <NoteDialog opened />);
  const field = second.page.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field) as HTMLInputElement,
      "value",
    )!.set!.call(field, "good plan");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await second.close();
  expect(dialogsIn(document)).toBe(1);
  expect(document.querySelector<HTMLInputElement>('[aria-modal="true"] input')!.value).toBe(
    "good plan",
  );
});

test("Escape closes the dialog of the window it is pressed in, not the one opened last", async () => {
  const second = openSecondWindow();
  const closeSecond = vi.fn();
  const closeMain = vi.fn();
  const dialogs = (mainOpened: boolean) => (
    <>
      <NoteDialog opened onClose={closeSecond} />
      <NoteDialog opened={mainOpened} onClose={closeMain} />
    </>
  );
  await renderWithStore(second.store, dialogs(false));
  second.setFocused(false);
  await renderWithStore(second.store, dialogs(true));
  expect([dialogsIn(document), dialogsIn(second.page)]).toEqual([1, 1]);

  dispatchEscape(second.page.body);
  expect([closeSecond.mock.calls.length, closeMain.mock.calls.length]).toEqual([1, 0]);
  dispatchEscape(document.body);
  expect([closeSecond.mock.calls.length, closeMain.mock.calls.length]).toEqual([1, 1]);

  // A window without a dialog of its own: the key goes to the other window's.
  await renderWithStore(second.store, dialogs(false));
  dispatchEscape(document.body);
  expect([closeSecond.mock.calls.length, closeMain.mock.calls.length]).toEqual([2, 1]);
});
