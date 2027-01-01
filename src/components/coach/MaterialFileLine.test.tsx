import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  CoachError,
  MaterialFileInfo,
  MaterialFilePartView,
  TrainingMaterial,
} from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { MaterialFileLine, useMaterialFiles } from "./MaterialFileLine";

const mocks = vi.hoisted(() => ({
  attach: vi.fn(),
  remove: vi.fn(),
  read: vi.fn(),
  save: vi.fn(),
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
    coachReadMaterialFile: mocks.read,
    coachSaveMaterialText: mocks.save,
  },
}));

const material: TrainingMaterial = {
  id: "m1",
  title: "Endgame book",
  kind: "Book",
  areaId: null,
  location: null,
  note: "",
  source: null,
  series: null,
  status: null,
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
    pictures: 0,
    picturesMissing: false,
    addedAt: 100,
    ...overrides,
  };
}

const loadedAt = (updatedAt: number) => ({ kind: "loaded", updatedAt });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const MATERIALS = [material];

/** One material's line and its list's reader, as the materials view shows them. */
function Harness({
  onChanged,
  ...line
}: {
  file: MaterialFileInfo | undefined;
  coachUsable: boolean;
  filesUnavailable: boolean;
  onChanged: () => void;
}) {
  const files = useMaterialFiles({ materials: MATERIALS, onChanged });
  return (
    <>
      <MaterialFileLine {...line} actions={files.actionsOf(material.id)} />
      {files.reader}
    </>
  );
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
    mocks.read.mockReset();
    mocks.save.mockReset();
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
    coachUsable?: boolean;
    filesUnavailable?: boolean;
  }) {
    act(() => {
      root.render(
        <MantineProvider env="test">
          <Harness
            file={props.file}
            coachUsable={props.coachUsable ?? true}
            filesUnavailable={props.filesUnavailable ?? false}
            onChanged={onChanged}
          />
        </MantineProvider>,
      );
    });
  }

  test("a material without a file says that the Coach cannot read it, while a file can be attached", () => {
    render({});
    expect(byTestId("training-material-file-none")?.textContent).toBe(
      "Coach.Training.Materials.File.None",
    );
    render({ coachUsable: false });
    expect(byTestId("training-material-file-none")).toBeNull();
    render({ filesUnavailable: true });
    expect(byTestId("training-material-file-none")).toBeNull();
    render({ file: file() });
    expect(byTestId("training-material-file-none")).toBeNull();
  });

  test("names the pictures a Word document brought, or asks to attach an older one again", () => {
    render({ file: file({ pictures: 3 }) });
    expect(byTestId("training-material-file-summary")?.textContent).toContain(
      'Coach.Training.Materials.File.Pictures:{"count":3}',
    );
    expect(byTestId("training-material-file-pictures-missing")).toBeNull();
    render({ file: file({ picturesMissing: true }) });
    expect(byTestId("training-material-file-summary")?.textContent).not.toContain("Pictures");
    expect(byTestId("training-material-file-pictures-missing")?.textContent).toBe(
      "Coach.Training.Materials.File.PicturesMissing",
    );
  });

  const byTestId = (id: string) =>
    document.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`);

  const editor = () =>
    document.querySelector<HTMLTextAreaElement>('[data-testid="training-material-file-editor"]');

  function setEditorValue(value: string) {
    const field = editor();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    setter.call(field, value);
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function mockTextParts(
    info: MaterialFileInfo,
    texts: Record<number, string>,
    continuing: number[] = [],
  ) {
    mocks.read.mockImplementation(async (_id: string, part: number) => ({
      info,
      part:
        texts[part] === undefined
          ? null
          : {
              number: part,
              label: `Part ${part}`,
              text: texts[part],
              lineContinues: continuing.includes(part),
            },
    }));
  }

  test("offers the attach action only while the personal Coach is on", () => {
    render({ coachUsable: true });
    expect(byTestId("training-material-file-attach")?.textContent).toContain(
      "Coach.Training.Materials.File.Attach",
    );
    render({ coachUsable: false });
    expect(byTestId("training-material-file-attach")).toBeNull();
    render({ coachUsable: true, filesUnavailable: true });
    expect(byTestId("training-material-file-attach")).toBeNull();
  });

  test("shows the file with its parts, Replace while on, and Remove also when off", () => {
    render({ file: file(), coachUsable: true });
    expect(byTestId("training-material-file-summary")?.textContent).toBe(
      'Coach.Training.Materials.File.Summary:{"name":"endgames.pdf","count":42}',
    );
    expect(byTestId("training-material-file-replace")).not.toBeNull();
    expect(byTestId("training-material-file-remove")).not.toBeNull();
    expect(byTestId("training-material-file-cut")).toBeNull();
    expect(byTestId("training-material-file-unreadable")).toBeNull();

    render({ file: file(), coachUsable: false });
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
    mocks.attach.mockImplementation(
      (_id: string, _filter: string, options: { signal: AbortSignal }) => {
        signal = options.signal;
        return call.promise;
      },
    );
    render({});
    act(() => byTestId("training-material-file-attach")?.click());
    expect(mocks.attach).toHaveBeenCalledWith("m1", "FilePicker.Documents", expect.anything());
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
    // A cancel can come too late, so the list is read again.
    expect(onChanged).toHaveBeenCalledTimes(1);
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
    mocks.attach.mockImplementation(
      (_id: string, _filter: string, options: { signal: AbortSignal }) => {
        signal = options.signal;
        return new Promise(() => undefined);
      },
    );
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

  test("Open is offered whether the personal Coach is on or off", () => {
    render({ file: file(), coachUsable: true });
    expect(byTestId("training-material-file-open")?.textContent).toContain(
      "Coach.Training.Materials.File.Open",
    );
    render({ file: file(), coachUsable: false });
    expect(byTestId("training-material-file-open")).not.toBeNull();
  });

  test("Open pages through parts and a text file's editor concatenates them for Save", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    mockTextParts(info, { 1: "first", 2: "second" });
    mocks.save.mockResolvedValue(info);
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(mocks.read).toHaveBeenCalledWith("m1", 1);
    expect(mocks.read).toHaveBeenCalledWith("m1", 2);
    const reader = () => document.querySelector('[data-testid="training-material-file-reader"]');
    expect(reader()?.textContent).toContain("first");
    expect(
      document.querySelector('[data-testid="training-material-file-part-label"]')?.textContent,
    ).toContain('"n":1');
    expect(
      document.querySelector('[data-testid="training-material-file-part-label"]')?.textContent,
    ).toContain('"total":2');
    expect(editor()?.value).toBe("first\nsecond");
    expect(byTestId("training-material-file-part-previous")?.disabled).toBe(true);
    await act(async () => {
      byTestId("training-material-file-part-next")?.click();
    });
    expect(document.querySelector('[data-testid="training-material-file-part"]')?.textContent).toBe(
      "second",
    );
    await act(async () => {
      byTestId("training-material-file-part-previous")?.click();
    });
    expect(document.querySelector('[data-testid="training-material-file-part"]')?.textContent).toBe(
      "first",
    );
    expect(byTestId("training-material-file-part-previous")?.disabled).toBe(true);
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.save).toHaveBeenCalledWith("m1", "first\nsecond", loadedAt(100));
    expect(onChanged).toHaveBeenCalled();
  });

  test("a line split across parts is opened and saved unchanged as one line", async () => {
    const info = file({ kind: "text", parts: 4, name: "notes.md" });
    mockTextParts(info, { 1: "intro", 2: "long li", 3: "ne go", 4: "es on\nend" }, [2, 3]);
    mocks.save.mockResolvedValue(info);
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(editor()?.value).toBe("intro\nlong line goes on\nend");
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.save).toHaveBeenCalledWith("m1", "intro\nlong line goes on\nend", loadedAt(100));
  });

  test("Save sends the edited text and reloads the concatenated parts", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    mockTextParts(info, { 1: "first", 2: "second" });
    const saved = file({ kind: "text", parts: 2, name: "notes.md", textBytes: 20 });
    mocks.save.mockImplementation(async () => {
      mockTextParts(saved, { 1: "reloaded-a", 2: "reloaded-b" });
      return saved;
    });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    await act(async () => {
      setEditorValue("rewritten");
    });
    expect(editor()?.value).toBe("rewritten");
    const readsBeforeSave = mocks.read.mock.calls.length;
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.save).toHaveBeenCalledWith("m1", "rewritten", loadedAt(100));
    expect(mocks.read.mock.calls.length).toBeGreaterThan(readsBeforeSave);
    expect(editor()?.value).toBe("reloaded-a\nreloaded-b");
    expect(document.querySelector('[data-testid="training-material-file-part"]')?.textContent).toBe(
      "reloaded-a",
    );
    expect(byTestId("training-material-file-save")?.disabled).toBe(false);
  });

  test("a parent reload while the reader is open keeps the draft", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    mockTextParts(info, { 1: "first", 2: "second" });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    const readsAtOpen = mocks.read.mock.calls.length;
    await act(async () => {
      setEditorValue("kept while the list reloads");
    });
    render({ file: file({ kind: "text", parts: 2, name: "notes.md", textBytes: 2000 }) });
    expect(editor()?.value).toBe("kept while the list reloads");
    expect(mocks.read.mock.calls.length).toBe(readsAtOpen);
  });

  test("Save still finishes when the list reloads after a successful write", async () => {
    const info = file({ kind: "text", parts: 1, name: "notes.md" });
    mockTextParts(info, { 1: "original" });
    const saved = file({ kind: "text", parts: 1, name: "notes.md", textBytes: 6 });
    mocks.save.mockImplementation(async () => {
      mockTextParts(saved, { 1: "edited" });
      return saved;
    });
    onChanged.mockImplementation(() => {
      render({ file: saved });
    });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    await act(async () => {
      setEditorValue("edited");
    });
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.save).toHaveBeenCalledWith("m1", "edited", loadedAt(100));
    expect(editor()?.value).toBe("edited");
    expect(byTestId("training-material-file-save")?.disabled).toBe(false);
    expect(document.querySelector('[data-testid="training-material-file-reader"]')).not.toBeNull();
  });

  test("a failed Save names the store and keeps the editor", async () => {
    const info = file({ kind: "text", parts: 1, name: "notes.md" });
    mockTextParts(info, { 1: "original" });
    mocks.save.mockRejectedValue(new CoachCommandError("storage"));
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    await act(async () => {
      setEditorValue("unsaved");
    });
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      color: "danger",
      message: "Coach.Training.Materials.File.Error.Storage",
    });
    expect(editor()?.value).toBe("unsaved");
    expect(byTestId("training-material-file-save")?.disabled).toBe(false);
    expect(onChanged).not.toHaveBeenCalled();
  });

  const conflictText = () =>
    document.querySelector('[data-testid="training-material-file-conflict"]')?.textContent;

  test("a Save over text the Coach wrote meanwhile says so, keeps the draft and replaces next", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    mockTextParts(info, { 1: "first", 2: "second" });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    await act(async () => {
      setEditorValue("mine");
    });
    // The Coach writes; a page turn then shows its text, but the draft is still the older one's.
    mockTextParts({ ...info, addedAt: 200 }, { 1: "coach", 2: "coach 2" });
    await act(async () => {
      byTestId("training-material-file-part-next")?.click();
    });
    mocks.save.mockRejectedValueOnce(new CoachCommandError("conflict"));
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.save).toHaveBeenLastCalledWith("m1", "mine", loadedAt(100));
    expect(conflictText()).toBe("Coach.Notebook.Error.Conflict");
    expect(mocks.notificationsShow).not.toHaveBeenCalled();
    expect(editor()?.value).toBe("mine");
    expect(onChanged).not.toHaveBeenCalled();

    const saved = file({ kind: "text", parts: 1, name: "notes.md", addedAt: 300 });
    mocks.save.mockImplementation(async () => {
      mockTextParts(saved, { 1: "mine" });
      return saved;
    });
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.save).toHaveBeenLastCalledWith("m1", "mine", { kind: "replace" });
    expect(conflictText()).toBeUndefined();
    // The replacement was for that one change: the next save names the new version again.
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.save).toHaveBeenLastCalledWith("m1", "mine", loadedAt(300));
  });

  test("closing after a refused Save forgets it", async () => {
    const info = file({ kind: "text", parts: 1, name: "notes.md" });
    mockTextParts(info, { 1: "original" });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    mocks.save.mockRejectedValue(new CoachCommandError("conflict"));
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(conflictText()).toBe("Coach.Notebook.Error.Conflict");
    await act(async () => {
      document.querySelector<HTMLButtonElement>(".mantine-Modal-close")?.click();
    });
    mockTextParts({ ...info, addedAt: 200 }, { 1: "coach" });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(conflictText()).toBeUndefined();
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.save).toHaveBeenLastCalledWith("m1", "coach", loadedAt(200));
  });

  test("a save whose reload fails still names the saved version next", async () => {
    const info = file({ kind: "text", parts: 1, name: "notes.md" });
    mockTextParts(info, { 1: "original" });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    mocks.save.mockResolvedValue({ ...info, addedAt: 200 });
    mocks.read.mockRejectedValue(new CoachCommandError("storage"));
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.save).toHaveBeenLastCalledWith("m1", "original", loadedAt(200));
  });

  test("a file written while its parts load is read again, never joined from two versions", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    const texts: Record<number, string> = { 1: "new", 2: "new 2" };
    let reads = 0;
    mocks.read.mockImplementation(async (_id: string, part: number) => {
      reads += 1;
      // The Coach writes after the first part was read.
      return {
        info: { ...info, addedAt: reads === 1 ? 100 : 200 },
        part: {
          number: part,
          label: `Part ${part}`,
          text: reads === 1 ? "old" : texts[part],
          lineContinues: false,
        },
      };
    });
    mocks.save.mockRejectedValue(new CoachCommandError("storage"));
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(editor()?.value).toBe("new\nnew 2");
    await act(async () => {
      byTestId("training-material-file-save")?.click();
    });
    expect(mocks.save).toHaveBeenLastCalledWith("m1", "new\nnew 2", loadedAt(200));
  });

  test("a file that keeps changing while it loads is given up as busy", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    let version = 100;
    mocks.read.mockImplementation(async (_id: string, part: number) => ({
      info: { ...info, addedAt: (version += 1) },
      part: { number: part, label: `Part ${part}`, text: "text", lineContinues: false },
    }));
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(mocks.read).toHaveBeenCalledTimes(6);
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      color: "danger",
      message: "Coach.Training.Materials.File.Error.Busy",
    });
    expect(document.querySelector('[data-testid="training-material-file-reader"]')).toBeNull();
  });

  test("a failed page turn names the store and keeps the current part", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    mockTextParts(info, { 1: "first", 2: "second" });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    mocks.read.mockRejectedValue(new CoachCommandError("storage"));
    await act(async () => {
      byTestId("training-material-file-part-next")?.click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      color: "danger",
      message: "Coach.Training.Materials.File.Error.Storage",
    });
    expect(document.querySelector('[data-testid="training-material-file-part"]')?.textContent).toBe(
      "first",
    );
    expect(editor()?.value).toBe("first\nsecond");
  });

  test("Save is disabled while a page turn is in flight", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    mockTextParts(info, { 1: "first", 2: "second" });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    const page = deferred<{
      info: MaterialFileInfo;
      part: MaterialFilePartView;
    }>();
    mocks.read.mockImplementation(() => page.promise);
    act(() => byTestId("training-material-file-part-next")?.click());
    expect(byTestId("training-material-file-save")?.disabled).toBe(true);
    await act(async () => {
      page.resolve({
        info,
        part: { number: 2, label: "Part 2", text: "second", lineContinues: false },
      });
      await page.promise;
    });
    expect(byTestId("training-material-file-save")?.disabled).toBe(false);
  });

  test("an in-flight page turn is dropped when the view goes away", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    mockTextParts(info, { 1: "first", 2: "second" });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    const page = deferred<{
      info: MaterialFileInfo;
      part: MaterialFilePartView;
    }>();
    mocks.read.mockImplementation(() => page.promise);
    act(() => byTestId("training-material-file-part-next")?.click());
    act(() => root.unmount());
    await act(async () => {
      page.reject(new CoachCommandError("storage"));
      await page.promise.catch(() => undefined);
    });
    expect(mocks.notificationsShow).not.toHaveBeenCalled();
    root = createRoot(container);
  });

  test("a single-part text file's editor is the first part", async () => {
    const info = file({ kind: "text", parts: 1, name: "notes.md" });
    mockTextParts(info, { 1: "only" });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(mocks.read).toHaveBeenCalledWith("m1", 1);
    expect(editor()?.value).toBe("only");
    expect(byTestId("training-material-file-part-next")?.disabled).toBe(true);
    expect(byTestId("training-material-file-part-previous")?.disabled).toBe(true);
  });

  test("a missing part on a non-text file names the store and leaves the card", async () => {
    const info = file({ kind: "pdf", parts: 1 });
    mocks.read.mockResolvedValue({ info, part: null });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      color: "danger",
      message: "Coach.Training.Materials.File.Error.NotFound",
    });
    expect(document.querySelector('[data-testid="training-material-file-reader"]')).toBeNull();
  });

  test("a missing part on open names the store and leaves the card", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    mocks.read.mockResolvedValue({ info, part: null });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      color: "danger",
      message: "Coach.Training.Materials.File.Error.NotFound",
    });
    expect(document.querySelector('[data-testid="training-material-file-reader"]')).toBeNull();
    expect(byTestId("training-material-file-open")).not.toBeNull();
  });

  test("a missing later part on open names the store and leaves the card", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    mocks.read.mockImplementation(async (_id: string, part: number) => ({
      info,
      part: part === 1 ? { number: 1, label: "Part 1", text: "first", lineContinues: false } : null,
    }));
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      color: "danger",
      message: "Coach.Training.Materials.File.Error.NotFound",
    });
    expect(document.querySelector('[data-testid="training-material-file-reader"]')).toBeNull();
  });

  test("a missing part on a page turn names the store and keeps the current part", async () => {
    const info = file({ kind: "text", parts: 2, name: "notes.md" });
    mockTextParts(info, { 1: "first", 2: "second" });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    mocks.read.mockResolvedValue({ info, part: null });
    await act(async () => {
      byTestId("training-material-file-part-next")?.click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      color: "danger",
      message: "Coach.Training.Materials.File.Error.NotFound",
    });
    expect(document.querySelector('[data-testid="training-material-file-part"]')?.textContent).toBe(
      "first",
    );
  });

  test("a non-text file is read-only", async () => {
    const info = file({ kind: "pdf", parts: 1 });
    mocks.read.mockResolvedValue({
      info,
      part: { number: 1, label: "Page 1", text: "pdf text", lineContinues: false },
    });
    render({ file: info });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(document.querySelector('[data-testid="training-material-file-part"]')?.textContent).toBe(
      "pdf text",
    );
    expect(document.querySelector('[data-testid="training-material-file-editor"]')).toBeNull();
    expect(byTestId("training-material-file-save")).toBeNull();
    expect(mocks.save).not.toHaveBeenCalled();
  });

  test("a failed open names the store and leaves the card", async () => {
    mocks.read.mockRejectedValue(new CoachCommandError("storage"));
    render({ file: file() });
    await act(async () => {
      byTestId("training-material-file-open")?.click();
    });
    expect(mocks.notificationsShow).toHaveBeenCalledWith({
      color: "danger",
      message: "Coach.Training.Materials.File.Error.Storage",
    });
    expect(document.querySelector('[data-testid="training-material-file-reader"]')).toBeNull();
    expect(byTestId("training-material-file-open")).not.toBeNull();
  });
});
