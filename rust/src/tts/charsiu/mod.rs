//! CharsiuG2P: multilingual byte-level G2P via a ByT5-tiny seq2seq ONNX model.
//!
//! Three `ort` sessions implement the KV-cache autoregressive decode:
//! `encoder_model` (once), `decoder_model` (step 0, seeds all 16 KV presents),
//! and `decoder_with_past_model` (steps 1..N, 8 rolling decoder presents while
//! the 8 encoder K/V stay constant). Output IPA is remapped into Kokoro's
//! phoneme inventory (see [`remap`]). IO contract from #185 §3.
//!
use std::collections::hash_map::{Entry, HashMap};
use std::path::Path;

use anyhow::Result;
use ort::session::Session;

use crate::protocol::events;

pub(crate) mod decode;
pub(crate) mod remap;
pub(crate) mod tokenizer;

/// True when an espeak-style lang code selects Castilian Spanish (e.g. "es-ES").
/// LatAm regions ("es", "es-419", "es-MX", …) and non-Spanish codes are false.
pub(crate) fn is_castilian_region(lang: &str) -> bool {
    let lower = lang.to_ascii_lowercase();
    lower == "es-es" || lower.starts_with("es-es-")
}

/// Reduce a (possibly region-tagged) code to the base lang Charsiu understands:
/// "es-ES"/"es-419"/"es-MX" → "es"; "pt-br" → "pt"; passthrough otherwise.
pub(crate) fn base_lang(lang: &str) -> &str {
    // Canonical lowercase so routing guards and `normalize` (bare lowercase only) work even for "ES-ES".
    match lang
        .split('-')
        .next()
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("es") => "es",
        Some("fr") => "fr",
        Some("it") => "it",
        Some("pt") => "pt",
        _ => lang,
    }
}

/// CharsiuG2P phonemizer holding the three decode sessions.
pub struct Charsiu {
    encoder: Session,
    decoder: Session,
    decoder_past: Session,
}

impl Charsiu {
    /// Open the three ONNX sessions from a model directory containing
    /// `encoder_model.onnx`, `decoder_model.onnx`, `decoder_with_past_model.onnx`.
    pub fn load(dir: &Path) -> Result<Self> {
        let open = |name: &str| -> Result<Session> {
            let path = dir.join(name);
            crate::tts::open_session("CharsiuG2P", &path, crate::ort_env::session_builder())
        };
        Ok(Self {
            encoder: open("encoder_model.onnx")?,
            decoder: open("decoder_model.onnx")?,
            decoder_past: open("decoder_with_past_model.onnx")?,
        })
    }

    /// Phonemize `text` in language `lang` into Kokoro-vocab IPA.
    ///
    /// Splits on whitespace, runs the KV-cache greedy decode per word, decodes
    /// the byte ids, remaps to Kokoro's inventory, and rejoins with spaces.
    /// Supported langs map to CharsiuG2P tags: `es`→`<spa>`, `fr`→`<fra>`,
    /// `it`→`<ita>`, `pt`→`<por-bz>`. Other langs bail.
    // `&mut self`: ort `Session::run` mutates; `to_` name is correct semantics.
    #[allow(clippy::wrong_self_convention)]
    pub fn to_ipa(&mut self, text: &str, lang: &str) -> Result<String> {
        let tag = match base_lang(lang) {
            "es" => {
                // #511 Phase-0 spike found no Castilian tag (every candidate gave seseo /s/ or garbage).
                if is_castilian_region(lang) {
                    // User-facing, one-time per process (survives --stdin-loop).
                    use std::sync::Once;
                    static NOTE: Once = Once::new();
                    NOTE.call_once(|| {
                        events::warn(
                            events::W_GENERIC,
                            "note: Castilian (θ) pronunciation is unavailable; \
                             using Latin-American Spanish.",
                        );
                    });
                }
                "<spa>"
            }
            "fr" => "<fra>",
            "it" => "<ita>",
            "pt" => "<por-bz>",
            other => anyhow::bail!("CharsiuG2P: unsupported language {other:?}"),
        };

        words_to_ipa(text, |word| {
            let input_ids = tokenizer::encode_with_tag(word, tag);
            let out_ids = decode::greedy(
                &mut self.encoder,
                &mut self.decoder,
                &mut self.decoder_past,
                &input_ids,
            )?;
            let raw = tokenizer::decode(&out_ids);
            Ok(remap::remap(&raw))
        })
    }
}

/// The IPA of each word of `text`, in order; a repeated word is decoded once.
fn words_to_ipa(text: &str, mut decode: impl FnMut(&str) -> Result<String>) -> Result<String> {
    let mut known = HashMap::new();
    for word in text.split_whitespace() {
        if let Entry::Vacant(unknown) = known.entry(word) {
            unknown.insert(decode(word)?);
        }
    }
    let ipa: Vec<&str> = text
        .split_whitespace()
        .map(|word| known[word].as_str())
        .collect();
    Ok(ipa.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_repeated_word_is_decoded_once() {
        let mut decoded = Vec::new();
        let ipa = words_to_ipa("la casa la  casa La", |word| {
            decoded.push(word.to_string());
            Ok(format!("<{word}>"))
        });
        assert_eq!(ipa.unwrap(), "<la> <casa> <la> <casa> <La>");
        assert_eq!(decoded, ["la", "casa", "La"]);
    }

    #[test]
    fn castilian_region_detection() {
        assert!(is_castilian_region("es-ES"));
        assert!(is_castilian_region("es-es"));
        assert!(!is_castilian_region("es"));
        assert!(!is_castilian_region("es-419"));
        assert!(!is_castilian_region("es-MX"));
        assert!(!is_castilian_region("fr"));
    }

    #[test]
    fn base_lang_canonicalizes_case_and_region() {
        assert_eq!(base_lang("es-ES"), "es");
        assert_eq!(base_lang("ES-ES"), "es");
        assert_eq!(base_lang("es-419"), "es");
        assert_eq!(base_lang("pt-BR"), "pt");
        assert_eq!(base_lang("FR"), "fr");
        assert_eq!(base_lang("de"), "de");
        assert_eq!(base_lang("en-us"), "en-us");
    }

    /// Gated on CHARSIU_ONNX env var. Skipped when unset so default CI stays fast.
    #[test]
    fn to_ipa_phonemizes_when_model_available() {
        let Some(dir) = std::env::var_os("CHARSIU_ONNX") else {
            assert!(
                std::env::var_os("KESHA_REQUIRE_G2P_TESTS").is_none(),
                "CHARSIU_ONNX unset while KESHA_REQUIRE_G2P_TESTS is set — this lane stages \
             CharsiuG2P, and these IPA assertions are what own phoneme fidelity (#741)"
            );
            eprintln!("CHARSIU_ONNX not set; skipping");
            return;
        };
        let mut g = Charsiu::load(std::path::Path::new(&dir)).unwrap();
        // Authoritative #185 reference: French "bonjour" → "bɔ̃ʒuʁ".
        assert_eq!(g.to_ipa("bonjour", "fr").unwrap(), "bɔ̃ʒuʁ");
        // Spanish/Italian/Portuguese: non-empty AND zero-OOV after remap.
        let vocab = crate::tts::tokenizer::Tokenizer::load().unwrap();
        for (w, lang) in [
            ("hola", "es"),
            ("mundo", "es"),
            ("cucina", "it"),
            ("jabuti", "pt"),
        ] {
            let ipa = g.to_ipa(w, lang).unwrap();
            assert!(!ipa.is_empty(), "empty IPA for {w}");
            let nonspace = ipa.chars().filter(|c| !c.is_whitespace()).count();
            assert_eq!(
                vocab.encode(&ipa).len(),
                nonspace,
                "OOV leaked: {w} -> {ipa:?}"
            );
        }
    }
}
