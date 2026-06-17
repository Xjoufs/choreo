# T-007 手动修正交互规格

> 产出任务：T-007
> 关联任务：T-014（路径编辑引擎实现）、T-006（舞台坐标体系）

---

## 目录

1. [概述](#1-概述)
2. [五种编辑模式的用户动作与结果](#2-五种编辑模式的用户动作与结果)
3. [AI 轨迹与人工修正轨迹的视觉区分](#3-ai-轨迹与人工修正轨迹的视觉区分)
4. [修正确认、取消和回退策略](#4-修正确认取消和回退策略)
5. [与 T-014 路径编辑引擎的对照检查](#5-与-t-014-路径编辑引擎的对照检查)
6. [与 T-006 舞台坐标体系的一致性](#6-与-t-006-舞台坐标体系的一致性)
7. [现存差距与风险](#7-现存差距与风险)
8. [验收标准回顾](#8-验收标准回顾)

---

## 1. 概述

本文档描述用户如何在 StudioEditor 中手动修正舞者点位和轨迹的交互规格。与 **T-014 路径编辑引擎**对照形成可检查规格，与 **T-006 舞台坐标体系**保持一致。

**阅读前提**：读者应理解五个编辑模式（Select / Move / Add Point / Delete Point / Split），以及 AI 虚线路径与红色实线修正路径的概念。

---

## 2. 五种编辑模式的用户动作与结果

### 2.1 Select 模式

#### 用户动作

| 动作 | 输入方式 | 触发条件 |
|------|---------|---------|
| 选中一个舞者 | 点击 Dancer Pin（圆形编号按钮） | 任意位置 |
| 选中一个修正点 | 点击舞台上的修正圆点（红色描边） | 点击位置距某修正点 ≤ 4 viewBox 单位 |
| 取消选中修正点 | 点击舞台空白区域（不靠近任何修正点） | 当前有选中的修正点 |
| 切换选中舞者 | 点击另一个舞者的 Dancer Pin | — |

#### 系统结果

| 动作 | 状态变更 | 视觉反馈 |
|------|---------|---------|
| 选中舞者 | `EditorState.selectedId` ← 目标 dancer id；`selectedPointIndex` ← null | Dancer Pin 放大、变红；CorrectionPanel 更新舞者信息 |
| 选中修正点 | `EditorState.selectedPointIndex` ← 目标索引 | 该圆点放大至 r=1.6，填充和描边变为琥珀色（AMBER）；其他点保持 r=1.1 白底红边 |
| 取消选中修正点 | `selectedPointIndex` ← null | 所有修正点恢复默认样式 |
| 切换选中舞者 | 同「选中舞者」 | 舞台切换为显示目标舞者的修正点和路径 |

#### 当前实现检查

- ✅ `onPanResponderGrant` 在 Select 模式下调用 `findNearestPointIndex` 并触发 `onPointSelect`
- ✅ `onPointSelect` → dispatch `SET_SELECTED_POINT_INDEX`
- ✅ 选中态视觉：圆点 radius 1.6 vs 1.1，AMBER 填充+描边 vs 白底红边
- ❌ **空白区域点击不会取消选中** — `onPanResponderGrant` 在 Select 模式下，如果 `nearest < 0` 则什么也不做，`selectedPointIndex` 保持原值
- ✅ Dancer Pin 点击通过独立的 `Pressable.onPress` → `onSelect` → `SET_SELECTED_ID` + 清空 `selectedPointIndex`，行为正确

---

### 2.2 Move 模式

#### 用户动作

| 动作 | 输入方式 | 触发条件 |
|------|---------|---------|
| 开始拖拽修正点 | 手指按下一个修正点并开始拖动 | 当前在 Move 模式，点击位置距某修正点 ≤ 4 |
| 拖拽修正点 | 手指在舞台表面滑动 | 已有选中的修正点（`selectedPointIndex !== null`） |
| 结束拖拽 | 手指抬起 | — |
| 重新选中修正点 | 点击舞台上一个未选中的修正点 | 当前无选中点或点击的是不同点 |

#### 系统结果

| 动作 | 状态变更 | 视觉反馈 |
|------|---------|---------|
| 开始拖拽 | `selectedPointIndex` ← 目标索引 | 选中状态视觉（同 Select） |
| 拖拽中 | `correctionPointsMap[dancerId][index]` ← 实时更新的 `(x, y)` | 圆点跟随手指移动；`correctedPath` 实时重算并刷新 SVG |
| 结束拖拽 | 坐标已经更新到最新位置，无额外操作 | 圆点和路径停驻在最终位置 |
| 重新选中 | 同 Select 模式选中点行为 | — |

#### 当前实现检查

- ✅ `onPanResponderGrant` 在 Move 模式下先 `onPointSelect(nearest)` 选中点
- ✅ `onPanResponderMove` 在 `editMode === "Move" && selectedPointIndex !== null` 时调用 `onPointMove`
- ✅ `onPointMove` → dispatch `UPDATE_CORRECTION_POINT` → reducer 替换数组中的目标元素（创建新数组）→ `useMemo` 依赖 `activePoints` 变化 → 重新计算 `correctedPath`
- ✅ `onMoveShouldSetPanResponder` 返回 `editMode === "Move" && selectedPointIndex !== null`，确保只有 Move 模式且有选中点时拖拽手势生效
- ❌ **`pathStrength` 未参与路径插值** — `EditorState.pathStrength` 存在且可在 UI 中调节，但 `pointsToSmoothPath` 不接受 strength 参数，内部 `tension` 硬编码为 0.5。用户调节 Path Strength 滑块无实际效果
- ❌ **无最小点距保护** — 拖拽时未阻止两个修正点重合（可拖到一个点上），可能导致后续插值退化

---

### 2.3 Add Point 模式

#### 用户动作

| 动作 | 输入方式 | 触发条件 |
|------|---------|---------|
| 新增修正点 | 点击舞台任意空白区域 | 当前在 Add Point 模式 |

#### 系统结果

| 动作 | 状态变更 | 视觉反馈 |
|------|---------|---------|
| 新增修正点 | `correctionPointsMap[dancerId]` ← 追加新点（坐标来自 `screenToStage`） | 新的红色圆点出现在点击位置；`correctedPath` 重新计算并刷新 |
| 点击靠近已有修正点 | 仍然添加一个新点（不与已有点合并或吸附） | 新点出现在点击位置（可能和已有点很接近） |

#### 当前实现检查

- ✅ `onPanResponderGrant` 在 Add Point 模式下调用 `onStageTap(pt)`
- ✅ `screenToStage` 正确将屏幕坐标映射到 viewBox 0-100 空间
- ✅ `handleStageTap` 中 dispatch `ADD_CORRECTION_POINT` → reducer 追加新点
- ⚠️ `handleStageTap` 中还有一个显式的 `SET_CORRECTED_PATHS` 调用，使用 `[...activePoints, point]` 预计算路径。这个调用是**冗余的**——`correctedPath` 的 `useMemo` 会在 dispatch 后的下一次渲染中自动重算。但此冗余调用不会造成错误。
- ❌ **无临近点去重策略** — 如果用户连续点击很近的位置，会产生重叠的修正点。添加时不会检查与最近已有点的距离阈值
- ❌ **无最小点数校验** — 当前 `pointsToSmoothPath` 在 points.length < 2 时返回 `""`，但添加第一个点后路径不会显示（因为不足两个点），用户可能困惑

---

### 2.4 Delete Point 模式

#### 用户动作

| 动作 | 输入方式 | 触发条件 |
|------|---------|---------|
| 删除一个修正点 | 点击一个已有的修正圆点 | 当前在 Delete Point 模式，点击位置距某修正点 ≤ 4 |

#### 系统结果

| 动作 | 状态变更 | 视觉反馈 |
|------|---------|---------|
| 删除修正点 | `correctionPointsMap[dancerId]` ← remove 该点；`selectedPointIndex` ← null | 该圆点消失；`correctedPath` 重算（如果剩余点 ≥ 2 则显示新路径，否则路径隐藏） |
| 删除最后一个修正点 | `correctionPointsMap` 中移除该 dancer 的 key（回退到 mock 数据） | 无修正点，无修正路径 |

#### 当前实现检查

- ✅ `onPanResponderGrant` 在 Delete Point 模式下调用 `onPointDelete(nearest)`
- ✅ `handlePointDelete` → dispatch `DELETE_CORRECTION_POINT` → reducer 中 filter 移除，如果结果为空数组则删除 key（fallback 到 mock 数据）
- ✅ `selectedPointIndex` 一并清空
- ❌ **删除最后一个修正点时触发 fallback 到 mock 数据** — 这个行为可能需要商榷。如果 mock 数据中 dancer 4 有 3 个 `correctionPoints`（{46,45}, {52,73}, {39,92}），用户删除完所有修正点后回退到这 3 个 mock 点，可能不是用户期望的「恢复到无修正状态」
- ❌ **无删除确认** — 点击即删除，没有二次确认或撤销机会

---

### 2.5 Split 模式

#### 用户动作

| 动作 | 输入方式 | 触发条件 |
|------|---------|---------|
| 在修正点处拆分路径 | 点击一个已有的修正圆点 | 当前在 Split 模式，点击位置距某修正点 ≤ 4 |

#### 系统结果

| 动作 | 状态变更 | 视觉反馈 |
|------|---------|---------|
| 拆分路径 | `correctedPathsMap[dancerId]` ← 两段独立路径字符串；`selectedPointIndex` ← null | 原来的单条红色修正路径变为两条独立的红色路径连接在同一点上；每段路径可以独立渲染 |

#### 当前实现检查

- ✅ `onPanResponderGrant` 在 Split 模式下调用 `onPointSplit(nearest)`
- ✅ `handlePointSplit` → `splitPointsAt(activePoints, index)` → 分别对两段调用 `pointsToSmoothPath` → dispatch `SET_CORRECTED_PATHS`
- ✅ `StageBoard` 在 `correctedPaths.length >= 2` 时渲染多条路径（`showSplitPaths` 为 true）
- ❌ **拆分后无法重新合并** — 没有配套的合并（Merge/Join）模式，用户无法将两段路径重新连接为一段
- ❌ **拆分后原修正点数组与拆分路径分离** — `correctedPathsMap` 存储的是 SVG path 字符串而非点数组，拆分后用户无法再通过修正点交互来编辑拆分后的路径（修正点只影响 `correctedPath`，不影响已存储的 `correctedPathsMap`）
- ⚠️ `splitPointsAt` 的实现让拆分点（index 位置的元素）同时属于两段路径的端点，这是正确的——两段路径在该点连续

---

## 3. AI 轨迹与人工修正轨迹的视觉区分

### 3.1 当前实现

| 要素 | 样式 | 含义 |
|------|------|------|
| AI 路径（全部舞者） | 虚线 teal（`#81aba5`），strokeWidth=0.8，strokeDasharray="2.2 1.8" | AI 自动识别的原始路径 |
| 修正路径（单段） | 实线红色（`#d84343`），strokeWidth=0.65 | 用户修正后的完整路径 |
| 修正路径（多段——Split 后） | 每条独立渲染为实线红色，同单段样式 | 用户拆分后的多段修正路径 |
| 修正圆点（未选中） | 白底红边圆点，r=1.1 | 路径上的控制点（可编辑） |
| 修正圆点（选中） | 琥珀色（AMBER）填充+描边，r=1.6 | 当前选中的控制点 |
| 图例（SVG 右下角） | 虚线 teal → "AI Detected"；实线 red → "Corrected" | 图例说明 |

### 3.2 分层渲染顺序（SVG z-order）

```
Layer 1: 舞台边框和网格 ────────── 最底层
Layer 2: AI 路径（全部舞者） ───── 虚线 teal
Layer 3: 修正路径（单段或 Split） ── 实线红色（覆盖在 AI 路径之上）
Layer 4: Dancer 4 示例注释 ─────── 虚线红色（仅当无修正路径时，从 mock 数据保留）
Layer 5: 修正圆点 ─────────────── 白色/琥珀色圆点
Layer 6: 图例 ─────────────────── 最顶层（不遮挡编辑区域）
Layer 7: 触摸层 ───────────────── 透明 PanResponder 层（交互层面）
Layer 8: Dancer Pins ──────────── Pressable 覆盖层（可点击编号）
```

### 3.3 设计原则

- **AI 路径始终可见**作为参考基底，修正路径叠加在其上
- **修正路径优先**——实线覆盖虚线，红色与 teal 形成高对比
- **修正圆点仅在修正路径相关时显示**——追加/删除/拖拽操作都围绕这些圆点
- **图例始终显示**——帮助用户理解两种路径的语义

### 3.4 当前实现检查

- ✅ AI 路径和修正路径的区分满足视觉设计要求
- ✅ 颜色+线型组合（teal 虚线 vs red 实线）提供了冗余的区分方式（色盲友好）
- ✅ 分层顺序正确（修正路径在 AI 路径之上，圆点在路径之上）
- ✅ 图例存在且内容准确
- ❌ **没有"差异高亮"模式** — 用户无法直观看到修正路径与 AI 路径的差异区域（哪段被改了、多了/少了哪些弯曲）
- ❌ **没有路径可见性独立控制** — `EditorState.visible` 控制的是全体舞者还是当前选中舞者？当前 `StageBoard` 对所有舞者始终渲染 AI 路径，而 `visible` 和 `solo` 状态在 StageBoard 中未被使用

---

## 4. 修正确认、取消和回退策略

### 4.1 当前确认机制

```
用户点击 CorrectionPanel 中的 Confirm 按钮
  → handleConfirm()
    → dispatch SET_CORRECTED_PATHS（持久化当前 correctedPath）
    → toggle CONFIRM_DANCER / UNCONFIRM_DANCER（切换 confirmed 状态）
```

#### 当前确认的语义

| 状态 | UI 显示 | 含义 |
|------|---------|------|
| 未确认（Correction 状态） | 状态标签 "Corrected"，按钮 "Confirm"（teal 色） | 用户已做了修正但尚未确认 |
| 已确认（Confirmed 状态） | 状态标签 "Confirmed"（绿色），按钮 "Done"（深色） | 用户确认修正结果满意 |

#### 缺陷分析

1. **确认不锁定编辑** — 确认后用户仍然可以继续添加/移动/删除修正点，`confirmed` 只是一个 boolean 标签
2. **确认后再次点击变为"未确认"** — `handleConfirm` 在已确认时 `UNCONFIRM_DANCER`，这是 toggle 行为而非不可逆提交
3. **修改立刻生效，无撤销栈** — 点添加/移动/删除都是立即修改状态，没有提供 Undo/Redo
4. **没有"接受并关闭"流程** — 确认后编辑界面不变，用户无法主动"退出修正模式"

### 4.2 缺少的取消功能

取消功能应包含以下场景：

| 场景 | 用户期望 | 当前支持 |
|------|---------|---------|
| 移动修正点时手指滑歪、松开了 | 撤销这次移动，回到移动前位置 | ❌ — `onPanResponderRelease` 无操作，移动已通过实时更新永久生效 |
| 误添加了一个修正点 | 撤销这次添加 | ❌ — 只能手动切换到 Delete 模式删除 |
| 误删了一个修正点 | 撤销这次删除 | ❌ — 已删除的点无法恢复 |
| 对一系列修正不满意，想全部推倒 | "丢弃所有修改" | ❌ — 用户只能手动逐项逆操作 |
| 确认后发现结果不理想 | "撤回确认" | ✅ — 再次点击 Confirm 就是撤回（toggle 语义），但确认本身无实质锁定，撤回也无实质影响 |

### 4.3 推荐的 Undo 策略（不在此任务实现）

针对目前的开放点，推荐的开发者实现方向：

```
方案 A：单层撤销（适合 MVP）
  - 每次破坏性操作（add/delete/move）前，快照当前 dancer 的 correctionPoints 到 previousState
  - 加一个 "Undo" 按钮，恢复到上一个快照
  - 只有一个撤销层级（只能回退一步）

方案 B：操作栈（更完整）
  - 维护 correctionHistory: Map<dancerId, StagePoint[][]>
  - 每次操作 push 当前状态快照
  - 撤销 = pop 恢复到上一个快照
  - 可多次撤销到任意历史点
```

---

## 5. 与 T-014 路径编辑引擎的对照检查

T-014 要求路径编辑引擎实现的五项功能。下面是逐项对照。

### 5.1 Select 模式

| T-014 要求 | 当前实现状态 | 检查结果 |
|-----------|------------|---------|
| 点击 correction handle（红色圆点）选中它 | ✅ 通过 PanResponder 实现，点击命中检测使用 `findNearestPointIndex`，阈值 HIT_THRESHOLD = 4 | ✅ 通过 |
| 选中的点放大/变色以示区分 | ✅ 选中态：r=1.6, fill=AMBER, stroke=AMBER；未选中：r=1.1, fill=white, stroke=RED | ✅ 通过 |
| 选中态存入 Context（selectedPointIndex） | ✅ `EditorState.selectedPointIndex: number \| null`，由 `SET_SELECTED_POINT_INDEX` action 管理 | ✅ 通过 |

### 5.2 Move 模式

| T-014 要求 | 当前实现状态 | 检查结果 |
|-----------|------------|---------|
| 选中 correction point 后在 Stage 上拖拽 | ✅ PanResponder 在 Move 模式下对 `onPanResponderMove` 回调调用 `onPointMove` | ✅ 通过 |
| 拖拽过程中实时更新坐标 | ✅ `onPointMove` → dispatch `UPDATE_CORRECTION_POINT` → reducer 更新数组 | ✅ 通过 |
| 拖拽结束后更新 correctedPath | ✅ `correctedPath` 通过 `useMemo` 自动重算 | ✅ 通过 |
| 使用 PanResponder 实现 | ✅ PanResponder.create，条件是 `isEditing` 和 Move 模式 | ✅ 通过 |

### 5.3 Add Point 模式

| T-014 要求 | 当前实现状态 | 检查结果 |
|-----------|------------|---------|
| 点击舞台空白区域添加新点 | ✅ `onPanResponderGrant` → `onStageTap(pt)` → dispatch `ADD_CORRECTION_POINT` | ✅ 通过 |
| 新点坐标按 viewBox 0-100 映射 | ✅ 使用 `screenToStage`（封装在 StageBoard 内部） | ✅ 通过 |
| 添加后自动重算路径插值 | ✅ `correctedPath` useMemo 自动重算 | ✅ 通过 |

### 5.4 Delete Point 模式

| T-014 要求 | 当前实现状态 | 检查结果 |
|-----------|------------|---------|
| 点击已有 correction point → 从数组删除 | ✅ `onPanResponderGrant` → `onPointDelete(nearest)` → dispatch `DELETE_CORRECTION_POINT` | ✅ 通过 |
| 删除后重新计算路径 | ✅ `correctedPath` useMemo 自动重算 | ✅ 通过 |

### 5.5 Split 模式

| T-014 要求 | 当前实现状态 | 检查结果 |
|-----------|------------|---------|
| 点击 correction point → 在该点拆分为两段 | ✅ `onPanResponderGrant` → `onPointSplit(nearest)` → `splitPointsAt` → dispatch `SET_CORRECTED_PATHS` | ✅ 通过 |
| 存储为 correctedPaths: string[] | ✅ `correctedPathsMap[ dancerId ]: string[]` | ✅ 通过 |
| 两段路径分别渲染 | ✅ StageBoard 中 `showSplitPaths` 渲染 `correctedPaths.map` 为独立 Path 元素 | ✅ 通过 |

### 5.6 整个编辑引擎

| T-014 要求 | 当前实现状态 | 检查结果 |
|-----------|------------|---------|
| 所有操作在当前选中 dancer 上生效 | ✅ 所有 handler 使用 `editor.selectedId` | ✅ 通过 |
| 使用屏幕坐标到 viewBox 的映射 | ✅ `screenToStage`（内嵌在 StageBoard，也定义在 `src/utils/stageCoords.ts`） | ✅ 通过 |
| 路径插值算法（Catmull-Rom/贝塞尔） | ✅ `pointsToSmoothPath` 使用 Catmull-Rom → cubic Bézier 转换（`tension=0.5`） | ✅ 通过 |
| 封装 stageCoords.ts | ✅ `src/utils/stageCoords.ts` — `screenToStage`, `stageDistance`, `findNearestPointIndex` | ✅ 通过 |

### 5.7 总体评价

**当前代码已完整实现了 T-014 要求的路径编辑引擎的全部五项功能**。T-014 中描述的"五种模式仅改变 UI 标签"是任务启动时的初始状态，但在当前代码库中编辑行为已全部实现。

**代码路径总结**：

```
用户触摸交互
  → StageBoard.tsx (PanResponder 手势处理)
    → onPointSelect / onPointMove / onStageTap / onPointDelete / onPointSplit
      → StudioEditor.tsx (业务逻辑编排)
        → dispatch EditorAction / ChoreographyAction
          → EditorContext.tsx / ChoreographyContext.tsx (状态更新)
            → useMemo 重新计算 correctedPath
              → StageBoard.tsx (SVG 重新渲染)
```

---

## 6. 与 T-006 舞台坐标体系的一致性

### 6.1 坐标系对齐

| T-006 规格 | 当前实现 | 一致性 |
|-----------|---------|--------|
| 坐标范围 x ∈ [0,100], y ∈ [0,100] | Stage SVG viewBox="0 0 100 100"；`screenToStage` clamp 到 [0,100] | ✅ |
| x 轴方向：上场口(0)→下场口(100)（观众视角） | 与 SVG viewBox 的 x 方向一致 | ✅ |
| y 轴方向：上场(0)→下场(100)（观众视角） | StageFooter 中的 UPSTAGE/DOWNSTAGE 标签与 y 轴方向一致 | ✅ |
| `StagePoint { x: number, y: number }` | 类型定义一致 | ✅ |
| 坐标值保留两位小数 | `screenToStage` 中 `Math.round(... * 100) / 100` | ✅ |
| 默认 1:1 宽高比 | `StageBoard` > `aspectRatio: 1` | ✅（T-006 确认当前为 1:1，长期改为 16:9） |
| 校准数据由 T-018 实现 | 尚未实现（不在此任务范围） | ✅（范围外） |

### 6.2 坐标映射链路

```
[屏幕触摸事件]
  pageX, pageY (Android/iOS 坐标)
    ↓ screenToStage()  [src/utils/stageCoords.ts]
  StagePoint { x, y } ∈ [0,100] (viewBox 空间)
    ↓ 存入 correctionPointsMap[dancerId]
  ChoreographyState
    ↓ useMemo → pointsToSmoothPath()  [src/utils/pathInterpolation.ts]
  SVG path d 字符串
    ↓ StageBoard 渲染
  SVG viewBox="0 0 100 100" 显示
```

### 6.3 坐标映射验证

- 首次添加点：`screenToStage` → `{ x, y }` 始终在 [0,100] → 存入 `correctionPointsMap`
- 拖拽更新点：`onPointMove` → 每次移动都经过 `screenToStage` → 更新点坐标。不会产生越界值
- SVG 渲染：`Circle cx={point.x} cy={point.y}` → 因为 viewBox 是 0-100，点位置直接对应
- 路径插值：`pointsToSmoothPath` 直接在 StagePoint 的 x/y 上计算 Catmull-Rom → 贝塞尔控制点 → 生成的 path d 在 viewBox 空间有效

---

## 7. 现存差距与风险

### 7.1 功能差距

| # | 差距 | 影响 | 建议优先级 |
|---|------|------|-----------|
| G1 | Select 模式下点击空白不会取消选中 `selectedPointIndex` | 用户只能通过切换 dancer 或切换模式来取消选中 | P3 — 体验优化 |
| G2 | `pathStrength` 不参与路径插值计算 | Path Strength 滑块无效果 | P2 — 功能未完成 |
| G3 | 无临近点去重保护（Add Point 模式） | 用户可创建重叠修正点，导致插值异常 | P2 — 数据完整性 |
| G4 | 无撤销机制（Undo） | 误操作无法恢复 | P1 — 核心体验 |
| G5 | 无取消修改机制（Cancel/Discard） | 用户无法丢弃当前所有修改 | P2 — 核心体验 |
| G6 | 确认后不锁定编辑 | "Confirmed"状态无实质行为约束 | P2 — 语义清晰度 |
| G7 | 无最小点数校验（pointsToSmoothPath 要求 ≥ 2） | 添加第一个点后路径不显示 | P3 — 边缘情况 |
| G8 | 拆分后无法重新合并 | 用户无法恢复两段路径为一段 | P2 — 功能完整性 |
| G9 | 拆分后修正点不可编辑 | 拆分的路径存储为 SVG 字符串而非点数组，无法再通过修正点交互编辑 | P2 — 功能完整性 |
| G10 | 删除最后一个修正点触发 fallback 到 mock 数据 | 用户可能想清空所有修正而非回到 mock 点 | P2 — 行为预期 |
| G11 | `extraPoints` 状态已废弃但代码中保留 | 无实际使用，增加维护负担 | P3 — 代码清理 |
| G12 | `visible` 和 `solo` 状态在 StageBoard 中未使用 | 设置可见性/独显无效果 | P2 — 功能未完成 |
| G13 | 无差异高亮（修正 vs AI 路径的差异区域） | 用户难以定位修改了哪些区域 | P3 — 高级体验 |

### 7.2 技术风险

| # | 风险 | 说明 |
|---|------|------|
| R1 | `fontSize` 在 SVG 中使用原始数值（2.5）而没有乘以 viewBox 比例因子 | 在非 100x100 viewBox 缩放中可能偏小；但在当前 1:1 布局中正常 |
| R2 | `onLayout` 和 `measureInWindow` 的坐标测量准确性依赖原生渲染 | 在 Expo web 上可能行为不同（`measureInWindow` 是原生方法） |
| R3 | `PanResponder` 与 Dancer Pin 的 `Pressable` 可能存在触摸竞争 | 点击 Dancer Pin 时 PanResponder 也在监听，但 Dancer Pin 不是修正圆点所以不会触发编辑行为 |
| R4 | `handleStageTap` 中的冗余 `SET_CORRECTED_PATHS` 可能造成两次渲染 | 非功能性风险，纯性能 |

### 7.3 已确认正确的事项

| # | 事项 | 确认依据 |
|---|------|---------|
| C1 | 五种编辑模式的路径编辑行为均已实现 | 对照 T-014 逐项检查通过 (§5) |
| C2 | AI 路径与修正路径的视觉区分清晰 | 颜色+线型组合、层级顺序、图例 (§3) |
| C3 | 坐标系统与 T-006 一致 | viewBox、映射函数、类型、精度 (§6) |
| C4 | 所有编辑操作按 dancer 隔离 | handler 中使用 `editor.selectedId` |
| C5 | 无额外的 npm 依赖 | 使用 RN React Native 内置 PanResponder 和 react-native-svg |
| C6 | Mock 数据未被修改 | `src/data/mockChoreography.ts` 检查确认 |
| C7 | 拖拽移动实时刷新路径 | `UPDATE_CORRECTION_POINT` → reducer 创建新数组 → useMemo 重算 → SVG 重渲染 |

---

## 8. 验收标准回顾

| 验收标准 | 达成情况 |
|---------|---------|
| 每种编辑模式都有明确用户动作和结果 | ✅ §2 以表格形式列出每种模式的输入动作、状态变更和视觉反馈 |
| 误操作如何恢复有说明 | ✅ §4 分析了当前缺少的 undo/cancel 功能，§7.1 G4-G6 标识了差距 |
| 能检查 T-014 的实现是否真的符合产品行为 | ✅ §5 逐项对照 T-014 的五项要求，确认全部通过 |
| 不把当前 UI 标签当成完成标准，必须描述实际行为 | ✅ 描述均基于代码实际行为，列出了代码中已实现但 UI 标签不反映的细节，以及标签存在但代码未实现的功能（如 pathStrength） |
| 与 T-006 舞台坐标体系保持一致 | ✅ §6 逐项对照确认 |
