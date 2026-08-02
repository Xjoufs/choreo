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

## 2026-07-29 T-108 Task 6 preview stage approved

- Tester 04 returned `success -> quality_gate`.
- Quality Gate approves crop planning, privacy compositing, 720p preview,
  bridge validation, regression checks, and module-internal manifest access.
- T-108 remains open; full 2K export, audio, controller/store, UI,
  Photos/Files, and device acceptance are not complete.
- T-108 is `doing` / `orchestrator` while the native export packet is reviewed.

## 2026-07-29 T-108 Revision 07 routed to Tester 04

- Revision 07 makes `FocusManifestStore.jobDirectory` module-internal.
- The manifest readiness checker now rejects reintroducing `private`.
- Codex independently reran all four commands; all exit 0 and readiness is
  22/22.
- Published `dispatches/T-108-tester-04.md`.
- T-108 is `doing` / `tester`.

## 2026-07-29 T-108 Quality Gate found Swift access failure

- Fresh Quality Gate commands all exit 0; readiness reports 22/22.
- `FocusManifestStore.jobDirectory` is `private` but is called from
  `ChoreoVideoFocusModule.swift` in another file.
- Revision 06 is rejected because this is a deterministic Swift compile error
  not covered by the Windows checker.
- Published `dispatches/T-108-revision-07.md`.
- T-108 is `doing` / `worker`, retry count 8.

## 2026-07-28 T-108 Tester 03 passed

- Tester 03 returned `success -> quality_gate`.
- The original nested finite decoy and equivalent minimum/maximum decoys are
  rejected while the positive source passes.
- All four commands exit 0; readiness reports 22/22.
- T-108 is now `doing` / `quality_gate`.
- This evidence covers crop/compositor/720p preview regression only, not the
  remaining full 2K export, audio, Photos/Files, UI, or iPhone runtime scope.

## 2026-07-28 T-108 Revision 06 routed to Tester 03

- Revision 06 binds finite/min/max decoded time to one top-level guard and
  adds the reproducing nested-function decoy mutation.
- Codex independently reran the mutation suite and readiness; both pass and
  readiness remains 22/22.
- Published `dispatches/T-108-tester-03.md`.
- T-108 is `doing` / `tester`.

## 2026-07-28 T-108 Tester 02 found native time-scope bypass

- Tester 02 returned `failed -> worker`.
- The Revision 05 mutation matrix is accepted, and all four commands pass.
- An unrelated nested `actualTimeSeconds.isFinite` token can still satisfy the
  preview bridge checker after the real guard term is removed.
- Published `dispatches/T-108-revision-06.md`, limited to that checker scope
  and one reproducing decoy mutation.
- T-108 is `doing` / `worker`, retry count 7.

## 2026-07-28 T-108 Revision 05 routed to Tester 02

- Worker added the missing per-requirement Task 6 mutation matrix.
- Codex independently reran all four Windows commands; all exit 0 and native
  readiness reports 22/22.
- Published `dispatches/T-108-tester-02.md`.
- T-108 is `doing` / `tester`; no final Quality Gate decision has been made.

## 2026-07-28 T-108 Tester rejected incomplete mutation matrix

- Independent Tester returned `failed -> worker`.
- All four commands pass and native readiness reports 22/22.
- Revision 04 still lacks separate destructive cases for multiple crop,
  compositor, native bridge, and wrapper requirements.
- Published `dispatches/T-108-revision-05.md`; product source remains frozen.
- T-108 is `doing` / `worker`, retry count 6.

## 2026-07-28 T-108 independent Tester packet published

- Published `dispatches/T-108-tester-01.md`.
- Tester is read-only except for `handoffs/T-108-tester.yaml`.
- The packet requires four fresh commands, Worker handoff validation, all four
  Task 6 IDs, and inspection of the destructive mutation groups.
- T-108 remains `doing` / `tester`; no Quality Gate decision has been made.

## 2026-07-28 T-108 revision 04 directly completed; routed to Tester

- The user explicitly authorized Codex to replace the blocked external Worker.
- All four Task 6 readiness IDs and destructive fixture groups are present.
- The checker now rejects broken smooth-crop bounds, source identity, atomic
  preview replacement, validation ordering, aspect/job/URI guards, and
  malformed preview results.
- `test:video-focus`, `test:video-focus-native-check`,
  `check:video-focus-native`, and `typecheck` all exit 0.
- `agent_workspace/handoffs/T-108-worker.yaml` is present; T-108 is now
  `doing` / `tester`.
- Swift compilation and real-iPhone behavior remain unverified.

## 2026-07-28 T-108 blocked at Watchdog

- T-108 is `blocked` / `watchdog`; retry count is 5.
- Revision 04 produced no change to either required checker file and no Worker
  handoff.
- All four Task 6 check IDs remain absent. Native readiness still ends at Task
  4 despite exit 0.
- Product and bridge tests remain green, but the accepted preview behavior has
  no Task 6 readiness or mutation evidence.
- No Revision 05 was published because the same non-execution condition has
  repeated across five attempts.
- Unblock by replacing or correcting the external Worker and executing
  `dispatches/T-108-revision-04.md`.

## 2026-07-28 T-108 revision 03 bridge tests fixed; native checks rejected

- T-108 remains `doing` / `worker`; retry count is 4.
- Bridge tests now cover invalid request no-call behavior and malformed native
  responses; `test:video-focus` exits 0.
- All four product commands exit 0, but the native checker still ends at Task
  4 and contains no Task 6 positive checks or mutations.
- The two required checker files were unchanged, and the Worker handoff is
  missing for the fourth attempt.
- Product source and bridge tests are frozen. Active packet:
  `dispatches/T-108-revision-04.md`.
- Quality Gate modified governance files only.

## 2026-07-28 T-108 revision 02 product fixed; tests and checks rejected

- T-108 remains `doing` / `worker`; retry count is 3.
- Job ID validation, actual decoded-time return, finite/domain conversion,
  mask-sample distance bounding, and compositor output-dimension validation
  are present and accepted.
- `test:video-focus` still exits 1 because the bridge test was not changed.
- Both native commands exit 0 but still contain no Task 6 positive checks or
  mutations; readiness output ends at Task 4.
- The Worker handoff remains missing for the third attempt.
- Product source is frozen. Active packet:
  `dispatches/T-108-revision-03.md`.
- Quality Gate modified governance files only.

## 2026-07-28 T-108 revision 01 partially fixed and rejected

- T-108 remains `doing` / `worker`; retry count is 2.
- Pixel-space source and 9:16 crop geometry, fixed-size edge clamping,
  top-left/Core Image conversion, normalized mask scale, manifest source
  matching, force-unwrap removal, and atomic replacement are present.
- `test:video-focus` exits 1 because the old bridge test still expects a
  negative native timestamp to pass.
- The readiness script and mutation suite still contain no Task 6 checks even
  though both native commands exit 0.
- Invalid job IDs reach native, actual decoded time is not returned or safely
  converted, nearest face masks have no maximum distance, and compositor
  output dimensions are unchecked.
- The Worker handoff remains missing. Active packet:
  `dispatches/T-108-revision-02.md`.
- Quality Gate modified governance files only.

## 2026-07-28 T-108 subtask 01 rejected

- T-108 remains `doing` / `worker`; retry count is 1.
- The preview can silently render without masks when no face sample has an
  exact requested timestamp, and top-left boxes are not converted to Core
  Image coordinates.
- Source and 9:16 crops use normalized ratios as pixel ratios; a 1920x1080
  source probe produced 3.1605 instead of 1.7778.
- Lost preview history, source identity, wrapper validation, atomic output, and
  real Task 6 native mutation checks are incomplete.
- `test:video-focus-native-check` and `check:video-focus-native` exit 1; the
  required Worker handoff is missing.
- The active revision is `dispatches/T-108-revision-01.md`. No product code was
  modified by Quality Gate.

## 2026-07-27 T-107 closed; T-108 crop and preview dispatched

- T-107 completed protocol closeout through a no-Git Committer handoff.
- T-108 is now `doing` / `worker`.
- `dispatches/T-108-01.md` is limited to deterministic crop planning, shared
  frame privacy compositing, and local 720p JPEG preview.
- Full video export, audio, Photos, Files, routes, screens, and UI remain
  excluded from this packet.
- Swift/Core Image runtime and iPhone visual quality remain unverified.

## 2026-07-27 T-107 Quality Gate approved

- The corrected tracker allows multiple plausible bodies to reach the
  best/second-best ambiguity gate while preserving fail-closed loss behavior.
- Revision 03 adds all five required continuity-gate mutations and a correct
  structured Worker handoff.
- Fresh mutation tests, domain tests, native static checks, typecheck, and
  scoped diff check all exit 0.
- T-107 is `review` / `committer`; no Git action has been performed.
- T-108 remains `todo` / `orchestrator`.
- Swift runtime and real-iPhone evidence remain unverified.

## 2026-07-27 T-107 revision 02 source fixed; tests incomplete

- The multi-candidate tracker source now reaches best/second-best ambiguity
  comparison correctly.
- The required negative mutations for reintroduced early return, hardcoded
  second-best score, removed extraction, and reversed subtraction are absent.
- T-107 remains `doing` / `worker`, retry count 3. The active packet is
  `dispatches/T-107-revision-03.md`, limited to tests and handoff.
- T-108 remains `todo` / `orchestrator`.

## 2026-07-27 T-107 revision 01 not applied

- The Worker returned the unchanged original handoff.
- `FocusTargetTracker.swift` still has the rejected `count == 1` early return,
  and the mutation suite still requires it.
- T-107 remains `doing` / `worker`, retry count 2. The active packet is
  `dispatches/T-107-revision-02.md`.
- T-108 remains `todo` / `orchestrator`.

## 2026-07-27 T-107 packet 01 rejected

- Worker reported that no product change was needed, but the existing tracker
  still rejects every frame with multiple plausible bodies before comparing
  best and second-best scores.
- The current mutation suite explicitly requires that defective `count == 1`
  guard, so green tests do not prove the required ambiguity behavior.
- T-107 remains `doing` / `worker`, retry count 1. The active packet is
  `dispatches/T-107-revision-01.md`.
- T-108 remains `todo` / `orchestrator`; no iOS runtime claim was made.

## 2026-07-27 T-106 closed; T-107 external Worker dispatched

- T-106 completed protocol closeout through a Committer handoff that records a
  suggested commit message but performs no Git write action.
- T-107 is now the only active focused-video implementation task at
  `doing` / `worker`.
- `dispatches/T-107-01.md` asks the external Worker to reconcile the existing
  Vision analysis baseline against identity, privacy, review, and local
  correction requirements.
- Crop planning, compositing, preview, export, route, and UI remain excluded
  until T-108.
- Windows evidence still cannot establish Swift compilation or iPhone runtime
  behavior.

## 2026-07-27 T-106 Quality Gate approved

- Revision 03 Worker handoff parses as valid YAML and satisfies the structured
  completion fields.
- Fresh independent video-focus tests, native mutation tests, native static
  checks, typecheck, and handoff format checks all exit 0.
- T-106 is `review` / `committer`; no Git action has been performed.
- T-107 remains `todo` / `orchestrator` until T-106 completes its protocol
  closeout.
- Swift compilation, Vision runtime, and real-iPhone behavior remain
  unverified.

## 2026-07-27 T-106 revision 02 product checks pass; handoff rejected

- The `cancelJob`, progress event, response validation, available-module tests,
  and per-operation checker findings are resolved.
- All four required product commands and scoped diff check exit 0.
- `handoffs/T-106-worker.yaml` is not valid YAML because it mixes unquoted
  Markdown into the YAML document; protocol completion rules are not met.
- T-106 remains `doing` / `worker`, retry count 3. The active packet is
  `dispatches/T-106-revision-03.md`, which allows changing only the handoff.
- T-107 remains `todo` / `orchestrator`.

## 2026-07-27 T-106 revision 01 rejected

- Worker delivered the typed bridge and all required commands exit 0.
- Independent audit found that TypeScript sends `cancelJob` a string while the
  Swift module expects a `{ jobId }` dictionary.
- Required available-module, valid-response, malformed-response, progress
  listener, and per-operation mutation tests are absent despite the Worker
  handoff claiming the response paths were covered.
- T-106 remains `doing` / `worker`, retry count 2. The active packet is
  `dispatches/T-106-revision-02.md`.
- T-107 remains `todo` / `orchestrator`; no iOS runtime claim was made.

## 2026-07-27 External AI execution mode and T-106 revision

- Codex now publishes task packets, maintains governance state, independently
  reruns checks, and issues audit verdicts; external AI performs product
  implementation as Worker.
- Codex does not repair product code during audit. Worker does not edit
  governance state, task ordering, or protocol files.
- T-106 migration audit rejected the current result because the required
  `src/native/ChoreoVideoFocus.ts` app-facing bridge is missing, although all
  four existing Windows checks pass.
- T-106 remains the only active implementation task at `doing` / `worker` with
  retry count 1. Its active packet is
  `dispatches/T-106-revision-01.md`.
- T-107 remains `todo` / `orchestrator` and is not eligible for formal audit
  until T-106 is approved.
- T-104 and T-109 remain `todo` / `human`; no Windows result is iOS device
  evidence.

## 2026-07-19 T-106 independent focused-video Worker start

- T-106 through T-109 register an independent focused-person video feature chain, separate from formation analysis and T-105 visual redesign.
- T-104 remains the formation-engine device gate at `todo` / `human`; T-109 is the separate focused-video device gate at `todo` / `human`.
- T-106 is the only newly introduced `doing` task; T-107 through T-109 remain queued behind the explicit dependency chain.

## 2026-07-18 T-105 Midnight Theatre redesign ready for Tester

- The approved dark iOS media-studio redesign is implemented across the home, native editor chrome, formation stage, dancer markers, and timeline cards.
- Existing import, auto-analysis, explicit apply/review, editing, persistence, and `.dance` handlers were preserved; no new dependency or recognition behavior was added.
- Fresh 390 x 844 shared-layout inspection confirms a 390-pixel document width, above-the-fold import action, no browser console errors, and no scoring/benchmark or English eyebrow text.
- Typecheck, recognition regression, evaluation-config, iOS static test, and iOS readiness commands all exit 0.
- T-105 is at `review` / `tester`; T-104 remains unchanged at `todo` / `human` for native rendering and physical-device evidence.

## 2026-07-18 T-105 visual redesign returned to Worker (completed)

- The user rejected the first light cream/blue frontend after Tester success and approved the Midnight Theatre iOS media-studio direction.
- T-105 returned to `doing` / `worker` with retry count 1; that visual revision is now implemented and routed to Tester.
- The approved design and implementation plan are stored under `docs/superpowers/specs/` and `docs/superpowers/plans/`.
- T-104 remains unchanged at `todo` / `human`; Windows remains shared-layout evidence only.

## 2026-07-18 T-105 iPhone product frontend ready for test (superseded by visual review)

- Product scope is iPhone only; a dedicated iPad layout is deferred, and Windows is used only to inspect the shared React Native layout.
- The requested UI is the end-user product flow, not an internal engine scoring or benchmark surface.
- The home now leads directly from native video import into automatic analysis, then presents review/editing and save/export as one product journey.
- Native editor actions were reorganized for portrait width, user-facing analysis/review text was localized, and iOS debug surfaces were hidden.
- A 390 x 844 Windows layout inspection found no document-width overflow; all current type, regression, evaluation-config, and iOS static checks pass.
- Tester returned `success`, but the user subsequently rejected the visual quality and returned T-105 to Worker. Windows evidence covers shared layout only.
- T-104 remains unchanged at `todo` / `human` for real paired engine runs and physical-device acceptance.

## 2026-07-17 T-104 preliminary eight-clip batch prepared

- Eight external 1920x1080/30fps clips are inventoried in a sanitized preliminary manifest; raw video remains outside Git.
- Five clips are controlled core candidates. The edge-bystander, ten-person, and moving-camera/bystander clips are explicitly stress-only.
- Local contact-sheet review is complete for all eight clips; this does not replace detailed frame-level annotation.
- A validated annotation worklist now records suggested timestamps while leaving identity, foot point, occlusion/outside, formation, and transition labels pending.
- T-104 remains `todo` at `human`: five additional controlled clips, four required coverage categories, paired engine runs, and physical-device evidence are still missing.
- Apple Developer enrollment is under review, so EAS device registration cannot proceed yet.

## 2026-07-17 T-099~T-103 local integration complete; T-104 evidence pending

- T-099 through T-103 are complete in the local worktree: unified contract, two detector adapters, ambiguity-gated native tracking, explicit formation/transition review, `.dance` persistence, and the ten-case evaluation harness.
- Automatic output is stored as `preview` and cannot replace existing formations without an explicit apply action; formation history restores formations, markers, analysis metadata, and transitions atomically.
- Native `.dance` import/export now uses the system document picker, local file API, and share sheet; source videos remain external and must be reselected after file import.
- Fresh local verification passes typecheck, recognition/evaluation tests, evaluation-manifest tests, iOS static tests, and iOS readiness checks.
- T-104 remains at `human`: no engine winner and no production-ready claim until all ten external paired runs and one physical iOS device workflow are recorded.

## 2026-07-17 T-099~T-104 Native dual-engine integration registered

- The existing uncommitted MediaPipe native prototype is the baseline for incremental integration on `codex/recognition-calibration-candidates`.
- T-099 through T-103 cover the unified contract, two iOS engines, track-aware formation review states, benchmark tooling, and legacy-path documentation.
- T-104 remains the evidence gate for ten external videos and a physical iOS device; it must not be marked done from static checks or mock data.
- Until T-104 is complete, native automatic analysis remains experimental and no default production engine is selected.

## 2026-06-22 Six-Role Reasonix Subagent Skills Configured

- All 6 workflow roles are now available as Reasonix project-scope subagent skills at `.reasonix/skills/`:
  - `orchestrator` — schedules tasks, maintains STATE.md/LOG.md, writes handoff YAML
  - `worker` — executes one task from its task card, runs typecheck, writes handoff with evidence
  - `tester` — verifies Worker handoff against AC, runs typecheck/tests, outputs success/failed/blocked
  - `quality-gate` — cross-checks Tester/Worker handoffs against AC, decides approved/rejected/blocked
  - `committer` — compiles change summaries and conventional-commit messages (non-git mode)
  - `watchdog` — diagnoses stuck workflows (retry loops, missing fields, env/dep blocks)
- Each skill embeds the full protocol rules from `agent_workspace/PROTOCOL.md`: role boundaries, handoff format, route events, blocked rules, evidence requirements.
- Usage: `run_skill({ name: "orchestrator", arguments: "<task description>" })` or `/orchestrator <args>`.
- Agent ID mapping (PROTOCOL.md): Orchestrator=`orchestrator`, Worker=`worker`, Tester=`tester`, Quality Gate=`quality-gate`, Committer=`committer`, Watchdog=`watchdog`.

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
