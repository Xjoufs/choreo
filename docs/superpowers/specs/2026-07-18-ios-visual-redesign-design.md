# ChoreoStage iPhone Visual Redesign

## Decision

Use an **iOS Media Studio** structure with a restrained **Midnight Theatre** visual layer.

The product should feel like a focused iPhone creation tool, not a landing page, dashboard, benchmark screen, or desktop video editor. Video and stage content lead; controls recede until they are needed.

## Goals

- Make the first screen feel like a finished iPhone app within one glance.
- Put video import and recent projects ahead of explanatory content.
- Give the editor one clear visual hierarchy: media, stage, timeline, review.
- Make automatic analysis feel calm and understandable without exposing engine internals.
- Preserve the existing video picker, native analysis, formation editing, undo/redo, persistence, and `.dance` behavior.

## Reference Projects

- [Repose](https://github.com/bogini/repose): familiar iOS media-editing structure, direct manipulation, haptics, and graceful AI processing states.
- [Rainbow](https://github.com/rainbow-me/rainbow): production-grade React Native depth, compact navigation, premium cards, and restrained dynamic color.
- [Fluid Interfaces](https://github.com/nathangitter/fluid-interfaces): spring response, rubber-banding, momentum, and tactile controls.
- [Can it be done in React Native](https://github.com/wcandillon/can-it-be-done-in-react-native): declarative gesture and transition patterns.
- [react-native-graph](https://github.com/margelo/react-native-graph): smooth scrubbing, active-point feedback, and native-feeling timeline interaction.
- [React Native Skia](https://github.com/Shopify/react-native-skia): a future reference for richer stage light and trajectory rendering.

These repositories are interaction references, not code sources to copy wholesale. The first redesign pass uses the existing Expo, React Native, SVG, gradient, and animation capabilities. It does not add Skia, Rive, Reanimated, or a bottom-sheet dependency.

## Visual System

### Palette

- App background: `#090A0F`
- Primary surface: `#14151C`
- Raised surface: `#1C1E27`
- Primary text: `#F7F5F0`
- Secondary text: `#9699A8`
- Hairline: `rgba(255,255,255,0.08)`
- Primary accent: `#8878FF`
- Accent glow: `rgba(136,120,255,0.28)`
- Success: `#68DDBB`
- Warning: `#F1C66D`
- Error: `#FF746C`

Use one primary accent. Green is reserved for completion or success, not primary actions.

### Shape and spacing

- Spacing scale: 4, 8, 12, 16, 24, 32.
- Main cards: 24-point radius.
- Compact controls: 12-16-point radius.
- Buttons and interactive targets: at least 44 points tall.
- Borders are subtle separators, not outlines around every block.
- Shadows and glows appear only on the active canvas or primary action.

### Typography

- Use the system font stack.
- Keep one large title per screen.
- Remove decorative all-caps English labels from the product flow.
- Use weight and spacing before adding more colors or containers.

## Home Screen

### Structure

1. Compact top bar with wordmark and settings.
2. Full-width stage canvas that acts as both product identity and new-project entry.
3. Primary import action overlaid at the bottom of the stage canvas.
4. Recent projects shown as visual covers rather than bordered form rows.
5. One quiet example-project entry at the bottom, backed by the existing mock project.

### Stage canvas

- Use a near-black theatre surface with a faint perspective grid and front-of-stage line.
- Dancer markers use soft violet cores and restrained halos.
- One or two path arcs suggest movement without turning the screen into a diagram.
- The canvas title is short: `把视频变成队形`.
- The primary action is `导入舞蹈视频`; its location and contrast make an instructional three-step card unnecessary.

### Content removal

- Remove the marketing-style oversized hero copy.
- Remove the three-step explanation card.
- Remove `YOUR PROJECTS`, `QUICK START`, and similar English eyebrow labels.
- Remove the large Windows notice from the product hierarchy. When the picker is unavailable on Web, show one muted footer line stating that Windows is layout inspection only.
- Replace the two duplicate example cards with one honest example entry backed by the existing mock project.

### Recent projects

- Project cover uses a miniature stage pattern or a dark gradient, not a generic folder icon.
- Show title, dancer count, modified date, and review status in one compact row.
- When projects exist, show the newest project as one visual feature card and the remaining projects as compact rows.
- Empty state remains useful but visually quiet and includes the same import action.

## Editor Screen

### Hierarchy

1. Compact navigation bar: back, project title, undo, redo, save.
2. A small status capsule for analysis or review state.
3. Video viewport as the first working surface.
4. Formation stage as the second working surface.
5. Formation timeline anchored visually to the bottom.

Save remains a top-level header action. Export and import move into one compact project menu opened from the project-status area. They must not compete with the canvas.

### Analysis state

- Replace stacked warning banners with one status capsule and one expandable review surface.
- States are `等待分析`, `分析中`, `结果待确认`, `需要复核`, and `已完成`.
- Analysis progress uses an indeterminate stage-line sweep; no fake percentages.
- Generated formations remain preview-only until the user explicitly applies them.

### Review state

- Present review details in a raised bottom surface that visually belongs to the selected formation.
- Lead with a plain-language reason; track IDs appear as secondary technical detail.
- Primary action: `确认这个队形`.
- Secondary action: bind or correct the dancer identity.
- Review warnings use amber only locally, not as a full-width page banner.

### Formation and timeline

- Selected dancers use violet with a soft halo; unselected dancers use neutral light markers.
- Keep the front-of-stage orientation visible.
- Formation cards become dark film-strip frames with a clear selected state.
- The playhead and selected formation share the same accent color.
- Horizontal scrolling remains intentional and must not cause page-level overflow.

## Motion

- Buttons compress to 0.98 scale and return with a short spring.
- Home content enters with a subtle upward fade; no long stagger sequence.
- Dancer markers may breathe once when the stage appears, then stop.
- Switching formations crossfades marker positions and draws paths progressively.
- Review surfaces enter from the bottom with a short spring and leave with an opacity transition.
- Continuous decorative animation is avoided to preserve battery and focus.
- Reduced-motion users receive opacity transitions only.

## Accessibility

- Maintain 44-point minimum hit targets.
- Do not encode review or completion using color alone.
- Preserve accessible labels for settings, import, saved projects, save, and export.
- Keep primary text contrast at or above WCAG AA on dark surfaces.
- Avoid text below 11 points for essential information.

## Technical Boundaries

- Keep the current route structure and data contexts.
- Keep native video analysis and pose-engine contracts unchanged.
- Keep `.dance` compatibility unchanged.
- Do not reintroduce a Web product path or engine-scoring UI.
- Do not add a new animation or graphics dependency in this pass.
- Extract only small reusable visual primitives when they are used more than once.

## Expected File Scope

- `app/index.tsx`
- `app/_layout.tsx`
- `src/screens/StudioEditor.tsx`
- `src/components/Header.tsx`
- `src/components/FormationEditor.tsx`
- `src/components/FormationTimeline.tsx`
- `src/constants/theme.ts`

Other files should change only when required to preserve type or test compatibility.

## Verification

- `npm.cmd run typecheck`
- Existing recognition and native static test commands remain green.
- Inspect the home at 390 x 844 and confirm document width equals viewport width.
- Inspect the empty, analyzing, preview, review, and saved-project states.
- Confirm the primary import action is visible without scrolling.
- Confirm no debug, benchmark, or engine-scoring controls appear in the iPhone product UI.
- Record that Windows rendering verifies shared layout only; native iOS rendering and physical-device behavior remain T-104 evidence.

## Out of Scope

- iPad-specific layout.
- Engine selection or ten-video evaluation.
- New pose or tracking behavior.
- App Store publication.
- Skia or Rive stage effects.
- A full navigation or state-management rewrite.
