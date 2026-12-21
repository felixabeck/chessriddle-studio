//! The language an answer is written in, so the voice of that language reads it.

/// The shortest text worth guessing a language from.
const MIN_CHARS: usize = 20;
/// How much of an answer is enough to tell its language.
const MAX_CHARS: usize = 4000;

/// The languages an answer may be in, with their ISO 639-1 codes.
const LANGUAGES: [(whatlang::Lang, &str); 18] = [
    (whatlang::Lang::Deu, "de"),
    (whatlang::Lang::Eng, "en"),
    (whatlang::Lang::Spa, "es"),
    (whatlang::Lang::Fra, "fr"),
    (whatlang::Lang::Ita, "it"),
    (whatlang::Lang::Nld, "nl"),
    (whatlang::Lang::Nob, "nb"),
    (whatlang::Lang::Pol, "pl"),
    (whatlang::Lang::Por, "pt"),
    (whatlang::Lang::Rus, "ru"),
    (whatlang::Lang::Tur, "tr"),
    (whatlang::Lang::Ukr, "uk"),
    (whatlang::Lang::Cmn, "zh"),
    (whatlang::Lang::Jpn, "ja"),
    (whatlang::Lang::Kor, "ko"),
    (whatlang::Lang::Hin, "hi"),
    (whatlang::Lang::Ind, "id"),
    (whatlang::Lang::Bel, "be"),
];

/// The ISO 639-1 code of `text`'s language, or `None` when it is too short or not reliable.
pub(crate) fn detect(text: &str) -> Option<String> {
    let text: String = text.chars().take(MAX_CHARS).collect();
    if text.chars().filter(|c| c.is_alphabetic()).count() < MIN_CHARS {
        return None;
    }
    // Only the languages Studio speaks compete: a near relative outside them (Catalan beside
    // Spanish, say) would otherwise make a clear answer look unreliable.
    let detector =
        whatlang::Detector::with_allowlist(LANGUAGES.iter().map(|(lang, _)| *lang).collect());
    let info = detector.detect(&text)?;
    if !info.is_reliable() {
        return None;
    }
    let code = LANGUAGES
        .iter()
        .find(|(lang, _)| *lang == info.lang())
        .map(|(_, code)| *code)?;
    Some(code.to_owned())
}

#[cfg(test)]
mod tests {
    use super::detect;

    #[test]
    fn answers_in_studio_languages_are_told_apart() {
        let cases = [
            ("Nach dem dreißigsten Zug hast du den Bauern auf f3 gespielt, und die Stellung war gewonnen.", "de"),
            ("After the thirtieth move you played the pawn to f3, and the position was winning.", "en"),
            ("Después de la jugada treinta jugaste el peón a f3 y la posición estaba ganada.", "es"),
            ("Après le trentième coup, tu as joué le pion en f3 et la position était gagnante.", "fr"),
            ("После тридцатого хода ты сыграл пешкой на f3, и позиция была выигранной.", "ru"),
        ];
        for (text, code) in cases {
            assert_eq!(detect(text).as_deref(), Some(code), "{text}");
        }
    }

    #[test]
    fn a_short_text_has_no_language() {
        assert_eq!(detect("Nf3"), None);
        assert_eq!(detect(""), None);
    }
}
