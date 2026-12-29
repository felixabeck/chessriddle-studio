import { RUNNING_TURN_IDENTITY } from "@/tests/runningTurn";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AiModelSelectionState } from "@/components/panels/coach/AiModelSelection";
import type { PersonalCoachSend } from "./usePersonalCoachSend";

const mocks = vi.hoisted(() => ({
  sendPersonalCoachMessage: vi.fn(),
  addWaitingQuestion: vi.fn(),
  stopReading: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "de-DE" } }),
}));

vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: "/coach" } }),
}));

vi.mock("@/state/personalCoachTurns", () => ({
  sendPersonalCoachMessage: mocks.sendPersonalCoachMessage,
  addWaitingQuestion: mocks.addWaitingQuestion,
}));

vi.mock("./coachReading", () => ({ stopReading: mocks.stopReading }));

const { usePersonalCoachSend } = await import("./usePersonalCoachSend");
const { personalCoachNoticeAcceptedAtom, personalRunningTurnAtom } =
  await import("@/state/personalCoach");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;
let latest: PersonalCoachSend;

function selection(model: string | null): AiModelSelectionState {
  return {
    chosen: {
      connection: { handle: "conn-1", label: "Provider" },
      model: model ? { id: model } : null,
      effort: "high",
    },
  } as unknown as AiModelSelectionState;
}

function Probe({ state }: { state: AiModelSelectionState }) {
  latest = usePersonalCoachSend(state);
  return null;
}

async function render(state: AiModelSelectionState) {
  await act(async () => {
    root.render(
      <Provider store={store}>
        <Probe state={state} />
      </Provider>,
    );
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createStore();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("usePersonalCoachSend", () => {
  test("sends with the chosen connection, model, effort, language and the open page", async () => {
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    await render(selection("model-a"));

    expect(latest.ready).toBe(true);
    act(() => latest.send("Help me build a training plan."));

    expect(mocks.sendPersonalCoachMessage).toHaveBeenCalledWith(store, {
      question: "Help me build a training plan.",
      connection: "conn-1",
      model: "model-a",
      effort: "high",
      language: "de-DE",
      page: "coach",
    });
    // An answer being read, or waiting for its downloads, is not heard over the new question.
    expect(mocks.stopReading).toHaveBeenCalledWith(store);
  });

  test("sends nothing without the player's agreement for the chosen connection", async () => {
    await render(selection("model-a"));

    expect(latest.connectionAccepted).toBe(false);
    expect(latest.ready).toBe(false);
    act(() => latest.send("Hello"));
    expect(mocks.sendPersonalCoachMessage).not.toHaveBeenCalled();
  });

  test("sends nothing without a model, while a turn runs, or for empty text", async () => {
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    await render(selection(null));
    expect(latest.ready).toBe(false);
    act(() => latest.send("Hello"));

    await render(selection("model-a"));
    act(() => latest.send(""));

    store.set(personalRunningTurnAtom, {
      question: "Earlier",
      text: "",
      activity: null,
      stopping: false,
      orphaned: false,
      ...RUNNING_TURN_IDENTITY,
    } as never);
    await render(selection("model-a"));
    expect(latest.running).toBe(true);
    act(() => latest.send("Hello"));

    expect(mocks.sendPersonalCoachMessage).not.toHaveBeenCalled();
    expect(mocks.stopReading).not.toHaveBeenCalled();
  });

  test("pictures alone are sent and wait; empty text without pictures does neither", async () => {
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    mocks.addWaitingQuestion.mockReturnValue(null);
    await render(selection("model-a"));
    const pictured = expect.objectContaining({ question: "", pictures: ["data:a"] });

    act(() => latest.send("", { pictures: ["data:a"] }));
    expect(mocks.sendPersonalCoachMessage).toHaveBeenCalledWith(store, pictured);
    expect(latest.wait("", ["data:a"])).toBeNull();
    expect(mocks.addWaitingQuestion).toHaveBeenCalledWith(store, pictured);

    act(() => latest.send("", { pictures: [] }));
    expect(latest.wait("", [])).toBe("notReady");
    expect(mocks.sendPersonalCoachMessage).toHaveBeenCalledOnce();
    expect(mocks.addWaitingQuestion).toHaveBeenCalledOnce();
  });

  test("wait hands the same request to the waiting line, with its pictures (2026-12-10)", async () => {
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    store.set(personalRunningTurnAtom, {
      question: "Earlier",
      text: "",
      activity: null,
      stopping: false,
      orphaned: false,
      ...RUNNING_TURN_IDENTITY,
    } as never);
    mocks.addWaitingQuestion.mockReturnValueOnce(null).mockReturnValueOnce("tooLong");
    await render(selection("model-a"));

    expect(latest.wait("And then?", ["data:a"])).toBeNull();
    expect(mocks.addWaitingQuestion).toHaveBeenCalledWith(store, {
      question: "And then?",
      pictures: ["data:a"],
      connection: "conn-1",
      model: "model-a",
      effort: "high",
      language: "de-DE",
      page: "coach",
    });
    // Only a question that really waits ends the reading of the last answer.
    expect(mocks.stopReading).toHaveBeenCalledExactlyOnceWith(store);
    expect(latest.wait("Too long")).toBe("tooLong");
    expect(mocks.sendPersonalCoachMessage).not.toHaveBeenCalled();

    await render(selection(null));
    expect(latest.wait("No model")).toBe("notReady");
    expect(mocks.stopReading).toHaveBeenCalledOnce();
    expect(mocks.addWaitingQuestion).toHaveBeenCalledTimes(2);
  });
});

describe("personalBoardSend", () => {
  test("on a move played beside a repertoire in Read the game, path and position agree (row 75)", async () => {
    const { personalBoardSend } = await import("./usePersonalCoachSend");
    const { createTreeStore } = await import("@/state/store/tree");
    const { getVariationLine } = await import("@/utils/chess");
    const { getNodeAtPath } = await import("@/utils/treeReducer");
    const tree = createTreeStore();
    tree.getState().makeMoves({ payload: ["e4", "e5"] });
    tree.getState().save();
    tree.getState().setEditMode("read");
    tree.getState().makeMove({ payload: "Nf3" });
    const send = personalBoardSend(
      store,
      { tab: "tab", tree, engine: { id: "engine" } as never, referenceDb: null },
      false,
    )!;
    expect(send.fen).toBe(tree.getState().currentNode().fen);
    expect(getNodeAtPath(send.root, send.path).fen).toBe(send.fen);
    expect(getVariationLine(send.root, send.path)).toEqual(["e2e4", "e7e5", "g1f3"]);
    // The tree itself is untouched.
    expect(tree.getState().root.children[0].children[0].children).toEqual([]);
  });

  test("names the game the tab holds, so a later step to another game is seen", async () => {
    const { personalBoardSend } = await import("./usePersonalCoachSend");
    const { createTreeStore } = await import("@/state/store/tree");
    const { tabsAtom } = await import("@/state/atoms");
    const tree = createTreeStore();
    const board = { tab: "tab", tree, engine: { id: "engine" } as never, referenceDb: null };
    const originAt = (gameId: number) => {
      store.set(tabsAtom, [
        {
          name: "Game",
          value: "tab",
          type: "analysis",
          gameOrigin: {
            kind: "database",
            database: { id: { id: "db-1" }, kind: "database" },
            gameId,
          },
        },
      ]);
      return personalBoardSend(store, board, false)!.origin;
    };
    expect(originAt(5)).toBeTruthy();
    expect(originAt(5)).toBe(originAt(5));
    expect(originAt(6)).not.toBe(originAt(5));
  });
});
