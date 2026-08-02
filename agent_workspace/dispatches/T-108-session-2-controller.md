# T-108 Session 2 - Bridge, Persistence, and Controller

## Role

Implement only Task 2 from
`docs/superpowers/plans/2026-07-30-t108-video-focus-completion.md`.
This session depends on Session 1.

## Prerequisite gate

Before editing:

1. Read `agent_workspace/dispatches/T-108-session-1-native-export.md`.
2. Confirm `git log` contains a completed Session 1 commit named
   `Implement native video focus export`.
3. Confirm the native module exposes `exportVideo` and `deleteJob`.

If any prerequisite is missing, return `BLOCKED` without modifying files.

## Read first

- `AGENTS.md`
- `docs/superpowers/specs/2026-07-29-t108-video-focus-completion-design.md`
- `docs/superpowers/plans/2026-07-30-t108-video-focus-completion.md`
  - Read `Global Constraints`, `File Responsibility Map`, and `Task 2`.
- `src/native/ChoreoVideoFocus.ts`
- `src/features/videoFocus/types.ts`
- `src/features/videoFocus/jobState.ts`
- Existing `tests/videoFocus*.test.ts`

## Workspace rules

- Work in the existing branch and dirty worktree.
- Do not reset, clean, stash, revert, amend, or overwrite unrelated changes.
- Do not edit native Swift, app routes, UI, acceptance docs, or workflow state.
- Follow test-driven development.

## Allowed product write scope

- Modify `src/native/ChoreoVideoFocus.ts`
- Modify `src/features/videoFocus/jobState.ts`
- Create `src/features/videoFocus/storage.ts`
- Create `src/features/videoFocus/useVideoFocusJob.ts`
- Create `tests/videoFocusNativeBridge.test.ts`
- Create `tests/videoFocusStorage.test.ts`
- Modify only the `test:video-focus` script portion of `package.json`

Everything else is frozen.

## Required outcome

Implement the exact Task 2 interfaces from the plan:

- strict unknown-result normalization for export;
- TypeScript export rejection before native invocation when mandatory review is
  unresolved;
- safe `deleteJob` wrapper;
- storage key `choreostage.video-focus.jobs.v1`;
- small persisted job metadata only;
- no formations, `.dance`, embeddings, raw frames, or project helpers;
- reducer restore, correction, preview, progress, retry, and reset actions;
- `useVideoFocusJob` lifecycle, active-job progress filtering, background
  checkpoint cancellation, retryable export, and deterministic cleanup.

Keep exact export literals: `2560`, `"mosaic"`, and `true`.

## Verification

Run with full output:

```powershell
npm.cmd run test:video-focus
npm.cmd run test:video-focus-native-check
npm.cmd run typecheck
```

All must exit `0`. Run `git diff --check` for the allowed files.

## Commit

Stage only the allowed files and commit:

```powershell
git commit -m "Add resumable video focus controller"
```

Do not push.

## Return contract

Return:

- status;
- commit hash;
- exact changed files;
- verification commands and exit codes;
- storage payload summary;
- self-review findings;
- explicit unverified iPhone boundary;
- the instruction: Session 3 may start only if status is `DONE`.
