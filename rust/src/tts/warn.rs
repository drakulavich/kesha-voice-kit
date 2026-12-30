//! Warn-once helper.
//!
//! Engine-agnostic: called from the SSML parser (`tts::ssml`), the Russian
//! normalization, and the Kokoro / GigaEdge defensive arms in `tts::say`.
//! Emits a single stderr line per `key` per process.
//!
//! Two key shapes are supported via the relaxed `&str` signature:
//!
//! - **Constant keys** (e.g. `WARN_PROSODY_MID_UTTERANCE`) — preferred. The
//!   set of distinct warnings is bounded; one allocation per key.
//! - **Dynamic keys** (e.g. `phoneme[alphabet=x-sampa]`, `say-as[interpret-as=cardinal]`,
//!   `unknown-tag-paragraph`) — used by SSML's open-ended attribute spaces.
//!   One allocation per *unique* combination.
//!
//! Lock poisoning is treated as fatal — at that point another thread panicked
//! while holding the lock and the process is in an unrecoverable state.

use std::collections::HashSet;
use std::sync::Mutex;
#[cfg(not(test))]
use std::sync::OnceLock;

use crate::protocol::events;

#[cfg(not(test))]
fn warned() -> &'static Mutex<HashSet<String>> {
    static W: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    W.get_or_init(|| Mutex::new(HashSet::new()))
}

// Per test thread so `cargo test` in one process doesn't share warnings across tests; a warning from another thread is invisible here (#1349).
#[cfg(test)]
fn warned() -> &'static Mutex<HashSet<String>> {
    thread_local! {
        static W: &'static Mutex<HashSet<String>> = Box::leak(Box::default());
    }
    W.with(|w| *w)
}

pub fn warn_once(key: &str, msg: &str) {
    let mut set = warned().lock().expect("warn_once: mutex poisoned");
    if !set.contains(key) {
        set.insert(key.to_string());
        events::warn(events::W_GENERIC, format!("warning: {msg}"));
    }
}

#[cfg(test)]
pub(crate) fn was_warned(key: &str) -> bool {
    warned()
        .lock()
        .expect("was_warned: mutex poisoned")
        .contains(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn warn_once_dedups_by_key() {
        let key = "test-warn-once-key-1";
        warn_once(key, "first call — should print once and remember the key");
        assert!(
            warned().lock().unwrap().contains(key),
            "warn_once must record the key it warned for"
        );
        warn_once(key, "second call — should be a silent no-op");
        let still_present = warned().lock().unwrap().contains(key);
        assert!(still_present, "key remains in the set across calls");
        let probe = warned().lock().unwrap().insert(key.to_string());
        assert!(!probe, "key already present after warn_once recorded it");
    }

    #[test]
    fn warn_once_different_keys_each_fire() {
        warn_once("test-warn-once-key-2a", "first key");
        warn_once("test-warn-once-key-2b", "second key");
        let set = warned().lock().unwrap();
        assert!(set.contains("test-warn-once-key-2a"));
        assert!(set.contains("test-warn-once-key-2b"));
    }
}
