#compdef kesha
# zsh completion for kesha.

_kesha() {
  local -a commands
  commands=(
    'completions:Print shell completion script for bash, zsh, or fish'
    'doctor:Collect support diagnostics without changing local state'
    'init:Interactive setup guide for Kesha features'
    'install:Download inference engine and models'
    'logs:Manage local privacy-safe diagnostic logs'
    'manpage:Print the kesha(1) manpage'
    'mcp:Run a Model Context Protocol server over stdio (transcribe_audio, synthesize_speech, list_voices, list_languages). Configure an MCP client with: { command: '\''kesha'\'', args: \['\''mcp'\''\] }.'
    'ps:Show what the Engine of a running `kesha serve` holds, its memory and until when'
    'record:Record microphone audio to a WAV file, or transcribe it live'
    'say:Synthesize speech from text (TTS). Writes audio to stdout (or --out file). Defaults to WAV; use --format ogg-opus for messenger-ready voice notes.'
    'serve:Serve OpenAI'\''s POST /v1/audio/transcriptions on 127.0.0.1 for dictation apps such as Orca, one Transcription at a time. Point the app'\''s OpenAI-compatible speech model at the URL it prints.'
    'stats:Manage local anonymous Kesha Stats'
    'status:Show backend installation status'
    'stop:Free the models of a running `kesha serve`; the server keeps listening'
    'support-bundle:Create a redacted diagnostics archive for support'
    'uninstall:Remove the engine, models, logs, stats and MCP audio Kesha created (the CLI package stays)'
  )

  if (( CURRENT == 2 )); then
    if [[ "$words[CURRENT]" == -* ]]; then
      _arguments '--help[Show help]' \
      '-h[Show help]' \
      '--version[Show version]' \
      '-v[Show version]' \
      '--json[Output results as JSON]' \
      '--toon[Output results as TOON (compact, LLM-friendly encoding of the same data as --json)]' \
      '--timestamps[Include timestamped transcript segments in JSON/TOON output]' \
      '--speakers[Include speaker labels in segments. Needs --json/--toon and darwin-arm64; run `kesha install --diarize` first (it installs VAD too). Implies --timestamps, and engages VAD windowing at any duration (so it cannot be combined with --no-vad).]' \
      '--itn[Rewrite spoken-form numbers, money, dates and times to written form ("two hundred thirty two" -> "232"). English-only; other languages pass through unchanged.]' \
      '--include-errors[With --json or --toon, output { results, errors } so scripts can read per-file failures without parsing stderr]' \
      '--verbose[Show language detection details]' \
      '--format=[Output format: transcript | json | toon (long-form alias for --json / --toon)]:format:' \
      '--lang=[Expected language code, e.g. en or en-us (see docs/languages.md); warn if mismatch]:lang:' \
      '--asr=[Speech model: parakeet | cohere | gigaam (default: KESHA_ASR, else picked by language; cohere and gigaam need kesha install --<model>)]:asr:' \
      '--debug[Trace engine subprocess calls on stderr (or KESHA_DEBUG=1)]' \
      '--vad[Force Silero VAD preprocessing (kesha install --vad first). Without this, VAD auto-engages on audio ≥ 120s.]' \
      '--no-vad[Skip VAD and transcribe the whole file in one pass; audio of 5 minutes or more (24 on CoreML) is refused. Incompatible with --speakers]' \
      '--no-server[Transcribe in an Engine of its own even while `kesha serve` runs]' \
      '--quiet[Suppress progress output; print only results and errors]' \
      '--no-color[Disable ANSI colors (also via NO_COLOR=1; auto-off when CI=true)]'
    else
      _describe -t commands 'kesha command' commands
      _files
    fi
    return
  fi

  case "$words[2]" in
    completions)
      _arguments '--help[Show help]' \
        '-h[Show help]'
      ;;
    doctor)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--json[Output diagnostics as JSON]' \
        '--redact[Redact secrets and user-home paths from diagnostic output]'
      ;;
    init)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--coreml[Preselect CoreML backend (macOS arm64)]' \
        '--onnx[Preselect ONNX backend]' \
        '--no-cache[Re-download even if cached]' \
        '--plan[Show the selected install plan without downloading]' \
        '--yes[Accept defaults and run without prompts]' \
        '--tts[Preselect TTS models (English; more languages via kesha install --tts <langs>)]' \
        '--vad[Preselect Silero VAD (~2.3MB) for long-audio preprocessing]' \
        '--diarize[Preselect Sortformer speaker diarization (~245MB, darwin-arm64 only)]'
      ;;
    install)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--coreml[Force CoreML backend (macOS arm64)]' \
        '--onnx[Force ONNX backend]' \
        '--no-cache[Re-download even if cached]' \
        '--plan[Show download, disk, and warm-up plan without changing local state]' \
        '--tts[Also install TTS models (English only; add codes for more, e.g. --tts en ru (preview sizes: kesha install --plan))]' \
        '--vad[Also install Silero VAD (~2.3MB) for long-audio preprocessing]' \
        '--diarize[Also install the Sortformer streaming-diarization model (~245MB, darwin-arm64 only — #199)]' \
        '--cohere[Also install Cohere Transcribe 2.0 Nano (~530MB, darwin-arm64 only): Arabic, Chinese, Japanese, Korean and Vietnamese speech]' \
        '--gigaam[Also install GigaAM Multilingual v2 (~804MB, ~786MB on a Mac) and VAD: Russian and 11 more languages]' \
        '--engine-version=[Install this exact engine release instead of the pinned one (expert; the next install returns to the pin)]:engine version:'
      ;;
    logs)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--json[Output status as JSON]'
      ;;
    manpage)
      _arguments '--help[Show help]' \
        '-h[Show help]'
      ;;
    mcp)
      _arguments '--help[Show help]' \
        '-h[Show help]'
      ;;
    ps)
      _arguments '--help[Show help]' \
        '-h[Show help]'
      ;;
    record)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--out=[Write recorded WAV audio to this path]:out:' \
        '--live[Transcribe the microphone live and print the transcript to stdout (CoreML on Apple Silicon only)]' \
        '--max-seconds=[Maximum recording duration in seconds]:max seconds:' \
        '--auto-stop[End a live recording after trailing silence (requires `kesha install --vad`)]' \
        '--auto-stop-silence-ms=[Trailing silence before auto-stop (default: 1000)]:auto stop silence ms:' \
        '--auto-stop-threshold=[Silero speech threshold for auto-stop (default: 0.5)]:auto stop threshold:' \
        '--auto-stop-min-speech-ms=[Minimum speech before auto-stop may end a recording (default: 250)]:auto stop min speech ms:' \
        '--debug[Trace engine subprocess calls on stderr (or KESHA_DEBUG=1)]'
      ;;
    say)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--voice=[Voice id, e.g. en-am_michael]:voice:' \
        '--lang=[Language code, e.g. en-us (default en-us; see docs/languages.md). With no --voice, routes to that language'\''s default voice and skips text-language detection.]:lang:' \
        '--out=[Write audio to file instead of stdout (- for stdout)]:out:' \
        '--rate=[Speaking rate 0.5–2.0]:rate:' \
        '--list-voices[List the installed voices and exit; kesha install --tts <lang> adds a language]' \
        '--ssml[Parse input as SSML (supports <speak>, <break>; strips unknown tags)]' \
        '--format=[Output format: wav (default), ogg-opus (Telegram-ready voice note), or flac (lossless, plays in all browsers incl. Safari). Inferred from --out extension when omitted.]:format:' \
        '--bitrate=[Opus bitrate in bits/sec (e.g. 32000). Only with --format ogg-opus.]:bitrate:' \
        '--sample-rate=[Opus encoder sample rate (8000/12000/16000/24000/48000). Only with --format ogg-opus.]:sample rate:' \
        '--no-expand-abbrev[Disable acronym auto-expansion for English on ONNX engine builds (FBI → '\''ef bee eye'\''). No effect on macOS arm64 FluidAudio, macos-* or non-English voices, which spell initialisms in their own G2P; the engine warns when the flag is ignored. <say-as interpret-as='\''characters'\''> still works.]' \
        '--verbose[Log TTS synthesis time to stderr]' \
        '--debug[Trace engine subprocess calls on stderr (or KESHA_DEBUG=1)]'
      ;;
    serve)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--install[Keep it running: a login service (launchd on macOS, systemd --user on Linux) that restarts it]' \
        '--uninstall[Stop and remove the service --install wrote]' \
        '--port=[Port on 127.0.0.1 (default 9950; 0 picks a free one)]:port:' \
        '--keep-alive=[How long the Engine keeps its models after the last request: 30s, 5m, 1h, 0 to free them at once, -1 to keep them (default 5m, or KESHA_KEEP_ALIVE)]:keep alive:'
      ;;
    stats)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--format=[Export format: json | csv]:format:'
      ;;
    status)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--check[Print nothing; exit 1 with E_MODEL_MISSING unless the engine and ASR model are installed]' \
        '--disk[Include recursive cache disk usage]' \
        '--json[Output status as JSON]'
      ;;
    stop)
      _arguments '--help[Show help]' \
        '-h[Show help]'
      ;;
    support-bundle)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--output=[Write archive to this .tar.gz path]:output:' \
        '--include-logs[Include a bounded tail of privacy-safe diagnostic logs]'
      ;;
    uninstall)
      _arguments '--help[Show help]' \
        '-h[Show help]' \
        '--yes[Remove without asking; required without a terminal]'
      ;;
    *)
      _arguments '--help[Show help]' \
      '-h[Show help]' \
      '--version[Show version]' \
      '-v[Show version]' \
      '--json[Output results as JSON]' \
      '--toon[Output results as TOON (compact, LLM-friendly encoding of the same data as --json)]' \
      '--timestamps[Include timestamped transcript segments in JSON/TOON output]' \
      '--speakers[Include speaker labels in segments. Needs --json/--toon and darwin-arm64; run `kesha install --diarize` first (it installs VAD too). Implies --timestamps, and engages VAD windowing at any duration (so it cannot be combined with --no-vad).]' \
      '--itn[Rewrite spoken-form numbers, money, dates and times to written form ("two hundred thirty two" -> "232"). English-only; other languages pass through unchanged.]' \
      '--include-errors[With --json or --toon, output { results, errors } so scripts can read per-file failures without parsing stderr]' \
      '--verbose[Show language detection details]' \
      '--format=[Output format: transcript | json | toon (long-form alias for --json / --toon)]:format:' \
      '--lang=[Expected language code, e.g. en or en-us (see docs/languages.md); warn if mismatch]:lang:' \
      '--asr=[Speech model: parakeet | cohere | gigaam (default: KESHA_ASR, else picked by language; cohere and gigaam need kesha install --<model>)]:asr:' \
      '--debug[Trace engine subprocess calls on stderr (or KESHA_DEBUG=1)]' \
      '--vad[Force Silero VAD preprocessing (kesha install --vad first). Without this, VAD auto-engages on audio ≥ 120s.]' \
      '--no-vad[Skip VAD and transcribe the whole file in one pass; audio of 5 minutes or more (24 on CoreML) is refused. Incompatible with --speakers]' \
      '--no-server[Transcribe in an Engine of its own even while `kesha serve` runs]' \
      '--quiet[Suppress progress output; print only results and errors]' \
      '--no-color[Disable ANSI colors (also via NO_COLOR=1; auto-off when CI=true)]' \
      '*:audio file:_files'
      ;;
  esac
}

_kesha "$@"
