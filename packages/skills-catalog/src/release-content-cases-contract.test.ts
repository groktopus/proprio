import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function readRepoFile(path: string) {
  return readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
}

describe("release-content Cases contract", () => {
  it("keeps release-content skills wired to emit the required case tree", () => {
    const release = readRepoFile(".agents/skills/release/SKILL.md");
    const releaseCases = readRepoFile(".agents/skills/release/references/historical-release-content-cases.md");
    const changelog = readRepoFile(".agents/skills/release-changelog/SKILL.md");
    const discord = readRepoFile(".agents/skills/release-changelog-discord-message/SKILL.md");
    const announcement = readRepoFile("packages/skills-catalog/catalog/optional/content/release-announcement/SKILL.md");
    const combined = [release, releaseCases, changelog, discord, announcement].join("\n");

    for (const required of [
      "\"caseType\": \"release\"",
      "\"caseType\": \"blog_post\"",
      "\"caseType\": \"tweet_storm\"",
      "\"parentCaseId\"",
      "PUT /api/cases/:caseId/documents/body",
      "proprio-release:vYYYY.MDD.P",
      "X-Proprio-Run-Id",
    ]) {
      expect(combined).toContain(required);
    }

    expect(release).toContain("references/historical-release-content-cases.md");
    expect(releaseCases).toContain("same three cases instead of duplicating them");
    const historicalCases = "historical-release-content-cases.md";
    expect(changelog).toContain(historicalCases);
    expect(discord).toContain(historicalCases);
    expect(releaseCases).toContain("\"release_patch\": 0");
    expect(releaseCases).toContain("\"stable\": true");
    expect(releaseCases).toContain("\"channels\": [\"changelog\", \"blog_post\", \"tweet_storm\"]");
    expect(releaseCases).toContain("\"artifacts\"");
    expect(releaseCases).toContain("\"verification\"");
    expect(releaseCases).toContain("\"notes\": null");
    expect(announcement).toContain("\"word_count_target\": 650");
    expect(announcement).toContain("\"requires_screenshot\": false");
    expect(discord).toContain("\"needs_human_copy_paste\": true");
    expect(discord).toContain("\"approved_by\": null");
  });
});
