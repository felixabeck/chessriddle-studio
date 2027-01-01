// @vitest-environment jsdom
import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import ExplorerBody from "@/components/panels/database/ExplorerBody";
import NoDatabaseWarning from "@/components/panels/database/NoDatabaseWarning";
import type { ExplorerColumns } from "@/components/panels/database/useExplorerColumns";
import i18n, { changeLocale, initializeI18n } from "@/i18n";
import { EphemeralTabScope } from "@/state/tabScope";
import beBY from "@/translation/be-BY.json";
import deDE from "@/translation/de-DE.json";
import enGB from "@/translation/en-GB.json";
import enUS from "@/translation/en-US.json";
import esES from "@/translation/es-ES.json";
import frFR from "@/translation/fr-FR.json";
import hiIN from "@/translation/hi-IN.json";
import idID from "@/translation/id-ID.json";
import itIT from "@/translation/it-IT.json";
import jaJP from "@/translation/ja-JP.json";
import koKR from "@/translation/ko-KR.json";
import nbNO from "@/translation/nb-NO.json";
import nlNL from "@/translation/nl-NL.json";
import plPL from "@/translation/pl-PL.json";
import ptPT from "@/translation/pt-PT.json";
import ruRU from "@/translation/ru-RU.json";
import trTR from "@/translation/tr-TR.json";
import ukUA from "@/translation/uk-UA.json";
import zhCN from "@/translation/zh-CN.json";
import zhTW from "@/translation/zh-TW.json";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children?: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));

const ALL_CATALOGUES: Record<string, Record<string, string>> = {
  "be-BY": beBY.translation,
  "de-DE": deDE.translation,
  "en-GB": enGB.translation,
  "en-US": enUS.translation,
  "es-ES": esES.translation,
  "fr-FR": frFR.translation,
  "hi-IN": hiIN.translation,
  "id-ID": idID.translation,
  "it-IT": itIT.translation,
  "ja-JP": jaJP.translation,
  "ko-KR": koKR.translation,
  "nb-NO": nbNO.translation,
  "nl-NL": nlNL.translation,
  "pl-PL": plPL.translation,
  "pt-PT": ptPT.translation,
  "ru-RU": ruRU.translation,
  "tr-TR": trTR.translation,
  "uk-UA": ukUA.translation,
  "zh-CN": zhCN.translation,
  "zh-TW": zhTW.translation,
};

const DELETED_KEYS = [
  "Board.Database.ExplorerAuthRequired1",
  "Board.Database.ExplorerAuthRequired2",
  "Board.Database.NoReference2",
  "Board.Database.NoReference3",
  "Home.Accounts.Users",
] as const;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeAll(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (!window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  await initializeI18n();
});

async function unmountMounted() {
  if (root) {
    const r = root;
    root = null;
    await act(async () => r.unmount());
  }
  container?.remove();
  container = null;
}

afterEach(async () => {
  await unmountMounted();
  await changeLocale("en-US");
});

function mountWithI18n(node: React.ReactNode): HTMLDivElement {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root?.render(
      <MantineProvider>
        <I18nextProvider i18n={i18n}>
          <EphemeralTabScope>{node}</EphemeralTabScope>
        </I18nextProvider>
      </MantineProvider>,
    );
  });
  return container;
}

function makeOnlineSignInColumns(): ExplorerColumns {
  const explorer = {
    openings: [],
    loading: false,
    error: undefined,
    games: [],
  };
  const primaryColumn = {
    column: "primary" as const,
    name: "Lichess",
    kind: "online" as const,
    explorer,
    databasePath: null,
  };
  return {
    explorerHandle: null,
    first: { kind: "online", source: "lch_all" },
    effectiveReferenceDatabase: null,
    primaryColumn,
    shownColumns: [primaryColumn],
    statsSources: null,
    gamesColumns: [],
    localExplorers: [],
    gamesTargetFen: undefined,
    hasNoGames: true,
    parToggleColumn: null,
    statsTurn: "white",
  } as unknown as ExplorerColumns;
}

describe("link-interpolated sentences and OpeningFor label across all 20 catalogues", () => {
  test.each(Object.entries(ALL_CATALOGUES))(
    "%s removes split link keys, keeps SelectReference/NoReference1, wraps <accountsLink>/<libraryLink>, and ends OpeningFor with a colon",
    (_locale, cat) => {
      for (const deleted of DELETED_KEYS) {
        expect(deleted in cat).toBe(false);
      }
      expect(cat["Board.Database.SelectReference"]).toBeTruthy();
      expect(cat["Board.Database.NoReference1"]).toBeTruthy();

      const accountsLabel = cat["SideBar.Accounts"];
      expect(accountsLabel).toBeTruthy();
      expect(cat["Board.Database.ExplorerAuthRequired"]).toContain(
        `<accountsLink>${accountsLabel}</accountsLink>`,
      );
      expect(cat["Board.Database.NoReferenceAction"]).toMatch(/<libraryLink>[^<]+<\/libraryLink>/);
      expect(cat["GameInfo.OpeningFor"]).toMatch(/[:：]$/);
    },
  );
});

describe("real components render complete localized sentences and working link targets via Trans", () => {
  const localesToRender = [
    {
      locale: "en-US",
      expectedAuth:
        "Lichess Explorer now requires authentication. Add a Lichess account with OAuth on the Accounts page to continue.",
      expectedNoRef: "Please add a database first and mark it as the reference.",
    },
    {
      locale: "it-IT",
      expectedAuth:
        "Per utilizzare l'explorer di Lichess è richiesta l'autenticazione. Aggiungi un account Lichess con OAuth nella pagina Account per continuare.",
      expectedNoRef: "Prima aggiungi un database e contrassegnalo come riferimento.",
    },
    {
      locale: "fr-FR",
      expectedAuth:
        "Lichess Explorer requiert désormais une authentification. Ajoutez un compte Lichess avec OAuth dans la page Comptes pour continuer.",
      expectedNoRef:
        "Veuillez d'abord ajouter une base de données, puis sélectionnez-la comme référence.",
    },
    {
      locale: "ru-RU",
      expectedAuth:
        "Для Lichess Explorer теперь требуется аутентификация. Добавьте учётную запись Lichess с OAuth на странице Аккаунты, чтобы продолжить.",
      expectedNoRef: "Сначала добавьте базу данных и отметьте её как справочную.",
    },
    {
      locale: "tr-TR",
      expectedAuth:
        "Lichess Gezgini artık kimlik doğrulaması gerektiriyor. Devam etmek için Hesaplar sayfasından OAuth ile bir Lichess hesabı ekleyin.",
      expectedNoRef: "Lütfen önce bir veritabanı ekleyin ve referans olarak işaretleyin.",
    },
  ];

  test.each(localesToRender)(
    "$locale renders ExplorerBody sign-in notice and NoDatabaseWarning without broken tags",
    async ({ locale, expectedAuth, expectedNoRef }) => {
      await act(async () => {
        await changeLocale(locale);
      });

      const authHost = mountWithI18n(
        <ExplorerBody
          columns={makeOnlineSignInColumns()}
          showSingleUnavailable={true}
          showSplitStats={false}
          gamesHidden={true}
        />,
      );
      const alert = authHost.querySelector('[role="alert"]');
      expect(alert).not.toBeNull();
      const authLink = alert?.querySelector('a[href="/accounts"]');
      expect(authLink).not.toBeNull();
      expect(authLink?.textContent).toBe(ALL_CATALOGUES[locale]["SideBar.Accounts"]);
      expect(alert?.textContent).toBe(expectedAuth);
      expect(alert?.textContent).not.toMatch(/[<>]/);

      await unmountMounted();

      const noRefHost = mountWithI18n(<NoDatabaseWarning />);
      const paragraphs = noRefHost.querySelectorAll("p");
      expect(paragraphs).toHaveLength(2);
      expect(paragraphs[0].textContent).toBe(ALL_CATALOGUES[locale]["Board.Database.NoReference1"]);
      const libLink = paragraphs[1].querySelector('a[href="/library"]');
      expect(libLink).not.toBeNull();
      expect(libLink?.textContent?.trim().length).toBeGreaterThan(0);
      expect(paragraphs[1].textContent).toBe(expectedNoRef);
      expect(paragraphs[1].textContent).not.toMatch(/[<>]/);
    },
  );

  test("mounted ExplorerBody and NoDatabaseWarning update their Trans sentences when the locale changes", async () => {
    await act(async () => {
      await changeLocale("en-US");
    });

    const authHost = mountWithI18n(
      <ExplorerBody
        columns={makeOnlineSignInColumns()}
        showSingleUnavailable={true}
        showSplitStats={false}
        gamesHidden={true}
      />,
    );
    expect(authHost.querySelector('[role="alert"]')?.textContent).toBe(
      "Lichess Explorer now requires authentication. Add a Lichess account with OAuth on the Accounts page to continue.",
    );

    await act(async () => {
      await changeLocale("de-DE");
    });
    expect(authHost.querySelector('[role="alert"]')?.textContent).toBe(
      "Der Lichess-Explorer erfordert jetzt eine Anmeldung. Füge auf der Seite Konten ein Lichess-Konto per OAuth hinzu, um fortzufahren.",
    );
    expect(authHost.querySelector('a[href="/accounts"]')?.textContent).toBe("Konten");

    await unmountMounted();
    await act(async () => {
      await changeLocale("en-US");
    });

    const noRefHost = mountWithI18n(<NoDatabaseWarning />);
    expect(noRefHost.querySelectorAll("p")[1]?.textContent).toBe(
      "Please add a database first and mark it as the reference.",
    );

    await act(async () => {
      await changeLocale("fr-FR");
    });
    expect(noRefHost.querySelectorAll("p")[0]?.textContent).toBe(
      ALL_CATALOGUES["fr-FR"]["Board.Database.NoReference1"],
    );
    expect(noRefHost.querySelectorAll("p")[1]?.textContent).toBe(
      "Veuillez d'abord ajouter une base de données, puis sélectionnez-la comme référence.",
    );
    expect(noRefHost.querySelector('a[href="/library"]')?.textContent).toBe(
      "ajouter une base de données",
    );
  });
});
