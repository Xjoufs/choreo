# ChoreoStage iOS Guided Formation Workflow Design

## Decision

ChoreoStage will replace the current all-in-one mobile editor with a guided iPhone workflow:

1. Import and prepare a video.
2. Run offline formation analysis.
3. Review only actionable formation and identity issues.
4. Enter a dedicated full-screen formation editor.

The workflow remains usable when automatic analysis fails: the user can create formations manually from video frames instead of being blocked by recognition.

## Product Goals

- Keep one primary task on screen at a time.
- Make the stage board, not project management or raw diagnostics, the center of formation editing.
- Treat native track IDs as internal tracking fragments rather than user-facing dancer identities.
- Make imported iPhone video playback durable across save and reopen.
- Preserve existing choreography state, edit history, calibration, `.dance` persistence, and native offline analysis where their contracts remain valid.

## Navigation and Screen Responsibilities

The existing home screen remains the project entry point. The mobile editing flow is split into phase-specific surfaces while sharing the existing contexts and domain state.

### Phase 1: Video

The video screen contains:

- project title and a compact overflow menu for import, export, and relink;
- the prepared video preview;
- video readiness or a specific playback error;
- a single primary action: `Start analysis`;
- a secondary action: `Create formations manually`.

Import/export cards, analysis summaries, formation review, and the stage editor do not appear on this screen.

### Phase 2: Analysis

The analysis screen contains:

- progress and the current native engine;
- the number of sampled frames and detected dancer slots;
- cancel and retry actions;
- a compact video thumbnail or still reference.

When analysis succeeds, the flow advances to Review. When it fails, the error is shown in plain language and manual creation remains available.

### Phase 3: Review

The review screen contains:

- formation cards ordered by video time;
- one summary such as `3 formations found, 2 moments need review`;
- grouped review issues with a dancer, time range, reason, and suggested resolution;
- actions to accept a formation, correct an ambiguous identity, delete it, or open it in the editor.

Raw `track-N` identifiers and per-frame event lists stay behind an optional diagnostics disclosure. The primary interface never renders hundreds of track rows.

### Phase 4: Formation Editor

Creating or opening a formation navigates to a dedicated full-screen formation editor. It contains:

- a minimal header with back, formation name, undo, redo, and save;
- a stage board that occupies the main available area;
- dancer selection and edit tools in a bottom control region;
- a compact, collapsible video reference synchronized to the formation timestamp;
- previous/next formation navigation without returning to the review screen.

Project import/export, analysis progress, global review summaries, and raw tracking diagnostics never appear in the formation editor.

## Application Structure

- `/editor` becomes the guided project-flow controller for Video, Analysis, and Review.
- `/formation/[formationId]` becomes the dedicated formation editing route.
- Workflow phase is derived from project state instead of being duplicated in an unrelated navigation store.
- Existing `ChoreographyContext` remains the source of truth for video metadata, formations, transitions, selection, review state, and edit history.
- Existing visual tokens, header controls, stage board, formation card, player controls, and editor hooks are reused. The current monolithic `StudioEditor` is decomposed rather than copied.

## Video Preparation and Playback

The picker URI is an import input, not a durable project reference.

1. After selection, copy the source into an app-owned project directory.
2. Prepare a playback-compatible H.264/AAC MP4 working copy with the system media stack when the selected representation is not reliably playable.
3. Use the prepared working copy for both playback and native pose analysis so the two paths do not disagree about the source.
4. Listen to `expo-video` status, source-load, and video-track events and surface loading or decode failures instead of leaving a silent black rectangle.
5. Store an app-owned relative reference in local project persistence. A portable `.dance` export continues to exclude video bytes and requests relinking when the source is unavailable on another device.

Preparation must preserve orientation and duration. Failure must not delete the selected source or existing project data.

## Stable Dancer Identity

Product identity is a stable dancer slot from `1...expectedPeople`. Native `track-N` values are short-lived evidence used to update those slots.

For each sampled frame:

1. Filter invalid or very weak detections before identity assignment.
2. Globally match detections to stable dancer slots using predicted position, bounding-box overlap, motion continuity, and detection confidence.
3. Allow a new native track fragment to continue an existing dancer slot after a dropout when the assignment is unambiguous.
4. Keep an unmatched detection as a provisional candidate only when it persists across samples and cannot be assigned safely.
5. Ask for manual binding only when two or more assignments remain genuinely ambiguous.

An expired native track must not permanently occupy a dancer slot. A four-person project must not accumulate hundreds of user-facing unbound identities because internal fragments changed.

## Review Issue Aggregation

Per-frame `lost`, `reacquired`, `low-confidence`, and `identity-switch` events are diagnostic observations. Before reaching product UI they are grouped by stable dancer, reason, and contiguous time range.

Each `ReviewIssue` contains:

- stable dancer ID when known;
- start and end time;
- issue category;
- confidence summary;
- candidate dancer IDs when ambiguous;
- resolution status.

The UI reports the number of unresolved review intervals, not the number of raw frame events. Raw events may remain in analysis data for diagnostics and evaluation but do not control primary copy or list length.

## Persistence and Compatibility

- Existing `.dance` files remain importable.
- Legacy formations with `identityBreaks` and `unassignedTracks` are normalized into grouped review issues on load without discarding the original diagnostic fields.
- Saved projects whose video URI is missing enter a `Relink video` state instead of showing a black player.
- Manual edits remain authoritative over later automatic suggestions.
- Applying a new analysis result never replaces existing formations without an explicit user action.

## Accessibility and Mobile Layout

- Primary body text is at least 13 pt and secondary text is at least 11 pt with sufficient contrast against the dark surface.
- Primary actions use at least 44 x 44 pt targets.
- Every icon-only control has an accessibility label and disabled state.
- Screen-reader order follows the visible task order for each phase.
- Dynamic Type may wrap summaries and controls without hiding the primary action or causing horizontal scrolling.
- Technical diagnostics are collapsed by default and are not part of the normal reading order.

## Verification

### Automated checks

- A replacement native track can continue the same stable dancer without becoming permanently unassigned.
- Expired track fragments release their internal assignments.
- Repeated low-confidence samples collapse into one review interval.
- A four-dancer synthetic run does not expose unbounded unassigned-track rows.
- Picker URIs are converted into app-owned project media references.
- Missing or invalid project video references produce a relink state.
- Player status errors produce a visible error and retry path.
- Creating or selecting a formation navigates to the dedicated formation route.
- The formation screen does not render project, analysis, or raw diagnostics panels.

### Physical iPhone acceptance

- Import an iPhone-recorded MOV/HEVC or HDR video, play it, seek it, and verify visible frames and audio.
- Save, terminate the app, reopen the project, and verify playback still works.
- Analyze a fixed-camera four-person clip and verify stable dancer slots, grouped review issues, and no track-list explosion.
- Open, edit, save, and revisit multiple formations without returning to the top of a long mixed screen.
- Verify Dynamic Type, VoiceOver labels, interruption recovery, and repeated import/relink behavior.

Windows, TypeScript, and static Swift checks do not satisfy these physical-device acceptance items.

## Delivery Order

1. Add regression tests for video reference durability, player error visibility, stable dancer-slot reassignment, and review aggregation.
2. Implement app-owned video preparation and observable playback states.
3. Replace fragment-first track mapping with stable dancer slots and grouped review issues.
4. Decompose the mobile editor into Video, Analysis, Review, and dedicated Formation Editor surfaces.
5. Migrate legacy persisted data and keep `.dance` compatibility.
6. Run automated checks, build a new signed preview, and complete the physical-iPhone acceptance list.

No new recognition engine or cross-platform editor is introduced by this work.
