import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { lex } from "@/state/tests/lexPgn";

vi.mock("@/platform/tauri", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: { ...actual.tauri, lexPgn: vi.fn(async (pgn: string) => lex(pgn)) },
  };
});

vi.mock("@/components/panels/info/GameSelector", () => ({
  default: ({ total }: { total: number }) => <div data-testid="game-selector">{total} games</div>,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { number?: number; reason?: string }) =>
      options?.reason ? `${key} ${options.number} ${options.reason}` : key,
  }),
}));

import { buildDocument } from "@/state/repertoireDocument";
import { parsePGNWithLossReport } from "@/utils/chess";
import { RepertoireGamesView } from "./RepertoireGamesView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const file: FileMetadata = {
  type: "file",
  handle: { id: { id: "games-view" }, kind: "fileWorkspace" },
  name: "Repertoire.pgn",
  numGames: 4,
  metadata: { type: "repertoire", tags: [] },
  lastModified: 1,
};
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

let root: Root | undefined;
let host: HTMLDivElement | undefined;

afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = undefined;
});

test("the Games view lists the file's games and names why a game is outside the tree", async () => {
  const texts = [
    '[Orientation "white"]\n\n1. e4 e5 *\n\n',
    '[Orientation "black"]\n\n1. d4 d5 *\n\n',
    `[Orientation "white"]\n[SetUp "1"]\n[FEN "${AFTER_E4}"]\n\n1... c5 *\n\n`,
  ];
  const read = [];
  for (const [index, pgn] of texts.entries()) {
    read.push({ index, stamp: `s${index}`, parsed: await parsePGNWithLossReport(pgn) });
  }
  read.push({ index: 3, stamp: "s3", parsed: null, reason: "omitted" as const });
  const document = buildDocument("r", read, null);

  host = document_body();
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <Provider store={createStore()}>
        <MantineProvider>
          <RepertoireGamesView file={file} document={document} />
        </MantineProvider>
      </Provider>,
    ),
  );
  expect(host.querySelector('[data-testid="game-selector"]')?.textContent).toBe("4 games");
  const items = [...host.querySelectorAll("[data-outside-game]")].map((item) => [
    item.getAttribute("data-outside-game"),
    item.textContent,
  ]);
  expect(items).toEqual([
    ["1", "Repertoire.Games.OutsideItem 2 Repertoire.Games.OtherColor"],
    ["2", "Repertoire.Games.OutsideItem 3 Repertoire.Games.OtherStart"],
    ["3", "Repertoire.Games.OutsideItem 4 Repertoire.Games.TooLarge"],
  ]);
});

function document_body(): HTMLDivElement {
  const element = document.createElement("div");
  document.body.append(element);
  return element;
}
