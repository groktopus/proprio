---
name: release-changelog-discord-message
description: >
  Write a Discord announcement from the reviewed notes for a Proprio release. Use when a release issue needs a Discord draft or an updated
  discord_announcement document.
---

# Release Discord Announcement Skill

Use the reviewed Markdown from the [release notes skill](../release-changelog/SKILL.md).
Draft the announcement when a release issue asks for one. Keep the version,
date, release scope, upgrade actions, and contributor credit consistent with
the notes. Refresh the announcement if the public notes change.

## Output

A single fenced markdown code block, ready to paste into Discord. Attached as
issue document key `discord_announcement` on the release issue, and pasted
verbatim into a comment on that issue so the human can copy it out.
For historical calendar-versioned stable content, also use the social child
Case when Cases are enabled.

```bash
PUT /api/issues/{releaseIssueId}/documents/discord_announcement
{
  "title": "Discord announcement",
  "format": "markdown",
  "body": "<the announcement>",
  "baseRevisionId": "<latest if updating>"
}
```

If the document already exists, fetch it first and pass the current
`baseRevisionId`. Never overwrite silently — if the version has changed since
the document was last written, mention what changed in the issue comment.

## Format

Use clear, factual Proprio project language. Start with the release version and
lead with the changes users will notice or need to act on. Use the matching
release notes for the version, date, shipped changes, upgrade guidance, and credits.

```markdown
# Proprio v{VERSION}

## Highlights

- **{Shipped change}** — {What users can do or what works differently now.}

{Include any upgrade steps that readers need to take.}

[Full release notes]({release-notes URL})

{Thank the contributors listed in the changelog.}
```

- Use the version's GitHub Release URL. Verify it before handing off the
  announcement for publication.
- Link the install guide for the release's supported distribution.
- Include a roadmap item or community request when the release issue
  explicitly requests it and supplies a public source or approved copy.
- Use the changelog's contributor list as written. Omit the thank-you if the
  changelog has no contributor list.

## Workflow

1. Read the reviewed notes and the release issue. Draft the announcement
   using the format above.
2. Save it as the `discord_announcement` document on the release issue. When
   updating, send the latest `baseRevisionId`.
3. For historical stable content with Cases enabled, resolve the parent using
   the [historical Case workflow](../release/references/historical-release-content-cases.md).
   Upsert the social child with the parent ID and save the announcement body.
4. Post a comment on the release issue with the announcement in a fenced
   Markdown block so the reviewer can copy it into Discord.

## Historical Tweet Storm Case Schema

Use this child case for the Discord/social announcement thread. The key must be
stable so retries update the same child case:

```http
POST /api/companies/:companyId/cases
{
  "caseType": "tweet_storm",
  "key": "proprio-release:vYYYY.MDD.P:tweet-storm",
  "title": "Proprio vYYYY.MDD.P tweet storm",
  "summary": "Social announcement thread for Proprio vYYYY.MDD.P.",
  "status": "in_review",
  "parentCaseId": "<release-case-id>",
  "fields": {
    "schema_version": 1,
    "version": "vYYYY.MDD.P",
    "channel": "x",
    "discord_source": true,
    "post_count": 1,
    "target_audience": ["operators", "contributors", "agent-company builders"],
    "links": {
      "release_notes": "https://github.com/groktopus/proprio/releases/tag/vYYYY.MDD.P"
    },
    "review": {
      "needs_human_copy_paste": true,
      "approved_by": null
    }
  }
}
```

Then write the body document:

```http
PUT /api/cases/:tweetStormCaseId/documents/body
{
  "title": "Proprio vYYYY.MDD.P tweet storm body",
  "format": "markdown",
  "body": "<announcement body>",
  "changeSummary": "Draft social announcement"
}
```

If updating an existing document, fetch the case and pass the latest
`baseRevisionId`.

Do not publish to Discord. This skill only prepares the artifact.

## Review checklist

1. The version and any date match the changelog.
2. Shipped highlights, upgrade guidance, and contributor credit match the
   changelog. Links point to the intended release.
3. Any roadmap item or community request is backed by the release issue.
4. The release issue has the current `discord_announcement` document and
   copyable comment. For historical stable content with Cases enabled, the child case has the same draft.
