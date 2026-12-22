#!/usr/bin/env bash
# PostToolUse hook on Write / Edit / MultiEdit, and (as `reader_hook.sh bash`)
# on Bash, both registered by /init.
#
# When the edited file is a spec or plan — whichever skill wrote it — tells the
# session its annotatable reader is now stale and how to regenerate it. The
# match itself lives in reader_check.py, shared with the `branch` gate so the
# two can never disagree about what counts as a spec or plan. A notes export
# written, or copied by a shell command, with no reviewed copy is told to be
# baked now.
#
# Cheap by construction: a payload that does not even mention "spec", "plan" or
# "-notes" (on Bash, "-notes" alone) exits here in pure bash, and every other one costs one python3 call.
# Never blocks: always exits 0, and a missing python3 or script degrades to
# silence rather than a failed tool call.

payload="$(cat)"
case "${1:-}:$payload" in
  *-notes*) ;;
  bash:*) exit 0 ;;
  *spec*|*plan*) ;;
  *) exit 0 ;;
esac
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v cygpath >/dev/null 2>&1 && here="$(cygpath -m "${here}")"
printf '%s' "$payload" | python3 "${here}/../scripts/reader_check.py" hook 2>/dev/null || true
exit 0
