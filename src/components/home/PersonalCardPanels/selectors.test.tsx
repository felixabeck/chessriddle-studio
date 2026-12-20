import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const sessions = [
  {
    alias: "Ada",
    chessCom: { username: "ada-chess" },
    lichess: { username: "ada-lichess" },
  },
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

import TimeControlSelector from "./TimeControlSelector";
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
    "offers the expected time controls for $website",
    async ({ website, offerNotStated, values }) => {
      await act(async () => {
        root.render(
          <TimeControlSelector
            website={website}
            offerNotStated={offerNotStated}
            onTimeControlChange={vi.fn()}
          />,
        );
      });

      const select = container.querySelector<HTMLSelectElement>("select")!;
      expect(Array.from(select.options, (option) => option.value)).toEqual(values);
    },
  );

  test("a time control the new website does not offer falls back to Rapid", async () => {
    const onTimeControlChange = vi.fn();
    const renderFor = (website: string) =>
      act(async () => {
        root.render(
          <TimeControlSelector
            website={website}
            offerNotStated={false}
            onTimeControlChange={onTimeControlChange}
          />,
        );
      });

    await renderFor("Chess.com");
    const select = container.querySelector<HTMLSelectElement>("select")!;
    await act(async () => {
      select.value = "daily";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onTimeControlChange).toHaveBeenLastCalledWith("daily");

    await renderFor("Lichess");
    expect(select.value).toBe("rapid");
    expect(onTimeControlChange).toHaveBeenLastCalledWith("rapid");
  });

  test("notifies a replacement time-control callback with the current selection", async () => {
    const firstCallback = vi.fn();
    const replacementCallback = vi.fn();

    await act(async () => {
      root.render(
        <TimeControlSelector
          website="Lichess"
          offerNotStated={false}
          onTimeControlChange={firstCallback}
        />,
      );
    });
    await act(async () => {
      root.render(
        <TimeControlSelector
          website="Lichess"
          offerNotStated={false}
          onTimeControlChange={replacementCallback}
        />,
      );
    });

    expect(firstCallback).toHaveBeenCalledWith("rapid");
    expect(replacementCallback).toHaveBeenCalledWith("rapid");
  });

  test("notifies replacement website and account callbacks without changing selections", async () => {
    const firstWebsiteCallback = vi.fn();
    const firstAccountCallback = vi.fn();
    const replacementWebsiteCallback = vi.fn();
    const replacementAccountCallback = vi.fn();

    await act(async () => {
      root.render(
        <WebsiteAccountSelector
          playerKey="alias:Ada"
          allowAll={false}
          onWebsiteChange={firstWebsiteCallback}
          onAccountChange={firstAccountCallback}
        />,
      );
    });
    await act(async () => {
      root.render(
        <WebsiteAccountSelector
          playerKey="alias:Ada"
          allowAll={false}
          onWebsiteChange={replacementWebsiteCallback}
          onAccountChange={replacementAccountCallback}
        />,
      );
    });

    expect(firstWebsiteCallback).toHaveBeenCalledWith("Chess.com");
    expect(firstAccountCallback).toHaveBeenCalledWith("All accounts");
    expect(replacementWebsiteCallback).toHaveBeenCalledWith("Chess.com");
    expect(replacementAccountCallback).toHaveBeenCalledWith("All accounts");
  });
  test("offers the given sites instead of the player's and starts on the given website", async () => {
    const onWebsiteChange = vi.fn();
    await act(async () => {
      root.render(
        <WebsiteAccountSelector
          playerKey=""
          allowAll={false}
          sites={["chesscom", "lichess"]}
          initialWebsite="Lichess"
          onWebsiteChange={onWebsiteChange}
          onAccountChange={vi.fn()}
        />,
      );
    });
    const websites = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Home.Accounts.Website"]',
    )!;
    expect([...websites.options].map((option) => option.value)).toEqual(["Chess.com", "Lichess"]);
    expect(websites.value).toBe("Lichess");
    expect(onWebsiteChange).toHaveBeenLastCalledWith("Lichess");
    // Statistics without a player key have no accounts to choose between.
    expect(container.querySelector('select[aria-label="Home.Accounts.Account"]')).toBeNull();
  });

  test("starts on the given time control instead of the default", async () => {
    const onTimeControlChange = vi.fn();
    await act(async () => {
      root.render(
        <TimeControlSelector
          website="Lichess"
          offerNotStated={false}
          initialTimeControl="blitz"
          onTimeControlChange={onTimeControlChange}
        />,
      );
    });
    expect(container.querySelector<HTMLSelectElement>("select")!.value).toBe("blitz");
    expect(onTimeControlChange).toHaveBeenLastCalledWith("blitz");
  });
});
