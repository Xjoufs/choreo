# External AI Execution and Codex Audit Workflow

Date: 2026-07-27

## Decision

Adopt a single-controller workflow:

- Codex acts as Orchestrator and Quality Gate.
- External AI acts as Worker.
- Codex publishes tasks, maintains governance state, independently verifies
  returned work, and issues the audit verdict.
- External AI performs product implementation and correction work.
- Codex does not repair product code while auditing.

The existing six-role vocabulary remains canonical:

- Orchestrator
- Worker
- Tester
- Quality Gate
- Committer
- Watchdog

This operating mode changes who performs each responsibility. It does not add a
seventh role or introduce new task, node, or handoff statuses.

## Authority Boundaries

### Codex may

- inspect the repository, current task state, dependencies, and prior evidence;
- create or revise task cards and external-AI task packets;
- update `agent_workspace` governance files;
- inspect diffs and changed files returned by an external AI;
- run tests, type checks, static checks, and other non-implementation
  verification commands;
- approve work, reject work with actionable findings, or record a genuine
  blocker;
- publish the next task or a narrowly scoped revision task.

### Codex must not

- implement, repair, refactor, or format product code on behalf of the Worker;
- silently fix audit findings before issuing a verdict;
- broaden a task while auditing it;
- mark a task complete without independently checked evidence;
- overwrite or revert unrelated existing work;
- commit, amend, push, or publish changes unless the user separately requests
  that action.

### External AI may

- read the published task packet and referenced project files;
- modify only the task's declared write scope;
- add or update tests required by the task;
- run the required verification commands;
- write the designated Worker handoff or completion report.

### External AI must not

- edit `tasks/TASKS.yaml`, `STATE.md`, `LOG.md`, `INBOX.md`, `PROTOCOL.md`, or
  the workflow definition;
- change task priority, dependencies, owner, status, or current node;
- claim audit approval;
- modify files outside the declared write scope without first reporting the
  conflict;
- conceal failed checks, incomplete runtime evidence, or unverified platform
  behavior.

## Operating Flow

### 1. Publish

Codex selects one unblocked task and publishes a complete task packet. The
packet must contain:

- task ID and objective;
- current baseline and dependency state;
- exact read scope and write scope;
- explicit forbidden files and behaviors;
- acceptance criteria;
- required verification commands;
- platform evidence limitations;
- Worker delivery format.

The task moves to `doing` / `worker` only when its packet is complete.

### 2. Execute

The user gives the packet to an external AI. The external AI implements only
that task and returns:

- concise implementation summary;
- complete changed-file list;
- verification commands and exit results;
- unresolved errors, risks, and platform limitations;
- Worker handoff path or equivalent structured report.

Implementation claims without a changed-file list and verification evidence are
not auditable.

### 3. Audit

When the user requests `审计 <TASK_ID>`, Codex:

1. reads the task card, published packet, Worker report, and actual diff;
2. checks scope compliance and prohibited-file changes;
3. checks every acceptance criterion against code and evidence;
4. independently reruns proportionate tests and static checks;
5. separates Windows/static evidence from iOS device evidence;
6. records findings by severity and issues one verdict.

Audit verdicts map to the existing workflow:

- pass: `quality_gate.approved`;
- changes required: `quality_gate.rejected`;
- environment, dependency, permission, or human decision required:
  `quality_gate.blocked`.

Codex does not edit product code during this audit.

### 4. Revise

For a rejected audit, Codex publishes a revision packet containing only:

- each reproducible finding;
- supporting file, line, test, or runtime evidence;
- required outcome;
- regression checks;
- unchanged scope constraints.

The same or another external AI performs the corrections. Codex then audits the
new result from the beginning. Retry count follows the existing protocol.

### 5. Close and Continue

After approval, Codex:

- writes the Quality Gate handoff;
- updates the task ledger and project state;
- preserves limitations that remain unverified;
- publishes the next unblocked task.

Real-device, Apple signing, external-video, and other human-owned evidence stays
at the `human` node until the evidence actually exists.

## Task Packet Template

Each dispatch file uses this structure:

```markdown
# <TASK_ID> External AI Task Packet

## Objective
## Baseline and dependencies
## Read first
## Allowed write scope
## Forbidden changes
## Implementation requirements
## Acceptance criteria
## Required verification
## Evidence limitations
## Delivery format
```

The delivery format requires:

```yaml
task_id: T-000
role: Worker
status: success | blocked
summary: ""
files_changed: []
commands_run: []
evidence: []
errors: []
risks: []
needs_human: false
human_question: ""
```

## Audit Report Template

Each audit report contains:

```markdown
# <TASK_ID> Audit

Verdict: approved | rejected | blocked

## Findings
## Scope check
## Acceptance check
## Independent verification
## Evidence limitations
## Required revision
## Next route
```

An approved report must have no unresolved acceptance or scope findings. A
blocked report must identify the exact missing external condition. A rejected
report must be actionable without requiring the Worker to infer the fix.

## Current Migration

- Preserve all existing uncommitted work.
- Do not automatically commit or revert any file.
- Stop controller-led implementation of the focused-person video plan.
- Reconcile T-106 against the current code and evidence before publishing more
  implementation work.
- Publish the next external-AI packet only after that reconciliation determines
  whether T-106 needs audit, revision, or closure.
- Keep T-104 and T-109 at `human` until their real iOS evidence exists.

## Success Criteria

The workflow change is complete when:

- the protocol declares Codex audit-only behavior for product code;
- task and audit templates are stored in `agent_workspace`;
- governance files agree on the active mode and current task;
- one auditable external-AI packet is published for the next valid action;
- no product implementation file is changed by the workflow migration;
- repository checks confirm that no unsupported status, node, or role was
  introduced.
