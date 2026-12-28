//! English-specific text normalization for the Kokoro path.
//!
//! Two tables: `letter_table::expand_chars` (letter-spelling) and
//! `acronym::IPA_LEXICON` / `acronym::STOP_LIST` (IPA overrides / pass-throughs).
//!
//! Closes #244.

pub(super) mod acronym;
pub(super) mod letter_table;
pub mod numbers;

use crate::tts::script::fold_letters;
use crate::tts::ssml::Segment;

/// True for any English variant (`en`, `en-us`, `en-gb`, …).
/// Centralized so all call sites (plain/SSML/stdin-loop) agree on the gate.
pub fn is_en(lang: &str) -> bool {
    lang.starts_with("en")
}

/// The pronunciation overrides the ANE path installs, as `(word, IPA)` pairs.
///
/// [`normalize_segments`] applies the full table by substitution, which suits an
/// engine taking IPA. FluidAudio does its own G2P from raw text and instead
/// accepts the table itself, so the ANE path hands it these pairs at init
/// (#818).
pub fn ane_ipa_overrides() -> Vec<(&'static str, &'static str)> {
    acronym::IPA_LEXICON.to_vec()
}

/// Normalize a segment list for the Kokoro path.
/// `ProsodyRate` content is recursively normalized so that IPA_LEXICON
/// overrides, `<say-as characters>`, and `<emphasis>` warnings remain active
/// for nested segments.
pub fn normalize_segments(segs: Vec<Segment>, auto_expand: bool) -> Vec<Segment> {
    segs.into_iter()
        .flat_map(|s| match s {
            Segment::Spell(t) => vec![Segment::Text(letter_table::expand_chars(&fold_letters(&t)))],
            Segment::Emphasis { content, suppress } => {
                if !suppress {
                    crate::tts::warn::warn_once(
                        "emphasis-ignored",
                        "<emphasis> stress markers are honored only on ru-giga-* voices; \
                         stripping `+` from content for this voice",
                    );
                }
                let stripped = crate::tts::strip_emphasis_markers(fold_letters(&content));
                vec![Segment::Text(numbers::verbalize(&stripped).into_owned())]
            }
            Segment::Text(t) => {
                acronym::expand_to_segments(&numbers::verbalize(&fold_letters(&t)), auto_expand)
            }
            Segment::ProsodyRate { rate, content } => vec![Segment::ProsodyRate {
                rate,
                content: normalize_segments(content, auto_expand),
            }],
            other => vec![other],
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn ane_feed_is_the_whole_table() {
        assert_eq!(ane_ipa_overrides(), acronym::IPA_LEXICON.to_vec());
    }

    #[test]
    fn an_accented_letter_is_spelled_by_its_base_letter_in_either_unicode_form() {
        for text in ["Caf\u{e9}", "Cafe\u{301}"] {
            assert_eq!(
                normalize_segments(vec![Segment::Spell(text.to_string())], false),
                vec![Segment::Text("see ay ef ee".to_string())],
                "{text:?}"
            );
        }
    }

    #[test]
    fn currency_and_comma_grouped_amounts_are_spoken_before_g2p() {
        // Both Kokoro G2Ps drop the sign and lose a comma-grouped amount entirely.
        let out = normalize_segments(vec![Segment::Text("He paid $1,234.56".to_string())], false);
        let spoken = match out.as_slice() {
            [Segment::Text(t)] => t.clone(),
            other => panic!("expected one text segment, got {other:?}"),
        };
        assert_eq!(
            spoken,
            "He paid one thousand two hundred thirty four dollars and fifty six cents"
        );
    }

    #[test]
    fn spell_segment_becomes_text_via_letter_table() {
        let out = normalize_segments(vec![Segment::Spell("EPAM".to_string())], false);
        assert_eq!(out, vec![Segment::Text("ee pee ay em".to_string())]);
    }

    #[test]
    fn spell_wins_even_when_auto_expand_is_false() {
        let out = normalize_segments(vec![Segment::Spell("OK".to_string())], false);
        assert_eq!(out, vec![Segment::Text("oh kay".to_string())]);
    }

    #[test]
    fn break_and_ipa_pass_through() {
        let segs = vec![
            Segment::Break(Duration::from_millis(500)),
            Segment::Ipa {
                ph: "əˈpæm".to_string(),
                text: "APAM".to_string(),
            },
        ];
        assert_eq!(normalize_segments(segs.clone(), true), segs);
    }

    #[test]
    fn emphasis_strips_plus_marker_and_yields_text() {
        let out = normalize_segments(
            vec![Segment::Emphasis {
                content: "д+ома".to_string(),
                suppress: false,
            }],
            false,
        );
        assert_eq!(out, vec![Segment::Text("дома".to_string())]);
    }

    #[test]
    fn emphasis_without_plus_still_yields_text() {
        let out = normalize_segments(
            vec![Segment::Emphasis {
                content: "regular text".to_string(),
                suppress: false,
            }],
            false,
        );
        assert_eq!(out, vec![Segment::Text("regular text".to_string())]);
    }

    #[test]
    fn emphasis_content_verbalizes_decimals_and_amounts() {
        let out = normalize_segments(
            vec![Segment::Emphasis {
                content: "5.5 or $3".to_string(),
                suppress: true,
            }],
            false,
        );
        assert_eq!(
            out,
            vec![Segment::Text(
                "five point five or three dollars".to_string()
            )]
        );
    }

    #[test]
    fn emphasis_suppress_strips_plus_without_warning() {
        let out = normalize_segments(
            vec![Segment::Emphasis {
                content: "д+ома".to_string(),
                suppress: true,
            }],
            false,
        );
        assert_eq!(out, vec![Segment::Text("дома".to_string())]);
    }

    #[test]
    fn prosody_rate_recurses_ipa_lexicon_inside() {
        // Regression: EPAM inside <prosody rate> must still hit IPA_LEXICON.
        let out = normalize_segments(
            vec![Segment::ProsodyRate {
                rate: 0.75,
                content: vec![Segment::Text("EPAM partners".to_string())],
            }],
            false,
        );
        assert_eq!(
            out,
            vec![Segment::ProsodyRate {
                rate: 0.75,
                content: vec![
                    Segment::Ipa {
                        ph: "ˈiːpæm".to_string(),
                        text: "EPAM".to_string()
                    },
                    Segment::Text(" partners".to_string()),
                ],
            }]
        );
    }

    #[test]
    fn prosody_rate_recurses_spell_inside() {
        // Regression: <prosody rate><say-as characters>EPAM</say-as></prosody>
        // must still letter-spell the inner content.
        let out = normalize_segments(
            vec![Segment::ProsodyRate {
                rate: 1.25,
                content: vec![Segment::Spell("EPAM".to_string())],
            }],
            false,
        );
        assert_eq!(
            out,
            vec![Segment::ProsodyRate {
                rate: 1.25,
                content: vec![Segment::Text("ee pee ay em".to_string())],
            }]
        );
    }
}
