//! The vendored text preparation against the reference program: audio.cpp v0.9.8-mr3-acemusic, git d6b1e19f, its
//! `audiocpp_cli` for macOS arm64 (SHA-256 297f3b07152a7816c7bac3b6d492e773b3c15e25c4dd2f203a383081fc7ab789) with
//! `gigaedge-tts-f32.gguf` (SHA-256 ff250ee4c1ab6f22404e5d7ad2edf949c991bb1819bca7f1adef4bdf7e911ab1) and
//! `--session-option gigaedge_tts.text_data_path` at `yo.dict` and `morph.dict` of the pinned model revision.
//! The strings are its `gigaedge_tts.normalized`, `.stressed` and `.marked` lines under `--log`, but for the
//! abbreviations: those are written by hand.
#![cfg(feature = "tts")]

mod common;

use std::path::Path;

use gigaedge_text::{Input, Logits, Models, Sentence, TextPreparer};
use kesha_engine::tts::gigaedge::open_text;

/// `supported_characters` of the pinned `voice.json`.
const ALPHABET: &str = "_ ~*.,;:?!-()\"абвгдеёжзийклмнопрстуфхцчшщъыьэюяАЯОЁУЮЫИЭЕ^";

fn open(test: &str) -> Option<TextPreparer> {
    let directory = common::gigaedge_text_dir_or_skip(test)?;
    Some(open_text(&directory, ALPHABET).expect("open the text preparation"))
}

/// Normalized, stressed and marked text of every sentence.
fn stages(sentences: &[Sentence]) -> Vec<[&str; 3]> {
    sentences
        .iter()
        .map(|s| [&*s.normalized, &*s.stressed, &*s.marked])
        .collect()
}

#[test]
fn a_date_a_time_money_and_a_link_read_as_the_reference_reads_them() {
    let Some(mut text) = open("the first sentence of #1759") else {
        return;
    };
    let sentences = text
        .prepare("Встреча перенесена на 12 декабря в 15:30, в офисе ООО «Ромашка». Бюджет 250 тысяч рублей. Ссылка на документ: github.com/drakulavich/kesha-voice-kit. До связи!")
        .unwrap();
    assert_eq!(
        stages(&sentences),
        [
            [
                "встреча перенесена на двен+адцатое декабря в пятн+адцать тр+идцать, в офисе ооо \"ромашка\".",
                "встр+еча перенесен+а н+а двен+адцатое декабр+я в пятн+адцать тр+идцать, в +офисе оо+о \"ром+ашка\".",
                "встрЕча перенесенА нА двенАдцатое декабрЯ в пятнАдцать трИдцать^, в Офисе ооО \"ромАшка\".",
            ],
            [
                "бюджет дв+ести пятьдес+ят тысяч рублей.",
                "бюдж+ет дв+ести пятьдес+ят т+ысяч рубл+ей.",
                "бюджЕт двЕсти пятьдесЯт тЫсяч рублЕй.",
            ],
            [
                "ссылка на документ: г+итхаб т+очка к+ом.",
                "сс+ылка н+а докум+ент: г+итхаб т+очка к+ом.",
                "ссЫлка нА докумЕнт^: гИтхаб тОчка кОм.",
            ],
            ["до связи!", "д+о св+язи!", "дО свЯзи!"],
        ]
    );
}

#[test]
fn latin_names_and_a_command_read_as_the_reference_reads_them() {
    let Some(mut text) = open("the second sentence of #1759") else {
        return;
    };
    let sentences = text
        .prepare("Код лежит на github.com/drakulavich/kesha-voice-kit, а обсуждение в Slack. Открой README.md и запусти npm install.")
        .unwrap();
    assert_eq!(
        stages(&sentences),
        [
            [
                "код лежит на г+итхаб т+очка к+ом, а обсуждение в сл+эк.",
                "к+од леж+ит н+а г+итхаб т+очка к+ом, +а обсужд+ение в сл+эк.",
                "кОд лежИт нА гИтхаб тОчка кОм^, А обсуждЕние в слЭк.",
            ],
            [
                "открой р+иадм т+очка эм-ди и запусти эн-пи-эм инст+ол.",
                "откр+ой р+иадм т+очка эм-д+и +и запуст+и эн-пи-+эм инст+ол.",
                "открОй рИадм тОчка эм-дИ И запустИ эн-пи-Эм инстОл.",
            ],
        ]
    );
}

#[test]
fn an_abbreviation_is_spelled_or_read_as_a_word_and_a_number_agrees() {
    let Some(mut text) = open("the abbreviation") else {
        return;
    };
    let sentences = text.prepare("В МФЦ сообщили о 21 нарушении.").unwrap();
    assert_eq!(
        stages(&sentences),
        [[
            "в эм-эф-цэ сообщили о двадцат+и одн+ом нарушении.",
            "в эм-эф-ц+э сообщ+или +о двадцат+и одн+ом наруш+ении.",
            "в эм-эф-цЭ сообщИли О двадцатИ однОм нарушЕнии.",
        ]]
    );
    assert_eq!(
        stages(&text.prepare("МРТ и ВОЗ").unwrap()),
        [["эм-эр-тэ и воз.", "эм-эр-т+э +и в+оз.", "эм-эр-тЭ И вОз."]]
    );
}

/// The tables alone read «зам+ок»: both homograph models of the reference chose «з+амок».
#[test]
fn a_homograph_is_read_by_the_models_as_in_the_reference() {
    let Some(mut text) = open("the homograph") else {
        return;
    };
    let sentences = text
        .prepare("Туристы осмотрели старинный замок XV века.")
        .unwrap();
    assert_eq!(
        stages(&sentences),
        [[
            "туристы осмотрели старинный замок пятн+адцатого века.",
            "тур+исты осмотр+ели стар+инный з+амок пятн+адцатого в+ека.",
            "турИсты осмотрЕли старИнный зАмок пятнАдцатого вЕка.",
        ]]
    );
}

#[test]
fn words_outside_the_dictionaries_get_the_stress_of_the_reference() {
    let Some(mut text) = open("the unknown words") else {
        return;
    };
    let sentences = text
        .prepare("Ему пришлось закоммитить фикс и задеплоить сервис.")
        .unwrap();
    assert_eq!(
        stages(&sentences),
        [[
            "ему пришлось закоммитить фикс и задеплоить сервис.",
            "ем+у пришл+ось закомм+итить ф+икс +и задепл+оить с+ервис.",
            "емУ пришлОсь закоммИтить фИкс И задеплОить сЕрвис.",
        ]]
    );
}

#[test]
fn a_sentence_carries_its_bert_text_its_words_and_its_pause() {
    let Some(mut text) = open("the words") else {
        return;
    };
    let sentences = text.prepare("Код готов. До связи!").unwrap();
    let pauses: Vec<i32> = sentences.iter().map(|s| s.pause_after_ms).collect();
    assert_eq!(pauses, [500, 0]);
    assert_eq!(sentences[1].plain, "до связи!");
    let words: Vec<(&str, &str)> = sentences[1]
        .words
        .iter()
        .map(|w| {
            (
                &sentences[1].plain[w.plain.clone()],
                &sentences[1].marked[w.marked.clone()],
            )
        })
        .collect();
    assert_eq!(words, [("до", "дО"), ("связи", "свЯзи")]);
}

/// The text files without `absent`.
fn files_without(full: &Path, absent: &str) -> tempfile::TempDir {
    let partial = tempfile::tempdir().unwrap();
    for entry in std::fs::read_dir(full).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap();
        if name != absent {
            std::fs::copy(&path, partial.path().join(name)).unwrap();
        }
    }
    partial
}

#[test]
fn an_absent_file_is_an_error_with_its_name() {
    let Some(full) = common::gigaedge_text_dir_or_skip("the absent file") else {
        return;
    };
    let partial = files_without(&full, "yo.dict");
    let error = open_text(partial.path(), ALPHABET)
        .err()
        .expect("yo.dict is absent");
    let message = error.to_string();
    assert!(message.contains("(cannot read yo.dict)"), "{message}");
}

struct NoModels;

impl Models for NoModels {
    fn run(&mut self, model: &str, _: &[Input]) -> Result<Logits, String> {
        Err(format!("{model} was run"))
    }
}

#[test]
fn an_absent_model_is_an_error_with_its_name() {
    let Some(full) = common::gigaedge_text_dir_or_skip("the absent model") else {
        return;
    };
    let partial = files_without(&full, "homographs2.onnx");
    let error = TextPreparer::open(partial.path(), ALPHABET, Box::new(NoModels))
        .err()
        .expect("homographs2.onnx is absent");
    assert_eq!(error, "cannot read homographs2.onnx");
}
