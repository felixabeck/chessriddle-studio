import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CoachError, MaterialFileInfo, TrainingMaterial } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { MaterialFileLine } from "./MaterialFileLine";

const mocks = vi.hoisted(() => ({
  attach: vi.fn(),
  remove: vi.fn(),
  notificationsShow: vi.fn(),
}));

vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationsShow },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: "en-US" },
  }),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    coachAttachMaterialFile: mocks.attach,
    coachRemoveMaterialFile: mocks.remove,
  },
}));

const material: TrainingMaterial = {
  id: "m1",
  title: "Endgame book",
  kind: "Book",
  areaId: null,
  location: null,
  note: "",
  finished: false,
  createdAt: 0,
  updatedAt: 0,
};

function file(overrides: Partial<MaterialFileInfo> = {}): MaterialFileInfo {
  return {
    materialId: "m1",
    name: "endgames.pdf",
    kind: "text",
    parts: 42,
    textBytes: 1000,
    cut: false,
    unreadablePages: 0,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("MaterialFileLine", () => {
  let container: HTMLDivElement;
  let root: Root;
  const onChanged = vi.fn();

  beforeEach(() => {
    installMatchMediaStub();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    mocks.attach.mockReset();
    mocks.remove.mockReset();
    mocks.notificationsShow.mockReset();
    onChanged.mockReset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.body.innerHTML = "";
  });

  function render(props: {
    file?: MaterialFileInfo;
    personalCoachOn?: boolean;
    filesUnavailable?: boolean;
  }) {
    act(() => {
      root.render(
        <MantineProvider env="test">
          <MaterialFileLine
            material={material}
            file={props.file}
            personalCoachOn={props.personalCoachOn ?? true}
            filesUnavailable={props.filesUnavailable ?? false}
            onChanged={onChanged}
          />
        </MantineProvider>,
      );
    });
  }

  const byTestId = (id: string) =>
    document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

  test("offers the attach action only while the personal Coach is on", () => {
    render({ personalCoachOn: true });
    expect(byTestId("training-material-file-attach")?.textContent).toContain(
      "Coach.Training.Materials.File.Attach",
    );
    render({ personalCoachOn: false });
    expect(byTestId("training-material-file-attach")).toBeNull();
    render({ personalCoachOn: true, filesUnavailable: true });
    expect(byTestId("training-material-file-attach")).toBeNull();
  });

  test("shows the file with its parts, Replace while on, and Remove also when off", () => {
    render({ file: file(), personalCoachOn: true });
    expect(byTestId("training-material-file-summary")?.textContent).toBe(
      'Coach.Training.Materials.File.Summary:{"name":"endgames.pdf","count":42}',
    );
    expect(byTestId("training-material-file-replace")).not.toBeNull();
    expect(byTestId("training-material-file-remove")).not.toBeNull();
    expect(byTestId("training-material-file-cut")).toBeNull();
    expect(byTestId("training-material-file-unreadable")).toBeNull();

    render({ file: file(), personalCoachOn: false });
    expect(byTestId("training-material-file-summary")).not.toBeNull();
    expect(byTestId("training-material-file-replace")).toBeNull();
    expect(byTestId("training-material-file-remove")).not.toBeNull();
  });

  test("says when the text was cut and how many pages were unreadable", () => {
    render({ file: file({ cut: true, unreadablePages: 3 }) });
    expect(byTestId("training-material-file-cut")?.textContent).toBe(
      "Coach.Training.Materials.File.Cut",
    );
    expect(byTestId("training-material-file-unreadable")?.textContent).toBe(
      'Coach.Training.Materials.File.UnreadablePages:{"count":3}',
    );
  });

  test("reads with Cancel and holds the actions until the command settles", async () => {
    const call = deferred<MaterialFileInfo>();
    let signal: AbortSignal | undefined;
    mocks.attach.mockImplementation((_id: string, options: { signal: AbortSignal }) => {
      signal = options.signal;
      return call.promise;
    });
    render({});
    act(() => byTestId("training-material-file-attach")?.click());
    expect(mocks.attach).toHaveBeenCalledWith("m1", expect.anything());
    expect(byTestId("training-material-file-reading")?.textContent).toContain(
      "Coach.Training.Materials.File.Reading",
    );
    expect(byTestId("training-material-file-attach")).toBeNull();

    act(() => byTestId("training-material-file-cancel")?.click());
    expect(signal?.aborted).toBe(true);
    // Still reading: the command has not settled yet.
    expect(byTestId("training-material-file-reading")).not.toBeNull();
    expect(byTestId("training-material-file-cancel")?.disabled).toBe(true);

    await act(async () => {
      call.reject(new CoachCommandError("cancelled"));
      await call.promise.catch(() => undefined);
    });
    expect(byTestId("training-material-file-reading")).toBeNull();
    expect(byTestId("training-material-file-attach")).not.toBeNull();
    expect(mocks.notificationsShow).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  test("reloads after a successful attach", async () => {
    mocks.attach.mockResolvedValue(file());
    render({});
    await act(async () => {
      byTestId("training-material-file-attach")?.click();
    });
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test("cancels the read's ticket when the view goes away", () => {
    let signal: AbortSignal | undefined;
    mocks.attach.mockImplementation((_id: string, options: { signal: AbortSignal }) => {
      signal = options.signal;
      return new Promise(() => undefined);
    });
    render({});
    act(() => byTestId("training-material-file-attach")?.click());
    expect(signal?.aborted).toBe(false);
    act(() => root.unmount());
    expect(signal?.aborted).toBe(true);
    root = createRoot(container);
  });

  const cases: Array<[CoachError, string]> = [
    ["unavailable", "Coach.Training.Materials.File.Error.Unavailable"],
    ["invalidInput", "Coach.Training.Materials.File.Error.Failed"],
    ["notFound", "Coach.Training.Materials.File.Error.NotFound"],
    ["busy", "Coach.Training.Materials.File.Error.Busy"],
    ["storage", "Coach.Training.Materials.File.Error.Storage"],
    ["documentUnsupported", "Coach.Training.Materials.File.Error.Unsupported"],
    ["documentTooLarge", "Coach.Training.Materials.File.Error.TooLarge"],
    ["documentUnreadable", "Coach.Error.DocumentUnreadable"],
    ["materialEmpty", "Coach.Error.MaterialEmpty"],
    ["materialNoText", "Coach.Error.MaterialNoText"],
    ["materialStoreFull", "Coach.Error.MaterialStoreFull"],
  ];
  test.each(cases)("answers %s with its own message", async (code, message) => {
    mocks.attach.mockRejectedValue(new CoachCommandError(code));
    render({});
    await act(async () => {
      byTestId("training-material-file-attach")?.click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith({ color: "danger", message });
  });

  test("Remove asks once, then removes and reloads", async () => {
    mocks.remove.mockResolvedValue(null);
    render({ file: file() });
    await act(async () => {
      byTestId("training-material-file-remove")?.click();
    });
    expect(
      document.querySelector('[data-testid="training-material-file-remove-dialog"]')?.textContent,
    ).toContain('Coach.Training.Materials.File.RemoveConfirm:{"name":"endgames.pdf"}');
    expect(mocks.remove).not.toHaveBeenCalled();
    await act(async () => {
      byTestId("training-material-file-confirm-remove")?.click();
    });
    expect(mocks.remove).toHaveBeenCalledWith("m1");
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  test("a failed remove keeps the file and names the store", async () => {
    mocks.remove.mockRejectedValue(new CoachCommandError("storage"));
    render({ file: file() });
    await act(async () => {
      byTestId("training-material-file-remove")?.click();
    });
    await act(async () => {
      byTestId("training-material-file-confirm-remove")?.click();
    });
    expect(mocks.remove).toHaveBeenCalledWith("m1");
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      color: "danger",
      message: "Coach.Training.Materials.File.Error.Storage",
    });
    expect(onChanged).not.toHaveBeenCalled();
  });
});
