# T-108 Revision 04 Audit

Verdict: blocked

## Blocking condition

The external Worker did not execute Revision 04:

- `scripts/check-video-focus-native.mjs` is unchanged;
- `tests/checkVideoFocusNative.test.mjs` is unchanged;
- `agent_workspace/handoffs/T-108-worker.yaml` does not exist;
- none of the four required Task 6 check IDs exists in either checker file.

This is the fifth T-108 delivery attempt with the same missing Task 6 checker,
mutation suite, and Worker handoff condition. Reissuing another equivalent
revision packet would not create meaningful progress.

## Current verified state

- Product source corrections remain present.
- Bridge and crop tests pass.
- Typecheck passes.
- The two native commands exit 0 only for the existing Task 4 checks.
- Readiness output still ends at `Task 4 native scope`.
- No Task 6 readiness or mutation evidence exists.
- No product, test, checker, or handoff change was delivered in Revision 04.

## Independent verification

| Command | Exit | Result |
|---|---:|---|
| locate and parse `T-108-worker.yaml` | 1 | missing |
| search four Task 6 check IDs | 1 | none found |
| `npm.cmd run test:video-focus` | 0 | pass |
| `npm.cmd run test:video-focus-native-check` | 0 | legacy checks only |
| `npm.cmd run check:video-focus-native` | 0 | report ends at Task 4 |
| `npm.cmd run typecheck` | 0 | pass |

## Unblock conditions

Use a different or corrected Worker that:

1. reads `agent_workspace/dispatches/T-108-revision-04.md`;
2. changes exactly the two checker files;
3. creates the required Worker handoff;
4. produces readiness output containing all four Task 6 labels;
5. passes every required mutation and verification command.

After a new Worker actually changes those files, return T-108 to
`doing / worker` and restart Quality Gate review.

## Evidence limitations

- Windows does not compile or execute Swift/Core Image.
- T-109 physical-iPhone acceptance remains unavailable until T-108 has valid
  Task 6 evidence and later export/UI packets are implemented.

## Next route

`blocked -> watchdog`
