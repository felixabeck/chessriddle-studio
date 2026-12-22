import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PersonalSegment } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { MAX_QUESTION_CHARS } from "@/state/coach";
import { AiComposer, questionLength } from "./AiComposer";
import { CoachText, segmentStructure } from "./CoachText";
import { AiRunningTurnView } from "./AiTranscriptFrame";
import { LINE_START_ATTRIBUTE } from "./transcriptPosition";
import { RUNNING_TURN_IDENTITY } from "@/tests/runningTurn";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
    i18n: { language: "en-US" },
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const LINE_START = `<span ${LINE_START_ATTRIBUTE}="true"></span>`;
/** The markup without the empty marks at the line starts, which have their own test. */
const markup = (node: React.ReactNode) =>
  renderToStaticMarkup(<>{node}</>).replaceAll(LINE_START, "");

describe("CoachText structure (step 19, B)", () => {
  const text = "## Plan\n- Tactics *daily*\n* Endgames\n1. Rook endings\n# Not # a heading?";

  test("without structure every mark stays as written", () => {
    expect(markup(<CoachText text={text} />)).toBe(
      "## Plan\n- Tactics <em>daily</em>\n* Endgames\n1. Rook endings\n# Not # a heading?",
    );
  });

  test("at a line start headings turn bold and bullets into a dot, inline", () => {
    expect(markup(<CoachText text={text} structure="lineStart" />)).toBe(
      "<strong>Plan</strong>\n• Tactics <em>daily</em>\n• Endgames\n1. Rook endings\n<strong>Not # a heading?</strong>",
    );
  });

  test("the part being read is marked at its place, across emphasis and marks", () => {
    const spoken = "- Tactics *daily*";
    const start = text.indexOf(spoken) + 2;
    const html = markup(
      <CoachText
        text={text}
        structure="lineStart"
        spoken={{ start, end: start + spoken.length - 2 }}
      />,
    );
    const element = document.createElement("div");
    element.innerHTML = html;
    expect([...element.querySelectorAll("[data-spoken]")].map((mark) => mark.textContent)).toEqual([
      "Tactics ",
      "daily",
    ]);
    // The text itself stays as it was.
    element.querySelectorAll("[data-spoken]").forEach((mark) => mark.replaceWith(mark.textContent));
    expect(element.innerHTML).toBe(markup(<CoachText text={text} structure="lineStart" />));
  });

  test("in mid-line the first line continues as written, later lines are read", () => {
    expect(markup(<CoachText text={" - after a chip\n- next"} structure="midLine" />)).toBe(
      " - after a chip\n• next",
    );
    expect(markup(<CoachText text={"## too\n### Next"} structure="midLine" />)).toBe(
      "## too\n<strong>Next</strong>",
    );
  });

  test("a text segment starts a line only first or after a text that ended one", () => {
    const segments: PersonalSegment[] = [
      { type: "text", text: "Play " },
      { type: "line", san: ["e4"], uci: ["e2e4"], startFen: null },
      { type: "text", text: " now.\n" },
      { type: "text", text: "- Then this" },
    ];
    expect(segments.map((_, index) => segmentStructure(segments, index))).toEqual([
      "lineStart",
      "midLine",
      "midLine",
      "lineStart",
    ]);
  });

  test("every line after a break begins with a mark, structured or not", () => {
    for (const structure of [undefined, "lineStart", "midLine"] as const) {
      expect(
        renderToStaticMarkup(
          <>
            <CoachText text={"a\n\nb"} structure={structure} />
          </>,
        ),
      ).toBe(`a\n${LINE_START}\n${LINE_START}b`);
    }
  });

  test("the running view keeps the texts of earlier rounds above the running one", () => {
    const view = markup(
      <MantineProvider>
        <AiRunningTurnView
          turn={{
            ...RUNNING_TURN_IDENTITY,
            question: "Q",
            earlier: ["I will check."],
            text: "Checked.",
          }}
          activity="…"
          testId="t"
          renderText={(text) => <p>{text}</p>}
        />
      </MantineProvider>,
    );
    expect(view).toMatch(/<p>I will check\.<\/p>.*<p>Checked\.<\/p>/);
  });
});

describe("AiComposer limit (step 19, C)", () => {
  let host: HTMLDivElement;
  let root: Root;
  const onSubmit = vi.fn();

  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    onSubmit.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  async function render(draft: string) {
    await act(async () => {
      root.render(
        <MantineProvider>
          <AiComposer
            draft={draft}
            onDraftChange={() => {}}
            onSubmit={onSubmit}
            onStop={() => {}}
            running={false}
            stopping={false}
            canSend
            placeholder="Ask"
            ariaLabel="Question"
            missingChoice={null}
            controls={null}
          />
        </MantineProvider>,
      );
    });
  }

  const textarea = () => host.querySelector("textarea")!;
  const send = () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const count = () => host.querySelector('[data-testid="ai-composer-count"]');

  test("the length is counted like the native check: trimmed, by character", () => {
    expect(questionLength("  ab  ")).toBe(2);
    expect(questionLength("♔♕")).toBe(2);
    expect(questionLength("😀")).toBe(1);
  });

  test("nothing is cut and below 80 % no counter shows", async () => {
    await render("x".repeat(20_000));
    expect(textarea().hasAttribute("maxlength")).toBe(false);
    expect(textarea().value).toHaveLength(20_000);
    expect(count()).toBeNull();
    expect(send().disabled).toBe(false);
  });

  test("near the limit the counter shows and sending works", async () => {
    await render("x".repeat(MAX_QUESTION_CHARS));
    expect(count()?.textContent).toContain("Coach.Composer.Count");
    expect(host.textContent).not.toContain("Coach.Composer.TooLong");
    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  test("over the limit the button, the form submit and Enter all refuse to send", async () => {
    await render("x".repeat(MAX_QUESTION_CHARS + 5));
    expect(host.textContent).toContain('Coach.Composer.TooLong {"count":5}');
    expect(send().disabled).toBe(true);
    expect(textarea().getAttribute("aria-invalid")).toBe("true");
    await act(async () => {
      textarea().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => {
      host
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
