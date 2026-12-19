//! Throwaway: the voice against the reference audio, and its speed and memory.
//! gigaedge_measure compare <model> <wav-dir> | speed <model> | say <model> <out-dir>
use std::path::Path;
use std::time::Instant;

use kesha_engine::tts::gigaedge::{GigaEdge, Voice};

const ISSUE_B: &str = "Код лежит на github.com/drakulavich/kesha-voice-kit, а обсуждение в Slack. Открой README.md и запусти npm install.";
const ISSUE_A: &str = "Встреча перенесена на 12 декабря в 15:30, в офисе ООО «Ромашка». Бюджет 250 тысяч рублей. Ссылка на документ: github.com/drakulavich/kesha-voice-kit. До связи!";

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let model = Path::new(&args[1]);
    match &*args[0] {
        "compare" => compare(model, Path::new(&args[2])),
        "speed" => speed(model),
        "say" => say(model, Path::new(&args[2])),
        other => panic!("unknown mode {other}"),
    }
}

fn voice(name: &str) -> Voice {
    if name == "male" { Voice::Male } else { Voice::Female }
}

fn compare(model: &Path, wavs: &Path) {
    let reference: serde_json::Value =
        serde_json::Value::Array(include_str!("../tests/fixtures/gigaedge/reference.jsonl").lines().skip(1).map(|l| serde_json::from_str(l).unwrap()).collect());
    let mut engine = GigaEdge::open(model).unwrap();
    engine.noise_scale = 0.0;
    engine.noise_scale_w = 0.0;
    println!("| sentence | voice | rate | samples | reference | correlation | max level difference |");
    println!("|---|---|---|---|---|---|---|");
    let mut worst = 1.0_f64;
    for case in reference.as_array().unwrap() {
        let (id, name, rate) = (case["id"].as_str().unwrap(), case["voice"].as_str().unwrap(), case["speed"].as_f64().unwrap());
        let ours = engine.synthesize(case["text"].as_str().unwrap(), voice(name), rate as f32).unwrap();
        let theirs: Vec<f32> = hound::WavReader::open(wavs.join(format!("{id}-{name}-{rate}.wav")))
            .unwrap().samples::<i16>().map(|s| f32::from(s.unwrap()) / 32768.0).collect();
        let r = correlation(&ours, &theirs);
        worst = worst.min(r);
        let level = ours.chunks(2400).zip(theirs.chunks(2400)).map(|(a, b)| (rms(a) - rms(b)).abs()).fold(0.0, f64::max);
        println!("| {id} | {name} | {rate} | {} | {} | {r:.6} | {level:.5} |", ours.len(), theirs.len());
    }
    println!("\nworst correlation {worst:.6}");
}

fn rms(x: &[f32]) -> f64 {
    (x.iter().map(|&v| f64::from(v).powi(2)).sum::<f64>() / x.len() as f64).sqrt()
}

fn correlation(a: &[f32], b: &[f32]) -> f64 {
    let n = a.len().min(b.len());
    let mean = |x: &[f32]| x[..n].iter().map(|&v| f64::from(v)).sum::<f64>() / n as f64;
    let (ma, mb) = (mean(a), mean(b));
    let (mut ab, mut aa, mut bb) = (0.0, 0.0, 0.0);
    for (&x, &y) in a.iter().zip(b) {
        let (x, y) = (f64::from(x) - ma, f64::from(y) - mb);
        ab += x * y;
        aa += x * x;
        bb += y * y;
    }
    ab / (aa * bb).sqrt()
}

fn speed(model: &Path) {
    let start_mib = peak_mib();
    let start = Instant::now();
    let mut engine = GigaEdge::open(model).unwrap();
    let load = start.elapsed().as_secs_f64();
    let load_mib = peak_mib();
    let mut rates = Vec::new();
    let mut first = 0.0;
    for run in 0..6 {
        let start = Instant::now();
        let samples = engine.synthesize(ISSUE_A, Voice::Male, 1.0).unwrap().len();
        let rate = samples as f64 / 24000.0 / start.elapsed().as_secs_f64();
        if run == 0 { first = rate } else { rates.push(rate) }
    }
    rates.sort_by(f64::total_cmp);
    println!(
        "cores {} load_s {load:.2} first {first:.2} median {:.2} min {:.2} max {:.2} audio_s_per_s; peak_mib start {start_mib:.0} loaded {load_mib:.0} spoken {:.0}",
        std::thread::available_parallelism().unwrap(), rates[2], rates[0], rates[4], peak_mib()
    );
}

fn say(model: &Path, out: &Path) {
    let mut engine = GigaEdge::open(model).unwrap();
    for (name, v) in [("male", Voice::Male), ("female", Voice::Female)] {
        let spec = hound::WavSpec { channels: 1, sample_rate: 24000, bits_per_sample: 32, sample_format: hound::SampleFormat::Float };
        let mut wav = hound::WavWriter::create(out.join(format!("issue-1759-b-{name}-noise.wav")), spec).unwrap();
        for s in engine.synthesize(ISSUE_B, v, 1.0).unwrap() { wav.write_sample(s).unwrap(); }
        wav.finalize().unwrap();
    }
}

#[cfg(target_os = "linux")]
fn peak_mib() -> f64 {
    let status = std::fs::read_to_string("/proc/self/status").unwrap();
    let line = status.lines().find(|l| l.starts_with("VmHWM")).unwrap();
    line.split_whitespace().nth(1).unwrap().parse::<f64>().unwrap() / 1024.0
}

#[cfg(target_os = "macos")]
fn peak_mib() -> f64 {
    // SAFETY: an all-zero rusage is valid.
    let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
    // SAFETY: the pointer is to a local.
    unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) };
    usage.ru_maxrss as f64 / 1048576.0
}

#[cfg(windows)]
fn peak_mib() -> f64 {
    #[repr(C)]
    #[derive(Default)]
    struct Counters {
        size: u32,
        faults: u32,
        peak_working_set: usize,
        rest: [usize; 7],
    }
    extern "system" {
        fn GetCurrentProcess() -> *mut std::ffi::c_void;
        fn K32GetProcessMemoryInfo(p: *mut std::ffi::c_void, c: *mut Counters, size: u32) -> i32;
    }
    let mut counters = Counters::default();
    let size = std::mem::size_of::<Counters>() as u32;
    // SAFETY: takes nothing.
    let process = unsafe { GetCurrentProcess() };
    // SAFETY: the pointer is to a local of the given size.
    assert_ne!(unsafe { K32GetProcessMemoryInfo(process, &mut counters, size) }, 0);
    counters.peak_working_set as f64 / 1048576.0
}
