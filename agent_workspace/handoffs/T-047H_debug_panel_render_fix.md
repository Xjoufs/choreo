# Handoff: T-047H Debug Panel Render Fix

## Summary

Moved `RecognitionDebugPanel` out of `VideoPanel` (where it was locked behind `videoRect && hasVideo` conditions inside an overflow-hidden container) into `StudioEditor.tsx` for plain document-flow rendering below the video.

## Files Changed

### `src/screens/StudioEditor.tsx`
- Added `import RecognitionDebugPanel` from `"../components/RecognitionDebugPanel"`
- Inserted debug panel rendering block after `<VideoPanel debugVisible={debugVisible} />` (before `StageBoard`)
  - Displays "MediaPipe 输入帧诊断" title
  - When `debugSnapshots.length > 0`: renders frame count + `RecognitionDebugPanel` component
  - When empty: shows "debugFrames: 0 — 抽帧诊断数据未写入状态。请重新点击"开始识别"。" placeholder
- Updated debug toggle button text to show frame count:
  - `显示识别调试（frames: N）` / `隐藏识别调试（frames: N）`
- Added styles: `debugPanelContainer`, `debugPanelTitle`, `debugCount`, `debugEmpty`

### `src/components/RecognitionDebugPanel.tsx`
- Added `console.log("[RecognitionDebugPanel render]", { snapshotCount, visible })` at component top for debugging

### `src/components/VideoPanel.tsx`
- Removed `import RecognitionDebugPanel` (line 28)
- Removed `RecognitionDebugPanel` rendering block (lines 212–220) and its conditional guard

## Evidence

- `npx tsc --noEmit` passes with zero errors
- `VideoPanel.tsx` contains zero references to `RecognitionDebugPanel`
- `RecognitionDebugPanel` is still importable and used from `StudioEditor.tsx` only
- Debug toggle button displays frame count in both show/hide states
- Empty state shows explicit "debugFrames: 0" message instead of blank area

## Risks

- `videoRect` passed as `null` to `RecognitionDebugPanel` from `StudioEditor`. This means the **keypoint overlay / bbox / badge** portion of the panel (which uses `StyleSheet.absoluteFill` + pixel coordinate mapping) will not render. Only the **thumbnail strip** and text diagnostics will show. This is acceptable since:
  1. The overlay was designed for on-video positioning; below-video rendering can't meaningfully overlay keypoints on empty space
  2. The primary diagnostic value (thumbnail strip + frame metadata) works without `videoRect`
- If the overlay should eventually work below video, a separate `videoRect` computation would need to be lifted into `StudioEditor` (or a fixed-size container used)
- `Platform.OS === "web"` check inside `RecognitionDebugPanel` still causes the component to return `null` on native — this is intentional (native debug not needed)

## Next Node

Tester — verify:
1. Debug panel renders as a dark card below the video in the scroll view when "显示识别调试" is toggled
2. Frame count appears in the toggle button text (e.g. `显示识别调试（frames: 5）`)
3. When no `debugSnapshots` exist, the "debugFrames: 0" placeholder shows instead of a blank area
4. Console shows `[RecognitionDebugPanel render]` log on render
