import { createLazyFileRoute } from "@tanstack/react-router";
import DatabaseView from "@/components/databases/DatabaseView";

export const Route = createLazyFileRoute("/database-tabs/$tabId")({
  component: DatabaseView,
});
