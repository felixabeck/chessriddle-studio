import { MantineProvider } from "@mantine/core";
import { createStore, Provider, useAtomValue } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FeedbackOutcome } from "@/bindings";
import { type FeedbackDraft, OpenFeedbackContext } from "@/components/feedback/openFeedbackContext";
import { type PersonalAnswerMessage, personalConversationAtom } from "@/state/personalCoach";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({ submitFeedback: vi.fn(), notify: vi.fn() }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/platform/tauri", () => ({ tauri: mocks }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const { PersonalFeedbackCard } = await import("./PersonalFeedbackCard");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const MESSAGE = "Suggested by the Coach\n\nThe board stays empty.\n\nAdded by Studio:\nAI model: m";
// The native side takes a UUID only, as the id of an answer is one.
const ANSWER_ID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const ANSWER: PersonalAnswerMessage = {
  id: ANSWER_ID,
  role: "assistant",
  text: "",
  state: "completed",
  feedback: { feedbackType: "bug", text: "The board stays empty.", message: MESSAGE },
};

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;
const openFeedback = vi.fn<(draft?: FeedbackDraft) => void>();

function Shown() {
  const answer = useAtomValue(personalConversationAtom).messages[0] as PersonalAnswerMessage;
  return (
    <PersonalFeedbackCard feedback={answer.feedback!} conversationId="c1" messageId={answer.id} />
  );
}

const stored = () =>
  (store.get(personalConversationAtom).messages[0] as PersonalAnswerMessage).feedback!.answer;
const button = (name: string) =>
  [...host.querySelectorAll("button")].find((one) => one.textContent === name)!;
const click = (name: string) => act(async () => button(`PersonalCoach.Feedback.${name}`).click());
const alert = () => host.querySelector('[role="alert"]')?.textContent;

beforeEach(async () => {
  vi.clearAllMocks();
  store = createStore();
  store.set(personalConversationAtom, { id: "c1", messages: [ANSWER] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <MantineProvider env="test">
          <OpenFeedbackContext value={openFeedback}>
            <Shown />
          </OpenFeedbackContext>
        </MantineProvider>
      </Provider>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("one click sends exactly the stored message once, and the card says so", async () => {
  let arrive!: (outcome: FeedbackOutcome) => void;
  mocks.submitFeedback.mockReturnValue(new Promise((resolve) => (arrive = resolve)));
  await act(async () => {
    button("PersonalCoach.Feedback.Send").click();
    button("PersonalCoach.Feedback.Send").click();
  });
  expect(mocks.submitFeedback).toHaveBeenCalledExactlyOnceWith(
    "bug",
    MESSAGE,
    null,
    ANSWER_ID,
    null,
  );
  // While it is on its way it can be neither changed nor declined.
  expect(button("PersonalCoach.Feedback.Edit").disabled).toBe(true);
  expect(button("PersonalCoach.Feedback.Decline").disabled).toBe(true);
  expect(stored()).toBeUndefined();
  await act(async () => arrive("sent"));
  expect(stored()).toBe("sent");
  expect(mocks.notify).not.toHaveBeenCalled();
  expect(host.querySelector("button")).toBeNull();
  expect(host.querySelector('[role="status"]')!.textContent).toBe("Feedback.Success");
});

test("a message that did not arrive stays, with the reason and the same key", async () => {
  mocks.submitFeedback.mockResolvedValueOnce("rateLimited");
  await click("Send");
  expect(alert()).toBe("Feedback.Error.RateLimited");
  mocks.submitFeedback.mockRejectedValueOnce(new Error("lost"));
  await click("Send");
  expect(alert()).toBe("Feedback.Error.DeliveryFailed");
  expect(stored()).toBeUndefined();
  mocks.submitFeedback.mockResolvedValueOnce("sent");
  await click("Send");
  expect(stored()).toBe("sent");
  expect(mocks.submitFeedback.mock.calls.map((call) => call[3])).toEqual(Array(3).fill(ANSWER_ID));
});

test("a message that an earlier try under the same key has delivered counts as sent", async () => {
  mocks.submitFeedback.mockResolvedValueOnce("keyMismatch");
  await click("Send");
  expect(stored()).toBe("sent");
});

test("a failure is said even when it reads like a cancellation", async () => {
  mocks.submitFeedback.mockRejectedValueOnce("the request was cancelled");
  await click("Send");
  expect(alert()).toBe("Feedback.Error.DeliveryFailed");
});

test.each([
  ["sent", "success", "Feedback.Success"],
  ["rateLimited", "danger", "Feedback.Error.RateLimited"],
] as const)(
  "a card left while it sends says elsewhere that it ended as %s",
  async (outcome, color, message) => {
    let end!: (outcome: FeedbackOutcome) => void;
    mocks.submitFeedback.mockReturnValue(new Promise((resolve) => (end = resolve)));
    await click("Send");
    await act(async () => root.render(null));
    await act(async () => end(outcome));
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({ color, message });
    expect(stored()).toBe(outcome === "sent" ? "sent" : undefined);
  },
);

test("a card left while it sends says elsewhere that the attempt itself failed", async () => {
  let lose!: (cause: Error) => void;
  mocks.submitFeedback.mockReturnValue(new Promise((_, reject) => (lose = reject)));
  await click("Send");
  await act(async () => root.render(null));
  await act(async () => lose(new Error("lost")));
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({
    color: "danger",
    message: "Feedback.Error.DeliveryFailed",
  });
});

test("a no sends nothing and leaves one line", async () => {
  await click("Decline");
  expect(stored()).toBe("declined");
  expect(host.textContent).toContain("PersonalCoach.Feedback.Declined");
  expect(host.querySelector("button")).toBeNull();
  expect(mocks.submitFeedback).not.toHaveBeenCalled();
});

test("change opens the form with the message, and the card is done once the form has sent it", async () => {
  await click("Edit");
  const draft = openFeedback.mock.calls[0][0]!;
  expect(draft).toMatchObject({ type: "bug", message: MESSAGE });
  expect(stored()).toBeUndefined();
  await act(async () => draft.onSent!());
  expect(stored()).toBe("sent");
  expect(mocks.submitFeedback).not.toHaveBeenCalled();
});

test("the whole message can be read before it is sent", async () => {
  const toggle = button("PersonalCoach.Feedback.ShowMessage");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  const whole = document.getElementById(toggle.getAttribute("aria-controls")!)!;
  expect(whole.textContent).toContain(MESSAGE);
  expect(whole.textContent).toContain("Feedback.MetadataNote");
});
