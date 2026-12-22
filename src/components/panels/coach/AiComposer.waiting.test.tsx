import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import type { VoiceInputControl } from "@/components/assistant/useCoachVoiceInput";
import { AiComposer } from "./AiComposer";
import type { ChatAttachments } from "./useChatAttachments";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function show({
  draft = "Next question",
  running = true,
  sendWhileRunning = true,
  onSubmit = vi.fn(),
  onRecall,
  onSendNow,
  attachments,
  voiceInput,
}: {
  draft?: string;
  running?: boolean;
  sendWhileRunning?: boolean;
  onSubmit?: () => void;
  onRecall?: () => boolean;
  onSendNow?: () => void;
  attachments?: Partial<ChatAttachments>;
  voiceInput?: Partial<VoiceInputControl>;
}) {
  act(() =>
    root.render(
      <MantineProvider>
        <AiComposer
          draft={draft}
          onDraftChange={() => {}}
          onSubmit={onSubmit}
          onStop={() => {}}
          running={running}
          stopping={false}
          canSend={draft !== ""}
          placeholder="Ask"
          ariaLabel="Ask"
          missingChoice={null}
          controls={null}
          sendWhileRunning={sendWhileRunning}
          onRecall={onRecall}
          onSendNow={onSendNow}
          attachments={attachments && ({ pictures: [], ...attachments } as ChatAttachments)}
          voiceInput={voiceInput as VoiceInputControl | undefined}
        />
      </MantineProvider>,
    ),
  );
}

const button = (label: string) =>
  host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const field = () => host.querySelector("textarea") as HTMLTextAreaElement;

function press(key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => {
    field().dispatchEvent(event);
  });
  return event;
}

describe("AiComposer while an answer runs (2026-12-10)", () => {
  test("with sendWhileRunning, Send waits beside Stop and Enter submits", () => {
    const onSubmit = vi.fn();
    show({ onSubmit });
    expect(button("Coach.Stop")).not.toBeNull();
    expect(button("Coach.SendAfterAnswer")?.disabled).toBe(false);
    press("Enter");
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  test("without it, only Stop shows, as before", () => {
    show({ sendWhileRunning: false });
    expect(button("Coach.Stop")).not.toBeNull();
    expect(button("Coach.SendAfterAnswer")).toBeNull();
    expect(button("Coach.Send")).toBeNull();
  });

  test("↑ in the empty field recalls the waiting question; with text it moves the cursor", () => {
    const onRecall = vi.fn(() => true);
    show({ draft: "", onRecall });
    expect(press("ArrowUp").defaultPrevented).toBe(true);
    expect(onRecall).toHaveBeenCalledOnce();

    onRecall.mockReturnValue(false);
    expect(press("ArrowUp").defaultPrevented).toBe(false);

    onRecall.mockClear();
    show({ draft: "Typing", onRecall });
    expect(press("ArrowUp").defaultPrevented).toBe(false);
    expect(onRecall).not.toHaveBeenCalled();
  });

  test("Enter sends what waits now only from an empty field; with text it submits", () => {
    const onSendNow = vi.fn();
    const onSubmit = vi.fn();
    show({ draft: "More", onSendNow, onSubmit });
    press("Enter");
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSendNow).not.toHaveBeenCalled();
    show({ draft: "", onSendNow, onSubmit });
    press("Enter");
    expect(onSendNow).toHaveBeenCalledOnce();
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  test("an attached picture, one being read, and voice input keep Enter from sending what waits", () => {
    const onSendNow = vi.fn();
    const onSubmit = vi.fn();
    show({ draft: "", onSendNow, onSubmit, attachments: { pictures: ["data:a"] } });
    press("Enter");
    expect(onSubmit).toHaveBeenCalledOnce();
    show({ draft: "", onSendNow, onSubmit, attachments: { busy: true } });
    press("Enter");
    expect(onSubmit).toHaveBeenCalledOnce();
    const stop = vi.fn();
    show({ draft: "", onSendNow, onSubmit, voiceInput: { active: true, stop } });
    press("Enter");
    expect(stop).toHaveBeenCalledOnce();
    expect(onSendNow).not.toHaveBeenCalled();
  });
});
