import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PersonalStudioLink } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  showPageTab: vi.fn(async () => {}),
  newTab: vi.fn(),
  navigate: vi.fn(async () => {}),
  openFeedback: vi.fn(),
}));
vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ newTab: mocks.newTab, showPageTab: mocks.showPageTab }),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/components/feedback/openFeedbackContext", () => ({
  useOpenFeedback: () => mocks.openFeedback,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const { PersonalCoachStudioLink } = await import("./PersonalCoachStudioLink");

let host: HTMLDivElement;
let root: Root;

async function mount(link: PersonalStudioLink, onPageOpened?: () => void) {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <PersonalCoachStudioLink link={link} onPageOpened={onPageOpened} />
      </MantineProvider>,
    ),
  );
  return host.querySelector("button");
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  installMatchMediaStub();
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("a link is named as the app names its target now and opens it", async () => {
  const button = await mount({ target: "page:engines", label: "An older name" });
  expect(button!.textContent).toBe("SideBar.Engines");
  await act(async () => button!.click());
  expect(mocks.showPageTab).toHaveBeenCalledWith("engines");
});

test.each([
  ["setting:font-size", 1],
  // The form opens above the Coach.
  ["feedback", 0],
])("following %s reports %i opened pages", async (target, times) => {
  const onPageOpened = vi.fn();
  const button = await mount({ target, label: "" }, onPageOpened);
  await act(async () => button!.click());
  expect(onPageOpened).toHaveBeenCalledTimes(times);
});

test("a link that could not be followed reports no opened page", async () => {
  mocks.newTab.mockImplementationOnce(() => {
    throw new Error("no tab");
  });
  const onPageOpened = vi.fn();
  const button = await mount({ target: "page:new-tab", label: "" }, onPageOpened);
  await act(async () => button!.click());
  expect(mocks.newTab).toHaveBeenCalledOnce();
  expect(onPageOpened).not.toHaveBeenCalled();
});

test("a target this build no longer has stays the word it was", async () => {
  expect(await mount({ target: "setting:gone", label: "Old setting" })).toBeNull();
  expect(host.querySelector("span")!.textContent).toBe("Old setting");
});

test("the feedback form opens with the answer's draft, and empty without one", async () => {
  const draft = { feedbackType: "bug" as const, message: "The board stays empty." };
  const drafted = await mount({ target: "feedback", label: "", draft });
  expect(drafted!.textContent).toBe("Menu.Help.SendFeedback");
  await act(async () => drafted!.click());
  expect(mocks.openFeedback).toHaveBeenLastCalledWith({
    type: "bug",
    message: "The board stays empty.",
  });
  const empty = await mount({ target: "feedback", label: "Feedback" });
  await act(async () => empty!.click());
  expect(mocks.openFeedback).toHaveBeenLastCalledWith(undefined);
});
