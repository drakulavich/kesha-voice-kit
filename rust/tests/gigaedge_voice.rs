//! The GigaEdge voice against `fixtures/gigaedge/reference.jsonl`, which `reference.ts` beside it writes: audio.cpp's
//! program with zero noise on the sentences of #1759, Russian scenarios of the specs, a question and a pause.
#![cfg(feature = "tts")]

mod common;

use kesha_engine::tts::gigaedge::{GigaEdge, Voice};
use serde::Deserialize;

#[derive(Deserialize)]
struct Case {
    id: String,
    text: String,
    voice: String,
    speed: f32,
    sentences: Vec<Stages>,
    samples: usize,
    levels: Vec<f32>,
}

#[derive(Deserialize, Debug, PartialEq)]
struct Stages {
    normalized: String,
    stressed: String,
    marked: String,
}

impl Case {
    fn name(&self) -> String {
        format!("{} {} {}", self.id, self.voice, self.speed)
    }
}

fn cases() -> Vec<Case> {
    let reference = include_str!("fixtures/gigaedge/reference.jsonl");
    let cases: Vec<Case> = reference
        .lines()
        .skip(1)
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(cases.len(), 33);
    cases
}

fn open_without_noise(test: &str) -> Option<GigaEdge> {
    let directory = common::gigaedge_model_dir_or_skip(test)?;
    let mut engine = GigaEdge::open(&directory).expect("open the voice");
    engine.noise_scale = 0.0;
    engine.noise_scale_w = 0.0;
    Some(engine)
}

#[test]
fn the_text_of_every_stage_is_the_text_of_the_reference() {
    let Some(mut engine) = open_without_noise("the text stages") else {
        return;
    };
    for case in cases() {
        let sentences: Vec<Stages> = engine
            .prepare(&case.text)
            .unwrap()
            .into_iter()
            .map(|prepared| Stages {
                normalized: prepared.sentence.normalized,
                stressed: prepared.sentence.stressed,
                marked: prepared.sentence.marked,
            })
            .collect();
        assert_eq!(sentences, case.sentences, "{}", case.name());
    }
}

#[test]
fn the_audio_is_as_long_and_as_loud_as_the_reference() {
    let Some(mut engine) = open_without_noise("the audio") else {
        return;
    };
    for case in cases() {
        let voice = match &*case.voice {
            "female" => Voice::Female,
            "male" => Voice::VendorMale,
            other => panic!("unknown voice {other}"),
        };
        let audio = engine.synthesize(&case.text, voice, case.speed).unwrap();
        assert_eq!(audio.len(), case.samples, "{}", case.name());
        let levels: Vec<f32> = audio.chunks(2400).map(common::rms).collect();
        for (i, (ours, reference)) in levels.iter().zip(&case.levels).enumerate() {
            assert!(
                (ours - reference).abs() < 0.001,
                "{} at {} ms: level {ours}, reference {reference}",
                case.name(),
                i * 100
            );
        }
    }
}

/// A voice that reads a file after it is open would read the ones this test ruins.
#[cfg(unix)]
#[test]
fn an_open_voice_reads_its_files_only_once() {
    let Some(cache) = common::gigaedge_cache_or_skip("the files read once") else {
        return;
    };
    let mut engine = GigaEdge::open(&common::gigaedge_file(cache.path(), "")).unwrap();
    let first = engine.synthesize("Привет", Voice::Male, 1.0).unwrap();
    for file in kesha_engine::tts::gigaedge::FILES {
        let path = common::gigaedge_file(cache.path(), file);
        std::fs::remove_file(&path).unwrap();
        std::fs::write(&path, b"ruined").unwrap();
    }
    let second = engine
        .synthesize("Привет", Voice::Female, 1.0)
        .expect("no file is read again");
    for audio in [first, second] {
        let level = common::rms(&audio);
        assert!(level > 0.01, "near-silent: {level}");
    }
}
