import { MantineProvider } from "@mantine/core";
import { createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildHelpTargets, type HelpTargetActions } from "../targets";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { parseGuideBlocks, parseGuideInline, parseInlineCode } from "./guideBody";
import { GuideTopicBody, PlainMarkupBody } from "./GuideTopicBody";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;

const targets = buildHelpTargets((key) => key, { platform: "linux", coachEnabled: true });
const actions: HelpTargetActions = {
  createNewTab: vi.fn(),
  openLibrary: vi.fn(),
  openCoach: vi.fn(),
  openCoachNotebook: vi.fn(),
  openCoachTraining: vi.fn(),
  openEngines: vi.fn(),
  openAccounts: vi.fn(),
  openSettings: vi.fn(),
  openFeedback: vi.fn(),
  store: createStore(),
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("parseGuideBlocks parses ordered lists alongside paragraphs and unordered lists", () => {
  const blocks = parseGuideBlocks(
    [
      "Intro paragraph.",
      "",
      "- Bullet one",
      "- Bullet two",
      "",
      "1. First step",
      "2. Second step",
    ].join("\n"),
  );

  expect(blocks).toEqual([
    { kind: "paragraph", text: "Intro paragraph." },
    { kind: "unordered-list", items: [{ text: "Bullet one" }, { text: "Bullet two" }] },
    {
      kind: "ordered-list",
      items: [
        { text: "First step", number: 1 },
        { text: "Second step", number: 2 },
      ],
    },
  ]);
});

test("parseGuideBlocks puts indented items under the item above them, each keeping its own kind", () => {
  const blocks = parseGuideBlocks(
    [
      "- Parent one",
      "  - Child one",
      "    - Deeper item",
      "  1. Numbered child",
      " - Parent two",
      "\t- Tabbed child",
    ].join("\n"),
  );

  expect(blocks).toEqual([
    {
      kind: "unordered-list",
      items: [
        {
          text: "Parent one",
          children: [
            { kind: "unordered-list", items: [{ text: "Child one" }, { text: "Deeper item" }] },
            { kind: "ordered-list", items: [{ text: "Numbered child", number: 1 }] },
          ],
        },
        {
          text: "Parent two",
          children: [{ kind: "unordered-list", items: [{ text: "Tabbed child" }] }],
        },
      ],
    },
  ]);
});

test("parseGuideBlocks starts a normal list for indented items without an open list", () => {
  expect(parseGuideBlocks("Intro.\n  - One\n  - Two\n - Three")).toEqual([
    { kind: "paragraph", text: "Intro." },
    { kind: "unordered-list", items: [{ text: "One" }, { text: "Two" }, { text: "Three" }] },
  ]);
});

const allTopicFiles = import.meta.glob<string>("../topics/**/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

test("no shipped topic, in any language, shows a list item as a paragraph", () => {
  const blocks = Object.entries(allTopicFiles).flatMap(([path, source]) =>
    parseGuideBlocks(source).map((block) => ({ path, block })),
  );
  const strayItems = blocks.filter(
    ({ block }) => block.kind === "paragraph" && /(^|\s)- /.test(block.text),
  );
  expect(strayItems).toEqual([]);
  const nested = blocks
    .filter(({ block }) => block.kind !== "paragraph" && block.items.some((item) => item.children))
    .map(({ path }) => path);
  const puzzleTopics = Object.keys(allTopicFiles).filter((path) => path.endsWith("/puzzles.md"));
  expect(puzzleTopics.length).toBeGreaterThan(1);
  expect([...new Set(nested)]).toEqual(puzzleTopics);
});

test("parseGuideInline splits inline code spans without stripping inner emphasis markers", () => {
  const segments = parseGuideInline("Press `*` or run `Ctrl+S`.", targets, targets);
  expect(segments).toEqual([
    { kind: "text", text: "Press " },
    { kind: "code", text: "*" },
    { kind: "text", text: " or run " },
    { kind: "code", text: "Ctrl+S" },
    { kind: "text", text: "." },
  ]);
});

test("GuideTopicBody renders ordered lists, inline code, and bold/italic emphasis with no raw syntax left", async () => {
  const body = [
    "Use **bold text** and *italic text*, or press `*` and `Ctrl+S`.",
    "",
    "1. Open **Settings**.",
    "2. Enter `e4` in the field.",
  ].join("\n");

  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <GuideTopicBody
          body={body}
          targets={targets}
          fallbackTargets={targets}
          targetActions={actions}
        />
      </MantineProvider>,
    ),
  );

  const ol = host.querySelector("ol");
  expect(ol).not.toBeNull();
  expect(host.querySelector("ul")).toBeNull();
  const listItems = [...ol!.querySelectorAll("li")];
  expect(listItems.map((li) => li.textContent)).toEqual([
    "Open Settings.",
    "Enter e4 in the field.",
  ]);

  const codes = [...host.querySelectorAll("code")].map((node) => node.textContent);
  expect(codes).toEqual(["*", "Ctrl+S", "e4"]);

  const strongs = [...host.querySelectorAll("strong")].map((node) => node.textContent);
  expect(strongs).toEqual(["bold text", "Settings"]);

  const ems = [...host.querySelectorAll("em")].map((node) => node.textContent);
  expect(ems).toEqual(["italic text"]);

  const renderedText = host.textContent ?? "";
  expect(renderedText).not.toContain("`");
  expect(renderedText).not.toContain("**");
});

test("PlainMarkupBody draws child items inside their parent and keeps written move numbers", async () => {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <PlainMarkupBody
          body={"- Plans\n  - **Attack** the king\n- Endings\n\n12. Nf3 was better\n15. Bd3 too"}
        />
      </MantineProvider>,
    ),
  );

  const outer = host.querySelector("ul")!;
  expect([...outer.children].map((node) => node.tagName)).toEqual(["LI", "LI"]);
  expect(outer.querySelector(":scope > li > ul > li")!.textContent).toBe("Attack the king");
  expect([...host.querySelectorAll<HTMLLIElement>("ol > li")].map((li) => li.value)).toEqual([
    12, 15,
  ]);
});

test("PlainMarkupBody shares block and inline rendering while keeping HTML and Guide link targets as plain text", async () => {
  const body = [
    "Check **forcing moves** and *checks* with `Nf3`, never <script>alert(1)</script> or <b>bold</b>.",
    "",
    "- Look at [[page:coach]] and [[setting:board]] literally.",
    "- Keep pawns on dark squares.",
    "",
    "1. Calculate checks.",
    "2. Calculate captures.",
  ].join("\n");

  expect(parseInlineCode("See [[page:coach]] and `e4`")).toEqual([
    { kind: "text", text: "See [[page:coach]] and " },
    { kind: "code", text: "e4" },
  ]);

  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <PlainMarkupBody body={body} />
      </MantineProvider>,
    ),
  );

  expect(host.querySelector("script")).toBeNull();
  expect(host.querySelector("b")).toBeNull();
  expect(host.querySelector("a")).toBeNull();
  expect(host.querySelector("button")).toBeNull();
  expect([...host.querySelectorAll("strong")].map((n) => n.textContent)).toEqual(["forcing moves"]);
  expect([...host.querySelectorAll("em")].map((n) => n.textContent)).toEqual(["checks"]);
  expect([...host.querySelectorAll("code")].map((n) => n.textContent)).toEqual(["Nf3"]);
  expect(host.querySelectorAll("ul li")).toHaveLength(2);
  expect(host.querySelectorAll("ol li")).toHaveLength(2);
  expect(host.textContent).toContain("<script>alert(1)</script>");
  expect(host.textContent).toContain("<b>bold</b>");
  expect(host.textContent).toContain("[[page:coach]]");
  expect(host.textContent).toContain("[[setting:board]]");
});
