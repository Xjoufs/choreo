# ArrangeUs-reference editor QA — 2026-09-23

final result: passed

Scope of this result: the implemented main editing workspace and its core interactions only. This is NOT full ArrangeUs feature parity, pixel-identical iOS rendering, native recognition acceptance, or physical-iPhone acceptance.

## Follow-up: complete bottom toolbar (current result)

- User explicitly requested the entire bottom toolbar after the five-tool version. `FormationEditor.workspace` now retains a horizontally scrolling 12-item root row in the exact screenshot order: dancers, positions, presets, formation actions, comments, 3D, props, ghosts, navigation, settings, dancer settings, stage settings.
- Circular MaterialCommunityIcons, Chinese labels, fixed bottom placement and blue active state replace the simplified five-item row. User's explicit blue preference still takes precedence over reference pink. No premium crown is imitated. Comments/3D/props visibly say `未实现` and are disabled, not nonfunctional active buttons.
- Nine working entries reuse editing state: add/select/remove, precise positions, presets, selected-group mirror with one Undo, previous-formation ghost layer, route-aware previous/next, selection haptic toggle/video reference, dancer color/name and stage grid/snap. Ghost visibility and haptic toggle are current-page options, not persisted project preferences.
- Tool panels are absolutely positioned above the still-visible root toolbar. Stage dimensions/origin stay unchanged on open/close, including 375 x 667: x12/y160.21875/width351/height200.5625. A panel intentionally covers secondary hints/history while open; its 44-unit close control is reachable. No stage resize or hidden bottom toolbar.
- Source IMG_8608/8609 (1320 x 2868) and browser 440 x 956 captures were normalized and put into one combined image: `.tmp-tests/verification/real-dance-1790095606714/repair/toolbar/comparison.png`. Top row: reference first/last portions; bottom: implementation first/last. Compared actual icon shape, circle spacing, label order/size, dark backgrounds and horizontal continuation. Remaining P3 differences are icon-family approximation, platform font rasterization and the intentional unavailable badges/blue color.
- Final captures in the same folder: `first-440x956.png`, `last-440x956.png`, `panel-375x667.png`. Main toolbar scroll was exercised using browser horizontal scrolling, not injected state.
- Real browser: selected dancer 3 mirrored x35.71 -> x64.28999999999999, one Undo -> x35.71. Navigation opened second formation with matching route. Ghost layer contained previous labels1-12 at opacity0.24, then hid again. Console errors `[]`. No recognition fixture used; these are manually authored formations.
- Behavioral tests: previous35/35; new tests first33pass/7fail (exit1), then40/40 (exit0). Full `verify:ios-input`13/13, exit0, sourceChanged=false: `.tmp-tests/verification/2026-09-23T05-06-34-305Z-ios-input-f42df006/report.json`. An earlier structural assertion failed after adding the toolbar testID; updated to require that actual persistent scroll row, then reran the full gate.
- No new dependency, EAS upload or iPhone run. Native swipe, vibration and software-keyboard positioning are still unverified.

## Previous increment: evidence actually opened and compared

- Reference: `C:/Users/zhou_/Downloads/IMG_8611.PNG` (1320 x 2868, normalized to 440 x 956); IMG_8608.PNG for the unselected editor, plus the supplied 20.22-second recording and setup screenshots.
- Live implementation: `http://localhost:8093/`, existing Expo app, production manual-project route. Browser screenshots at 440 x 956 and 375 x 667; actual screenshot pixel dimensions equal the viewport dimensions.
- Full combined comparison: `.tmp-tests/verification/real-dance-1790095606714/repair/arrangeus/reference-comparison.png` (reference left, implementation right).
- Focused combined stage comparison: same folder, `stage-comparison.png`. Crops align the stage independently of the reference's iOS status bar; both sides use the same enlargement.
- Final captures: `final-selected-440x956.png`, `final-tools-375x667.png` in the same folder.
- Matched selection state: 12 manually placed dancers, 8 selected, 4 unselected on the left. The reference is formation 3; the local saved project contains 2 formations. Coordinates are manually recreated, not identical source choreography and not recognition output.

## Findings and fixes verified

1. P1, rectangular stage: SVG initially measured 414 x 414 while its touch layer measured 414 x 235.703. Explicit SVG width/height and preserveAspectRatio now align both at 414 x 235.703; the post-fix captures show the markers inside their matching grid.
2. P2, small-screen tools: stacking the panel over the root toolbar squeezed the stage. The contextual row now replaces the root row and scrolls horizontally. At 375 x 667 the stage is full-width, formation pills and micro-adjustment controls remain visible; the partially visible next item intentionally indicates horizontal continuation.
3. P2, partial group drag: the preview hid unselected dancers. Merge previews by dancer ID; the post-fix production-handler test and browser drag preserve the four unselected markers.
4. P2, history/navigation: undoing a newly copied formation could leave a deleted route. Buttons and Web keyboard shortcuts now use route-aware history. Production-handler tests and browser copy/undo/redo verify recovery.
5. P2, pinch anchoring: off-center scaling and ancestor translation could shift the stage. Tests now verify midpoint anchoring and fresh native page/local origin after ancestor movement without onLayout. This is a source-level native-event test, not a real two-finger iPhone test.

## Required fidelity surfaces

- Typography: native/system sans-serif retained. Title, selection count, dancer numerals, stage orientation and Chinese tool labels are readable. Browser/Windows rasterization differs from iOS; exact iOS font weight and antialiasing remain unverified (P3 visual follow-up).
- Spacing/layout: centered 1.75-aspect stage, 14 x 8 grid, side strips, background/audience labels, selection badge, undo/redo, continuous formation pills and bottom tool row reproduce the reference hierarchy. The browser lacks iOS status chrome, so raw vertical offsets are not reported as app defects. Controls are at least 44 units high; narrow contextual controls scroll rather than overlap.
- Colors/tokens: flat #262626 workspace and subtle grid; white selected outlines. Blue #2F80ED intentionally preserves the user's earlier explicit default-blue requirement instead of copying ArrangeUs pink. Color customization remains an explicit action.
- Image quality/assets: main editor has no photo assets; icons use existing Feather library, and the stage/dancers are interactive SVG geometry, not a raster substitute. Reference setup photos and branding are not copied. Combined crops were inspected for clipping and shape distortion.
- Copy/content: Chinese task labels and numeric dancer IDs, no premium badges or nonfunctional music/3D buttons. Existing title, explicit Save and video-reference access are preserved rather than falsely implying autosave or a new music engine.

## Functional observations

- Eight selected dancers moved as one group. Dancer 1 moved (50,37.5) -> (42.86,25); dancers 9-12 stayed in place. One Undo restored (50,37.5).
- Added formation inherited 12 dancers; Undo removed it and restored the original route; Redo restored the second formation.
- Saved, navigated to home, reopened the 12-person project, observed both formation pills and dancer labels 1-12. This is browser persistence only.
- Video reference opens/closes as a modal. This manual project has no video and correctly shows the import requirement; not evidence that iPhone video playback works.
- Browser error log returned `[]` after final interaction checks.
- 35/35 production-handler gesture/route tests passed. Full `verify:ios-input` passed 13/13, exit 0, sourceChanged=false: `.tmp-tests/verification/2026-09-23T04-28-42-666Z-ios-input-2b3ae966/report.json`.

## Remaining scope and device gates

- Full ArrangeUs parity is unfinished: setup wizard/team selection, music waveform timing, curved paths, props, comments and 3D are not implemented. The toolbar follow-up now implements previous-formation ghosts; the other three toolbar entries are explicitly unavailable, not claimed functional.
- iPhone must verify continuous multi-touch, selection vibration, dense-marker hit accuracy, keyboard visibility when renaming, safe-area layout, playback and saved-project reopening.
- No EAS build, upload, TestFlight update or Swift execution occurred in this editor increment. Existing phone installation is unchanged.

## Checklist

- [x] Open reference and live captures, compare in one combined image and in a focused region.
- [x] Resolve identified core workspace P1/P2 issues, recapture after fixes.
- [x] Verify production interactions, narrow screen, save/reopen and browser errors.
- [x] Preserve blue default, real project state/history and native acceptance boundary.
- [ ] Complete remaining full-product parity and physical-iPhone acceptance separately.
