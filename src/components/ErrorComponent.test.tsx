import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ onCatch: vi.fn() }));

vi.mock("./CrashView", () => ({
  default: ({ error, place, onRetry }: { error: Error; place: string; onRetry?: () => void }) => (
    <p>{`${error.message} | ${place} | ${onRetry ? "retry" : "no retry"}`}</p>
  ),
}));

import { routePlace } from "./crashReport";
import ErrorComponent from "./ErrorComponent";

afterEach(() => {
  vi.restoreAllMocks();
});

test("a crashed page is named by its route pattern, in the page and in the one catch", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const rootRoute = createRootRoute();
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/databases/$databaseId",
        component: () => {
          throw new Error("boom");
        },
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/databases/Annas-Games"] }),
    defaultErrorComponent: ErrorComponent,
    defaultOnCatch: () => mocks.onCatch(routePlace(router.state.matches)),
  });
  const host = document.createElement("div");
  const root = createRoot(host);
  // The app registers its own route tree as the router's type; this one is a stand-in.
  await act(async () => root.render(<RouterProvider router={router as never} />));

  expect(host.textContent).toBe("boom | page /databases/$databaseId | no retry");
  expect(mocks.onCatch).toHaveBeenCalledExactlyOnceWith("page /databases/$databaseId");
  await act(async () => root.unmount());
});
