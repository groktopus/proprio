#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { parseArgs } from "node:util";

const usage = `Usage:
  node scripts/release-notes-evidence.mjs --source <ref> --previous <ref>
  node scripts/release-notes-evidence.mjs --source <ref> --first-release

Run in the release repository. Prints JSON evidence for the selected commits.
Supply the previous public release explicitly, or confirm this is the first.
`;

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
}

function commit(ref) {
  return git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
}

function fields(output) {
  return output ? output.slice(0, -1).split("\0") : [];
}

function collect(sourceRef, previousRef) {
  if (git("rev-parse", "--is-shallow-repository").trim() === "true") {
    throw new Error("Use a complete Git checkout to collect release notes evidence.");
  }

  const source = commit(sourceRef);
  if (!previousRef) {
    return { source, previous: null, files: fields(git("ls-tree", "-r", "--name-only", "-z", source)) };
  }

  const previous = commit(previousRef);
  if (source === previous) {
    throw new Error("Source and previous release resolve to the same commit.");
  }

  const commits = fields(git("log", "--no-show-signature", "-z", "--format=%H%x00%s", `${previous}..${source}`, "--"));
  const changed = fields(git("diff", "--name-status", "--no-renames", "-z", previous, source, "--"));
  return {
    source,
    previous,
    commits: Array.from({ length: commits.length / 2 }, (_, index) => ({
      sha: commits[index * 2],
      subject: commits[index * 2 + 1],
    })),
    changes: Array.from({ length: changed.length / 2 }, (_, index) => ({
      status: changed[index * 2],
      path: changed[index * 2 + 1],
    })),
  };
}

try {
  const { values } = parseArgs({
    options: {
      source: { type: "string" },
      previous: { type: "string" },
      "first-release": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    process.stdout.write(usage);
  } else {
    if (!values.source || Boolean(values.previous) === Boolean(values["first-release"])) {
      throw new Error("Provide --source and exactly one of --previous or --first-release.");
    }
    const evidence = collect(values.source, values.previous);
    process.stdout.write(JSON.stringify(evidence, null, 2) + "\n");
  }
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
}
