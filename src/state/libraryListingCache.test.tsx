import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { SWRConfig } from "swr";
import { expect, test } from "vitest";
import { libraryListingCacheAtom, useLibraryListingCache } from "./libraryListingCache";

function Holder() {
  useLibraryListingCache();
  return null;
}

test("the application's listing cache is held while the app is mounted, dropped after", async () => {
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
  expect(store.get(libraryListingCacheAtom)?.cache).toBe(cache);
  await act(async () => root.unmount());
  container.remove();
  expect(store.get(libraryListingCacheAtom)).toBeNull();
});
