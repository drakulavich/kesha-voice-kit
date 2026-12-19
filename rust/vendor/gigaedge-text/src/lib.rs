//! Russian text preparation of the GigaEdge SDK. The C++ is the SDK's own (`sdk/`); the models it asks for run in the caller.

use std::ffi::{c_char, c_int, c_void, CStr};
use std::ops::Range;
use std::path::Path;

pub struct Input<'a> {
    pub name: String,
    pub shape: &'a [usize],
    pub data: &'a [i64],
}

pub struct Logits {
    pub shape: Vec<usize>,
    pub data: Vec<f32>,
}

/// Runs the stress and homograph models; `model` is a file name such as `stress.onnx`.
pub trait Models {
    fn run(&mut self, model: &str, inputs: &[Input]) -> Result<Logits, String>;
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Word {
    pub plain: Range<usize>,
    pub marked: Range<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Sentence {
    /// Numbers, dates, abbreviations and Latin words read out.
    pub normalized: String,
    /// `+` before the stressed vowels.
    pub stressed: String,
    /// The input of BERT.
    pub plain: String,
    /// The input of the acoustic model: upper-case stressed vowels, `^` pauses.
    pub marked: String,
    pub words: Vec<Word>,
    pub pause_after_ms: i32,
}

pub struct TextPreparer {
    handle: *mut RawText,
    // Owned: the C++ side holds this pointer until `handle` is closed.
    host: *mut Host,
}

struct Host {
    models: Box<dyn Models>,
    logits: Logits,
}

impl TextPreparer {
    /// `directory` holds the files of `tts/model/text/ru`, `alphabet` is `supported_characters` of `voice.json`.
    pub fn open(directory: &Path, alphabet: &str, models: Box<dyn Models>) -> Result<Self, String> {
        let directory = directory
            .to_str()
            .ok_or_else(|| format!("{} is not UTF-8", directory.display()))?;
        let mut text = Self {
            handle: std::ptr::null_mut(),
            host: Box::into_raw(Box::new(Host {
                models,
                logits: Logits {
                    shape: Vec::new(),
                    data: Vec::new(),
                },
            })),
        };
        let mut error = RawError::new();
        // SAFETY: the strings and out-pointers outlive the call; `host` is freed only after the handle is closed.
        let status = unsafe {
            gigaedge_text_open(
                RawStr::new(directory),
                RawStr::new(alphabet),
                run_model,
                text.host.cast(),
                &mut text.handle,
                &mut error,
            )
        };
        error.check(status)?;
        Ok(text)
    }

    pub fn prepare(&mut self, text: &str) -> Result<Vec<Sentence>, String> {
        let mut sentences: Vec<Sentence> = Vec::new();
        let mut error = RawError::new();
        // SAFETY: `handle` is open, `&mut self` keeps calls from overlapping, and the pointers outlive the call.
        let status = unsafe {
            gigaedge_text_prepare(
                self.handle,
                RawStr::new(text),
                on_sentence,
                (&raw mut sentences).cast(),
                &mut error,
            )
        };
        error.check(status)?;
        Ok(sentences)
    }
}

impl Drop for TextPreparer {
    fn drop(&mut self) {
        // SAFETY: `handle` is null or came from gigaedge_text_open and is closed once.
        unsafe { gigaedge_text_close(self.handle) };
        // SAFETY: `host` came from Box::into_raw, and nothing uses it once the handle is closed.
        drop(unsafe { Box::from_raw(self.host) });
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token {
    pub id: i64,
    /// Bytes of the text.
    pub range: Range<usize>,
    pub unknown: bool,
}

/// BERT WordPiece of lower-case text, without `[CLS]` and `[SEP]`.
pub struct WordPiece(*mut RawWordPiece);

impl WordPiece {
    /// `vocab` is the content of a BERT vocabulary, a token per line.
    pub fn new(vocab: &str) -> Result<Self, String> {
        let mut wordpiece = Self(std::ptr::null_mut());
        let mut error = RawError::new();
        // SAFETY: the string and the out-pointers outlive the call.
        let status = unsafe {
            gigaedge_wordpiece_open(RawStr::new(vocab), &mut wordpiece.0, &mut error)
        };
        error.check(status)?;
        Ok(wordpiece)
    }

    pub fn tokenize(&self, text: &str) -> Result<Vec<Token>, String> {
        let mut tokens: Vec<Token> = Vec::new();
        let mut error = RawError::new();
        // SAFETY: the handle is open and the pointers outlive the call.
        let status = unsafe {
            gigaedge_wordpiece_tokenize(
                self.0,
                RawStr::new(text),
                on_token,
                (&raw mut tokens).cast(),
                &mut error,
            )
        };
        error.check(status)?;
        Ok(tokens)
    }
}

impl Drop for WordPiece {
    fn drop(&mut self) {
        // SAFETY: the handle is null or came from gigaedge_wordpiece_open and is closed once.
        unsafe { gigaedge_wordpiece_close(self.0) };
    }
}

#[repr(C)]
struct RawWordPiece {
    _opaque: [u8; 0],
}

#[repr(C)]
struct RawToken {
    id: i64,
    begin: usize,
    size: usize,
    unknown: c_int,
}

#[repr(C)]
struct RawText {
    _opaque: [u8; 0],
}

#[repr(C)]
#[derive(Clone, Copy)]
struct RawStr {
    data: *const c_char,
    size: usize,
}

impl RawStr {
    fn new(text: &str) -> Self {
        Self {
            data: text.as_ptr().cast(),
            size: text.len(),
        }
    }

    /// # Safety
    /// The C++ side passed this string and still holds its bytes.
    unsafe fn to_string(self) -> String {
        // SAFETY: the caller's promise.
        let bytes = unsafe { slice(self.data.cast::<u8>(), self.size) };
        String::from_utf8_lossy(bytes).into_owned()
    }
}

#[repr(C)]
struct RawError {
    message: [c_char; 512],
}

impl RawError {
    fn new() -> Self {
        Self { message: [0; 512] }
    }

    fn set(&mut self, message: &str) {
        let room = self.message.len() - 1;
        for (to, from) in self.message[..room].iter_mut().zip(message.bytes()) {
            *to = from as c_char;
        }
    }

    fn check(&self, status: c_int) -> Result<(), String> {
        if status == 0 {
            return Ok(());
        }
        // SAFETY: the array starts zeroed and both sides leave its last byte zero.
        let message = unsafe { CStr::from_ptr(self.message.as_ptr()) };
        Err(message.to_string_lossy().into_owned())
    }
}

#[repr(C)]
struct RawInput {
    name: RawStr,
    shape: *const usize,
    rank: usize,
    data: *const i64,
}

#[repr(C)]
struct RawLogits {
    shape: *const usize,
    rank: usize,
    data: *const f32,
}

#[repr(C)]
struct RawWord {
    plain_begin: usize,
    plain_size: usize,
    marked_begin: usize,
    marked_size: usize,
}

#[repr(C)]
struct RawSentence {
    normalized: RawStr,
    stressed: RawStr,
    plain: RawStr,
    marked: RawStr,
    words: *const RawWord,
    word_count: usize,
    pause_after_ms: c_int,
}

type RunModel = extern "C" fn(
    *mut c_void,
    RawStr,
    *const RawInput,
    usize,
    *mut RawLogits,
    *mut RawError,
) -> c_int;

extern "C" {
    fn gigaedge_text_open(
        directory: RawStr,
        alphabet: RawStr,
        run: RunModel,
        context: *mut c_void,
        out: *mut *mut RawText,
        error: *mut RawError,
    ) -> c_int;
    fn gigaedge_text_prepare(
        text: *mut RawText,
        input: RawStr,
        on_sentence: extern "C" fn(*mut c_void, *const RawSentence),
        context: *mut c_void,
        error: *mut RawError,
    ) -> c_int;
    fn gigaedge_text_close(text: *mut RawText);
    fn gigaedge_wordpiece_open(
        vocab: RawStr,
        out: *mut *mut RawWordPiece,
        error: *mut RawError,
    ) -> c_int;
    fn gigaedge_wordpiece_tokenize(
        wordpiece: *const RawWordPiece,
        text: RawStr,
        on_token: extern "C" fn(*mut c_void, *const RawToken),
        context: *mut c_void,
        error: *mut RawError,
    ) -> c_int;
    fn gigaedge_wordpiece_close(wordpiece: *mut RawWordPiece);
}

/// `slice::from_raw_parts`, which refuses the null pointer an empty C++ vector gives.
///
/// # Safety
/// `data` points at `len` values that live for `'a`, or `len` is 0.
unsafe fn slice<'a, T>(data: *const T, len: usize) -> &'a [T] {
    if len == 0 {
        return &[];
    }
    // SAFETY: the caller's promise.
    unsafe { std::slice::from_raw_parts(data, len) }
}

extern "C" fn run_model(
    context: *mut c_void,
    model: RawStr,
    inputs: *const RawInput,
    input_count: usize,
    logits: *mut RawLogits,
    error: *mut RawError,
) -> c_int {
    // SAFETY: `context` is the Host given to gigaedge_text_open, and calls to one handle do not overlap.
    let host = unsafe { &mut *context.cast::<Host>() };
    // SAFETY: the C++ side holds the string during this call.
    let model = unsafe { model.to_string() };
    // SAFETY: the C++ side passes `input_count` inputs that live during this call.
    let raw = unsafe { slice(inputs, input_count) };
    let inputs: Vec<Input> = raw
        .iter()
        .map(|input| {
            // SAFETY: as above, for the name.
            let name = unsafe { input.name.to_string() };
            // SAFETY: as above, for the `rank` sizes.
            let shape = unsafe { slice(input.shape, input.rank) };
            // SAFETY: as above; the C++ side sizes the data by the shape.
            let data = unsafe { slice(input.data, shape.iter().product()) };
            Input { name, shape, data }
        })
        .collect();
    match host.models.run(&model, &inputs) {
        Ok(result) if result.shape.iter().product::<usize>() == result.data.len() => {
            host.logits = result;
            let raw = RawLogits {
                shape: host.logits.shape.as_ptr(),
                rank: host.logits.shape.len(),
                data: host.logits.data.as_ptr(),
            };
            // SAFETY: `logits` is a local of the calling C++ function.
            unsafe { *logits = raw };
            0
        }
        outcome => {
            let message = match outcome {
                Err(message) => message,
                Ok(result) => format!(
                    "logits of shape {:?} hold {} values",
                    result.shape,
                    result.data.len()
                ),
            };
            // SAFETY: `error` is a local of the calling C++ function.
            unsafe { &mut *error }.set(&message);
            1
        }
    }
}

extern "C" fn on_token(context: *mut c_void, token: *const RawToken) {
    // SAFETY: `context` is the Vec that `tokenize` lends for this call.
    let tokens = unsafe { &mut *context.cast::<Vec<Token>>() };
    // SAFETY: the token lives during this call.
    let raw = unsafe { &*token };
    tokens.push(Token {
        id: raw.id,
        range: raw.begin..raw.begin + raw.size,
        unknown: raw.unknown != 0,
    });
}

extern "C" fn on_sentence(context: *mut c_void, sentence: *const RawSentence) {
    // SAFETY: `context` is the Vec that `prepare` lends for this call.
    let sentences = unsafe { &mut *context.cast::<Vec<Sentence>>() };
    // SAFETY: the sentence and all it points at live during this call.
    let raw = unsafe { &*sentence };
    // SAFETY: as above.
    let words = unsafe { slice(raw.words, raw.word_count) };
    // SAFETY: as above.
    let text = |part: RawStr| unsafe { part.to_string() };
    sentences.push(Sentence {
        normalized: text(raw.normalized),
        stressed: text(raw.stressed),
        plain: text(raw.plain),
        marked: text(raw.marked),
        words: words
            .iter()
            .map(|word| Word {
                plain: word.plain_begin..word.plain_begin + word.plain_size,
                marked: word.marked_begin..word.marked_begin + word.marked_size,
            })
            .collect(),
        pause_after_ms: raw.pause_after_ms,
    });
}
