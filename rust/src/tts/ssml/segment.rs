use std::time::Duration;

/// A linearized slice of an SSML document.
#[derive(Debug, Clone, PartialEq)]
pub enum Segment {
    /// Plain text to feed into the G2P → engine pipeline.
    Text(String),
    /// Pre-phonemized IPA (from a `<phoneme>` override) and the text it wrapped.
    /// Engines with no IPA input speak `text`; an engine that takes IPA uses `ph`.
    Ipa {
        ph: String,
        text: String,
    },
    Break(Duration),
    /// `<say-as interpret-as="characters">`. GigaEdge expands via `letter_table::expand_chars`;
    /// other engines receive it as text until per-engine support lands.
    Spell(String),
    /// `<emphasis>` content. GigaEdge honors `+vowel` stress markers (#233); other engines strip them.
    /// `suppress` (`level="none"`) forces stripping regardless of voice.
    Emphasis {
        content: String,
        suppress: bool,
    },
    /// `<prosody rate>` wrapping the full utterance. Dispatcher multiplies `rate` by `--rate`.
    /// Mid-utterance prosody is warned+stripped at parse time.
    ProsodyRate {
        rate: f32,
        content: Vec<Segment>,
    },
}

/// Default `<break/>` duration when the `time` attribute is omitted.
/// Matches SSML 1.1's "medium" strength interpretation in most engines.
pub(super) const DEFAULT_BREAK: Duration = Duration::from_millis(250);
