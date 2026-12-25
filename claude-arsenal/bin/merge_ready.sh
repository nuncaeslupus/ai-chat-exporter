#!/usr/bin/env bash
# merge_ready.sh <pr> — is this PR mergeable under the host's merge policy?
#
# Every session that merges used to answer this by writing its own `gh ... --jq`:
# the same three questions, spelled five different ways, each with its own bugs.
# The bugs were not random. They were the same two every time, because both are
# the shortcut the shell makes easy:
#
#   * reading "no failing checks" as green, when what the repo produced was NO
#     CHECKS AT ALL — a runner outage merges the whole queue;
#   * reading a review's summary state, when the finding list is the open
#     threads and a bot happily reports "review completed" over three of them.
#
# So the fetch lives here, once, and the verdict lives in `pr_audit.py`, once.
# This script is the half that knows how to ask GitHub; that script is the half
# that knows what the answers mean, and it is the same evaluator the fleet-wide
# audit runs, so one PR and forty PRs cannot disagree.
#
# CHECKS ARE FETCHED FOR THE HEAD SHA, not for the PR. A check run that reported
# on the previous push is evidence about the previous push. The distinction is
# invisible in `gh pr checks`, which is why it kept being lost.
#
# ORDER: this is the last question, not the first. On a new head, the second
# reader goes first; the full gate (`fast_gate.sh --full`) starts only once that
# reader returns CLEAR on the exact head, and this runs after the gate passes.
# A full gate started beside the review is wasted whenever the review BLOCKs
# (references/orchestrator-tick.md § Review before the full gate).
#
# Stdout: the condition table, then the verdict. With `--body`, and only when
# the PR is ready, the merge commit body to carry.
#
# Exit: 0 ready to merge, 1 not ready (the table says what is missing),
#       2 error, 3 merge-policy is `never` — report it and let a human merge,
#       5 no scriptable GitHub channel; the calls to make are printed.

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# Git Bash: a native python.exe cannot open a `/c/...` path, and MSYS rewrites
# one it is handed into a wrong `C:\c\...`. Resolve to `C:/...` once, here, so
# every path built from SCRIPT_DIR below works for both shells. Identity elsewhere.
command -v cygpath >/dev/null 2>&1 && SCRIPT_DIR="$(cygpath -m "${SCRIPT_DIR}")"
# Boundary timing. Sourced, not run: it only defines functions, and does
# nothing at all under ARSENAL_METRICS=off. See bin/_timing.sh.
# shellcheck source=/dev/null
[[ -f "${SCRIPT_DIR}/_timing.sh" ]] && source "${SCRIPT_DIR}/_timing.sh"
CHANNEL="${SCRIPT_DIR}/github_channel.sh"
PR_AUDIT="${SCRIPT_DIR}/../scripts/pr_audit.py"

PR=""
WANT_BODY=0
WANT_JSON=0
for arg in "$@"; do
    case "${arg}" in
        --body) WANT_BODY=1 ;;
        --json) WANT_JSON=1 ;;
        -*) echo "usage: merge_ready.sh <pr> [--body] [--json]" >&2; exit 2 ;;
        *) PR="${arg}" ;;
    esac
done

_fail() { echo "error: $1" >&2; exit 2; }

[[ -n "${PR}" ]] || { echo "usage: merge_ready.sh <pr> [--body] [--json]" >&2; exit 2; }
[[ "${PR}" =~ ^[0-9]+$ ]] || _fail "pr must be a number, got '${PR}'"
[[ -f "${PR_AUDIT}" ]] || _fail "pr_audit.py not found at ${PR_AUDIT}"

# One call is one check of the gate, not the whole wait — the loop that polls
# this is what blocks, and the report divides by PR to show that.
timing=0
command -v arsenal_timing_begin >/dev/null 2>&1 && {
    arsenal_timing_begin merge-ready "pr-${PR}"
    timing=1
}
# The API responses below are written to a temporary directory; it goes on every
# exit, an interrupted one included, so private PR data is not left on disk.
inputs=""
_on_exit() {
    local rc=$?
    [[ -n "${inputs}" ]] && rm -rf "${inputs}"
    [[ ${timing} -eq 1 ]] && arsenal_timing_end "${rc}"
    return "${rc}"
}
trap _on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

slug="$(bash "${CHANNEL}" --slug)" || _fail "cannot determine owner/repo from the git remote"

api() {
    local out status
    out="$(bash "${CHANNEL}" --api GET "$1" 2>/dev/null)"
    status=$?
    case ${status} in
        0) printf '%s' "${out}" ;;
        5) return 5 ;;
        *) return 4 ;;
    esac
}

# Every list endpoint pages at 30 by default, and a matrix CI or a long review
# thread passes that: a failing run on page 2 read as `green`. Fetch each page at
# per_page=100 until one comes back short and print the merged result. A page that
# fails or is not JSON fails the whole read, so it lands as ABSENT, which blocks.
api_all() {
    local path="$1" sep="?" page=1 body rc pages=""
    [[ "${path}" == *\?* ]] && sep="&"
    while :; do
        body="$(api "${path}${sep}per_page=100&page=${page}")"
        rc=$?
        [[ ${rc} -eq 0 ]] || return "${rc}"
        pages+="${body}"$'\n'
        # exit 0: short page, last; 3: a full page, ask for the next; else not a list.
        printf '%s' "${body}" | python3 -c '
import json, sys
d = json.load(sys.stdin)
items = d.get("check_runs") if isinstance(d, dict) else d
sys.exit(3 if isinstance(items, list) and len(items) >= 100 else (0 if isinstance(items, list) else 4))'
        case $? in
            0) break ;;
            3) page=$((page + 1)); [[ ${page} -le 50 ]] || return 4 ;;
            *) return 4 ;;
        esac
    done
    printf '%s' "${pages}" | python3 -c '
import json, sys
dec, text, pos, merged, key = json.JSONDecoder(), sys.stdin.read(), 0, [], None
while True:
    while pos < len(text) and text[pos].isspace():
        pos += 1
    if pos >= len(text):
        break
    page, pos = dec.raw_decode(text, pos)
    if isinstance(page, dict):
        key = "check_runs"
        merged += page.get(key, [])
    else:
        merged += page
json.dump({key: merged} if key else merged, sys.stdout)'
}

pr_json="$(api "/repos/${slug}/pulls/${PR}")"
case $? in
    5)
        # Not an error and not a skip. The step still happens, by the model's
        # own GitHub tools; printing the exact calls is what keeps a surface
        # without `gh` from quietly merging on no evidence.
        cat <<MANUAL
manual: no scriptable GitHub channel here. Make these calls with your GitHub
tools, assemble one JSON array of the record below, and pipe it in:

  GET /repos/${slug}/pulls/${PR}
  GET /repos/${slug}/commits/<head-sha>/check-runs
  GET /repos/${slug}/commits/<head-sha>/statuses (newest per context: add to checks)
  GET /repos/${slug}/branches/<base-ref>         (protection.required_status_checks → required_checks)
  GET /repos/${slug}/pulls/${PR}/reviews
  GET /repos/${slug}/issues/${PR}/comments   (reviewer markers)
  GET /repos/${slug}/pulls/${PR}/commits     (Claude-Session trailers)
  GET /repos/${slug}/pulls/${PR}/files       (risk tier, when review.preset is set)
  (thread resolution is GraphQL-only; omit \`threads\` if you cannot read it)

  [{"number": ${PR}, "title": …, "draft": …, "mergeable": …,
    "mergeable_state": …, "created_at": …,
    "head": {"sha": …, "ref": …, "repo": "owner/name" | null},
    "base": {"repo": "owner/name"}, "user": {"login": …, "type": …},
    "author_association": …,
    "checks": [{"name": …, "status": …, "conclusion": …, "head_sha": …}],
    "required_checks": [<context name>, …],
    "reviews": [{"state": …, "commit_id": …, "author_association": …,
                 "user": {"login": …, "type": …}}],
    "files": [{"filename": …, "additions": …, "deletions": …}],
    "comments": [{"id": …, "body": …, "author_association": …,
                  "user": {"login": …, "type": …}}],
    "commits": [{"message": …}],
    "threads": [{"id": …, "resolved": …}]}]

  python3 claude-arsenal/scripts/pr_audit.py --pr ${PR} --require-ready --prs -
MANUAL
        exit 5
        ;;
    4) _fail "cannot read PR ${PR} from ${slug}" ;;
esac

# GitHub computes mergeability lazily: the first read after a push is often
# `unknown`. Ask once more before reporting it; pr_audit blocks a PR still unknown.
_merge_state() { printf '%s' "$1" | python3 -c \
    'import json,sys;print(json.load(sys.stdin).get("mergeable_state") or "")' 2>/dev/null; }
if [[ "$(_merge_state "${pr_json}")" == "unknown" ]]; then
    sleep "${MERGE_READY_RETRY_SLEEP:-3}"
    pr_json="$(api "/repos/${slug}/pulls/${PR}")" || _fail "cannot read PR ${PR} from ${slug}"
fi

head_sha="$(printf '%s' "${pr_json}" | python3 -c \
    'import json,sys;print((json.load(sys.stdin).get("head") or {}).get("sha") or "")')"
[[ -n "${head_sha}" ]] || _fail "PR ${PR} has no head sha"

checks_json="$(api_all "/repos/${slug}/commits/${head_sha}/check-runs")" || checks_json=""
# Commit statuses are CI too (#762): an external CI reports only there. The
# combined status is one call. The base branch's required checks, where GitHub
# shows them to this token, make a check that has not registered yet count as
# pending instead of letting the checks that did report read green.
# The list endpoint, paged; newest first, so the first per context is current.
# A failed read is not "no statuses": it lands as a pending check below.
statuses_json="$(api_all "/repos/${slug}/commits/${head_sha}/statuses")" || statuses_json="UNREAD"
base_ref="$(printf '%s' "${pr_json}" | python3 -c \
    'import json,sys;print((json.load(sys.stdin).get("base") or {}).get("ref") or "")')"
branch_json=""
rules_json=""
if [[ -n "${base_ref}" ]]; then
    enc_ref="$(python3 -c 'import sys,urllib.parse as u;print(u.quote(sys.argv[1],safe=""))' "${base_ref}")"
    branch_json="$(api "/repos/${slug}/branches/${enc_ref}")" || branch_json=""
    rules_json="$(api_all "/repos/${slug}/rules/branches/${enc_ref}")" || rules_json=""
fi
reviews_json="$(api_all "/repos/${slug}/pulls/${PR}/reviews")" || reviews_json=""
# The second reader that cannot leave a GitHub review — it posts with the PR
# author's credential — leaves a marker comment instead, and the commits'
# Claude-Session trailers are what `reviewer-identity = "distinct-session"`
# compares its session against. A failed fetch leaves the key ABSENT, which
# pr_audit reads as "could not be read" and never as "nothing there".
comments_json="$(api_all "/repos/${slug}/issues/${PR}/comments")" || comments_json=""
commits_json="$(api_all "/repos/${slug}/pulls/${PR}/commits")" || commits_json=""
# The risk tier reads the changed files; an absent list classifies as high.
files_json="$(api_all "/repos/${slug}/pulls/${PR}/files")" || files_json=""

# Thread resolution is not in the REST API at all, so it is fetched only where
# GraphQL is reachable. Where it is not, `threads` is ABSENT rather than empty and
# pr_audit reports that it could not be read instead of counting zero open
# threads — an empty list is an answer, a missing one is not. Where GraphQL IS
# reachable and the query fails (rate limit, a token without the scope), that is
# not "no channel": reading it as absent would clear a PR with unresolved
# threads, so it stops here.
threads_json=""
if [[ "$(bash "${CHANNEL}" --detect 2>/dev/null)" == "gh" ]]; then
    threads_raw="$(gh api graphql --paginate -f query='
      query($owner:String!,$name:String!,$pr:Int!,$endCursor:String){
        repository(owner:$owner,name:$name){
          pullRequest(number:$pr){
            reviewThreads(first:100,after:$endCursor){
              pageInfo{hasNextPage endCursor}
              nodes{id isResolved}}}}}' \
      -F owner="${slug%%/*}" -F name="${slug##*/}" -F pr="${PR}" \
      --jq '.data.repository.pullRequest.reviewThreads.nodes[]
            | {id: .id, resolved: .isResolved}' 2>/dev/null)" \
        || _fail "cannot read review threads for PR ${PR}; refusing to read them as none"
    threads_json="$(printf '%s' "${threads_raw}" | python3 -c '
import json, sys
dec, text, pos, out = json.JSONDecoder(), sys.stdin.read(), 0, []
while True:
    while pos < len(text) and text[pos].isspace():
        pos += 1
    if pos >= len(text):
        break
    item, pos = dec.raw_decode(text, pos)
    out.append(item)
json.dump(out, sys.stdout)')" \
        || _fail "cannot parse review threads for PR ${PR}; refusing to read them as none"
fi

# The responses go to Python as files: one environment string is capped at
# 128 KiB, and a PR's review-bot comments alone can pass that.
inputs="$(mktemp -d)" || _fail "cannot create a temporary directory"
command -v cygpath >/dev/null 2>&1 && inputs="$(cygpath -m "${inputs}")"
# A short write (a full disk) would read as an absent response, which can pass a
# PR whose missing comment blocks it: every write must succeed.
{ printf '%s' "${pr_json}" > "${inputs}/PR_JSON" &&
  printf '%s' "${checks_json}" > "${inputs}/CHECKS_JSON" &&
  printf '%s' "${statuses_json}" > "${inputs}/STATUSES_JSON" &&
  printf '%s' "${branch_json}" > "${inputs}/BRANCH_JSON" &&
  printf '%s' "${rules_json}" > "${inputs}/RULES_JSON" &&
  printf '%s' "${reviews_json}" > "${inputs}/REVIEWS_JSON" &&
  printf '%s' "${threads_json}" > "${inputs}/THREADS_JSON" &&
  printf '%s' "${comments_json}" > "${inputs}/COMMENTS_JSON" &&
  printf '%s' "${commits_json}" > "${inputs}/COMMITS_JSON" &&
  printf '%s' "${files_json}" > "${inputs}/FILES_JSON"; } ||
    _fail "cannot write the PR responses to ${inputs}"

payload="$(INPUTS="${inputs}" python3 - <<'PY'
import json, os, sys

def read(name):
    with open(os.path.join(os.environ["INPUTS"], name), encoding="utf-8") as f:
        return f.read()

def load(name, default):
    raw = read(name)
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return default

pr = load("PR_JSON", {})
checks = load("CHECKS_JSON", {})
reviews = load("REVIEWS_JSON", [])
threads_raw = read("THREADS_JSON")

runs = checks.get("check_runs", []) if isinstance(checks, dict) else []
record = {
    "number": pr.get("number"),
    "title": pr.get("title") or "",
    "draft": bool(pr.get("draft")),
    "mergeable": pr.get("mergeable"),
    "mergeable_state": pr.get("mergeable_state"),
    "changed_files": pr.get("changed_files"),
    "created_at": pr.get("created_at"),
    "updated_at": pr.get("updated_at"),
    "head": {"sha": (pr.get("head") or {}).get("sha"), "ref": (pr.get("head") or {}).get("ref")},
    "base": {"repo": ((pr.get("base") or {}).get("repo") or {}).get("full_name")},
    "user": {"login": (pr.get("user") or {}).get("login"),
             "type": (pr.get("user") or {}).get("type")},
    "author_association": pr.get("author_association"),
    "checks": [
        {"name": r.get("name"), "status": r.get("status"),
         "conclusion": r.get("conclusion"), "head_sha": r.get("head_sha")}
        for r in runs if isinstance(r, dict)
    ],
    "reviews": [
        {"state": r.get("state"), "commit_id": r.get("commit_id"),
         "submitted_at": r.get("submitted_at"),
         "author_association": r.get("author_association"),
         "user": {"login": (r.get("user") or {}).get("login"),
                  "type": (r.get("user") or {}).get("type")}}
        for r in (reviews if isinstance(reviews, list) else []) if isinstance(r, dict)
    ],
}
comments = load("COMMENTS_JSON", None)
if isinstance(comments, list):
    record["comments"] = [
        {"id": c.get("id"), "body": c.get("body") or "",
         "author_association": c.get("author_association"),
         "user": {"login": (c.get("user") or {}).get("login"),
                  "type": (c.get("user") or {}).get("type")}}
        for c in comments if isinstance(c, dict)
    ]
files = load("FILES_JSON", None)
if isinstance(files, list):
    record["files"] = [
        {"filename": f.get("filename"), "additions": f.get("additions") or 0,
         "deletions": f.get("deletions") or 0}
        for f in files if isinstance(f, dict)
    ]
commits = load("COMMITS_JSON", None)
if isinstance(commits, list):
    record["commits"] = [
        {"message": (c.get("commit") or {}).get("message") or ""}
        for c in commits if isinstance(c, dict)
    ]
GATE_CONTEXT = "arsenal/merge-ready"
statuses = load("STATUSES_JSON", None)
head_sha = (pr.get("head") or {}).get("sha")
if not isinstance(statuses, list):
    # Unread is not empty: a failing external CI could hide behind it.
    record["checks"].append({"name": "commit statuses (unreadable)", "status": "queued",
                             "conclusion": None, "head_sha": head_sha})
else:
    # The merge gate status is this same verdict, posted by
    # arsenal-merge-gate.yml (#773): counting it would make the verdict wait on itself.
    seen = {GATE_CONTEXT}
    for st in statuses:  # newest first: the first per context is current
        if not isinstance(st, dict) or st.get("context") in seen:
            continue
        seen.add(st.get("context"))
        state = st.get("state")
        record["checks"].append({
            "name": st.get("context"),
            "status": "in_progress" if state == "pending" else "completed",
            "conclusion": None if state == "pending" else ("success" if state == "success" else "failure"),
            "head_sha": head_sha,
        })
required = set()
branch = load("BRANCH_JSON", {})
rsc = ((branch.get("protection") or {}).get("required_status_checks") or {}) if isinstance(branch, dict) else {}
required.update(str(c) for c in rsc.get("contexts") or [] if c)
required.update(str(c.get("context")) for c in rsc.get("checks") or [] if isinstance(c, dict) and c.get("context"))
rules = load("RULES_JSON", [])
for rule in rules if isinstance(rules, list) else []:
    if isinstance(rule, dict) and rule.get("type") == "required_status_checks":
        for c in ((rule.get("parameters") or {}).get("required_status_checks") or []):
            if isinstance(c, dict) and c.get("context"):
                required.add(str(c["context"]))
required.discard(GATE_CONTEXT)
if required:
    record["required_checks"] = sorted(required)
# Only set `threads` when it was actually read. See the note above.
if threads_raw:
    try:
        record["threads"] = json.loads(threads_raw)
    except json.JSONDecodeError:
        pass
# GitHub sends `head.repo` as null once a fork is deleted; pass the null on, as
# pr_audit.py reads it as a fork. A key that was never sent stays absent.
raw_head = pr.get("head") if isinstance(pr.get("head"), dict) else {}
if "repo" in raw_head:
    record["head"]["repo"] = (raw_head["repo"] or {}).get("full_name")
json.dump([record], sys.stdout)
PY
)" || _fail "cannot assemble the PR record"

audit_args=(--pr "${PR}" --require-ready --prs -)
[[ ${WANT_JSON} -eq 1 ]] && audit_args+=(--json)

printf '%s' "${payload}" | python3 "${PR_AUDIT}" "${audit_args[@]}"
verdict=$?

if [[ ${verdict} -eq 0 && ${WANT_BODY} -eq 1 ]]; then
    policy="$(python3 "${SCRIPT_DIR}/../scripts/arsenal_config.py" --get merge-policy 2>/dev/null \
        || echo after-ci)"
    cat <<BODY

--- merge commit body ---
Merged under merge-policy \`${policy}\`.

Head: ${head_sha}
Conditions checked against that head by claude-arsenal/bin/merge_ready.sh.
BODY
    # Risk-tier provenance (review.preset): who reviewed and approved which sha.
    # Empty when no preset is set, so the body is unchanged for those hosts.
    trailers="$(printf '%s' "${payload}" \
        | python3 "${PR_AUDIT}" --pr "${PR}" --prs - --json 2>/dev/null \
        | python3 -c 'import json,sys
for line in json.load(sys.stdin)["prs"][0].get("provenance", []): print(line)' 2>/dev/null)"
    [[ -n "${trailers}" ]] && printf '\n%s\n' "${trailers}"
fi

exit ${verdict}
