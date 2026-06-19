# T-047D — Web 视频播放器视口适配 (Handoff)

## Status: ✅ Complete

## Files Changed

| File | Change |
|------|--------|
| `src/components/VideoPanel.tsx` | 导入 `useWindowDimensions`，替换固定 360 常量为视口自适应计算 |
| `src/components/video/VideoPlayer.tsx` | 无需改动 — `RealVideoView` 已有 `resizeMode: "contain"`，`MockVideoPlayer` 已使用 `flex: 1` 布局 |

## What Was Done

### `VideoPanel.tsx`

1. **Import**: Added `useWindowDimensions` to the `react-native` import
2. **Height calculation** (lines 88–93): Replaced:
   ```ts
   const videoHeight = Math.min(Math.round(360 / videoAspectRatio), 300);
   ```
   With:
   ```ts
   const { width: windowWidth, height: windowHeight } = useWindowDimensions();
   const containerWidth = windowWidth - 36; // 左右 padding
   const maxVideoHeight = Math.min(420, windowHeight * 0.4);
   const naturalHeight = containerWidth / videoAspectRatio;
   const videoHeight = Math.min(naturalHeight, maxVideoHeight);
   ```

   **Logic**:
   - `containerWidth = windowWidth - 36` — accounts for parent padding
   - `maxVideoHeight = min(420, 40% of viewport height)` — caps height so Timeline/StageBoard aren't pushed off-screen
   - `naturalHeight = containerWidth / aspectRatio` — maintains aspect ratio
   - `videoHeight = min(naturalHeight, maxVideoHeight)` — picks the smaller, ensuring video never exceeds the cap

### `VideoPlayer.tsx` — Verified, no changes needed

- **`RealVideoView`**: Already uses `resizeMode: "contain"` (line ~156). No change needed.
- **`MockVideoPlayer`**: Already uses `flex: 1` container with centered content. Fills parent without hardcoded sizes. No change needed.

## Evidence

- **`npm.cmd run typecheck`** (via `npx -p typescript tsc --noEmit`): ✅ Passed (zero errors, clean exit)
- **Viewport adaptivity**: `useWindowDimensions` provides real-time screen dimensions, so the video area adjusts on window resize and orientation change
- **StageBoard/Timeline safety**: `maxVideoHeight = Math.min(420, windowHeight * 0.4)` guarantees the video never consumes more than 40% of vertical space or 420px, leaving room for controls, timeline, and stage board below
- **Aspect ratio preserved**: `videoAspectRatio` calculation from `videoInfo.width / videoInfo.height` (with 16:9 fallback) is preserved — the viewport calculation uses it to derive `naturalHeight`

## Risks

| Risk | Mitigation |
|------|-----------|
| `useWindowDimensions` fires on every resize — could cause layout thrashing | React Native's `useWindowDimensions` is already optimized; no additional concern beyond normal RN behavior |
| `windowHeight * 0.4` may be too tall on very small screens | The `Math.min(420, ...)` caps the absolute value; if the 40% threshold is still too large, this can be adjusted by lowering the `420` cap or the `0.4` ratio |
| Video element may not re-render when window dimensions change | React Native re-renders on dimension changes; the `videoHeight` value feeds into `styles.videoArea` height, so the layout updates reactively |

## Next Node

**Tester** — validate:
1. Web browser: resize window horizontally and vertically — video should shrink/grow within bounds
2. Web browser: load a portrait (9:16) video — should display fully without excessive height
3. Web browser: load a landscape (16:9) video — should fill width without pushing Timeline off-screen
4. Ensure `useWindowDimensions` hook is available in the current React Native Web target
