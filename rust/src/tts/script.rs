//! Which scripts a voice's G2P can pronounce, decided from the text rather than from the voice's language: a dominant unsupported script refuses before inference, a minority run synthesizes with one warning (#492).
use std::borrow::Cow;

use unicode_normalization::UnicodeNormalization;

use crate::coded_bail;
use crate::errors::ErrorCode;
use crate::tts::token::{for_each_token, split_punct, TokenEvent};

/// Writing systems the classifier can tell apart. `Unknown` is any letter
/// outside them — never supported, so an Armenian or Ethiopic run refuses
/// rather than reaching a G2P that would drop it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Script {
    Latin,
    Cyrillic,
    Greek,
    Hebrew,
    Arabic,
    Devanagari,
    Thai,
    Han,
    Kana,
    Hangul,
    Unknown,
}

impl Script {
    /// Reads as a noun phrase in "the text is mostly {} script".
    pub fn name(self) -> &'static str {
        match self {
            Script::Latin => "Latin",
            Script::Cyrillic => "Cyrillic",
            Script::Greek => "Greek",
            Script::Hebrew => "Hebrew",
            Script::Arabic => "Arabic",
            Script::Devanagari => "Devanagari",
            Script::Thai => "Thai",
            Script::Han => "Han (Chinese characters)",
            Script::Kana => "Japanese kana",
            Script::Hangul => "Hangul",
            Script::Unknown => "an unrecognized",
        }
    }

    /// Kokoro/GigaEdge voices this build ships that phonemize the script.
    fn builtin_voices(self) -> &'static [&'static str] {
        match self {
            Script::Latin => &["en-am_michael"],
            Script::Cyrillic => &["ru-giga-m01"],
            Script::Han if super::voices::ANE_VOICES => &["zh-zm_050"],
            _ => &[],
        }
    }
}

const LATIN_ONLY: &[Script] = &[Script::Latin];
const CYRILLIC_AND_LATIN: &[Script] = &[Script::Cyrillic, Script::Latin];
const HAN_AND_LATIN: &[Script] = &[Script::Han, Script::Latin];

/// The scripts `voice_id`'s G2P handles, or `None` for a voice this gate does not model.
pub fn supported_scripts(voice_id: &str) -> Option<&'static [Script]> {
    let prefix = voice_id.split('-').next()?;
    match prefix {
        // The hi/ja packs ship Latin-only G2P, which is why romanized input works and native script does not (#492).
        "en" | "es" | "fr" | "it" | "pt" | "hi" | "ja" => Some(LATIN_ONLY),
        "ru" => Some(CYRILLIC_AND_LATIN),
        "zh" => Some(HAN_AND_LATIN),
        _ => None,
    }
}

fn script_of(c: char) -> Option<Script> {
    if !c.is_alphabetic() {
        return None;
    }
    Some(match c {
        'a'..='z' | 'A'..='Z' => Script::Latin,
        '\u{00C0}'..='\u{024F}' | '\u{1E00}'..='\u{1EFF}' => Script::Latin,
        '\u{0370}'..='\u{03FF}' | '\u{1F00}'..='\u{1FFF}' => Script::Greek,
        '\u{0400}'..='\u{052F}' => Script::Cyrillic,
        '\u{0590}'..='\u{05FF}' | '\u{FB1D}'..='\u{FB4F}' => Script::Hebrew,
        '\u{0600}'..='\u{06FF}'
        | '\u{0750}'..='\u{077F}'
        | '\u{FB50}'..='\u{FDFF}'
        | '\u{FE70}'..='\u{FEFF}' => Script::Arabic,
        '\u{0900}'..='\u{097F}' | '\u{A8E0}'..='\u{A8FF}' => Script::Devanagari,
        '\u{0E00}'..='\u{0E7F}' => Script::Thai,
        '\u{3040}'..='\u{30FF}' | '\u{31F0}'..='\u{31FF}' => Script::Kana,
        '\u{1100}'..='\u{11FF}' | '\u{3130}'..='\u{318F}' | '\u{AC00}'..='\u{D7AF}' => {
            Script::Hangul
        }
        '\u{3005}'
        | '\u{3400}'..='\u{4DBF}'
        | '\u{4E00}'..='\u{9FFF}'
        | '\u{F900}'..='\u{FAFF}'
        | '\u{20000}'..='\u{2A6DF}'
        | '\u{2A700}'..='\u{2CEAF}'
        | '\u{2CEB0}'..='\u{2EBEF}' => Script::Han,
        _ => Script::Unknown,
    })
}

/// NFKC, so fullwidth `Ｒｏｏｍ` is the Latin it compatibility-decomposes to for the gate below and for the G2P downstream, which reads the fullwidth block as nothing at all.
pub fn compatibility_normalize(text: &str) -> Cow<'_, str> {
    let normalized: String = text.nfkc().collect();
    if normalized == text {
        Cow::Borrowed(text)
    } else {
        Cow::Owned(normalized)
    }
}

/// NFKC for the letters [`classify`] counts and the fullwidth block only: all of it would turn `1½` into `11⁄2` and `…` into three full stops. NFC at the end joins an accent written as a separate character to its letter.
pub fn fold_letters(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        let letter = c.is_alphabetic() && !matches!(c, 'ª' | 'º');
        if letter || matches!(c, '\u{FF01}'..='\u{FF5E}') {
            out.extend(std::iter::once(c).nfkc());
        } else {
            out.push(c);
        }
    }
    out.nfc().collect()
}

/// What the gate decided about one (text, voice) pair.
#[derive(Debug, PartialEq, Eq)]
pub struct MinorityRun {
    pub script: Script,
    pub tokens: Vec<String>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Verdict {
    Supported,
    /// More than half the letters are in scripts the voice cannot phonemize; the largest one.
    Dominant(Script),
    /// Minority runs the voice cannot phonemize, largest first: speakable, but mispronounced.
    Minority {
        runs: Vec<MinorityRun>,
    },
}

/// How many offending tokens the warning names before it trails off.
const MAX_NAMED_TOKENS: usize = 5;

/// Bucket `text`'s letters by script and weigh them against `supported`.
///
/// NFKC runs first so fullwidth Latin (`Ｒｏｏｍ`) is counted as the Latin it
/// compatibility-decomposes to rather than as an unknown script.
pub fn classify(text: &str, supported: &[Script]) -> Verdict {
    let normalized = compatibility_normalize(text);
    let mut counts: Vec<(Script, usize)> = Vec::new();
    for c in normalized.chars() {
        let Some(s) = script_of(c) else { continue };
        match counts.iter_mut().find(|(k, _)| *k == s) {
            Some((_, n)) => *n += 1,
            None => counts.push((s, 1)),
        }
    }
    let total: usize = counts.iter().map(|(_, n)| n).sum();
    if total == 0 {
        return Verdict::Supported;
    }
    let mut unsupported: Vec<(Script, usize)> = counts
        .iter()
        .copied()
        .filter(|(s, _)| !supported.contains(s))
        .collect();
    if unsupported.is_empty() {
        return Verdict::Supported;
    }
    unsupported.sort_by_key(|e| std::cmp::Reverse(e.1));
    if unsupported.iter().map(|(_, n)| n).sum::<usize>() * 2 > total {
        return Verdict::Dominant(unsupported[0].0);
    }
    let runs = unsupported
        .into_iter()
        .map(|(script, _)| {
            let mut tokens = Vec::new();
            for_each_token(&normalized, |ev| {
                if let TokenEvent::Token(t) = ev {
                    let core = split_punct(t).1;
                    if !core.is_empty() && core.chars().any(|c| script_of(c) == Some(script)) {
                        tokens.push(core.to_string());
                    }
                }
            });
            MinorityRun { script, tokens }
        })
        .collect();
    Verdict::Minority { runs }
}

fn named(tokens: &[String]) -> String {
    let head = tokens
        .iter()
        .take(MAX_NAMED_TOKENS)
        .cloned()
        .collect::<Vec<_>>()
        .join(", ");
    if tokens.len() > MAX_NAMED_TOKENS {
        format!("{head}, …")
    } else {
        head
    }
}

fn supported_names(supported: &[Script]) -> String {
    supported
        .iter()
        .map(|s| s.name())
        .collect::<Vec<_>>()
        .join(" or ")
}

/// Kesha's voices that can read all of `text`, which is mostly in `script`.
fn alternatives(script: Script, text: &str) -> Vec<&'static str> {
    script
        .builtin_voices()
        .iter()
        .copied()
        .filter(|voice| {
            supported_scripts(voice).is_some_and(|s| classify(text, s) == Verdict::Supported)
        })
        .collect()
}

pub(crate) const WARN_SCRIPT_MINORITY: &str = "script-minority";

/// Refuse text the voice cannot phonemize, or warn about the part of it that
/// it cannot. A voice with no declared script set is passed through untouched.
pub fn ensure_supported(voice_id: &str, text: &str) -> anyhow::Result<()> {
    let Some(supported) = supported_scripts(voice_id) else {
        return Ok(());
    };
    match classify(text, supported) {
        Verdict::Supported => Ok(()),
        Verdict::Minority { runs } => {
            let parts = runs
                .iter()
                .map(|r| {
                    format!(
                        "{} token{} in {} script ({})",
                        r.tokens.len(),
                        if r.tokens.len() == 1 { "" } else { "s" },
                        r.script.name(),
                        named(&r.tokens)
                    )
                })
                .collect::<Vec<_>>()
                .join(" and ");
            crate::tts::warn::warn_once(
                WARN_SCRIPT_MINORITY,
                &format!("{parts} cannot be pronounced by {voice_id}"),
            );
            Ok(())
        }
        Verdict::Dominant(script) => {
            let alts = alternatives(script, text);
            let target = supported_names(supported);
            let hint = if alts.is_empty() {
                format!(
                    "Transliterate the text into {target} script; no voice here speaks it as written."
                )
            } else {
                format!(
                    "Transliterate the text into {target} script, or pick a voice that speaks it: {}.",
                    alts.join(", ")
                )
            };
            coded_bail!(
                ErrorCode::ScriptUnsupported,
                "the text is mostly {} script, which voice '{voice_id}' cannot phonemize \
                 (it handles {}). {hint} \
                 See https://github.com/drakulavich/kesha-voice-kit/issues/492",
                script.name(),
                supported_names(supported)
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_text_is_told_to_transliterate_into_the_scripts_of_the_voice() {
        let err = ensure_supported("ru-giga-m01", "北京").expect_err("refused");
        let msg = format!("{err:#}");
        assert!(
            msg.contains("Transliterate the text into Cyrillic or Latin script"),
            "{msg}"
        );
        assert!(!msg.contains("Romanize"), "{msg}");
    }

    fn verdict(text: &str, voice: &str) -> Verdict {
        classify(text, supported_scripts(voice).expect("gated voice"))
    }

    #[test]
    fn every_unsupported_minority_script_is_warned_about_not_only_the_largest() {
        let Verdict::Minority { runs } = verdict(
            "Позвони Kesha и Γιώργος из 北京 завтра утром",
            "ru-giga-m01",
        ) else {
            panic!("expected a minority verdict");
        };
        assert_eq!(
            runs,
            vec![
                MinorityRun {
                    script: Script::Greek,
                    tokens: vec!["Γιώργος".into()]
                },
                MinorityRun {
                    script: Script::Han,
                    tokens: vec!["北京".into()]
                },
            ]
        );
        let err_free = ensure_supported(
            "ru-giga-m01",
            "Позвони Kesha и Γιώργος из 北京 завтра утром",
        );
        assert!(err_free.is_ok());
    }

    #[test]
    fn a_voice_the_gate_does_not_model_is_passed_through() {
        assert!(supported_scripts("custom").is_none());
        ensure_supported("custom", "こんにちは").expect("ok");
    }

    #[test]
    fn native_script_hindi_and_japanese_are_refused_and_no_voice_is_offered() {
        for (voice, text, script) in [
            ("hi-hm_omega", "नमस्ते दुनिया", "Devanagari"),
            ("ja-jm_kumo", "こんにちは世界", "Japanese kana"),
            ("ja-jm_kumo", "水を飲む", "Han (Chinese characters)"),
            ("en-am_michael", "こんにちは", "Japanese kana"),
        ] {
            let err = ensure_supported(voice, text).expect_err(text);
            assert_eq!(crate::errors::code_of(&err), ErrorCode::ScriptUnsupported);
            assert_eq!(
                err.to_string(),
                format!(
                    "the text is mostly {script} script, which voice '{voice}' cannot phonemize \
                     (it handles Latin). Transliterate the text into Latin script; \
                     no voice here speaks it as written. \
                     See https://github.com/drakulavich/kesha-voice-kit/issues/492"
                )
            );
        }
    }

    #[test]
    fn kanji_alone_is_offered_the_han_voice_only_by_a_build_that_has_it() {
        for voice in ["en-am_michael", "ja-jm_kumo"] {
            let msg = ensure_supported(voice, "東京都庁")
                .expect_err("refused")
                .to_string();
            #[cfg(all(system_kokoro, target_arch = "aarch64"))]
            assert!(
                msg.contains("or pick a voice that speaks it: zh-zm_050."),
                "{msg}"
            );
            #[cfg(not(all(system_kokoro, target_arch = "aarch64")))]
            assert!(
                msg.contains("no voice here speaks it as written.") && !msg.contains("zh-zm_050"),
                "{msg}"
            );
        }
    }

    #[test]
    fn latin_voices_refuse_every_dominant_non_latin_script() {
        for (text, script) in [
            ("नमस्ते", Script::Devanagari),
            ("مرحبا", Script::Arabic),
            ("שלום", Script::Hebrew),
            ("สวัสดี", Script::Thai),
            ("Γειά σου", Script::Greek),
            ("Привет мир", Script::Cyrillic),
            ("你好世界", Script::Han),
            ("こんにちは", Script::Kana),
            ("안녕하세요", Script::Hangul),
            ("Բարեւ", Script::Unknown),
        ] {
            assert_eq!(
                verdict(text, "en-am_michael"),
                Verdict::Dominant(script),
                "text {text:?}"
            );
        }
    }

    #[test]
    fn latin_voices_accept_latin_text_including_accents_and_digits() {
        for text in [
            "Hello world",
            "¡Hola! Soy Kesha.",
            "Ciao, città però.",
            "Olá, coração.",
            "Room 405",
            "3rd place, 10:05 PM — $1,234.56!",
            "Namaste! Mera naam Kesha hai.",
        ] {
            assert_eq!(
                verdict(text, "en-am_michael"),
                Verdict::Supported,
                "{text:?}"
            );
        }
    }

    #[test]
    fn fullwidth_latin_counts_as_latin_after_nfkc() {
        assert_eq!(
            verdict("Ｒｏｏｍ ４０５", "en-am_michael"),
            Verdict::Supported
        );
    }

    #[test]
    fn folding_changes_letters_and_fullwidth_forms_and_no_other_sign() {
        assert_eq!(
            fold_letters("ﬁrst oﬃce, Ｒｏｏｍ　４０５！ 𝐁𝐨𝐥𝐝"),
            "first office, Room　405! Bold"
        );
        let kept = "1½ cups… x² № 5™ 1º 2ª café naïve";
        assert_eq!(fold_letters(kept), kept);
    }

    #[test]
    fn folding_composes_an_accent_written_as_a_separate_character() {
        assert_eq!(
            fold_letters("Cafe\u{301} a\u{300} 1½, Corac\u{327}a\u{303}o…"),
            "Café à 1½, Coração…"
        );
    }

    #[test]
    fn punctuation_and_digits_alone_are_never_a_script() {
        assert_eq!(verdict("405 — 10:05!", "en-am_michael"), Verdict::Supported);
        assert_eq!(verdict("405 — 10:05!", "ru-giga-m01"), Verdict::Supported);
    }

    #[test]
    fn a_minority_run_warns_and_names_its_tokens() {
        assert_eq!(
            verdict("Meet me in 你好 town", "en-am_michael"),
            Verdict::Minority {
                runs: vec![MinorityRun {
                    script: Script::Han,
                    tokens: vec!["你好".into()],
                }],
            }
        );
    }

    #[test]
    fn the_russian_voices_take_cyrillic_and_latin() {
        for text in [
            "Установи Kesha Voice Kit сегодня",
            "Install Kesha Voice Kit today",
        ] {
            assert_eq!(verdict(text, "ru-giga-f01"), Verdict::Supported, "{text}");
        }
    }

    #[test]
    fn a_minority_run_synthesizes_while_a_dominant_one_refuses() {
        ensure_supported("ru-giga-m01", "Завтра летим в 北京").expect("speaks");
        let err = ensure_supported("ru-giga-m01", "你好世界")
            .expect_err("dominant Han on a Russian voice is refused");
        assert_eq!(crate::errors::code_of(&err), ErrorCode::ScriptUnsupported);
    }

    #[test]
    fn the_refusal_names_the_script_the_voice_and_a_voice_that_can_speak_it() {
        let err = ensure_supported("en-am_michael", "Привет мир").expect_err("refused");
        let rendered = format!("{err}");
        assert!(rendered.contains("Cyrillic"), "{rendered}");
        assert!(rendered.contains("en-am_michael"), "{rendered}");
        assert!(rendered.contains("ru-giga-m01"), "{rendered}");
    }

    #[test]
    fn zh_voices_take_han_and_latin_but_not_kana() {
        assert_eq!(verdict("你好我叫凯沙", "zh-zm_050"), Verdict::Supported);
        assert_eq!(
            verdict("Ni hao! Wo jiao Kesha.", "zh-zm_050"),
            Verdict::Supported
        );
        assert_eq!(verdict("\u{20000}", "zh-zm_050"), Verdict::Supported);
        assert_eq!(
            verdict("こんにちは", "zh-zm_050"),
            Verdict::Dominant(Script::Kana)
        );
    }

    #[test]
    fn hi_and_ja_voices_keep_refusing_their_own_native_script() {
        assert_eq!(
            verdict("नमस्ते मेरा नाम केशा है", "hi-hm_omega"),
            Verdict::Dominant(Script::Devanagari)
        );
        assert_eq!(
            verdict("こんにちは、ケシャです", "ja-jm_kumo"),
            Verdict::Dominant(Script::Kana)
        );
        assert_eq!(
            verdict("日本語", "ja-jm_kumo"),
            Verdict::Dominant(Script::Han)
        );
    }

    #[test]
    fn the_warning_names_at_most_five_tokens() {
        let long = (0..8)
            .map(|i| format!("слово{i}"))
            .collect::<Vec<_>>()
            .join(" ");
        let english = "Install it this morning and run it without any further delay please";
        let Verdict::Minority { runs } = verdict(&format!("{english} {long}"), "en-am_michael")
        else {
            panic!("expected a minority verdict");
        };
        let tokens = &runs[0].tokens;
        assert_eq!(tokens.len(), 8);
        assert!(named(tokens).ends_with(", …"), "{}", named(tokens));
        assert_eq!(named(tokens).matches(", ").count(), 5);
    }
}
