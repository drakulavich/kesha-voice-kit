//! Cyrillic letter-name table for spelling-out abbreviations.
//!
//! Joined with single spaces. Ъ and Ь are
//! silent; their entries are kept in the table for completeness so the
//! match is exhaustive.
//!
//! Letter-name forms are tuned to user-validated pronunciation (#232):
//! Л = "эл" (not "эль"), Ф = "эф" (not "фэ"), Ш = "шэ" (not "ша").
//! С is position-dependent: "сэ" at index 0 (start of token), "эс" elsewhere
//! (e.g. США → "сэ шэ а", ФСБ → "эф эс бэ", ЕС → "е эс").
//! Some tokens use whole-acronym forms that sound more natural than naive
//! per-character expansion (АЭС, ЦСКА).
//! Digits carry their number names so `<say-as characters>405</say-as>` reads
//! «четыре ноль пять» rather than as one number (#891).

const LETTERS: &[(char, &str)] = &[
    ('а', "а"),
    ('б', "бэ"),
    ('в', "вэ"),
    ('г', "гэ"),
    ('д', "дэ"),
    ('е', "е"),
    ('ё', "ё"),
    ('ж', "жэ"),
    ('з', "зэ"),
    ('и', "и"),
    ('й', "ий"),
    ('к', "ка"),
    ('л', "эл"),
    ('м', "эм"),
    ('н', "эн"),
    ('о', "о"),
    ('п', "пэ"),
    ('р', "эр"),
    ('с', "эс"),
    ('т', "тэ"),
    ('у', "у"),
    ('ф', "эф"),
    ('х', "ха"),
    ('ц', "цэ"),
    ('ч', "че"),
    ('ш', "шэ"),
    ('щ', "ща"),
    ('ъ', ""),
    ('ы', "ы"),
    ('ь', ""),
    ('э', "э"),
    ('ю', "ю"),
    ('я', "я"),
    ('0', "ноль"),
    ('1', "один"),
    ('2', "два"),
    ('3', "три"),
    ('4', "четыре"),
    ('5', "пять"),
    ('6', "шесть"),
    ('7', "семь"),
    ('8', "восемь"),
    ('9', "девять"),
];

/// Expand `input` to space-separated Russian letter names.
/// Other letters stand apart as they are, for the voice to name; the rest passes through. Silent letters
/// (Ъ, Ь) are dropped without leaving a double space.
///
/// Position-dependent rule: С at index 0 (start of the token) uses "сэ";
/// С elsewhere uses "эс". E.g. США → "сэ шэ а", ФСБ → "эф эс бэ".
pub(super) fn expand_chars(input: &str) -> String {
    if let Some(expanded) = phrase_override(input) {
        return expanded.to_string();
    }

    let mut out = String::with_capacity(input.len() * 3);
    // Spaces only around letters and digits ("AБ1" → "A бэ один", "---" → "---").
    let mut last_was_named = false;
    for (i, c) in input.chars().enumerate() {
        let lc = c.to_lowercase().next().unwrap_or(c);

        let name = if i == 0 && lc == 'с' {
            Some("сэ")
        } else {
            LETTERS.iter().find(|(k, _)| *k == lc).map(|(_, v)| *v)
        };

        match name {
            Some("") => {} // silent (Ъ, Ь)
            Some(s) => {
                if !out.is_empty() {
                    out.push(' ');
                }
                out.push_str(s);
                last_was_named = true;
            }
            None => {
                if last_was_named || (c.is_alphabetic() && !out.is_empty()) {
                    out.push(' ');
                }
                out.push(c);
                last_was_named = c.is_alphabetic();
            }
        }
    }
    out
}

fn phrase_override(input: &str) -> Option<&'static str> {
    match input {
        "АЭС" | "аэс" => Some("а эс"),
        "ЦСКА" | "цска" => Some("цэ эс ка"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voz_expands_to_three_letter_names() {
        assert_eq!(expand_chars("ВОЗ"), "вэ о зэ");
    }

    #[test]
    fn empty_input_returns_empty() {
        assert_eq!(expand_chars(""), "");
    }

    #[test]
    fn yo_is_distinct_from_ye() {
        assert_eq!(expand_chars("ЁЛЬ"), "ё эл");
        assert_eq!(expand_chars("ЕЛЬ"), "е эл");
    }

    #[test]
    fn yat_is_silent_no_double_space() {
        // ОБЪЁМ would be word-shaped, but we still want a clean expansion if forced.
        assert_eq!(expand_chars("ОБЪЁМ"), "о бэ ё эм");
    }

    #[test]
    fn soft_sign_is_silent() {
        assert_eq!(expand_chars("МЬ"), "эм");
    }

    #[test]
    fn full_alphabet_round_trip() {
        let alphabet = "АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ";
        let result = expand_chars(alphabet);
        let pieces: Vec<&str> = result.split(' ').collect();
        // 33 letters minus the two silent (Ъ, Ь) = 31 audible tokens.
        assert_eq!(pieces.len(), 31, "got: {result}");
    }

    #[test]
    fn lowercase_input_works() {
        assert_eq!(expand_chars("воз"), "вэ о зэ");
    }

    #[test]
    fn non_cyrillic_passes_through() {
        // The matcher (T4) won't pass non-Cyrillic to us; this is a sanity guard
        // for explicit <say-as> with mixed input.
        assert_eq!(expand_chars("AБ1"), "A бэ один");
    }

    /// The voice reads a lone Latin letter by its name, and `abc` as a word.
    #[test]
    fn latin_letters_stand_apart() {
        assert_eq!(expand_chars("abc"), "a b c");
        assert_eq!(expand_chars("b2b"), "b два b");
    }

    #[test]
    fn pure_non_cyrillic_passes_through_without_leading_space() {
        assert_eq!(expand_chars("---"), "---");
    }

    #[test]
    fn digits_are_read_out_one_by_one() {
        assert_eq!(expand_chars("123"), "один два три");
        assert_eq!(expand_chars("405"), "четыре ноль пять");
    }

    #[test]
    fn s_at_start_uses_se_form() {
        assert_eq!(expand_chars("США"), "сэ шэ а");
        assert_eq!(expand_chars("СНГ"), "сэ эн гэ");
    }

    #[test]
    fn user_validated_abbreviation_forms() {
        assert_eq!(expand_chars("ФСБ"), "эф эс бэ");
        assert_eq!(expand_chars("ЕС"), "е эс");
        assert_eq!(expand_chars("АЭС"), "а эс");
        assert_eq!(expand_chars("ЦСКА"), "цэ эс ка");
        assert_eq!(expand_chars("РФ"), "эр эф");
        // Ш is now "шэ" (not "ша") — user-confirmed.
        assert_eq!(expand_chars("ШУМ"), "шэ у эм");
        // Л is now "эл" (not "эль") — user-confirmed.
        assert_eq!(expand_chars("ЛЛМ"), "эл эл эм");
    }
}
