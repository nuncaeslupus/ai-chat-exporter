#!/usr/bin/env bash
# skill_rubric.sh — run skill-workshop's validator on the skills a change touches.
#
# Reads changed paths (one per line) on stdin, as fast_gate.sh's
# ARSENAL_CHANGED_FILES. Every skill folder they fall in — `.claude/skills/<name>/`,
# `plugins/<plugin>/skills/<name>/` or the host's own `skills/<name>/` — that the host wrote itself (no
# `.arsenal-vendored` marker) is validated with the vendored
# `.claude/skills/skill-workshop/scripts/validate.py`.
#
# Why: the skill-edit hook only makes a session LOAD the rubric. Nothing ran it,
# so a host's skills shipped having passed no check at all. fast_gate.sh calls
# this on every gate run, so the preflight and the pre-PR gate both enforce it.
#
# Skipped when `skill-authoring = "off"`. evals.* findings (the marketplace's own
# loading-verification harness) are advisory for host skills.
#
# Exit: 0 when every touched skill passes, none was touched, or skill-workshop is
#       not vendored (said on stderr); 1 when one fails, or when PyYAML is missing.

set -uo pipefail

root="$(git rev-parse --show-toplevel 2>/dev/null)" || { echo "skill_rubric: not in a git repo" >&2; exit 1; }
cd "${root}" || exit 1

[[ "$(python3 claude-arsenal/scripts/arsenal_config.py --get skill-authoring 2>/dev/null)" == off ]] && exit 0

# No merge-base (a shallow clone): fast_gate exports an empty ARSENAL_GATE_BASE and
# means "check everything", so every host skill is in scope, not none.
if [[ -n "${ARSENAL_GATE_BASE+x}" && -z "${ARSENAL_GATE_BASE}" ]]; then
    input="$(ls -d .claude/skills/*/SKILL.md plugins/*/skills/*/SKILL.md skills/*/SKILL.md 2>/dev/null)"
else
    input="$(cat)"
fi
skills="$(printf '%s\n' "${input}" | sed -n -e 's#^\(\.claude/skills/[^/]*\)/.*#\1#p' -e 's#^\(plugins/[^/]*/skills/[^/]*\)/.*#\1#p' \
    -e 's#^\(skills/[^/]*\)/.*#\1#p' | sort -u)"
todo=()
while IFS= read -r d; do
    [[ -n "${d}" && -f "${d}/SKILL.md" && ! -f "${d}/.arsenal-vendored" ]] && todo+=("${d}")
done <<<"${skills}"
(( ${#todo[@]} )) || exit 0

validator=""
for v in .claude/skills/skill-workshop/scripts/validate.py \
         plugins/skill-workshop/skills/skill-workshop/scripts/validate.py; do
    [[ -f "${v}" ]] && { validator="${v}"; break; }
done
if [[ -z "${validator}" ]]; then
    echo "skill_rubric: ${#todo[@]} skill(s) changed but skill-workshop is not vendored — rubric NOT run; set skill-authoring = \"on\" in arsenal/config.toml and re-run init from the plugin" >&2
    exit 0
fi
if command -v uv >/dev/null 2>&1; then
    run=(uv run --quiet --no-project --with pyyaml python3 "${validator}")
elif python3 -c 'import yaml' 2>/dev/null; then
    run=(python3 "${validator}")
else
    echo "skill_rubric: validate.py needs PyYAML — install uv or pyyaml; ${#todo[@]} skill(s) left unchecked" >&2
    exit 1
fi

rc=0
for d in "${todo[@]}"; do
    # evals.* (loading_verification.json, canary) is the marketplace's own test
    # harness, not a quality rule a host skill must meet: reported, never failing.
    out="$("${run[@]}" "${d}" --json 2>&1)"
    verdict="$(python3 -c '
import json, sys
try:
    issues = json.loads(sys.argv[1])["issues"]
except (ValueError, KeyError, TypeError):
    print("ERROR"); print(sys.argv[1][-2000:]); sys.exit()
fails = [i for i in issues if i["severity"] == "fail" and not i["check"].startswith("evals.")]
print("FAIL" if fails else "OK")
for i in issues:
    soft = " (advisory)" if i["check"].startswith("evals.") else ""
    sev, chk, msg = i["severity"], i["check"], i["message"]
    print(f"{sev} {chk}: {msg}{soft}")
' "${out}")"
    if [[ "${verdict%%$'\n'*}" == OK ]]; then
        echo "skill_rubric: ${d} passed"
    else
        rc=1
        echo "skill_rubric: ${d} FAILED — fix it with the skill-workshop skill:" >&2
    fi
    tail -n +2 <<<"${verdict}" | head -n 25 | sed 's/^/  /' >&2
done
exit "${rc}"
