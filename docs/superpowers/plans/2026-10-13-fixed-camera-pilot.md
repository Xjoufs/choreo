# Fixed-camera policy and studio-05 pilot implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for native execution after plan review. Do not create another worktree or change existing research.

**Goal:** Register the confirmed studio split, preserve the legacy suite, and provide a local tracklet-level ground-truth pilot for studio-05 before opening other studio annotation sessions.

**Architecture:** A new versioned policy and isolated Python research package under `tools/research/fixed-camera/`. The package authorizes an asset before reading video bytes, builds tracklets from real detections, and stores editable annotation operations separately from frozen predictions. Nothing imports these modules into the RN/iPhone product.

**Tech Stack:** Python; existing YOLO WSL and Windows OSNet runtimes; a separate BoxMOT environment; a local desktop UI. Existing environments are not upgraded in place.

**Spec:** `C:\Users\zhou_\Documents\Visualizing Dance Choreography\docs\superpowers\specs\2026-10-13-fixed-camera-tracking-design.md`, amended by the user's studio grouping and non-target requirements on 2026-10-13.

## Global constraints

- Main repository only. Preserve unrelated dirty changes and all legacy artifacts. No commit, push, device build or release.
- Legacy case partitions remain unchanged; fixed-camera scope excludes 1341_raw and case6 without reclassifying their historical partitions.
- Studio development: studio-01/03/05. Studio sealed: studio-02/04. Old sealed case2/4/5/7/8 remain closed. No sealed pixel, label or score access.
- Only studio-05 is enabled for the new annotation pilot. Unlocking studio-01/03 requires an explicit later user confirmation, not a successful test or export.
- Declared K and notes are unverified. studio-01 has literal `<K>` and therefore `declaredK=null`; its note mentioning four main dancers does not resolve that field.
- Roles: target, non_target, mirror, bystander. Non-target backup dancers are not merged into either mirror or bystander.
- Human image judgement is the ground-truth authority. Show all retained frame detections including low-score and untracked boxes; permit direct detection annotation and independent manual boxes on every source frame. Tracklets provide editable proposals, never automatic truth.
- Main dancers are selected on the setup frame. Only matching short tracks within setup time +/- 2 seconds may seed those identities; ambiguity remains unresolved rather than choosing the highest score silently.
- Detection rates 10/15 Hz; detector sizes 640/960/1280; four requested trackers; ROI off/on: 48 configurations per eligible video. No 30 Hz run in this batch.
- All current recordings are process checks only. They cannot establish 15-person/300-second acceptance. Numeric acceptance thresholds remain pending final confirmation.

## Review focus

1. A sealed asset disguised by a similar filename must be refused before video loading; test with synthetic sentinels, never actual sealed pixels.
2. Splitting a track at the first/last frame must not duplicate or drop detections.
3. Non-target substitution starting at frame zero still counts, even without a preceding ordinary ID switch.
4. Duplicate metric matches must not inflate counts; simultaneous affected main identities require separately reported identity-frame and video-frame counts.
5. A setup click with two matching short tracks must stay ambiguous; unverified K cannot select identities automatically.

## Task 1: Versioned policy transaction (explicitly requested state change)

**Files:** create `tools/research/fixed-camera/SUITE_POLICY.json`; keep the previous suite byte-for-byte as a sibling transaction baseline; evidence under `.tmp-tests/research/2026-10-13-fixed-camera-tracking/policy-transaction/`.

**Interfaces:** new policy contains a complete legacy-policy snapshot, independent studio namespace, effective fixed-camera development scope, annotation pilot gate, role vocabulary, detection matrix and metric contract.

- [x] Record the original policy SHA-256 and baseline query behavior using only policy/inventory metadata.
- [x] Create v2 with the user-provided split. Compare every legacy partition with the original and require exact equality.
- [x] Query studio-05 as the allowed pilot; studio-01/03 as development but annotation held; all sealed cases denied; unknown IDs denied; case6 outside the current direction.
- [x] Produce a reconstructing patch and portable rollback. Run the same query on original, modified and restored copies; require the rollback hash to match the original and leave v2 applied.

## Task 2: Ground-truth core and non-target metric

**Files:** create `policy.py`, `ground_truth.py`, `metrics.py` and focused `test_*.py` in `tools/research/fixed-camera/`.

**Interfaces:** `authorize_asset(policy, asset_id, purpose) -> record`; `assign_tracklet(session, tracklet_id, role, dancer_id)`; `split_tracklet(session, tracklet_id, source_frame_index)`; `add_manual_box(session, source_frame_index, bbox, dancer_id)`; `export_truth(session) -> dict`; `score_non_target_substitutions(matches, frozen_reviews) -> dict`.

- [x] Write failing behavior tests for the five review-focus cases, non-target save/reopen, manual misses and incomplete-review export rejection.
- [x] Implement the smallest pure-data core; never read truth inside detection/tracking or manufacture observed coordinates from predictions.
- [x] Count unique `(source_frame_index, main_dancer_id)` non-target substitution pairs; also report unique affected video frames and per-dancer counts. Match all such errors to frozen review intervals and involved identities/tracks; uncovered errors fail the same strict gate as uncovered ID switches.
- [x] Run focused tests and capture literal outputs/exit codes. These tests do not prove real-video tracking quality.

## Task 3: Real studio-05 tracklets and desktop pilot

**Files:** create `prepare_pilot.py`, `annotate.py`, a dependency lock and a Windows launcher in `tools/research/fixed-camera/`; outputs in a fresh studio-05 pilot directory.

**Interfaces:** preparation produces source-PTS-indexed detections and short tracks; the UI consumes that frozen bundle and outputs editable session JSON plus reviewed per-frame truth.

- [x] Verify development authorization and the inventory hash before decoding studio-05. Reverify YOLO, OSNet and preprocessing hashes; do not substitute paths or checkpoints.
- [x] Use a separate environment for BoxMOT. Verify exact installed ByteTrack APIs; it has no CMC or ReID path. Other trackers' CMC/OSNet capability tests remain in Task 4. No automatic ReID download or fallback.
- [x] Prepare one pilot configuration first: 640, 10 Hz, no ROI, ByteTrack. This is annotation preparation, not a winner selected from the final matrix. All 48 formal evaluation rows remain not-run without reviewed truth; this pilot does not complete a scoring row.
- [x] Build the local desktop workflow: all-source-frame playback with all retained detection candidates and optional track overlay, setup-frame main-dancer selection, tracklet assignment/split, direct candidate annotation, four separate roles, manual box on any frame, visibility states, undo, save/reopen and guarded export.
- [x] Test actual widgets and data persistence with fixtures; then open the real studio-05 bundle for user trial. Record actual GUI evidence separately from unit tests and from user acceptance.
- [x] Stop at `AWAITING_USER_PILOT_CONFIRMATION`; do not annotate studio-01/03 automatically and do not fabricate human-reviewed truth.

## Task 4: Later experiment phase, only after pilot confirmation and reviewed truth

- [ ] Run the 48-configuration matrix per eligible video with frozen inputs and settings, retaining failed/not-run rows.
- [ ] Report every requested metric separately per video, including non-target substitution identity-frames, unique affected frames and unflagged substitution errors.
- [ ] Produce a conclusion-first report of at most one page, explicitly excluding 15-person/5-minute acceptance and real-iPhone delivery.
- [ ] Keep non-fixed-camera detection separate from compensation; do not import retired or sealed pixels to tune it.

## Execution review

The user's later formal-opening/incomplete-opening addition is DESIGN ONLY in this iteration, including the formal-start and first-visible truth fields. Do not implement it or change this pilot's single-setup-frame flow. The spec retains the pending opening definition and later evaluation contract.

User explicitly approved native execution in this chat on 2026-10-13, including the independent all-detections/manual-box truth requirement. Stop only at the studio-05 user trial gate, not between implementation tasks. Formal matrix/scoring remains gated on reviewed truth and the later pilot confirmation.
