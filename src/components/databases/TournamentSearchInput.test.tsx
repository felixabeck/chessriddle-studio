import { MantineProvider } from "@mantine/core";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle, Event } from "@/bindings";
import { installMatchMediaStub } from "@/tests/matchMedia";

const mocks = vi.hoisted(() => ({ getTournaments: vi.fn(), notify: vi.fn() }));
vi.mock("@/utils/db", () => ({ NAME_SEARCH_DEBOUNCE_MS: 250 }));
vi.mock("@/platform/tauri", () => ({ tauri: { getTournaments: mocks.getTournaments } }));
vi.mock("@/components/files/notifyError", () => ({ notifyUnlessCancelled: mocks.notify }));
vi.mock("react-i18next", () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t }) };
});

import { tournamentLabel } from "./tournamentLabel";
import { TournamentSearchInput } from "./TournamentSearchInput";

installMatchMediaStub();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const database: DatabaseHandle = { id: { id: "db" }, kind: "database" };
function edition(id: number, name: string | null, year: number): Event {
  return {
    id,
    name,
    year,
    start_date: null,
    end_date: null,
    site: null,
    player_count: 2,
    game_count: 1,
    avg_elo: null,
  };
}

let container: HTMLDivElement;
let root: Root;
let committed: (number | undefined)[];

beforeEach(() => {
  vi.useFakeTimers();
  mocks.getTournaments.mockReset();
  mocks.notify.mockReset();
  committed = [];
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
});

function Controlled({ initial }: { initial?: number }) {
  const [value, setValue] = useState(initial);
  return (
    <TournamentSearchInput
      file={database}
      value={value}
      setValue={(next) => {
        committed.push(next);
        setValue(next);
      }}
    />
  );
}

async function render(initial?: number) {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Controlled initial={initial} />
      </MantineProvider>,
    ),
  );
}

function input() {
  return container.querySelector<HTMLInputElement>("input")!;
}

async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), text);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => vi.advanceTimersByTimeAsync(250));
}

test("labels an edition with its year and leaves an undated edition's year out", () => {
  expect(tournamentLabel(edition(1, "Annual", 2024))).toBe("Annual (2024)");
  expect(tournamentLabel(edition(2, "Annual", 0))).toBe("Annual");
});

test("editions of one name stay apart and the picked one sets its own id", async () => {
  const editions = [edition(11, "Annual", 2023), edition(12, "Annual", 2025), edition(13, null, 0)];
  // The native id filter answers with that one edition.
  mocks.getTournaments.mockImplementation(async (_file, query: { id?: number }) => ({
    data: query.id === undefined ? editions : editions.filter(({ id }) => id === query.id),
    count: null,
  }));
  await render();
  await type("annual");
  expect(mocks.getTournaments).toHaveBeenCalledExactlyOnceWith(
    database,
    expect.objectContaining({ name: "annual", options: expect.objectContaining({ page: 1 }) }),
    { signal: expect.any(AbortSignal) },
  );
  const options = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')];
  // A nameless edition is never offered.
  expect(options.map((option) => option.textContent)).toEqual(["Annual (2023)", "Annual (2025)"]);

  await act(async () => options[1].click());
  expect(committed).toEqual([12]);
  expect(input().value).toBe("Annual (2025)");
  // The picked label is already right: no second read that could fail and blank it.
  expect(mocks.getTournaments).toHaveBeenCalledTimes(1);
});

test("a stored id shows its edition's label through the id filter", async () => {
  mocks.getTournaments.mockResolvedValue({ data: [edition(12, "Annual", 2025)], count: null });
  await render(12);
  expect(mocks.getTournaments).toHaveBeenCalledExactlyOnceWith(
    database,
    expect.objectContaining({ id: 12, options: expect.objectContaining({ pageSize: 1 }) }),
    { signal: expect.any(AbortSignal) },
  );
  expect(input().value).toBe("Annual (2025)");
});

test("a late label for a replaced id is dropped and its request aborted", async () => {
  let resolveFirst!: (value: unknown) => void;
  let firstSignal!: AbortSignal;
  mocks.getTournaments.mockImplementationOnce(
    (_file, _query, options: { signal: AbortSignal }) =>
      new Promise((resolve) => {
        firstSignal = options.signal;
        resolveFirst = resolve;
      }),
  );
  await render(12);
  await type("Other");
  expect(firstSignal.aborted).toBe(true);
  expect(committed).toEqual([undefined]);
  await act(async () => resolveFirst({ data: [edition(12, "Annual", 2025)], count: null }));
  expect(input().value).toBe("Other");
});

test("the clear button removes the tournament filter", async () => {
  mocks.getTournaments.mockResolvedValue({ data: [edition(12, "Annual", 2025)], count: null });
  await render(12);
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Databases.Game.ClearEvent"]')!.click(),
  );
  expect(committed).toEqual([undefined]);
  expect(input().value).toBe("");
});

test("a stored id whose edition is gone or whose lookup fails leaves the field empty", async () => {
  mocks.getTournaments.mockResolvedValueOnce({ data: [edition(12, "Annual", 2025)], count: null });
  function Switching() {
    const [value, setValue] = useState<number | undefined>(12);
    return (
      <>
        <TournamentSearchInput file={database} value={value} setValue={setValue} />
        <button type="button" data-switch="missing" onClick={() => setValue(40)} />
        <button type="button" data-switch="failing" onClick={() => setValue(41)} />
      </>
    );
  }
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Switching />
      </MantineProvider>,
    ),
  );
  expect(input().value).toBe("Annual (2025)");

  mocks.getTournaments.mockResolvedValueOnce({ data: [], count: null });
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-switch="missing"]')!.click(),
  );
  expect(input().value).toBe("");

  mocks.getTournaments.mockRejectedValueOnce(new Error("read failed"));
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[data-switch="failing"]')!.click(),
  );
  expect(input().value).toBe("");
  expect(mocks.notify).toHaveBeenCalledOnce();
});

test("a failed suggestion search drops the earlier suggestions", async () => {
  mocks.getTournaments
    .mockResolvedValueOnce({ data: [edition(11, "Annual", 2023)], count: null })
    .mockRejectedValueOnce(new Error("read failed"));
  await render();
  await type("annual");
  expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(1);
  await type("annual x");
  expect(document.body.querySelectorAll('[role="option"]')).toHaveLength(0);
  expect(mocks.notify).toHaveBeenCalledOnce();
});

test("re-picking the chosen edition leaves no marker that would skip a later read of that id", async () => {
  const editions = [edition(11, "Annual", 2023), edition(12, "Annual", 2025)];
  mocks.getTournaments.mockImplementation(async (_file, query: { id?: number }) => ({
    data: query.id === undefined ? editions : editions.filter(({ id }) => id === query.id),
    count: null,
  }));
  let commit!: (value: number | undefined) => void;
  function External() {
    const [value, setValue] = useState<number | undefined>(12);
    commit = setValue;
    return <TournamentSearchInput file={database} value={value} setValue={setValue} />;
  }
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <External />
      </MantineProvider>,
    ),
  );
  expect(input().value).toBe("Annual (2025)");
  await type("annual");
  // Typing cleared the id; picking the same edition again sets it back.
  const option = [...document.body.querySelectorAll<HTMLElement>('[role="option"]')].find(
    (candidate) => candidate.textContent === "Annual (2025)",
  )!;
  await act(async () => option.click());
  await act(async () => option.click());
  await act(async () => commit(undefined));
  expect(input().value).toBe("");
  await act(async () => commit(12));
  expect(input().value).toBe("Annual (2025)");
});
