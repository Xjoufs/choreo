# T-108 Tester Packet 02 - Verify Revision 05 mutation completion

## Role and boundaries

You are the independent `Tester`. Read:

- `agent_workspace/PROTOCOL.md`
- `agent_workspace/EXTERNAL_AI_WORKFLOW.md`
- `agent_workspace/tasks/T-108.md`
- `agent_workspace/dispatches/T-108-revision-04.md`
- `agent_workspace/dispatches/T-108-revision-05.md`
- `agent_workspace/audits/T-108-tester-01-audit.md`
- `agent_workspace/handoffs/T-108-tester.yaml`
- `agent_workspace/handoffs/T-108-worker.yaml`

Do not modify source, tests, checkers, task state, audits, dispatches, or other
governance. Your only allowed write is:

- `agent_workspace/handoffs/T-108-tester.yaml`

## Verification

Independently confirm every missing case from
`audits/T-108-tester-01-audit.md` now has its own executable destructive
mutation in `tests/checkVideoFocusNative.test.mjs`.

For each mutation group, verify:

- `replaceRequired` fails if its accepted-source needle is absent;
- the mutation is applied to the correct real source input;
- the expected Task 6 check ID is asserted false;
- comment or unrelated-function decoys cannot satisfy the check;
- no accepted product source was changed to accommodate the checker.

Run:

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run typecheck
```

Readiness must report 22/22 and visibly include all four Task 6 IDs.

Validate the Revision 05 Worker handoff parses, names exactly the three allowed
files, includes all four command results, and routes to `tester`.

## Result

Overwrite `agent_workspace/handoffs/T-108-tester.yaml`:

- pass: `status: success`, `next_node: quality_gate`;
- reproducible defect: `status: failed`, `next_node: worker`;
- real environment blocker: `status: blocked`, `next_node: watchdog`.

Include exact evidence and preserve the statement that Windows does not compile
Swift or prove iPhone runtime behavior.

