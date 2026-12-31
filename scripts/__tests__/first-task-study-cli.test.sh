#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
study_tmp="$(mktemp -d)"
trap 'rm -rf "$study_tmp"' EXIT

cohort_file="$study_tmp/cohort.json"
cat > "$cohort_file" <<'JSON'
{
  "studyWindow": "2027-01-01..2027-03-31",
  "candidateSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "linuxProfile": "ubuntu-24.04-x86_64",
  "adapter": "codex",
  "minReports": 5
}
JSON

null_cohort="$study_tmp/null-cohort.json"
null_cohort_output="$study_tmp/null-cohort-output.json"
null_cohort_stderr="$study_tmp/null-cohort.stderr"
printf '%s\n' 'null' > "$null_cohort"
if node "$repo_root/scripts/first-task-study-reports.mjs" sanitize "$cohort_file" --cohort "$null_cohort" --out "$null_cohort_output" 2> "$null_cohort_stderr"; then
  echo 'expected null cohort manifest to be rejected' >&2
  exit 1
fi
[[ ! -e "$null_cohort_output" ]]
grep -F 'cohort must be one JSON object' "$null_cohort_stderr" >/dev/null

path_error="$study_tmp/path-error.stderr"
missing_output="$study_tmp/hidden-directory/secret-template.json"
if node "$repo_root/scripts/first-task-study-reports.mjs" template --out "$missing_output" 2> "$path_error"; then
  echo 'expected template output failure' >&2
  exit 1
fi
if grep -F "$study_tmp" "$path_error"; then
  echo 'file-system path leaked in output error' >&2
  exit 1
fi
grep -F 'cannot write template output file' "$path_error" >/dev/null

read_path_error="$study_tmp/read-path-error.stderr"
missing_report="$study_tmp/private-input/missing-report.json"
if node "$repo_root/scripts/first-task-study-reports.mjs" sanitize "$missing_report" --cohort "$cohort_file" --out "$study_tmp/unreachable.json" 2> "$read_path_error"; then
  echo 'expected missing report input failure' >&2
  exit 1
fi
if grep -F "$study_tmp" "$read_path_error"; then
  echo 'input file-system path leaked in error' >&2
  exit 1
fi
grep -F 'cannot read valid JSON from report file' "$read_path_error" >/dev/null

help_output="$(node "$repo_root/scripts/first-task-study-reports.mjs" --help)"
grep -F 'template --out FILE' <<< "$help_output" >/dev/null

missing_out_stderr="$study_tmp/missing-out.stderr"
if (cd "$study_tmp" && node "$repo_root/scripts/first-task-study-reports.mjs" template --out --cohort 2> "$missing_out_stderr"); then
  echo 'expected --out to reject an option-looking value' >&2
  exit 1
fi
[[ ! -e "$study_tmp/--cohort" ]]
grep -F -- '--out needs one file path' "$missing_out_stderr" >/dev/null

missing_cohort_stderr="$study_tmp/missing-cohort.stderr"
if node "$repo_root/scripts/first-task-study-reports.mjs" aggregate --cohort --out 2> "$missing_cohort_stderr"; then
  echo 'expected --cohort to reject an option-looking value' >&2
  exit 1
fi
grep -F -- '--cohort needs one file path' "$missing_cohort_stderr" >/dev/null

unknown_report="$study_tmp/unknown-key.json"
unknown_stderr="$study_tmp/unknown-key.stderr"
printf '%s\n' '{"privateSentinel":"PRIVATE_UNKNOWN_KEY_SENTINEL"}' > "$unknown_report"
if node "$repo_root/scripts/first-task-study-reports.mjs" sanitize "$unknown_report" --cohort "$cohort_file" --out "$study_tmp/unknown-clean.json" 2> "$unknown_stderr"; then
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
if node "$repo_root/scripts/first-task-study-reports.mjs" sanitize "$malformed_report" --cohort "$cohort_file" --out "$study_tmp/malformed-clean.json" 2> "$malformed_stderr"; then
  echo 'expected validation to reject malformed JSON' >&2
  exit 1
fi
if grep -F 'PRIVATE_MALFORMED_JSON_SENTINEL' "$malformed_stderr"; then
  echo 'JSON parser error leaked input content' >&2
  exit 1
fi
grep -F 'cannot read valid JSON from report file' "$malformed_stderr" >/dev/null

oversized_report="$study_tmp/oversized.json"
oversized_stderr="$study_tmp/oversized.stderr"
head -c 16385 /dev/zero | tr '\0' x > "$oversized_report"
if node "$repo_root/scripts/first-task-study-reports.mjs" sanitize "$oversized_report" --cohort "$cohort_file" --out "$study_tmp/oversized-clean.json" 2> "$oversized_stderr"; then
  echo 'expected validation to reject an oversized report file' >&2
  exit 1
fi
grep -F 'input exceeds 16384 bytes' "$oversized_stderr" >/dev/null

fifo_report="$study_tmp/report.fifo"
fifo_stderr="$study_tmp/fifo.stderr"
mkfifo "$fifo_report"
if timeout 3s node "$repo_root/scripts/first-task-study-reports.mjs" sanitize "$fifo_report" --cohort "$cohort_file" --out "$study_tmp/fifo-clean.json" 2> "$fifo_stderr"; then
  echo 'expected validation to reject a FIFO report input' >&2
  exit 1
else
  fifo_status=$?
  if [[ "$fifo_status" == 124 ]]; then
    echo 'FIFO report input blocked instead of being rejected promptly' >&2
    exit 1
  fi
fi
grep -F 'input must be a regular file' "$fifo_stderr" >/dev/null

duplicate_report="$study_tmp/duplicate-key.json"
sanitized_report="$study_tmp/sanitized-report.json"
cat > "$duplicate_report" <<'JSON'
{
  "schemaVersion": 1,
  "reportId": "12345678-1234-4abc-8def-1234567890ab",
  "studyWindow": "2027-01-01..2027-03-31",
  "candidateSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "linuxProfile": "ubuntu-24.04-x86_64",
  "adapter": "PRIVATE_DUPLICATE_KEY_SENTINEL",
  "adapter": "codex",
  "startedAt": "2027-01-02T09:00:00Z",
  "endedAt": "2027-01-02T09:30:00Z",
  "outcome": "completed",
  "terminalStage": "persisted_first_result",
  "maintainerIntervened": false,
  "optionalPathsExercised": []
}
JSON
node "$repo_root/scripts/first-task-study-reports.mjs" sanitize "$duplicate_report" --out "$sanitized_report" >/dev/null
if grep -F 'PRIVATE_DUPLICATE_KEY_SENTINEL' "$sanitized_report"; then
  echo 'sanitized output retained an earlier duplicate value' >&2
  exit 1
fi
[[ "$(grep -c '"adapter"' "$sanitized_report")" == 1 ]]
if grep -E '"(startedAt|endedAt)"' "$sanitized_report"; then
  echo 'sanitized report retained exact timestamps' >&2
  exit 1
fi
grep -F '"completedElapsedBand": "30–60m"' "$sanitized_report" >/dev/null

cohort_input_reports=()
for report_number in 1 2 3 4 5; do
  printf -v report_id '%08x-0000-4000-8000-%012x' "$report_number" "$report_number"
  report_file="$study_tmp/cohort-input-$report_number.json"
  cat > "$report_file" <<JSON
{
  "schemaVersion": 1,
  "reportId": "$report_id",
  "studyWindow": "2027-01-01..2027-03-31",
  "candidateSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "linuxProfile": "ubuntu-24.04-x86_64",
  "adapter": "codex",
  "startedAt": "2027-01-02T09:00:00Z",
  "endedAt": "2027-01-02T09:30:00Z",
  "outcome": "completed",
  "terminalStage": "persisted_first_result",
  "maintainerIntervened": false,
  "optionalPathsExercised": []
}
JSON
  cohort_input_reports+=("$report_file")
done
cat > "$cohort_file" <<'JSON'
{
  "studyWindow": "2027-01-01..2027-03-31",
  "candidateSha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "linuxProfile": "ubuntu-24.04-x86_64",
  "adapter": "codex",
  "minReports": 6
}
JSON
cohort_reports=()
for report_number in 1 2 3 4 5; do
  report_file="$study_tmp/cohort-sanitized-$report_number.json"
  node "$repo_root/scripts/first-task-study-reports.mjs" sanitize \
    "$study_tmp/cohort-input-$report_number.json" --cohort "$cohort_file" --out "$report_file" >/dev/null
  cohort_reports+=("$report_file")
done
if node "$repo_root/scripts/first-task-study-reports.mjs" aggregate --cohort "$cohort_file" "${cohort_input_reports[@]}" 2> "$study_tmp/raw-cohort.stderr"; then
  echo 'expected aggregate to reject raw timestamp reports' >&2
  exit 1
fi
grep -F 'aggregate requires sanitized report handoffs; re-sanitize raw reports' "$study_tmp/raw-cohort.stderr" >/dev/null
if node "$repo_root/scripts/first-task-study-reports.mjs" aggregate --cohort "$cohort_file" "${cohort_reports[@]}" 2> "$study_tmp/cohort.stderr"; then
  echo 'expected aggregate to enforce the announced cohort minimum' >&2
  exit 1
fi
grep -F 'fewer than the required 6 reports' "$study_tmp/cohort.stderr" >/dev/null

echo 'CLI privacy checks passed.'
