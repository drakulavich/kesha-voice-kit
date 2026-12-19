//! The GigaEdge voice against `fixtures/gigaedge/reference.jsonl`, which `reference.ts` beside it writes: audio.cpp's
//! program with zero noise on the sentences of #1759, the Russian scenarios of the specs, a question and a pause.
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

    fn speak(&self, engine: &mut GigaEdge) -> Vec<f32> {
        let voice = match &*self.voice {
            "female" => Voice::Female,
            "male" => Voice::Male,
            other => panic!("unknown voice {other}"),
        };
        engine.synthesize(&self.text, voice, self.speed).unwrap()
    }
}

fn cases() -> Vec<Case> {
    let reference = include_str!("fixtures/gigaedge/reference.jsonl");
    let cases: Vec<Case> = reference
        .lines()
        .skip(1)
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(cases.len(), 37);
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
        let audio = case.speak(&mut engine);
        assert_eq!(audio.len(), case.samples, "{}", case.name());
        let levels: Vec<f32> = audio.chunks(2400).map(common::rms).collect();
        for (i, (ours, reference)) in levels.iter().zip(&case.levels).enumerate() {
            assert!(
                (ours - reference).abs() < 0.01,
                "{} at {} ms: level {ours}, reference {reference}",
                case.name(),
                i * 100
            );
        }
    }
}

/// «і» is not a Russian letter: the text preparation drops it and leaves the full stop.
#[test]
fn a_text_without_russian_letters_gives_no_audio() {
    let Some(mut engine) = open_without_noise("the text with nothing to say") else {
        return;
    };
    let audio = engine.synthesize("і", Voice::Male, 1.0).unwrap();
    assert_eq!(audio.len(), 0);
}
