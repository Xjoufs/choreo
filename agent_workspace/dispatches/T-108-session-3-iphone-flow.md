# T-108 Session 3 - Dedicated iPhone Flow

## Role

Implement only Task 3 from
`docs/superpowers/plans/2026-07-30-t108-video-focus-completion.md`.
This session depends on Sessions 1 and 2.

## Prerequisite gate

Before editing, confirm `git log` contains:

- `Implement native video focus export`
- `Add resumable video focus controller`

Confirm `useVideoFocusJob.ts`, `storage.ts`, `exportVideo`, and `deleteJob`
exist and relevant Task 2 tests pass. Otherwise return `BLOCKED` without
modifying files.

## Read first

- `AGENTS.md`
- `docs/superpowers/specs/2026-07-29-t108-video-focus-completion-design.md`
- `docs/superpowers/plans/2026-07-30-t108-video-focus-completion.md`
  - Read `Global Constraints`, `File Responsibility Map`, and `Task 3`.
- `src/hooks/useVideoPicker.ts`
- `src/components/video/VideoPlayer.tsx`
- `src/features/videoFocus/geometry.ts`
- `src/features/videoFocus/useVideoFocusJob.ts`
- `app/index.tsx`
- `app/_layout.tsx`
- `app.json`

## Workspace rules

- Work in the existing branch and dirty worktree.
- Preserve the formation-analysis home entry and `/editor` behavior.
- Do not reset, clean, stash, revert, amend, or overwrite unrelated changes.
- Do not edit native Swift, controller internals, acceptance docs, or workflow
  state.
- Follow test-driven development.

## Allowed product write scope

- Create `app/focus-video.tsx`
- Create `src/features/videoFocus/FocusVideoScreen.tsx`
- Create `src/features/videoFocus/FocusVideoCanvas.tsx`
- Create `src/features/videoFocus/FocusProgressCard.tsx`
- Create `src/features/videoFocus/FocusReviewTimeline.tsx`
- Create `src/features/videoFocus/FocusExportPanel.tsx`
- Create `tests/videoFocusIsolation.test.mjs`
- Modify `app/index.tsx`
- Modify `app/_layout.tsx`
- Modify `app.json`
- Modify `package.json`
- Modify `package-lock.json`

Everything else is frozen.

## Required outcome

Implement the full Task 3 flow:

- independent `单人跟拍` home entry and `/focus-video` route;
- video import with visible 10-minute limit;
- contain-aware target tap, visible selection, and confirmation;
- actual analysis/preview/export phase and processed-time display;
- mandatory review navigation and target correction;
- source and 9:16 preview/export;
- `最高 2K · 保留原声音` copy;
- Photos save via `expo-media-library`;
- Files share via `expo-sharing`;
- save/share failure or cancellation retains the completed output;
- Web inspection state never claims native processing ran.

The feature must remain isolated from formation and `.dance` business state.

## Verification

Run with full output:

```powershell
node tests/videoFocusIsolation.test.mjs
npm.cmd run test:video-focus
npm.cmd run typecheck
```

Inspect home and `/focus-video` at 390x844 on the Windows Web inspection
surface. Record screenshot paths or an exact inspection note. Run
`git diff --check` for the allowed files.

## Commit

Stage only the allowed files and commit:

```powershell
git commit -m "Add iPhone video focus workflow"
```

Do not push.

## Return contract

Return:

- status;
- commit hash;
- exact changed files;
- verification commands and exit codes;
- 390x844 inspection evidence;
- self-review findings;
- explicit statement that Web did not run native Vision or export;
- the instruction: Session 4 may start only if status is `DONE`.
