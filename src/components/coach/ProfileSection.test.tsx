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

// The Coach-notes list is the Notebook's own component (tested in NotebookSection.test.tsx); here
// only where and when the Profile section shows it.
vi.mock("./NotebookSection", () => ({
  NotebookSection: (props: { onlyKind?: "coachNote" | "procedure" }) => (
    <div data-testid="stub-notebook-section" data-only-kind={props.onlyKind ?? ""} />
  ),
}));

vi.mock("@/state/coachAvailability", async () => {
  const { atom } = await import("jotai");
  return { coachEnabledAtom: atom(false) };
});

const { ProfileSection } = await import("./ProfileSection");
const { coachEnabledAtom } = await import("@/state/coachAvailability");
const { getDefaultStore } = await import("jotai");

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

  test("shows the fields, marks the Coach's text and saves a changed field on blur", async () => {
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
      { kind: "nothing" },
    );
    expect(host.textContent).toContain("Coach.Profile.Saved");
  });

  test("the background comes last, takes a long text whole and is not saved over its limit", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    mocks.notebookSetPlayerProfileField.mockImplementation(
      async (_field: string, text: string) => ({
        fields: [{ field: "background", text, writer: "user", updatedAt: 3 }],
      }),
    );
    await render();

    const fields = [...host.querySelectorAll('[data-testid^="coach-profile-field-"]')];
    expect(fields[0].getAttribute("data-testid")).toBe("coach-profile-field-style");
    expect(fields.at(-1)?.getAttribute("data-testid")).toBe("coach-profile-field-background");
    expect(fields).toHaveLength(7);
    expect(
      host.querySelector(
        '[data-testid="coach-profile-background"] [data-testid="coach-profile-field-background"]',
      ),
    ).not.toBeNull();
    // Nothing is cut: no `maxLength` on any field.
    expect(field("background").hasAttribute("maxlength")).toBe(false);
    expect(field("style").hasAttribute("maxlength")).toBe(false);

    const long = "Fragebogen ".repeat(2_000).trim();
    await type(field("background"), long);
    await act(async () => {
      field("background").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenCalledWith("background", long, {
      kind: "nothing",
    });

    // Over the limit: the draft stays, the field says why, nothing is sent.
    mocks.notebookSetPlayerProfileField.mockClear();
    await type(field("background"), "x".repeat(32_001));
    await act(async () => {
      field("background").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).not.toHaveBeenCalled();
    expect(field("background").value).toHaveLength(32_001);
    expect(host.textContent).toContain("Coach.Profile.TooLong");
    expect(host.querySelector('[data-testid="coach-profile-count-background"]')?.textContent).toBe(
      "32001/32000",
    );

    // A short field keeps its own limit.
    await type(field("other"), "y".repeat(601));
    await act(async () => {
      field("other").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).not.toHaveBeenCalled();
  });

  test("a save the store refuses as invalid shows on its field, not as the section's error", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    mocks.notebookSetPlayerProfileField.mockRejectedValue(new NotebookCommandError("invalidInput"));
    await render();

    await type(field("background"), "Seit 1998 im Verein");
    await act(async () => {
      field("background").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(host.textContent).toContain("Coach.Profile.Invalid");
    expect(host.querySelector('[data-testid="coach-profile-save-error"]')).toBeNull();
    expect(field("background").getAttribute("aria-invalid")).toBe("true");

    // Editing the field clears its error, even when it goes back to the stored text.
    await type(field("background"), "");
    expect(host.textContent).not.toContain("Coach.Profile.Invalid");
  });

  test("an unchanged field is not saved, and a failed save shows its error", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue(coachStyle);
    mocks.notebookSetPlayerProfileField.mockRejectedValue(new NotebookCommandError("writeFailed"));
    await render();

    await act(async () => {
      field("style").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).not.toHaveBeenCalled();

    await type(field("other"), "Plays only weekends");
    await act(async () => {
      field("other").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    // A short field's failure shows in the short fields' card, not the background's (step 21).
    expect(
      host.querySelector('[data-testid="coach-profile"] [data-testid="coach-profile-save-error"]'),
    ).not.toBeNull();
    expect(
      host.querySelector(
        '[data-testid="coach-profile-background"] [data-testid="coach-profile-save-error"]',
      ),
    ).toBeNull();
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
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenCalledWith("style", "", {
      kind: "loaded",
      updatedAt: 1,
    });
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

  test("a reload keeps a draft the player has not saved and refreshes untouched fields", async () => {
    mocks.notebookGetPlayerProfile
      .mockResolvedValueOnce({ fields: [] } satisfies PlayerProfile)
      .mockResolvedValueOnce({
        fields: [
          { field: "style", text: "Aggressive", writer: "coach", updatedAt: 2 },
          { field: "other", text: "Weekends", writer: "coach", updatedAt: 2 },
        ],
      } satisfies PlayerProfile);
    mocks.notebookSetPlayerProfileField.mockResolvedValueOnce({
      fields: [{ field: "style", text: "Sharp in open games", writer: "user", updatedAt: 3 }],
    } satisfies PlayerProfile);
    await act(async () => {
      root.render(
        <MantineProvider>
          <ProfileSection revision={1} />
        </MantineProvider>,
      );
    });
    // The player is still typing (no blur) when a Coach turn settles and the revision moves on.
    await type(field("style"), "Sharp in open games");
    await act(async () => {
      root.render(
        <MantineProvider>
          <ProfileSection revision={2} />
        </MantineProvider>,
      );
    });
    expect(field("style").value).toBe("Sharp in open games");
    expect(field("other").value).toBe("Weekends");

    // The later blur sends the typed text based on the empty field it was typed on, so the store
    // can refuse it over the Coach's text; the untouched field is based on the reload.
    await act(async () => {
      field("style").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenCalledWith(
      "style",
      "Sharp in open games",
      { kind: "nothing" },
    );
    await type(field("other"), "Weekends and evenings");
    await act(async () => {
      field("other").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenLastCalledWith(
      "other",
      "Weekends and evenings",
      { kind: "loaded", updatedAt: 2 },
    );
  });

  test("a save refused over a Coach write keeps the draft, says so, and replaces or keeps on request", async () => {
    const background = (text: string, writer: "coach" | "user", updatedAt: number) =>
      ({ fields: [{ field: "background", text, writer, updatedAt }] }) satisfies PlayerProfile;
    mocks.notebookGetPlayerProfile
      .mockResolvedValueOnce(background("Since 1998.", "user", 1))
      // The Coach appended while the player typed.
      .mockResolvedValue(background("Since 1998.\n\nGoal: 2000", "coach", 2));
    mocks.notebookSetPlayerProfileField
      .mockRejectedValueOnce(new NotebookCommandError("conflict"))
      .mockResolvedValueOnce(background("Since 1998. Club player", "user", 3));
    await render();

    await type(field("background"), "Since 1998. Club player");
    await act(async () => {
      field("background").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenLastCalledWith(
      "background",
      "Since 1998. Club player",
      { kind: "loaded", updatedAt: 1 },
    );
    const conflict = '[data-testid="coach-profile-conflict-background"]';
    expect(host.querySelector(conflict)?.textContent).toContain("Coach.Profile.Conflict");
    expect(field("background").value).toBe("Since 1998. Club player");
    expect(host.querySelector('[data-testid="coach-profile-save-error"]')).toBeNull();

    // Save my text replaces the Coach's change on purpose.
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>(
          '[data-testid="coach-profile-conflict-replace-background"]',
        )
        ?.click();
    });
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenLastCalledWith(
      "background",
      "Since 1998. Club player",
      { kind: "replace" },
    );
    expect(host.querySelector(conflict)).toBeNull();

    // A second refusal, then Keep that change shows the stored text and drops the draft.
    mocks.notebookGetPlayerProfile.mockResolvedValue(
      background("Since 1998. Club player\n\nRapid only", "coach", 4),
    );
    mocks.notebookSetPlayerProfileField.mockRejectedValueOnce(new NotebookCommandError("conflict"));
    await type(field("background"), "Since 1998. Club player, blitz too");
    await act(async () => {
      field("background").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenLastCalledWith(
      "background",
      "Since 1998. Club player, blitz too",
      { kind: "loaded", updatedAt: 3 },
    );
    await act(async () => {
      host
        .querySelector<HTMLButtonElement>('[data-testid="coach-profile-conflict-keep-background"]')
        ?.click();
    });
    expect(field("background").value).toBe("Since 1998. Club player\n\nRapid only");
    expect(host.querySelector(conflict)).toBeNull();

    // The kept field is based on the stored text again, not on a replace.
    mocks.notebookSetPlayerProfileField.mockResolvedValueOnce(
      background("Since 1998. Club player\n\nRapid and blitz", "user", 5),
    );
    await type(field("background"), "Since 1998. Club player\n\nRapid and blitz");
    await act(async () => {
      field("background").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenLastCalledWith(
      "background",
      "Since 1998. Club player\n\nRapid and blitz",
      { kind: "loaded", updatedAt: 4 },
    );
  });

  test("a conflict stays on its own field, its buttons keep the focus, and a draft equal to the stored text settles it", async () => {
    const fields = (style: string, other: string, updatedAt: number): PlayerProfile => ({
      fields: [
        { field: "style", text: style, writer: "coach", updatedAt },
        ...(other
          ? [{ field: "other" as const, text: other, writer: "user" as const, updatedAt: 1 }]
          : []),
      ],
    });
    mocks.notebookGetPlayerProfile
      .mockResolvedValueOnce(fields("Solid", "", 1))
      .mockResolvedValue(fields("Sharp", "", 2));
    mocks.notebookSetPlayerProfileField
      .mockRejectedValueOnce(new NotebookCommandError("conflict"))
      .mockResolvedValueOnce(fields("Sharp", "Weekends", 2));
    await render();

    await type(field("style"), "Positional");
    await act(async () => {
      field("style").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    const conflict = '[data-testid="coach-profile-conflict-style"]';
    expect(host.querySelector(conflict)).not.toBeNull();

    // Pressing a button does not take the focus from the field (its blur would save first).
    for (const id of [
      "coach-profile-conflict-replace-style",
      "coach-profile-conflict-keep-style",
    ]) {
      const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      host.querySelector(`[data-testid="${id}"]`)?.dispatchEvent(press);
      expect(press.defaultPrevented).toBe(true);
    }

    // Saving another field leaves this field's choice in place.
    await type(field("other"), "Weekends");
    await act(async () => {
      field("other").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(host.querySelector(conflict)).not.toBeNull();

    // Typing the stored text by hand settles the conflict without a write.
    const calls = mocks.notebookSetPlayerProfileField.mock.calls.length;
    await type(field("style"), "Sharp");
    await act(async () => {
      field("style").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField.mock.calls.length).toBe(calls);
    expect(host.querySelector(conflict)).toBeNull();
    mocks.notebookSetPlayerProfileField.mockResolvedValueOnce(fields("Sharper", "Weekends", 3));
    await type(field("style"), "Sharper");
    await act(async () => {
      field("style").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenLastCalledWith("style", "Sharper", {
      kind: "loaded",
      updatedAt: 2,
    });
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

  test("the Coach's notes sit between the profile and the background while the Coach is on (step 21)", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    const store = getDefaultStore();
    store.set(coachEnabledAtom as unknown as import("jotai").PrimitiveAtom<boolean>, false);
    await render();
    expect(host.querySelector('[data-testid="coach-profile-notes"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-profile-procedures"]')).toBeNull();

    await act(async () => {
      store.set(coachEnabledAtom as unknown as import("jotai").PrimitiveAtom<boolean>, true);
    });
    const notes = host.querySelector('[data-testid="coach-profile-notes"]');
    expect(notes).not.toBeNull();
    const notesStub = notes?.querySelector('[data-testid="stub-notebook-section"]');
    expect(notesStub?.getAttribute("data-only-kind")).toBe("coachNote");
    const procedures = host.querySelector('[data-testid="coach-profile-procedures"]');
    expect(procedures).not.toBeNull();
    const proceduresStub = procedures?.querySelector('[data-testid="stub-notebook-section"]');
    expect(proceduresStub?.getAttribute("data-only-kind")).toBe("procedure");
    const order = [
      ...host.querySelectorAll(
        '[data-testid="coach-profile"], [data-testid="coach-profile-notes"], [data-testid="coach-profile-procedures"], [data-testid="coach-profile-background"]',
      ),
    ].map((element) => element.getAttribute("data-testid"));
    expect(order).toEqual([
      "coach-profile",
      "coach-profile-notes",
      "coach-profile-procedures",
      "coach-profile-background",
    ]);
    expect(host.textContent).toContain("Coach.Profile.CoachNotesTitle");
    expect(host.textContent).toContain("Coach.Profile.ProceduresTitle");
    await act(async () => {
      store.set(coachEnabledAtom as unknown as import("jotai").PrimitiveAtom<boolean>, false);
    });
    expect(host.querySelector('[data-testid="coach-profile-notes"]')).toBeNull();
    expect(host.querySelector('[data-testid="coach-profile-procedures"]')).toBeNull();
  });

  test("a failed save of the background shows in the background's card (step 21)", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    mocks.notebookSetPlayerProfileField.mockRejectedValue(new NotebookCommandError("writeFailed"));
    await render();
    await type(field("background"), "Seit 1998.");
    await act(async () => {
      field("background").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(
      host.querySelector(
        '[data-testid="coach-profile-background"] [data-testid="coach-profile-save-error"]',
      ),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-testid="coach-profile"] [data-testid="coach-profile-save-error"]'),
    ).toBeNull();
  });
});
