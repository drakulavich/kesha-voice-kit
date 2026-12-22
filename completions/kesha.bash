# bash completion for kesha.
# Source this file or copy it into your bash-completion directory.

_kesha_completion() {
  local cur command opts commands
  COMPREPLY=()
  cur="${COMP_WORDS[COMP_CWORD]}"
  command="${COMP_WORDS[1]}"
  commands="completions doctor init install logs manpage mcp ps record say serve stats status stop support-bundle uninstall"

  if [[ "$COMP_CWORD" -eq 1 ]]; then
    if [[ "$cur" == -* ]]; then
      COMPREPLY=( $(compgen -W "--help -h --version -v --json --toon --timestamps --speakers --itn --include-errors --verbose --format --lang --asr --debug --vad --no-vad --no-server --quiet --no-color" -- "$cur") )
    else
      COMPREPLY=( $(compgen -W "$commands" -- "$cur") )
    fi
    return 0
  fi

  case "$command" in
    completions) opts="--help -h" ;;
    doctor) opts="--help -h --json --redact" ;;
    init) opts="--help -h --coreml --onnx --no-cache --plan --yes --tts --vad --diarize" ;;
    install) opts="--help -h --coreml --onnx --no-cache --plan --tts --vad --diarize --cohere --gigaam --engine-version" ;;
    logs) opts="--help -h --json" ;;
    manpage) opts="--help -h" ;;
    mcp) opts="--help -h" ;;
    ps) opts="--help -h" ;;
    record) opts="--help -h --out --live --max-seconds --auto-stop --auto-stop-silence-ms --auto-stop-threshold --auto-stop-min-speech-ms --debug" ;;
    say) opts="--help -h --voice --lang --out --rate --list-voices --ssml --format --bitrate --sample-rate --no-expand-abbrev --verbose --debug" ;;
    serve) opts="--help -h --install --uninstall --port --keep-alive" ;;
    stats) opts="--help -h --format" ;;
    status) opts="--help -h --check --disk --json" ;;
    stop) opts="--help -h" ;;
    support-bundle) opts="--help -h --output --include-logs" ;;
    uninstall) opts="--help -h --yes" ;;
    *) opts="--help -h --version -v --json --toon --timestamps --speakers --itn --include-errors --verbose --format --lang --asr --debug --vad --no-vad --no-server --quiet --no-color" ;;
  esac

  if [[ "$cur" == -* ]]; then
    COMPREPLY=( $(compgen -W "$opts" -- "$cur") )
  fi
}

complete -o default -F _kesha_completion kesha
