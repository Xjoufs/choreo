# iPhone Core Flow Recovery Design

## Goal

Restore the real-iPhone path from video selection through analysis, review, and formation editing. The app must not claim that a video is usable until a frame is visibly rendered, must accept native stage taps, must provide a working formation preview, and must not expose raw recognition telemetry as dozens of mandatory user tasks.

## Evidence and root causes

- The video page shows controls and enables analysis while the `VideoView` remains blank. Video selection currently writes `videoStatus = "loaded"` before playback has rendered a frame, and `VideoPlayer` does not use Expo Video's `onFirstFrameRender` callback.
- The native formation editor passes missing `clientX` and `clientY` values into the native coordinate conversion. The resulting non-finite point makes every empty-stage tap a no-op.
- Preview formation cards in the review step are plain `View` elements. They display the word "预览" but have no press handler.
- The review summary counts every open low-confidence, missing-dancer, and identity-ambiguity interval. The recognition pipeline emits these observations at one sample per second and the UI presents the resulting diagnostic intervals as mandatory tasks.
- The device evidence shows a 36-second player duration and review intervals ending at 42 seconds. Video replacement does not atomically clear old analysis state, and picker/player/native-analysis durations are not reconciled before review.

## Considered approaches

### A. Root-cause recovery with truthful state and bounded review (selected)

Fix the four failing boundaries, retain detailed diagnostic data internally, and change the primary review experience to formation-level decisions. This is the smallest approach that restores the whole user journey without hiding identity conflicts.

### B. Patch only the visible controls

Wire the preview and tap handlers and leave video readiness and review generation unchanged. This is faster but would continue allowing analysis of a blank video and would leave the 46-item review burden intact, so it does not meet the acceptance goal.

### C. Replace the recognition engine and review architecture

Move the preview profile to MediaPipe and redesign tracking confidence from scratch. This may improve model quality later, but it is a larger model/runtime project and would delay correction of deterministic UI and state bugs.

## Design

### 1. Truthful video readiness

- A newly selected or re-linked video enters `loading`, never `loaded`.
- Preserve a supported original container extension (`.mp4`, `.mov`, or `.m4v`) when copying the picked file instead of always renaming it to `.mp4`.
- `sourceLoad` validates the source, video track, and authoritative player duration. It does not alone enable analysis.
- `VideoView.onFirstFrameRender` is the only success signal that changes playback readiness to `loaded`.
- Until that signal, the analysis button remains disabled and the video-selection/recovery action stays reachable.
- Replacing a video atomically clears the previous analysis, calibration, editor time, and playback error so results cannot leak between videos.
- The player-reported duration updates `VideoInfo.duration`. Native-analysis frames with non-finite timestamps or timestamps more than one sample interval beyond that duration are discarded; user-facing interval ends are clamped to the duration.

### 2. Native stage interaction

- Native touch conversion uses `pageX/pageY`; web continues to use `clientX/clientY` and `getBoundingClientRect`.
- Native layout measurement uses the stage ref's `measureInWindow`, not the numeric event target.
- Empty-stage tap creates one dancer at the tapped normalized coordinate.
- Drag, select, rename, delete, and depth controls retain their existing behavior.

### 3. Working review preview

- A preview card is a 44-point accessible `Pressable` with an expanded/collapsed state.
- Pressing it reveals a read-only stage preview for that generated formation in place. Preview data remains in `autoAnalysis` until the user chooses “使用这些队形”; it is not silently copied into the accepted choreography.
- The implementation reuses the existing formation-stage visual rather than introducing a second editor or a new route.

### 4. Bounded human review

- Raw review issues remain persisted for diagnostics and future model evaluation.
- The primary page counts formations requiring attention, not raw intervals.
- `identity-ambiguous` remains an explicit blocking issue because choosing the wrong dancer changes identity. Repeated intervals with the same formation, dancer, and candidate set collapse into one decision, so a four-person formation exposes at most four identity decisions.
- `low-confidence` and `missing-dancer` intervals are summarized once per formation as recognition-quality diagnostics; they do not create dozens of individual “接受” buttons.
- Each formation provides one action to accept the generated formation and one working preview. Identity corrections remain available only for distinct candidate conflicts.
- Review time ranges are clipped to the authoritative video duration. Zero-length duplicate rows are not shown in the primary interface.
- The transition confirmation remains a separate formation-to-formation decision.

## Data flow

1. Picker copies a supported media container and dispatches one video-replacement action.
2. The replacement action clears stale video-dependent state and sets playback to `loading`.
3. Expo Video loads metadata and reports duration; the first rendered frame changes state to `loaded`.
4. Analysis runs only from the loaded state and receives the reconciled duration.
5. Recognition retains full diagnostic issues, while review selectors derive a bounded user-facing summary.
6. Preview expands read-only generated formation data. Applying analysis remains an explicit separate action.

## Error handling

- Missing video track or decoder errors stop playback and analysis and expose retry plus re-link actions.
- If no first frame renders, the app remains in loading/recovery state rather than claiming success.
- Non-finite or out-of-range native timestamps are excluded from user-facing review and recorded as diagnostics.
- A video replacement always invalidates in-flight or stored analysis for the previous source.

## Verification

### Automated

- RED/GREEN behavior tests for video readiness before and after first-frame render.
- Video replacement reducer test proving stale analysis, calibration, time, and errors are cleared.
- Container-path tests for `.mp4`, `.mov`, and `.m4v` plus traversal rejection.
- Native coordinate test using iOS-shaped events without `clientX/clientY`.
- Review component test proving preview cards are pressable and display a read-only stage.
- Review selector tests proving many raw low-confidence observations produce one formation-level review summary while identity conflicts remain actionable.
- Timestamp-boundary test proving no visible range exceeds video duration.
- Existing guided workflow, video playback, recognition, product-boundary, typecheck, Metro/Hermes, and diff checks remain green.

### Device acceptance

On the same physical iPhone and with the same source video:

1. Select the video and verify a real first frame appears before “开始分析” enables.
2. Play, pause, and seek to confirm visible frame changes and correct duration.
3. Create an empty formation, tap three distinct stage positions, and confirm three dancers appear at those positions.
4. Run analysis, open both formation previews, and verify their stage diagrams render.
5. Confirm the primary review count is formation-level, detailed low-confidence telemetry is not a mandatory list, and no displayed timestamp exceeds the video duration.
6. Apply the formations, reopen their dedicated editors, save, and relaunch the app.

Chrome remains an auxiliary responsive-layout check. A successful EAS build or Chrome run does not satisfy physical-iPhone acceptance.

## Out of scope

- Replacing Apple Vision with MediaPipe in the preview build.
- Retuning or retraining the pose model.
- Redesigning unrelated project import/export or navigation.
- Visual polish not required to make the four failing behaviors usable.
