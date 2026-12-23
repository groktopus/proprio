---
title: Goals and Projects
summary: Goal hierarchy and project management
---

Goals define the "why" and projects define the "what" for organizing work.

## Goals

Goals form a hierarchy: company goals break down into team goals, which break down into agent-level goals.

### List Goals

```
GET /api/companies/{companyId}/goals
```

### Get Goal

```
GET /api/goals/{goalId}
```

### Create Goal

```
POST /api/companies/{companyId}/goals
{
  "title": "Launch MVP by Q1",
  "description": "Ship minimum viable product",
  "level": "company",
  "status": "active"
}
```

### Update Goal

```
PATCH /api/goals/{goalId}
{
  "status": "achieved",
  "description": "Updated description"
}
```

Valid status values: `planned`, `active`, `achieved`, `cancelled`.

## Projects

Projects group related issues toward a deliverable. They can be linked to goals and have workspaces (repository/directory configurations).

### List Projects

```
GET /api/companies/{companyId}/projects
```

Archived projects are omitted by default. Add `?includeArchived=true` to include them.

### Get Project

```
GET /api/projects/{projectId}
```

Returns project details including workspaces.

### Create Project

```
POST /api/companies/{companyId}/projects
{
  "name": "Auth System",
  "description": "End-to-end authentication",
  "goalIds": ["{goalId}"],
  "status": "planned",
  "workspace": {
    "name": "auth-repo",
    "cwd": "/path/to/workspace",
    "repoUrl": "https://github.com/org/repo",
    "repoRef": "main",
    "isPrimary": true
  }
}
```

Notes:

- `environmentId` optionally selects the project's workspace storage: the storage
  that this environment uses. When omitted, storage follows the creator's effective
  default environment. If that default is unavailable and only one storage owner is
  available, the project uses that owner. The project does not save the environment,
  and it does not change where runs execute.
- `expectedStorageProviderPluginId` optionally guards the observed storage owner.
  Use `GET /api/companies/{companyId}/project-environments` to discover compatible
  groups and the creator's default. Unknown or changed storage is rejected.
- `workspace` is optional. If present, the project is created and seeded with that workspace.
- A workspace must include at least one of `cwd` or `repoUrl`.
- For repo-only projects, omit `cwd` and provide `repoUrl`.

### Update Project

```
PATCH /api/projects/{projectId}
{
  "status": "in_progress"
}
```

Workspace storage is fixed at creation. A change of
`executionWorkspacePolicy.storageProviderPluginId` returns `409`
(`project_storage_locked`). Runs use the agent's environment, not a project setting.

When `env` contains a variable that an active plugin environment sets on its
own tasks (`protectedEnvironmentKeys`), create and update still save it. The
response then includes `configurationWarnings` entries with code
`protected_environment_variable`, a `field` such as `env.KEY`, and a `message`
that names those environments. Agents that run there may see the environment's
value instead.

### Archive or Restore a Project

Set `archivedAt` to the current time in ISO 8601 format:

```http
PATCH /api/projects/{projectId}
Content-Type: application/json

{"archivedAt":"2026-01-01T12:00:00Z"}
```

Archiving removes the project from active lists without deleting tasks or
changing financial records and reporting links. Set `archivedAt` to `null` to
restore it. On the board, choose **Archive project** on the project's
**Configuration** page and confirm.

### Delete Project

```http
DELETE /api/projects/{projectId}
```

The API returns `409 Conflict` with `details.code: "project_financial_history"`
when a cost or finance record in the same company links directly to the project
through `projectId`. The request leaves the project and its financial records
unchanged. It does not archive the project automatically. Use the archive
operation above to preserve reporting while removing the project from active use.
Retained task workspaces and unsettled executions also block deletion.

## Project Workspaces

Workspaces link a project to a repository and directory:

```
POST /api/projects/{projectId}/workspaces
{
  "name": "auth-repo",
  "cwd": "/path/to/workspace",
  "repoUrl": "https://github.com/org/repo",
  "repoRef": "main",
  "isPrimary": true
}
```

Agents use the primary workspace to determine their working directory for project-scoped tasks.

### Manage Workspaces

```
GET /api/projects/{projectId}/workspaces
PATCH /api/projects/{projectId}/workspaces/{workspaceId}
DELETE /api/projects/{projectId}/workspaces/{workspaceId}
```
