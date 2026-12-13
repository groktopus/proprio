import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

// Run on the observer's machine, outside the agent's credential boundary.
function readGitHub(path) {
  try {
    return JSON.parse(execFileSync("gh", ["api", "--hostname", "github.com", path], {
      encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000,
    }));
  } catch {
    throw new Error("Could not read GitHub evidence. Check observer access and retry.");
  }
}

export function verifyGitHubAgentRun({ repository, branch, sha, actor, number }, read = readGitHub) {
  if (![repository, branch, sha, actor].every(value => typeof value === "string")
    || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repository) || /^\.{1,2}$/.test(repository.split("/")[1])
    || !/^[\w-]+(?:[./][\w-]+)*$/.test(branch)
    || !/^[a-f0-9]{40}$/.test(sha) || !/^[a-z0-9-]+\[bot\]$/i.test(actor)
    || !Number.isSafeInteger(number) || number < 1) {
    throw new Error("Invalid fixture. Supply owner/repo branch full-sha app[bot] PR-number.");
  }
  const prefix = "repos/" + repository;
  const pr = read(prefix + "/pulls/" + number);
  const url = "https://github.com/" + repository + "/pull/" + number;
  if (pr?.number !== number || pr.html_url !== url || pr.user?.login !== actor
    || pr.head?.sha !== sha || pr.head.ref !== branch
    || ![pr.head, pr.base].every(side => side?.repo?.private === true && side.repo.full_name === repository)) {
    throw new Error("PR mismatch. Check both private repositories, branch, commit, URL and GitHub App actor.");
  }
  const ref = read(prefix + "/git/ref/heads/" + branch);
  if (ref?.ref !== "refs/heads/" + branch || ref.object?.type !== "commit" || ref.object.sha !== sha) {
    throw new Error("Remote ref mismatch. Check the branch and commit on GitHub.");
  }
  return { repository, branch, sha, actor, url };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [repository, branch, sha, actor, pr] = process.argv.slice(2);
  try {
    console.log(JSON.stringify(verifyGitHubAgentRun({ repository, branch, sha, actor, number: Number(pr) })));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
