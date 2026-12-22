import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { VoiceInputControl } from "@/components/assistant/useCoachVoiceInput";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

import { AiComposer } from "./AiComposer";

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
  voiceInput,
  onSubmit = vi.fn(),
}: {
  voiceInput?: VoiceInputControl;
  onSubmit?: () => void;
}) {
  act(() =>
    root.render(
      <MantineProvider>
        <AiComposer
          draft="Was spielt man nach e4?"
          onDraftChange={() => {}}
          onSubmit={onSubmit}
          onStop={() => {}}
          running={false}
          stopping={false}
          canSend
          placeholder="Ask"
          ariaLabel="Ask"
          missingChoice={null}
          controls={null}
          voiceInput={voiceInput}
        />
      </MantineProvider>,
    ),
  );
}

function control(active: boolean, stop = vi.fn()): VoiceInputControl {
  return {
    button: <button type="button" aria-label="CoachVoice.Input.Start" />,
    status: active ? <span data-testid="voice-status">Recording 0:03</span> : null,
    active,
    stop,
  };
}

function pressEnter() {
  const field = host.querySelector("textarea") as HTMLTextAreaElement;
  act(() => {
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("AiComposer and voice input (coach voice, O9)", () => {
  test("only a composer given voice input shows a microphone", () => {
    show({});
    expect(host.querySelector('[aria-label="CoachVoice.Input.Start"]')).toBeNull();
    show({ voiceInput: control(false) });
    expect(host.querySelector('[aria-label="CoachVoice.Input.Start"]')).not.toBeNull();
  });

  test("Enter during voice input only stops the recording and never sends", () => {
    const onSubmit = vi.fn();
    const stop = vi.fn();
    show({ voiceInput: control(true, stop), onSubmit });
    expect(host.querySelector('[data-testid="voice-status"]')).not.toBeNull();
    pressEnter();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  test("Enter sends again once the recording ended", () => {
    const onSubmit = vi.fn();
    const stop = vi.fn();
    show({ voiceInput: control(false, stop), onSubmit });
    pressEnter();
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
  });
});
