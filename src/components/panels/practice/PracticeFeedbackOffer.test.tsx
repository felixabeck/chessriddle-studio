import { MantineProvider } from "@mantine/core";
import { createStore, Provider, type PrimitiveAtom } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { practiceCoachFeedbackAlwaysAtom } from "@/state/atoms";
import { createTreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { PracticeFeedbackOffer } from "./PracticeFeedbackOffer";

const coachOn = vi.hoisted(() => ({ atom: null as unknown }));
vi.mock("@/state/coachAvailability", async (importOriginal) => {
  const { atom } = await import("jotai");
  coachOn.atom = atom(false);
  return { ...(await importOriginal<object>()), personalCoachOnAtom: coachOn.atom };
});
const feedback = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@/utils/coach/practiceFeedback", () => ({
  requestBoardPracticeFeedback: feedback.request,
}));
vi.mock("@/state/tabScope", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOwnerTab: () => [{ value: "tab-1" }, () => true],
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  installMatchMediaStub();
  localStorage.clear();
  feedback.request.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function mount(personalCoachOn: boolean) {
  const atoms = createStore();
  atoms.set(coachOn.atom as PrimitiveAtom<boolean>, personalCoachOn);
  const tree = createTreeStore();
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={atoms}>
          <TreeStateContext.Provider value={tree}>
            <PracticeFeedbackOffer sessionId="session-9" />
          </TreeStateContext.Provider>
        </Provider>
      </MantineProvider>,
    ),
  );
  return { atoms, tree };
}

test("without the personal Coach the offer is not shown", async () => {
  await mount(false);
  expect(host.querySelector("[data-practice-coach-feedback]")).toBeNull();
});

test("the button sends the finished session to the board's Coach", async () => {
  const { atoms, tree } = await mount(true);
  const button = [...host.querySelectorAll("button")].find(
    (node) => node.textContent === "Board.Practice.CoachFeedback",
  );
  await act(async () => button!.click());
  expect(feedback.request).toHaveBeenCalledExactlyOnceWith(atoms, "tab-1", "session-9", {
    documentId: tree.getState().documentId,
    fen: tree.getState().currentNode().fen,
  });
});

test("the checkbox turns the always setting on and off", async () => {
  const { atoms } = await mount(true);
  const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(checkbox.checked).toBe(false);
  await act(async () => checkbox.click());
  expect(atoms.get(practiceCoachFeedbackAlwaysAtom)).toBe(true);
  expect(localStorage.getItem("practice-coach-feedback-always")).toBe("true");
  await act(async () => checkbox.click());
  expect(atoms.get(practiceCoachFeedbackAlwaysAtom)).toBe(false);
});
