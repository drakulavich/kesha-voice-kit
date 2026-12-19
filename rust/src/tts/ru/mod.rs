//! Russian-specific text normalization.
//!
//! [`normalize_segments`] is what the GigaEdge voices need: `letter_table::expand_chars` spells
//! `<say-as interpret-as="characters">` letter by letter. [`expand_text`] with `acronym` and
//! `numbers` served Vosk, which read neither.

pub(super) mod acronym;
pub(super) mod letter_table;
pub(super) mod numbers;

use std::borrow::Cow;

use crate::tts::ssml::Segment;

/// Normalize plain text for Vosk: numbers always become words, acronyms are
/// spelled out only when `expand_abbrev` is set.
///
/// Digits are not an abbreviation feature — `--no-expand-abbrev` suppresses
/// letter-spelling, never number verbalization, because raw digits reach
/// Vosk's G2P and are dropped in silence (#891).
pub fn expand_text(text: &str, expand_abbrev: bool) -> String {
    let expanded: Cow<'_, str> = if expand_abbrev {
        Cow::Owned(acronym::expand_acronyms(text))
    } else {
        Cow::Borrowed(text)
    };
    numbers::verbalize(&expanded)
}

/// Fullwidth Latin, digits and marks as their ASCII twins, which the voice reads. The rest of NFKC
/// would take `№`, `²` and `½` from the model's own rules.
fn fold_fullwidth(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            other => other,
        })
        .collect()
}

/// Turn the SSML segments that need Russian rules into text for the GigaEdge voices, whose own text
/// preparation reads everything else.
///
/// `ProsodyRate` recurses into its `content` so that `<prosody rate>` does not
/// silently disable `<say-as characters>` or `<emphasis>` for nested segments.
pub fn normalize_segments(segs: Vec<Segment>) -> Vec<Segment> {
    segs.into_iter()
        .map(|s| match s {
            Segment::Text(t) => Segment::Text(fold_fullwidth(&t)),
            Segment::Spell(t) => Segment::Text(letter_table::expand_chars(&fold_fullwidth(&t))),
            Segment::Emphasis { content, suppress } => {
                let content = fold_fullwidth(&content);
                if suppress {
                    let stripped = crate::tts::strip_emphasis_markers(content);
                    Segment::Text(stripped)
                } else {
                    if !content.contains('+') {
                        crate::tts::warn::warn_once(
                            "emphasis-no-plus",
                            "<emphasis> content has no `+` marker; \
                             ru-giga-* voices move the stress only to the vowel after a `+`, \
                             as in `сл+ово`",
                        );
                    }
                    Segment::Text(content)
                }
            }
            Segment::ProsodyRate { rate, content } => Segment::ProsodyRate {
                rate,
                content: normalize_segments(content),
            },
            other => other,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn plain_text_path_verbalizes_digits() {
        // #891: bare digits reach Vosk's G2P and are silently dropped —
        // `kesha say "Кабинет 405."` speaks "Кабинет".
        assert_eq!(expand_text("Кабинет 405.", true), "Кабинет четыреста пять.");
        assert_eq!(
            expand_text("Кабинет 405.", false),
            "Кабинет четыреста пять."
        );
    }

    #[test]
    fn fullwidth_forms_become_ascii_and_other_signs_stay() {
        let segments = vec![
            Segment::Text("Ｒｏｏｍ　！～ № ² ½".to_string()),
            Segment::Spell("Ａ１".to_string()),
            Segment::Emphasis {
                content: "Ｒ＋ｏｏｍ".to_string(),
                suppress: false,
            },
        ];
        assert_eq!(
            normalize_segments(segments),
            vec![
                Segment::Text("Room　!~ № ² ½".to_string()),
                Segment::Text("A один".to_string()),
                Segment::Text("R+oom".to_string()),
            ]
        );
    }

    /// The model's text preparation needs the digits and capitals it would otherwise not see.
    #[test]
    fn text_reaches_the_model_as_written() {
        let text = vec![Segment::Text("ФСБ, кабинет 405, гитх+аб".to_string())];
        assert_eq!(normalize_segments(text.clone()), text);
    }

    #[test]
    fn spelled_digits_are_not_re_read_as_a_cardinal() {
        // <say-as characters>405</say-as> asked for digit-by-digit; the
        // number pass must find nothing left to do (#891).
        let out = normalize_segments(vec![Segment::Spell("405".to_string())]);
        assert_eq!(out, vec![Segment::Text("четыре ноль пять".to_string())]);
    }

    #[test]
    fn acronyms_and_numbers_compose_in_one_pass() {
        // The two rewrites read disjoint token shapes, so neither can eat the
        // other's input — but «МФЦ 405» is the case that proves it.
        assert_eq!(expand_text("МФЦ 405", true), "эм эф цэ четыреста пять");
        assert_eq!(expand_text("МФЦ 405", false), "МФЦ четыреста пять");
        // A `+` stress marker is not a digit run and must survive untouched.
        assert_eq!(expand_text("д+ома 405", false), "д+ома четыреста пять");
    }

    #[test]
    fn spell_segment_becomes_text_via_letter_table() {
        let out = normalize_segments(vec![Segment::Spell("ВОЗ".to_string())]);
        assert_eq!(out, vec![Segment::Text("вэ о зэ".to_string())]);
    }

    #[test]
    fn break_and_ipa_pass_through() {
        let segs = vec![
            Segment::Break(Duration::from_millis(500)),
            Segment::Ipa {
                ph: "ɪpɑ".to_string(),
                text: "ипа".to_string(),
            },
        ];
        assert_eq!(normalize_segments(segs.clone()), segs);
    }

    #[test]
    fn emphasis_with_plus_marker_passes_through() {
        let out = normalize_segments(vec![Segment::Emphasis {
            content: "д+ома".to_string(),
            suppress: false,
        }]);
        assert_eq!(out, vec![Segment::Text("д+ома".to_string())]);
    }

    #[test]
    fn emphasis_suppress_strips_plus() {
        let out = normalize_segments(vec![Segment::Emphasis {
            content: "д+ома".to_string(),
            suppress: true,
        }]);
        assert_eq!(out, vec![Segment::Text("дома".to_string())]);
    }

    #[test]
    fn emphasis_without_plus_still_yields_text() {
        // Data shape only — the warn_once side-effect is tested by absence of
        // panic and by the helper's own tests in tts::ru::warn.
        let out = normalize_segments(vec![Segment::Emphasis {
            content: "обычное слово".to_string(),
            suppress: false,
        }]);
        assert_eq!(out, vec![Segment::Text("обычное слово".to_string())]);
    }

    #[test]
    fn prosody_rate_recurses_spell_inside() {
        // Regression: <prosody rate="slow"><say-as characters>ФСБ</say-as></prosody>
        // must still letter-spell the inner content.
        let out = normalize_segments(vec![Segment::ProsodyRate {
            rate: 0.75,
            content: vec![Segment::Spell("ФСБ".to_string())],
        }]);
        assert_eq!(
            out,
            vec![Segment::ProsodyRate {
                rate: 0.75,
                content: vec![Segment::Text("эф эс бэ".to_string())],
            }]
        );
    }
}
