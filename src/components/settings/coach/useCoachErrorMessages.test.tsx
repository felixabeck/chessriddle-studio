import { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { expect, test } from "vitest";
import type { SupportedLocale } from "@/i18n";
import { catalogueI18n, shippedCatalogues } from "@/tests/catalogues";
import {
  useAssistantErrorMessages,
  useCoachErrorMessages,
  useGameImportErrorMessages,
  useImportErrorMessages,
  useMaterialFileErrorMessages,
  useImportPictureErrorMessages,
  usePersonalCoachErrorMessages,
  usePictureErrorMessages,
  useScoresheetErrorMessages,
} from "./useCoachErrorMessages";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// Lookup data, never literal t calls: tests must not seed the extractor for production.
const FAILURE_KEY = "Coach.Error.ProviderFailure";
// Provider failures that have their own words, never the unexpected answer's.
const OWN_WORDS = [
  ["providerTimeout", "Coach.Error.ProviderTimeout"],
  ["providerOverloaded", "Coach.Error.ProviderOverloaded"],
  ["requestTooLong", "Coach.Error.RequestTooLong"],
] as const;

const catalogues = shippedCatalogues();

test.each(
  catalogues.flatMap(({ locale }) => OWN_WORDS.map(([code, key]) => [code, key, locale] as const)),
)("every error surface shows %s in its own words (%s) in %s", async (code, key, locale) => {
  const translation = catalogues.find((entry) => entry.locale === locale)!.translation;
  const i18n = await catalogueI18n(locale as SupportedLocale);
  const seen: string[] = [];
  function Probe() {
    seen.push(
      useCoachErrorMessages()[code],
      useAssistantErrorMessages()[code],
      useScoresheetErrorMessages()[code],
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <Probe />
      </I18nextProvider>,
    );
  });
  act(() => root.unmount());

  const expected = translation[key];
  expect(expected?.trim()).toBeTruthy();
  expect(expected).not.toBe(translation[FAILURE_KEY]);
  expect(seen.slice(-3)).toEqual([expected, expected, expected]);
});

// Native refuses an address with a query or a fragment by the same code as one with a user name.
const ADDRESS_KEY = "Coach.Error.InvalidAddressCredentials";

test.each(catalogues)("a refused address names ? and # in $locale", ({ translation }) => {
  expect(translation[ADDRESS_KEY]).toContain("?");
  expect(translation[ADDRESS_KEY]).toContain("#");
});

// The picture surface's own codes and their keys, as lookup data.
const PICTURE_KEYS = {
  positionUnreadable: "Picture.Error.PositionUnreadable",
  imagesUnsupported: "Picture.Error.ImagesUnsupported",
  photoUnreadable: "Picture.Error.PhotoUnreadable",
  clipboardEmpty: "Picture.Error.ClipboardEmpty",
  invalidInput: "Picture.Error.InvalidInput",
  busy: "Picture.Error.Busy",
  limitExceeded: "Picture.Error.LimitExceeded",
  unavailable: "Picture.Error.Unavailable",
} as const;

test.each(catalogues.map(({ locale }) => locale))(
  "a picture failure shows its own text from the shipped catalogue in %s",
  async (locale) => {
    const translation = catalogues.find((entry) => entry.locale === locale)!.translation;
    const i18n = await catalogueI18n(locale as SupportedLocale);
    let picture: Record<string, string> = {};
    let coach: Record<string, string> = {};
    function Probe() {
      picture = usePictureErrorMessages();
      coach = useCoachErrorMessages();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <Probe />
        </I18nextProvider>,
      );
    });
    act(() => root.unmount());

    for (const [code, key] of Object.entries(PICTURE_KEYS)) {
      expect(translation[key]?.trim()).toBeTruthy();
      expect(picture[code]).toBe(translation[key]);
    }
    // The shared texts stay for the other codes, and the new code has a shared text too.
    expect(picture.network).toBe(coach.network);
    expect(coach.positionUnreadable).toBe(translation["Coach.Error.PositionUnreadable"]);
    expect(coach.positionUnreadable?.trim()).toBeTruthy();
  },
);

// The import's own codes and their keys, and the document codes' shared keys, as lookup data.
const IMPORT_KEYS = {
  invalidInput: "Coach.Import.Error.InvalidInput",
  noFunctionCalling: "Coach.Import.Error.NoFunctionCalling",
  busy: "Coach.Import.Error.Busy",
  limitExceeded: "Coach.Import.Error.LimitExceeded",
  proposalsUnreadable: "Coach.Import.Error.ProposalsUnreadable",
} as const;
const DOCUMENT_KEYS = {
  documentUnsupported: "Coach.Error.DocumentUnsupported",
  documentTooLarge: "Coach.Error.DocumentTooLarge",
  documentUnreadable: "Coach.Error.DocumentUnreadable",
} as const;

test.each(catalogues.map(({ locale }) => locale))(
  "an import failure shows its own text from the shipped catalogue in %s",
  async (locale) => {
    const translation = catalogues.find((entry) => entry.locale === locale)!.translation;
    const i18n = await catalogueI18n(locale as SupportedLocale);
    let imports: Record<string, string> = {};
    let coach: Record<string, string> = {};
    function Probe() {
      imports = useImportErrorMessages();
      coach = useCoachErrorMessages();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <Probe />
        </I18nextProvider>,
      );
    });
    act(() => root.unmount());

    for (const [code, key] of Object.entries(IMPORT_KEYS)) {
      expect(translation[key]?.trim()).toBeTruthy();
      expect(imports[code]).toBe(translation[key]);
      expect(imports[code]).not.toBe(coach[code]);
    }
    for (const [code, key] of Object.entries(DOCUMENT_KEYS)) {
      expect(translation[key]?.trim()).toBeTruthy();
      expect(coach[code]).toBe(translation[key]);
      expect(imports[code]).toBe(translation[key]);
    }
    // The connection gate's codes keep the shared texts.
    expect(imports.storage).toBe(coach.storage);
    expect(imports.network).toBe(coach.network);
  },
);

// The game-notes import's own codes and their keys, as lookup data (Coach 5b, H2).
const GAME_IMPORT_KEYS = {
  invalidInput: "Coach.GameImport.Error.InvalidInput",
  noFunctionCalling: "Coach.Import.Error.NoFunctionCalling",
  busy: "Coach.Import.Error.Busy",
  limitExceeded: "Coach.GameImport.Error.LimitExceeded",
  proposalsUnreadable: "Coach.GameImport.Error.ProposalsUnreadable",
} as const;

test.each(catalogues.map(({ locale }) => locale))(
  "a game that was not read shows the dialog's own text from the shipped catalogue in %s",
  async (locale) => {
    const translation = catalogues.find((entry) => entry.locale === locale)!.translation;
    const i18n = await catalogueI18n(locale as SupportedLocale);
    let games: Record<string, string> = {};
    let imports: Record<string, string> = {};
    let coach: Record<string, string> = {};
    function Probe() {
      games = useGameImportErrorMessages();
      imports = useImportErrorMessages();
      coach = useCoachErrorMessages();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <Probe />
        </I18nextProvider>,
      );
    });
    act(() => root.unmount());

    for (const [code, key] of Object.entries(GAME_IMPORT_KEYS)) {
      expect(translation[key]?.trim()).toBeTruthy();
      expect(games[code]).toBe(translation[key]);
      expect(games[code]).not.toBe(coach[code]);
    }
    // Two codes are shared with the notes import; three speak of a game.
    expect(games.busy).toBe(imports.busy);
    expect(games.noFunctionCalling).toBe(imports.noFunctionCalling);
    expect(games.invalidInput).not.toBe(imports.invalidInput);
    expect(games.limitExceeded).not.toBe(imports.limitExceeded);
    expect(games.proposalsUnreadable).not.toBe(imports.proposalsUnreadable);
    expect(games.network).toBe(coach.network);
  },
);

// The import review's own picture codes and their keys (plan 5c), as lookup data.
const IMPORT_PICTURE_KEYS = {
  positionUnreadable: "Coach.Import.Picture.Error.PositionUnreadable",
  invalidInput: "Coach.Import.Picture.Error.InvalidInput",
} as const;

test.each(catalogues.map(({ locale }) => locale))(
  "a failed read of an imported picture shows the review's own texts in %s",
  async (locale) => {
    const translation = catalogues.find((entry) => entry.locale === locale)!.translation;
    const i18n = await catalogueI18n(locale as SupportedLocale);
    let review: Record<string, string> = {};
    let picture: Record<string, string> = {};
    function Probe() {
      review = useImportPictureErrorMessages();
      picture = usePictureErrorMessages();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <Probe />
        </I18nextProvider>,
      );
    });
    act(() => root.unmount());

    for (const [code, key] of Object.entries(IMPORT_PICTURE_KEYS)) {
      expect(translation[key]?.trim()).toBeTruthy();
      expect(review[code]).toBe(translation[key]);
      expect(review[code]).not.toBe(picture[code]);
    }
    // A picture's own wording stays for the rest, `limitExceeded` and `busy` among them.
    expect(review.limitExceeded).toBe(translation["Picture.Error.LimitExceeded"]);
    expect(review.busy).toBe(translation["Picture.Error.Busy"]);
    expect(review.imagesUnsupported).toBe(translation["Picture.Error.ImagesUnsupported"]);
  },
);

// A material file's own codes and their keys (Coach step 6), as lookup data.
const MATERIAL_FILE_KEYS = {
  unavailable: "Coach.Training.Materials.File.Error.Unavailable",
  invalidInput: "Coach.Training.Materials.File.Error.Failed",
  providerFailure: "Coach.Training.Materials.File.Error.Failed",
  notFound: "Coach.Training.Materials.File.Error.NotFound",
  busy: "Coach.Training.Materials.File.Error.Busy",
  storage: "Coach.Training.Materials.File.Error.Storage",
  documentUnsupported: "Coach.Training.Materials.File.Error.Unsupported",
  documentTooLarge: "Coach.Training.Materials.File.Error.TooLarge",
} as const;
const MATERIAL_CODE_KEYS = {
  materialEmpty: "Coach.Error.MaterialEmpty",
  materialNoText: "Coach.Error.MaterialNoText",
  materialStoreFull: "Coach.Error.MaterialStoreFull",
  conflict: "Coach.Notebook.Error.Conflict",
} as const;

test.each(catalogues.map(({ locale }) => locale))(
  "a material file's failure shows its own text from the shipped catalogue in %s",
  async (locale) => {
    const translation = catalogues.find((entry) => entry.locale === locale)!.translation;
    const i18n = await catalogueI18n(locale as SupportedLocale);
    let files: Record<string, string> = {};
    let coach: Record<string, string> = {};
    function Probe() {
      files = useMaterialFileErrorMessages();
      coach = useCoachErrorMessages();
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <Probe />
        </I18nextProvider>,
      );
    });
    act(() => root.unmount());

    for (const [code, key] of Object.entries(MATERIAL_FILE_KEYS)) {
      expect(translation[key]?.trim()).toBeTruthy();
      expect(files[code]).toBe(translation[key]);
      expect(files[code]).not.toBe(coach[code]);
    }
    for (const [code, key] of Object.entries(MATERIAL_CODE_KEYS)) {
      expect(translation[key]?.trim()).toBeTruthy();
      expect(coach[code]).toBe(translation[key]);
      expect(files[code]).toBe(translation[key]);
    }
    // A file that cannot be read keeps the shared document text.
    expect(files.documentUnreadable).toBe(coach.documentUnreadable);
  },
);

// A question's pictures the model cannot read: the chat surfaces say so and point to another model.
const PICTURE_REFUSAL_KEY = "Picture.Error.ImagesUnsupported";

test("the personal Coach and the Assistant name a model that cannot read pictures in the picture words", async () => {
  const i18n = await catalogueI18n("en-US" as SupportedLocale);
  const translation = catalogues.find((entry) => entry.locale === "en-US")!.translation;
  const seen: string[] = [];
  function Probe() {
    seen.push(
      usePersonalCoachErrorMessages().imagesUnsupported,
      useAssistantErrorMessages().imagesUnsupported,
    );
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <Probe />
      </I18nextProvider>,
    );
  });
  act(() => root.unmount());
  const expected = translation[PICTURE_REFUSAL_KEY];
  expect(expected).toContain("cannot read pictures");
  expect(seen.slice(-2)).toEqual([expected, expected]);
});

// f-20261212-03: a feedback turn whose practice session cannot be read says so in its own words,
// never as the shorten-the-question text of an invalid input.
test.each(catalogues.map(({ locale }) => locale))(
  "the personal Coach names an unreadable practice session in its own words in %s",
  async (locale) => {
    const i18n = await catalogueI18n(locale as SupportedLocale);
    const translation = catalogues.find((entry) => entry.locale === locale)!.translation;
    const seen: string[] = [];
    function Probe() {
      const messages = usePersonalCoachErrorMessages();
      seen.push(messages.practiceSessionUnreadable, messages.invalidInput);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    await act(async () => {
      root.render(
        <I18nextProvider i18n={i18n}>
          <Probe />
        </I18nextProvider>,
      );
    });
    act(() => root.unmount());
    const [unreadable, invalid] = seen.slice(-2);
    expect(unreadable).toBe(translation["Coach.Error.PracticeSessionUnreadable"]);
    expect(unreadable).not.toBe(invalid);
  },
);
