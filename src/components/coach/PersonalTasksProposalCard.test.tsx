import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CalendarRange, PersonalTasksProposal, TrainingTask } from "@/bindings";
import { NotebookCommandError } from "@/platform/coach";
import {
  newPersonalConversation,
  type PersonalConversation,
  personalConversationAtom,
  type PersonalTasksProposalMessage,
} from "@/state/personalCoach";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { coachNotebookRevisionAtom } from "./coachPageState";

const mocks = vi.hoisted(() => ({
  notebookListCalendar: vi.fn(),
  notebookAddProposedTasks: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({ tauri: mocks }));

const { PersonalTasksProposalCard } = await import("./PersonalTasksProposalCard");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const PROPOSAL: PersonalTasksProposal = {
  reason: "A light week before your tournament.",
  tasks: [
    {
      date: "2026-12-12",
      title: "Write down thoughts on the game",
      minutes: 15,
      areaId: null,
      areaName: null,
      materialId: null,
      materialTitle: null,
      activity: null,
      games: null,
    },
    {
      date: "2026-12-10",
      title: "Tactics set",
      minutes: 30,
      areaId: "a1",
      areaName: "Tactics",
      materialId: "m1",
      materialTitle: "Woodpecker",
      activity: "chessriddle",
      games: null,
    },
    {
      date: "2026-12-10",
      title: "Endgame drill",
      minutes: null,
      areaId: null,
      areaName: null,
      materialId: null,
      materialTitle: null,
      activity: "onlineGames",
      games: 2,
    },
  ],
};

const RANGE: CalendarRange = {
  events: [
    {
      coachWritten: false,
      id: "open",
      kind: "tournament",
      title: "City Open",
      startDate: "2026-12-12",
      endDate: "2026-12-12",
      startTime: "10:00",
      endTime: null,
      location: "",
      note: "",
      repeatWeekly: false,
      repeatUntil: null,
      skippedDays: [],
      createdAt: 0,
      updatedAt: 0,
    },
  ],
  occurrences: [{ eventId: "open", startDate: "2026-12-12", endDate: "2026-12-12" }],
  tasks: [],
  trained: [],
  truncated: false,
};

function stored(date: string): TrainingTask {
  return {
    coachWritten: false,
    id: `t-${date}`,
    date,
    title: "x",
    minutes: null,
    areaId: null,
    areaName: null,
    materialId: null,
    materialTitle: null,
    done: false,
    comment: "",
    seriesId: null,
    activity: null,
    games: null,
    loggedGames: 0,
    loggedMinutes: null,
    doneMinutes: null,
    createdAt: 0,
    updatedAt: 0,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
  });
}

describe("PersonalTasksProposalCard", () => {
  let container: HTMLDivElement;
  let root: Root;
  let onShowCalendar: ReturnType<typeof vi.fn<(day: string) => void>>;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    onShowCalendar = vi.fn<(day: string) => void>();
    mocks.notebookListCalendar.mockResolvedValue(RANGE);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  function conversationWith(proposal: PersonalTasksProposalMessage): PersonalConversation {
    return {
      ...newPersonalConversation(),
      id: "conv-1",
      messages: [
        { id: "u1", role: "user", text: "Plan my week" },
        { id: "a1", role: "assistant", state: "completed", text: "Here.", tasksProposal: proposal },
      ],
    };
  }

  /** The card as the panel draws it: from the message in the conversation store. */
  async function render(proposal: PersonalTasksProposalMessage = PROPOSAL) {
    const store = createStore();
    store.set(personalConversationAtom, conversationWith(proposal));
    const draw = () => {
      const message = store.get(personalConversationAtom).messages[1];
      const current = message.role === "assistant" ? message.tasksProposal : undefined;
      root.render(
        <MantineProvider env="test">
          <Provider store={store}>
            {current && (
              <PersonalTasksProposalCard
                proposal={current}
                conversationId="conv-1"
                messageId="a1"
                onShowCalendar={onShowCalendar}
              />
            )}
          </Provider>
        </MantineProvider>,
      );
    };
    await act(async () => draw());
    store.sub(personalConversationAtom, () => {
      void act(async () => draw());
    });
    await flush();
    return store;
  }

  const q = (id: string) => container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  const boxes = () => [
    ...container.querySelectorAll<HTMLInputElement>(
      '[data-testid="personal-coach-tasks-proposal-task"] input, input[data-testid="personal-coach-tasks-proposal-task"]',
    ),
  ];
  async function click(el: Element | null) {
    expect(el).toBeTruthy();
    await act(async () => (el as HTMLElement).click());
    await flush();
  }

  test("tasks are grouped by day with the day's dates, all kept", async () => {
    await render();
    expect(mocks.notebookListCalendar).toHaveBeenCalledWith({
      startDate: "2026-12-10",
      endDate: "2026-12-12",
    });
    const days = [
      ...container.querySelectorAll('[data-testid="personal-coach-tasks-proposal-day"]'),
    ];
    expect(days).toHaveLength(2);
    expect(days[0].textContent).toContain("Tactics set");
    expect(days[0].textContent).toContain("Woodpecker");
    expect(days[0].textContent).toContain("Endgame drill");
    expect(days[0].textContent).toContain("Coach.Training.Task.GamesPlanned");
    expect(days[1].textContent).not.toContain("Coach.Training.Task.GamesPlanned");
    expect(days[0].querySelector('[data-testid="personal-coach-tasks-proposal-event"]')).toBeNull();
    expect(
      days[1].querySelector('[data-testid="personal-coach-tasks-proposal-event"]')?.textContent,
    ).toBe("10:00 City Open");
    expect(container.textContent).toContain("A light week before your tournament.");
    expect(boxes().every((box) => box.checked)).toBe(true);
  });

  test("Add sends the kept tasks once, marks the answer and shows Show in calendar", async () => {
    const store = await render();
    const pending = deferred<TrainingTask[]>();
    mocks.notebookAddProposedTasks.mockReturnValueOnce(pending.promise);
    // Leave out the task on the 12th.
    const tournamentDay = boxes().find((box) =>
      box.getAttribute("aria-label")?.startsWith("Write down"),
    )!;
    await click(tournamentDay);
    await click(q("personal-coach-tasks-proposal-add"));
    await click(q("personal-coach-tasks-proposal-add"));
    expect(mocks.notebookAddProposedTasks).toHaveBeenCalledTimes(1);
    expect(mocks.notebookAddProposedTasks).toHaveBeenCalledWith([
      {
        date: "2026-12-10",
        title: "Tactics set",
        minutes: 30,
        areaId: "a1",
        materialId: "m1",
        activity: "chessriddle",
        games: null,
      },
      {
        date: "2026-12-10",
        title: "Endgame drill",
        minutes: null,
        areaId: null,
        materialId: null,
        activity: "onlineGames",
        games: 2,
      },
    ]);

    await act(async () => pending.resolve([stored("2026-12-10"), stored("2026-12-10")]));
    await flush();
    const message = store.get(personalConversationAtom).messages[1];
    expect(message.role === "assistant" && message.tasksProposal?.added).toEqual({
      count: 2,
      firstDay: "2026-12-10",
    });
    expect(store.get(coachNotebookRevisionAtom)).toBe(1);
    expect(q("personal-coach-tasks-proposal-add")).toBeNull();
    expect(q("personal-coach-tasks-proposal-added")?.textContent).toBe(
      "PersonalCoach.TasksProposal.Added",
    );
    expect(boxes().every((box) => box.disabled)).toBe(true);
    await click(q("personal-coach-tasks-proposal-show"));
    expect(onShowCalendar).toHaveBeenCalledWith("2026-12-10");
  });

  test("a failed add says why and leaves the button ready; a cancel says nothing", async () => {
    const store = await render();
    mocks.notebookAddProposedTasks.mockRejectedValueOnce(new NotebookCommandError("full"));
    await click(q("personal-coach-tasks-proposal-add"));
    expect(q("personal-coach-tasks-proposal-error")?.textContent).toBe(
      "Coach.Training.Error.TasksFull",
    );
    expect(q("personal-coach-tasks-proposal-add")).not.toBeNull();

    mocks.notebookAddProposedTasks.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await click(q("personal-coach-tasks-proposal-add"));
    expect(q("personal-coach-tasks-proposal-error")).toBeNull();
    const message = store.get(personalConversationAtom).messages[1];
    expect(message.role === "assistant" && message.tasksProposal?.added).toBeUndefined();
    expect(store.get(coachNotebookRevisionAtom)).toBe(0);
  });

  test("an add that ends after the card is gone still marks the answer", async () => {
    const store = await render();
    const pending = deferred<TrainingTask[]>();
    mocks.notebookAddProposedTasks.mockReturnValueOnce(pending.promise);
    await click(q("personal-coach-tasks-proposal-add"));
    await act(async () => root.render(<></>));
    await act(async () =>
      pending.resolve([stored("2026-12-12"), stored("2026-12-10"), stored("2026-12-10")]),
    );
    await flush();
    const message = store.get(personalConversationAtom).messages[1];
    expect(message.role === "assistant" && message.tasksProposal?.added).toEqual({
      count: 3,
      firstDay: "2026-12-10",
    });
  });

  test("no add without a kept task", async () => {
    await render();
    for (const box of boxes()) await click(box);
    expect(q("personal-coach-tasks-proposal-add")?.hasAttribute("disabled")).toBe(true);
  });

  test("a task left out stays left out when the card is mounted again", async () => {
    const store = await render();
    const current = () => {
      const message = store.get(personalConversationAtom).messages[1];
      return message.role === "assistant" ? message.tasksProposal : undefined;
    };
    const checkedTitles = () =>
      boxes()
        .filter((box) => box.checked)
        .map((box) => box.getAttribute("aria-label"));
    await click(boxes().find((box) => box.getAttribute("aria-label") === "Tactics set")!);
    expect(checkedTitles()).toEqual(["Endgame drill", "Write down thoughts on the game"]);

    await act(async () => root.unmount());
    root = createRoot(container);
    await render(current());
    expect(checkedTitles()).toEqual(["Endgame drill", "Write down thoughts on the game"]);
    mocks.notebookAddProposedTasks.mockResolvedValueOnce([
      stored("2026-12-12"),
      stored("2026-12-10"),
    ]);
    await click(q("personal-coach-tasks-proposal-add"));
    expect(
      mocks.notebookAddProposedTasks.mock.calls[0][0].map((task: { title: string }) => task.title),
    ).toEqual(["Write down thoughts on the game", "Endgame drill"]);
    // The result still shows which tasks were added.
    expect(checkedTitles()).toEqual(["Endgame drill", "Write down thoughts on the game"]);
  });

  test("dates that cannot be read are named with Try again instead of days without them", async () => {
    mocks.notebookListCalendar.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await render();
    expect(q("personal-coach-tasks-proposal-read-error")?.textContent).toContain(
      "PersonalCoach.TasksProposal.DatesUnreadable",
    );
    expect(container.querySelector('[data-testid="personal-coach-tasks-proposal-day"]')).toBeNull();
    expect(q("personal-coach-tasks-proposal-add")).toBeNull();
    await click(q("personal-coach-tasks-proposal-read-error")!.querySelector("button"));
    expect(q("personal-coach-tasks-proposal-read-error")).toBeNull();
    expect(q("personal-coach-tasks-proposal-add")).not.toBeNull();
  });

  test("a broken store says why, without Try again", async () => {
    mocks.notebookListCalendar.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    await render();
    const error = q("personal-coach-tasks-proposal-read-error");
    expect(error?.textContent).toBe("Coach.Notebook.Error.Damaged");
    expect(error?.querySelector("button")).toBeNull();
    expect(q("personal-coach-tasks-proposal-add")).toBeNull();
  });

  test("a card mounted again while its add runs cannot add a second time", async () => {
    const store = await render();
    const pending = deferred<TrainingTask[]>();
    mocks.notebookAddProposedTasks.mockReturnValueOnce(pending.promise);
    await click(q("personal-coach-tasks-proposal-add"));
    const current = () => {
      const message = store.get(personalConversationAtom).messages[1];
      return message.role === "assistant" ? message.tasksProposal : undefined;
    };
    expect(current()?.adding).toBe(true);

    // The dock closes and opens again: a new card for the same answer.
    await act(async () => root.unmount());
    root = createRoot(container);
    await render(current() ?? PROPOSAL);
    expect(q("personal-coach-tasks-proposal-add")?.hasAttribute("disabled")).toBe(true);
    await click(q("personal-coach-tasks-proposal-add"));
    expect(mocks.notebookAddProposedTasks).toHaveBeenCalledTimes(1);
  });

  test("an answer whose tasks were added shows only the result", async () => {
    await render({ ...PROPOSAL, added: { count: 3, firstDay: "2026-12-10" } });
    expect(q("personal-coach-tasks-proposal-add")).toBeNull();
    expect(q("personal-coach-tasks-proposal-show")).not.toBeNull();
    expect(boxes().every((box) => box.disabled)).toBe(true);
  });
});
