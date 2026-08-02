# External AI Control Workflow Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Convert the project workflow so Codex publishes and audits tasks while external AI performs all product implementation.

**Architecture:** Keep the existing six-role protocol and status vocabulary. Add an operating-mode document plus dispatch and audit templates, then reconcile the active focused-video task chain and publish one bounded external-AI packet without touching product implementation files.

**Tech Stack:** Markdown, YAML, PowerShell validation, existing `agent_workspace` file protocol.

## Global Constraints

- Codex may edit governance files but must not implement or repair product code.
- External AI may edit only a published task's declared write scope.
- Codex may independently run tests and static checks during audit.
- Existing roles, nodes, task statuses, and handoff statuses remain unchanged.
- Preserve all existing uncommitted work.
- Do not automatically commit, amend, push, revert, or overwrite files.
- T-104 and T-109 remain at `human` until real iOS evidence exists.

---

### Task 1: Add the controller and external-Worker operating contract

**Files:**
- Create: `agent_workspace/EXTERNAL_AI_WORKFLOW.md`
- Create: `agent_workspace/dispatches/README.md`
- Create: `agent_workspace/dispatches/task_packet_template.md`
- Create: `agent_workspace/audits/README.md`
- Create: `agent_workspace/audits/audit_report_template.md`
- Modify: `agent_workspace/PROTOCOL.md`
- Modify: `agent_workspace/README.md`
- Modify: `agent_workspace/PROJECT.md`

**Interfaces:**
- Consumes: the six roles, allowed statuses, allowed nodes, route events, and handoff requirements in `agent_workspace/PROTOCOL.md`.
- Produces: one canonical publish-execute-audit-revise-close process plus reusable task and audit document shapes.

- [x] **Step 1: Add the external-AI workflow document**

Write the approved responsibility boundaries and five-stage flow from
`docs/superpowers/specs/2026-07-27-external-ai-control-workflow-design.md` to
`agent_workspace/EXTERNAL_AI_WORKFLOW.md`. State explicitly that external model
or product names never replace the canonical Worker role.

- [x] **Step 2: Add dispatch and audit templates**

Create the two directories and templates. Require exact write scope, forbidden
changes, acceptance criteria, verification commands, evidence limitations,
changed files, command outcomes, risks, findings, verdict, and next route.

- [x] **Step 3: Update the canonical protocol**

Add an `External AI Execution Mode` section to `agent_workspace/PROTOCOL.md`.
Keep all allowed lists and route events unchanged. Remove the obsolete statement
that the current repository operates without Git; replace it with a rule that
Git exists but controller actions never commit or mutate history without a
separate user request.

- [x] **Step 4: Update the workspace entry point**

Update `agent_workspace/README.md` so a new session reads
`EXTERNAL_AI_WORKFLOW.md`, publishes a packet, waits for returned work, and
audits before state advancement.

- [x] **Step 5: Validate protocol vocabulary**

Run:

```powershell
rg -n "Orchestrator|Worker|Tester|Quality Gate|Committer|Watchdog|todo|claimed|doing|review|done|blocked" agent_workspace/PROTOCOL.md agent_workspace/EXTERNAL_AI_WORKFLOW.md
```

Expected: the operating-mode additions use only existing role and status names.

### Task 2: Reconcile active governance state

**Files:**
- Modify: `agent_workspace/tasks/TASKS.yaml`
- Modify: `agent_workspace/STATE.md`
- Modify: `agent_workspace/INBOX.md`
- Modify: `agent_workspace/LOG.md`
- Modify: `.superpowers/sdd/2026-07-19-ios-focused-person-video/progress.md`
- Create: `agent_workspace/audits/T-106-migration-audit.md`
- Create after T-106 approval: `agent_workspace/audits/T-107-migration-audit.md`

**Interfaces:**
- Consumes: T-106 and T-107 task cards, existing focused-video code, existing test scripts, and the prior SDD ledger.
- Produces: evidence-backed current task states without claiming iOS runtime validation.

- [x] **Step 1: Audit T-106 scope**

Inspect the current diff for isolated video-focus contracts and native-module
shell boundaries. Run:

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
```

Record actual exit results. Do not repair failures.

- [x] **Step 2: Audit T-107 scope only when T-106 is approved**

Inspect Vision target tracking, face masking, review intervals, and correction
logic against `agent_workspace/tasks/T-107.md`. Reuse the focused-video test
suite and record that Swift runtime remains unverified on Windows. If T-106 is
rejected, do not issue a T-107 verdict; retain T-107 at `todo` /
`orchestrator` until its dependency is approved.

- [x] **Step 3: Write migration audit reports**

Write a report for each task eligible for audit with verdict, findings, scope
check, acceptance check, independent verification, limitations, and route. If a
check fails, preserve the task at `doing` or return it to Worker through a
revision packet.

- [x] **Step 4: Synchronize governance files**

Update `tasks/TASKS.yaml`, `STATE.md`, `INBOX.md`, `LOG.md`, and the SDD ledger
to reflect the new controller mode and only the audit verdicts supported by
Step 3 evidence.

### Task 3: Publish the next external-AI task

**Files:**
- Create if T-107 is rejected: `agent_workspace/dispatches/T-107-revision-01.md`
- Create if T-107 is approved: `agent_workspace/dispatches/T-108-01.md`
- Modify: `agent_workspace/tasks/TASKS.yaml`
- Modify: `agent_workspace/STATE.md`
- Modify: `agent_workspace/LOG.md`

**Interfaces:**
- Consumes: the reconciled T-106/T-107 states and the next incomplete task in
  `docs/superpowers/plans/2026-07-19-ios-focused-person-video.md`.
- Produces: one copy-ready external Worker packet and an unambiguous active task.

- [x] **Step 1: Select the next unblocked implementation unit**

Use dependency state and audit verdicts. Do not dispatch T-108 work while T-107
is unapproved. Do not dispatch T-109 while it remains at `human`.

- [x] **Step 2: Resolve plan/file-list contradictions in the packet**

If the source plan's task file list omits a test required by its acceptance
criteria, include that test in the packet's allowed write scope and state why.
Do not silently broaden any other scope.

- [x] **Step 3: Publish a complete task packet**

Include exact files, forbidden domains, implementation requirements, acceptance
criteria, commands, Windows/iOS evidence boundaries, and Worker delivery YAML.

- [x] **Step 4: Set the active task**

Mark only the dispatched task `doing` / `worker`. Keep later dependencies at
`todo` / `orchestrator` and external evidence gates at `todo` / `human`.

### Task 4: Verify the workflow migration

**Files:**
- Verify only: all files changed by Tasks 1 through 3.

**Interfaces:**
- Consumes: the completed governance diff.
- Produces: validation evidence that the workflow is internally consistent and product code was not changed by this migration.

- [x] **Step 1: Check YAML structure**

Run:

```powershell
node -e "require('js-yaml').load(require('fs').readFileSync('agent_workspace/tasks/TASKS.yaml','utf8')); console.log('TASKS.yaml OK')"
```

Expected: `TASKS.yaml OK` and exit 0.

- [x] **Step 2: Check canonical references**

Run:

```powershell
rg -n "EXTERNAL_AI_WORKFLOW|dispatches|audits" agent_workspace
```

Expected: protocol, README, state, and templates use the new canonical paths.

- [x] **Step 3: Check migration-only diff**

Run:

```powershell
git diff --check -- agent_workspace .superpowers/sdd/2026-07-19-ios-focused-person-video/progress.md docs/superpowers/specs/2026-07-27-external-ai-control-workflow-design.md docs/superpowers/plans/2026-07-27-external-ai-control-workflow.md
```

Expected: exit 0.

- [x] **Step 4: Report the handoff**

Tell the user which task packet to give to the external AI and the exact phrase
to use when returning it for audit. Do not claim any real iOS runtime evidence.
