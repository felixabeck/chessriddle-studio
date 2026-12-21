import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SWRConfig } from "swr";
import { expect, test, vi } from "vitest";
import { coachToolHostAtom, type StudioNavigate, useCoachToolHost } from "./coachToolHost";

const navigate: StudioNavigate = vi.fn(async () => undefined);

function Holder() {
  useCoachToolHost(navigate);
  return null;
}

test("the Coach's tool host is held while the app is mounted, dropped after", async () => {
  const store = createStore();
  const cache = new Map();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <Provider store={store}>
        <SWRConfig value={{ provider: () => cache }}>
          <Holder />
        </SWRConfig>
      </Provider>,
    );
  });
  expect(store.get(coachToolHostAtom)?.listingCache.cache).toBe(cache);
  expect(store.get(coachToolHostAtom)?.navigate).toBe(navigate);
  await act(async () => root.unmount());
  container.remove();
  expect(store.get(coachToolHostAtom)).toBeNull();
});
