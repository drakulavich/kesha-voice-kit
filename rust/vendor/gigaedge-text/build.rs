use std::path::{Path, PathBuf};

const BACKEND: &str = "sdk/giga_edge/modules/tts/src/interpreter/backends/vits";

fn main() {
    for dir in ["sdk", "shim", "src"] {
        println!("cargo:rerun-if-changed={dir}");
    }
    let mut build = cc::Build::new();
    build
        .cpp(true)
        .std("c++20")
        .include("sdk/giga_edge/modules/tts/internal")
        .include("shim")
        .include("src")
        .file("src/gigaedge_text.cpp")
        .files(cpp_files("text"))
        .files(cpp_files("acoustic"));
    if build.get_compiler().is_like_msvc() {
        build.flag("/EHsc").flag("/utf-8");
    }
    build.compile("gigaedge_text");
}

fn cpp_files(dir: &str) -> Vec<PathBuf> {
    let dir = Path::new(BACKEND).join(dir);
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("{}: {e}", dir.display()))
        .map(|entry| entry.expect("read a directory entry").path())
        .collect();
    files.sort();
    files
}
