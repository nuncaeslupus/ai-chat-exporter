#!/usr/bin/env bash
# check_update.sh — update claude-arsenal to the newest release tag.
#
# ONE INSTALL MODE (#776). The bundle in claude-arsenal/ and the skills in
# .claude/skills/ are written by init.py from a release, never merged in. So an
# update is: shallow-clone the newest `v*` tag of upstream into a temp dir, run
# that release's init.py against this repo, and commit what it changed. The same
# route works locally, in cloud sessions and in CI, and needs no git remote, no
# subtree and no plugin. Before #776 three installs (plugin, clone, subtree) each
# had their own update path, and this script mostly explained which one a repo had.
#
# Upstream URL, first that answers: ARSENAL_UPSTREAM_URL, the `arsenal` remote
# (ARSENAL_REMOTE), the `# source:` line init.py writes into the manifest, the
# public marketplace.
#
# NO SILENT "ALREADY CURRENT". Every path that declines to update says why:
#   - upstream unreachable  → say so.
#   - newest tag > installed → update (or, with --check-only, say so).
#   - newest tag <= installed but upstream's default branch ships a newer
#     .bundle-version → report the untagged release. Tags are the release gate,
#     so it is never installed, but the reader is told it exists.
#   - genuinely current      → say so.
# NEVER DOWNGRADES: versions compare numerically; only a strictly newer tag updates.
#
# A repo that once vendored upstream as a git subtree is told, until it is done,
# that the subtree's own files are no longer read and how to remove them.
#
# `ARSENAL_UPSTREAM_CHECK=0` turns the network check off (as it does for init.py).
# Exit: 0 always — failures are printed as warnings and never abort a session.
# `--check-only` reports and changes nothing.
set -euo pipefail

CHECK_ONLY=0
for arg in "$@"; do
    case "${arg}" in
        --check-only) CHECK_ONLY=1 ;;
        *) echo "check_update.sh: unknown argument '${arg}'" >&2; exit 0 ;;
    esac
done

BUNDLE_DIR="claude-arsenal"
VERSION_FILE="${BUNDLE_DIR}/.bundle-version"
DEFAULT_URL="https://github.com/nuncaeslupus/claude-arsenal.git"
UPSTREAM_VERSION_PATH="plugins/core/skills/init/assets/.bundle-version"
UPSTREAM_CHANGELOG_PATH="plugins/core/skills/init/assets/CHANGELOG.md"
INIT_PATH="plugins/core/skills/init/scripts/init.py"

_warn() { echo "check_update.sh: $*" >&2; }

_semver_gt() {
    python3 -c "
import sys
def parse(v):
    return tuple(int(x) for x in v.split('.'))
try:
    sys.exit(0 if parse(sys.argv[1]) > parse(sys.argv[2]) else 1)
except (ValueError, IndexError):
    sys.exit(1)
" "$1" "$2" 2>/dev/null
}

_upstream_url() {
    local url="${ARSENAL_UPSTREAM_URL:-}"
    [[ -n "${url}" ]] || url="$(git remote get-url "${ARSENAL_REMOTE:-arsenal}" 2>/dev/null || true)"
    [[ -n "${url}" ]] || url="$(sed -n 's/^# source: //p' "${BUNDLE_DIR}/.arsenal-manifest" 2>/dev/null | head -1 || true)"
    printf '%s' "${url:-${DEFAULT_URL}}"
}
URL="$(_upstream_url)"
# What is printed: a token in `https://user:token@host` stays out of session logs.
SHOWN_URL="$(printf '%s' "${URL}" | sed -E 's#^([a-z+]+://)[^/@]*@#\1#')"
# Session start runs this every time: never stop to ask for a password or host key.
export GIT_TERMINAL_PROMPT=0
export GIT_SSH_COMMAND="${GIT_SSH_COMMAND:-ssh -o BatchMode=yes}"

# Print one file of upstream at `ref`, or nothing. A bare temp repo fetched at
# depth 1, so it costs one ref's tree, not the history.
_show_upstream_file() {
    local ref="$1" path="$2" tmpdir content=""
    tmpdir="$(mktemp -d 2>/dev/null || true)"
    [[ -n "${tmpdir}" ]] || return 0
    if git init -q --bare "${tmpdir}" 2>/dev/null \
        && git -C "${tmpdir}" fetch -q --depth=1 "${URL}" "${ref}" 2>/dev/null; then
        content="$(git -C "${tmpdir}" show "FETCH_HEAD:${path}" 2>/dev/null || true)"
    fi
    rm -rf "${tmpdir}" 2>/dev/null || true
    printf '%s' "${content}"
}

# The CHANGELOG entries in (installed, latest], newest first, at most five.
_print_changelog_since() {
    local installed="$1" latest="$2" text
    text="$(_show_upstream_file "refs/tags/v${latest}" "${UPSTREAM_CHANGELOG_PATH}")"
    [[ -n "${text}" ]] || return 0
    printf '%s' "${text}" | python3 -c "
import re, sys
def parse(v):
    return tuple(int(x) for x in v.split('.'))
installed, latest = parse(sys.argv[1]), parse(sys.argv[2])
parts = re.split(r'(?m)^## \[(\d+\.\d+\.\d+)\][^\n]*\n', sys.stdin.read())
entries = []
for i in range(1, len(parts), 2):
    try:
        v = parse(parts[i])
    except ValueError:
        continue
    if installed < v <= latest:
        body = parts[i + 1].strip() if i + 1 < len(parts) else ''
        if body:
            entries.append((v, parts[i], body))
entries.sort(reverse=True)
shown, rest = entries[:5], entries[5:]
for _, ver, body in shown:
    print()
    print(f'  --- new in {ver} ---')
    for line in body.splitlines():
        print(f'  {line}')
if rest:
    print()
    print(f'  … {len(rest)} older entries (back to {rest[-1][1]}) — see CHANGELOG.md at v{sys.argv[2]}')
" "${installed}" "${latest}" 2>/dev/null || true
}

# Upstream's default branch ships a newer version than any tag: say so, never install it.
_report_untagged_upstream() {
    local installed="$1" latest="$2" head_sha tag_sha branch_version
    head_sha="$(git ls-remote "${URL}" HEAD 2>/dev/null | awk 'NR==1{print $1}' || true)"
    [[ -n "${head_sha}" ]] || return 0
    if [[ -n "${latest}" ]]; then
        tag_sha="$(git ls-remote "${URL}" "refs/tags/v${latest}^{}" 2>/dev/null | awk 'NR==1{print $1}')"
        [[ -z "${tag_sha}" ]] && tag_sha="$(git ls-remote "${URL}" "refs/tags/v${latest}" 2>/dev/null | awk 'NR==1{print $1}')"
        [[ "${head_sha}" == "${tag_sha}" ]] && return 0
    fi
    branch_version="$(_show_upstream_file "HEAD" "${UPSTREAM_VERSION_PATH}" | tr -d '[:space:]')"
    [[ -n "${branch_version}" ]] || return 0
    _semver_gt "${branch_version}" "${installed}" || return 0
    _warn "UNTAGGED UPSTREAM RELEASE — installed v${installed}, newest tag is v${latest:-none}, but upstream's default branch already ships v${branch_version}."
    _warn "  Fix upstream by tagging that commit (\`make tag\` on main in the marketplace repo), then re-run this check."
}

# A whole-repo subtree of upstream vendored before #776 (the layout that set
# ARSENAL_BUNDLE_DIR apart from the prefix). Nothing reads it any more. A subtree
# AT claude-arsenal/ held the bundle itself, which init.py now maintains, so it
# needs nothing. Every subtree in the history is checked, not only the newest.
_report_leftover_subtree() {
    local dir
    git log --basic-regexp --grep='^git-subtree-dir: ' --format=%B 2>/dev/null \
        | sed -n 's/^git-subtree-dir: //p' | sed 's:/*$::' | sort -u \
        | while IFS= read -r dir; do
            [[ -n "${dir}" && "${dir}" != "${BUNDLE_DIR}" ]] || continue
            [[ -f "${dir}/.claude-plugin/marketplace.json" && -f "${dir}/${INIT_PATH}" ]] || continue
            _warn "LEFTOVER SUBTREE — ${dir}/ is a subtree of the claude-arsenal repo that nothing reads any more: updates now come from release tags through init.py. Remove it once: git rm -r -q ${dir}"
        done || true
}

_report_leftover_subtree

installed="$(tr -d '[:space:]' < "${VERSION_FILE}" 2>/dev/null || echo "0.0.0")"

if [[ "${ARSENAL_UPSTREAM_CHECK:-1}" == "0" ]]; then
    echo "claude-arsenal: v${installed} — update check off (ARSENAL_UPSTREAM_CHECK=0); upstream is ${SHOWN_URL}."
    exit 0
fi

latest="$(git ls-remote --tags "${URL}" 'refs/tags/v*' 2>/dev/null \
    | awk '{print $2}' | grep -v '\^{}' | sed 's|refs/tags/v||' \
    | python3 -c "
import sys
vs = []
for l in sys.stdin:
    try:
        vs.append((tuple(int(x) for x in l.strip().split('.')), l.strip()))
    except ValueError:
        pass
if vs:
    print(max(vs)[1])
" 2>/dev/null || true)"

if [[ -z "${latest}" ]]; then
    _warn "could not read version tags from ${SHOWN_URL} (offline, or no tags yet) — installed v${installed}, nothing compared."
    _report_untagged_upstream "${installed}" ""
    exit 0
fi

if ! _semver_gt "${latest}" "${installed}"; then
    if [[ "${installed}" == "${latest}" ]]; then
        echo "claude-arsenal: v${installed} — current with the newest tag."
    else
        _warn "installed v${installed} is AHEAD of the newest tag (v${latest}) — not downgrading."
    fi
    _report_untagged_upstream "${installed}" "${latest}"
    exit 0
fi

_manual_hint="git clone --depth 1 --branch v${latest} ${SHOWN_URL} /tmp/arsenal-v${latest} && python3 /tmp/arsenal-v${latest}/${INIT_PATH} --repo-path ."

if [[ ${CHECK_ONLY} -eq 1 ]]; then
    echo "claude-arsenal: installed=v${installed}, latest=v${latest} — UPDATE AVAILABLE"
    echo "  run claude-arsenal/bin/check_update.sh, or: ${_manual_hint}"
    _print_changelog_since "${installed}" "${latest}"
    exit 0
fi

echo "claude-arsenal: installed=v${installed}, latest=v${latest} — updating…"
_print_changelog_since "${installed}" "${latest}"

# The update ends in a commit, so it needs a tree with no tracked changes to make
# that commit only of what init.py wrote.
if ! git diff --quiet 2>/dev/null || ! git diff --cached --quiet 2>/dev/null; then
    _warn "working tree has uncommitted changes; skipping the update (run manually: ${_manual_hint})"
    exit 0
fi

tmp="$(mktemp -d)"
trap 'rm -rf "${tmp}"' EXIT
OWNED_TREES=".claude/skills ${BUNDLE_DIR} .github/workflows"
# shellcheck disable=SC2086  # OWNED_TREES is a fixed list of plain paths
git -c core.quotePath=false ls-files --others --exclude-standard -- ${OWNED_TREES} 2>/dev/null \
    | sort > "${tmp}/before" || true
if ! git -c advice.detachedHead=false clone -q --depth 1 --branch "v${latest}" "${URL}" "${tmp}/src" 2>&1; then
    _warn "could not fetch v${latest} from ${SHOWN_URL}; run manually: ${_manual_hint}"
    exit 0
fi
if ! python3 "${tmp}/src/${INIT_PATH}" --repo-path . --silent; then
    _warn "v${latest}'s init.py failed; nothing committed. Run it by hand to see why: ${_manual_hint}"
    exit 0
fi

now_installed="$(tr -d '[:space:]' < "${VERSION_FILE}" 2>/dev/null || echo "0.0.0")"
if [[ "${now_installed}" != "${latest}" ]]; then
    _warn "v${latest}'s init.py ran but ${VERSION_FILE} reads ${now_installed}; nothing committed. Run it by hand to see why: ${_manual_hint}"
    exit 0
fi

# What init.py owns: tracked files it changed, plus files it created under the
# trees it vendors. A file that was already untracked there before the run is
# someone's draft, not ours, and stays out of the commit.
git add -u
# shellcheck disable=SC2086
git -c core.quotePath=false ls-files --others --exclude-standard -- ${OWNED_TREES} 2>/dev/null \
    | sort > "${tmp}/after" || true
while IFS= read -r f; do
    if [[ -n "${f}" ]]; then git add -- "${f}"; fi
done < <(comm -13 "${tmp}/before" "${tmp}/after")
if git diff --cached --quiet; then
    echo "claude-arsenal: updated to v${latest} (nothing to commit)"
elif git commit -q -m "chore: update claude-arsenal to v${latest}"; then
    echo "claude-arsenal: updated to v${latest}"
else
    _warn "updated to v${latest} but the commit failed; the changes are staged."
fi
