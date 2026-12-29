import { createLazyFileRoute } from "@tanstack/react-router";
import CoachPage from "@/components/coach/CoachPage";

export const Route = createLazyFileRoute("/coach")({ component: CoachPage });

/** For the root layout, which mounts the import dialogs from this page's chunk. */
export { ImportDialogsHost } from "@/components/coach/ImportDialogsHost";
