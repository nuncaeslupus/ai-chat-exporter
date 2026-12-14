#!/usr/bin/env bash
# quiet_run.sh — run a command, keep its full output in a log, print a summary.
#
# One noisy test run or build pours its whole log into the session's context,
# and every turn after it pays for that log again until compaction. Piping to
# `tail` is the usual dodge, but a pipeline reports tail's exit status, not the
# command's, so a failing suite reads as a pass. This keeps the log on disk and
# the exit status intact, and prints only what a session needs to act on.
#
# Usage:
#   quiet_run.sh <label> -- <command> [args...]
#
# Output short enough to be cheap (at most ARSENAL_QUIET_MAX_LINES lines, default
# 60, and ARSENAL_QUIET_MAX_BYTES bytes, default 8192) is printed verbatim, so small runs look exactly as they would without this.
# Longer output prints instead:
#   quiet_run: <label> exit=<rc>, <n> lines, full log: <path>
#   up to 20 lines matching error/fail/traceback patterns (with line numbers)
#   the last ARSENAL_QUIET_TAIL_LINES lines (default 30)
# Then open the log with `grep -n` or `sed -n 'A,Bp'` for whatever else is needed.
#
# Logs go to <repo root>/tmp/arsenal-logs/<label>.log (gitignored; overwritten
# per label), or $ARSENAL_LOG_DIR when set. Stdin is passed through to the
# command. stdout and stderr are merged in the log, in order.
#
# Exit: the command's own exit status; 2 on usage error.

set -uo pipefail

if [[ $# -lt 3 || "$2" != "--" ]]; then
    echo "Usage: quiet_run.sh <label> -- <command> [args...]" >&2
    exit 2
fi
label="$(printf '%s' "$1" | tr -c 'A-Za-z0-9._-' '_')"
shift 2

max="${ARSENAL_QUIET_MAX_LINES:-60}"
max_bytes="${ARSENAL_QUIET_MAX_BYTES:-8192}"
tail_n="${ARSENAL_QUIET_TAIL_LINES:-30}"

dir="${ARSENAL_LOG_DIR:-}"
if [[ -z "${dir}" ]]; then
    root="$(git rev-parse --show-toplevel 2>/dev/null || pwd)"
    dir="${root}/tmp/arsenal-logs"
fi
if ! mkdir -p "${dir}" 2>/dev/null; then
    dir="$(mktemp -d "${TMPDIR:-/tmp}/arsenal-logs.XXXXXX")"
fi
[[ -n "${ARSENAL_LOG_DIR:-}" || -f "${dir}/.gitignore" ]] || printf '*\n' > "${dir}/.gitignore" 2>/dev/null
log="${dir}/${label}.log"

rc=0
"$@" > "${log}" 2>&1 || rc=$?

n="$(wc -l < "${log}" | tr -d ' ')"
bytes="$(wc -c < "${log}" | tr -d ' ')"
# The byte cap matters as much as the line cap: one minified JSON line is one line.
if (( n <= max && bytes <= max_bytes )); then
    cat "${log}"
    exit "${rc}"
fi

echo "quiet_run: ${label} exit=${rc}, ${n} lines, ${bytes} bytes, full log: ${log}"
hits="$(grep -nEi '(^|[^a-z])(error|failed|failure|fail:|traceback|panic|exception|assert)' "${log}" | head -20)"
if [[ -n "${hits}" ]]; then
    echo "--- matches (first 20) ---"
    printf '%s\n' "${hits}" | cut -c1-300
fi
echo "--- last ${tail_n} lines ---"
tail -n "${tail_n}" "${log}" | cut -c1-300
exit "${rc}"
