# ChoreoStage Stop-Loss Consolidation Design

## Decision

ChoreoStage will ship as one iPhone product: import a dance video, generate reviewable formation and transition suggestions, let the user correct them, and save or reopen the choreography project.

The focused-person auto-reframe feature and the Web/Docker recognition stack leave the active product. Their complete pre-consolidation state is recoverable from checkpoint commit `89d70f9`; no duplicate archive directory will be maintained.

## Product Boundary

The retained user journey is:

1. Import a local dance video on iPhone.
2. Run native formation analysis.
3. Review ambiguous identities, formations, and transitions before applying them.
4. Edit dancer positions and transition paths.
5. Save, export, import, and reopen `.dance` project data while keeping source video external.

The following are explicitly out of scope:

- `/focus-video`, target selection, privacy mosaic, vertical reframing, and focused-video export.
- Docker YOLO Pose, browser MediaPipe inference, marker-batch Docker recognition, and Web-only AI debugging.
- Android product delivery, a separately maintained Web editor, or new workflow automation.
- Selecting a production pose engine without T-104 real-video and physical-iPhone evidence.

## Active Architecture

- Expo Router keeps the home, editor, formation viewer, and settings routes only.
- `StudioEditor.tsx` is the single editor implementation for iPhone and Windows shared-layout preview. The platform-specific `StudioEditor.web.tsx` is removed.
- `modules/choreo-pose` remains the only local native analysis module. Apple Vision and MediaPipe stay behind the existing shared contract until T-104 chooses a default engine from paired device evidence.
- Formation state, transition review, edit history, stage calibration, and `.dance` persistence remain the domain core.
- Playback moves from deprecated `expo-av` and custom native/Web dispatch to one `expo-video` adapter. Existing marker and editor controls remain application UI layered over that adapter.

## Deletion and Simplification Rules

- Remove focused-video routes, TypeScript feature code, native module, package dependency, scripts, tests, runbooks, and product copy.
- Remove the Docker recognition service and only those Web/legacy CV modules, components, tests, dependencies, and scripts proven unused after the Web-specific editor is removed.
- Remove the six-role Reasonix skills and `agent_workspace` workflow ledger. Replace all current-status duplication with one short `docs/product-status.md` containing the product boundary, the T-104 human gate, verification commands, and the checkpoint commit.
- Remove root status documents that duplicate `README.md` or `docs/product-status.md`. Historical rationale remains available through Git.
- Do not refactor unrelated formation-domain code. Every retained product behavior must keep its current public contract unless removal of a retired path makes that contract unreachable.

## Verification and Acceptance

The consolidation is accepted only when all of the following are true:

- No active route, dependency, source import, test script, or README instruction references focused-video, Docker recognition, browser MediaPipe, `expo-av`, Reasonix roles, or `agent_workspace`.
- `npm.cmd run typecheck`, the reduced formation-recognition suite, project persistence tests, `npm.cmd run test:ios-native-check`, `npm.cmd run check:ios-native`, and `npx.cmd expo export --platform web --output-dir .tmp-web-export` pass.
- A Windows browser inspection confirms that the shared editor still renders at 390 x 844 without horizontal overflow; this is layout evidence only.
- The home flow still imports a video and enters the editor; existing project load, `.dance` import/export, formation review, manual edit, save, and reopen handlers remain reachable.
- T-104 remains explicitly incomplete until paired real-video engine runs and one signed physical-iPhone workflow are recorded. Windows checks never satisfy that gate.

## Delivery Sequence

1. Preserve the pre-consolidation state in checkpoint commit `89d70f9`.
2. Remove the second product and workflow ledger before touching the retained editor.
3. Remove legacy Web/Docker recognition and prove the native formation path still typechecks and tests.
4. Migrate playback to `expo-video` with a focused regression test.
5. Consolidate documentation and run the complete Windows-verifiable acceptance set.

No new feature work begins after consolidation. The next product milestone is T-104 physical-device evidence; if Apple signing and a registered iPhone remain unavailable, development pauses rather than expanding static substitutes.
