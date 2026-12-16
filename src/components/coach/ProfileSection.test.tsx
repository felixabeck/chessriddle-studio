import { MantineProvider } from "@mantine/core";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { PlayerProfile } from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({
  notebookGetPlayerProfile: vi.fn(),
  notebookSetPlayerProfileField: vi.fn(),
  notebookDamagedStatus: vi.fn(),
  notebookListEntries: vi.fn(),
  warnSafely: vi.fn(),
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
    notebookListEntries: mocks.notebookListEntries,
  },
}));

vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/errors")>()),
  warnSafely: mocks.warnSafely,
}));

// The change log has its own tests (CoachChangesView.test.tsx).
vi.mock("./CoachChangesView", () => ({
  CoachChangesView: ({ onStoreFatal }: { onStoreFatal: (state: "damaged") => void }) => (
    <button data-testid="stub-changes" onClick={() => onStoreFatal("damaged")} />
  ),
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
const { coachNotebookShowArchivedAtom } = await import("./coachPageState");
type CoachProfileView = import("./coachPageState").CoachProfileView;

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

let host: HTMLDivElement;
let root: Root;

const coachStyle: PlayerProfile = {
  fields: [{ field: "style", text: "Aggressive", writer: "coach", updatedAt: 1 }],
};

/** The section with its tab held as the Coach page holds it; `initial` is the tab it opens on. */
function ControlledProfileSection({
  initial = "about",
  revision,
}: {
  initial?: CoachProfileView;
  revision?: number;
}) {
  const [view, setView] = useState<CoachProfileView>(initial);
  return <ProfileSection activeView={view} onViewChange={setView} revision={revision} />;
}

async function render(initial?: CoachProfileView) {
  await act(async () => {
    root.render(
      <MantineProvider>
        <ControlledProfileSection initial={initial} />
      </MantineProvider>,
    );
  });
}

async function openTab(view: CoachProfileView) {
  await act(async () => {
    host
      .querySelector<HTMLButtonElement>(`[data-testid="coach-profile-tab-${view}"]`)!
      .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function tabs(): string[] {
  return [...host.querySelectorAll('[role="tab"]')].map(
    (tab) => tab.getAttribute("data-testid")?.replace("coach-profile-tab-", "") ?? "",
  );
}

const unsavedMark = (view: CoachProfileView) =>
  host.querySelector(`[data-testid="coach-profile-tab-unsaved-${view}"]`);

async function leave(name: string) {
  await act(async () => {
    field(name).dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
}

function setCoachEnabled(enabled: boolean) {
  getDefaultStore().set(
    coachEnabledAtom as unknown as import("jotai").PrimitiveAtom<boolean>,
    enabled,
  );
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
    mocks.warnSafely.mockReset();
    mocks.notebookListEntries.mockReset();
    mocks.notebookListEntries.mockResolvedValue({ counts: { coachNotes: 4, procedures: 2 } });
    setCoachEnabled(false);
    getDefaultStore().set(coachNotebookShowArchivedAtom, false);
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

  test("the background has its own tab, takes a long text whole and is not saved over its limit", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    mocks.notebookSetPlayerProfileField.mockImplementation(
      async (_field: string, text: string) => ({
        fields: [{ field: "background", text, writer: "user", updatedAt: 3 }],
      }),
    );
    await render();

    const fields = () =>
      [...host.querySelectorAll('[data-testid^="coach-profile-field-"]')].map((element) =>
        element.getAttribute("data-testid"),
      );
    expect(fields()[0]).toBe("coach-profile-field-style");
    expect(fields()).toHaveLength(6);
    expect(field("style").hasAttribute("maxlength")).toBe(false);

    await openTab("background");
    expect(fields()).toEqual(["coach-profile-field-background"]);
    expect(
      host.querySelector(
        '[data-testid="coach-profile-background"] [data-testid="coach-profile-field-background"]',
      ),
    ).not.toBeNull();
    // Nothing is cut: no `maxLength` on any field.
    expect(field("background").hasAttribute("maxlength")).toBe(false);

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
    await openTab("about");
    await type(field("other"), "y".repeat(601));
    await act(async () => {
      field("other").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(mocks.notebookSetPlayerProfileField).not.toHaveBeenCalled();
  });

  test("a save the store refuses as invalid shows on its field, not as the section's error", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    mocks.notebookSetPlayerProfileField.mockRejectedValue(new NotebookCommandError("invalidInput"));
    await render("background");

    await type(field("background"), "Seit 1998 im Verein");
    await act(async () => {
      field("background").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(host.textContent).toContain("Coach.Profile.Invalid");
    expect(host.querySelector('[data-testid="coach-profile-save-error"]')).toBeNull();
    expect(field("background").getAttribute("aria-invalid")).toBe("true");
    expect(unsavedMark("background")).not.toBeNull();

    // Editing the field clears its error, even when it goes back to the stored text.
    await type(field("background"), "");
    expect(host.textContent).not.toContain("Coach.Profile.Invalid");
    expect(unsavedMark("background")).toBeNull();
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
    await openTab("background");
    expect(host.querySelector('[data-testid="coach-profile-background"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="coach-profile-save-error"]')).toBeNull();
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
          <ControlledProfileSection revision={1} />
        </MantineProvider>,
      );
    });
    expect(field("style").value).toBe("");
    await act(async () => {
      root.render(
        <MantineProvider>
          <ControlledProfileSection revision={2} />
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
          <ControlledProfileSection revision={3} />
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
          <ControlledProfileSection revision={1} />
        </MantineProvider>,
      );
    });
    // The player is still typing (no blur) when a Coach turn settles and the revision moves on.
    await type(field("style"), "Sharp in open games");
    await act(async () => {
      root.render(
        <MantineProvider>
          <ControlledProfileSection revision={2} />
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
    await render("background");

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
    expect(unsavedMark("background")).not.toBeNull();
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
            <ControlledProfileSection revision={revision} />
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

  test("with the Coach on, notes, procedures and changes have their own tabs; only the open one is mounted", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    await render();
    expect(tabs()).toEqual(["about", "background"]);
    // Nothing is counted for tabs that do not show.
    expect(mocks.notebookListEntries).not.toHaveBeenCalled();

    await act(async () => setCoachEnabled(true));
    expect(tabs()).toEqual(["about", "notes", "procedures", "background", "changes"]);
    expect(host.querySelector('[data-testid="stub-notebook-section"]')).toBeNull();

    const onlyKind = () =>
      [...host.querySelectorAll('[data-testid="stub-notebook-section"]')].map((element) =>
        element.getAttribute("data-only-kind"),
      );
    await openTab("notes");
    expect(onlyKind()).toEqual(["coachNote"]);
    expect(host.querySelector('[data-testid="coach-profile"]')).toBeNull();
    await openTab("procedures");
    expect(onlyKind()).toEqual(["procedure"]);
    await openTab("changes");
    expect(onlyKind()).toEqual([]);

    // A store the change log cannot read takes the whole section, like a failed profile load.
    mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="stub-changes"]')?.click();
    });
    expect(tabs()).toEqual([]);
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
  });

  test("the list tabs carry their numbers, read again on a new revision and kept when that fails", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    setCoachEnabled(true);
    const show = (revision: number) =>
      act(async () => {
        root.render(
          <MantineProvider>
            <ControlledProfileSection revision={revision} />
          </MantineProvider>,
        );
      });
    const label = (view: CoachProfileView) =>
      host.querySelector(`[data-testid="coach-profile-tab-${view}"]`)?.textContent;
    await show(1);
    expect(label("notes")).toBe("Coach.Profile.CoachNotesTitle4");
    expect(label("procedures")).toBe("Coach.Profile.ProceduresTitle2");
    expect(label("about")).toBe("Coach.Profile.AboutTab");

    mocks.notebookListEntries.mockResolvedValueOnce({ counts: { coachNotes: 5, procedures: 0 } });
    await show(2);
    expect(label("notes")).toBe("Coach.Profile.CoachNotesTitle5");
    expect(label("procedures")).toBe("Coach.Profile.ProceduresTitle0");

    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await show(3);
    expect(label("notes")).toBe("Coach.Profile.CoachNotesTitle5");
    expect(mocks.warnSafely).toHaveBeenCalledTimes(1);

    // A cancelled count says nothing; "Show archived" counts as the lists do.
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await show(4);
    expect(mocks.warnSafely).toHaveBeenCalledTimes(1);
    expect(mocks.notebookListEntries).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeArchived: false, search: null }),
    );
    await act(async () => getDefaultStore().set(coachNotebookShowArchivedAtom, true));
    expect(mocks.notebookListEntries).toHaveBeenLastCalledWith(
      expect.objectContaining({ includeArchived: true }),
    );

    mocks.notebookDamagedStatus.mockResolvedValue({ restorableBackupDate: null });
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await show(5);
    expect(host.querySelector('[data-testid="notebook-store-damaged"]')).not.toBeNull();
  });

  test("a failed save keeps its mark and alert while another field saves or fails, until its text is the stored one", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    mocks.notebookSetPlayerProfileField
      .mockRejectedValueOnce(new NotebookCommandError("writeFailed"))
      .mockResolvedValueOnce({
        fields: [{ field: "background", text: "Club player", writer: "user", updatedAt: 2 }],
      } satisfies PlayerProfile)
      .mockRejectedValueOnce(new NotebookCommandError("invalidInput"));
    await render();
    await type(field("other"), "Plays only weekends");
    await leave("other");
    await openTab("background");
    await type(field("background"), "Club player");
    await leave("background");
    expect(unsavedMark("background")).toBeNull();
    expect(unsavedMark("about")).not.toBeNull();
    await type(field("background"), "Club player since 1998");
    await leave("background");
    expect(unsavedMark("background")).not.toBeNull();
    expect(unsavedMark("about")).not.toBeNull();

    await openTab("about");
    expect(host.querySelector('[data-testid="coach-profile-save-error"]')).not.toBeNull();
    await type(field("other"), "");
    await leave("other");
    expect(mocks.notebookSetPlayerProfileField).toHaveBeenCalledTimes(3);
    expect(host.querySelector('[data-testid="coach-profile-save-error"]')).toBeNull();
    expect(unsavedMark("about")).toBeNull();
    expect(unsavedMark("background")).not.toBeNull();
  });

  test("a tab change keeps text that was not saved and marks its tab until it is", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    mocks.notebookSetPlayerProfileField.mockRejectedValueOnce(
      new NotebookCommandError("writeFailed"),
    );
    await render();
    expect(unsavedMark("about")).toBeNull();
    await type(field("other"), "Plays only weekends");
    await act(async () => {
      field("other").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    await openTab("background");
    expect(unsavedMark("about")).not.toBeNull();
    expect(unsavedMark("background")).toBeNull();

    // Over its limit the background is not saved either.
    await type(field("background"), "x".repeat(32_001));
    expect(unsavedMark("background")).not.toBeNull();
    await openTab("about");
    expect(unsavedMark("background")).not.toBeNull();
    expect(field("other").value).toBe("Plays only weekends");

    mocks.notebookSetPlayerProfileField.mockResolvedValueOnce({
      fields: [{ field: "other", text: "Plays only weekends", writer: "user", updatedAt: 2 }],
    } satisfies PlayerProfile);
    await act(async () => {
      field("other").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(unsavedMark("about")).toBeNull();
    await openTab("background");
    expect(field("background").value).toHaveLength(32_001);
  });

  test("a failed save of the background shows in the background's card (step 21)", async () => {
    mocks.notebookGetPlayerProfile.mockResolvedValue({ fields: [] } satisfies PlayerProfile);
    mocks.notebookSetPlayerProfileField.mockRejectedValue(new NotebookCommandError("writeFailed"));
    await render("background");
    await type(field("background"), "Seit 1998.");
    await act(async () => {
      field("background").dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(
      host.querySelector(
        '[data-testid="coach-profile-background"] [data-testid="coach-profile-save-error"]',
      ),
    ).not.toBeNull();
    await openTab("about");
    expect(host.querySelector('[data-testid="coach-profile"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="coach-profile-save-error"]')).toBeNull();
  });
});
