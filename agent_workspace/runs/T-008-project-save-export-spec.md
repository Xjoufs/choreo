# T-008 项目保存、导入与导出需求规格

> 产出任务：T-008
> 关联类型系统：T-012（`Choreography`, `Dancer`, `StagePoint`）
> 关联视频导入：T-004（`VideoInfo`）
> 关联识别契约：T-005（`RecognitionResult`, `DancerRecognition`）
> 关联舞台校准：T-006（`StageCalibration`）
> 关联手动修正：T-007（`correctionPointsMap`, `correctedPathsMap`）
> 后续实现任务：T-019（项目保存/导出实现）

---

## 1. 概述

本文档定义 ChoreoStage v0.1 MVP 的项目文件格式、保存内容清单、重新打开时的恢复范围、JSON 导出规约及版本号策略。

### 1.1 适用范围

| 范围 | 包含 | 不包含 |
|------|------|--------|
| 项目保存 | 视频引用、舞台校准、识别结果、人工修正、beat/时间轴标记、版本号 | 云同步、账号系统、Git 版本管理 |
| 项目导出 | JSON 格式单文件导出 | PDF、图片、专业舞谱（GUIDA/WYSIWYG） |
| 项目导入 | 从 JSON 文件恢复状态 | 格式转换、批量导入 |
| 错误处理 | 文件缺失、格式不兼容、部分数据损坏 | 自动修复、备份恢复 |

### 1.2 与现有状态结构的对应关系

```
┌─────────────────────────────────────────────┐
│            Project File (.dance)             │
│  ┌───────────────────────────────────────┐  │
│  │ version: "0.1.0"                      │  │
│  │ application: "ChoreoStage"            │  │
│  ├───────────────────────────────────────┤  │
│  │ project:    title, bpm, timeSignature │──── T-012 Choreography.*
│  │ video:      uri, duration, format …   │──── T-004 VideoInfo
│  │ calibration: corners, targetRect …    │──── T-006 StageCalibration
│  │ recognition: dancers[], fps, metadata │──── T-005 RecognitionResult
│  │ editor:     beatMarkers, waveform,    │──── T-012 + ChoreographyState
│  │             confirmedIds,             │
│  │             correctionPointsMap,      │──── T-007
│  │             correctedPathsMap,        │──── T-007
│  │             extraPoints               │──── ChoreographyState.extraPoints
│  └───────────────────────────────────────┘  │
└─────────────────────────────────────────────┘
```

---

## 2. 保存内容清单

### 2.1 完整字段映射

| 保存项 | 源类型/状态 | 目标路径（在文件内） | 必要性 |
|--------|-----------|-------------------|--------|
| 文件版本号 | `schemeVersion: string` | `$.version` | 必选 |
| 应用标识 | 常量 `"ChoreoStage"` | `$.application` | 必选 |
| 应用版本号 | `appVersion: string` | `$.appVersion` | 必选 |
| 创建时间 | ISO 8601 字符串 | `$.createdAt` | 必选 |
| 更新时间 | ISO 8601 字符串 | `$.updatedAt` | 必选 |
| 作品标题 | `Choreography.title` | `$.project.title` | 必选 |
| BPM | `Choreography.bpm` | `$.project.bpm` | 必选 |
| 拍号 | `Choreography.timeSignature` | `$.project.timeSignature` | 必选 |
| 视频引用 | `VideoInfo` | `$.video` | 可选（`null` 或缺失表示无视频） |
| 舞台校准 | `StageCalibration` | `$.calibration` | 可选（`null` 或缺失表示未校准） |
| 识别元数据 | `RecognitionMetadata` | `$.recognition.metadata` | 可选 |
| 识别帧数据 | `DancerRecognition[]` | `$.recognition.dancers` | 可选（may be omitted for space） |
| 舞者路径 | `Dancer[].aiPath` | `$.recognition.dancers[].aiPath` | 必选（至少每个舞者一条路径） |
| 舞者标签 | `Dancer[].label` | `$.recognition.dancers[].label` | 必选 |
| 节拍标记 | `beatMarkers: number[]` | `$.editor.beatMarkers` | 必选 |
| 波形数据 | `waveform: number[]` | `$.editor.waveform` | 可选（文件较大时可截断或省略） |
| 已确认舞者 | `confirmedIds: number[]` | `$.editor.confirmedIds` | 必选（可为空数组） |
| 修正点映射 | `correctionPointsMap` | `$.editor.correctionPointsMap` | 必选（可为空对象） |
| 修正路径映射 | `correctedPathsMap` | `$.editor.correctedPathsMap` | 必选（可为空对象） |
| 额外参考点 | `extraPoints: StagePoint[]` | `$.editor.extraPoints` | 必选（可为空数组） |

### 2.2 项目文件 JSON Schema（类型化定义）

以下 TypeScript 类型定义了 `.dance` 项目文件的完整结构：

```typescript
/* ===== 项目文件顶层 ===== */

/** 保存到磁盘的完整项目文件结构。 */
export interface DanceProjectFile {
  /** 项目文件格式版本号（semver），用于兼容性判断 */
  version: string;
  /** 创建此文件的应用名称 */
  application: string;
  /** 创建此文件的应用版本号 */
  appVersion: string;
  /** 项目创建时间（ISO 8601） */
  createdAt: string;
  /** 项目最后保存时间（ISO 8601） */
  updatedAt: string;

  /** 作品元数据 */
  project: ProjectMeta;
  /** 视频引用（可选） */
  video: ProjectVideo | null;
  /** 舞台校准数据（可选） */
  calibration: ProjectCalibration | null;
  /** 识别结果 */
  recognition: ProjectRecognition;
  /** 编辑器状态（修正、时间轴等） */
  editor: ProjectEditorState;
}

/* ===== 各子节 ===== */

export interface ProjectMeta {
  title: string;
  bpm: number;
  timeSignature: string;    // e.g. "4/4"
}

/**
 * 视频引用数据。
 * 与 T-004 VideoInfo 兼容，但不包含运行时状态字段（videoStatus, videoError）。
 */
export interface ProjectVideo {
  uri: string;
  duration: number;         // 秒
  format: string;           // "mp4", "mov" 等
  fileSize?: number;        // 字节
  width?: number;           // 像素
  height?: number;          // 像素
  selectedAt: number;       // 导入时间戳（ms）
}

/**
 * 舞台校准数据。
 * 与 T-006 StageCalibration 完全一致。
 */
export interface ProjectCalibration {
  calibrated: boolean;
  corners: [StagePoint, StagePoint, StagePoint, StagePoint];
  targetRect: [StagePoint, StagePoint, StagePoint, StagePoint];
  sourceSize: { width: number; height: number };
}

/**
 * 识别结果数据。
 * 压缩表示：可省略完整的逐帧数据，但保留每个舞者的 AI 路径和标签。
 */
export interface ProjectRecognition {
  /** 识别数据源名称（如 "mock-recognition", "mediapipe-cv"） */
  sourceName: string;
  /** 视频帧率 */
  fps: number;
  /** 总帧数 */
  totalFrames: number;
  /** 视频时长（秒） */
  duration: number;
  /** 未检测率（%） */
  undetectedRate: number;
  /** 识别 pipeline 元数据 */
  metadata: RecognitionMetadata | null;
  /** 每个舞者的识别结果（至少包含 aiPath 和 label） */
  dancers: ProjectDancerRecognition[];
}

/**
 * 文件内保存的舞者识别子集。
 * 逐帧位置数据（DancerFrame[]）在 MVP 项目文件中可选省略以减小体积。
 */
export interface ProjectDancerRecognition {
  dancerId: number;
  label: string;
  /** SVG 路径字符串（必选） */
  aiPath: string;
  /** 可选：逐帧数据，省略时 UI 只显示路径不显示逐帧插值 */
  frames?: DancerFrame[];
  averageConfidence?: number;
  qualityMark?: "excellent" | "good" | "fair" | "poor" | "unrecognized";
}

export interface DancerFrame {
  dancerId: number;
  frameIndex: number;
  timestamp: number;
  position: StagePoint;
  confidence: number;
}

export interface RecognitionMetadata {
  sourceWidth: number;
  sourceHeight: number;
  detectionRate: number;
  modelVersion: string;
  processedAt: string;
}

/**
 * 编辑器状态——保存所有用户编辑结果。
 * 还原后 UI 应能完全恢复到最后一次的交互状态。
 */
export interface ProjectEditorState {
  /** 节拍标记（秒位置数组） */
  beatMarkers: number[];
  /** 波形幅值数据（可选，体积较大时可省略） */
  waveform?: number[];
  /** 用户已确认的舞者 ID 列表 */
  confirmedIds: number[];
  /** 每名舞者的修正控制点（覆盖 Dancer.correctionPoints） */
  correctionPointsMap: Record<number, StagePoint[]>;
  /** 每名舞者的多段修正路径（Split 模式产生） */
  correctedPathsMap: Record<number, string[]>;
  /** 额外参考点 */
  extraPoints: StagePoint[];
}
```

### 2.3 保存时的序列化规则

| 规则 | 说明 |
|------|------|
| 日期格式 | `createdAt` 和 `updatedAt` 使用 ISO 8601 格式（`new Date().toISOString()`） |
| 数字精度 | 坐标值保留 2 位小数，JSON 序列化时使用 `Number(x.toFixed(2))` |
| 空值处理 | 可选字段为 `null` 而非省略 key，可读性更好 |
| 大数组截断 | `waveform` 超过 5000 个元素时，采样至 5000 个（等间隔采样） |
| 帧数据省略 | `recognition.dancers[].frames` 在保存时可省略（只保留路径和标签），减小文件体积 |
| 文件扩展名 | `.dance` |

### 2.4 保存触发时机

| 触发操作 | 行为 | 保存类型 |
|---------|------|---------|
| 用户点击「保存」按钮 | 完整保存当前状态到文件 | 显式保存 |
| 用户点击「返回列表」 | 自动保存当前状态后返回 | 自动保存 |
| 用户切换 App 至后台 | 自动保存（防丢失） | 自动保存 |
| 用户关闭 App | 自动保存（移动端生命周期回调） | 自动保存 |

> **决策**：第一版不做「自动保存」定时器。保存仅由上述事件驱动。

---

## 3. 重新打开项目的状态恢复范围

### 3.1 恢复完整流程

```
打开项目文件 (.dance)
  │
  ├── 1. 格式校验
  │   ├── JSON 解析成功 → 继续
  │   └── JSON 解析失败 → 返回错误，不进入编辑器
  │
  ├── 2. 版本兼容性检查
  │   ├── 版本兼容 → 继续
  │   └── 版本不兼容 → 返回错误，提示用户更新应用
  │
  ├── 3. 视频引用检查
  │   ├── uri 指向的文件存在 → 加载视频（videoStatus = 'loaded'）
  │   ├── uri 指向的文件不存在 → 提示"视频文件缺失"（videoStatus = 'error'）
  │   └── video = null → 无视频模式（videoStatus = 'none'）
  │
  ├── 4. 还原 ChoreographyState
  │   ├── 从 project / recognition / editor 组装 Choreography 对象
  │   ├── 还原 confirmedIds
  │   ├── 还原 correctionPointsMap
  │   ├── 还原 correctedPathsMap
  │   └── 还原 extraPoints
  │
  ├── 5. 还原 EditorState（可选，项目文件中可保存）
  │   ├── 若文件中包含 editorState 快照 → 还原
  │   └── 若不包含 → 使用默认值（segment: "Video", beat: 0, isPlaying: false, …）
  │
  └── 6. 进入编辑器
```

### 3.2 逐项恢复映射表

| 保存项 | 恢复目标 | 映射方式 |
|--------|---------|---------|
| `$.project.title` | `Choreography.title` | 直接赋值 |
| `$.project.bpm` | `Choreography.bpm` | 直接赋值 |
| `$.project.timeSignature` | `Choreography.timeSignature` | 直接赋值 |
| `$.video` | `ChoreographyState.videoInfo` | 直接赋值到 `videoInfo` |
| — | `ChoreographyState.videoStatus` | 根据文件是否存在还原为 `'loaded'`（存在）/ `'error'`（缺失）/ `'none'`（无视频） |
| `$.calibration` | `ChoreographyState.calibration` | 直接赋值（需要新增字段到 ChoreographyState） |
| `$.recognition.dancers[].aiPath` | `Choreography.dancers[].aiPath` | 按 `dancerId` 索引还原 |
| `$.recognition.dancers[].label` | `Choreography.dancers[].label` | 按 `dancerId` 索引还原 |
| `$.editor.beatMarkers` | `Choreography.beatMarkers` | 直接赋值 |
| `$.editor.waveform` | `Choreography.waveform` | 直接赋值（若缺失，还原为空数组） |
| `$.editor.confirmedIds` | `ChoreographyState.confirmedIds` | 直接赋值 |
| `$.editor.correctionPointsMap` | `ChoreographyState.correctionPointsMap` | 直接赋值 |
| `$.editor.correctedPathsMap` | `ChoreographyState.correctedPathsMap` | 直接赋值 |
| `$.editor.extraPoints` | `ChoreographyState.extraPoints` | 直接赋值 |

### 3.3 未保存的状态项

以下运行时状态 **不保存到项目文件中**，重新打开时使用默认值：

| 状态项 | 来源 | 恢复值 |
|--------|------|--------|
| `EditorState.segment` | 当前 Tab | `"Video"` |
| `EditorState.selectedId` | 选中的舞者 | `1`（第一个舞者） |
| `EditorState.beat` | 当前节拍位置 | `0` |
| `EditorState.isPlaying` | 播放状态 | `false` |
| `EditorState.editMode` | 编辑模式 | `"Select"` |
| `EditorState.correctionTool` | 修正工具 | `"Correct"` |
| `EditorState.pathStrength` | 路径插值强度 | `0.5` |
| `EditorState.selectedPointIndex` | 选中的修正点 | `null` |
| `EditorState.playbackSpeed` | 播放倍速 | `1` |
| `EditorState.currentTime` | 当前播放时间 | `0` |
| `EditorState.visible` | 可见性开关 | `true` |
| `EditorState.solo` | 独显模式 | `false` |

### 3.4 文件缺失的场景处理

| 缺失场景 | 影响范围 | 降级策略 |
|---------|---------|---------|
| 视频文件已删除/移动 | 视频播放不可用 | 播放器显示"视频文件缺失"提示；舞台图正常显示；所有编辑功能正常 |
| 校准数据缺失 | 视频→舞台映射精度下降 | 自动回退到默认线性映射（T-006 §5） |
| `waveform` 数据缺失 | 波形图不显示 | 时间轴仍显示节拍标记和进度条 |
| `recognition.dancers[].frames` 缺失 | 逐帧插值不可用 | 仅使用 `aiPath` 渲染路径，不影响位置显示 |
| 部分舞者的 `aiPath` 缺失 | 该舞者路径不显示 | 该舞者仍可显示位置点但无轨迹；保存时此情况应为异常 |
| 修正数据全部缺失（`correctionPointsMap` 为空） | 无人工修正历史 | 使用原始 AI 路径（等同无修正状态） |

### 3.5 editorState 快照（可选保存项）

对于更好的用户体验，允许在项目文件中额外保存 `editorState` 快照：

```typescript
export interface DanceProjectFile {
  // ... 上述字段
  /** 可选：编辑器状态快照（恢复时更精确） */
  editorState?: {
    segment: "Video" | "Stage" | "Sync";
    selectedId: number;
    beat: number;
    playbackSpeed: number;
    currentTime: number;       // 秒
    visible: boolean;
    solo: boolean;
  };
}
```

此快照是 **非必须** 的。若不保存，恢复时全用默认值。若保存，恢复后用户回到上次退出时的 view 位置。

---

## 4. 第一版导出格式（JSON）

### 4.1 导出格式选择

| 维度 | 决策 |
|------|------|
| 格式 | **JSON** |
| 扩展名 | `.dance` |
| 编码 | UTF-8 without BOM |
| 缩进 | 2 空格（便于调试和版本控制） |
| 换行 | LF（`\n`） |

### 4.2 导出与保存的关系

```
┌─────────────────┐         ┌───────────────────┐
│  项目文件 (.dance) │         │  导出文件 (.dance)  │
│                   │  上传/   │                    │
│  本地磁盘存储      │  分享 ──→│  可传输的单文件      │
│  用于重新打开       │         │  可用于分享/备份     │
└─────────────────┘         └───────────────────┘
```

**第一版中，导出 = 复制当前项目文件**。没有额外的格式转换或过滤。导出操作为：
1. 执行完整保存（序列化当前状态至内存）
2. 将序列化结果写入用户指定的导出路径（或分享接口）

### 4.3 导出入口

| 入口 | 操作 | 平台行为 |
|------|------|---------|
| 编辑器菜单 → 「导出」 | 导出当前项目 | 移动端：调用系统分享面板（`ShareSheet`），将 `.dance` 文件传给第三方 App |
| 作品列表 → 长按项目 → 「导出」 | 导出已有项目 | 同上 |

### 4.4 导出边界说明

| 场景 | 行为 |
|------|------|
| 无视频的项目导出 | 正常导出，`$.video = null` |
| 未校准的项目导出 | 正常导出，`$.calibration = null` |
| 尚未修正的项目导出 | 正常导出，`$.editor.correctionPointsMap = {}` |
| 导出到原文件路径 | 覆盖（显示确认提示） |
| 导出过程中出错 | 显示错误信息，不生成残文件 |

---

## 5. 版本号策略

### 5.1 版本号位置

```
$.version : string    // 项目文件 schema 版本号
$.appVersion : string // 创建该文件的 ChoreoStage 版本号
```

两者区别：

| 字段 | 用途 | 变更频率 | 示例 |
|------|------|---------|------|
| `version` | 标识项目文件格式的 schema 版本 | 仅当文件结构变化时才变 | `"0.1.0"` |
| `appVersion` | 标识由哪个版本的应用生成 | 每次发版都变 | `"0.1.0"`, `"0.2.0"` |

### 5.2 SemVer 兼容性定义

遵循 `MAJOR.MINOR.PATCH` 语义：

| 版本位 | 变更条件 | 对导入的影响 | 示例 |
|--------|---------|------------|------|
| **MAJOR** | 文件结构向后不兼容的更改（字段被删除/重命名/类型改变） | ❌ 旧版本应用无法打开新版文件 | `1.0.0 → 2.0.0` |
| **MINOR** | 新增可选字段，向后兼容 | ✅ 旧版本可忽略未知字段继续读取 | `0.1.0 → 0.2.0` |
| **PATCH** | 非结构性变更（文档、默认值变化、bug 修复） | ✅ 完全兼容 | `0.1.0 → 0.1.1` |

### 5.3 导入时的版本兼容逻辑

```typescript
function isVersionCompatible(fileVersion: string, currentVersion: string): boolean {
  const [fileMajor, fileMinor] = fileVersion.split('.').map(Number);
  const [curMajor, curMinor] = currentVersion.split('.').map(Number);

  // MAJOR 必须完全匹配
  if (fileMajor !== curMajor) return false;

  // 文件 MINOR <= 当前 MINOR 即可（当前版本可读取低版本文件）
  // 文件 MINOR > 当前 MINOR 时，说明文件包含当前版本不认识的字段
  // 但如果是新增可选字段，仍然可以安全忽略
  // → 允许 fileMinor > curMinor，忽略未知字段（宽松加载）
  return true;
}
```

**决策**：MVP 采用 **宽松加载** 策略。
- 相同 MAJOR 版本：总是尝试加载，忽略未知字段
- 不同 MAJOR 版本：拒绝加载，提示用户更新应用

### 5.4 MVP 版本号初始值

| 字段 | 值 | 说明 |
|------|----|------|
| `version` | `"0.1.0"` | 首个 MVP 版本，0 MAJOR 表示正式版前 |
| `appVersion` | `"0.1.0"` | 与版本同步 |

---

## 6. 错误处理与边界状态

### 6.1 导出失败场景

| 场景 | 检测时机 | 处理方式 | 用户提示 |
|------|---------|---------|---------|
| 文件系统无写入权限 | 写入时 | 捕获异常，不生成文件 | "导出失败：无法写入文件" |
| 磁盘空间不足 | 写入时 | 捕获异常 | "磁盘空间不足，请清理后重试" |
| 文件路径无效 | 写入前 | 校验路径合法性 | "导出路径无效" |
| 序列化异常 | 序列化时 | 捕获异常，记录日志 | "导出失败：数据异常，请重试" |
| 导出过程中断 | 写入中 | 文件写入不完整（不覆盖原文件/先生成.tmp再重命名） | "导出未完成" |
| 分享服务不可用 | 调用分享时 | 系统分享面板不可用 | "分享暂时不可用，请稍后重试" |

### 6.2 导入失败场景

| 场景 | 检测时机 | 处理方式 | 用户提示 |
|------|---------|---------|---------|
| JSON 格式错误 | 解析时 | 捕获异常，显示错误，不进入编辑器 | "无法读取文件：格式错误" |
| 文件不存在 | 读取前 | 检查文件是否存在 | "文件不存在" |
| 必填字段缺失（version, project.title 等） | 校验时 | 显式校验，记录缺失字段 | "项目文件不完整：缺少以下字段…" |
| MAJOR 版本不匹配 | 校验时 | 拒绝加载 | "此项目文件由不同版本创建，请更新 ChoreoStage" |
| 视频文件缺失 | 加载后 | 非致命错误，允许进入编辑器 | "视频文件已移除，舞台编辑不受影响"（顶部黄色提示） |
| 数据部分损坏（如某个 dancer 数据残缺） | 加载后 | 跳过损坏的 dance r，加载其他数据 | "第 N 个舞者数据异常，已跳过" |
| `calibration` 数据格式异常 | 加载后 | 丢弃校准数据，回退到默认映射 | "舞台校准数据异常，已使用默认坐标映射" |

### 6.3 文件原子写入策略

为了防止保存中断导致文件损坏，第一版推荐使用**写入临时文件再重命名**策略：

```
1. 序列化完整 JSON 到内存
2. 写入临时文件 project_<id>.dance.tmp
3. 校验写入完整性（检查文件大小 > 0）
4. 重命名 .tmp → .dance（原子操作）
5. 若步骤 2-4 任意一步失败，删除 .tmp 文件
6. 返回成功/失败状态
```

### 6.4 部分数据可降级矩阵

| 数据节 | 是否必须 | 缺失降级行为 |
|--------|---------|-------------|
| `$.version` | 必选 | 拒绝加载 |
| `$.application` | 必选 | 拒绝加载 |
| `$.project` | 必选 | 拒绝加载 |
| `$.project.title` | 必选 | 拒绝加载 |
| `$.recognition` | 必选 | 拒绝加载 |
| `$.recognition.dancers[]` | 必选 | 每个 dancer 至少需要 `aiPath` 和 `label`；否则拒绝加载 |
| `$.editor.beatMarkers` | 必选 | 拒绝加载 |
| `$.editor.confirmedIds` | 必选 | 默认为空数组 |
| `$.editor.correctionPointsMap` | 必选 | 默认为空对象 |
| `$.editor.correctedPathsMap` | 必选 | 默认为空对象 |
| `$.editor.extraPoints` | 必选 | 默认为空数组 |
| `$.video` | 可选 | 无视频模式 |
| `$.calibration` | 可选 | 默认映射 |
| `$.editor.waveform` | 可选 | 波形区域留空 |

---

## 7. 与现有类型系统的兼容性

### 7.1 新增类型统一放入 `src/types/project.ts`

本规格定义的类型应集中放在新的 `src/types/project.ts` 中：

```
src/
  types/
    index.ts         # 现有 barrel export
    choreography.ts  # 现有（不动）
    editor.ts        # 现有（不动）
    video.ts         # T-004 新增
    recognition.ts   # T-005 建议新增
    project.ts       # ★ 本任务：项目文件类型
```

### 7.2 对现有类型的引用关系

```
project.ts ──import──→ choreography.ts (StagePoint)
                      → video.ts        (VideoInfo, 兼容)
                      → recognition.ts  (DancerFrame, RecognitionMetadata, 兼容)
```

- `project.ts` **不修改** 任何现有类型文件
- `project.ts` 引用 `StagePoint`（从 `choreography.ts`）
- `ProjectVideo` 与 `VideoInfo` **结构一致但独立定义**，避免循环依赖

### 7.3 与 ChoreographyState 的转换

加载项目文件时，需要将 `DanceProjectFile` 转换为 `ChoreographyState`：

```typescript
function projectFileToState(file: DanceProjectFile): ChoreographyState {
  // 从 recognition 还原 Choreography.dancers
  const dancers: Dancer[] = file.recognition.dancers.map((rcd, idx) => ({
    id: rcd.dancerId,
    label: rcd.label,
    position: { x: 50, y: 50 },   // 默认位置，播放时会根据 beat 插值更新
    aiPath: rcd.aiPath,
  }));

  return {
    choreography: {
      title: file.project.title,
      bpm: file.project.bpm,
      timeSignature: file.project.timeSignature,
      dancers,
      beatMarkers: file.editor.beatMarkers,
      waveform: file.editor.waveform ?? [],
    },
    videoInfo: file.video,
    videoStatus: file.video ? 'loaded' : 'none',
    calibration: file.calibration ?? undefined,
    confirmedIds: file.editor.confirmedIds,
    correctionPointsMap: file.editor.correctionPointsMap,
    correctedPathsMap: file.editor.correctedPathsMap,
    extraPoints: file.editor.extraPoints,
  };
}
```

### 7.4 反向转换：State → ProjectFile

```typescript
function stateToProjectFile(state: ChoreographyState, appVersion: string): DanceProjectFile {
  return {
    version: '0.1.0',
    application: 'ChoreoStage',
    appVersion,
    createdAt: state.choreography.createdAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    project: {
      title: state.choreography.title,
      bpm: state.choreography.bpm,
      timeSignature: state.choreography.timeSignature,
    },
    video: state.videoInfo ?? null,
    calibration: state.calibration ?? null,
    recognition: {
      sourceName: 'unknown',  // 不追踪具体来源
      fps: 30,                // 默认值
      totalFrames: 0,
      duration: state.videoInfo?.duration ?? 0,
      undetectedRate: 0,
      metadata: null,
      dancers: state.choreography.dancers.map(d => ({
        dancerId: d.id,
        label: d.label,
        aiPath: d.aiPath,
      })),
    },
    editor: {
      beatMarkers: state.choreography.beatMarkers,
      waveform: state.choreography.waveform,
      confirmedIds: state.confirmedIds,
      correctionPointsMap: state.correctionPointsMap,
      correctedPathsMap: state.correctedPathsMap,
      extraPoints: state.extraPoints,
    },
  };
}
```

---

## 8. 对 ChoreographyState 的扩展建议

当前 `ChoreographyState` 需要新增以下字段以容纳导入后的完整数据：

| 新增字段 | 类型 | 说明 |
|---------|------|------|
| `videoInfo` | `VideoInfo \| null` | 视频元数据（来自 T-004） |
| `videoStatus` | `VideoStatus` | 视频加载状态 |
| `videoError` | `VideoError \| undefined` | 视频错误信息 |
| `calibration` | `StageCalibration \| undefined` | 舞台校准数据（来自 T-006） |

这些扩展不在本任务中实现，但 T-008 规格的文件格式已为其预留位置。

---

## 9. 后续实现任务输入（T-019）

### 9.1 实现任务 T-019 需要完成

| 模块 | 文件 | 说明 |
|------|------|------|
| 类型定义 | `src/types/project.ts` | 所有本项目规格中定义的接口 |
| 保存服务 | `src/services/projectSave.ts` | `saveProject(state): Promise<void>` — 将 ChoreographyState 序列化并写入文件 |
| 加载服务 | `src/services/projectLoad.ts` | `loadProject(filePath): Promise<ChoreographyState>` — 读取 .dance 文件并还原状态 |
| 导出服务 | `src/services/projectExport.ts` | `exportProject(state, targetPath): Promise<void>` — 与 save 类似但可能包含分享调用 |
| 版本检查 | `src/utils/versionCheck.ts` | `isVersionCompatible(fileVersion, currentVersion): boolean` |
| Hooks | `src/hooks/useProjectSave.ts` | 封装保存逻辑的 hook（触发时机校验、loading 状态） |
| Hooks | `src/hooks/useProjectLoad.ts` | 封装加载逻辑的 hook（文件选择、校验、状态恢复） |

### 9.2 T-019 不做

- 文件自动备份和历史版本
- 云同步
- 批量导出/导入
- 项目文件加密
- PDF/图片/专业舞谱导出

---

## 10. 验收标准回顾

| 标准 | 达成情况 |
|------|---------|
| 保存内容清单完整 | ✅ §2 列出所有保存字段，含必要性分级 |
| 导入和重新打开的恢复范围明确 | ✅ §3 列出逐项恢复映射、遗漏项默认值、文件缺失降级策略 |
| 导出格式有版本号策略 | ✅ §5 定义 SemVer 兼容性、宽松加载策略、版本检查逻辑 |
| 能直接转化为后续保存/导出实现任务 | ✅ §9 给出 T-019 的模块划分和输入条件 |
| 与现有 T-012 类型系统兼容 | ✅ §7 确认不修改现有类型文件，只新建 `project.ts` |

---

## 附录 A：示例项目文件

```json
{
  "version": "0.1.0",
  "application": "ChoreoStage",
  "appVersion": "0.1.0",
  "createdAt": "2026-06-16T10:30:00.000Z",
  "updatedAt": "2026-06-16T12:15:00.000Z",

  "project": {
    "title": "Contemporary Piece",
    "bpm": 120,
    "timeSignature": "4/4"
  },

  "video": {
    "uri": "file:///storage/emulated/0/DCIM/dance_rehearsal.mp4",
    "duration": 120,
    "format": "mp4",
    "fileSize": 45000000,
    "width": 1920,
    "height": 1080,
    "selectedAt": 1718512200000
  },

  "calibration": {
    "calibrated": true,
    "corners": [
      { "x": 120, "y": 60 },
      { "x": 580, "y": 80 },
      { "x": 520, "y": 420 },
      { "x": 80, "y": 400 }
    ],
    "targetRect": [
      { "x": 0, "y": 0 },
      { "x": 100, "y": 0 },
      { "x": 100, "y": 100 },
      { "x": 0, "y": 100 }
    ],
    "sourceSize": { "width": 640, "height": 480 }
  },

  "recognition": {
    "sourceName": "mock-recognition",
    "fps": 30,
    "totalFrames": 3600,
    "duration": 120,
    "undetectedRate": 0,
    "metadata": null,
    "dancers": [
      {
        "dancerId": 1,
        "label": "Dancer 01",
        "aiPath": "M16 16 C12 25 14 33 25 34 C18 37 12 42 15 50",
        "averageConfidence": 0.95,
        "qualityMark": "excellent"
      },
      {
        "dancerId": 2,
        "label": "Dancer 02",
        "aiPath": "M36 32 C24 39 22 50 30 59 C20 66 24 75 32 82",
        "averageConfidence": 0.92,
        "qualityMark": "excellent"
      }
    ]
  },

  "editor": {
    "beatMarkers": [24, 28, 32, 36, 40],
    "waveform": [24, 32, 18, 42, 28, 36, 22, 48, 30],
    "confirmedIds": [1],
    "correctionPointsMap": {
      "4": [
        { "x": 46, "y": 45 },
        { "x": 52, "y": 73 },
        { "x": 39, "y": 92 }
      ]
    },
    "correctedPathsMap": {
      "4": [
        "M46 45 C59 55 55 67 52 73",
        "M52 73 C48 82 43 86 39 92"
      ]
    },
    "extraPoints": []
  }
}
```

## 附录 B：设计决策记录

| 决策 ID | 决策 | 理由 |
|---------|------|------|
| ADR-001 | MVP 保存格式为 JSON | 简单、可读、无需额外运行时依赖、易于版本控制 |
| ADR-002 | 保存扩展名为 `.dance` | 语义明确，区别于通用 JSON |
| ADR-003 | 版本号使用 SemVer，导入兼容性用宽松加载 | 平衡兼容性与开发速度 |
| ADR-004 | 保存 = 导出（第一版不区分） | 减少代码复杂度；后续版本可增逻辑（如导出时脱敏） |
| ADR-005 | 识别帧数据在项目文件中可选 | 帧数据体积大（每帧一个位置），MVP 只保证路径还原即可 |
| ADR-006 | 使用写 tmp 再重命名策略 | 防止写入中断导致的文件损坏 |
| ADR-007 | EditorState 快照为可选保存项 | 保留 vim-like 编辑体验（回到上次浏览位置），但非必须 |
