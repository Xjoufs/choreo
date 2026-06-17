# T-004 视频导入与播放器需求规格

> 对应产品：**ChoreoStage**（工程名 `visualizing-dance-choreography`）
> 编写日期：2026-06-16
> 依赖输入：T-001（产品边界）、T-002（用户流程）、T-010~T-015（已完成基线）
> 产出此文档后，可作为 T-016「视频导入与播放器实现」的直接输入

---

## 1. 概述

本文档定义在 ChoreoStage 移动端中**从本地选择舞蹈视频 → 视频元数据进入项目状态 → 播放器基本控制**的完整规格。

本规格不覆盖：真实 AI 姿态识别、云端上传、复杂音频编辑、视频剪辑/滤镜/转场。

---

## 2. 与已完成的基线兼容性

### 2.1 已有类型系统（T-012 `src/types/`）

| 现有类型 | 需要做什么 |
|---------|-----------|
| `Choreography`（title, bpm, timeSignature, dancers, beatMarkers, waveform） | 不破坏现有结构，新增 `videoInfo` 可选字段 |
| `Dancer`（id, label, position, aiPath, correctedPath, correctionPoints） | 不变，仅补充 `StagePoint` 已有坐标体系 |
| `BeatTimeline` / `WaveformData` | 不变 |
| `EditorState`（segment, selectedId, beat, isPlaying, editMode ...） | 扩展：`isPlaying` 已存在，需同步视频播放状态 |

### 2.2 已有状态管理（T-013 `src/state/`）

| 已有 Context | 需要做什么 |
|-------------|-----------|
| `ChoreographyState`（choreography, confirmedIds, correctionPointsMap, correctedPathsMap, extraPoints） | 扩展：新增 `videoInfo`, `videoStatus`, `videoError` |
| `EditorState`（isPlaying, beat, segment, selectedId ...） | `isPlaying` 已存在，扩展 `playbackSpeed`, `currentTime` 到 EditorState（或通过新的 VideoContext） |

### 2.3 已有组件架构（T-011）

- 新增组件推荐放入 `src/components/video/` 目录

### 2.4 已有导航（T-015）

- 视频选择入口在**新建作品流程**中，放在首页 → 编辑器路由之间

---

## 3. 视频导入入口

### 3.1 用户触发路径

```
首页 → 点"新建" → 进入视频选择 → 相册选择器 → 选中视频 → 进入编辑器（视频+舞台图）
```

对应 T-002 Phase 2 主流程步骤 2.1 ~ 2.3。

### 3.2 入口位置

| 页面 | 触发动作 | 预期行为 |
|------|---------|---------|
| 作品列表页（首页） | 点击「新建」按钮 | 立即弹出系统相册选择器（筛选视频类型） |
| 作品列表页 | 点击已有作品 | 跳过视频选择，直接进入编辑器（复用已有视频/数据） |

### 3.3 技术选型

| 能力 | 推荐库 | 备选 |
|------|-------|------|
| 视频选择 | `expo-image-picker` 的 `launchImageLibraryAsync({ mediaTypes: ['videos'] })` | `expo-document-picker`（文件级选择） |
| 权限管理 | `expo-image-picker` 内置的 `requestMediaLibraryPermissionsAsync()` | — |
| 视频播放 | `expo-av` 的 `Video` 组件 | `expo-video`（Expo SDK 53 可用） |

### 3.4 产品决策

| 决策点 | 决定 | 理由 |
|-------|------|------|
| 选择后直接进入编辑器 | 是 | 避免额外确认步骤，减少用户操作路径 |
| 是否支持录制新视频 | 第一版不做 | 减少权限和存储复杂度，后续版本可加 |
| 视频大小限制 | 第一版不做硬限制 | 仅在视频过长时给出 UI 提示（>30分钟） |
| 视频格式筛选 | 相册选择器已内置系统筛选 | 加上客户端格式校验 |

---

## 4. 权限处理

### 4.1 权限流

```
用户点"新建"
  │
  ├─ 权限状态 = granted → 直接打开相册选择器
  ├─ 权限状态 = undetermined → 请求权限
  │   ├─ 用户允许 → 打开相册选择器
  │   └─ 用户拒绝 → 显示权限提示 Toast/Banner
  └─ 权限状态 = denied → 显示权限提示，含"去设置"按钮
```

### 4.2 权限提示内容

| 状态 | UI 表现 | 后续行为 |
|------|---------|---------|
| 首次请求 | 系统原生权限弹窗（iOS: "允许访问相册？"） | 用户选择后跟随流程 |
| 拒绝后（undetermined → denied） | 应用内 Toast/Banner："需要相册权限才能选择视频" | 提供「去设置」按钮，使用 `Linking.openSettings()` 引导用户到系统设置 |
| 正常授权 | — | 自动打开选择器 |

### 4.3 平台差异

| 平台 | 权限 | Info.plist / AndroidManifest |
|------|------|------------------------------|
| iOS | `NSPhotoLibraryUsageDescription` | 需要在 `app.json` 的 `ios.infoPlist` 中配置 |
| Android 12- | `READ_EXTERNAL_STORAGE` | Expo 自动处理 |
| Android 13+ | `READ_MEDIA_VIDEO` | Expo SDK 自动处理（Android 13+ 细粒度媒体权限） |
| Web | 不支持视频导入，显示"移动端功能"提示 | — |

### 4.4 配置要求

```json
// app.json 补充
{
  "expo": {
    "ios": {
      "infoPlist": {
        "NSPhotoLibraryUsageDescription": "ChoreoStage 需要访问相册以选择您的舞蹈视频"
      }
    },
    "plugins": [
      "expo-image-picker"
    ]
  }
}
```

---

## 5. 视频选择流程

### 5.1 正常流程

| 步骤 | 描述 | 输出 |
|------|------|------|
| 1 | 用户打开相册选择器 | 系统 UI 显示视频列表（仅视频文件） |
| 2 | 用户点击选中一段视频 | 选择器返回 `{ uri, duration, width, height, fileSize }` 等信息 |
| 3 | 视频格式校验 | 检查扩展名或 MIME 是否为 `video/mp4` 或 `video/quicktime` |
| 4 | 视频时长校验（可选） | 如果 > 30 分钟，显示提示但允许继续 |
| 5 | 写入项目状态 | `ChoreographyState.videoInfo` 被设置，`videoStatus` 变为 `loaded` |
| 6 | 导航到编辑器 | 编辑器以 `segment: "Video"` 状态打开，播放器显示第一帧 |

### 5.2 边界情况

| 场景 | 行为 | 优先级 |
|------|------|--------|
| ✅ 用户取消选择 | 关闭选择器，返回首页，不创建任何状态 | MVP |
| ✅ 选择的文件不是视频 | `expo-image-picker` 已按 `mediaTypes` 过滤，理论上不会发生；防御性校验：如果返回的 uri 无视频扩展名，显示"不支持的文件格式" | MVP |
| ✅ 视频格式不支持（非 MP4/MOV） | 显示 Toast/Banner："暂不支持此格式，建议使用 MP4 或 MOV"，用户可重选 | MVP |
| 🔮 视频过长（>30分钟） | 显示 Toast/Banner："视频较长，建议剪辑至 30 分钟以内"；仍允许进入编辑器 | 后续 |
| ✅ `expo-image-picker` 返回错误 | 显示 "视频加载失败，请重试" | MVP |
| 🔮 视频文件损坏/无法播放 | 进入编辑器后播放器显示错误状态 | 后续 |

---

## 6. 视频元数据模型

### 6.1 VideoInfo 类型定义

新增 `src/types/video.ts`：

```typescript
/**
 * 导入后的视频元数据。
 * 存储在 ChoreographyState 中，与 Choreography 数据同层级。
 *
 * 设计原则：
 * - 不存储完整的视频文件数据（文件大小通常较大）
 * - 只存储引用路径（uri）+ 元信息（时长、尺寸）
 * - `selectedAt` 用于作品列表排序
 */
export interface VideoInfo {
  /** 本地文件 URI（由 expo-image-picker 返回） */
  uri: string;

  /** 视频时长（秒），由 picker 返回或后端计算 */
  duration: number;

  /** 视频格式（小写，如 "mp4"、"mov"） */
  format: string;

  /** 文件大小（字节），可选 */
  fileSize?: number;

  /** 视频宽度（像素），可选 */
  width?: number;

  /** 视频高度（像素），可选 */
  height?: number;

  /** 导入时间戳（ms），用于作品显示 */
  selectedAt: number;
}
```

### 6.2 视频加载状态

```typescript
/** 视频加载生命周期 */
export type VideoStatus = 'none' | 'loading' | 'loaded' | 'error';

/** 视频错误信息 */
export interface VideoError {
  code: 'PERMISSION_DENIED' | 'CANCELLED' | 'UNSUPPORTED_FORMAT' | 'LOAD_FAILED';
  message: string;
}
```

### 6.3 对 Choreography 的扩展

`src/types/choreography.ts` 新增：

```typescript
import type { VideoInfo, VideoStatus, VideoError } from './video';

// Choreography 新增可选字段
export interface Choreography {
  // ... 现有字段
  videoInfo?: VideoInfo;        // 可选：视频元数据
  videoStatus?: VideoStatus;    // 可选：视频状态
  videoError?: VideoError;      // 可选：错误详情
}
```

### 6.4 对 ChoreographyState 的扩展

`src/state/ChoreographyContext.tsx` 新增 reducer action：

```typescript
export type ChoreographyAction =
  // ... 现有 action
  | { type: "SET_VIDEO_INFO"; payload: VideoInfo | null }
  | { type: "SET_VIDEO_STATUS"; payload: VideoStatus }
  | { type: "SET_VIDEO_ERROR"; payload: VideoError | undefined };
```

新的初始状态：

```typescript
const initialChoreographyState: ChoreographyState = {
  // ... 现有字段
  videoInfo: null,
  videoStatus: 'none',
  videoError: undefined,
};
```

---

## 7. 视频播放器最小能力

### 7.1 播放器组件规格

| 能力 | 实现方式 | 备注 |
|------|---------|------|
| 渲染视频画面 | `expo-av` `Video` 组件 | 保持宽高比，铺满播放区域 |
| 播放 / 暂停 | 单按钮切换（播放/暂停图标） | 同步 `EditorState.isPlaying` |
| 跳转（Seek） | 时间轴滑块拖动 | 与阶段舞台图联动 |
| 当前时间显示 | 格式化 `mm:ss / mm:ss` | 显示在播放器区域下方 |
| 总时长显示 | 格式化 `mm:ss` | 显示在时间轴尾部 |
| 倍速切换 | 按钮或 Segmented Control | 预设值：0.5x / 1x / 1.5x / 2x |
| 音量控制 | 第一版不做 | 使用系统音量，不添加应用内控件 |

### 7.2 播放器默认行为

| 行为 | 规格 |
|------|------|
| 进入编辑器时 | 视频暂停在第一帧（`positionMillis: 0`） |
| 视频循环 | 否 — 播放到结尾自动暂停 |
| 点击播放 | 视频从当前位置继续播放 |
| 调节倍速 | 即时生效，不影响已播放进度 |
| 编辑器切换到其他 Tab（如 Stage） | 视频继续播放但不在前台渲染（可降级为仅音频解码） |
| App 进入后台 | 暂停播放（`shouldPlay: false`），回到前台恢复播放状态 |

### 7.3 UI 布局参考

```
┌──────────────────────┐
│                      │
│     Video Frame      │  ← expo-av Video 组件
│                      │
├──────────────────────┤
│ ▶  ███████████░ 02:15│  ← 播放按钮 + 进度条 + 当前时间
│    ════════════════  │  ← 时间轴（含节拍标记，复用现有 Timeline 组件）
│    1x [0.5x][1x][2x] │  ← 倍速切换
│    ▏ 00:32 / 03:45   │  ← 当前时间 / 总时长
└──────────────────────┘
```

- 视频播放器区域占编辑器上半部分
- 舞台图区域与它同一层级，用户可通过 Segment 切换（Video / Stage / Sync）
- 时间轴在所有 Segment 中共享

### 7.4 EditorState 扩展

```typescript
// src/types/editor.ts 扩展
export interface EditorState {
  // ... 现有字段
  playbackSpeed: number;   // 新增：当前播放倍速，默认 1
  currentTime: number;     // 新增：当前播放位置（秒），用于 UI 显示
}
```

新增 Action：

```typescript
| { type: "SET_PLAYBACK_SPEED"; payload: number }
| { type: "SET_CURRENT_TIME"; payload: number }
| { type: "SET_TIME_AND_BEAT"; payload: { currentTime: number; beat: number } }
  // 时间 ↔ 节拍的同步更新
```

### 7.5 时间轴同步规则

| 关系 | 行为 |
|------|------|
| 视频拖动跳转 ↔ 舞台图 | 拖动视频进度条 → 更新 `EditorState.currentTime` → 同步更新 `EditorState.beat`（通过 beat-to-time 映射表）→ Stage SVG 更新舞者位置 |
| 舞台图时间轴拖动 ↔ 视频 | 拖动节拍滑块 → 更新 beat → 映射到时间 → `videoRef.current.playAsync(positionMillis)` |
| 播放进行中 ↔ 舞台图 | 视频播放回调 `onPlaybackStatusUpdate` → 更新 `currentTime` → 更新 `beat` → Stage SVG 动画 |

### 7.6 时间 ↔ 节拍映射

```typescript
/**
 * 在项目创建时，根据视频总时长和节拍标记数量，
 * 将 beat 索引映射到秒数。
 *
 * 算法（第一版简化）：
 *   const beatDuration = videoDuration / (beatMarkers.length + 1);
 *   const timeAtBeat = (beat - firstBeat) * beatDuration;
 *
 * 后续版本：根据真实音乐节拍分析精确对齐。
 */
```

---

## 8. Mock 视频状态

### 8.1 什么时候使用 Mock

| 场景 | 无真实视频时的做法 |
|------|-------------------|
| 首次打开 App，点"新建"查看界面 | 直接进入编辑器，使用 mock 视频状态 |
| 已有作品（之前选择的视频文件被删除） | 编辑器仍然打开，视频区域显示"视频文件丢失"提示，舞台图使用已有数据 |
| 开发/测试环境 | 默认加载 mock 视频状态 |

### 8.2 Mock 视频参数

```typescript
export const MOCK_VIDEO: VideoInfo = {
  uri: 'mock://placeholder',
  duration: 120,          // 2 分钟模拟时长
  format: 'mp4',
  selectedAt: Date.now(),
};
```

### 8.3 Mock 播放器行为

| 行为 | Mock 实现 |
|------|----------|
| 渲染画面 | 显示"暂无视频"占位图 + 说明文案（"导入视频后可在此观看"） |
| 点击播放 | 模拟播放：使用 `setInterval` 每 100ms 推进 `currentTime`，直到达到 MOCK_VIDEO.duration |
| 暂停 | 停止推进 |
| 跳转 | 直接设置 `currentTime` |
| 倍速 | 改变推进速度系数 |
| 时间显示 | 正常显示，如 `01:23 / 02:00` |
| 舞台图联动 | 时间轴仍可用，节拍仍可映射到模拟时间，舞者位置随模拟时间变化 |

### 8.4 Mock 状态生命周期

```
ChoreographyState.videoStatus = 'none'
  │
  ├─ 用户选择真实视频 → 'loading' → 'loaded'
  └─ 无操作 → 保持 'none' → 编辑器以 mock 状态运行
```

### 8.5 Mock 视频的测试要点

| 测试点 | 说明 |
|--------|------|
| Mock 不影响舞台图渲染 | 舞台图舞者位置应与 mock 时间同步变化 |
| Mock 不影响路径编辑 | 所有 5 种编辑模式在 mock 视频下均可正常使用 |
| Mock 不影响保存/退出 | 保存时 `videoInfo` 不做强制校验 |
| Mock ↔ 真实视频切换 | 如果在 mock 状态下选择真实视频，`videoInfo` 被替换，播放器切换为真实视频 |

---

## 9. 视频元数据如何进入项目状态（完整生命周期）

```
用户点"新建"
  │
  ├─ ChoreographyState.videoStatus = 'none'（初始）
  │   └─ 进入编辑器（mock 模式）
  │
  └─ 用户选择真实视频
       │
       ├─ permission check → denied? → 显示提示，返回首页
       │
       ├─ picker 返回结果
       │   ├─ cancelled → 返回首页
       │   ├─ error → 显示错误，返回首页
       │   └─ success → 继续 ↓
       │
       ├─ dispatch SET_VIDEO_INFO(payload)
       ├─ dispatch SET_VIDEO_STATUS('loaded')
       ├─ 创建 Choreography 实例（含 videoInfo）
       │   └─ dispatch SET_CHOREOGRAPHY(payload) 或直接作为初始状态
       └─ 导航到编辑器（segment: 'Video'）
```

### 在已有作品中重新加载视频

```
打开已有作品
  │
  ├─ Choreography.videoInfo 存在且文件可访问
  │   └─ 加载视频，播放器定位到上次保存的时间点
  │
  └─ Choreography.videoInfo 存在但文件已被删除
      └─ 视频区域显示"视频文件已移除"提示
         舞台图继续使用已有修正数据（不影响编辑）
```

### 保存到作品

```
"返回列表"时，自动保存：
  ChoreographyState.choreography.videoInfo 持久化
  → 下次打开时视频路径可恢复
```

---

## 10. 详细的边界情况 & 状态矩阵

### 10.1 导入流程状态矩阵

| # | 场景 | 权限状态 | 用户操作 | 系统响应 | VideoStatus | UI 文案 |
|---|------|---------|---------|----------|------------|--------|
| 1 | 正常导入 | granted | 选中视频 | 设置元数据，进入编辑器 | loaded | — |
| 2 | 正常取消 | granted | 返回/取消 | 不做任何创建，回首页 | none | — |
| 3 | 首次权限请求 | undetermined | 允许 | 打开选择器 | none | — |
| 4 | 首次权限请求 | undetermined | 拒绝 | 显示提示 | none | "需要相册权限" |
| 5 | 已拒绝后重试 | denied | 点击新建 | 显示"去设置"按钮 | none | "请在设置中开启相册权限" |
| 6 | 格式不支持 | granted | 选中非 MP4/MOV | 提示"暂不支持此格式" | error | "暂不支持此格式，建议使用 MP4 或 MOV" |
| 7 | picker 系统错误 | granted | — | 显示错误 | error | "视频加载失败，请重试" |
| 8 | 无操作（mock 模式） | — | 直接进入编辑器 | mock 加载 | none | 视频区域占位图 |

### 10.2 播放器状态矩阵

| # | 场景 | isPlaying | currentTime | 倍速 | UI 反馈 |
|---|------|-----------|-------------|------|---------|
| 1 | 初始载入 | false | 0 | 1x | 显示第一帧 / 占位图 |
| 2 | 用户点播放 | true | t → t+1 | 当前值 | 视频播放，图标变暂停 |
| 3 | 用户点暂停 | false | t（保持） | 当前值 | 视频暂停，图标变播放 |
| 4 | 拖拽进度条 | false → true | 新位置 | 当前值 | 视频跳转，舞台图更新 |
| 5 | 切换倍速 | 保持当前状态 | 不变 | 新值 | 播放速度即时变化 |
| 6 | 播放结束 | false | duration | 当前值 | 暂停在最后一帧 |
| 7 | 无视频（mock） | 模拟 | 模拟 | 模拟 | 占位图 + 模拟时间 |

---

## 11. 实现建议 & 任务拆分

### 11.1 建议实现顺序（T-016 子任务）

| 序号 | 子任务 | 产出 | 估计工作量 |
|------|--------|------|-----------|
| 1 | 视频类型定义 + ChoreographyState 扩展 | `src/types/video.ts`，修改 `src/types/choreography.ts`、`src/state/ChoreographyContext.tsx` | 小型 |
| 2 | 权限处理 + 视频选择 Hook | `src/hooks/useVideoPicker.ts` | 小型 |
| 3 | 视频播放器组件 | `src/components/video/VideoPlayer.tsx` | 中型 |
| 4 | 播放器 UI（播放按钮、进度条、时间显示、倍速） | `src/components/video/PlayerControls.tsx` | 中型 |
| 5 | Mock 视频状态和占位组件 | `src/components/video/MockVideoPlayer.tsx` | 小型 |
| 6 | EditorState 扩展（playbackSpeed, currentTime） | 修改 `src/types/editor.ts`、`src/state/EditorContext.tsx` | 小型 |
| 7 | 时间轴同步（视频时间 ↔ beat 映射） | `src/utils/timeMapper.ts` 或修改现有时间轴组件 | 中型 |
| 8 | 新建流程串联（首页 → picker → 编辑器） | 修改 `src/screens/StudioEditor.tsx` 或 `src/navigation/` | 中型 |
| 9 | app.json 权限配置 | 修改 `app.json` | 微小 |

### 11.2 不在此阶段做的事

- 真实 AI 人体姿态识别（后续版本）
- 云端上传 / 多设备同步（后续版本）
- 播放器音量控制（使用系统音量）
- 视频剪辑、裁剪、滤镜（不相关）
- Web 端视频选择（使用移动端导入）

### 11.3 兼容性检查清单

| 检查项 | 状态 |
|--------|------|
| `npm.cmd run typecheck` 通过 | 新增类型后必须验证 |
| 不破坏 `src/types/choreography.ts` 已有导出 | `VideoInfo` 作为 Choreography 可选字段 |
| 不破坏 `src/types/editor.ts` 已有 action | 新增 action 不冲突 |
| 不破坏 `src/state/ChoreographyContext.tsx` 已有 reducer | 新增 action 独立 case |
| mock 数据文件不变 | `src/data/mockChoreography.ts` 不修改 |
| 与 T-015 导航架构兼容 | 选择视频后路由到编辑器，保持已有路由 |

---

## 12. 验收标准

以下标准可供 Tester / Quality Gate 逐条验证：

### 12.1 视频导入
- [ ] 点击"新建"后弹出相册选择器
- [ ] 相册选择器只显示视频文件
- [ ] 选中视频后进入编辑器，视频第一帧可见
- [ ] 取消选择后返回首页，不残留任何状态
- [ ] 权限拒绝后显示友好提示，有"去设置"入口

### 12.2 视频播放器
- [ ] 播放按钮可切换播放/暂停状态
- [ ] 进度条可拖拽跳转
- [ ] 当前时间和总时长正确显示（格式 mm:ss）
- [ ] 倍速切换（0.5x / 1x / 1.5x / 2x）即时生效
- [ ] 播放结束时自动暂停

### 12.3 Mock 状态
- [ ] 无视频时编辑器仍可正常进入
- [ ] Mock 视频区域显示占位图，非白屏
- [ ] Mock 播放模拟时间推进
- [ ] Mock 下舞台图时间轴仍可用
- [ ] Mock 下所有编辑模式正常

### 12.4 时间同步（基础）
- [ ] 拖动视频进度条，舞台图舞者位置变化
- [ ] 拖动节拍时间轴，视频跳转到对应位置
- [ ] 播放进行中，舞台图舞者位置持续更新

### 12.5 元数据持久化
- [ ] 保存/退出后，视频信息能恢复
- [ ] 无法访问的视频文件不影响舞台图编辑

### 12.6 技术质量
- [ ] `npm.cmd run typecheck` 通过
- [ ] 新增类型在 `src/types/` 集中管理
- [ ] VideoInfo 作为 Choreography 可选字段，不破坏现有访问
- [ ] mock 数据与类型定义分离
- [ ] Expo Web 不报错（视频导入区域显示"移动端功能"）

---

## 附录 A：与 T-001 MVP 边界一致性

| T-001 明确不做 | 本文件是否依赖 | 结果 |
|---------------|--------------|------|
| 真实 AI 人体姿态识别 | ❌ | ✅ 无越界 |
| 账号系统/登录 | ❌ | ✅ 无越界 |
| 云端存储/多设备同步 | ❌ | ✅ 无越界 |
| 团队协作/共享编辑 | ❌ | ✅ 无越界 |
| 导出为 GIF/视频动画 | ❌ | ✅ 无越界 |
| 3D 舞台/AR | ❌ | ✅ 无越界 |
| 音乐节拍自动分析 | ❌（mock beat 已存在） | ✅ 无越界 |
| 舞者身份识别 | ❌ | ✅ 无越界 |
| 横屏优化 | ❌ | ✅ 无越界 |
| 商业化/付费 | ❌ | ✅ 无越界 |

## 附录 B：术语表

| 术语 | 含义 |
|------|------|
| VideoInfo | 视频文件的引用路径 + 元数据结构 |
| VideoStatus | 视频加载生命周期（none / loading / loaded / error） |
| Mock 视频 | 无真实视频时的模拟状态，提供占位图和模拟播放 |
| 节拍到时间映射 | Beat index → 秒数的转换，用于视频与舞台图联动 |
| playAsync / pauseAsync | expo-av Video 组件的方法 |
| onPlaybackStatusUpdate | expo-av 提供的播放状态回调 |
