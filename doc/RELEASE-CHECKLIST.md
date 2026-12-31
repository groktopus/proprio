# Release readiness

Follow the [source release runbook](RELEASING.md) for Linux prereleases.

State the release surface explicitly. A source-only release may ship without a
Linux image, but its notes must say that image publication is out of scope. If
Docker images are advertised, require the Linux image qualification and
promotion lane below; do not treat source qualification as image qualification.

## Evidence before a supported Linux release

- Record the candidate SHA and preceding source tag before dispatch. Confirm
  that the candidate is on `main` and that the source diff is reviewed.
- Dispatch Linux source qualification with the candidate as `test_head`
  and the predecessor SHA as `base_sha`. Require an executed passing
  `source-and-runner` job and its unexpired report for that attempt.
- For an advertised Docker image, record the exact candidate source SHA and
  immutable image digest, the Compose qualification run ID and attempt, and
  the retained `qualification.json` record. Require successful Compose checks
  from that same run; a failed Compose attempt requires a new full
  qualification run, even when the source SHA is unchanged; never only a
  promotion rerun or an older candidate.
- On a clean Linux host, retain the exact host identity, Docker/Compose
  versions, Compose files and overrides, source SHA, digest, pull result, and
  state/restore evidence. Verify anonymous candidate-by-digest access,
  provenance, and SBOM before promotion.
- Check managed update and rollback, fresh-target restore, interruption and
  cancellation, disk-pressure diagnostics, and browser task readback. When
  tracked migration SQL changes, check the active-run migration case against
  those same SHAs, elapsed recovery time, and zero observed data loss.
- In the qualification record, capture the exact SHA and evidence links,
  supported architecture and storage topology, skipped or failed lanes, and
  support limits. In the public notes, lead with user-visible changes, state
  supported scope and required upgrade actions, and link the installation
  guide and qualification record.
- Run the publication dry run, then publish after the required evidence and
  authorization are in place. Verify the GitHub tag, prerelease, and catalog.
- Promote only the same qualified digest after the source release is published.
  Record the promotion run and verify the public tag, provenance, and SBOM
  still identify that digest.

- Inventory the root pnpm workspace, the sandbox-provider typecheck workspace,
  the Daytona pnpm workspace, the Rust runner lockfile, the image base digests,
  and downloaded runtime artifacts. Record the versions, digests, and advisory
  dispositions for shipped inputs.
- Build from locked inputs. For each distributed package or image, retain an
  SBOM and build provenance that name its immutable digest. During promotion,
  verify those documents against the artifact and approved build identity.
- Exercise an isolated Linux restore with synthetic data and credentials. Record
  the restore outcome, credential revocation and replacement, and the time to
  recover. Rehearse private advisory intake and operator notification without
  contacting users.
- For advertised images, record upgrade evidence from the previous known-good
  digest and a tested rollback/restore path, including the backup and Compose
  configuration used. Keep those records with the exact-source and digest
  evidence.
- Record the owner and review date of any residual risks. The Core release
  record links deployment-specific evidence from its owning repository.
- Before each self-hosted recovery qualification, complete the bounded
  [upstream reliability review](UPSTREAM-RELIABILITY-REVIEW.md). Treat upstream
  reports as leads; record any release hold only against evidence for the exact
  candidate and the existing gates.
- For hosted PostgreSQL, use the [isolated recovery and load gates](hosted-recovery.md)
  before recording a recovery point or increasing offered load.
