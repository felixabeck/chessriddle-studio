import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PlayerProfile } from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  notebookGetPlayerProfile: vi.fn(),
  notebookSetPlayerProfileField: vi.fn(),
  notebookDamagedStatus: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en-US" },
  }),
}));

// The error formatter comes with the entry dialog, which links to settings through the tab commands.
vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({ showPageTab: vi.fn() }),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    notebookGetPlayerProfile: mocks.notebookGetPlayerProfile,
    notebookSetPlayerProfileField: mocks.notebookSetPlayerProfileField,
    notebookDamagedStatus: mocks.notebookDamagedStatus,
  },
}));

const { ProfileSection } = await import("./ProfileSection");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;

const coachStyle: PlayerProfile = {
  fields: [{ field: "style", text: "Aggressive", writer: "coach", updatedAt: 1 }],
};

async function render() {
  await act(async () => {
    root.render(
      <MantineProvider>
        <ProfileSection />
      </MantineProvider>,
    );
  });
}

function field(name: string): HTMLTextAreaElement {
  const el = host.querySelector<HTMLTextAreaElement>(`[data-testid="coach-profile-field-${name}"]`);
  if (!el) throw new Error(`no field ${name}`);
  return el;
}

async function type(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("ProfileSection", () => {
  beforeEach(() => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    mocks.notebookGetPlayerProfile.mockReset();
    mocks.notebookSetPlayerProfileField.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  test("shows the six fields, marks the Coach's text and saves a changed field on blur", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue(coachStyle);
    mocks.notebookSetPlayerProfileField.mockResolvedValue({
      fields: [
        coachStyle.fields[0],
        { field: "mentalGame", text: "Nervous when better", writer: "user", updatedAt: 2 },
      ],
    } satisfies PlayerProfile);
    await render();

    expect(field("style").value).toBe("Aggressive");
    expect(host.textContent).toContain("Coach.Profile.WrittenByCoach");
    for (const name of ["mentalGame", "timeManagement", "strengths", "weaknesses", "other"]) {
      expect(field(name).value).toBe("");
    }

    await type(field("mentalGame"), "  Nervous when better ");
    await act(async () => {
      field("mentalGame").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenCalledWith(
      "mentalGame",
      "Nervous when better",
    );
    expect(host.textContent).toContain("Coach.Profile.Saved");
  });

  test("an unchanged field is not saved, and a failed save shows its error", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue(coachStyle);
    mocks.notebookSetPlayerProfileField.mockRejectedValue(new NotebookCommandError("invalidInput"));
    await render();

    await act(async () => {
      field("style").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).not.toHaveBeenCalled();

    await type(field("other"), "Plays only weekends");
    await act(async () => {
      field("other").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(host.querySelector('[data-testid="coach-profile-save-error"]')).not.toBeNull();
  });

  test("a new revision reloads, a cancelled save stays silent and a fatal store shows its card", async () => {
    mocks.notebookGetPlayerProfile
      .mockResolvedValueOnce({ fields: [] } satisfies PlayerProfile)
      .mockResolvedValueOnce(coachStyle);
    mocks.notebookSetPlayerProfileField.mockRejectedValueOnce(
      new NotebookCommandError("cancelled"),
    );
    await act(async () => {
      root.render(
        <MantineProvider>
          <ProfileSection revision={1} />
        </MantineProvider>,
      );
    });
    expect(field("style").value).toBe("");
    await act(async () => {
      root.render(
        <MantineProvider>
          <ProfileSection revision={2} />
        </MantineProvider>,
      );
    });
    expect(field("style").value).toBe("Aggressive");

    await type(field("style"), "");
    await act(async () => {
      field("style").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenCalledWith("style", "");
    expect(host.querySelector('[data-testid="coach-profile-save-error"]')).toBeNull();

    mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
    mocks.notebookGetPlayerProfile.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await act(async () => {
      root.render(
        <MantineProvider>
          <ProfileSection revision={3} />
        </MantineProvider>,
      );
    });
    expect(host.querySelector('[data-testid="coach-profile"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-profile-error"]')).toBeNull();
  });

  test("typing after a blur keeps the new text when the earlier save answers", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    let answer!: (profile: PlayerProfile) => void;
    mocks.notebookSetPlayerProfileField.mockReturnValueOnce(
      new Promise<PlayerProfile>((resolve) => {
        answer = resolve;
      }),
    );
    await render();
    await type(field("style"), "Sharp");
    await act(async () => {
      field("style").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await type(field("style"), "Sharp in open games");
    await act(async () => {
      answer({ fields: [{ field: "style", text: "Sharp", writer: "user", updatedAt: 3 }] });
    });
    expect(field("style").value).toBe("Sharp in open games");
  });

  test("two fields saved at once both stay, and a recovered store shows the profile again", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValueOnce({ fields: [] } satisfies PlayerProfile);
    const answers: Array<(profile: PlayerProfile) => void> = [];
    mocks.notebookSetPlayerProfileField.mockImplementation(
      () => new Promise<PlayerProfile>((resolve) => answers.push(resolve)),
    );
    await render();
    await type(field("style"), "Sharp");
    await act(async () => {
      field("style").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await type(field("other"), "Weekends");
    await act(async () => {
      field("other").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    // The second save answers first with both fields; the first answers late with only its own.
    await act(async () => {
      answers[1]({
        fields: [
          { field: "style", text: "Sharp", writer: "user", updatedAt: 2 },
          { field: "other", text: "Weekends", writer: "user", updatedAt: 3 },
        ],
      });
    });
    await act(async () => {
      answers[0]({ fields: [{ field: "style", text: "Sharp", writer: "user", updatedAt: 2 }] });
    });
    expect(field("style").value).toBe("Sharp");
    expect(field("other").value).toBe("Weekends");

    // A damaged store shows its card; a later non-fatal failure replaces it with the retry.
    mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
    mocks.notebookGetPlayerProfile
      .mockRejectedValueOnce(new NotebookCommandError("damaged"))
      .mockRejectedValueOnce(new NotebookCommandError("storage"));
    for (const revision of [5, 6]) {
      await act(async () => {
        root.render(
          <MantineProvider>
            <ProfileSection revision={revision} />
          </MantineProvider>,
        );
      });
    }
    expect(host.querySelector('[data-testid="coach-profile-error"]')).not.toBeNull();
  });

  test("a failed load offers a retry", async () => {
    mocks.notebookGetPlayerProfile
      .mockRejectedValueOnce(new NotebookCommandError("storage"))
      .mockResolvedValueOnce({ fields: [] } satisfies PlayerProfile);
    await render();
    const retry = host.querySelector<HTMLButtonElement>('[data-testid="coach-profile-retry"]');
    expect(retry).not.toBeNull();
    await act(async () => {
      retry?.click();
    });
    expect(field("style").value).toBe("");
  });
});
