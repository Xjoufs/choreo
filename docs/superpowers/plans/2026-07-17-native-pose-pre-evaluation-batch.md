# Native Pose Eight-Clip Pre-Evaluation Batch Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the eight externally supplied clips into a validated preliminary evaluation and annotation batch without weakening the ten-video production acceptance gate.

**Architecture:** Keep raw media outside Git. Commit a sanitized batch manifest and annotation worklist, validate both with a focused Node test, and record partial T-104 evidence while leaving the task at the human evidence gate.

**Tech Stack:** JSON, CSV, Node.js assertions, existing npm scripts, file-backed `agent_workspace` workflow.

## Global Constraints

- Do not copy raw videos into the repository.
- Do not store the user's absolute Desktop path in versioned files.
- Keep the official ten-case manifest and acceptance thresholds unchanged.
- Classify clips outside the fixed-camera or eight-person scope as stress-only.
- Do not select a production engine from preliminary evidence.

---

### Task 1: Add a validated preliminary batch contract

**Files:**
- Create: `tests/nativePosePreEvaluationConfig.test.mjs`
- Create: `docs/native-pose-pre-evaluation-config.json`
- Create: `docs/native-pose-pre-evaluation-worklist.csv`
- Modify: `package.json`

**Interfaces:**
- Consumes: eight external MP4 filenames, metadata, and user-provided notes.
- Produces: an eight-asset sanitized manifest and one annotation worklist row per asset.

- [x] Write a failing Node assertion test that requires eight unique external assets, five visually reviewed core candidates, three stress-only assets, valid durations, bounded core dancer counts, explicit stress exclusions, and matching CSV rows.
- [x] Run `node tests/nativePosePreEvaluationConfig.test.mjs` and verify it fails because the manifest is absent.
- [x] Add the minimal JSON manifest and CSV worklist.
- [x] Add the new assertion to `test:native-evaluation-config`.
- [x] Run `npm.cmd run test:native-evaluation-config` and verify both manifest checks pass.

### Task 2: Document preliminary use without changing acceptance

**Files:**
- Modify: `docs/recognition-evaluation-runbook.md`
- Modify: `agent_workspace/tasks/T-104.md`
- Modify: `agent_workspace/tasks/TASKS.yaml`
- Modify: `agent_workspace/STATE.md`
- Modify: `agent_workspace/LOG.md`
- Modify: `agent_workspace/INBOX.md`

**Interfaces:**
- Consumes: the validated preliminary batch classification.
- Produces: synchronized project and workflow status that distinguishes received preliminary assets from complete paired evidence.

- [x] Document the five-core/three-stress batch and annotation order in the runbook.
- [x] Record T-104 partial evidence while keeping `status: todo` and `current_node: human`.
- [x] Synchronize STATE, LOG, INBOX, and the task card without claiming engine or device completion.

### Task 3: Verify the batch integration

**Files:**
- Verify all files changed by Tasks 1 and 2.

**Interfaces:**
- Consumes: the new manifest, worklist, tests, docs, and workflow records.
- Produces: fresh verification evidence only; no commit or cloud/device action.

- [x] Run `npm.cmd run test:native-evaluation-config`.
- [x] Run `npm.cmd run typecheck`.
- [x] Run `npm.cmd run check:ios-native`.
- [x] Run `git diff --check` and confirm only existing line-ending warnings remain.
- [x] Inspect the final diff to ensure no raw media or absolute Desktop path is present.

### Task 4: Perform local contact-sheet review

**Files:**
- Modify: `docs/native-pose-pre-evaluation-config.json`
- Modify: `docs/native-pose-pre-evaluation-worklist.csv`
- Modify: T-104 workflow records from Task 2

- [x] Extract 28 bounded keyframes into the ignored local evaluation directory.
- [x] Review all eight contact sheets without uploading raw media.
- [x] Reclassify `case1.mp4` as stress-only because non-target people remain visible at the frame edges.
- [x] Record visual coverage notes while keeping detailed human annotations pending.
