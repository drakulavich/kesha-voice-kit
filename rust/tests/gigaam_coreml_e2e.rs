//! GigaAM with the staged Core ML encoder on the published files in `GIGAAM_COREML_DIR`.

#![cfg(darwin_native)]

use std::path::{Path, PathBuf};
use std::time::Instant;

use kesha_engine::backend::gigaam::GigaAmBackend;
use kesha_engine::backend::TranscribeBackend;

#[test]
#[ignore = "needs the GigaAM Core ML files in GIGAAM_COREML_DIR"]
fn a_russian_clip_comes_out_of_the_core_ml_encoder_as_it_was_read() {
    let Some(dir) = std::env::var_os("GIGAAM_COREML_DIR").map(PathBuf::from) else {
        assert!(
            std::env::var_os("KESHA_REQUIRE_GIGAAM_TESTS").is_none(),
            "GIGAAM_COREML_DIR is not set while KESHA_REQUIRE_GIGAAM_TESTS is"
        );
        eprintln!("GIGAAM_COREML_DIR is not set — skipping");
        return;
    };
    let clip = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../tests/fixtures/benchmark/01-poverkhnost-luny.ogg");
    let started = Instant::now();
    let mut backend = GigaAmBackend::new(&dir, "ru").unwrap();
    let text = backend.transcribe(&clip).unwrap().text;
    eprintln!("{text:?} in {:?}", started.elapsed());
    assert_eq!(
        text,
        "Поверхность Луны состоит из камней и пыли. Внешний слой Луны называется корой."
    );
}
