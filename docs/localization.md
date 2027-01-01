# Localization contract

All user-visible application text must use `t()` or `<Trans>`. Run `pnpm i18n:extract`, then `pnpm i18n:check` before submitting a change. The latter is a release gate: it requires the exact extracted key set and a non-empty translated value in every shipped catalogue.

`pnpm i18n:jsx` rejects hard-coded JSX text and the user-facing `aria-label`, `label`, `placeholder`, `description`, `title`, and `alt` attributes. It exempts proper product names and their canonical URLs (`ChessRiddle Studio`, `En Croissant`, `Lichess`, `Chess.com`, `chess.com`, `www.encroissant.org`) only in the files listed in `productIdentitySources` in `scripts/check-untranslated-jsx.mjs`, and exempts chess/technical notation (`FEN`, `PGN`, `ELO`, `UCI_*`, `WDL`, `ACPL`, `n/s`, `O-O`, `O-O-O`, and date/unknown-value notation). In `PiecesSelect.tsx`, `SoundSelect.tsx` and `SettingsPage.tsx` it also accepts plain words, because piece sets, sound sets and languages stand there under their own names: check other text in these files by hand. New exceptions need a documented reason in the checker; ordinary UI labels, errors, hints, tooltips, and native-dialog copy are never exempt.

The application lazy-loads the selected locale and `en-US` fallback. Always call `changeLocale()` rather than `i18n.changeLanguage()` directly so a selected language is loaded before it becomes active.

For a finite set of messages, use literal keys in each `t()` call so extraction retains them. Adding catalogue entries alone does not preserve dynamically constructed keys. Test these messages against the shipped catalogues with fallback disabled after extraction.

## Adding a language

A language ships complete: the whole catalogue and every Guide topic in one change, so no interface is half in English.

1. Register the locale in `src/i18n.ts`, `i18next.config.ts` and `scripts/i18n-completeness.mjs`, and offer it under its own name in `SettingsPage.tsx`.
2. Add `src/translation/<locale>.json` with every `en-US` key and the plural forms of the language. `pnpm i18n:extract` puts the keys in order. A text equal to the English one fails `pnpm i18n:check`, except for what `untranslatedTechnicalTerm` in `scripts/i18n-completeness.mjs` exempts (including any single capitalised ASCII word, so check those by hand); for a failing text, reword it, or, when the word really is the same, add its `<locale>:<key>` to `sameAsEnglish` there.
3. Translate every topic into `src/components/assistant/topics/<locale>/`. `source:` is the first 16 hex digits of the English file's SHA-256, and labels and link targets stay the same.
4. Add the piece letters players write on their scoresheets to `src/utils/moveNotation.ts`.
5. If the website has a recorded voice for the language, add its words to `src/utils/moveSpeech.ts`, spelled as in the published manifest, and the voice to `VOICES` in `src-tauri/src/voice.rs`.
6. For reading Coach answers aloud, add the language to `LANGUAGES` in `src-tauri/src/speech/language.rs`, also when it gets no voice. Where a Piper voice with a licence that allows redistribution exists, add it to `engines/speech/catalog/sources.tsv` and publish it as "Speech voices and the speech helper" in `docs/catalog-databases.md` describes. Add the language's abbreviations and words around times to `ABBREVIATIONS` and `TIME_WORDS` in `src/utils/coach/answerSpeech.ts`, and, if it has no recorded voice (step 5), its move words to `COACH_VOCABULARIES` there.
7. Take chess terms from the website's catalogue for the language, and look at the main pages in a wide and a narrow window.
