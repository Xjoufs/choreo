# T-005 自动识别结果与 Mock 边界规格

> 产出任务：T-005
> 关联类型系统：T-012
> 关联产品边界：T-001

---

## 1. 核心原则

### P1. 第一版全部使用 mock 识别结果

第一版（v0.1 MVP）**不接入任何真实 CV pipeline**。所有"自动识别"效果均由 `src/data/mockChoreography.ts` 中的静态数据提供。这是在 T-001（§5）中明确的范围约束，本规格不做改变。

### P2. UI 层只依赖数据契约，不依赖 CV 实现

任何 UI 组件（StageBoard、Timeline、CorrectionPanel 等）不得直接引用 mock 数据源的具体路径或格式。所有数据必须通过**数据契约接口**接入。

### P3. 数据契约是 UI 与未来 CV 的唯一接口

数据契约的定义是：

> **数据结构定义 + 数据源接口 + 数据项字段语义**

未来的真实 CV pipeline 只需实现同一个数据源接口，即可替换 mock 数据，无需改动任何 UI 组件代码。

### P4. 不推翻 T-012 已完成类型

已有类型（`Dancer`、`StagePoint`、`Choreography` 等）不动。但识别契约需要补充 T-012 未覆盖的时间维度与置信度字段——这些补充放在**独立的识别契约类型层**中，不修改 T-012 的现有定义。

---

## 2. 识别结果数据契约

### 2.1 识别数据源的架构层

```
┌─────────────────────────────────────────────────┐
│                    UI Layers                      │
│  StageBoard / Timeline / CorrectionPanel         │
│  依赖：Choreography Dancer StagePoint（T-012）    │
└────────────────────┬────────────────────────────┘
                     │ 只读 choreography / dancer
                     ▼
┌─────────────────────────────────────────────────┐
│              ChoreographyContext                  │
│  状态：ChoreographyState                          │
│  来源：RecognitionDataSource 适配后写入             │
└────────────────────┬────────────────────────────┘
                     │ 实现 RecognitionDataSource
                     ▼
┌─────────────────────────────────────────────────┐
│          RecognitionDataSource (接口层)           │
│  getChoreography(): Promise<RecognitionResult>   │
│  返回：标准化识别结果                               │
└────────────────────┬────────────────────────────┘
                     │ 具体实现
                     ▼
┌────────────────────┴────────────────────────────┐
│ 实现 A（当前）         │ 实现 B（未来）            │
│ MockRecognitionSource  │ CVPipelineSource        │
│ 读取 mockChoreography  │ 调 CV 模型 / 视频处理    │
└────────────────────────┴─────────────────────────┘
```

### 2.2 数据契约定义

以下类型定义作为**参考契约**。它们描述的是"识别 pipeline 最终产出什么"，不是直接替换 T-012，而是作为 T-012 与 CV pipeline 之间的中间层。

#### 2.2.1 单舞者单帧识别数据

```typescript
/** 一帧中某个舞者的识别结果。 */
interface DancerFrame {
  /** 舞者编号，与 T-012 Dancer.id 对齐 */
  dancerId: number;
  /** 帧序号（0-based） */
  frameIndex: number;
  /** 时间戳（秒） */
  timestamp: number;
  /** 舞台坐标 (0–100 空间) */
  position: StagePoint;
  /** 检测置信度 0–1，1 为最高 */
  confidence: number;
}
```

#### 2.2.2 单个舞者完整识别结果

```typescript
/** 一个舞者在整段视频中的识别结果。 */
interface DancerRecognition {
  /** 舞者编号，与 T-012 Dancer.id 对齐 */
  dancerId: number;
  /** 显示标签 */
  label: string;
  /** 按时间排序的逐帧位置数据 */
  frames: DancerFrame[];
  /**
   * 从 frames 插值生成的 SVG 路径字符串。
   * 写入 T-012 Dancer.aiPath。
   */
  aiPath: string;
  /** 所有帧的平均置信度 */
  averageConfidence: number;
  /**
   * 检测质量标记。
   * - excellent: 全部帧 confidence ≥ 0.9
   * - good: 全部帧 confidence ≥ 0.7
   * - fair: 多数帧 confidence ≥ 0.5
   * - poor: 大量低置信度或跟踪丢失
   * - unrecognized: 完全未能识别
   */
  qualityMark: "excellent" | "good" | "fair" | "poor" | "unrecognized";
}
```

#### 2.2.3 整体识别产出

```typescript
/** 视频识别的完整产出。 */
interface RecognitionResult {
  /** 源视频标识 */
  videoSource: string;
  /** 视频时长（秒） */
  duration: number;
  /** 视频帧率 */
  fps: number;
  /** 总帧数 */
  totalFrames: number;
  /** 识别成功的舞者列表 */
  dancers: DancerRecognition[];
  /** 检测失败的帧占比 (%) */
  undetectedRate: number;
  /** 元数据 */
  metadata: RecognitionMetadata;
}
```

#### 2.2.4 识别元数据

```typescript
/** 识别 pipeline 的执行元数据，不进入 UI 渲染逻辑。 */
interface RecognitionMetadata {
  /** 原始视频宽度（像素） */
  sourceWidth: number;
  /** 原始视频高度（像素） */
  sourceHeight: number;
  /** 实际检测帧率（fps，可能低于视频帧率） */
  detectionRate: number;
  /** 模型版本信息（如 "mediapipe-pose-v0.1"） */
  modelVersion: string;
  /** 识别完成时间戳 */
  processedAt: string;
}
```

#### 2.2.5 数据源接口

```typescript
/**
 * 识别数据源接口。
 * UI 层和 ChoreographyContext 只通过此接口获取数据。
 */
interface RecognitionDataSource {
  /** 加载识别结果 */
  load(): Promise<RecognitionResult>;
  /** 数据源标识，用于日志和 debug */
  readonly sourceName: string;
  /** 是否可用（mock 永远 true，CV 视 pipeline 状态而定） */
  isAvailable(): boolean;
}
```

---

## 3. T-012 类型系统缺口分析

对照 T-005 要求的五项核心字段：

| 字段 | T-012 覆盖情况 | 分析 |
|------|---------------|------|
| **舞者 ID** | ✅ `Dancer.id: number` | 完全覆盖 |
| **时间点/帧** | ❌ 缺失 | `Dancer` 只有单个 `position`，没有逐帧位置序列。`aiPath` 是 SVG 路径字符串，没有结构化帧数据。**需在识别契约层新增 `DancerFrame`** |
| **舞台点位** | ✅ `StagePoint { x, y }` + `Dancer.position` | 完全覆盖。坐标空间 0–100 已定义 |
| **AI 轨迹** | ⚠️ 部分覆盖 | `Dancer.aiPath: string` 存储了路径字符串，但这是**渲染格式**而非数据格式。识别 pipeline 应输出结构化帧数据，由适配器插值生成 SVG 路径 |
| **置信度/质量标记** | ❌ 缺失 | 无任何置信度或质量字段。**需在识别契约层新增 `DancerFrame.confidence` 和 `DancerRecognition.qualityMark`** |

### 累计缺口

1. **时间维度缺失** — `Dancer` 没有时间概念。当前 mock 数据中每名 dancer 只有一个固定位置，没有随帧变化。
2. **置信度缺失** — 没有检测质量度量。
3. **数据格式混杂** — `aiPath` 是 SVG 展示格式，不是结构化数据格式。未来 CV pipeline 应产出结构化帧数据，再转换为 SVG
4. **无数据源抽象** — 组件直接 import `mockChoreography.ts`（`StageBoard.tsx:13`、`Timeline.tsx:7`、`ChoreographyContext.tsx:5`），替换时需要修改多文件。

### 非缺口确认

- **舞者 ID → Dancer.id** 完全适用
- **StagePoint 坐标空间 0–100** 完全适用
- **Choreography 顶层结构（title, bpm, timeSignature）** 仍作为最终载体，但识别结果需适配到这个结构

---

## 4. Mock 数据到真实识别 Pipeline 的替换边界

### 4.1 替换边界定义

替换发生在 **`RecognitionDataSource` 接口实现层**。

```
替换前（当前状态）：
   mockChoreography.ts ──直接import──→ StageBoard / Timeline
                                     ──useReducer──→ ChoreographyContext
   
替换过渡状态（本规格要求）：
   MockRecognitionSource ──→ ChoreographyContext ──→ UI 组件
   (实现 RecognitionDataSource)

替换后（未来 CV 接入）：
   CVPipelineSource ──→ ChoreographyContext ──→ UI 组件
   (实现 RecognitionDataSource, UI 零改动)
```

### 4.2 具体替换步骤（供后续任务参考）

| 步骤 | 改动文件 | 说明 |
|------|---------|------|
| 1 | 新建 `src/data/RecognitionDataSource.ts` | 定义数据源接口和契约类型 |
| 2 | 新建 `src/data/MockRecognitionSource.ts` | 将 `mockChoreography.ts` 包装为实现了 `RecognitionDataSource` 的适配器 |
| 3 | 修改 `ChoreographyContext.tsx` | 不再直接 import `mockChoreography`，改为通过 `RecognitionDataSource` 加载数据 |
| 4 | 修改 `StageBoard.tsx` | 移除直接 import `dancers` from `../data/mockChoreography`，改为通过 context 获取 |
| 5 | 修改 `Timeline.tsx` | 移除直接 import `beatMarkers` / `waveform` from `../data/mockChoreography` |
| 6 | 未来：新建 `src/data/CVPipelineSource.ts` | 实现 `RecognitionDataSource`，接入真实 CV |

> ⚠️ 以上步骤属于后续实现任务（建议 T-020+），当前 T-005 **只定义规格，不执行代码修改**。

### 4.3 替换时 UI 层零改动的保证

当替换从 Mock → CV 时，以下行为必须保持：

- `ChoreographyState.choreography.dancers` 仍然是 `Dancer[]` 类型
- 每个 `Dancer` 仍然有 `id`, `label`, `position`, `aiPath`, `correctedPath?`, `correctionPoints?`
- `Dancer.position` 仍然表示**当前时间点的位置**（由 editor beat 驱动）
- `Dancer.aiPath` 仍然是 SVG 路径字符串
- 校正流程（`correctionPoints`, `correctedPath`）完全不受数据源替换的影响

### 4.4 CV Pipeline 接入时需提供的适配逻辑

未来的 CV 实现需在 `RecognitionDataSource` 层完成以下转换：

1. **帧序列 → SVG 路径**：将 `DancerFrame[]` 插值生成 SVG `M... C...` 路径字符串
2. **逐帧位置 → 单一 position**：根据当前帧/节拍索引，从帧序列中找到对应的 `StagePoint`
3. **置信度 → qualityMark**：根据 `confidence` 统计分布，映射为 5 级质量标记
4. **原始坐标 → 0–100 舞台空间**：将像素坐标映射到 0–100 的标准化空间
5. **帧率对齐**：将视频帧率与节拍标记对齐

---

## 5. 状态管理中的数据契约关系

### 5.1 ChoreographyState 与识别数据的关系

```typescript
// 当前 ChoreographyState（T-013）
interface ChoreographyState {
  choreography: Choreography;        // ← 识别数据 + 元数据
  confirmedIds: number[];             // ← 编辑状态
  correctionPointsMap: ...;           // ← 编辑状态
  correctedPathsMap: ...;             // ← 编辑状态
  extraPoints: ...;                   // ← 编辑状态
}
```

识别数据只占据 `ChoreographyState.choreography` 及其下属字段：

- `choreography.dancers[].id` — 识别所得 ID
- `choreography.dancers[].label` — 识别标签
- `choreography.dancers[].position` — 从识别帧序列取出的当前位置
- `choreography.dancers[].aiPath` — 从识别帧序列插值的 SVG 轨迹
- `choreography.beatMarkers` — 从识别 pipeline 或音频分析得出
- `choreography.waveform` — 从音频分析得出（或 mock）

所有 `correctionPointsMap`、`correctedPathsMap`、`confirmedIds` 等属于**编辑层状态**，与识别数据源**完全解耦**。

### 5.2 EditorState 与识别数据的关系

`EditorState`（段选择、曲目、编辑模式、工具选择等）与识别数据**完全无关**，是纯 UI 状态。

---

## 6. 后续真实识别 Spike 的输入输出要求

### 6.1 输入

- 一段视频文件（MP4，手机拍摄，30fps，720p 以上）
- 舞台为俯视或近似俯视视角
- 舞者数量 1–8 人
- 舞者在画面中明显可辨（非遮挡严重）

### 6.2 预期输出（Spike 验证目标）

- 每位舞者的 `DancerFrame[]`（帧序号、时间戳、坐标、置信度）
- 整体 `RecognitionMetadata`
- 通过 `RecognitionDataSource` 接口能在 UI 中替换 mock

### 6.3 Spike 不做

- 不接入任何三方可商用模型（只做可行性验证）
- 不优化检测速度（允许后处理）
- 不做端到端产品集成（只需输出标准格式数据）

---

## 7. 验收标准回顾

| 标准 | 达成情况 |
|------|---------|
| Mock 与真实识别的边界清楚 | ✅ 契约隔离层已定义，替换步骤明确 |
| UI 层需要的数据字段明确 | ✅ 识别字段与编辑字段已区分；缺口已标出 |
| 能指导后续真实识别或服务端接入任务 | ✅ §6 给出 Spike 输入输出要求 |
| 不推翻 T-012 已完成的数据模型 | ✅ 现有类型不动；补充类型独立于 T-012 |

---

## 附录 A：当前代码中违反契约解耦的风险点

以下文件中存在直接 import mock 数据的问题，建议在后续任务中修复：

| 文件 | 行号 | 问题 | 建议修复方式 |
|------|------|------|-------------|
| `src/components/StageBoard.tsx` | 13 | `import { dancers } from "../data/mockChoreography"` | 改为通过 props 或 context 获取 |
| `src/components/Timeline.tsx` | 7 | `import { beatMarkers, waveform } from "../data/mockChoreography"` | 改为通过 props 或 context 获取 |
| `src/state/ChoreographyContext.tsx` | 5 | `import { dancers, beatMarkers, waveform } from "../data/mockChoreography"` | 改为通过 RecognitionDataSource 加载 |

## 附录 B：推荐类型文件布局

```
src/
  types/
    index.ts                    # 现有 barrel export（不动）
    choreography.ts            # 现有类型（不动）
    editor.ts                  # 现有类型（不动）
    recognition.ts             # ★ 新建：识别契约类型
      - DancerFrame
      - DancerRecognition
      - RecognitionResult
      - RecognitionMetadata
      - RecognitionDataSource（接口）
  data/
    mockChoreography.ts        # 现有 mock 数据（保留）
    MockRecognitionSource.ts   # ★ 新建：mock 数据源实现
    RecognitionDataSource.ts   # ★ 新建：接口重导出（可选）
    CVPipelineSource.ts        # ★ 未来：CV 数据源实现
```
