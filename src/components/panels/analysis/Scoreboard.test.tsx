import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { emptyCounts, type GameStats } from "@/utils/chess";
import type { GameHeaders } from "@/utils/treeReducer";
import { Scoreboard } from "./Scoreboard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "de-DE" } }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const STATS: GameStats = {
  white: { accuracy: 85.3, acpl: 21.4, annotations: emptyCounts() },
  black: { accuracy: 72.6, acpl: 40, annotations: emptyCounts() },
  scoredPositions: 40,
  phases: { middlegamePly: 20, endgamePly: null },
  phaseAccuracy: {
    white: { opening: 91.2, middlegame: 80.5, endgame: null },
    black: { opening: 88, middlegame: 61.7, endgame: null },
  },
};

test("accuracy and average loss use the decimal sign of Studio's language", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        <MantineProvider env="test">
          <Scoreboard
            stats={STATS}
            headers={{ white: "Alice", black: "Bob" } as GameHeaders}
            goToAnnotation={() => undefined}
          />
        </MantineProvider>,
      ),
    );
    const cells = [...host.querySelectorAll("td")].map((cell) =>
      (cell.textContent ?? "").replace(/\s/g, " "),
    );
    expect(cells).toEqual(
      expect.arrayContaining(["85,3 %", "72,6 %", "21,4", "40,0", "91,2 %", "61,7 %"]),
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
