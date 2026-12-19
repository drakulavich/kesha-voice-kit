#pragma once

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Strings are UTF-8 and not zero-terminated. A pointer passed to a callback is valid only during the call. */
typedef struct {
  const char* data;
  size_t size;
} gigaedge_str;

typedef struct {
  char message[512]; /* zero-terminated, cut when longer */
} gigaedge_error;

typedef struct {
  gigaedge_str name;
  const size_t* shape;
  size_t rank;
  const int64_t* data;
} gigaedge_input;

/* The `logits` of a model. The memory is the callback's and must stay valid until its next call. */
typedef struct {
  const size_t* shape;
  size_t rank;
  const float* data;
} gigaedge_logits;

/* Runs the model with this file name, such as "stress.onnx"; returns 0, or another value after filling `error`. */
typedef int (*gigaedge_run_model)(
  void* context,
  gigaedge_str model,
  const gigaedge_input* inputs,
  size_t input_count,
  gigaedge_logits* logits,
  gigaedge_error* error
);

/* Bytes of one word in `plain` and in `marked`. */
typedef struct {
  size_t plain_begin;
  size_t plain_size;
  size_t marked_begin;
  size_t marked_size;
} gigaedge_word;

typedef struct {
  gigaedge_str normalized; /* numbers, dates, abbreviations and Latin words read out */
  gigaedge_str stressed;   /* '+' before the stressed vowels */
  gigaedge_str plain;      /* the input of BERT */
  gigaedge_str marked;     /* the input of the acoustic model: upper-case stressed vowels, '^' pauses */
  const gigaedge_word* words;
  size_t word_count;
  int pause_after_ms;
} gigaedge_sentence;

typedef void (*gigaedge_on_sentence)(void* context, const gigaedge_sentence* sentence);

typedef struct gigaedge_text gigaedge_text;

/* The functions return 0, or 1 after filling `error`. Calls to one gigaedge_text must not overlap. */

/* `directory` holds the files of tts/model/text/ru, `alphabet` is supported_characters of voice.json. `run` and
   `context` are used until gigaedge_text_close. */
int gigaedge_text_open(
  gigaedge_str directory,
  gigaedge_str alphabet,
  gigaedge_run_model run,
  void* context,
  gigaedge_text** out,
  gigaedge_error* error
);

int gigaedge_text_prepare(
  gigaedge_text* text, gigaedge_str input, gigaedge_on_sentence on_sentence, void* context, gigaedge_error* error
);

void gigaedge_text_close(gigaedge_text* text);

typedef struct {
  int64_t id;
  size_t begin; /* bytes of the text */
  size_t size;
  int unknown;
} gigaedge_token;

typedef void (*gigaedge_on_token)(void* context, const gigaedge_token* token);

typedef struct gigaedge_wordpiece gigaedge_wordpiece;

/* `vocab` is the content of a BERT vocabulary, a token per line. */
int gigaedge_wordpiece_open(gigaedge_str vocab, gigaedge_wordpiece** out, gigaedge_error* error);

int gigaedge_wordpiece_tokenize(
  const gigaedge_wordpiece* wordpiece,
  gigaedge_str text,
  gigaedge_on_token on_token,
  void* context,
  gigaedge_error* error
);

void gigaedge_wordpiece_close(gigaedge_wordpiece* wordpiece);

#ifdef __cplusplus
}
#endif
