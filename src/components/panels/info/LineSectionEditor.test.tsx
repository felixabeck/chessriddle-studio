import { notifications } from "@mantine/notifications";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle } from "@/bindings";
import LineSectionEditor, { type LineMenuTarget } from "./LineSectionEditor";

const mocks = vi.hoisted(() => ({
  readFileGame: vi.fn(),
  setFileGameSection: vi.fn(),
  setFileTrainingPaused: vi.fn(),
  scanBlockingTabs: vi.fn(),
  tabs: [] as unknown[],
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { tab?: string }) => (options?.tab ? `${key} ${options.tab}` : key),
  }),
}));
vi.mock("jotai", async () => ({
  ...(await vi.importActual<typeof import("jotai")>("jotai")),
  useAtomValue: () => mocks.tabs,
}));
vi.mock("@/state/atoms", () => ({ tabsAtom: {} }));
vi.mock("@/state/quitGate", () => ({ scanBlockingTabs: mocks.scanBlockingTabs }));
vi.mock("@/utils/files", () => ({
  readFileGame: mocks.readFileGame,
  setFileGameSection: mocks.setFileGameSection,
  setFileTrainingPaused: mocks.setFileTrainingPaused,
}));
vi.mock("@/components/library/presentation", () => ({ libraryButtonProps: {} }));
vi.mock("@/components/common/AppModal", () => ({
  default: ({ children, title }: any) => (
    <div role="dialog" aria-label={title}>
      {children}
    </div>
  ),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("@mantine/core", () => {
  const Menu = ({ children }: any) => <div>{children}</div>;
  Menu.Target = ({ children }: any) => <>{children}</>;
  Menu.Dropdown = ({ children }: any) => <div>{children}</div>;
  Menu.Item = ({ children, onClick }: any) => <button onClick={onClick}>{children}</button>;
  return {
    Menu,
    Button: ({ children, type, disabled }: any) => (
      <button type={type} disabled={disabled}>
        {children}
      </button>
    ),
    Stack: ({ children }: any) => <div>{children}</div>,
    TextInput: ({ value, onChange }: any) => <input value={value} onChange={onChange} />,
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const file: FileWorkspaceHandle = { id: { id: "file" }, kind: "fileWorkspace" };
const pgn = '[Event "A"]\n\n1. e4 *\n';
const target: LineMenuTarget = {
  index: 3,
  section: undefined,
  stamp: "s1",
  revision: "r1",
  x: 1,
  y: 2,
  nameFirst: false,
  sections: true,
};

let host: HTMLDivElement;
let root: Root;
const onClose = vi.fn();
const onSaved = vi.fn();
const onRefresh = vi.fn();
const onTrainingSaved = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.tabs = [];
  mocks.scanBlockingTabs.mockReturnValue([]);
  mocks.readFileGame.mockResolvedValue({ pgn, stamp: "s1", revision: "r1", present: true });
  mocks.setFileGameSection.mockResolvedValue({ stamp: "s2", revision: "r2" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

async function render(value: LineMenuTarget = target, onRename?: () => void) {
  await act(async () => {
    root.render(
      <LineSectionEditor
        file={file}
        target={value}
        onClose={onClose}
        onSaved={onSaved}
        onRefresh={onRefresh}
        onRename={onRename}
        onTrainingSaved={onTrainingSaved}
      />,
    );
  });
}

async function clickItem(label: string) {
  const item = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === label);
  expect(item).toBeDefined();
  await act(async () => item!.click());
}

async function typeName(value: string) {
  const input = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    host.querySelector("form")!.requestSubmit();
  });
}

test("a line without a section only offers starting one", async () => {
  await render();
  expect(host.textContent).toBe("Files.LineSection.Start");
});

test("a chapter can be trained, and with a named section that section", async () => {
  const onTrain = vi.fn();
  const show = (section: string | undefined) =>
    act(async () =>
      root.render(
        <LineSectionEditor
          file={file}
          target={{ ...target, section, sections: false }}
          onClose={onClose}
          onSaved={onSaved}
          onRefresh={onRefresh}
          onTrain={onTrain}
        />,
      ),
    );
  // An unnamed section is a gap in the list, not something to train.
  for (const section of [undefined, ""]) {
    await show(section);
    expect(host.textContent).toBe("Files.Folder.Train");
  }
  await clickItem("Files.Folder.Train");
  await show("1.d4");
  await clickItem("Files.LineSection.Train");
  expect(onTrain.mock.calls).toEqual([["chapter"], ["section"]]);
});

test("a line with a section offers renaming and removal", async () => {
  await render({ ...target, section: "" });
  expect(host.textContent).toBe("Files.LineSection.RenameFiles.LineSection.Remove");
});

test("renaming the chapter comes first, and alone where sections are fixed", async () => {
  const rename = vi.fn();
  await render(target, rename);
  expect(host.textContent).toBe("GameNameModal.RenameLineFiles.LineSection.Start");
  await clickItem("GameNameModal.RenameLine");
  expect(rename).toHaveBeenCalledOnce();
  await render({ ...target, section: "S", sections: false }, rename);
  expect(host.textContent).toBe("GameNameModal.RenameLine");
});

test("a gesture that already chose to start a section opens the name dialog directly", async () => {
  await render({ ...target, nameFirst: true });
  expect(host.textContent).not.toContain("Files.LineSection.Start");
  await typeName("mit g3");
  await submit();
  expect(mocks.setFileGameSection).toHaveBeenCalledExactlyOnceWith(file, 3, "mit g3", "s1", "r1");
});

test("saving calls the native editor with the listed stamp and revision and reports the new identity", async () => {
  await render();
  await clickItem("Files.LineSection.Start");
  await typeName("mit g3");
  await submit();
  expect(mocks.setFileGameSection).toHaveBeenCalledExactlyOnceWith(file, 3, "mit g3", "s1", "r1");
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(3, "mit g3", { stamp: "s2", revision: "r2" });
  expect(onClose).toHaveBeenCalledOnce();
});

test("an empty name saves an unnamed section", async () => {
  await render();
  await clickItem("Files.LineSection.Start");
  await submit();
  expect(mocks.setFileGameSection.mock.calls[0][2]).toBe("");
  expect(onSaved.mock.calls[0][1]).toBe("");
});

test("removing rewrites the line without the tag", async () => {
  mocks.readFileGame.mockResolvedValue({
    pgn: '[Event "A"]\n[Section "x"]\n\n1. e4 *\n',
    stamp: "s1",
    revision: "r1",
    present: true,
  });
  await render({ ...target, section: "x" });
  await clickItem("Files.LineSection.Remove");
  expect(mocks.setFileGameSection).toHaveBeenCalledExactlyOnceWith(file, 3, null, "s1", "r1");
  expect(onSaved.mock.calls[0][1]).toBeUndefined();
});

test.each([
  ["a line no longer in the file", { pgn: "", stamp: "s1", revision: "r1", present: false }],
  [
    "a line too large to rewrite",
    { pgn: "", stamp: "s1", revision: "r1", present: true, omission: "tooLarge" },
  ],
])("refuses %s without writing", async (_name, game) => {
  mocks.readFileGame.mockResolvedValue(game);
  await render();
  await clickItem("Files.LineSection.Start");
  await submit();
  expect(mocks.setFileGameSection).not.toHaveBeenCalled();
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

test("a stale refusal from the write refreshes the list", async () => {
  mocks.setFileGameSection.mockRejectedValue({
    tag: "backend-error",
    category: "stale-game",
    message: "stale",
  });
  await render();
  await clickItem("Files.LineSection.Start");
  await submit();
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

test("the write pins the listed line's identity, not what the read returned", async () => {
  mocks.readFileGame.mockResolvedValue({ pgn, stamp: "now", revision: "now", present: true });
  await render();
  await clickItem("Files.LineSection.Start");
  await submit();
  expect(mocks.setFileGameSection).toHaveBeenCalledExactlyOnceWith(file, 3, "", "s1", "r1");
});

test("a name of only spaces is reported as the unnamed section it was saved as", async () => {
  await render();
  await clickItem("Files.LineSection.Start");
  await typeName("   ");
  await submit();
  expect(mocks.setFileGameSection.mock.calls[0][2]).toBe("   ");
  expect(onSaved.mock.calls[0][1]).toBe("");
});

test("reports the normalized name while sending the value to the native editor", async () => {
  await render({ ...target, nameFirst: true });
  await typeName("  a   b  ");
  await submit();
  expect(mocks.setFileGameSection).toHaveBeenCalledExactlyOnceWith(
    file,
    3,
    "  a   b  ",
    "s1",
    "r1",
  );
  expect(onSaved).toHaveBeenCalledExactlyOnceWith(3, "a b", { stamp: "s2", revision: "r2" });
});

test("a write that landed despite an error refreshes the list", async () => {
  mocks.setFileGameSection.mockRejectedValue({
    tag: "backend-error",
    category: "durability",
    message: "uncertain",
  });
  await render();
  await clickItem("Files.LineSection.Start");
  await submit();
  expect(onRefresh).toHaveBeenCalledOnce();
  expect(onSaved).not.toHaveBeenCalled();
  expect(onClose).toHaveBeenCalledOnce();
});

test("refuses while this line has unsaved changes in an open tab", async () => {
  const lineTab = {
    gameOrigin: { kind: "file", gameNumber: 3, file: { handle: file } },
  };
  const otherLineTab = {
    gameOrigin: { kind: "file", gameNumber: 4, file: { handle: file } },
  };
  mocks.tabs = [lineTab, otherLineTab];
  mocks.scanBlockingTabs.mockReturnValue([{ value: "tab", name: "Line 5" }]);
  await render();
  await clickItem("Files.LineSection.Start");
  await submit();
  expect(mocks.scanBlockingTabs).toHaveBeenCalledExactlyOnceWith([lineTab]);
  expect(mocks.readFileGame).not.toHaveBeenCalled();
  expect(mocks.setFileGameSection).not.toHaveBeenCalled();
  expect(vi.mocked(notifications.show).mock.calls[0][0].message).toBe(
    "Files.LineSection.UnsavedTabNamed Line 5",
  );
  expect(onClose).toHaveBeenCalledOnce();
});

test("refuses while the file's tree tab has unsaved changes, naming it (f-20261212-08)", async () => {
  const treeTab = {
    value: "tree",
    name: "Repertoire",
    gameOrigin: { kind: "repertoireTree", file: { handle: file } },
  };
  const otherLineTab = {
    gameOrigin: { kind: "file", gameNumber: 4, file: { handle: file } },
  };
  mocks.tabs = [otherLineTab, treeTab];
  mocks.scanBlockingTabs.mockImplementation((tabs: { value?: string; name?: string }[]) =>
    tabs.map((tab) => ({ value: tab.value, name: tab.name })),
  );
  await render();
  await clickItem("Files.LineSection.Start");
  await submit();
  expect(mocks.scanBlockingTabs).toHaveBeenCalledExactlyOnceWith([treeTab]);
  expect(mocks.setFileGameSection).not.toHaveBeenCalled();
  expect(vi.mocked(notifications.show).mock.calls[0][0].message).toBe(
    "Files.LineSection.UnsavedTabNamed Repertoire",
  );
});

test("a list without the pause offers no pause item", async () => {
  await render();
  const labels = Array.from(host.querySelectorAll("button")).map((b) => b.textContent);
  expect(labels).not.toContain("Files.TrainingPause.Pause");
  expect(labels).not.toContain("Files.TrainingPause.Resume");
});

test.each([
  { paused: false, item: "Files.TrainingPause.Pause" },
  { paused: true, item: "Files.TrainingPause.Resume" },
])(
  "$item writes the chapter at the list's stamp and revision and shows it",
  async ({ paused, item }) => {
    mocks.setFileTrainingPaused.mockResolvedValue({
      revision: "r2",
      stamps: ["a", "b", "c", "s2"],
    });
    await render({ ...target, trainingPaused: paused });
    await clickItem(item);
    expect(mocks.setFileTrainingPaused).toHaveBeenCalledExactlyOnceWith(
      file,
      "r1",
      [{ n: 3, stamp: "s1" }],
      !paused,
    );
    expect(onTrainingSaved).toHaveBeenCalledExactlyOnceWith(3, !paused, {
      stamp: "s2",
      revision: "r2",
    });
    expect(onRefresh).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  },
);

test("a pause written but not read back has the list read the file again", async () => {
  mocks.setFileTrainingPaused.mockResolvedValue({ revision: null, stamps: null });
  await render({ ...target, trainingPaused: false });
  await clickItem("Files.TrainingPause.Pause");
  expect(onTrainingSaved).not.toHaveBeenCalled();
  expect(onRefresh).toHaveBeenCalledOnce();
});

test("an open tab with unsaved changes to the chapter blocks the pause", async () => {
  mocks.tabs = [
    {
      value: "tab-1",
      name: "Najdorf",
      gameOrigin: { kind: "file", gameNumber: 3, file: { handle: file } },
    },
  ];
  mocks.scanBlockingTabs.mockReturnValue([{ value: "tab-1", name: "Najdorf" }]);
  await render({ ...target, trainingPaused: false });
  await clickItem("Files.TrainingPause.Pause");
  expect(mocks.setFileTrainingPaused).not.toHaveBeenCalled();
  expect(notifications.show).toHaveBeenCalledWith(
    expect.objectContaining({ message: "Files.LineSection.UnsavedTabNamed Najdorf" }),
  );
});
