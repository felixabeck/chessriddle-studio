import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { PgnFileDrag } from "@/bindings";
import { stubElementFromPoint } from "@/tests/pointer";
import { useOsPgnDrop } from "./osPgnDrop";

// Its own file: the routing module must not have loaded yet.
const mocks = vi.hoisted(() => ({
  loads: 0,
  listener: null as ((event: { payload: PgnFileDrag }) => void) | null,
  routeDrop: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("./osPgnDropRouting", () => {
  mocks.loads += 1;
  if (mocks.loads === 1) throw new Error("chunk unavailable");
  return { routeDrop: mocks.routeDrop };
});
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauriSubscriptions: {
      ...actual.tauriSubscriptions,
      pgnFileDrag: async (listener: NonNullable<typeof mocks.listener>) => {
        mocks.listener = listener;
        return () => undefined;
      },
    },
  };
});

const drop = (id: number): PgnFileDrag => ({
  kind: "drop",
  drop: id,
  position: { window: "main", x: 0, y: 0 },
  files: [],
  skipped: 1,
  failed: 0,
});

async function emit(...payloads: PgnFileDrag[]) {
  await act(async () => {
    for (const payload of payloads) mocks.listener!({ payload });
    await vi.dynamicImportSettled();
  });
}

test("a routing that fails to load is reported and the next drop loads it again", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  // No row lies under a drop here.
  const restoreHitTest = stubElementFromPoint(() => null);
  function Router() {
    useOsPgnDrop();
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Router />));

  await emit(drop(1));
  // Through the listener's error notification.
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ color: "danger" }),
  );
  expect(mocks.routeDrop).not.toHaveBeenCalled();

  // Two drops waiting for the same load keep their order.
  await emit(drop(2), drop(3));
  expect(mocks.routeDrop.mock.calls.map(([payload]) => payload.drop)).toEqual([2, 3]);
  expect(mocks.loads).toBe(2);
  expect(mocks.notify).toHaveBeenCalledOnce();

  await act(async () => root.unmount());
  restoreHitTest();
});
