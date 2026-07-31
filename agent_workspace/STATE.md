# STATE

## 2026-07-31 T-108 A1 Windows and EAS-input gate complete

- Sessions 1, 2, and 3 each returned `DONE`; the required commits
  `878ab25`, `657cc33`, and `f2086a9` are present.
- All eight required Windows code/test commands exited 0.
- Expo public config resolved the Media Library plugin, photo-library
  permission strings, `com.choreostage.app`, and the EAS project ID.
- iOS autolinking resolved `choreo-video-focus` to pod
  `ChoreoVideoFocus` and module `ChoreoVideoFocusModule`.
- EAS CLI `20.3.0` is available, and the `development` profile is an internal
  development-client build with `ios.simulator: false`.
- T-108 is `done` at the A1 boundary. No signed build was started, and no Swift
  compilation or iPhone runtime/media-quality result was produced.
- T-109 remains `todo` / `human`; its real-iPhone fixtures, privacy, identity,
  media, performance, heat, persistence, and interruption checks are recorded
  in `docs/ios-focused-person-video-runbook.md`.

## 2026-06-22 T-090 Web Marker Right-Click Hotfix

- T-090 is registered in `agent_workspace/tasks/TASKS.yaml` with a task card and handoff.
- Web progress-bar marker creation now uses a native `contextmenu` listener and `clientX` to track-rect mapping instead of relying on React Native Web `locationX`.
- The progress bar has a larger hit area while keeping the visual track compact.
- Docker recognition fetch failures now explain that the local service at `localhost:8787` is not responding and show the run command.
- Host Docker Desktop is currently not running; `docker ps` reports a missing `dockerDesktopLinuxEngine` pipe.

## 2026-06-22 T-086~T-089 Timeline Marker Batch AI

- T-086 through T-089 are registered in `agent_workspace/tasks/TASKS.yaml` with task cards and handoffs.
- Web progress bar now supports right-click formation markers while preserving left-click/drag seek.
- Markers persist with the project and can be batch-processed through Docker YOLO Pose.
- Batch AI creates reviewable draft formations per marker; marker-generated drafts require user confirmation before the marker moves to `done`.
- Native remains unchanged; this is Web-first and Docker-first.

## 2026-06-22 T-082~T-085 Web Productization Batch

- T-082 through T-085 are registered in `agent_workspace/tasks/TASKS.yaml` and have task cards plus worker handoffs.
- Web Studio now emphasizes the stage as the main workspace, adds workflow/save status, and keeps AI Inspector as a right-side operation/status area.
- Confirming AI candidates clears temporary AI state and returns the user to manual formation editing.
- Four-point calibration now has a quality gate for crossed, too-small, too-close, invalid, and out-of-bounds point sets.
- Recognition evaluation now supports run records for the existing 3-video / 15-frame acceptance set.
- Native direction is documented as viewer-first; Native should depend on Web exports and should not run Docker AI in the next phase.

## 2026-06-22 T-081 Docker AI Recognition Convergence

- T-081 is complete and registered in `agent_workspace/tasks/TASKS.yaml`.
- Docker YOLO Pose remains the Web AI priority engine; MediaPipe is an explicit fallback.
- The `raw 4 -> accepted 1` regression was fixed by degrading calibrated out-of-bounds candidates to approximate raw-image placement instead of collapsing them into the same stage corner.
- AI Inspector now warns when calibrated projection is unstable and suggests recalibrating in the documented four-point order.
- Verification completed: `npm.cmd run test:recognition-evaluation` exit 0, `npm.cmd run typecheck` exit 0, `rtk proxy git diff --check` exit 0.
- Local Expo Web and Docker service endpoints were not reachable at final check; restart them before the next browser/manual regression.

## 2026-06-20 T-071~T-076 Recognition Convergence

- Local batch T-071~T-076 is in Quality Gate and PR update flow.
- Product stance remains manual formation editor + AI candidate assistance, not full automatic tracking.
- Canonical recognition evaluation utility: `src/cv/recognitionEvaluation.ts`; legacy `src/utils/recognitionEvaluation.ts` is a compatibility re-export.
- Verification completed: `npm.cmd run test:recognition-evaluation` exit 0, `npm.cmd run typecheck` exit 0, localhost web HTTP check 200.
- Full browser/video manual regression still requires real local video assets and remains the next T-078/T-079 acceptance step.

✅ **Phase 6: Product Pivot — 全部完成** (2026-06-19)

AI 团舞扒谱编辑器 MVP 已交付。
T-048 到 T-059 全部 done。

远程仓库：`https://github.com/Xjoufs/choreo`

最终 typecheck: `npx tsc --noEmit` exitCode=0
