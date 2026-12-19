//! Throwaway: measures the text stage inside the release engine.
use std::time::Instant;

pub fn run(directory: &std::path::Path) -> anyhow::Result<()> {
    let before = peak_mib();
    let start = Instant::now();
    let mut text = crate::tts::gigaedge::open_text(
        directory,
        "_ ~*.,;:?!-()\"абвгдеёжзийклмнопрстуфхцчшщъыьэюяАЯОЁУЮЫИЭЕ^",
    )?;
    let opened = start.elapsed();
    println!("peak_start_mib {before:.1} open_ms {:.1} peak_open_mib {:.1}", opened.as_secs_f64() * 1e3, peak_mib());
    for (name, input) in [
        ("plain", "В МВД сообщили о 21 нарушении."),
        ("unknown_words", "Ему пришлось закоммитить фикс и задеплоить сервис."),
        ("homograph", "Туристы осмотрели старинный замок XV века."),
    ] {
        let mut ms = Vec::new();
        let mut marked = String::new();
        for _ in 0..21 {
            let start = Instant::now();
            marked = text.prepare(input).map_err(anyhow::Error::msg)?[0].marked.clone();
            ms.push(start.elapsed().as_secs_f64() * 1e3);
        }
        let first = ms.remove(0);
        ms.sort_by(f64::total_cmp);
        println!("{name} first_ms {first:.2} median_ms {:.2} max_ms {:.2} {marked}", ms[10], ms[19]);
    }
    println!("peak_end_mib {:.1}", peak_mib());
    Ok(())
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
