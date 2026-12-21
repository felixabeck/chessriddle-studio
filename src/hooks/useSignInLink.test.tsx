import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { SignInLink } from "@/bindings";
import { KEPT_LINKS, useSignInLink } from "./useSignInLink";

const links = vi.hoisted(() => ({
  listeners: new Set<(event: { payload: SignInLink }) => void>(),
  subscribe: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({
  tauriSubscriptions: { signInLink: links.subscribe },
}));
vi.mock("@/platform/native", () => ({ warn: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let shown: string | null = null;

function Probe({ attempt }: { attempt: string | null }) {
  shown = useSignInLink(attempt);
  return null;
}

beforeEach(() => {
  links.listeners.clear();
  links.subscribe.mockReset();
  links.subscribe.mockImplementation(async (listener: (event: { payload: SignInLink }) => void) => {
    links.listeners.add(listener);
    return () => links.listeners.delete(listener);
  });
  shown = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

async function show(attempt: string | null) {
  await act(async () => root.render(<Probe attempt={attempt} />));
}

async function send(attempt: string, url: string) {
  await act(async () => {
    for (const listener of links.listeners) listener({ payload: { attempt, url } });
  });
}

test("listens from mount, before any sign-in, and stops listening on unmount", async () => {
  await show(null);
  expect(links.subscribe).toHaveBeenCalledOnce();
  expect(links.listeners.size).toBe(1);
  await act(async () => root.unmount());
  expect(links.listeners.size).toBe(0);
  root = createRoot(host);
});

test("returns only the current attempt's link", async () => {
  await show("first");
  await send("other", "https://elsewhere.test/");
  expect(shown).toBeNull();
  await send("first", "https://chessriddle.com/auth/connect?state=a");
  expect(shown).toBe("https://chessriddle.com/auth/connect?state=a");
  // The sign-in ended: nothing is shown, and a later attempt does not inherit the link.
  await show(null);
  expect(shown).toBeNull();
  await show("second");
  expect(shown).toBeNull();
});

test("a link that arrives before its attempt is current is still shown for it", async () => {
  await show(null);
  await send("early", "https://auth.openai.com/oauth/authorize?state=e");
  expect(shown).toBeNull();
  await show("early");
  expect(shown).toBe("https://auth.openai.com/oauth/authorize?state=e");
});

test("keeps a bounded number of links, dropping the oldest", async () => {
  await show(null);
  await send("oldest", "https://chessriddle.com/auth/connect?state=0");
  for (let index = 1; index <= KEPT_LINKS; index += 1) {
    await send(`attempt-${index}`, `https://chessriddle.com/auth/connect?state=${index}`);
  }
  await show("oldest");
  expect(shown).toBeNull();
  await show("attempt-1");
  expect(shown).toBe("https://chessriddle.com/auth/connect?state=1");
});
