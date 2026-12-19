import { MantineProvider, Tabs } from "@mantine/core";
import { Database, Tags } from "lucide-react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { BoardTabList } from "./BoardTabList";

// In call order: the room, the ruler with the roomy spacing, the ruler with the tight spacing.
const widths = vi.hoisted(() => ({ next: [] as number[], call: 0 }));
vi.mock("@/hooks/useMeasuredElementSize", () => ({
  useMeasuredElementSize: () => ({
    ref: { current: null },
    width: widths.next[widths.call++ % 3],
    height: 0,
  }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  installMatchMediaStub();
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderAt(room: number, roomy: number, tight: number, activeTab = "info") {
  widths.next = [room, roomy, tight];
  widths.call = 0;
  await act(async () =>
    root.render(
      <MantineProvider>
        <Tabs value={activeTab}>
          <BoardTabList
            activeTab={activeTab}
            tabs={[
              { value: "database", title: "Database", Icon: Database },
              { value: "info", title: "Info", Icon: Tags },
            ]}
          />
        </Tabs>
      </MantineProvider>,
    ),
  );
  return {
    tight: container.querySelector('[role="tablist"]')!.hasAttribute("data-tight"),
    tabs: Array.from(container.querySelectorAll('[role="tab"]')).map((tab) => ({
      text: tab.textContent,
      name: tab.getAttribute("aria-label"),
      hint: tab.getAttribute("data-tooltip"),
    })),
  };
}

const withText = (text: string) => ({ text, name: null, hint: null });
const iconOnly = (title: string) => ({ text: "", name: title, hint: title });

test("every tab keeps its text while the tabs fit, then they move closer together first", async () => {
  const tabs = [withText("Database"), withText("Info")];
  expect(await renderAt(300, 300, 200)).toEqual({ tight: false, tabs });
  expect(await renderAt(299, 300, 200)).toEqual({ tight: true, tabs });
  expect(await renderAt(200, 300, 200)).toEqual({ tight: true, tabs });
});

test("below that only the active tab keeps its text and the others name themselves", async () => {
  expect(await renderAt(199, 300, 200)).toEqual({
    tight: true,
    tabs: [iconOnly("Database"), withText("Info")],
  });
  expect(await renderAt(199, 300, 200, "database")).toEqual({
    tight: true,
    tabs: [withText("Database"), iconOnly("Info")],
  });
});
