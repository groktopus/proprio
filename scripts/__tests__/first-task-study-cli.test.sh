#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
study_tmp="$(mktemp -d)"
trap 'rm -rf "$study_tmp"' EXIT

unknown_report="$study_tmp/unknown-key.json"
unknown_stderr="$study_tmp/unknown-key.stderr"
printf '%s\n' '{"privateSentinel":"PRIVATE_UNKNOWN_KEY_SENTINEL"}' > "$unknown_report"
if node "$repo_root/scripts/first-task-study-reports.mjs" validate "$unknown_report" 2> "$unknown_stderr"; then
  echo 'expected validation to reject an unknown field' >&2
  exit 1
fi
if grep -F 'PRIVATE_UNKNOWN_KEY_SENTINEL' "$unknown_stderr"; then
  echo 'validation leaked an unknown field or value' >&2
  exit 1
fi
grep -F 'contains unsupported fields' "$unknown_stderr" >/dev/null

malformed_report="$study_tmp/malformed.json"
malformed_stderr="$study_tmp/malformed.stderr"
printf '%s\n' '{"privateSentinel":"PRIVATE_MALFORMED_JSON_SENTINEL"' > "$malformed_report"
if node "$repo_root/scripts/first-task-study-reports.mjs" validate "$malformed_report" 2> "$malformed_stderr"; then
  echo 'expected validation to reject malformed JSON' >&2
  exit 1
fi
if grep -F 'PRIVATE_MALFORMED_JSON_SENTINEL' "$malformed_stderr"; then
  echo 'JSON parser error leaked input content' >&2
  exit 1
fi
grep -F 'cannot read valid JSON from report file' "$malformed_stderr" >/dev/null

echo 'CLI privacy checks passed.'
