//! What the acoustic graphs read besides the text: pauses, prosody labels and question intonation.
//! Ported from `interpreter/backends/vits/acoustic` of https://github.com/salute-developers/giga-edge-sdk at 2b6ffad3 (MIT).

use std::collections::HashMap;
use std::ops::Range;

use gigaedge_text::{Sentence, Token};
use ndarray::{Array2, ArrayView2, ArrayView3, Axis};
use serde::Deserialize;

/// `voice.json`.
#[derive(Deserialize)]
pub struct VoiceConfig {
    pub supported_characters: String,
    pub gain_db: f32,
    pub pause_threshold: f32,
    pub feature_names: Vec<String>,
    /// Per feature: labels below it are values, the number itself is "no value".
    pub embedding_dims: Vec<i64>,
    pub force_feature_label_dict: HashMap<String, i64>,
    pub question_label_dict: HashMap<String, i64>,
    pub noise_scale: f32,
    pub noise_scale_w: f32,
    pub cpu_vits_configuration: Windows,
}

/// Streaming windows of the flow and the decoder, in frames.
#[derive(Deserialize, Clone, Copy)]
pub struct Windows {
    pub num_frames: usize,
    pub flow_overlap: usize,
    pub decoder_overlap: usize,
}

impl VoiceConfig {
    /// The symbols stand between blanks, whose id is 0.
    pub fn text_ids(&self, marked: &str) -> anyhow::Result<Vec<i64>> {
        let mut ids = vec![0];
        for symbol in marked.chars() {
            let id = self
                .supported_characters
                .chars()
                .position(|known| known == symbol)
                .ok_or_else(|| anyhow::anyhow!("{symbol:?} is not in the voice alphabet"))?;
            ids.extend([id as i64, 0]);
        }
        Ok(ids)
    }

    fn set_labels(&self, row: &mut [i64], labels: &HashMap<String, i64>) {
        for (value, feature) in row.iter_mut().zip(&self.feature_names) {
            if let Some(&label) = labels.get(feature) {
                *value = label;
            }
        }
    }
}

/// Russian and English letters.
pub fn is_letter(ch: char) -> bool {
    matches!(ch, 'a'..='z' | 'A'..='Z' | 'А'..='я' | 'ё' | 'Ё')
}

/// `^` after a word that the pause model gives a pause, when a letter follows it. `scores` is `[tokens, 2]`.
pub fn add_pauses(
    sentence: &mut Sentence,
    tokens: &[Token],
    scores: ArrayView2<f32>,
    threshold: f32,
) {
    let mut added = 0;
    for word in &mut sentence.words {
        word.marked = word.marked.start + added..word.marked.end + added;
        let end = word.marked.end;
        let pause = tokens
            .iter()
            .rposition(|token| word.plain.contains(&token.range.start))
            .is_some_and(|last| {
                1.0 / (1.0 + (scores[[last, 0]] - scores[[last, 1]]).exp()) > threshold
            });
        let before_letter = sentence.marked[end..]
            .trim_start_matches(' ')
            .starts_with(is_letter);
        if pause && before_letter {
            sentence.marked.insert(end, '^');
            added += 1;
        }
    }
}

/// `q_labels`, `[2 * symbols + 1, features]`. A letter takes the labels of the BERT token under the same letter of the
/// plain word; `logits` is `[tokens, classes, features]`. Every row repeats on the blank after it.
pub fn labels(
    sentence: &Sentence,
    tokens: &[Token],
    logits: ArrayView3<f32>,
    voice: &VoiceConfig,
    rules: &QuestionRules,
) -> anyhow::Result<Array2<i64>> {
    let Sentence { plain, marked, .. } = sentence;
    let questions = rules.find(sentence);
    let mut rows = vec![voice.embedding_dims.clone(); 2 * marked.chars().count() + 1];
    for word in &sentence.words {
        let from = letters(plain, &word.plain);
        let to = letters(marked, &word.marked);
        for (k, &at) in to.iter().enumerate() {
            let Some(&source) = from.get(k * from.len() / to.len()) else {
                continue;
            };
            let Some(token) = tokens.iter().position(|t| t.range.contains(&source)) else {
                continue;
            };
            if tokens[token].unknown || !plain[tokens[token].range.start..].starts_with(is_letter) {
                continue;
            }
            let logits = logits.index_axis(Axis(0), token);
            let mut row: Vec<i64> = voice
                .embedding_dims
                .iter()
                .enumerate()
                .map(|(feature, &classes)| {
                    let best = (0..classes as usize)
                        .rev()
                        .max_by(|&a, &b| logits[[a, feature]].total_cmp(&logits[[b, feature]]));
                    best.map_or(classes, |label| label as i64)
                })
                .collect();
            voice.set_labels(&mut row, &voice.force_feature_label_dict);
            if questions.iter().any(|span| span.contains(&source)) {
                voice.set_labels(&mut row, &voice.question_label_dict);
            }
            let symbol = marked[..at].chars().count();
            rows[2 * symbol + 2].clone_from(&row);
            rows[2 * symbol + 1] = row;
        }
    }
    let shape = (rows.len(), voice.embedding_dims.len());
    Ok(Array2::from_shape_vec(shape, rows.concat())?)
}

/// Byte offsets of the letters of a range.
fn letters(text: &str, range: &Range<usize>) -> Vec<usize> {
    text[range.clone()]
        .char_indices()
        .filter(|&(_, ch)| is_letter(ch))
        .map(|(at, _)| range.start + at)
        .collect()
}

/// `question_rules.json`: where a question gets the question intonation.
#[derive(Deserialize)]
pub struct QuestionRules {
    words: Vec<String>,
    sentence_starts: Vec<String>,
    before_particles: Vec<String>,
    before_question_mark: Vec<String>,
    contrast_conjunctions: Vec<String>,
}

impl QuestionRules {
    pub fn parse(json: &str) -> anyhow::Result<Self> {
        Ok(serde_json::from_str(&fold_yo(json))?)
    }

    /// Byte ranges of `sentence.plain`. Without a match that rules it out, the last word gets the intonation.
    fn find(&self, sentence: &Sentence) -> Vec<Range<usize>> {
        let text = &*fold_yo(&sentence.plain);
        if !text.contains('?') {
            return Vec::new();
        }
        let words = joined_words(text, sentence);
        let has =
            |list: &[String], word: &Range<usize>| list.iter().any(|w| *w == text[word.clone()]);
        let before_mark = |word: &Range<usize>| text[word.end..].starts_with('?');
        let before_word = |i: usize| {
            words
                .get(i + 1)
                .is_some_and(|next| text[words[i].end..next.start] == *" ")
        };

        let mut in_first_clause = Vec::new();
        let mut in_any_clause = Vec::new();
        for start in &self.sentence_starts {
            if text.starts_with(start) {
                in_first_clause.push(0..start.len());
            }
        }
        for (i, word) in words.iter().enumerate() {
            for phrase in &self.words {
                let end = word.start + phrase.len();
                if text[word.start..].starts_with(phrase) && words[i..].iter().any(|w| w.end == end)
                {
                    in_first_clause.push(word.start..end);
                }
            }
            if i > 0 && has(&self.before_particles, word) {
                in_any_clause.push(words[i - 1].clone());
            }
            if before_mark(word) && has(&self.before_question_mark, word) {
                in_any_clause.push(word.clone());
            }
            if has(&self.contrast_conjunctions, word) && before_word(i) {
                let next = &words[i + 1];
                if text[..word.start].ends_with([' ', ',']) && before_mark(next) {
                    in_any_clause.push(word.start..next.end);
                }
                if text[next.clone()].chars().count() == 1
                    && before_word(i + 1)
                    && before_mark(&words[i + 2])
                {
                    in_any_clause.push(word.start..words[i + 2].end);
                }
            }
        }
        let keep_last_word = in_any_clause.is_empty()
            && in_first_clause
                .iter()
                .all(|span| text[span.end..].contains(','));
        let mut spans = [in_first_clause, in_any_clause].concat();
        if let Some(space) = text.rfind(' ').filter(|_| keep_last_word) {
            spans.push(space..text.len());
        }
        spans
    }
}

/// The words of `plain`, where words joined by a bare `-` are one: «кто-то» is not «кто».
fn joined_words(text: &str, sentence: &Sentence) -> Vec<Range<usize>> {
    let mut words: Vec<Range<usize>> = Vec::new();
    for word in &sentence.words {
        match words.last_mut() {
            Some(last) if text[last.end..word.plain.start] == *"-" => last.end = word.plain.end,
            _ => words.push(word.plain.clone()),
        }
    }
    words
}

/// Both letters take two bytes, so the offsets stay.
fn fold_yo(text: &str) -> String {
    text.replace('ё', "е")
}

#[cfg(test)]
mod tests {
    use super::*;
    use gigaedge_text::Word;

    /// The entries of the pinned `question_rules.json` that the cases below use.
    const RULES: &str = r#"{
        "words": ["какую", "кто", "что", "чём", "ещё", "хочешь", "так же", "что именно"],
        "sentence_starts": ["включить"],
        "before_particles": ["ли", "или"],
        "before_question_mark": ["хорошо", "так"],
        "contrast_conjunctions": ["а"]
    }"#;

    fn sentence(plain: &str) -> Sentence {
        let mut words: Vec<Word> = Vec::new();
        for (at, ch) in plain.char_indices().filter(|&(_, ch)| is_letter(ch)) {
            let end = at + ch.len_utf8();
            match words.last_mut() {
                Some(word) if word.plain.end == at => word.plain.end = end,
                _ => words.push(Word {
                    plain: at..end,
                    marked: at..end,
                }),
            }
        }
        Sentence {
            normalized: plain.into(),
            stressed: plain.into(),
            plain: plain.into(),
            marked: plain.into(),
            words,
            pause_after_ms: 0,
        }
    }

    /// Cases of the vendor's `tests/src/interpreter/vits/acoustic/question_rules.cpp` at 2b6ffad3.
    #[test]
    fn a_question_rises_where_the_vendor_tests_say() {
        let rules = QuestionRules::parse(RULES).unwrap();
        for (plain, expected) in [
            ("что включить.", vec![]),
            ("свет на кухне?", vec![" кухне?"]),
            ("кухня?", vec![]),
            ("какую температуру поставить в спальне?", vec!["какую"]),
            ("еще свет?", vec!["еще"]),
            ("о чём?", vec!["чём"]),
            ("так же светло?", vec!["так же"]),
            ("что именно?", vec!["что", "что именно"]),
            ("кто-то пришёл?", vec![" пришёл?"]),
            ("что, свет на кухне?", vec!["что", " кухне?"]),
            ("включиться бы?", vec!["включить"]),
            ("свет включить?", vec![" включить?"]),
            (
                "ты хочешь включить свет или выключить?",
                vec!["хочешь", "свет"],
            ),
            ("или нет?", vec![" нет?"]),
            ("это лишь шутка?", vec![" шутка?"]),
            ("так ли?", vec!["так"]),
            ("хорошо бы?", vec![" бы?"]),
            ("свет,а ты?", vec!["а ты"]),
            ("а ты?", vec![" ты?"]),
            ("свет (а в спальне?)", vec!["а в спальне"]),
            ("а во дворе?", vec![" дворе?"]),
            ("свет, а ты, мама?", vec![" мама?"]),
        ] {
            let spans = rules.find(&sentence(plain));
            let found: Vec<&str> = spans.into_iter().map(|span| &plain[span]).collect();
            assert_eq!(found, expected, "{plain}");
        }
    }
}
