import { MantineProvider } from "@mantine/core";
import { Notifications } from "@mantine/notifications";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { info, warn } from "@/platform/native";
import { warnSafely } from "@/platform/errors";
import { getDefaultStore, useAtomValue } from "jotai";
import { ContextMenuProvider } from "mantine-contextmenu";
import { lazy, Suspense, useEffect, useMemo, useRef } from "react";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import {
  fontSizeAtom,
  pieceSetAtom,
  pieceSizeAtom,
  referenceDbAtom,
  spellCheckAtom,
} from "./state/atoms";

import "@/styles/chessgroundBaseOverride.css";
import "@/styles/chessgroundColorsOverride.css";

import "@mantine/charts/styles.layer.css";
import "@mantine/core/styles.layer.css";
import "@mantine/dates/styles.layer.css";
import "@mantine/notifications/styles.layer.css";
import "@mantine/tiptap/styles.layer.css";

import "mantine-contextmenu/styles.layer.css";
import "mantine-datatable/styles.layer.css";

import "@/styles/global.css";

import { tauri } from "./platform/tauri";

const notificationMaxHeight = "calc(100dvh - 2 * var(--mantine-spacing-md))";

import ErrorComponent from "@/components/ErrorComponent";
import { logCrash, routePlace } from "@/components/crashReport";
import { colorSchemeManager, DEFAULT_COLOR_SCHEME } from "@/styles/colorScheme";
import ThemeVariantSync from "@/styles/ThemeVariantSync";
import { useConversionProgress } from "@/hooks/useConversionProgress";
import { useCoachGameChanges } from "@/hooks/useCoachGameChanges";
import { useLibrarySyncWrites } from "@/hooks/useLibrarySyncWrites";
import { type StudioNavigate, useCoachToolHost } from "@/state/coachToolHost";
import { useDatabaseContentValidation } from "@/hooks/useDatabaseContentValidation";
import { useDocumentLanguage } from "@/hooks/useDocumentLanguage";
import { useSpellCheck } from "@/hooks/useSpellCheck";
import { routeTree } from "./routeTree.gen";
import { appCssVariablesResolver, createAppTheme } from "./styles/theme";
import { initializePathOwners } from "./state/pathOwners";
import { SessionPersistenceNotice } from "./components/home/SessionPersistenceNotice";
import { AutomaticStockfishNotice } from "./components/home/AutomaticStockfishNotice";
import { TooltipHost } from "./components/common/TooltipHost";
import { FixedNoticeStack, fixedNoticeToastRoot } from "./components/home/FixedNoticeStack";
import { installNativeContextMenuSuppression } from "./utils/nativeContextMenu";

// Outside the entry chunk: nothing of an update runs before the startup is done.
// Without its notice an update cannot be offered, but Studio itself must keep running.
const UpdateNotice = lazy(() =>
  import("./components/home/UpdateNotice").then(
    (module) => ({ default: module.UpdateNotice }),
    (e) => {
      warnSafely(`Update notice could not be loaded: ${String(e)}`);
      return { default: () => null };
    },
  ),
);

const router = createRouter({
  routeTree,
  defaultErrorComponent: ErrorComponent,
  defaultOnCatch: logPageCrash,
  context: {},
});

/**
 * Outside the router's options on purpose: a handler written there reads the router while its type
 * is still being inferred, and the type check then fails or passes by the order of the files.
 */
function logPageCrash(error: Error): void {
  logCrash(error, routePlace(router.state.matches));
}

/** The router's navigation for the Coach's tools, which name a route of the app by its path. */
const navigateRouter: StudioNavigate = (target) =>
  router.navigate(target as Parameters<typeof router.navigate>[0]);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

const preloadReferenceDb = async (
  store: ReturnType<typeof getDefaultStore>,
  signal: AbortSignal,
) => {
  const referenceDb = store.get(referenceDbAtom);
  if (referenceDb && !signal.aborted) {
    info(`Preloading reference database: ${referenceDb}`);
    try {
      await tauri.preloadReferenceDb(referenceDb, { signal });
    } catch (e) {
      if (signal.aborted) return;
      warn(`Failed to preload reference database: ${e}`);
    }
  }
};

export function useAppStartup() {
  const initialized = useRef(false);
  useEffect(() => {
    if (initialized.current) return;
    initialized.current = true;

    const controller = new AbortController();
    const { signal } = controller;
    const startupSequence = async () => {
      // The native window stays hidden until this reveal (the window-state plugin does not
      // restore visibility). Reveal as soon as the shell has committed, before the slow
      // startup steps, and without a frame callback: a hidden webview may never fire one.
      // The invoke is issued synchronously in this effect, so it runs exactly once per startup.
      // A refused reveal is logged and startup continues; the native fallback in setup shows
      // the window if the reveal was never recorded. The log is `warnSafely`: when IPC is
      // degraded the logger rejects too, and the diagnostic must still reach the console.
      try {
        await tauri.closeSplashscreen();
      } catch (error) {
        warnSafely(`Failed to reveal the main window: ${String(error)}`);
      }
      if (signal.aborted) return;

      await initializePathOwners().catch((error) =>
        warn(`Path owner reconciliation failed: ${String(error)}`),
      );
      if (signal.aborted) return;

      info("React app started successfully");

      // Command-line arguments never reach the renderer: a game link the process was started
      // with is parsed natively and taken by `useIncomingGameLinks`.
      await preloadReferenceDb(getDefaultStore(), signal);
    };

    void startupSequence()
      .catch((startupError) => warn(`Application startup failed: ${String(startupError)}`))
      .then(async () => {
        if (signal.aborted) return;
        const { checkForAppUpdate } = await import("./state/appUpdate");
        if (!signal.aborted) await checkForAppUpdate(signal);
      })
      .catch((e) => warnSafely(`Update check could not start: ${String(e)}`));

    return () => {
      controller.abort();
    };
  }, []);
}

export default function App() {
  const pieceSet = useAtomValue(pieceSetAtom);
  const fontSize = useAtomValue(fontSizeAtom);
  const pieceSize = useAtomValue(pieceSizeAtom);
  const spellCheck = useAtomValue(spellCheckAtom);

  useAppStartup();
  useDocumentLanguage();
  useSpellCheck();
  useConversionProgress();
  useLibrarySyncWrites();
  useCoachToolHost(navigateRouter);
  useCoachGameChanges();
  useDatabaseContentValidation();

  useEffect(() => installNativeContextMenuSuppression(), []);

  useEffect(() => {
    document.documentElement.style.fontSize = `${fontSize}%`;
  }, [fontSize]);

  useEffect(() => {
    document.documentElement.style.setProperty("--piece-size", `${pieceSize}%`);
  }, [pieceSize]);

  const theme = useMemo(() => createAppTheme({ spellCheck, fontSize }), [spellCheck, fontSize]);

  return (
    <DndProvider backend={HTML5Backend}>
      <link rel="stylesheet" href={`/pieces/${pieceSet}.css`} />

      <MantineProvider
        colorSchemeManager={colorSchemeManager}
        cssVariablesResolver={appCssVariablesResolver}
        defaultColorScheme={DEFAULT_COLOR_SCHEME}
        theme={theme}
      >
        <ThemeVariantSync />
        <ContextMenuProvider>
          <Notifications
            classNames={{ root: fixedNoticeToastRoot, notification: "wrap-anywhere" }}
            notificationMaxHeight={notificationMaxHeight}
            styles={{
              notification: { overflowY: "auto", alignItems: "safe center" },
            }}
          />
          <RouterProvider router={router} />
          <TooltipHost />
          <FixedNoticeStack>
            <SessionPersistenceNotice />
            <AutomaticStockfishNotice />
            <Suspense fallback={null}>
              <UpdateNotice />
            </Suspense>
          </FixedNoticeStack>
        </ContextMenuProvider>
      </MantineProvider>
    </DndProvider>
  );
}
