//! Russian-specific text normalization.
//!
//! The GigaEdge voices prepare their text themselves, numbers and acronyms included;
//! [`normalize_segments`] covers the SSML tags they do not know.

pub(super) mod letter_table;

use crate::tts::ssml::Segment;
use unicode_normalization::UnicodeNormalization;

/// Fullwidth Latin, digits and marks as their ASCII twins, which the voice reads, and NFC, so that `й` is
/// one character. The rest of NFKC would take `№`, `²` and `½` from the model's own rules.
fn fold_fullwidth(text: &str) -> String {
    text.chars()
        .map(|c| match c {
            '\u{FF01}'..='\u{FF5E}' => char::from_u32(c as u32 - 0xFEE0).unwrap_or(c),
            other => other,
        })
        .nfc()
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
            Segment::Ipa { ph, text } => Segment::Ipa {
                ph,
                text: fold_fullwidth(&text),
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

    #[test]
    fn a_letter_and_its_mark_become_one_letter() {
        let segments = vec![
            Segment::Text("Мои\u{306} е\u{308}жик ½".to_string()),
            Segment::Spell("И\u{306}Е\u{308}".to_string()),
            Segment::Emphasis {
                content: "и\u{306}+од".to_string(),
                suppress: false,
            },
            Segment::Ipa {
                ph: "moi\u{306}".to_string(),
                text: "Мои\u{306}".to_string(),
            },
        ];
        assert_eq!(
            normalize_segments(segments),
            vec![
                Segment::Text("Мо\u{439} \u{451}жик ½".to_string()),
                Segment::Text("ий \u{451}".to_string()),
                Segment::Text("\u{439}+од".to_string()),
                Segment::Ipa {
                    ph: "moi\u{306}".to_string(),
                    text: "Мо\u{439}".to_string(),
                },
            ]
        );
    }

    /// The model's text preparation needs the digits and capitals it would otherwise not see.
    #[test]
    fn text_reaches_the_model_as_written() {
        let text = vec![Segment::Text("МРТ, кабинет 405, гитх+аб".to_string())];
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
        // Regression: <prosody rate="slow"><say-as characters>ЖСК</say-as></prosody>
        // must still letter-spell the inner content.
        let out = normalize_segments(vec![Segment::ProsodyRate {
            rate: 0.75,
            content: vec![Segment::Spell("ЖСК".to_string())],
        }]);
        assert_eq!(
            out,
            vec![Segment::ProsodyRate {
                rate: 0.75,
                content: vec![Segment::Text("жэ эс ка".to_string())],
            }]
        );
    }
}
