#!/usr/bin/env bash
# mark_claim.sh claim|release <task-id> [<issue>] — mark a task's issue as held or free.
#
# The claim ref decides who holds a task; the issue shows it. The board reads
# `arsenal:claimed` and the assignee as "claimed", and a sandboxed session cannot
# delete its claim ref, so the label is also the only way to hand a task back
# before the daily sweep. Sessions used to do this by hand from prose (#774);
# this script does it, so the step costs no context and cannot be half-done.
#
#   claim    add `arsenal:claimed`, assign the token's user, comment the session id
#   release  remove `arsenal:claimed` and every assignee
#
# The issue defaults to the task's handle in the session's saved issue list
# (ARSENAL_ISSUES_JSON, as session_start.sh writes it). No scriptable GitHub
# channel: the calls are printed for the session's own GitHub tools.
#
# Exit: 0 done (or nothing to mark: no handle yet), 2 error, 5 calls printed.
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v cygpath >/dev/null 2>&1 && SCRIPT_DIR="$(cygpath -m "${SCRIPT_DIR}")"
CHANNEL="${SCRIPT_DIR}/github_channel.sh"
LABEL="arsenal:claimed"

ACTION="${1:-}"; TASK_ID="${2:-}"; ISSUE="${3:-}"
[[ "${ACTION}" == "claim" || "${ACTION}" == "release" ]] && [[ -n "${TASK_ID}" ]] \
    || { echo "usage: mark_claim.sh claim|release <task-id> [<issue>]" >&2; exit 2; }

if [[ -z "${ISSUE}" ]]; then
    common="$(git rev-parse --git-common-dir 2>/dev/null)"
    saved="${ARSENAL_ISSUES_JSON:-${common:-/nonexistent}/arsenal-session/arsenal-issues.json}"
    if [[ -s "${saved}" ]]; then
        ISSUE="$(python3 "${SCRIPT_DIR}/../scripts/issue_for_task.py" --task "${TASK_ID}" \
            --issues "${saved}" 2>/dev/null)" || ISSUE=""
    fi
    if [[ -z "${ISSUE}" ]]; then
        echo "mark_claim: no issue handle for ${TASK_ID} yet; nothing to mark"
        exit 0
    fi
fi
[[ "${ISSUE}" =~ ^[0-9]+$ ]] || { echo "error: issue must be a number, got '${ISSUE}'" >&2; exit 2; }

slug="$(bash "${CHANNEL}" --slug)" || { echo "error: cannot determine owner/repo" >&2; exit 2; }
base="/repos/${slug}/issues/${ISSUE}"
session="${CLAUDE_CODE_REMOTE_SESSION_ID:-${CLAUDE_CODE_SESSION_ID:-unknown}}"
json() { python3 -c 'import json,sys; print(json.dumps(json.loads(sys.argv[1])))' "$1"; }

calls=()
if [[ "${ACTION}" == "claim" ]]; then
    login="$(bash "${CHANNEL}" --api GET /user 2>/dev/null \
        | python3 -c 'import json,sys; print(json.load(sys.stdin).get("login",""))' 2>/dev/null)"
    calls+=("POST ${base}/labels $(json "{\"labels\": [\"${LABEL}\"]}")")
    [[ -n "${login}" ]] && calls+=("POST ${base}/assignees $(json "{\"assignees\": [\"${login}\"]}")")
    calls+=("POST ${base}/comments $(python3 -c 'import json,sys; print(json.dumps({"body": f"Claimed by session `{sys.argv[1]}`."}))' "${session}")")
else
    assignees="$(bash "${CHANNEL}" --api GET "${base}" 2>/dev/null \
        | python3 -c 'import json,sys; print(json.dumps({"assignees":[a["login"] for a in json.load(sys.stdin).get("assignees") or []]}))' 2>/dev/null)"
    calls+=("DELETE ${base}/labels/$(python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1], safe=""))' "${LABEL}")")
    [[ -n "${assignees}" && "${assignees}" != '{"assignees": []}' ]] \
        && calls+=("DELETE ${base}/assignees ${assignees}")
fi

manual=0
for call in "${calls[@]}"; do
    read -r method path body <<<"${call}"
    bash "${CHANNEL}" --api "${method}" "${path}" ${body:+"${body}"} >/dev/null 2>&1
    rc=$?
    case ${rc} in
        0) ;;
        5) echo "manual ${call}"; manual=1 ;;
        # Removing a label the issue does not carry is 404: already free.
        4) [[ "${method}" == "DELETE" ]] || { echo "error: ${call} failed" >&2; exit 2; } ;;
        *) echo "error: ${call} failed (exit ${rc})" >&2; exit 2 ;;
    esac
done
if [[ ${manual} -eq 1 ]]; then
    echo "mark_claim: make the calls above with your built-in GitHub tools" >&2
    exit 5
fi
echo "mark_claim: ${ACTION} #${ISSUE} (${TASK_ID})"
