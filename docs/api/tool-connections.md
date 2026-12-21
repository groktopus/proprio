---
title: Tool Connections
summary: Remove a connection or one of its grants, read what happened at the provider, and read what to set up in AWS for an AWS role connection
---

Removing a connection or a grant always completes in Proprio. The response says what happened at the provider when Proprio can ask the provider to end access.

## Remove a Connection

```
DELETE /api/tool-connections/{connectionId}
DELETE /api/tool-connections/{connectionId}?deleteStoredContent=true
```

The caller needs `connections:configure` for the connection. Only a board user can set `deleteStoredContent=true`.

The `200` response is the archived connection with a `removal` object. `removal` holds counts of what was torn down, for example `secretsRevoked` and `grantsRevoked`. With `deleteStoredContent=true`, the response also has `contentDeletion`.

## Remove a Grant

```
DELETE /api/tool-connections/{connectionId}/grants/{grantId}
```

The caller needs `connections:configure` for the connection, or must be the grant's own user. The `200` response is the revoked grant.

## GitHub project repositories

In **Create project** or **Project → Repositories**, choose **Add GitHub repo**.
An existing connection opens the repository picker. For a new device connection,
open GitHub, enter the displayed code, and approve access. Keep the project
draft open. When GitHub confirms access, Proprio opens repository search.
Select repositories and save the project.

If a repository is missing, use **Manage GitHub access** in the picker, update
the installation on GitHub, and choose **Refresh repos** in Proprio. GitHub
organization policy may require an owner to approve the installation.

**Connectors → GitHub** shows the connected accounts and lets a connection
manager disconnect an account for the company. Disconnection stops new managed
credentials from being issued. A token already issued to a command can remain
usable until its expiry, up to one hour after issuance.
[GitHub installation token lifetime](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)

GitHub installation access sets
the limit on which repositories Proprio can use. Project selection identifies
the repository for a run. Agent access controls which agents can use it.

### Self-hosted device sign-in

The deployment operator owns the GitHub App. Configure it once for the
deployment and enable **Device Flow** on GitHub. The Proprio server communicates
directly with GitHub for device authorization, installation verification,
repository discovery, and installation tokens. This path needs no hosted
Proprio authorization service or public callback URL.

Set `PROPRIO_GITHUB_DEVICE_ENABLED=true` in the server environment. Supply
`PROPRIO_GITHUB_DEVICE_APP_ID`, `PROPRIO_GITHUB_DEVICE_CLIENT_ID`, and
`PROPRIO_GITHUB_DEVICE_APP_SLUG` for the same App. In Compose, set
`PROPRIO_GITHUB_DEVICE_PRIVATE_KEY_FILE` to the [protected PEM file](../../doc/DOCKER.md#optional-github-repository-access).
Standalone deployments using `PROPRIO_GITHUB_DEVICE_PRIVATE_KEY` must keep the
controller environment, process and files outside task access. Users enter
the short-lived code on GitHub and can add project repositories without
supplying another key.

Use **GitHub tools (MCP)** for separate tool authorization. Use **Terminal Git
and GitHub CLI** for existing manual terminal Git credentials.

## Google Access (`providerAccess`)

For a Google connection that Proprio Cloud manages, the connection response has `removal.providerAccess` and the grant response has `providerAccess`. Other connections do not have this field.

```json
{
  "provider": "google",
  "result": "ended",
  "outcomes": ["revoked"]
}
```

`result` is one of:

| `result` | Meaning |
| --- | --- |
| `ended` | Google ended Proprio's access for every removed grant. |
| `ended_unconfirmed` | Google ended access for at least one removed grant, and the others reported other connections. Proprio cannot tell whether they were the same Google account. |
| `other_connections_remain` | Other Proprio connections still use this Google account, so Google keeps the access. |
| `not_ended` | Proprio could not end the access at Google for at least one removed grant. The user can remove it at https://myaccount.google.com/connections. |

`outcomes` has one code for each refresh token Proprio sent, in order. The codes are for diagnosis, not for display.

A failure to end access at Google does not undo the local removal. On both routes the local removal completes first, then Proprio asks Proprio Cloud to end access at Google, and it never retries in the request. Revoking an organization grant whose token the connection itself still uses does not end access at Google and has no `providerAccess`; removing the connection does. The activity entry for the removal records the same `providerAccess`, and the connection's audit history gets a `connection.google_access_removal` event with it.

## AWS Role Setup

```
GET /api/tool-connections/{connectionId}/aws-setup
GET /api/tool-connections/{connectionId}/aws-setup?accessLevel=full
```

Returns what to create in AWS for an AWS role connection (`connectionMethodKey` `aws-role`): an IAM OpenID Connect identity provider for the company's issuer and a role that trusts only this connection. The setup screen reads it after saving the connection as a draft, and again on reconnect. It never contains a secret.

The caller needs `connections:configure` for the connection.

`accessLevel` is optional (`read_only` or `full`). It sets up for an access level that is not saved yet, such as one changed while reconnecting. Without it, the saved access level is used. For `read_only` the template's `AccessPolicyArn` defaults to `ReadOnlyAccess`; for `full` it has no default.

When this instance can serve the role method, the `200` response is:

```json
{
  "available": true,
  "issuer": "https://proprio.example.com/oidc/companies/<companyId>",
  "audience": "sts.amazonaws.com",
  "subject": "connection:<connectionId>",
  "providerHost": "proprio.example.com/oidc/companies/<companyId>",
  "roleName": "proprio-<connectionId>",
  "savedRoleArn": null,
  "accessLevel": "read_only",
  "trustPolicy": { "Version": "2012-10-17", "Statement": ["..."] },
  "cloudFormationTemplate": "{ ... }",
  "cloudFormationConsoleUrl": "https://console.aws.amazon.com/cloudformation/home#/stacks/create",
  "issuerPublished": true
}
```

- `roleName` is the role the template and the agent prompt create. It is named after the connection, and CloudFormation fills in the account, so the template needs no edits.
- `savedRoleArn` is the role ARN saved on a finished connection when it is this connection's own role (`roleName`), or `null`. Drafts never keep a role ARN, and a role with any other name is not offered, because the setup steps tell an AWS administrator to update this role.
- `trustPolicy` is for setting up by hand. `ACCOUNT_ID` in it stands for the customer's AWS account ID.
- `issuerPublished` is `true` when the company's signing key is published, so AWS can validate the issuer.

Otherwise the `200` response is `{ "available": false, "reason": "<reason>" }`:

| `reason` | Meaning |
| --- | --- |
| `no_public_url` | The instance has no public address, so AWS cannot reach its issuer. |
| `not_https` | The instance is not served over HTTPS, which AWS requires. |
| `has_port` | The instance address includes a port, which AWS does not allow. |
| `loopback` | The instance runs on this computer only. |
| `address_changed` | The instance address changed after this draft was saved. Saving the draft again uses the current address. A finished connection is set up for the current address instead, since reconnecting records it. |

Errors: `404` when the connection does not exist or is not accessible, and `422` with code `aws_role_setup_unavailable` when the connection does not use an AWS role.

## GitHub device authorization

The board connection manager can check availability at
`GET /api/companies/:companyId/github-device`. Deployment operators enable
the flow with `PROPRIO_GITHUB_DEVICE_ENABLED=true` and configure
`PROPRIO_GITHUB_DEVICE_CLIENT_ID`, `PROPRIO_GITHUB_DEVICE_APP_ID`,
`PROPRIO_GITHUB_DEVICE_APP_SLUG`, and the [controller signing key](#self-hosted-device-sign-in)
for the same GitHub App. The App must allow device authorization. Proprio
verifies the key, slug, App ID, and client ID against GitHub before starting
authorization.

- `POST /api/companies/:companyId/github-device/attempts` accepts
  an empty object and returns an attempt ID, the GitHub verification URL, a
  user code, and polling and expiry timestamps. Repository selection happens
  later in the regular project picker.
- `POST /api/companies/:companyId/github-device/attempts/:attemptId/poll`
  advances the attempt when polling is due. After GitHub device authorization,
  Proprio verifies the user administers the selected organization (or owns the
  personal account). With no eligible App installation, status is
  `awaiting_installation` and the response includes a validated
  `installationUrl`; polling rechecks after the user installs the App. One
  visible organization installation where the signed-in GitHub user is a
  non-admin returns `awaiting_org_approval` and a `pendingOrganizations` list
  with account names. Keep polling for recheck; an organization admin must run
  their own verified device flow before Proprio can approve that installation.
  This does not transfer or infer the initiating user's authority. One eligible installation is approved automatically. Multiple eligible
  installations require explicit choice, listed by
  `GET .../attempts/:attemptId/installations` and submitted to
  `POST .../attempts/:attemptId/installations` as `{ "installationId": "..." }`.
  The terminal failure states are `denied`, `expired`, and `cancelled`.
- `DELETE /api/companies/:companyId/github-device/attempts/:attemptId`
  cancels a pending attempt and clears its temporary credential.

Only the initiating board user can advance, select an installation, or cancel
an attempt. Proprio stores company approval for the GitHub App installation,
not an authorization token. The short-lived user token is cleared after the
installation is approved or the attempt ends.

`GET /api/companies/:companyId/github-device/repositories` is visible to active
company members who can read project configuration. It lists repositories from
active approved installations, refreshing GitHub's catalog with a short-lived
installation token. Each repository includes `capabilities`, with the exact
GitHub App installation-token permission levels for `contents` and
`pullRequests` (`read`, `write`, `admin`, or `none`). A missing `capabilities`
object means GitHub omitted permission data; that is unknown, not an empty
repository list. Managers can authorize and revoke
installations; read-only members can use the catalog when editing projects. The
same entries are merged into
`GET /api/companies/:companyId/project-repositories` and project validation, so
selected repository IDs remain stable. `GET .../installations` returns `appId`,
`installationId`, `ownerLogin`, `ownerType`, and `authorizedAt` for active
company-approved installations, including those with no visible repositories.
`DELETE .../installations/:installationId` revokes an
approval and cancels outstanding attempts for that App. If device setup has
been disabled, pass `?appId=<id>` so Proprio can identify which App's
installation to disconnect.
