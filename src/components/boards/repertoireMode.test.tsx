import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "@/i18n";
import { removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import { closeTreeStore, createTreeStore, type TreeStore } from "@/state/store/tree";
import { tabStorage } from "@/state/store/tabStorage";
import type { Tab } from "@/state/workspaceTypes";
import { installMatchMediaStub } from "@/tests/matchMedia";
import {
  ReadMovesNotice,
  readCommandOutcome,
  RepertoireModeControl,
  useRepertoireMode,
  watchReadCommands,
} from "./repertoireMode";

const saves = vi.hoisted(() => ({
  saveToFile: vi.fn(),
}));
const notices = vi.hoisted(() => ({ notify: vi.fn() }));

vi.mock("@/utils/tabs", () => ({ saveToFile: saves.saveToFile }));
vi.mock("@/components/files/notifyError", () => ({ notifyUnlessCancelled: notices.notify }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, string>) =>
      options?.move || options?.moves ? `${key}:${options.move ?? options.moves}` : key,
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const TAB = "read-mode-tab";
const tab = { value: TAB } as Tab;
const actions = { getTab: () => tab, updateTab: vi.fn() };
let host: HTMLDivElement;
let root: Root;
let store: TreeStore;
let unwatch: () => void;

/** 1. e4 (1. d4) e5, saved and in Read at 1. e4. */
function readStore(mode: "read" | "edit" = "read") {
  const created = createTreeStore(TAB);
  created.getState().makeMoves({ payload: ["e4", "e5"] });
  created.getState().goToMove([]);
  created.getState().makeMove({ payload: "d4" });
  created.getState().goToMove([0]);
  created.getState().save("a".repeat(64));
  created.getState().setEditMode(mode);
  return created;
}

const sans = () => store.getState().root.children.map((child) => child.san);

beforeEach(() => {
  saves.saveToFile.mockReset();
  notices.notify.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = readStore();
  unwatch = watchReadCommands(store, TAB, actions);
});

afterEach(async () => {
  unwatch();
  await act(async () => root.unmount());
  host.remove();
  closeTreeStore(TAB);
  removeFileFreshness(TAB);
  tabStorage.remove(TAB);
  vi.restoreAllMocks();
});

describe("a command made in Read", () => {
  test("is saved at once, whatever the autosave setting", async () => {
    saves.saveToFile.mockImplementation(async () => {
      store.getState().save("b".repeat(64));
      return "saved";
    });
    store.getState().deleteMove([1]);
    expect(store.getState().readCommandSave).not.toBeNull();
    expect(await readCommandOutcome(store)).toEqual({ kind: "saved" });
    expect(saves.saveToFile).toHaveBeenCalledOnce();
    expect(saves.saveToFile.mock.calls[0][0]).toMatchObject({ store, skipIfClean: true });
    expect(store.getState().dirty).toBe(false);
    expect(store.getState().readCommandSave).toBeNull();
    expect(sans()).toEqual(["e4"]);
  });

  test("a reorder of named positions is a command, saved at once", async () => {
    saves.saveToFile.mockImplementation(async () => {
      store.getState().save("b".repeat(64));
      return "saved";
    });
    store.getState().setPositionName([0], "Open");
    expect(await readCommandOutcome(store)).toEqual({ kind: "saved" });
    store.getState().setPositionName([1], "Queen pawn");
    expect(await readCommandOutcome(store)).toEqual({ kind: "saved" });
    store.getState().setPositionOrder([[1], [0]]);
    expect(await readCommandOutcome(store)).toEqual({ kind: "saved" });
    expect(saves.saveToFile).toHaveBeenCalledTimes(3);
    expect(store.getState().root.children.map((child) => child.positionOrder)).toEqual([2, 1]);
    expect(store.getState().dirty).toBe(false);
  });

  test("is taken back with the reason shown when its save fails before writing", async () => {
    const failure = { category: "validation", message: "Refused" };
    saves.saveToFile.mockResolvedValue({ status: "failed", error: failure });
    store.getState().deleteMove([1]);
    expect(await readCommandOutcome(store)).toEqual({ kind: "taken-back", error: failure });
    expect(sans()).toEqual(["e4", "d4"]);
    expect(store.getState().dirty).toBe(false);
    expect(store.getState().readCommandSave).toBeNull();
    expect(notices.notify).toHaveBeenCalledOnce();
    expect(notices.notify.mock.calls[0][1]).toBe(failure);
  });

  test("is taken back when the save is refused because the file changed", async () => {
    // A stale stamp or a native conflict error: the freshness gate puts its bar above the board,
    // the save still ends here.
    vi.spyOn(i18n, "t").mockImplementation(((k: string) => k) as never);
    saves.saveToFile.mockResolvedValue("conflict");
    store.getState().deleteMove([1]);
    const outcome = await readCommandOutcome(store);
    expect(outcome?.kind).toBe("taken-back");
    // The refusal names the reason (the file changed) for the notice and for a waiting dialog.
    const reason = outcome?.kind === "taken-back" ? outcome.error : undefined;
    expect(reason).toBeInstanceOf(Error);
    expect((reason as Error).message).toBe("Repertoire.Mode.FileChanged");
    expect(notices.notify.mock.calls[0][1]).toBe(reason);
    expect(sans()).toEqual(["e4", "d4"]);
    expect(notices.notify).toHaveBeenCalledOnce();
  });

  test.each([
    ["the game or its file is gone", "unavailable", undefined, "FileFreshness.Unavailable_tree"],
    [
      "the file holds content Studio cannot keep",
      "conflict",
      "lossy-source",
      "FileFreshness.LossySource_chapter",
    ],
  ] as const)(
    "names the reason when the save is refused because %s",
    async (_case, state, conflictReason, key) => {
      vi.spyOn(i18n, "t").mockImplementation(((k: string, options?: { context?: string }) =>
        options?.context ? `${k}_${options.context}` : k) as never);
      saves.saveToFile.mockImplementation(async () => {
        setFileFreshness(TAB, state, conflictReason ? { conflictReason } : {});
        return "conflict";
      });
      store.getState().deleteMove([1]);
      const outcome = await readCommandOutcome(store);
      expect(outcome?.kind).toBe("taken-back");
      const reason = outcome?.kind === "taken-back" ? outcome.error : undefined;
      expect(reason).toBeInstanceOf(Error);
      expect((reason as Error).message).toBe(key);
      expect(sans()).toEqual(["e4", "d4"]);
    },
  );

  test("is kept and left to the unverified handling when the write's outcome is unknown", async () => {
    saves.saveToFile.mockImplementation(async (args: { onUncertainWrite?: () => void }) => {
      args.onUncertainWrite?.();
      return "conflict";
    });
    store.getState().deleteMove([1]);
    expect(await readCommandOutcome(store)).toEqual({ kind: "uncertain" });
    expect(sans()).toEqual(["e4"]);
    expect(store.getState().dirty).toBe(true);
    expect(notices.notify).not.toHaveBeenCalled();
  });

  test("blocks the next command until its save ends", async () => {
    let finish!: (result: string) => void;
    saves.saveToFile.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = (result) => {
            store.getState().save("c".repeat(64));
            resolve(result);
          };
        }),
    );
    store.getState().deleteMove([1]);
    store.getState().deleteMove([0, 0]);
    expect(store.getState().root.children[0].children.map((child) => child.san)).toEqual(["e5"]);
    expect(saves.saveToFile).toHaveBeenCalledOnce();
    finish("saved");
    await readCommandOutcome(store);
    store.getState().deleteMove([0, 0]);
    expect(store.getState().root.children[0].children).toEqual([]);
  });

  test("is kept when a reload of the same game ended its save before it failed", async () => {
    let finish!: (result: unknown) => void;
    saves.saveToFile.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    store.getState().deleteMove([1]);
    // A reload of the same game ends the save: its take-back must not overwrite the reload.
    store.getState().installStoredGame({ ...store.getState(), linkedSource: null });
    finish({ status: "failed", error: { category: "validation", message: "x" } });
    expect(await readCommandOutcome(store)).toEqual({ kind: "kept" });
    expect(sans()).toEqual(["e4"]);
  });

  test.each(["cancelled", "superseded"])(
    "is kept, never reported as saved, when its save ends %s",
    async (result) => {
      saves.saveToFile.mockResolvedValue(result);
      store.getState().deleteMove([1]);
      expect(await readCommandOutcome(store)).toEqual({ kind: "kept" });
      expect(sans()).toEqual(["e4"]);
      expect(store.getState().readCommandSave).toBeNull();
      expect(notices.notify).not.toHaveBeenCalled();
    },
  );

  test("is taken back after the board that started it unmounted", async () => {
    let finish!: (result: unknown) => void;
    saves.saveToFile.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    store.getState().deleteMove([1]);
    // The freshness panel or a tab switch unmounts the board while the save runs.
    unwatch();
    finish({ status: "failed", error: { category: "validation", message: "Refused" } });
    expect((await readCommandOutcome(store))?.kind).toBe("taken-back");
    expect(sans()).toEqual(["e4", "d4"]);
    expect(store.getState().dirty).toBe(false);
  });

  test("an edit in Edit is not saved by the Read path", () => {
    store.getState().setEditMode("edit");
    store.getState().deleteMove([1]);
    expect(saves.saveToFile).not.toHaveBeenCalled();
  });
});

function ModeProbe({ target, treeTab }: { target: TreeStore; treeTab: boolean }) {
  const mode = useRepertoireMode(target, treeTab);
  return <span data-mode={String(mode)} />;
}

async function render(node: React.ReactNode) {
  await act(async () => root.render(<MantineProvider>{node}</MantineProvider>));
}

describe("the mode of a tab", () => {
  test("a clean tree tab opens in Read, one with unsaved changes in Edit", async () => {
    const clean = createTreeStore();
    await render(<ModeProbe target={clean} treeTab />);
    expect(clean.getState().editMode).toBe("read");

    const unsaved = createTreeStore();
    unsaved.getState().makeMove({ payload: "e4" });
    await render(<ModeProbe target={unsaved} treeTab />);
    expect(unsaved.getState().editMode).toBe("edit");
  });

  test("any other tab has no mode, and a tab that stops being a tree tab loses it", async () => {
    const other = createTreeStore();
    await render(<ModeProbe target={other} treeTab={false} />);
    expect(other.getState().editMode).toBeNull();
    other.getState().setEditMode("read");
    await render(<ModeProbe target={other} treeTab={false} />);
    expect(other.getState().editMode).toBeNull();
  });
});

describe("Edit and Done", () => {
  test("Edit switches the mode; Done on a clean tree returns to Read without saving", async () => {
    const save = vi.fn();
    await render(<RepertoireModeControl store={store} save={save} />);
    await act(async () => host.querySelector<HTMLButtonElement>("[data-repertoire-mode]")!.click());
    expect(store.getState().editMode).toBe("edit");
    await act(async () => host.querySelector<HTMLButtonElement>("[data-repertoire-mode]")!.click());
    expect(store.getState().editMode).toBe("read");
    expect(save).not.toHaveBeenCalled();
  });

  test("Done saves changes and stays in Edit with them when the save does not succeed", async () => {
    store.getState().setEditMode("edit");
    store.getState().makeMove({ payload: "c5" });
    const failingSave = vi.fn(async () => undefined);
    await render(<RepertoireModeControl store={store} save={failingSave} />);
    await act(async () => host.querySelector<HTMLButtonElement>("[data-repertoire-mode]")!.click());
    expect(failingSave).toHaveBeenCalledOnce();
    expect(store.getState().editMode).toBe("edit");
    expect(store.getState().dirty).toBe(true);
    expect(store.getState().getNode([0, 1])?.san).toBe("c5");

    const save = vi.fn(async () => store.getState().save());
    await render(<RepertoireModeControl store={store} save={save} />);
    await act(async () => host.querySelector<HTMLButtonElement>("[data-repertoire-mode]")!.click());
    expect(store.getState().editMode).toBe("read");
  });

  test("Done is disabled while its save runs, and a second click starts no second save", async () => {
    store.getState().setEditMode("edit");
    store.getState().makeMove({ payload: "c5" });
    let finish!: () => void;
    const save = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = () => {
            store.getState().save();
            resolve();
          };
        }),
    );
    await render(<RepertoireModeControl store={store} save={save} />);
    const done = () => host.querySelector<HTMLButtonElement>("[data-repertoire-mode]")!;
    await act(async () => done().click());
    expect(done().disabled).toBe(true);
    await act(async () => done().click());
    expect(save).toHaveBeenCalledOnce();
    await act(async () => finish());
    expect(store.getState().editMode).toBe("read");
  });

  test("Edit is disabled while a command made in Read is saved", async () => {
    store.getState().beginReadCommandSave();
    await render(<RepertoireModeControl store={store} save={vi.fn()} />);
    expect(host.querySelector<HTMLButtonElement>("[data-repertoire-mode]")!.disabled).toBe(true);
  });
});

describe("the notice of moves played beside the repertoire (row 75)", () => {
  const button = (label: string) =>
    [...host.querySelectorAll("button")].find((element) => element.textContent === label);
  const savedAtOnce = () =>
    saves.saveToFile.mockImplementation(async () => {
      store.getState().save("b".repeat(64));
      return "saved";
    });

  test("names the first trial move and adds the line in Read, saved at once", async () => {
    savedAtOnce();
    store.getState().makeMoves({ payload: ["c5", "Nf3"] });
    expect(store.getState().position).toEqual([0]);
    await render(<ReadMovesNotice store={store} />);
    expect(host.textContent).toContain("Repertoire.Mode.MoveNotHeld:c5");
    await act(async () => button("Repertoire.Mode.AddThisLine")!.click());
    expect(await readCommandOutcome(store)).toEqual({ kind: "saved" });
    expect(store.getState().editMode).toBe("read");
    expect(store.getState().position).toEqual([0, 1, 0]);
    expect(store.getState().currentNode().san).toBe("Nf3");
    expect(store.getState().dirty).toBe(false);
    expect(host.querySelector("[data-read-moves]")).toBeNull();
  });

  test("its close hides the notice and keeps the moves on the board", async () => {
    store.getState().makeMove({ payload: "c5" });
    await render(<ReadMovesNotice store={store} />);
    const close = host.querySelector<HTMLButtonElement>('button[aria-label="Common.Close"]')!;
    await act(async () => close.click());
    expect(host.querySelector("[data-read-moves]")).toBeNull();
    expect(store.getState().currentNode().san).toBe("c5");
  });

  test("its button is disabled while a command is being saved", async () => {
    store.getState().makeMove({ payload: "c5" });
    store.getState().beginReadCommandSave();
    await render(<ReadMovesNotice store={store} />);
    expect(button("Repertoire.Mode.AddThisLine")!.disabled).toBe(true);
  });

  test("a failed save takes the line back and offers it again", async () => {
    const failure = { category: "validation", message: "Refused" };
    saves.saveToFile.mockResolvedValue({ status: "failed", error: failure });
    store.getState().makeMove({ payload: "c5" });
    await render(<ReadMovesNotice store={store} />);
    await act(async () => button("Repertoire.Mode.AddThisLine")!.click());
    expect(await readCommandOutcome(store)).toEqual({ kind: "taken-back", error: failure });
    expect(sans()).toEqual(["e4", "d4"]);
    expect(store.getState().currentNode().san).toBe("c5");
    expect(host.textContent).toContain("Repertoire.Mode.MoveNotHeld:c5");
  });

  test("after the moves reach a position of the repertoire it offers the transposition", async () => {
    savedAtOnce();
    store.getState().setEditMode("edit");
    store.getState().goToMove([1]);
    store.getState().makeMoves({ payload: ["d5", "c4"] });
    store.getState().save("c".repeat(64));
    store.getState().setEditMode("read");
    store.getState().goToMove([]);
    store.getState().makeMoves({ payload: ["c4", "d5", "d4"] });
    expect(store.getState().position).toEqual([1, 0, 0]);
    await render(<ReadMovesNotice store={store} />);
    expect(host.textContent).toContain("Repertoire.Mode.ReachesRepertoire:1. c4 d5 2. d4");
    await act(async () => button("Repertoire.Mode.AddTransposition")!.click());
    expect(await readCommandOutcome(store)).toEqual({ kind: "saved" });
    expect(sans()).toEqual(["e4", "d4", "c4"]);
    expect(store.getState().position).toEqual([1, 0, 0]);
    expect(store.getState().editMode).toBe("read");
    expect(host.querySelector("[data-read-moves]")).toBeNull();
  });
});
