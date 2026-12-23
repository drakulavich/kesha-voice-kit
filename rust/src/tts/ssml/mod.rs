//! SSML → linear segment list for the TTS pipeline.
//!
//! Supported tags:
//! - `<speak>` — required root wrapper
//! - `<break time="...">` — silence of the given duration
//! - `<phoneme alphabet="ipa" ph="...">text</phoneme>` — bypass G2P and
//!   feed the IPA in `ph` directly to the synthesis tokenizer. Content
//!   text (`text` above) is suppressed. `alphabet` defaults to IPA when
//!   omitted; other values warn-strip with the inner text preserved.
//! - `<emphasis level="...">text</emphasis>` — stress hint; `level="none"` sets
//!   `suppress=true` (strip `+` markers); all other levels preserve them for GigaEdge
//! - `<prosody rate="...">text</prosody>` — speed multiplier; only supported when
//!   the prosody wraps the entire utterance (immediate child of `<speak>` with no
//!   other meaningful content). Mid-utterance prosody is warned and stripped.
//! - plain text inside/between elements — synthesized via G2P
//! - unknown tags — one stderr warning per name, contained text preserved

mod rate;
mod segment;
mod walker;
mod warnings;

use ssml_parser::elements::ParsedElement;
use ssml_parser::parse_ssml;

use crate::coded_bail;
use crate::errors::{CodedContext as _, ErrorCode};

pub use segment::Segment;

use super::warn::warn_once;
use rate::{find_relative_rate, has_structural_source_siblings, parse_rate_value};
use walker::{emit_span, parse_inner_spans, push_text_slice, span_priority};
use warnings::{WARN_PROSODY_MID_UTTERANCE, WARN_PROSODY_NO_SUPPORTED_ATTR};

/// ssml-parser drops CDATA from get_text(), so its content is substituted in, escaped, before parsing (T3-3).
fn substitute_cdata(input: &str) -> std::borrow::Cow<'_, str> {
    const OPEN: &str = "<![CDATA[";
    const CLOSE: &str = "]]>";
    if !input.contains(OPEN) {
        return std::borrow::Cow::Borrowed(input);
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find(OPEN) {
        out.push_str(&rest[..start]);
        let after = &rest[start + OPEN.len()..];
        // Unterminated: hand the rest to the parser, which rejects it as malformed.
        let Some(end) = after.find(CLOSE) else {
            out.push_str(&rest[start..]);
            return std::borrow::Cow::Owned(out);
        };
        out.push_str(
            &after[..end]
                .replace('&', "&amp;")
                .replace('<', "&lt;")
                .replace('>', "&gt;"),
        );
        rest = &after[end + CLOSE.len()..];
    }
    out.push_str(rest);
    std::borrow::Cow::Owned(out)
}

/// The upstream parser carries no structured error kind, so the tag and its accepted forms are inferred from its text (T3-2).
fn parse_failure_hint(upstream: &str, input: &str) -> String {
    if upstream.contains("TimeDesignation") {
        return "SSML <break time> must be a duration like \"500ms\" or \"1s\", or absent".into();
    }
    if let Some(value) = upstream.split("Unrecognised value ").nth(1) {
        let value = value.trim();
        return match attribute_holding(input, value) {
            Some("rate") => format!(
                "SSML <prosody rate> must be a percentage like \"80%\" or one of x-slow, slow, medium, fast, x-fast, default (got \"{value}\")"
            ),
            Some("level") => format!(
                "SSML <emphasis level> must be one of strong, moderate, none, reduced (got \"{value}\")"
            ),
            Some(attr) => format!("SSML attribute {attr} has an unrecognised value \"{value}\""),
            None => format!("SSML has an unrecognised attribute value \"{value}\""),
        };
    }
    "SSML is malformed".into()
}

/// The attribute whose quoted value is `value`: `rate` for `rate="0.5"`.
fn attribute_holding<'a>(input: &'a str, value: &str) -> Option<&'a str> {
    for quote in ['"', '\''] {
        let needle = format!("={quote}{value}{quote}");
        if let Some(pos) = input.find(&needle) {
            let head = &input[..pos];
            let start = head
                .rfind(|c: char| !(c.is_ascii_alphanumeric() || c == '-' || c == ':'))
                .map_or(0, |i| i + 1);
            return Some(&head[start..]);
        }
    }
    None
}

/// The character data of an SSML document, without its attributes; `None` for anything else.
pub fn spoken_text(input: &str) -> Option<String> {
    if !input.trim_start().starts_with("<speak") {
        return None;
    }
    let parsed = ssml_parser::parse_ssml(&substitute_cdata(input)).ok()?;
    Some(parsed.get_text().to_string())
}

/// Parse an SSML string into a linear segment list.
/// Unknown tags emit a single stderr warning per name and are otherwise stripped
/// (their text content is still synthesized).
///
/// Hardening: requires a `<speak>` root element, rejects `<!DOCTYPE>` (XXE surface),
/// and upstream `ssml-parser` disallows external entities by construction.
pub fn parse(input: &str) -> anyhow::Result<Vec<Segment>> {
    let substituted = substitute_cdata(input);
    let input: &str = &substituted;
    let trimmed = input.trim_start();
    if trimmed.is_empty() {
        coded_bail!(ErrorCode::SsmlInvalid, "SSML input is empty");
    }
    if !trimmed.starts_with("<speak") {
        coded_bail!(
            ErrorCode::SsmlInvalid,
            "SSML must start with a <speak> element (got '{}...')",
            &trimmed.chars().take(20).collect::<String>()
        );
    }
    // Defense in depth against XXE/billion-laughs; ssml-parser doesn't expand entities
    // but we reject DOCTYPE regardless. Input is bounded upstream so a full scan is cheap.
    if contains_doctype(trimmed) {
        coded_bail!(
            ErrorCode::SsmlInvalid,
            "SSML DOCTYPE declarations are not supported"
        );
    }
    // ssml-parser strips the `+` in `+25%` (Display gives `"25%"`), so we'd
    // silently treat relative `+25%` as absolute 0.25×. Reject early. (#236)
    if let Some(rel) = find_relative_rate(trimmed) {
        coded_bail!(
            ErrorCode::SsmlInvalid,
            "SSML <prosody rate=\"{rel}\"> uses a relative percentage; \
             this is not yet supported. Use an absolute percentage (e.g. \
             \"125%\") or a named value (\"x-slow\"/\"slow\"/\"medium\"/\
             \"fast\"/\"x-fast\"/\"default\") instead."
        );
    }

    let ssml = parse_ssml(input)
        .map_err(|e| anyhow::anyhow!("{} ({e})", parse_failure_hint(&e.to_string(), input)))
        .coded(ErrorCode::SsmlInvalid)?;
    check_single_closed_root(input)?;
    let text: Vec<char> = ssml.get_text().chars().collect();

    // Secondary sort by priority so that when spans share the same `start`, inner
    // structural tags (Phoneme, SayAs) run before Emphasis and advance cursor first
    // — the cursor-guard below then skips the outer tag ("inner tag wins" spec rule).
    let mut spans: Vec<_> = ssml.tags().collect();
    spans.sort_by(|a, b| {
        a.start
            .cmp(&b.start)
            .then_with(|| span_priority(&a.element).cmp(&span_priority(&b.element)))
    });

    // #560: ranges of whole-utterance <prosody rate> that recurse into parse_inner_spans.
    let recursed_prosody: Vec<(usize, usize)> = spans
        .iter()
        .filter_map(|s| match &s.element {
            ParsedElement::Prosody(attrs)
                if prosody_is_whole_utterance(s, &text, input)
                    && attrs
                        .rate
                        .as_ref()
                        .map(|r| r.to_string())
                        .as_deref()
                        .and_then(parse_rate_value)
                        .is_some() =>
            {
                Some((s.start, s.end))
            }
            _ => None,
        })
        .collect();

    let mut segments: Vec<Segment> = Vec::new();
    let mut cursor: usize = 0;

    for span in &spans {
        if should_skip_span(span, cursor, &recursed_prosody) {
            continue;
        }
        match &span.element {
            ParsedElement::Speak(_) => {}
            ParsedElement::Prosody(attrs) => {
                cursor =
                    handle_prosody_span(span, attrs, &text, input, &spans, &mut segments, cursor);
            }
            _ => {
                if let Some(new_cursor) = emit_span(span, &text, &mut segments, cursor) {
                    cursor = new_cursor;
                }
            }
        }
    }
    push_text_slice(&mut segments, &text, cursor, text.len());
    Ok(segments)
}

/// Returns true when the span should be skipped in the top-level walk.
///
/// Covers two cases:
/// - cursor guard: an inner structural tag already consumed this region (#233)
/// - #560: a zero-width Break at a recursing-prosody boundary would double-emit
///   (once flat here, once inside the ProsodyRate via `parse_inner_spans`)
fn should_skip_span(
    span: &ssml_parser::parser::Span,
    cursor: usize,
    recursed_prosody: &[(usize, usize)],
) -> bool {
    if span.start < cursor {
        return true;
    }
    matches!(&span.element, ParsedElement::Break(_))
        && recursed_prosody
            .iter()
            .any(|&(s, e)| span.start >= s && span.end <= e)
}

/// Processes one `<prosody>` span: emits a `ProsodyRate` segment for whole-utterance
/// prosody with a parseable rate, or warns and strips otherwise.
/// Returns the updated cursor position.
fn handle_prosody_span(
    span: &ssml_parser::parser::Span,
    attrs: &ssml_parser::elements::ProsodyAttributes,
    text: &[char],
    input: &str,
    spans: &[&ssml_parser::parser::Span],
    segments: &mut Vec<Segment>,
    cursor: usize,
) -> usize {
    if !prosody_is_whole_utterance(span, text, input) {
        warn_once(
            WARN_PROSODY_MID_UTTERANCE,
            "SSML <prosody> mid-utterance is not yet supported \
             (whole-utterance only); stripping rate, pitch, and volume",
        );
        return cursor;
    }
    let rate_str = attrs.rate.as_ref().map(|r| r.to_string());
    let Some(rate) = rate_str.as_deref().and_then(parse_rate_value) else {
        warn_once(
            WARN_PROSODY_NO_SUPPORTED_ATTR,
            "SSML <prosody> without a parseable rate= attribute \
             is not supported (pitch/volume scoped to a follow-up); stripping",
        );
        return cursor;
    };
    push_text_slice(segments, text, cursor, span.start);
    let inner_segs = parse_inner_spans(spans, text, span.start, span.end);
    segments.push(Segment::ProsodyRate {
        rate,
        content: inner_segs,
    });
    span.end
}

/// True when `<prosody>` is the sole meaningful child of `<speak>`. Source-sibling
/// check needed because zero-width tags (`<break/>`) collapse to the same text offset
/// and can't be distinguished from inside-prosody via text spans alone. (#560)
fn prosody_is_whole_utterance(
    span: &ssml_parser::parser::Span,
    text: &[char],
    input: &str,
) -> bool {
    let prefix: String = text[..span.start].iter().collect();
    let suffix: String = text[span.end..].iter().collect();
    prefix.trim().is_empty() && suffix.trim().is_empty() && !has_structural_source_siblings(input)
}

/// Returns trimmed inner text, or `None` if empty/whitespace-only.
pub(super) fn extract_inner_text(text: &[char], start: usize, end: usize) -> Option<String> {
    let raw: String = text[start..end].iter().collect();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub(super) fn tag_name(el: &ParsedElement) -> String {
    // Explicit map to the canonical SSML element name. Using Debug would produce
    // `sayas` for `<say-as>` and `description` for `<desc>` — user-facing warnings
    // need to match the tag the user typed.
    let name = match el {
        ParsedElement::Speak(_) => "speak",
        ParsedElement::Lexicon(_) => "lexicon",
        ParsedElement::Lookup(_) => "lookup",
        ParsedElement::Meta(_) => "meta",
        ParsedElement::Metadata => "metadata",
        ParsedElement::Paragraph => "p",
        ParsedElement::Sentence => "s",
        ParsedElement::Token(_) => "token",
        ParsedElement::Word(_) => "w",
        ParsedElement::SayAs(_) => "say-as",
        // Canonical name kept for exhaustiveness; `parse()` handles Phoneme directly.
        ParsedElement::Phoneme(_) => "phoneme",
        ParsedElement::Sub(_) => "sub",
        ParsedElement::Lang(_) => "lang",
        ParsedElement::Voice(_) => "voice",
        ParsedElement::Emphasis(_) => "emphasis",
        ParsedElement::Break(_) => "break",
        ParsedElement::Prosody(_) => "prosody",
        ParsedElement::Audio(_) => "audio",
        ParsedElement::Mark(_) => "mark",
        ParsedElement::Description(_) => "desc",
        ParsedElement::Custom((name, _)) => return name.to_ascii_lowercase(),
    };
    name.to_string()
}

/// ssml-parser stops reading at the root's `</speak>` and at EOF with tags still open, dropping the rest without an error (#1465).
fn check_single_closed_root(input: &str) -> anyhow::Result<()> {
    use quick_xml::events::Event;
    let mut reader = quick_xml::Reader::from_str(input);
    let mut open: Vec<String> = Vec::new();
    let mut closed = false;
    loop {
        let pos = reader.buffer_position() as usize;
        let event = reader
            .read_event()
            .map_err(|e| anyhow::anyhow!("SSML is malformed ({e})"))
            .coded(ErrorCode::SsmlInvalid)?;
        match event {
            Event::Eof => break,
            Event::Comment(_) | Event::PI(_) | Event::Decl(_) | Event::DocType(_) => {}
            Event::Text(t) if t.trim().is_empty() => {}
            _ if closed => coded_bail!(
                ErrorCode::SsmlInvalid,
                "SSML has content after </speak> (got '{}...'); put all text inside one <speak> element",
                input[pos..].trim_start().chars().take(20).collect::<String>()
            ),
            Event::Start(e) => open.push(e.name().as_ref().to_owned()),
            Event::End(_) => {
                open.pop();
                closed = open.is_empty();
            }
            Event::Empty(_) if open.is_empty() => closed = true,
            _ => {}
        }
    }
    if let Some(tag) = open.last() {
        coded_bail!(
            ErrorCode::SsmlInvalid,
            "SSML <{tag}> is never closed; close it (or self-close it as <{tag}/>) and end the input with </speak>"
        );
    }
    Ok(())
}

fn contains_doctype(input: &str) -> bool {
    const NEEDLE: &[u8] = b"<!DOCTYPE";
    let bytes = input.as_bytes();
    if bytes.len() < NEEDLE.len() {
        return false;
    }
    bytes
        .windows(NEEDLE.len())
        .any(|w| w.eq_ignore_ascii_case(NEEDLE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_unrecognised_prosody_rate_names_the_attribute_and_its_accepted_forms() {
        let err = parse(r#"<speak><prosody rate="0.5">hi</prosody></speak>"#).expect_err("refused");
        let msg = format!("{err:#}");
        assert_eq!(
            crate::errors::code_of(&err),
            ErrorCode::SsmlInvalid,
            "{msg}"
        );
        assert!(
            msg.contains("<prosody rate>") && msg.contains("x-slow") && msg.contains("\"0.5\""),
            "{msg}"
        );
    }

    #[test]
    fn an_unrecognised_emphasis_level_names_the_attribute_and_its_accepted_forms() {
        let err =
            parse(r#"<speak><emphasis level="loud">hi</emphasis></speak>"#).expect_err("refused");
        let msg = format!("{err:#}");
        assert!(
            msg.contains("<emphasis level>") && msg.contains("strong") && msg.contains("\"loud\""),
            "{msg}"
        );
    }

    // Full parse() integration tests live in rust/tests/ssml_integration.rs (#267 F8).
    // This block covers only pub(super) items unreachable from there — currently tag_name.

    #[test]
    fn say_as_tag_warning_uses_hyphenated_name() {
        // Regression: earlier Debug-based tag_name() produced `sayas`.
        use ssml_parser::elements::SayAsAttributes;
        let el = ParsedElement::SayAs(SayAsAttributes {
            interpret_as: "characters".to_string(),
            format: None,
            detail: None,
        });
        assert_eq!(tag_name(&el), "say-as");
    }
}
