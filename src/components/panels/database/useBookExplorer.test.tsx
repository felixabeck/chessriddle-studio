import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type Cache, SWRConfig } from "swr";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ExplorerBook, OpeningBookPosition } from "@/bindings";
import { useBookExplorer } from "./useBookExplorer";

const readOpeningBook = vi.hoisted(() => vi.fn());
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/i18n", async (original) => ({
  ...(await original<typeof import("@/i18n")>()),
  default: { t: (key: string) => key },
}));
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return { ...actual, tauri: { ...actual.tauri, readOpeningBook } };
});
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const book: ExplorerBook = { handle: { id: { id: "b" }, kind: "openingBook" }, name: "Power" };
const answer = (san: string): OpeningBookPosition => ({
  figures: { white: 6, draw: 3, black: 2, averageRating: 2400 },
  moves: [
    {
      san,
      figures: { white: 4, draw: 2, black: 1, averageRating: null },
      annotation: 1,
      mark: "main",
    },
  ],
});

let root: Root;
let container: HTMLDivElement;

function Consumer({ fen, enabled = true }: { fen: string; enabled?: boolean }) {
  return <output>{JSON.stringify(useBookExplorer(book, fen, enabled))}</output>;
}
const render = (fen: string, enabled?: boolean) =>
  act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => cache, errorRetryInterval: 1 }}>
        <Consumer fen={fen} enabled={enabled} />
      </SWRConfig>,
    ),
  );
const shown = () => JSON.parse(container.textContent ?? "{}");
let cache: Cache;

beforeEach(() => {
  cache = new Map();
  readOpeningBook.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test("gives the position's own figures as the total and no games", async () => {
  readOpeningBook.mockResolvedValue(answer("e4"));
  await render("start");
  expect(readOpeningBook).toHaveBeenCalledExactlyOnceWith(book.handle, "start");
  expect(shown()).toEqual({
    openings: [
      {
        move: "e4",
        white: 4,
        draw: 2,
        black: 1,
        average_rating: null,
        annotation: 1,
        mark: "main",
      },
    ],
    total: { move: "", white: 6, draw: 3, black: 2, average_rating: 2400 },
    games: [],
    loading: false,
  });
});

test("an answer for an earlier position is never shown for the next one", async () => {
  let answerFirst!: (value: OpeningBookPosition) => void;
  readOpeningBook.mockImplementation((_book: unknown, fen: string) =>
    fen === "first"
      ? new Promise<OpeningBookPosition>((resolve) => {
          answerFirst = resolve;
        })
      : Promise.resolve(answer("d4")),
  );
  await render("first");
  await render("second");
  await act(async () => answerFirst(answer("a3")));
  expect(shown().openings[0].move).toBe("d4");
});

test("asks nothing while it is switched off", async () => {
  await render("start", false);
  expect(readOpeningBook).not.toHaveBeenCalled();
  expect(shown()).toMatchObject({ openings: [], loading: false });
});

test.each([
  [{ category: "missing-resource" }, "OpeningBook.Moved"],
  [{ category: "conflict" }, "OpeningBook.Moved"],
  [{ category: "invalid-input", openingBook: "missingFile" }, "OpeningBook.MissingFile"],
  [{ category: "invalid-input", openingBook: "indexMismatch" }, "OpeningBook.IndexMismatch"],
  [{ category: "io" }, "OpeningBook.Unreadable"],
])("a failure %j says %s and is not retried", async (failure, message) => {
  readOpeningBook.mockRejectedValue({ tag: "backend-error", message: "native", ...failure });
  await render("start");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 30)));
  expect(shown().error).toBe(message);
  expect(readOpeningBook).toHaveBeenCalledTimes(1);
});
