import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { defaultTree } from "@/utils/treeReducer";
import PositionNameModal, { usePositionNameDialog } from "./PositionNameModal";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const input = () => document.querySelector<HTMLInputElement>("input[data-autofocus]")!;
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent === label,
  )!;

async function type(value: string) {
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("the dialog offers no save for an empty or over-long name and closes on Cancel", async () => {
  const onSave = vi.fn();
  const onClose = vi.fn();
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <PositionNameModal onSave={onSave} onClose={onClose} />
      </MantineProvider>,
    ),
  );
  expect(document.body.textContent).toContain("Notation.Name.Title");
  expect(button("Common.Save").disabled).toBe(true);
  await type("   ");
  expect(button("Common.Save").disabled).toBe(true);
  await act(async () => input().form!.requestSubmit());
  expect(onSave).not.toHaveBeenCalled();

  await type("x".repeat(81));
  expect(document.body.textContent).toContain("Notation.Name.TooLong");
  expect(button("Common.Save").disabled).toBe(true);
  await act(async () => input().form!.requestSubmit());
  expect(onSave).not.toHaveBeenCalled();

  await type("  Caro-Kann \t Advance ");
  expect(button("Common.Save").disabled).toBe(false);
  await act(async () => input().form!.requestSubmit());
  expect(onSave).toHaveBeenCalledWith("Caro-Kann Advance");

  await act(async () => button("Common.Cancel").click());
  expect(onClose).toHaveBeenCalledOnce();
});

test("a rename starts from the current name under its own title", async () => {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <PositionNameModal initialName="Najdorf" onSave={vi.fn()} onClose={vi.fn()} />
      </MantineProvider>,
    ),
  );
  expect(document.body.textContent).toContain("Notation.Name.RenameTitle");
  expect(input().value).toBe("Najdorf");
});

function Harness({ path }: { path: number[] }) {
  const { open, dialog } = usePositionNameDialog();
  return (
    <>
      <button type="button" data-open onClick={() => open(path)} />
      {dialog}
    </>
  );
}

async function renderHarness(store: TreeStore, path: number[]) {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <TreeStateContext.Provider value={store}>
          <Harness path={path} />
        </TreeStateContext.Provider>
      </MantineProvider>,
    ),
  );
  await act(async () => host.querySelector<HTMLButtonElement>("[data-open]")!.click());
}

function twoLines() {
  const store = createTreeStore(undefined, defaultTree());
  store.getState().makeMove({ payload: "e4" });
  store.getState().goToStart();
  store.getState().makeMove({ payload: "d4" });
  store.getState().setPositionName([1], "Queen's pawn");
  return store;
}

test("the naming hook follows the position when its line is promoted meanwhile", async () => {
  const store = twoLines();
  await renderHarness(store, [1]);
  expect(input().value).toBe("Queen's pawn");
  await act(async () => store.getState().promoteVariation([1]));
  expect(store.getState().root.children[0].san).toBe("d4");
  await type("Closed games");
  await act(async () => input().form!.requestSubmit());
  expect(store.getState().root.children[0].positionName).toBe("Closed games");
  expect(store.getState().root.children[1].positionName).toBeUndefined();
});

test("the naming hook writes nothing when the position was deleted or the document replaced", async () => {
  const store = twoLines();
  await renderHarness(store, [1]);
  await act(async () => store.getState().deleteMove([1]));
  await type("Gone");
  await act(async () => input().form!.requestSubmit());
  expect(store.getState().root.children.map((node) => node.positionName)).toEqual([undefined]);

  const replaced = twoLines();
  await renderHarness(replaced, [0]);
  await act(async () => replaced.getState().setState({ ...replaced.getState(), ...defaultTree() }));
  await act(async () => replaced.getState().makeMove({ payload: "e4" }));
  await type("Other document");
  await act(async () => input().form!.requestSubmit());
  expect(replaced.getState().root.children[0].positionName).toBeUndefined();
});
