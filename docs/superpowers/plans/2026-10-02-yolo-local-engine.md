# Local YOLO Engine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans. Steps use checkbox syntax for tracking.

**Goal:** Add a local iPhone YOLO26s-Pose engine with detection-driven identity tracking, preserving existing engines and project state.

**Architecture:** Bundle a pinned Core ML model. Adapt detections to the existing native pose contract, but give YOLO its own bounded-recovery tracker and sampling loop. Keep the existing formation/review pipeline and add explicit engine selection, cancellation, and provenance.

**Tech Stack:** Swift, Core ML, AVFoundation, Expo native modules, TypeScript, React Native, Node tests.

**Spec:** `C:/Users/zhou_/Documents/Visualizing Dance Choreography/docs/superpowers/specs/2026-10-02-yolo-local-engine-design.md`

## Global Constraints

- No inference server, uploads, runtime model downloader, or silent fallback.
- Engine `yolo26-pose`; marker source `ios-yolo26-pose`; model `yolo26s-pose`; 640 input, batch 1, FP16 initial target.
- Initial detection cadence 10 Hz video time; formation output retains 1 Hz. Recovery window 1 second video time.
- Legacy Vision/MediaPipe behavior, old exports, and production default remain unchanged.
- Work only in `.tmp-tests/yolo-local-engine-20261002/candidate`; preserve original bytes and unrelated dirty changes.
- No commit, push, EAS build, TestFlight upload, or automatic installation. Windows checks never substitute for Core ML execution or iPhone acceptance.

## Review Focus

- Detection and output cadence differ: loss at 0.2 seconds and recovery at 0.6 must remain visible at 1-second output.
- Crossing or a bystander must not create an identity swap or fill an expired selected target.
- A usable bounding box with missing ankles may preserve identity but cannot create a trusted foot position.
- Cancel then immediately retry: old cleanup and late responses must not affect the new request.
- A bundled model with an incompatible output contract must fail explicitly, not silently produce coordinates.

## Task 1: Snapshot and reproducible verification

**Files:** Transaction scripts/evidence under `.tmp-tests/yolo-local-engine-20261002`; no existing production edits.

**Interfaces:** `baseline/` and `candidate/` snapshots; `source-manifest.json` lists original bytes; `CHOREO_SOURCE_ROOT` selects the tested source with a shared test input.

- [ ] Copy tracked and relevant untracked source/config/assets to baseline and candidate; preserve model resources and dependency access.
- [ ] Record attachment SHA-256, original source manifest, and baseline test execution.
- [ ] Keep `MODIFIED_FILE.tar.gz`, `DIFF_FILE.patch`, `VERIFICATION.txt`, and executable `ROLLBACK.sh` as stable role paths. Rollback restores a separate candidate copy from sibling pristine archive.

## Task 2: Model resource and actual output contract

**Files:** Candidate `modules/choreo-pose/ios/Resources`, model manifest and reproduction instructions; model checks in a new focused test.

**Interfaces:** One pinned Core ML resource plus machine-readable input/output shape, dtype, coordinate convention, export options, licenses, original/export SHA-256.

- [ ] Find the official `yolo26s-pose` weight/export. Inspect its actual format before choosing a decoder; prefer official reproducible Core ML output over an unverified third-party conversion.
- [ ] Download into an isolated preparation directory; record exact source and hashes. Do not install global dependencies.
- [ ] Inspect metadata/shape, package integrity, input dimensions, precision, and deployment compatibility. If conversion/native execution cannot run here, record that exact limitation without inventing success.
- [ ] Make model resource validation fail for missing/corrupt/incompatible resource and pass only for the real inspected artifact. No dummy model.

## Task 3: Native YOLO detector, tracking and cancellation

**Files:** Candidate `modules/choreo-pose/ios/NativePoseModels.swift`, `ChoreoPoseModule.swift`, `ChoreoPose.podspec`; new `YOLOPoseDetector.swift`, `YOLOIdentityTracker.swift`, support files only if needed; focused native behavior tests.

**Interfaces:** Extend `DetectionObservation` with defaulted optional `footPointSource: String?` and `footPointConfidence: Double?`. `YOLOPoseDetector` implements `NativePoseDetector`. Native analysis accepts optional `requestId`; synchronous `cancelAnalysis(requestId)` signals a thread-safe request-specific token. New tracker consumes `[DetectionObservation]`, timestamp, image size, selected points and produces `NativePoseTrackingResult`.

- [ ] Write behavior tests for unique first-frame seeding, one-to-one association, bounded loss/recovery, expiry, ambiguity, poor ankles and queued output events. Preserve red evidence before implementation.
- [ ] Implement model loading and letterbox inverse mapping from Task 2's actual output contract, with explicit unsupported/missing-model errors.
- [ ] Implement detection-driven tracker without Vision gating; output all selected IDs even while lost. Never count predictions as observed positions.
- [ ] Add dedicated sequential YOLO video path (10 Hz detector, existing requested output rate); accumulate inter-output events and preserve final pending events.
- [ ] Implement cancellable request lifecycle, checking before/after inference; preserve legacy callers without request IDs and isolate retries.
- [ ] Run native tests where supported; distinguish executable tests from source-contract checks and record missing Swift/iOS runtime separately.

## Task 4: TypeScript bridge and persistence

**Files:** Candidate `src/types/nativePose.ts`, `src/native/ChoreoPose.ts`, `src/services/projectStorage.ts`, `src/types/formationMarker.ts`, `src/cv/autoFormationAnalysis.ts`; new `tests/yoloNativeContract.test.mjs`.

**Interfaces:** `NativePoseEngine` adds `yolo26-pose`; new optional request ID/cancel method; `cancelNativePoseAnalysis(requestId): void`; `getNativePoseEngineLabel(engine): string`; optional foot quality fields on person and candidate; separate YOLO diagnostics (no fabricated Vision count).

- [ ] Write production-module tests that normalize and round-trip YOLO engine/model/foot quality/diagnostics, preserve legacy records, reject incompatible engine responses, and keep uncertain positions out of trusted formations.
- [ ] Run against pristine source and save failure output. Implement exact mapping and backward-compatible optional fields, without changing the two-engine comparison tuple.
- [ ] Test cancelled/unknown requests and module unavailability without creating fake YOLO results. Save green output.

## Task 5: App selection and lifecycle

**Files:** Candidate `src/hooks/useAutoFormationAnalysis.ts`, `src/screens/GuidedProjectEditor.tsx`, relevant existing analysis-entry component; new `tests/yoloEngineSelection.test.mjs`.

**Interfaces:** Controller exposes selected `engine`, `setEngine(engine)` and existing `engineLabel`. One request snapshots engine/video/target points/request ID. Hook uses Task 4 cancellation helper.

- [ ] Test choosing YOLO sends the actual engine, changing selection preserves existing analysis, selection is disabled during active runs, and cancel/retry cannot accept stale results.
- [ ] Add compact selection to existing analysis UI, preserving production default. Do not redesign editor or silently replace existing results.
- [ ] Make cancel signal native work and retain existing JS run-token protection. Exercise cancel then immediate retry and project replacement.
- [ ] Run focused tests and typecheck, then verify actual rendered controls when browser access permits.

## Task 6: Integration, review and transaction verification

**Files:** Candidate `scripts/check-ios-native.mjs`, relevant test scripts, candidate `docs/development-workflow.html`; transaction ledger and stable four roles.

- [ ] Integrate model checks and new tests into appropriate existing gates without weakening legacy assertions.
- [ ] Run `npm.cmd run verify:ios-input` in the candidate with byte-level source snapshots and literal logs; fix failures and rerun the complete gate.
- [ ] Obtain independent code review of the combined diff; correct important findings with regression tests.
- [ ] Execute the same focused suite on baseline, candidate, and a separate candidate restored by `ROLLBACK.sh`. Compare restored hashes to original and verify the patch reconstructs candidate bytes.
- [ ] Reopen all four role files, record actual results and remaining model/native/device gates in candidate workflow HTML; preserve all original source hashes.
- [ ] Report candidate path, exact changed engine/branches, baseline/modified/rollback behaviors and clear limits. Do not claim same-video recognition success without original video and new iPhone evidence.

## Execution decision

The user's confirmation follows the offered "confirm design, directly implement" action. Proceed without another planning approval loop. Independent model preparation and native/TypeScript work may run concurrently with disjoint file ownership; integrate and review before the whole-source verification. Preserve evidence instead of deleting the workspace at finish.
