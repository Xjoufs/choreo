# ArrangeUs Editor Implementation Plan

> Execute inline with superpowers:executing-plans. Preserve the current dirty tree and the existing four-role transaction.

**Goal:** Recreate the supplied mobile editing workspace and its core selection/drag workflow, not a separate mock app.

**Architecture:** Extend the existing FormationEditor with a workspace presentation used by the dedicated route. Reuse the production coordinate conversion, reducer, history and persistence. Keep legacy embedded editor defaults intact.

**Tech Stack:** Expo 54, React Native, TypeScript, react-native-svg, expo-haptics.

**Spec:** User-supplied IMG_8608.PNG / IMG_8611.PNG and 20.22-second ScreenRecording_09-23-2026 11-47-53_1.MP4 in C:/Users/zhou_/Downloads.

## Constraints
- Default dancer blue; selected white outline; one selection haptic.
- Stage centered; bottom formation pills and horizontal contextual tools; no fake premium/3D/music controls.
- Recognition code and original uploads are not modified by this editor task.
- Source, browser and physical-iPhone acceptance remain distinct. Do not spend EAS quota before local checks.

## Tasks
- [x] Inspect supplied recording and screenshots; capture pre-change evidence.
- [x] Add failing production-handler cases for explicit add mode, multi-drag, long press/box selection, release snapping and pinch zoom.
- [x] Extend FormationEditor / useFormationEditor with atomic group changes and workspace-only gestures.
- [x] Adapt FormationStageBackdrop and DancerMarker to rectangular workspace while preserving legacy defaults.
- [x] Replace dedicated route chrome with formation strip, save/video access and contextual tools.
- [x] Run behavioral tests and full verify:ios-input; inspect mobile browser at matching viewport if browser tooling permits.
- [x] Record limits and reference comparison; regenerate and execute four-role transaction including rollback hash verification.

## Observed completion of this increment

- 35/35 gesture/route tests; verify:ios-input 13/13 exit 0, sourceChanged=false.
- Browser: 440x956 and 375x667; group drag and one Undo; copy/Undo/Redo route recovery; saved 12 dancers/two formations survive home/reopen. Not native recognition evidence.
- Same combined transaction inputs: BASELINE 4 pass/41 fail (exit 1); MODIFIED 45 pass (exit 0); ROLLBACK 4 pass/41 fail (exit 1). Rollback command exit 0; all 141 pristine hashes restored; patch reapplied to disposable copy and matched.
- Existing four roles reopened; original media hashes unchanged. See root design-qa.md for bounded visual result and the remaining full-parity/device gates.

## Review focus
- Pinch during a drag cancels coordinate writes; zero/tiny geometry cannot move dancers.
- Blank tap never adds outside explicit addition mode; long press never deletes.
- Group movement is one history event, preserves spacing and does not change another formation.
- Selection/tool panels never alter the frozen pointer origin during a drag.
- Saved projects retain existing identities and recover after navigation; new native feedback still needs iPhone acceptance.

## Out of this increment
The onboarding photos/crew selection, 3D rendering, curved paths and music waveform engine are not falsely represented by nonfunctional buttons. The supplied editor workspace is the first implementation target.
