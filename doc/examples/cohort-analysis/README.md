# Reproduce a frozen Proprio cohort

This example uses the schema-version-1 cohort export. Both paired arms use
synthetic work. No provider account, server, network request, or paid run is
required.

## Run the notebook and SQL

Use a clean checkout and the CPython 3.12.3 release pinned in
[.python-version](.python-version). The notebook uses the Python standard
library, including SQLite. There are no Python packages to install. From this
directory:

```sh
python3.12 -m venv /tmp/proprio-cohort-env
/tmp/proprio-cohort-env/bin/python -m unittest -v
/tmp/proprio-cohort-env/bin/python run_notebook.py --output /tmp/proprio-cohort-report
```

Pick an output path that does not exist. The headless runner executes the code
cells in the checked-in [cohort notebook](cohort.ipynb). You can also open it
in a notebook editor with the pinned Python kernel. The code cell lets you
set a different output directory before running it.

The notebook validates the manifest hashes and row counts, builds the Python
comparison, and independently runs [comparison.sql](comparison.sql) in a
temporary SQLite database. The loader projects the verified export into the
tables in the SQL example. The file includes the independent aggregation
and the queries for the arm, pair, attempt, and assessment results. The SQL
JSON represents money in exact integer units. Its header records the number
of units per cent.

The output directory contains:

- `report.md` with the comparison, coverage, paired interval, and an evidence drill-down.
- `sql-result.json` with the independent SQL result.
- `reproduction.json` with the frozen export and study-index hashes, analysis commit,
  interpreter-pin hash, parameters, and both output hashes.

The notebook withholds the report when the export fails verification or the
two results disagree. Its manifest records the commit of the clean example
checkout.

## Read the fixture

The [frozen export](fixture/manifest.json) contains two tasks per arm. One is
unstarted. The started task has a failed attempt followed by a retry. Two
current reviewers agree on the selected evidence revision. A replaced evidence
revision and a superseded assessment show why the evidence revision and current
reviewer judgments matter. A correction must point to a judgment in the same
review history. Acceptance uses corrected current judgments. This example does
not measure blinded first-submission agreement. The tracked approvals, runner artifact references, and persisted
status-decision files each contain zero rows.

The [study index](study.json) supplies pair and arm assignments, exact selected
evidence, delivery observations, and timings. These fields belong to the
paired study. They are separate from cohort export rows. Record delivery as
`on_time`, `late`, or `missing`. The example gives
each pair equal weight and uses one independent case per pair.

Each started task has three receipts for 2, 3, and 5 cents. The baseline
captures all 10 cents. The candidate leaves the last receipt unpriced and
captures 5 cents with 2/3 pricing coverage. Both arms have one accepted output
from two assignments and two attempts. Captured spend uses `costCents` and
includes priced estimates if present. Provider-reported amounts stay separate.
Unpriced receipts enter the coverage denominator. Receipts without a mapped
attempt are counted in the header and stay outside attributed spend.

The SQL groups charges by run before joining attempts. It aggregates attempts
and adjudicated outcomes independently at the assignment grain before joining
the two arms by pair. Missing outcomes stay in the assigned denominator and
are flagged in the pair output. Elapsed p95 uses nearest rank over measured
assignments. The report shows its sample count and the intervention sample
count. A measured zero has an explicit numeric value. Missing data and withheld
eligibility have text labels.

## Independent review in Proprio

Have a second analyst use the same commit and a fresh environment, then compare
the manifests and hashes. For example:

```sh
python3.12 -m venv /tmp/proprio-cohort-independent
/tmp/proprio-cohort-independent/bin/python run_notebook.py --output /tmp/proprio-cohort-repeat
diff -r /tmp/proprio-cohort-report /tmp/proprio-cohort-repeat
```

Attach the report, SQL output, and manifest to the review task using its
Artifacts tab or the repository's verified artifact workflow. To preserve exact
report bytes in the Artifacts tab, upload a copy named `report.txt`. The
tab imports Markdown as a task document. Keep the manifest's original
`report.md` filename when comparing the bytes locally. Follow the
[task artifact guide](../../AGENT-ARTIFACTS.md) for native registration and
the legacy upload helper.

Record the second analyst's hash comparison on the review task. Keep the
result withheld when the report fails reproduction or material decision evidence
is missing. The synthetic fixture can qualify the workflow and has withheld
decision eligibility.
