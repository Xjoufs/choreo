# T-043 视频抽帧方案验证报告

> 日期：2026-06-18
> 任务：T-043
> 角色：Researcher

## 调研目标

验证项目当前环境下如何从视频取出指定时间点的帧图，为 MediaPipe 单帧检测做准备（T-044）。

## 环境

| 项目 | 版本 |
|------|------|
| Expo SDK | 54 |
| React Native | 0.81 |
| expo-video-thumbnails | ~10.0.8 |
| expo-av | ~16.0.8 |
| react-native-web | ~0.21.0 |

## 方案对比

### 方案 A：Web — HTMLVideoElement + Canvas

```ts
// 最小实现
const video = document.createElement('video');
video.src = videoUri;
video.currentTime = timestamp;
await video.play();
const canvas = document.createElement('canvas');
canvas.width = video.videoWidth;
canvas.height = video.videoHeight;
canvas.getContext('2d')!.drawImage(video, 0, 0);
const base64 = canvas.toDataURL('image/jpeg', 0.8);
```

| 维度 | 详情 |
|------|------|
| **精度** | `currentTime` 依赖于浏览器解码器，通常精确到帧边界（~33ms @ 30fps） |
| **格式** | `toDataURL('image/jpeg')` 或 `'image/png'`，输出 base64 DataURL |
| **尺寸** | 由 `videoWidth`/`videoHeight` 决定，可伸缩 Canvas 调整 |
| **性能** | 单帧抽取 ~5-20ms（不含视频加载），视频加载取决于网络/文件大小 |
| **限制** | CORS 跨域需要 `crossOrigin='anonymous'`；部分浏览器限制 autoplay；safari 需用户手势 |
| **平台** | Web only（Chrome/Firefox/Safari/Edge 均支持） |

### 方案 B：Native — expo-video-thumbnails

```ts
import * as VideoThumbnails from 'expo-video-thumbnails';

const { uri, width, height } = await VideoThumbnails.getThumbnailAsync(
  videoUri,
  { time: timestampMs, quality: 0.8 }
);
```

| 维度 | 详情 |
|------|------|
| **API** | `getThumbnailAsync(sourceUri, { time: ms, quality: 0-1 })` |
| **返回** | `{ uri: string, width: number, height: number }` |
| **精度** | Android 使用 `OPTION_CLOSEST_SYNC`（仅关键帧），精度受 GOP 大小限制（通常 1-5 秒间隔）；iOS 精度更好 |
| **格式** | JPEG（不支持 PNG 格式指定） |
| **性能** | 单帧 ~10-50ms（取决于视频尺寸和编解码器） |
| **限制** | 已标记 Deprecated，SDK 56 将移除；新 API 在 `expo-video` 的 `generateThumbnailsAsync` |
| **平台** | Android, iOS, tvOS（不支持 Web） |

### 方案 C（未来）：expo-video generateThumbnailsAsync

```ts
// SDK 56+ 推荐方案（当前项目 SDK 54，暂不可用）
import { generateThumbnailsAsync } from 'expo-video';
```

| 维度 | 详情 |
|------|------|
| **状态** | expo-video-thumbnails 的替代品，更好的 API 设计 |
| **精度** | 预期改善 Android 关键帧限制 |
| **迁移** | SDK 56 升级时迁移 |

## 平台覆盖矩阵

| 平台 | Web Canvas | expo-video-thumbnails | expo-video (future) |
|------|:----------:|:---------------------:|:-------------------:|
| Web (Chrome) | ✅ | ❌ | ❌ |
| Web (Safari) | ✅ | ❌ | ❌ |
| Android | ❌ | ✅ | ✅ |
| iOS | ❌ | ✅ | ✅ |
| Expo Go (Android) | ❌ | ✅ | — |
| Expo Go (iOS) | ❌ | ✅ | — |

## 推荐架构

```
                  ┌─────────────────────┐
                  │  extractFrame()     │
                  │  (统一入口)          │
                  └────────┬────────────┘
                           │
           ┌───────────────┴───────────────┐
           │                               │
    Platform.OS === 'web'           Platform.OS !== 'web'
           │                               │
    HTMLVideoElement                expo-video-thumbnails
    + Canvas                        getThumbnailAsync()
    drawImage()                     
    toDataURL()
```

## 函数签名建议

```ts
export interface FrameExtractionResult {
  /** 帧图像 data URL (base64) */
  imageBase64: string;
  /** 帧宽度 */
  width: number;
  /** 帧高度 */
  height: number;
  /** 请求的时间点（秒） */
  timestamp: number;
  /** 实际抽取耗时（毫秒） */
  extractionTimeMs: number;
}

export async function extractFrame(
  videoUri: string,
  timestamp: number, // 秒
): Promise<FrameExtractionResult>
```

## 已知风险

1. **Android 关键帧限制**：expo-video-thumbnails 在 Android 上只能抽取关键帧位置附近的帧，时间精度受视频 GOP（Group of Pictures）大小限制，典型偏差 1-5 秒。对舞蹈动作识别来说，这可能跳过快速动作。
   - 缓解：未来升级到 `expo-video` 的 `generateThumbnailsAsync`。

2. **Web 端无真实视频**：当前 Web 端使用 Mock 视频数据，没有真实视频文件。`HTMLVideoElement` 方案可以在 Web 端加载本地或远程视频进行抽帧，但需要用户先通过视频导入功能选择真实视频。

3. **expo-video-thumbnails 即将废弃**：SDK 56 移除。当前项目 SDK 54，有 2 个大版本缓冲期。

4. **与现有 VideoFrameExtractor 的关系**：T-028 的 `VideoFrameExtractor` 做的是批量跳帧采样，T-043 做的是指定时间点单帧抽取。两者互补不冲突。

## 结论

- **Web 端**：推荐 HTMLVideoElement + Canvas 方案，成熟稳定，精度满足需求。
- **Native 端**：推荐 expo-video-thumbnails（当前），SDK 56 后迁移到 expo-video。
- **统一入口**：`extractFrame()` 封装平台差异，对外提供统一接口。
