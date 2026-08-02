# T-108 Session 1 - Native 2K Export

## Role

Implement only Task 1 from
`docs/superpowers/plans/2026-07-30-t108-video-focus-completion.md`.
This is the first of four sequential sessions.

## Read first

- `AGENTS.md`
- `docs/superpowers/specs/2026-07-29-t108-video-focus-completion-design.md`
- `docs/superpowers/plans/2026-07-30-t108-video-focus-completion.md`
  - Read `Global Constraints`, `File Responsibility Map`, and `Task 1`.
- `agent_workspace/tasks/T-108.md`
- `agent_workspace/audits/T-108-task6-approved.md`
- Current files under `modules/choreo-video-focus/ios`
- `scripts/check-video-focus-native.mjs`
- `tests/checkVideoFocusNative.test.mjs`

## Workspace rules

- Work in the existing branch and dirty worktree. Do not reset, clean, stash,
  revert, or overwrite changes you did not make.
- Task 6 preview is approved. Preserve it.
- Do not start Sessions 2-4 or edit their files.
- Follow test-driven development: add failing readiness/mutation tests before
  native export implementation.

## Allowed product write scope

- Create `modules/choreo-video-focus/ios/FocusRenderer.swift`
- Modify `modules/choreo-video-focus/ios/FocusFrameCompositor.swift`
- Modify `modules/choreo-video-focus/ios/FocusManifestStore.swift`
- Modify `modules/choreo-video-focus/ios/FocusJobRegistry.swift`
- Modify `modules/choreo-video-focus/ios/ChoreoVideoFocusModule.swift`
- Modify `scripts/check-video-focus-native.mjs`
- Modify `tests/checkVideoFocusNative.test.mjs`

Everything else is frozen except a task-specific report file if needed.

## Required outcome

Implement the complete Task 1 contract from the plan:

- source-ratio and 9:16 H.264 MP4 output;
- positive even dimensions, no upscaling, long edge at most 2560;
- shared `FocusFrameCompositor`;
- per-export-frame Vision face safety pass;
- original audio timeline preservation;
- real export progress;
- cancellation and partial-file removal;
- atomic `.partial.mp4` to final MP4 completion;
- containment-safe `deleteJob`;
- Swift and TypeScript bridge exposure readiness checks;
- one destructive mutation per load-bearing guarantee.

Do not claim Swift compilation or iPhone runtime evidence on Windows.

## Verification

Run with full output:

```powershell
npm.cmd run test:video-focus-native-check
npm.cmd run check:video-focus-native
npm.cmd run test:video-focus
npm.cmd run typecheck
```

All must exit `0`. Run `git diff --check` for the allowed files.

## Commit

Stage only the seven allowed product files and commit:

```powershell
git commit -m "Implement native video focus export"
```

Do not push.

## Return contract

Return:

- status: `DONE`, `DONE_WITH_CONCERNS`, `NEEDS_CONTEXT`, or `BLOCKED`;
- commit hash;
- exact changed files;
- each verification command and exit code;
- concise self-review findings;
- explicit unverified boundary: Swift compilation and iPhone runtime;
- the instruction: Session 2 may start only if status is `DONE`.
