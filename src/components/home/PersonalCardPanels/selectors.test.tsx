import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const sessions = [
  {
    alias: "Ada",
    chessCom: { username: "ada-chess" },
  },
  { alias: "Ada", lichess: { username: "ada-lichess" } },
  { alias: "Ada", lichess: { username: "ada-lichess-2" } },
];

vi.mock("@/state/atoms", () => ({ sessionsAtom: Symbol("sessions") }));
vi.mock("jotai", () => ({ useAtomValue: () => sessions }));
vi.mock("@mantine/core", () => {
  return {
    Box: ({ children, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
      <div {...props}>{children}</div>
    ),
    Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Menu: Object.assign(({ children }: { children: React.ReactNode }) => <div>{children}</div>, {
      Item: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
        <button {...props}>{children}</button>
      ),
      Target: ({ children }: { children: React.ReactNode }) => <>{children}</>,
      Dropdown: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    }),
    Select: ({
      label,
      value,
      onChange,
      data,
    }: {
      label: string;
      value: string | null;
      onChange: (value: string) => void;
      data: Array<string | { value: string; label: string }>;
    }) => (
      <label>
        {label}
        <select
          aria-label={label}
          value={value ?? ""}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          {data.map((item) => {
            const option = typeof item === "string" ? { value: item, label: item } : item;
            return (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            );
          })}
        </select>
      </label>
    ),
    UnstyledButton: ({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
      <button {...props}>{children}</button>
    ),
  };
});

import { ALL_ACCOUNTS } from "./overviewStatistics";
import { timeControlOptions } from "./timeControlOptions";
import TimeControlSelector from "./TimeControlSelector";
import { useWebsiteAccountFilter } from "./useWebsiteAccountFilter";
import WebsiteAccountSelector from "./WebsiteAccountSelector";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const select = (label: string) =>
  container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
const pick = (label: string, value: string) =>
  act(async () => {
    const element = select(label)!;
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });

/** The Website and Account filters with the choice held outside them, as a player's card does. */
function WebsiteAccount({
  start,
  ...options
}: Omit<Parameters<typeof useWebsiteAccountFilter>[0], "held" | "onChange"> & {
  start?: string;
}) {
  const [held, setHeld] = useState<{ website: string | null; account: string | null }>({
    website: start ?? null,
    account: ALL_ACCOUNTS,
  });
  const filter = useWebsiteAccountFilter({ ...options, held, onChange: setHeld });
  return <WebsiteAccountSelector {...filter} />;
}

describe("personal card selectors", () => {
  test.each([
    {
      website: "All websites",
      offerNotStated: true,
      values: [
        "ultra_bullet",
        "bullet",
        "blitz",
        "rapid",
        "classical",
        "correspondence",
        "daily",
        "not_stated",
      ],
    },
    {
      website: "Lichess",
      offerNotStated: false,
      values: ["ultra_bullet", "bullet", "blitz", "rapid", "classical", "correspondence"],
    },
    {
      website: "Chess.com",
      offerNotStated: false,
      values: ["bullet", "blitz", "rapid", "daily"],
    },
  ])(
    "offers the expected time controls for $website and reports the chosen one",
    async ({ website, offerNotStated, values }) => {
      const onTimeControlChange = vi.fn();
      await act(async () => {
        root.render(
          <TimeControlSelector
            options={timeControlOptions(website, offerNotStated, (key) => key)}
            timeControl="rapid"
            onTimeControlChange={onTimeControlChange}
          />,
        );
      });

      const timeControl = select("Board.Database.TimeControl")!;
      expect(Array.from(timeControl.options, (option) => option.value)).toEqual(values);
      expect(timeControl.value).toBe("rapid");
      expect(onTimeControlChange).not.toHaveBeenCalled();
      await pick("Board.Database.TimeControl", "blitz");
      expect(onTimeControlChange).toHaveBeenCalledExactlyOnceWith("blitz");
    },
  );

  test("offers the given sites instead of the player's and starts on the held website", async () => {
    await act(async () => {
      root.render(
        <WebsiteAccount
          playerKey=""
          allowAll={false}
          sites={["chesscom", "lichess"]}
          start="Lichess"
        />,
      );
    });
    const websites = select("Home.Accounts.Website")!;
    expect([...websites.options].map((option) => option.value)).toEqual(["Chess.com", "Lichess"]);
    expect(websites.value).toBe("Lichess");
    // Statistics without a player key have no accounts to choose between.
    expect(select("Home.Accounts.Account")).toBeNull();
  });

  test("another website starts with all of its accounts", async () => {
    await act(async () => {
      root.render(<WebsiteAccount playerKey="alias:Ada" allowAll start="Lichess" />);
    });
    await pick("Home.Accounts.Account", "ada-lichess-2");
    expect(select("Home.Accounts.Account")!.value).toBe("ada-lichess-2");
    await pick("Home.Accounts.Website", "Chess.com");
    await pick("Home.Accounts.Website", "Lichess");
    expect(select("Home.Accounts.Account")!.value).toBe("All accounts");
  });
});
