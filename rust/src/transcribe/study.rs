//! Throwaway measurement (#1762), never merged: the engine's own paths over the files of a list.
use super::*;
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::io::Write;
use std::rc::Rc;

thread_local! { static VAD_MAX: Cell<f32> = const { Cell::new(VAD_WINDOW_MAX_SECONDS) }; }

thread_local! { static EDGES: Cell<bool> = const { Cell::new(false) }; }

/// The first and the last window reach 0.5 s into the silence around the speech, as the windows between do.
pub fn with_edges(mut windows: Vec<(f32, f32)>, total: f32) -> Vec<(f32, f32)> {
    if EDGES.get() {
        if let Some(first) = windows.first_mut() {
            first.0 = (first.0 - VAD_WINDOW_EDGE_SILENCE_SECONDS).max(0.0);
        }
        if let Some(last) = windows.last_mut() {
            last.1 = (last.1 + VAD_WINDOW_EDGE_SILENCE_SECONDS).min(total);
        }
    }
    windows
}

pub fn vad_window_max() -> f32 {
    VAD_MAX.get()
}

struct Shared {
    inner: Box<dyn backend::TranscribeBackend>,
    passes: Vec<Value>,
}

struct Recorder(Rc<RefCell<Shared>>);

fn words(words: &Option<Vec<WordTiming>>) -> Value {
    json!(words.as_ref().map(|ws| ws
        .iter()
        .map(|w| json!([w.word, w.start, w.end]))
        .collect::<Vec<_>>()))
}

impl backend::TranscribeBackend for Recorder {
    fn transcribe(&mut self, path: &Path) -> Result<TranscriptionChunk> {
        self.0.borrow_mut().inner.transcribe(path)
    }

    fn transcribe_samples(&mut self, samples: &[f32]) -> Result<TranscriptionChunk> {
        let mut shared = self.0.borrow_mut();
        let chunk = shared.inner.transcribe_samples(samples)?;
        shared.passes.push(json!({
            "seconds": samples.len() as f32 / 16_000.0, "text": chunk.text, "words": words(&chunk.words)
        }));
        Ok(chunk)
    }
}

fn peak_kb() -> u64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let line = status.lines().find(|l| l.starts_with("VmHWM")).unwrap();
    line.split_whitespace().nth(1).unwrap().parse().unwrap()
}

fn env(name: &str) -> String {
    std::env::var(name).unwrap_or_else(|_| panic!("{name} is not set"))
}

fn run(
    mode: &str,
    path: &str,
    asr: &AsrChoice,
    vad_dir: &str,
    be: &Rc<RefCell<Shared>>,
) -> Result<TranscriptionOutput> {
    let mut recorder = Recorder(be.clone());
    let parts: Vec<&str> = mode.split(':').collect();
    let number = |i: usize| parts[i].parse::<f32>().unwrap();
    match parts[0] {
        "plain" => transcribe_plain(&mut recorder, path, None, true),
        "vad" | "vadedge" => {
            EDGES.set(parts[0] == "vadedge");
            VAD_MAX.set(number(1));
            transcribe_via_vad(
                path,
                || Ok(Box::new(recorder)),
                asr,
                vad_dir,
                VadConfig::default(),
                true,
                false,
            )
        }
        "fixed" => {
            let samples = audio::load_audio(Path::new(path))?;
            let segments =
                build_chunked_output_segments(&samples, 16_000.0, number(1), number(2), |s| {
                    backend::TranscribeBackend::transcribe_samples(&mut recorder, s)
                })?;
            Ok(TranscriptionOutput {
                text: join_segment_texts(&segments),
                segments,
            })
        }
        "novad" => match plan(path, VadMode::Auto, false, asr)?.1 {
            VadDecision::ChunkedWithHint => {
                let samples = audio::load_audio(Path::new(path))?;
                transcribe_chunked_samples(&samples, asr, &mut |s| {
                    backend::TranscribeBackend::transcribe_samples(&mut recorder, s)
                })
            }
            _ => transcribe_plain(&mut recorder, path, None, true),
        },
        other => panic!("no mode {other}"),
    }
}

#[test]
#[ignore]
fn study_install() {
    models::install(false).unwrap();
    models::download_vad(false).unwrap();
}

#[test]
#[ignore]
fn study_run() {
    let (asr, dir) = match env("STUDY_ASR").as_str() {
        "gigaam" => (
            AsrChoice::GigaAm {
                hint: "auto".to_owned(),
            },
            env("STUDY_GIGAAM").into(),
        ),
        "parakeet" => (
            AsrChoice::Parakeet,
            models::model_dir(models::ModelKind::Asr).unwrap(),
        ),
        other => panic!("no model {other}"),
    };
    let vad_dir = models::model_dir(models::ModelKind::Vad)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let load = Instant::now();
    let inner = create_timed_backend(&dir, &asr).unwrap();
    println!("load {:.1} s", load.elapsed().as_secs_f32());
    let be = Rc::new(RefCell::new(Shared {
        inner,
        passes: vec![],
    }));
    let mut out = std::fs::File::create(env("STUDY_OUT")).unwrap();
    let modes = env("STUDY_MODES");
    for line in std::fs::read_to_string(env("STUDY_ITEMS")).unwrap().lines() {
        let item: Value = serde_json::from_str(line).unwrap();
        for mode in modes.split(',') {
            let start = Instant::now();
            let result = run(mode, item["path"].as_str().unwrap(), &asr, &vad_dir, &be);
            let seconds = start.elapsed().as_secs_f32();
            let passes = std::mem::take(&mut be.borrow_mut().passes);
            let mut row = json!({
                "id": item["id"], "asr": env("STUDY_ASR"), "mode": mode, "seconds": seconds,
                "peakKb": peak_kb(), "passes": passes,
            });
            match result {
                Ok(o) => {
                    row["text"] = json!(o.text);
                    row["segments"] = o.segments.iter()
                        .map(|s| json!({"start": s.start, "end": s.end, "text": s.text, "words": words(&s.words)}))
                        .collect();
                }
                Err(e) => row["error"] = json!(format!("{e:#}")),
            }
            writeln!(out, "{row}").unwrap();
        }
    }
}
