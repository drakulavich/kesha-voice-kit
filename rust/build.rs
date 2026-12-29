fn main() {
    emit_cfg_aliases();
    require_onnxruntime_1_32();

    // The `coreml` and `system_kokoro` features both pull in
    // fluidaudio-rs, which links against the macOS Swift runtime
    // (libswift_Concurrency.dylib and friends). Without an explicit rpath the
    // dynamic linker fails at startup with
    // `Library not loaded: @rpath/libswift_Concurrency.dylib`. /usr/lib/swift is
    // the standard location on macOS 13+. CI also sets MACOSX_DEPLOYMENT_TARGET=15.0
    // to elide the dep, but this rpath keeps local `system_kokoro` builds
    // runnable without that env var.
    #[cfg(any(feature = "coreml", feature = "system_kokoro"))]
    {
        println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    }

    // ONNX Runtime 1.31's static CoreML EP calls ___isPlatformVersionAtLeast; release LTO drops std's weak copy (#1647).
    // Source: https://github.com/pykeio/ort/blob/773d836a/docs/content/perf/execution-providers.mdx
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rustc-link-arg=-fapple-link-rtlib");
    }

    // detect-text-lang fast-path sidecar: compile the NLLanguageRecognizer
    // helper on macOS. Writes the sidecar binary to $OUT_DIR/kesha-textlang.
    // Opt-in via `system_text_lang` so minimal macOS environments without
    // Xcode CLT can still `cargo build` (falls back to legacy `swift -e`
    // path in text_lang.rs). Silently no-op on Linux/Windows.
    #[cfg(all(feature = "system_text_lang", target_os = "macos"))]
    build_text_lang_helper();
}

#[cfg(all(feature = "system_text_lang", target_os = "macos"))]
fn build_text_lang_helper() {
    use std::path::PathBuf;
    use std::process::Command;

    let manifest_dir = PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").unwrap());
    let src = manifest_dir.join("swift/kesha-textlang.swift");
    let out_dir = PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let out_bin = out_dir.join("kesha-textlang");

    println!("cargo:rerun-if-changed={}", src.display());

    let status = Command::new("swiftc")
        .arg("-O")
        .arg("-o")
        .arg(&out_bin)
        .arg(&src)
        .status()
        .expect(
            "swiftc not found — install Xcode command-line tools (required for text-lang sidecar)",
        );
    assert!(
        status.success(),
        "swiftc failed to build kesha-textlang from {}",
        src.display()
    );

    // Expose the path to runtime code via env!("KESHA_TEXTLANG_HELPER").
    // $OUT_DIR is ephemeral and machine-specific, so the runtime resolver in
    // `text_lang::helper_path` tries sibling-of-exe first and falls back to this baked path only for `cargo run` / `cargo test`.
    println!(
        "cargo:rustc-env=KESHA_TEXTLANG_HELPER={}",
        out_bin.display()
    );
}

// CARGO_CFG_TARGET_OS, not #[cfg(target_os)]: in a build script the latter describes the host.
fn emit_cfg_aliases() {
    let feature =
        |name: &str| std::env::var_os(format!("CARGO_FEATURE_{}", name.to_uppercase())).is_some();
    let macos = std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|os| os == "macos");
    let aliases = [
        ("portable", feature("onnx") && !feature("coreml")),
        ("darwin_native", macos && feature("coreml")),
        ("system_kokoro", macos && feature("system_kokoro")),
        ("system_text_lang", macos && feature("system_text_lang")),
    ];
    for (name, on) in aliases {
        println!("cargo:rustc-check-cfg=cfg({name})");
        if on {
            println!("cargo:rustc-cfg={name}");
        }
    }
}

// ort 2.0.0-rc.15 downloads ONNX Runtime 1.31 and links any version without a word; 1.31 misreads signed weights on some AMX machines (#1909).
fn require_onnxruntime_1_32() {
    let target = std::env::var("TARGET").unwrap();
    println!("cargo:rerun-if-env-changed=ORT_LIB_PATH");
    println!("cargo:rerun-if-env-changed=ORT_LIB_LOCATION");
    let given = ["ORT_LIB_PATH", "ORT_LIB_LOCATION"]
        .iter()
        .any(|name| std::env::var_os(name).is_some());
    assert!(
        given || !target.starts_with("x86_64") || target.contains("apple"),
        "{target} links ONNX Runtime 1.32, which ort does not download yet: run `python3 rust/ci/onnxruntime.py` once in this checkout"
    );
}
