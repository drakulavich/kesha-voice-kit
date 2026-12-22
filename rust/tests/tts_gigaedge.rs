//! The Russian voices through `kesha-engine say`: their names, what they refuse, SSML and rate.
#![cfg(feature = "tts")]

mod common;

use std::path::Path;
use std::process::{Command, Output};

use kesha_engine::tts::gigaedge::{GigaEdge, FILES};
use kesha_engine::tts::ru::normalize_segments;
use kesha_engine::tts::ssml::{parse, Segment};

const MS: usize = 24;

fn say(args: &[&str], cache: &Path) -> Output {
    Command::new(common::engine_bin())
        .arg("say")
        .args(args)
        .env("KESHA_CACHE_DIR", cache)
        .output()
        .expect("spawn engine")
}

fn speak(args: &[&str], cache: &Path) -> Output {
    say(&[&["--voice", "ru-giga-m01"], args].concat(), cache)
}

fn install_empty_files(cache: &Path) {
    for file in FILES {
        let path = common::gigaedge_file(cache, file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"").unwrap();
    }
}

/// The samples of a run that spoke, and its stderr events.
fn spoken(out: &Output) -> (Vec<f32>, Vec<serde_json::Value>) {
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert_eq!(out.status.code(), Some(0), "{stderr}");
    let events = stderr
        .lines()
        .map(|line| serde_json::from_str(line).unwrap_or_else(|_| panic!("not an event: {line}")))
        .collect();
    (common::assert_kokoro_speech(&out.stdout, "say"), events)
}

fn silent_samples(out: &Output) -> Vec<f32> {
    let (samples, events) = spoken(out);
    assert!(events.is_empty(), "{events:?}");
    samples
}

/// Inserted silence is exact zeros, which the voice itself does not produce.
fn longest_zeros(samples: &[f32]) -> usize {
    samples
        .split(|&sample| sample != 0.0)
        .map(<[f32]>::len)
        .max()
        .unwrap()
}

#[test]
fn the_names_of_the_vosk_release_are_unknown_and_the_error_lists_the_new_ones() {
    let tmp = tempfile::tempdir().unwrap();
    install_empty_files(tmp.path());
    for id in [
        "ru-vosk-m02",
        "ru-vosk-m01",
        "ru-vosk-f01",
        "ru-m02",
        "ru-f02",
        "ru-f03",
    ] {
        let out = say(&["--voice", id, "Привет"], tmp.path());
        assert_eq!(out.status.code(), Some(1), "{id}: {out:?}");
        let v = common::sole_error_event(&out);
        assert_eq!(v["code"], "E_VOICE_UNKNOWN", "{id}: {v}");
        let message = v["message"].as_str().unwrap();
        for new in ["ru-giga-m01", "ru-giga-f01"] {
            assert!(message.contains(new), "{id}: {message}");
        }
    }
}

#[test]
fn a_missing_model_names_the_install_command_and_downloads_nothing() {
    let tmp = tempfile::tempdir().unwrap();
    let out = speak(&["привет"], tmp.path());
    assert_eq!(out.status.code(), Some(1), "{out:?}");
    let v = common::sole_error_event(&out);
    assert_eq!(v["code"], "E_MODEL_MISSING", "{v}");
    assert_eq!(
        v["message"],
        "voice 'ru-giga-m01' not installed. run: kesha install --tts ru"
    );
    assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0);
}

#[test]
fn the_voices_are_listed_only_when_every_file_is_installed() {
    let tmp = tempfile::tempdir().unwrap();
    let listed = || {
        let out = say(&["--list-voices"], tmp.path());
        assert_eq!(out.status.code(), Some(0), "{out:?}");
        let stdout = String::from_utf8(out.stdout).unwrap();
        let russian = stdout.lines().filter(|id| id.starts_with("ru-"));
        russian.map(str::to_string).collect::<Vec<_>>()
    };
    install_empty_files(tmp.path());
    assert_eq!(listed(), ["ru-giga-f01", "ru-giga-m01"]);
    std::fs::remove_file(common::gigaedge_file(tmp.path(), "text/ru/yo.dict")).unwrap();
    assert!(listed().is_empty());
}

#[test]
fn an_ssml_document_without_text_is_text_empty() {
    let tmp = tempfile::tempdir().unwrap();
    install_empty_files(tmp.path());
    let out = speak(&["--ssml", "<speak></speak>"], tmp.path());
    assert_eq!(out.status.code(), Some(2), "{out:?}");
    assert_eq!(common::sole_error_event(&out)["code"], "E_TEXT_EMPTY");
}

#[test]
fn text_with_nothing_to_pronounce_is_refused() {
    let Some(cache) = common::gigaedge_cache_or_skip("unpronounceable text") else {
        return;
    };
    for args in [
        &["?!..."][..],
        &["🎉"],
        &["ї"],
        &["--ssml", "<speak>?!</speak>"],
        &["--ssml", r#"<speak>?!<break time="1s"/></speak>"#],
    ] {
        let out = speak(args, cache.path());
        assert_eq!(out.status.code(), Some(4), "{args:?}: {out:?}");
        assert!(out.stdout.is_empty(), "{args:?}");
        let v = common::sole_error_event(&out);
        assert_eq!(v["code"], "E_SCRIPT_UNSUPPORTED", "{args:?}: {v}");
    }
}

#[test]
fn a_fullwidth_word_is_spoken_alone_and_inside_a_russian_sentence() {
    let Some(cache) = common::gigaedge_cache_or_skip("fullwidth Latin") else {
        return;
    };
    let length = |text: &str| silent_samples(&speak(&[text], cache.path())).len() as f32;
    for (fullwidth, plain) in [
        ("Ｃｏｎｆｅｒｅｎｃｅ ｒｏｏｍ", "Conference room"),
        (
            "Зайди в Ｃｏｎｆｅｒｅｎｃｅ ｒｏｏｍ",
            "Зайди в Conference room",
        ),
    ] {
        let ratio = length(fullwidth) / length(plain);
        assert!((0.8..1.25).contains(&ratio), "{fullwidth}: {ratio}");
    }
}

#[test]
fn a_mark_alone_after_a_break_does_not_fail_the_text() {
    let Some(cache) = common::gigaedge_cache_or_skip("a mark after a break") else {
        return;
    };
    let ssml = r#"<speak>Готово<break time="300ms"/>.</speak>"#;
    silent_samples(&speak(&["--ssml", ssml], cache.path()));
}

#[test]
fn both_voices_read_cyrillic_and_latin_without_a_warning() {
    let Some(cache) = common::gigaedge_cache_or_skip("both scripts") else {
        return;
    };
    for text in [
        "Код лежит на github.com/drakulavich/kesha-voice-kit. Запусти npm install.",
        "Установи Kesha Voice Kit сегодня",
        "Install Kesha Voice Kit today",
    ] {
        silent_samples(&speak(&[text], cache.path()));
    }
    let english = ["--voice", "ru-giga-f01", "--lang", "en", "привет"];
    silent_samples(&say(&english, cache.path()));
}

#[test]
fn russian_text_takes_the_gigaedge_voice_on_every_platform_once_it_is_installed() {
    let Some(cache) = common::gigaedge_cache_or_skip("the routed voice") else {
        return;
    };
    for args in [
        &["Привет, это Кеша"][..],
        &["Привіт, як справи у вас сьогодні?"],
        &["--lang", "ru", "Сборка прошла успешно"],
    ] {
        let out = say(&[&["--voice", "auto"], args].concat(), cache.path());
        let (_, events) = spoken(&out);
        let voice = serde_json::json!({"kind": "voice", "voice": "ru-giga-m01"});
        assert_eq!(events, [voice], "{args:?}");
    }
}

#[test]
fn russian_text_without_the_model_fails_with_the_install_command_on_every_platform() {
    let tmp = tempfile::tempdir().unwrap();
    for args in [
        &["Привет, это Кеша"][..],
        &["Да"],
        &["--lang", "ru", "Hello"],
    ] {
        let out = say(&[&["--voice", "auto"], args].concat(), tmp.path());
        assert_eq!(out.status.code(), Some(1), "{args:?}: {out:?}");
        assert!(out.stdout.is_empty(), "{args:?}");
        let v = common::sole_error_event(&out);
        assert_eq!(v["code"], "E_MODEL_MISSING", "{v}");
        assert_eq!(
            v["message"],
            "voice 'ru-giga-m01' not installed. run: kesha install --tts ru"
        );
    }
}

#[test]
fn a_flag_or_tag_the_voice_ignores_warns_once_and_the_text_is_spoken() {
    let Some(cache) = common::gigaedge_cache_or_skip("the warnings") else {
        return;
    };
    let phoneme = r#"<speak><phoneme alphabet="ipa" ph="ˈslovə">слово</phoneme></speak>"#;
    for (args, named) in [
        (&["--no-expand-abbrev", "ФСБ"][..], "--no-expand-abbrev"),
        (&["--ssml", phoneme], "<phoneme"),
    ] {
        let (_, events) = spoken(&speak(args, cache.path()));
        assert_eq!(events.len(), 1, "{events:?}");
        assert_eq!(events[0]["kind"], "warn", "{events:?}");
        let message = events[0]["message"].as_str().unwrap();
        assert!(message.contains(named), "{message}");
        assert!(message.contains("ru-giga-*"), "{message}");
    }
}

#[test]
fn an_emphasis_with_a_stress_mark_is_spoken_without_a_warning() {
    let Some(cache) = common::gigaedge_cache_or_skip("emphasis") else {
        return;
    };
    for ssml in [
        "<speak>Открой <emphasis>гитх+аб</emphasis></speak>",
        r#"<speak>Открой <emphasis level="none">гитх+аб</emphasis></speak>"#,
    ] {
        silent_samples(&speak(&["--ssml", ssml], cache.path()));
    }
}

#[test]
fn a_break_lasts_exactly_as_long_as_it_asks() {
    let Some(cache) = common::gigaedge_cache_or_skip("a break") else {
        return;
    };
    for (tag, ms) in [(r#"<break time="2s"/>"#, 2000), ("<break/>", 250)] {
        let ssml = format!("<speak>Раз.{tag}Два.</speak>");
        let zeros = longest_zeros(&silent_samples(&speak(&["--ssml", &ssml], cache.path())));
        assert!(
            (ms * MS..=(ms + 10) * MS).contains(&zeros),
            "{tag}: {zeros}"
        );
    }
}

/// The 500 ms after a sentence exist only inside one call of the voice, so both pieces must reach it together.
#[test]
fn the_sentences_of_neighbouring_tags_keep_their_pause() {
    let Some(cache) = common::gigaedge_cache_or_skip("neighbouring tags") else {
        return;
    };
    let ssml = r#"<speak>Всё готово.<emphasis level="none">Можно начинать.</emphasis></speak>"#;
    let zeros = longest_zeros(&silent_samples(&speak(&["--ssml", ssml], cache.path())));
    assert!((500 * MS..=510 * MS).contains(&zeros), "{zeros}");
}

/// The voice speaks with noise: 40 runs at rate 2 gave ratios from 0.57 to 0.66, and at rate 1 from 0.93.
#[test]
fn the_rate_flag_and_prosody_rate_both_change_the_speed() {
    let Some(cache) = common::gigaedge_cache_or_skip("the rate") else {
        return;
    };
    let text = "Команда проекта закончила работу над новой версией программы";
    let prosody = format!(r#"<speak><prosody rate="200%">{text}</prosody></speak>"#);
    let length = |args: &[&str]| silent_samples(&speak(args, cache.path())).len() as f32;
    let normal = length(&[text]);
    for args in [&["--rate", "2", text][..], &["--ssml", &prosody]] {
        let ratio = length(args) / normal;
        assert!((0.45..0.8).contains(&ratio), "{args:?}: {ratio}");
    }
}

#[test]
fn a_broken_file_is_a_model_load_failure() {
    let Some(cache) = common::gigaedge_cache_or_skip("broken files") else {
        return;
    };
    for file in [
        "models/question_rules.json",
        "models/flow.onnx",
        "text/ru/stress.onnx",
        "text/ru/stress.dict",
    ] {
        let path = common::gigaedge_file(cache.path(), file);
        let kept = path.with_extension("kept");
        std::fs::rename(&path, &kept).unwrap();
        std::fs::write(&path, [0x5a; 100]).unwrap();
        let out = speak(&["привет"], cache.path());
        std::fs::remove_file(&path).unwrap();
        std::fs::rename(&kept, &path).unwrap();
        assert_eq!(out.status.code(), Some(1), "{file}: {out:?}");
        let v = common::sole_error_event(&out);
        assert_eq!(v["code"], "E_MODEL_LOAD", "{file}: {v}");
    }
}

#[test]
fn say_as_characters_is_read_one_by_one() {
    let Some(directory) = common::gigaedge_model_dir_or_skip("say-as") else {
        return;
    };
    let mut engine = GigaEdge::open(&directory).unwrap();
    for (characters, expected) in [
        (
            "79991234567",
            "семь девять девять девять один два три четыре пять шесть семь.",
        ),
        ("abc", "эй би си."),
        ("МВД", "эм вэ дэ."),
    ] {
        let ssml =
            format!(r#"<speak><say-as interpret-as="characters">{characters}</say-as></speak>"#);
        let segments = normalize_segments(parse(&ssml).unwrap());
        let [Segment::Text(text)] = segments.as_slice() else {
            panic!("one text expected: {segments:?}");
        };
        let sentences = engine.prepare(text).unwrap();
        let read: Vec<&str> = sentences
            .iter()
            .map(|prepared| &*prepared.sentence.normalized)
            .collect();
        assert_eq!(read, [expected]);
    }
}
