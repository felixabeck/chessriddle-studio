#!/bin/bash
# Out-of-VM resource telemetry sampler for the rust-macos-test GitHub Actions job.
# Invoked as: /bin/bash .github/scripts/macos-runner-telemetry.sh <start|stop>
# Must remain compatible with macOS /bin/bash 3.2 and Linux bash.
# Never use `set -e` in the sampler loop; a failing metric command must never halt sampling.

SAMPLE_INTERVAL_SECS=30
PUBLISH_INTERVAL_SECS=60
MAX_LOCAL_SAMPLES=120
MAX_OUTPUT_CHARS=60000
MAX_PS_ROWS=10
MAX_PS_LINE_WIDTH=220
CURL_MAX_TIME=20
STOP_TIMEOUT_SECS=30
CHECK_RUN_NAME="rust-macos-test telemetry"

TELEM_DIR="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
PID_FILE="$TELEM_DIR/macos-runner-telemetry.pid"
LOG_FILE="$TELEM_DIR/macos-runner-telemetry.log"
SAMPLE_FILE="$TELEM_DIR/macos-runner-telemetry.samples"
API_RESP_FILE="$TELEM_DIR/macos-runner-telemetry.api-resp"
API_BODY_FILE="$TELEM_DIR/macos-runner-telemetry.api-body"
AUTH_HEADER_FILE="$TELEM_DIR/macos-runner-telemetry.auth-header"

# Runtime state inside the single background sampler process.
START_EPOCH=0
START_UTC=""
SEED_BYTES=0
SAMPLES_WRITTEN=0
PUBLISH_ENABLED=1
CHECK_RUN_ID=""
NEEDS_LOOKUP=0
MAX_WINDOW_SAMPLES=0
LOGGED_KEYS=" "
SLEEP_PID=""
STOP_REQUESTED=0
LAST_SENT_COUNT=0

utc_now() {
  date -u +"%Y-%m-%dT%H:%M:%SZ"
}

epoch_now() {
  date +%s
}

log_msg() {
  printf '[%s] %s\n' "$(utc_now)" "$1" >>"$LOG_FILE" 2>/dev/null || true
}

log_once() {
  _key="$1"
  _msg="$2"
  case "$LOGGED_KEYS" in
    *" $_key "*) return 0 ;;
  esac
  LOGGED_KEYS="${LOGGED_KEYS}${_key} "
  log_msg "$_msg"
}

# Formatters below are invoked dynamically via `collect_metric`; suppress false unused warnings.
# shellcheck disable=SC2329
fmt_single_line() {
  LC_ALL=C awk '
    {
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0)
      if ($0 != "") {
        if (out != "") out = out "; " $0
        else out = $0
      }
    }
    END { print out }
  '
}

# shellcheck disable=SC2329
fmt_vm_stat() {
  LC_ALL=C awk '
    {
      gsub(/[[:space:]]+/, " ", $0)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0)
      if ($0 != "" && fb_n < 5) {
        fb = (fb != "" ? fb "; " $0 : $0)
        fb_n++
      }
    }
    /page size of|Pages free:|compressor:|Swapins:|Swapouts:/ {
      out = (out != "" ? out " | " $0 : $0)
    }
    END { print (out != "" ? out : fb) }
  '
}

# shellcheck disable=SC2329
fmt_df_k() {
  LC_ALL=C awk '
    NR > 1 {
      gsub(/[[:space:]]+/, " ", $0)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0)
      if (out != "") out = out " | " $0
      else out = $0
    }
    END { print out }
  '
}

# shellcheck disable=SC2329
fmt_proc_count() {
  LC_ALL=C awk 'NF > 0 { n++ } END { print n + 0 }'
}

# shellcheck disable=SC2329
fmt_top_rss() {
  # Keep header + up to MAX_PS_ROWS rows; redact token-shaped strings; indent with two spaces so rows can never match a sample header.
  _limit=$((MAX_PS_ROWS + 1))
  LC_ALL=C awk -v max_lines="$_limit" -v max_w="$MAX_PS_LINE_WIDTH" '
    NR > max_lines { exit }
    {
      gsub(/Bearer [^[:space:]]+/, "[redacted]")
      gsub(/gh[pousr]_[A-Za-z0-9_]+/, "[redacted]")
      gsub(/github_pat_[A-Za-z0-9_]+/, "[redacted]")
      if (length($0) > max_w) {
        print "  " substr($0, 1, max_w) "..."
      } else {
        print "  " $0
      }
    }
  '
}

collect_metric() {
  _prefix="$1"
  _formatter="$2"
  _cmd="$3"
  shift 3
  if ! command -v "$_cmd" >/dev/null 2>&1; then
    printf '%sunavailable (command not found)\n' "$_prefix"
    return 0
  fi
  _out=""
  _rc=0
  _out=$(LC_ALL=C "$_cmd" "$@" 2>&1) || _rc=$?
  if [ "$_rc" -ne 0 ]; then
    printf '%sunavailable (exit %s)\n' "$_prefix" "$_rc"
    return 0
  fi
  if [ -z "$_out" ]; then
    printf '%sunavailable (empty output)\n' "$_prefix"
    return 0
  fi
  _fmt=$(printf '%s\n' "$_out" | "$_formatter")
  if [ -z "$_fmt" ]; then
    printf '%sunavailable (empty output)\n' "$_prefix"
  else
    printf '%s\n' "$_fmt"
  fi
}

collect_sysctl() {
  collect_metric "" fmt_single_line sysctl "$@"
}

trim_sampler_written_samples() {
  # Keep at most MAX_LOCAL_SAMPLES samples written by this sampler run while preserving
  # any pre-seeded prefix bytes [0..SEED_BYTES) untouched.
  if [ "$SAMPLES_WRITTEN" -le "$MAX_LOCAL_SAMPLES" ]; then
    return 0
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    return 0
  fi
  _tmp_trim="$TELEM_DIR/macos-runner-telemetry.samples.trim"
  if python3 - "$SAMPLE_FILE" "$_tmp_trim" "$SEED_BYTES" "$MAX_LOCAL_SAMPLES" <<'PYEOF'
import sys

src, dst, seed_bytes, max_samples = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4])
with open(src, "rb") as f:
    data = f.read()

prefix = data[:seed_bytes]
tail = data[seed_bytes:]
marker = b"=== SAMPLE "
parts = []
cur = bytearray()
for line in tail.splitlines(True):
    if line.startswith(marker) and cur:
        parts.append(bytes(cur))
        cur = bytearray(line)
    else:
        cur.extend(line)
if cur:
    parts.append(bytes(cur))

kept = parts[-max_samples:]
with open(dst, "wb") as f:
    f.write(prefix)
    for part in kept:
        f.write(part)
PYEOF
  then
    mv -f "$_tmp_trim" "$SAMPLE_FILE" 2>/dev/null || true
    SAMPLES_WRITTEN="$MAX_LOCAL_SAMPLES"
  else
    rm -f "$_tmp_trim" 2>/dev/null || true
  fi
}

take_sample() {
  _now_utc=$(utc_now)
  _now_epoch=$(epoch_now)
  _elapsed=$((_now_epoch - START_EPOCH))

  _mem_pressure=$(collect_metric "" fmt_single_line memory_pressure -Q)
  _vm_stat=$(collect_metric "" fmt_vm_stat vm_stat)
  _swap=$(collect_sysctl vm.swapusage)
  _load=$(collect_sysctl -n vm.loadavg)
  _df_root=$(collect_metric "" fmt_df_k df -k "/")
  _df_temp=$(collect_metric "" fmt_df_k df -k "$TELEM_DIR")
  _proc_cnt=$(collect_metric "" fmt_proc_count ps -ax -o pid=)
  _top_rss=$(collect_metric "  " fmt_top_rss ps -axww -m -o pid,rss,%cpu,etime,command)

  {
    printf '=== SAMPLE %s (+%ss) ===\n' "$_now_utc" "$_elapsed"
    printf 'memory_pressure: %s\n' "$_mem_pressure"
    printf 'vm_stat: %s\n' "$_vm_stat"
    printf 'swapusage: %s\n' "$_swap"
    printf 'loadavg: %s\n' "$_load"
    printf 'df_root: %s\n' "$_df_root"
    printf 'df_temp: %s\n' "$_df_temp"
    printf 'proc_count: %s\n' "$_proc_cnt"
    printf 'top_rss:\n%s\n\n' "$_top_rss"
  } >>"$SAMPLE_FILE" 2>/dev/null || true

  SAMPLES_WRITTEN=$((SAMPLES_WRITTEN + 1))
  trim_sampler_written_samples
}

build_payload_json() {
  _mode="$1" # "create" or "update"
  if ! command -v python3 >/dev/null 2>&1; then
    LAST_SENT_COUNT=0
    return 1
  fi
  _title="${CHECK_RUN_NAME} (${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}), telemetry only"
  _external_id="${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
  _completed_at=$(utc_now)

  _py_out=""
  _py_rc=0
  _py_out=$(python3 - "$SAMPLE_FILE" "$API_BODY_FILE" "$_mode" "$CHECK_RUN_NAME" "$GITHUB_SHA" "$_external_id" "$_title" "$START_UTC" "$_completed_at" "$MAX_OUTPUT_CHARS" "$MAX_WINDOW_SAMPLES" <<'PYEOF'
import json
import sys

(
    sample_file,
    body_file,
    mode,
    check_name,
    head_sha,
    external_id,
    title,
    started_at,
    completed_at,
    max_chars,
    max_samples,
) = sys.argv[1:]
max_chars = int(max_chars)
max_samples = int(max_samples)

with open(sample_file, "rb") as f:
    raw = f.read()

text = raw.decode("utf-8", errors="replace")
samples = []
cur = []
for line in text.splitlines(True):
    if line.startswith("=== SAMPLE ") and cur:
        samples.append("".join(cur))
        cur = [line]
    else:
        cur.append(line)
if cur:
    samples.append("".join(cur))

total_samples = len(samples)
if max_samples > 0 and len(samples) > max_samples:
    samples = samples[-max_samples:]

# Fit newest whole samples within max_chars (cutting only at sample boundaries).
selected = []
total_len = 0
for s in reversed(samples):
    if total_len + len(s) <= max_chars:
        selected.append(s)
        total_len += len(s)
    else:
        break
selected.reverse()

if not selected and samples:
    # Single sample exceeds max_chars; keep its prefix starting at the sample boundary.
    selected = [samples[-1][:max_chars]]

window_text = "".join(selected)
sent_count = len(selected)
summary = (
    f"Run {external_id}; total_samples={total_samples}; "
    f"window_samples={sent_count}; chars={len(window_text)}/{max_chars}"
)

output_obj = {
    "title": title,
    "summary": summary,
    "text": window_text,
}

if mode == "create":
    payload = {
        "name": check_name,
        "head_sha": head_sha,
        "external_id": external_id,
        "status": "completed",
        # GitHub lists this check run among the workflow run's jobs, and the push wait and
        # check-remote-ci.mjs treat any non-success job as red (probe run 46244373416).
        "conclusion": "success",
        "started_at": started_at,
        "completed_at": completed_at,
        "output": output_obj,
    }
else:
    payload = {"output": output_obj}

encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
with open(body_file, "wb") as f:
    f.write(encoded)

print(sent_count)
PYEOF
  ) || _py_rc=$?
  if [ "$_py_rc" -ne 0 ] || [ -z "$_py_out" ]; then
    LAST_SENT_COUNT=0
    return 1
  fi
  LAST_SENT_COUNT="$_py_out"
  return 0
}

extract_created_id() {
  if ! command -v python3 >/dev/null 2>&1; then
    return 1
  fi
  python3 - "$API_RESP_FILE" <<'PYEOF'
import json
import sys

try:
    with open(sys.argv[1], "rb") as f:
        data = json.load(f)
    rid = data.get("id")
    if isinstance(rid, int) or (isinstance(rid, str) and rid.isdigit()):
        print(rid)
    else:
        sys.exit(1)
except Exception:
    sys.exit(1)
PYEOF
}

lookup_matching_check_run() {
  # Outputs: "MATCH:<id>" if found, "NONE" if valid JSON with no match, or exits non-zero on unparseable JSON.
  if ! command -v python3 >/dev/null 2>&1; then
    return 1
  fi
  _ext_id="${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}"
  python3 - "$API_RESP_FILE" "$_ext_id" <<'PYEOF'
import json
import sys

try:
    with open(sys.argv[1], "rb") as f:
        data = json.load(f)
    if not isinstance(data, dict) or not isinstance(data.get("check_runs"), list):
        sys.exit(1)
    target = sys.argv[2]
    for run in data["check_runs"]:
        if isinstance(run, dict) and run.get("external_id") == target:
            rid = run.get("id")
            if isinstance(rid, int) or (isinstance(rid, str) and rid.isdigit()):
                print(f"MATCH:{rid}")
                sys.exit(0)
    print("NONE")
except Exception:
    sys.exit(1)
PYEOF
}

is_transient_http() {
  _code="$1"
  if [ "$_code" = "429" ]; then
    return 0
  fi
  case "$_code" in
    5[0-9][0-9]) return 0 ;;
  esac
  return 1
}

is_4xx_http() {
  case "$1" in
    4[0-9][0-9]) return 0 ;;
  esac
  return 1
}

api_base() {
  _base="${GITHUB_API_URL:-https://api.github.com}"
  printf '%s\n' "${_base%/}"
}

api_request() {
  _method="$1"
  _path="$2"
  _body_path="${3:-}"
  _url="$(api_base)${_path}"
  _http_code=""
  _curl_rc=0

  set -- -sS --max-time "$CURL_MAX_TIME" \
    -X "$_method" \
    -H "Accept: application/vnd.github+json" \
    -H "@${AUTH_HEADER_FILE}" \
    -H "X-GitHub-Api-Version: 2022-11-28"
  if [ -n "$_body_path" ]; then
    set -- "$@" -H "Content-Type: application/json" --data-binary "@${_body_path}"
  fi
  _http_code=$(curl "$@" -o "$API_RESP_FILE" -w "%{http_code}" "$_url" 2>/dev/null) || _curl_rc=$?
  printf '%s %s\n' "$_curl_rc" "${_http_code:-000}"
}

do_lookup() {
  _encoded_name="${CHECK_RUN_NAME// /%20}"
  _path="/repos/${GITHUB_REPOSITORY}/commits/${GITHUB_SHA}/check-runs?check_name=${_encoded_name}&filter=all&per_page=100"

  _res=$(api_request "GET" "$_path")
  _curl_rc=${_res%% *}
  _http=${_res#* }

  if [ "$_curl_rc" -ne 0 ] || is_transient_http "$_http"; then
    log_once "lookup:transient:${_curl_rc}:${_http}" \
      "telemetry publish lookup transient failure (curl_rc=${_curl_rc} http=${_http}); skipping create this tick"
    return 1
  fi
  if is_4xx_http "$_http"; then
    PUBLISH_ENABLED=0
    log_once "lookup:${_http}" \
      "telemetry publish lookup rejected (HTTP ${_http}); publishing disabled"
    return 1
  fi
  if [ "$_http" -lt 200 ] || [ "$_http" -ge 300 ]; then
    log_once "lookup:other:${_http}" \
      "telemetry publish lookup unexpected status (HTTP ${_http}); skipping create this tick"
    return 1
  fi

  _match_out=""
  if ! _match_out=$(lookup_matching_check_run); then
    log_once "lookup:bad_json" \
      "telemetry publish lookup returned unparseable JSON; skipping create this tick"
    return 1
  fi

  case "$_match_out" in
    MATCH:*)
      CHECK_RUN_ID="${_match_out#MATCH:}"
      NEEDS_LOOKUP=0
      return 0
      ;;
    NONE)
      NEEDS_LOOKUP=0
      return 0
      ;;
  esac
  return 1
}

do_create() {
  if ! build_payload_json "create"; then
    log_once "encode:error" \
      "telemetry JSON encoding failed; skipping publish this tick"
    return 1
  fi

  _res=$(api_request "POST" "/repos/${GITHUB_REPOSITORY}/check-runs" "$API_BODY_FILE")
  _curl_rc=${_res%% *}
  _http=${_res#* }

  if [ "$_curl_rc" -ne 0 ] || is_transient_http "$_http"; then
    NEEDS_LOOKUP=1
    log_once "create:transient:${_curl_rc}:${_http}" \
      "telemetry publish create transient failure (curl_rc=${_curl_rc} http=${_http}); will lookup next tick"
    return 1
  fi
  if is_4xx_http "$_http"; then
    PUBLISH_ENABLED=0
    log_once "create:${_http}" \
      "telemetry publish create rejected (HTTP ${_http}); publishing disabled"
    return 1
  fi
  if [ "$_http" -lt 200 ] || [ "$_http" -ge 300 ]; then
    NEEDS_LOOKUP=1
    log_once "create:other:${_http}" \
      "telemetry publish create unexpected status (HTTP ${_http}); will lookup next tick"
    return 1
  fi

  _new_id=""
  if _new_id=$(extract_created_id); then
    CHECK_RUN_ID="$_new_id"
    NEEDS_LOOKUP=0
    return 0
  fi

  NEEDS_LOOKUP=1
  log_once "create:bad_json" \
    "telemetry publish create response missing check run id; will lookup next tick"
  return 1
}

do_update() {
  if ! build_payload_json "update"; then
    log_once "encode:error" \
      "telemetry JSON encoding failed; skipping publish this tick"
    return 1
  fi

  _res=$(api_request "PATCH" "/repos/${GITHUB_REPOSITORY}/check-runs/${CHECK_RUN_ID}" "$API_BODY_FILE")
  _curl_rc=${_res%% *}
  _http=${_res#* }

  if [ "$_curl_rc" -ne 0 ] || is_transient_http "$_http"; then
    log_once "patch:transient:${_curl_rc}:${_http}" \
      "telemetry publish update transient failure (curl_rc=${_curl_rc} http=${_http}); will retry next tick"
    return 1
  fi
  if [ "$_http" = "422" ]; then
    if [ "$LAST_SENT_COUNT" -le 1 ]; then
      PUBLISH_ENABLED=0
      log_once "patch:422" \
        "telemetry publish update rejected (HTTP 422) on 1-sample window; publishing disabled"
    else
      MAX_WINDOW_SAMPLES=$((LAST_SENT_COUNT / 2))
      log_once "patch:422" \
        "telemetry publish update rejected (HTTP 422); halving window to <=${MAX_WINDOW_SAMPLES} samples (disables at 1 sample)"
    fi
    return 1
  fi
  if is_4xx_http "$_http"; then
    PUBLISH_ENABLED=0
    log_once "patch:${_http}" \
      "telemetry publish update rejected (HTTP ${_http}); publishing disabled"
    return 1
  fi
  if [ "$_http" -lt 200 ] || [ "$_http" -ge 300 ]; then
    log_once "patch:other:${_http}" \
      "telemetry publish update unexpected status (HTTP ${_http}); will retry next tick"
    return 1
  fi

  return 0
}

publish_tick() {
  if [ "$PUBLISH_ENABLED" -ne 1 ]; then
    return 0
  fi
  if [ -z "${GH_TOKEN:-}" ] || [ -z "${GITHUB_REPOSITORY:-}" ] || [ -z "${GITHUB_SHA:-}" ] || [ -z "${GITHUB_RUN_ID:-}" ] || [ -z "${GITHUB_RUN_ATTEMPT:-}" ]; then
    PUBLISH_ENABLED=0
    log_once "env:missing" \
      "telemetry GitHub API environment incomplete; publishing disabled"
    return 0
  fi
  if ! command -v curl >/dev/null 2>&1; then
    PUBLISH_ENABLED=0
    log_once "tool:curl" \
      "curl not found; publishing disabled"
    return 0
  fi
  if [ ! -r "$AUTH_HEADER_FILE" ]; then
    PUBLISH_ENABLED=0
    log_once "auth:file" \
      "telemetry auth header file unavailable; publishing disabled"
    return 0
  fi

  if [ -z "$CHECK_RUN_ID" ]; then
    if [ "$NEEDS_LOOKUP" -eq 1 ]; then
      if ! do_lookup; then
        return 0
      fi
    fi
    if [ -n "$CHECK_RUN_ID" ]; then
      do_update || true
    else
      do_create || true
    fi
  else
    do_update || true
  fi
}

# Invoked indirectly via `trap handle_term TERM INT`.
# shellcheck disable=SC2329
handle_term() {
  STOP_REQUESTED=1
  if [ -n "$SLEEP_PID" ]; then
    kill "$SLEEP_PID" 2>/dev/null || true
  fi
}

run_sampler() {
  mkdir -p "$TELEM_DIR" 2>/dev/null || true
  START_EPOCH=$(epoch_now)
  START_UTC=$(utc_now)

  if [ -f "$SAMPLE_FILE" ]; then
    SEED_BYTES=$(wc -c <"$SAMPLE_FILE" 2>/dev/null | tr -d '[:space:]')
    if [ -z "$SEED_BYTES" ]; then
      SEED_BYTES=0
    fi
  else
    SEED_BYTES=0
  fi

  trap handle_term TERM INT
  if [ -n "${GH_TOKEN:-}" ]; then
    # Write header file with mode 0600 using the shell builtin `printf` so the token never enters argv.
    (
      umask 077
      rm -f "$AUTH_HEADER_FILE" 2>/dev/null || true
      printf 'Authorization: Bearer %s\n' "$GH_TOKEN" >"$AUTH_HEADER_FILE"
    ) 2>/dev/null || true
  fi
  log_msg "sampler started (BASH_VERSION=${BASH_VERSION:-unknown} pid=$$ seed_bytes=${SEED_BYTES})"

  _last_publish_epoch=0
  while [ "$STOP_REQUESTED" -eq 0 ]; do
    _sample_epoch=$(epoch_now)
    take_sample

    if [ "$_last_publish_epoch" -eq 0 ] || [ $((_sample_epoch - _last_publish_epoch)) -ge "$PUBLISH_INTERVAL_SECS" ]; then
      _last_publish_epoch="$_sample_epoch"
      publish_tick
    fi

    if [ "$STOP_REQUESTED" -ne 0 ]; then
      break
    fi

    sleep "$SAMPLE_INTERVAL_SECS" &
    SLEEP_PID=$!
    wait "$SLEEP_PID" 2>/dev/null || true
    SLEEP_PID=""
  done

  # Final bounded publish on SIGTERM (skipped immediately if publishing was disabled).
  publish_tick
  rm -f "$API_RESP_FILE" "$API_BODY_FILE" "$AUTH_HEADER_FILE" 2>/dev/null || true
  log_msg "sampler exiting cleanly"
  exit 0
}

cmd_start() {
  printf 'Starting macos-runner-telemetry (BASH_VERSION=%s)\n' "${BASH_VERSION:-unknown}"
  mkdir -p "$TELEM_DIR" 2>/dev/null || true
  nohup /bin/bash "$0" _run </dev/null >>"$LOG_FILE" 2>&1 &
  _pid=$!
  printf '%s\n' "$_pid" >"$PID_FILE" 2>/dev/null || true
  exit 0
}

cmd_stop() {
  if [ ! -f "$PID_FILE" ]; then
    printf 'stop: notice: PID file missing (%s)\n' "$PID_FILE"
  else
    _pid=$(tr -d '[:space:]' <"$PID_FILE" 2>/dev/null || true)
    case "$_pid" in
      '' | *[!0-9]*)
        printf 'stop: notice: invalid PID in %s (%s)\n' "$PID_FILE" "${_pid:-empty}"
        rm -f "$PID_FILE" 2>/dev/null || true
        ;;
      *)
        if ! kill -0 "$_pid" 2>/dev/null; then
          printf 'stop: notice: sampler PID %s is already dead\n' "$_pid"
          rm -f "$PID_FILE" 2>/dev/null || true
        else
          kill -TERM "$_pid" 2>/dev/null || true
          _deadline=$(($(epoch_now) + STOP_TIMEOUT_SECS))
          while kill -0 "$_pid" 2>/dev/null; do
            if [ "$(epoch_now)" -ge "$_deadline" ]; then
              printf 'stop: notice: sampler PID %s did not exit after %ss, sending SIGKILL\n' "$_pid" "$STOP_TIMEOUT_SECS"
              kill -KILL "$_pid" 2>/dev/null || true
              break
            fi
            sleep 0.2 2>/dev/null || sleep 1
          done
          rm -f "$PID_FILE" 2>/dev/null || true
        fi
        ;;
    esac
  fi
  rm -f "$AUTH_HEADER_FILE" 2>/dev/null || true

  if [ -f "$SAMPLE_FILE" ]; then
    printf '=== macos-runner-telemetry samples (%s) ===\n' "$SAMPLE_FILE"
    cat "$SAMPLE_FILE" 2>/dev/null || true
  fi
  if [ -f "$LOG_FILE" ]; then
    printf '=== macos-runner-telemetry log (%s) ===\n' "$LOG_FILE"
    cat "$LOG_FILE" 2>/dev/null || true
  fi
  exit 0
}

case "${1:-}" in
  start)
    cmd_start
    ;;
  stop)
    cmd_stop
    ;;
  _run)
    run_sampler
    ;;
  *)
    printf 'Usage: /bin/bash %s <start|stop>\n' "$0" >&2
    exit 0
    ;;
esac
