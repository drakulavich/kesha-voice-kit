mod common;
use std::process::Command;

#[test]
fn models_json_on_an_empty_cache_prints_every_component_not_installed() {
    let tmp = tempfile::tempdir().unwrap();
    let out = Command::new(common::engine_bin())
        .args(["models", "--json"])
        .env("HOME", tmp.path())
        .env("KESHA_CACHE_DIR", tmp.path().join("cache"))
        .output()
        .expect("spawn");
    assert_eq!(
        out.status.code(),
        Some(0),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let stdout = String::from_utf8(out.stdout).unwrap();
    assert_eq!(stdout.lines().count(), 1, "{stdout}");
    let v: serde_json::Value = serde_json::from_str(stdout.trim()).unwrap();
    let components = v["components"].as_object().expect("components object");
    assert_eq!(components["langId"], false, "{v}");
    for (key, state) in components {
        let leaves: Vec<&serde_json::Value> = match state {
            serde_json::Value::Object(langs) => langs.values().collect(),
            other => vec![other],
        };
        assert!(
            leaves.iter().all(|s| **s == serde_json::Value::Bool(false)),
            "{key} reads installed on an empty cache: {state}"
        );
    }
    if cfg!(feature = "coreml") {
        let asr = format!(
            "{}/cache/fluidaudio/parakeet-tdt-0.6b-v3",
            tmp.path().display()
        );
        assert_eq!(v["roots"]["asr"], asr, "{v}");
    } else {
        assert_eq!(v["roots"], serde_json::json!({}), "{v}");
    }
}

#[test]
fn models_without_json_is_an_invalid_argument() {
    let out = Command::new(common::engine_bin())
        .arg("models")
        .output()
        .expect("spawn");
    assert_eq!(out.status.code(), Some(2));
    let v = common::sole_error_event(&out);
    assert_eq!(v["code"], "E_INVALID_ARG", "{v}");
}
