import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import i18n, { initializeI18n } from "@/i18n";
import { installMatchMediaStub } from "@/tests/matchMedia";
import german from "@/translation/de-DE.json";
import { DatabaseFolderDialogs } from "./DatabaseFolderDialogs";
import type { DatabaseFolders } from "./useDatabaseFolders";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();

test("the delete question names a download folder as the tree shows it", async () => {
  await initializeI18n();
  i18n.addResourceBundle("de-DE", "translation", german.translation);
  await i18n.changeLanguage("de-DE");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const folders = {
    nameAction: null,
    moveItem: null,
    destinations: [],
    destination: null,
    name: "",
    error: "",
    pending: false,
    close: vi.fn(),
    deleteTarget: {
      handle: { id: { id: "online" }, kind: "databaseFolder" },
      name: "Online games",
      parent: null,
    },
  } as unknown as DatabaseFolders;
  try {
    await act(async () =>
      root.render(
        <MantineProvider env="test">
          <DatabaseFolderDialogs folders={folders} />
        </MantineProvider>,
      ),
    );
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.textContent).toContain(
      i18n.t("Library.Folders.DeleteConfirm", { name: "Online-Partien" }),
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    await i18n.changeLanguage("en-US");
  }
});
