import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { SuccessDatabaseInfo } from "@/utils/db";
import i18n, { changeLocale, initializeI18n } from "@/i18n";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { DatabaseLibraryRow } from "./DatabaseLibraryRow";
import type { DatabaseLibrary } from "./useDatabaseLibrary";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

const DATABASE = {
  type: "success",
  file: { id: { id: "caissabase" }, kind: "database" },
  filename: "caissabase.db3",
  title: "Caissabase",
  description: "",
  game_count: 9_570_564,
  storage_size: 2.6 * 1024 ** 3,
} as unknown as SuccessDatabaseInfo;

const LIBRARY = {
  databases: [DATABASE],
  referenceDatabase: null,
  selectedDatabase: null,
  setSelected: vi.fn(),
  requestDelete: vi.fn(),
  openDatabase: vi.fn(),
} as unknown as DatabaseLibrary;

test("a row on screen rewrites its count and size when Studio's language changes", async () => {
  await initializeI18n();
  await changeLocale("en-US");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const shown = () => (host.textContent ?? "").replace(/\s/g, " ");
  try {
    await act(async () =>
      root.render(
        <MantineProvider env="test">
          <DatabaseLibraryRow library={LIBRARY} item={DATABASE} />
        </MantineProvider>,
      ),
    );
    expect(shown()).toContain("9,570,564");
    expect(shown()).toContain("2.6 GB");

    await act(async () => {
      await changeLocale("de-DE");
    });
    expect(i18n.language).toBe("de-DE");
    expect(shown()).toContain("9.570.564");
    expect(shown()).toContain("2,6 GB");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await changeLocale("en-US");
  }
});
