# T-108 Tester Packet 01 - Independently verify Revision 04

## Role

You are the `Tester` for T-108. Read these files before doing anything:

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/EXTERNAL_AI_WORKFLOW.md`
- `agent_workspace/tasks/T-108.md`
- `agent_workspace/dispatches/T-108-revision-04.md`
- `agent_workspace/handoffs/T-108-worker.yaml`

This is a read-only verification node. Do not implement, repair, refactor, or
format product code, checker code, tests, or governance files.

## Scope

Independently verify only the completed Revision 04 gate:

- the four Task 6 readiness checks exist and pass on the accepted source;
- each check rejects relevant destructive fixture mutations;
- the Worker handoff is structurally valid;
- the existing video-focus contract tests and typecheck remain green.

This packet does not claim that all of T-108 is complete. Full 2K video export,
audio preservation, Photos/Files integration, route/UI completion, Swift
compilation, and iPhone runtime acceptance are outside this Tester packet.

## Files allowed to change

- `agent_workspace/handoffs/T-108-tester.yaml`

No other file may be changed.

## Required inspection

Confirm that `scripts/check-video-focus-native.mjs` emits these IDs:

- `task6-crop-planner`
- `task6-frame-compositor`
- `task6-preview-bridge`
- `task6-preview-wrapper`

Confirm that `tests/checkVideoFocusNative.test.mjs` contains:

1. comment-only rejection for all four Task 6 source inputs;
2. crop mutations covering exact constants, pixel-ratio conversion,
   smooth-crop bound shifting, first-lost rejection, and exact previous-crop
   hold;
3. compositor mutations covering positive dimensions, top-left/Core Image
   conversion, `CIPixellate`, normalized scale, and crop-origin translation;
4. native preview mutations covering source identity, finite/deterministic
   actual time, bounded mask distance, 720 preview limit, atomic replacement,
   and returning decoded time;
5. TypeScript wrapper mutations covering validation-before-native, job ID,
   independent source/analysis URI checks, zero time, aspect allowlist, result
   URI, positive dimensions, and result time bounds.

Do not accept token presence alone. The mutation suite must execute and report
failure internally when each accepted source string is destructively changed.

## Required commands

Run from the repository root, in this order:

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
```

Also validate the Worker handoff:

```powershell
node --input-type=module -e "import { readFile } from 'node:fs/promises'; import YAML from 'yaml'; const d=YAML.parse(await readFile('agent_workspace/handoffs/T-108-worker.yaml','utf8')); if(d.task_id!=='T-108'||d.node!=='worker'||d.role!=='Worker'||d.status!=='success'||d.next_node!=='tester'||!Array.isArray(d.files_changed)||d.files_changed.length!==3||!Array.isArray(d.evidence)||d.evidence.length<4) process.exit(1); console.log('T-108 Worker handoff OK')"
```

Record exact exit codes and the readiness check count. Do not describe an
unrun command as passing.

## Decision

Write `agent_workspace/handoffs/T-108-tester.yaml`.

Use:

- `status: success`, `next_node: quality_gate` only if every required command,
  handoff validation, ID check, and mutation inspection passes;
- `status: failed`, `next_node: worker` if a reproducible implementation or
  test defect is found;
- `status: blocked`, `next_node: watchdog` only if the verification cannot be
  run because of a real environment or dependency blocker.

The handoff must include:

```yaml
task_id: T-108
node: tester
role: Tester
status: success|failed|blocked
summary: >-
  ...
input_files_read:
  - ...
files_changed:
  - agent_workspace/handoffs/T-108-tester.yaml
evidence:
  - "command: exit code and decisive result"
errors: []
risks:
  - Windows does not compile Swift or prove iPhone runtime behavior.
next_node: quality_gate|worker|watchdog
needs_human: false
human_question: ""
```

Do not modify `tasks/TASKS.yaml`, `STATE.md`, `LOG.md`, `INBOX.md`, any source,
any test, or the Worker handoff.
