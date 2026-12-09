import { createFileRoute, redirect } from "@tanstack/react-router";
import { createDatabaseTab } from "@/components/databases/openDatabaseTab";

/**
 * A link to a database (typed, or from before database tabs): opens one new database tab for it
 * and shows that tab; a refused open (reported by `createDatabaseTab`) shows the Library.
 */
export const Route = createFileRoute("/databases/$databaseId")({
  beforeLoad: ({ params, preload }) => {
    if (preload) return;
    const tabId = createDatabaseTab({
      database: { id: { id: params.databaseId }, kind: "database" },
    });
    throw tabId === null
      ? redirect({ to: "/library", replace: true })
      : redirect({ to: "/database-tabs/$tabId", params: { tabId }, replace: true });
  },
});
