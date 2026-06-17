# T-009 MVP 验收计划与任务分发规则

> 产出任务：T-009
> 对应产品：ChoreoStage — 把舞蹈视频解构成二维舞台调度图
> 依赖：T-001~T-008（全部 done）、T-010~T-015（全部 done）
> 编写日期：2026-06-16

---

## 目录

1. [T-001~T-008 关键结论汇总](#1-t-001t-008-关键结论汇总)
2. [MVP 总验收清单](#2-mvp-总验收清单)
3. [角色分工规则](#3-角色分工规则)
4. [T-010~T-015 已完成评估](#4-t-010t-015-已完成评估)
5. [下一批任务建议（T-016~T-020）](#5-下一批任务建议t-016t-020)
6. [当前产品状态总览](#6-当前产品状态总览)

---

## 1. T-001~T-008 关键结论汇总

### 1.1 T-001 产品目标与 MVP 边界

| 面 | 结论 |
|---|------|
| 产品名 | ChoreoStage（工程名 `visualizing-dance-choreography`） |
| 一句话 | 把舞蹈视频解构成二维舞台调度图 |
| 目标用户 | 舞蹈编导、舞蹈教师（低技术门槛） |
| 平台 | 移动端（手机优先，竖屏） |
| MVP 能力 | **8 项**：视频回放、识别结果展示、舞台图渲染、手动修正（5 种模式）、时间轴导航、编辑确认、多作品管理、离线可用 |
| 不做（MVP 明确排除） | 真实 AI 识别、账号系统、云端同步、协作共享、3D/AR、GIF 导出等 **13 项** |
| 成功标准 | 6 个维度（产品完整性、可用性、舞台图核心功能、路径修正、技术质量、基线无冲突） |

### 1.2 T-002 用户流程与核心使用场景

| 面 | 结论 |
|---|------|
| 主流程 | **6 个 Phase**：作品管理 → 视频选择与加载 → 舞台图浏览 → 路径手动修正 → 编辑确认 → 保存与退出 |
| 场景 A（编舞者复盘） | 8 人群舞完整端到端流程，逐段修正 AI 路径 |
| 场景 B（教师标注走位） | 6 人在教学关键时间点添加校正点，以 Add Point 为主 |
| 场景 C（排练快速修正） | 打开已有作品，Split 然后编辑局部路径，增量修改 |
| 场景 D（研究者分析） | 🔮 后续版本，非 MVP |
| 决策点流程图 | 附录 B 给出了用户视角的分支决策 |

### 1.3 T-003 信息架构与页面清单

| 面 | 结论 |
|---|------|
| 路由页面 | **2 页**：作品列表页（`app/index.tsx`）、编辑器页（`app/editor.tsx`） |
| 编辑器子状态 | **3 个**：S1 视频选择（🔮 待实现）、S2 加载中（🔮 待实现）、S3 编辑视图（✅ 已有） |
| 页面职责 | 作品列表管浏览/选择，编辑器管编辑，职责无重叠 |
| 8 项 MVP 能力 | 全部被 2 页 + 3 子状态覆盖 |
| 当前 flow 缺口 | 视频选择缺失、加载中缺失、自动保存缺失、数据持久化缺失 |

### 1.4 T-004 视频导入与播放器需求规格

| 面 | 结论 |
|---|------|
| 技术选型 | `expo-image-picker` 选视频 + `expo-av` 播放 |
| 权限流 | 系统相册权限，拒接后显示"去设置"入口 |
| 视频元数据 | `VideoInfo`（uri, duration, format, fileSize, width, height, selectedAt） |
| 播放器最小能力 | 播放/暂停、跳转、倍速（0.5x/1x/1.5x/2x）、时间显示 |
| Mock 视频 | 无真实视频时占位图 + 模拟播放推进 |
| 时间轴同步 | 视频 ↔ beat 映射（第一阶段用等比例分配） |
| T-016 子任务 | 9 个子任务（类型定义、权限 hook、播放器组件、UI、Mock、EditorState 扩展、时间同步、新建流程串联、app.json 配置） |

### 1.5 T-005 识别契约与 Mock 边界

| 面 | 结论 |
|---|------|
| 核心原则 | MVP 全部使用 mock，UI 只依赖数据契约 |
| 数据源接口 | `RecognitionDataSource`（`load()` → `RecognitionResult`） |
| 契约类型 | `DancerFrame`（dancerId, frameIndex, timestamp, position, confidence） |
| | `DancerRecognition`（dancerId, label, frames[], aiPath, qualityMark） |
| | `RecognitionResult`（videoSource, duration, fps, dancers[], undetectedRate） |
| T-012 缺口 | 时间维度缺失、置信度缺失、数据格式混杂（aiPath 是 SVG 展示格式） |
| 替换步骤 | 6 步：建接口 → Mock 适配器 → 改 Context 加载方式 → 改 StageBoard → 改 Timeline → 未来 CV 实现 |
| 替换保证 | UI 层零改动，校正流程完全不受影响 |

### 1.6 T-006 舞台坐标体系与校准规格

| 面 | 结论 |
|---|------|
| 坐标系 | x ∈ [0,100]（上场口→下场口），y ∈ [0,100]（上场→下场），观众视角 |
| 宽高比 | 当前 1:1，长期 16:9；坐标值与宽高比无关 |
| 校准方式 | 手动标记舞台四角（四点透视变换） |
| 校准数据 | `StageCalibration`（calibrated, corners, targetRect, sourceSize） |
| 默认映射 | 无校准时线性缩放：`x = (px/videoWidth)*100` |
| T-018 实现 | 需创建 `calibration.ts`（4 个函数）、`CalibrationOverlay.tsx`、校准状态管理 |
| 不纳入 MVP | 自动角点检测、多机位同步、透镜畸变校正、动态校准 |

### 1.7 T-007 手动修正交互规格

| 面 | 结论 |
|---|------|
| 5 种模式 | Select / Move / Add Point / Delete Point / Split |
| Select | 点击校正点选中（阈值 4 viewBox 单位），高亮为琥珀色放大圆点 |
| Move | 拖拽选中点，实时更新坐标和路径 |
| Add Point | 点击空白区域追加新点 |
| Delete Point | 点击已有校正点删除 |
| Split | 在选中点拆分为两段独立路径 |
| T-014 对照 | ✅ 全部通过，5 种模式行为均已实现 |
| 现存差距 | **13 项**，含：无撤销、pathStrength 无效、无去重保护、拆分后不可合并等 |
| 技术风险 | **4 项**，含：SVG fontSize、触摸竞争、冗余 SET_CORRECTED_PATHS 等 |

### 1.8 T-008 保存导出规格

| 面 | 结论 |
|---|------|
| 文件格式 | `.dance` JSON，UTF-8，2 空格缩进 |
| 保存内容 | 24 项（version → project → video → calibration → recognition → editor） |
| 恢复范围 | 视频/校准缺失时优雅降级，EditorState 快照可选 |
| 版本号 | SemVer（`"0.1.0"`），宽松加载（同 MAJOR 即可加载） |
| 写入策略 | 写 `.tmp` → 校验 → 重命名（防文件损坏） |
| T-019 模块 | 7 个模块（类型定义、保存服务、加载服务、导出服务、版本检查、useProjectSave、useProjectLoad） |
| 错误处理 | 10 种导入失败场景 + 6 种导出失败场景，均有对应降级策略 |

---

## 2. MVP 总验收清单

以下清单按**用户使用流程的先后顺序**排列。非技术用户可逐条打勾。

### 2.1 作品管理（Phase 1）

| # | 验收项 | 验证方式 | 当前状态 |
|---|--------|---------|---------|
| 1 | 打开 App 能看到作品列表，空列表时显示"还没有作品" | 运行 App，查看首页 | ✅ 骨架已有，数据为 mock |
| 2 | 点击"新建"能进入选视频或直接进入编辑器 | 点击按钮 | ⚠️ 直接进编辑器（无视频选择） |
| 3 | 列表中的作品卡片能点击进入编辑器 | 点击卡片 | ✅ 可实现 |
| 4 | 长按作品能重命名或删除 | 长按操作 | ❌ 未实现 |

### 2.2 视频选择与加载（Phase 2）

| # | 验收项 | 验证方式 | 当前状态 |
|---|--------|---------|---------|
| 5 | 点击"新建"后弹出系统相册选择器，只显示视频 | 测试流程 | ❌ 未实现（T-016） |
| 6 | 选中视频后进入编辑器，视频第一帧可见 | 测试流程 | ❌ 未实现（T-016） |
| 7 | 取消选择后返回首页，不残留状态 | 测试流程 | ❌ 未实现（T-016） |
| 8 | 权限拒绝后显示"需要访问相册"提示，有"去设置"入口 | 权限测试 | ❌ 未实现（T-016） |
| 9 | 无视频时编辑器仍可正常进入，显示占位图 | mock 模式 | ⚠️ 编辑器可用，但占位图未实现 |
| 10 | Mock 模式下时间轴和舞台图可正常联动 | 操作测试 | ✅ 已实现 |

### 2.3 舞台图浏览（Phase 3）

| # | 验收项 | 验证方式 | 当前状态 |
|---|--------|---------|---------|
| 11 | 舞台 SVG 正确渲染，含边框、网格线、方向标注 | 进入编辑器查看 | ✅ 已实现 |
| 12 | 所有舞者以彩色图钉显示在正确位置 | 查看舞台图 | ✅ 已实现 |
| 13 | 每个舞者带编号标签（D1-D8） | 查看舞台图 | ✅ 已实现 |
| 14 | AI 检测路径以虚线（teal 色）显示 | 查看舞台图 | ✅ 已实现 |
| 15 | 选中舞者高亮，其他舞者半透明 | 点击舞者 | ✅ 已实现 |
| 16 | 滑动时间轴，舞台图舞者位置跟随更新 | 操作时间轴 | ✅ 已实现 |
| 17 | 节拍标记以竖线显示，当前节拍高亮 | 查看时间轴 | ✅ 已实现 |
| 18 | 点击播放按钮，视频/模拟开始播放，舞台图位置流动 | 操作播放 | ⚠️ 播放按钮在，但模拟播放未实现 |

### 2.4 路径手动修正（Phase 4）

| # | 验收项 | 验证方式 | 当前状态 |
|---|--------|---------|---------|
| 19 | 选中舞者后，底部工具栏显示 5 种编辑模式按钮 | 测试流程 | ✅ 已实现 |
| 20 | **Select 模式**：点击校正点可选中，高亮为琥珀色 | 测试流程 | ✅ 已实现 |
| 21 | **Move 模式**：拖拽校正点，路径实时重绘 | 测试流程 | ✅ 已实现 |
| 22 | **Add Point 模式**：点击空白区域新增校正点，路径更新 | 测试流程 | ✅ 已实现 |
| 23 | **Delete Point 模式**：点击校正点可删除，路径清除 | 测试流程 | ✅ 已实现 |
| 24 | **Split 模式**：点击校正点拆分为两段独立路径 | 测试流程 | ✅ 已实现 |
| 25 | 修正路径以红色实线与 AI 虚线路径区隔 | 查看舞台图 | ✅ 已实现 |
| 26 | 舞台右下角图例显示 AI/修正路径含义 | 查看舞台图 | ✅ 已实现 |
| 27 | 误操作能撤回（如误删点或误拖拽） | 测试流程 | ❌ 无撤销机制 ⚠️ 关键差距 |
| 28 | Path Strength 滑块调整后路径插值有变化 | 调节滑块 | ❌ 滑块无效果 |
| 29 | 拆分后两段路径可独立编辑 | 测试流程 | ❌ 拆分后修正点不可编辑 |
| 30 | 添加点不会产生重叠（距离过近） | 测试流程 | ❌ 无去重保护 |

### 2.5 编辑确认（Phase 5）

| # | 验收项 | 验证方式 | 当前状态 |
|---|--------|---------|---------|
| 31 | 编辑完一个舞者后，CorrectionPanel 中出现"确认"按钮 | 测试流程 | ✅ 已实现 |
| 32 | 点击"确认"后舞者状态变为"已确认 ✓" | 测试流程 | ✅ 已实现 |
| 33 | 已确认舞者可取消确认，继续编辑 | 测试流程 | ✅ 已实现 |
| 34 | 确认后舞者的修正路径在所有时间点保持 | 切换时间轴 | ✅ 已实现 |
| 35 | 停止编辑后退出编辑模式，不再触发路径修改 | 测试流程 | ⚠️ 确认不锁定编辑，随时可修改 |

### 2.6 保存与退出（Phase 6）

| # | 验收项 | 验证方式 | 当前状态 |
|---|--------|---------|---------|
| 36 | 点击返回按钮，自动保存当前状态 | 操作流程 | ❌ 未实现（T-019） |
| 37 | 返回列表后，作品信息（名称、时间）已更新 | 查看列表 | ❌ 未实现 |
| 38 | 关闭 App 网络，所有功能正常可用 | 断开网络 | ✅ 架构兼容（本地架构） |
| 39 | 作品可导出为 `.dance` 文件 | 操作流程 | ❌ 未实现（T-019） |
| 40 | 导出的文件可重新导入，编辑状态完整恢复 | 操作流程 | ❌ 未实现（T-019） |

### 2.7 技术质量

| # | 验收项 | 验证方式 | 当前状态 |
|---|--------|---------|---------|
| 41 | `npm.cmd run typecheck` 通过，零 TypeScript 错误 | 运行命令 | ✅ 已通过 |
| 42 | `npx expo export --platform web` 打包成功 | 运行命令 | ✅ 已通过 |
| 43 | 所有类型集中在 `src/types/`，无内联类型 | 代码检查 | ✅ 已通过 |
| 44 | 状态管理通过 Context + Hook，无 prop drilling | 代码检查 | ✅ 已通过 |
| 45 | Mock 数据与类型定义分离 | 代码检查 | ✅ 已通过 |
| 46 | 组件架构符合拆分约定，props 接口明确导出 | 代码检查 | ✅ 已通过 |

### 2.8 验收清单速查表

| 类别 | 总数 | ✅ 已通过 | ⚠️ 部分完成 | ❌ 未实现 |
|------|------|----------|------------|---------|
| 2.1 作品管理 | 4 | 1 | 1 | 2 |
| 2.2 视频选择与加载 | 6 | 1 | 1 | 4 |
| 2.3 舞台图浏览 | 8 | 7 | 1 | 0 |
| 2.4 路径手动修正 | 12 | 7 | 0 | 5 |
| 2.5 编辑确认 | 5 | 4 | 1 | 0 |
| 2.6 保存与退出 | 5 | 1 | 0 | 4 |
| 2.7 技术质量 | 6 | 6 | 0 | 0 |
| **总计** | **46** | **27** | **4** | **15** |

---

## 3. 角色分工规则

### 3.1 三个角色的核心职责

| 角色 | 核心职责 | 输入 | 输出 |
|------|---------|------|------|
| **Worker** | 执行代码/文件修改 | 任务卡（`.md`）、相关源文件 | 修改后的文件、handoff（含 evidence） |
| **Tester** | 验证实现是否符合任务卡验收标准 | Worker 的 handoff、任务卡、实际运行环境 | 测试结果、handoff（含 evidence） |
| **Quality Gate** | 检查整体质量符合性（架构、标准、产品一体性） | Worker + Tester handoff，相关源文件 | 审批/拒绝，handoff（含 risks） |

### 3.2 任务分发决策树（非技术用户可参考）

```
有一个新功能要开发？
  │
  ├─ 是代码/文件修改？ → 交给 Worker
  │   提供：任务卡（写明要改什么文件、什么行为）、相关源文件
  │   Worker 完成条件：代码改动完成 + typecheck 通过
  │
  ├─ 是验证功能对不对？ → 交给 Tester
  │   前提：Worker 已完成
  │   提供：任务卡验收标准、Worker handoff（告诉 tester 改了哪些）
  │   Tester 完成条件：验收标准全部验证通过或明确标出失败项
  │
  └─ 是检查整体质量？ → 交给 Quality Gate
      前提：Tester 已完成
      检查内容：
      - 代码与现有架构一致（不改坏已有内容）
      - 与已完成的规格不冲突
      - 与已完成的基线（T-010~T-015）不冲突
      - 产品边界不越界
```

### 3.3 任务类型与角色分配速查

| 任务类型 | 示例 | 需要哪些角色 | 排序 |
|---------|------|------------|------|
| **纯代码实现** | 视频播放器组件、保存服务、校准 UI | Worker → Tester → QG | Worker 先 |
| **纯规格文档** | 产品边界、用户流程、坐标体系 | Worker（写文档）→ QG（审查一致性） | Worker 先 |
| **重构/清理** | 类型系统分离、状态管理改造 | Worker → Tester → QG | Worker 先 |
| **架构修改** | 新增路由、组件拆分 | Worker → Tester → QG | Worker 先 |
| **第三方依赖引入** | 安装 expo-av, expo-image-picker | Worker → Tester → QG | Worker 先 |
| **端到端验收** | T-020 全流程测试 | Tester → QG | Tester 先 |
| **发现 bug/退化** | 某功能在改完后不工作了 | Worker → Tester → QG | Worker 先 |
| **需要人工决定** | 修改产品边界、排除已有功能 | Orchestrator → 用户（human node） | 用户决定 |

### 3.4 角色之间的交接规则

```
Orchestrator → Worker
  ├─ 必须提供：任务卡、依赖文件路径
  ├─ Worker 必须提供：handoff（含 files_changed + evidence + risks）
  └─ Worker 禁止：修改任务排序、替 Tester 做判断、执行 Git 操作

Worker → Tester
  ├─ Worker 必须提供：files_changed 清单、evidence（typecheck 结果等）
  ├─ Tester 必须：在真实或模拟环境中运行验证
  │  常见验证方法：
  │  - typecheck（tsc --noEmit）
  │  - Expo web 导出（expo export --platform web）
  │  - 页面截图对比
  │  - 功能手动操作测试
  └─ Tester 禁止：进行代码修改、做架构判断

Tester → Quality Gate
  ├─ Tester 必须提供：测试证据（PASS/FAIL 列表）
  ├─ QG 检查：
  │  - 是与已有规格冲突（与本任务及所有相关规格文件对比）
  │  - 产品边界是否被破坏
  │  - 代码质量是否符合标准
  │  - 风险是否可接受
  └─ QG 拒绝条件：严重退化、架构冲突、边界越界

Quality Gate → Committer
  ├─ QG 批准：Committer 执行 Git 操作
  └─ QG 拒绝：退回 Worker 或 Orchestrator
```

### 3.5 特殊规则

| 情况 | 处理方式 |
|------|---------|
| **任务不需要代码修改**（如纯规格文档） | Worker 完成 → 直接到 Quality Gate，跳过 Tester |
| **任务阻塞在环境问题** | Worker 在 handoff 中标注 `status: blocked`，清晰写出原因 |
| **任务需要人工决定** | Worker/Tester/QG 在 handoff 中标注 `needs_human: true`，写入 `human_question` |
| **Tester 发现严重 bug** | 退回 Worker 修复，修复后 Tester 重新验证 |
| **QG 拒绝** | 退回 Worker，附上拒绝原因和必须修复项 |

---

## 4. T-010~T-015 已完成评估

### 4.1 总体评估

| 任务 | 标题 | 状态 | 核心产出 | 评估 |
|------|------|------|---------|------|
| T-010 | 工程骨架 | ✅ done | Expo SDK 53 + RN 0.79.6 工程，`npm.cmd install` / `run web` / `run typecheck` 可运行 | 基线稳定，无退化 |
| T-011 | 组件架构拆分 | ✅ done | 8 组件 + 1 screen + 1 theme 常量，从单体 ~700 行拆出 | 结构清晰，props 接口明确导出 |
| T-012 | 类型系统 | ✅ done | 9 类型集中在 `src/types/`，mock 数据在 `src/data/` | 类型完备，与数据解耦 |
| T-013 | 状态管理 | ✅ done | 2 Context（EditorContext + ChoreographyContext）+ useReducer | 零 prop drilling，零新依赖 |
| T-014 | 路径编辑引擎 | ✅ done | 5 种编辑模式逻辑 + stageCoords 映射 + Catmull-Rom 插值 | 核心 MVP 功能完整实现 |
| T-015 | 导航架构 | ✅ done | expo-router 集成，2 路由页面（首页 + 编辑器） | 路由可跑通，跳转正常 |

### 4.2 做了什么（逐项详述）

#### T-010 工程骨架
- ✅ React Native / Expo SDK 53 选定技术基线
- ✅ `package.json`、`app.json`、`tsconfig.json` 等配置就绪
- ✅ `README.md` 包含安装和运行说明
- ✅ `.gitignore` 正确配置
- ✅ typecheck 通过，Expo web 可导出

#### T-011 组件架构拆分
- ✅ 从 ~700 行单体 `App.tsx` 拆分为：
  - `Header.tsx` — 顶部标题栏
  - `SegmentedControl.tsx` — 视频/舞台/同步切换
  - `VideoPanel.tsx` — 视频播放区域（含状态显示）
  - `StageBoard.tsx` — 俯视舞台 SVG 渲染
  - `Timeline.tsx` — 时间轴（节拍标记、当前节拍高亮）
  - `CorrectionPanel.tsx` — 舞者信息、确认、工具选择
  - `ToggleChip.tsx` — 开关芯片组件
  - `BottomToolbar.tsx` — 编辑模式按钮条
  - `StudioEditor.tsx` — 编辑器主 Screen
- ✅ 颜色常量抽取到 `src/constants/theme.ts`
- ✅ `App.tsx` 精简为单行导出

#### T-012 类型系统
- ✅ 新建 `src/types/choreography.ts`：`Dancer`, `StagePoint`, `Choreography`, `BeatTimeline`, `WaveformData`
- ✅ 新建 `src/types/editor.ts`：`EditMode`, `CorrectionTool`, `Segment`, `EditorState`
- ✅ 新建 `src/types/index.ts`：barrel export
- ✅ Mock 数据迁移到 `src/data/mockChoreography.ts`
- ✅ 旧 `src/choreography.ts` 替换为 deprecation 声明
- ✅ 所有组件 import 路径更新完毕

#### T-013 状态管理
- ✅ `EditorContext.tsx` — 管理 9 个 UI 状态字段（segment, selectedId, beat, isPlaying, editMode, correctionTool, pathStrength, visible, solo）
- ✅ `ChoreographyContext.tsx` — 管理 3 个领域状态字段（choreography, confirmedIds, extraPoints）+ 后来扩展的 correctionPointsMap, correctedPathsMap
- ✅ `useEditor()` / `useChoreography()` hook，含 missing provider 错误提示
- ✅ 切换 dancer 和 editMode 时自动清理状态

#### T-014 路径编辑引擎
- ✅ `src/utils/stageCoords.ts` — `screenToStage()`, `stageDistance()`, `findNearestPointIndex()`
- ✅ `src/utils/pathInterpolation.ts` — `pointsToSmoothPath()`（Catmull-Rom → cubic Bézier）, `splitPointsAt()`
- ✅ StageBoard 集成 PanResponder 触摸覆盖层
- ✅ 五种编辑模式行为完整实现
- ✅ 选中态视觉反馈（琥珀色放大圆点）
- ✅ Split 后多段路径独立渲染

#### T-015 导航架构
- ✅ expo-router SDK 53 兼容版本（5.1.11）引入
- ✅ `app/_layout.tsx` — Stack 注册 2 个 screen
- ✅ `app/index.tsx` — 作品列表骨架（含 3 个 mock 作品 + New 按钮）
- ✅ `app/editor.tsx` — 导入并渲染 `StudioEditor`
- ✅ `package.json` main 指向 expo-router/entry

### 4.3 没有做什么（逐项列出）

#### 全局未完成
- ❌ **未接入真实视频** — 视频播放器为占位组件，无 expo-av 集成
- ❌ **未实现视频选择** — 编辑器无 S1（视频选择）和 S2（加载中）状态
- ❌ **未实现持久化** — 作品列表和编辑状态均为运行时 mock，刷新丢失
- ❌ **未实现保存/导出** — 无 .dance 文件读写
- ❌ **未实现校准** — 无 StageCalibration 数据和透视变换
- ❌ **未实现 RecognitionDataSource 接口** — UI 组件仍直接 import mock 数据

#### T-010 工程骨架
- ✅ 全部完成，无遗漏

#### T-011 组件架构
- ✅ 全部完成，无遗漏

#### T-012 类型系统
- ✅ 全部完成，但注意 T-005 识别了 4 个缺口（时间维度、置信度、数据格式混杂、无数据源抽象），这些不属于 T-012 范围

#### T-013 状态管理
- ✅ 核心部分完成，但未包含 `videoInfo`/`videoStatus`/`calibration` 等后续字段（属于 T-016/T-018 范围）
- ⚠️ `extraPoints` 状态已废弃但代码中保留

#### T-014 路径编辑引擎
- ✅ 五种编辑模式行为已实现
- ❌ `pathStrength` 参数未参与路径插值计算
- ❌ 无撤销机制
- ❌ 无临近点去重保护
- ❌ 拆分后修正点不可编辑
- ❌ Select 模式点击空白不取消选中
- ❌ 无最小点数校验（显示空路径）
- ❌ 拆分后无法重新合并

#### T-015 导航架构
- ✅ 路由功能完成
- ❌ 首页作品列表无真实数据，无删除/重命名
- ❌ 编辑器返回时无自动保存
- ❌ 新建/已有作品的跳转区分未实装（`?new=true` / `?id=x` 参数未处理）

### 4.4 T-010~T-015 与 T-001~T-008 的覆盖关系

| 产品规格 | 对应技术任务 | 覆盖程度 |
|---------|------------|---------|
| T-001 产品边界 | T-010~T-015 全部 | ✅ 架构完整，边界清晰，不越界 |
| T-002 用户流程 Phase 1 | T-015 首页骨架 | ⚠️ 仅有骨架，无真实数据/删除/重命名 |
| T-002 用户流程 Phase 2 | T-010~T-015 均未实现 | ❌ 视频选择/加载全部缺失 |
| T-002 用户流程 Phase 3 | T-011 StageBoard + T-012 类型 + T-014 坐标 | ✅ 舞台图浏览和交互完整 |
| T-002 用户流程 Phase 4 | T-014 引擎 + T-013 状态 | ✅ 五种编辑模式完整实现（含已知差距） |
| T-002 用户流程 Phase 5 | T-013 correctionPointsMap/confirmedIds | ✅ 确认/取消确认逻辑完整的 |
| T-002 用户流程 Phase 6 | T-015 + T-013 | ❌ 保存/退出未实现 |
| T-003 信息架构 | T-015 导航 + T-011 组件 | ⚠️ 路由完整，但 S1/S2 子状态未实现 |
| T-004 视频导入 | 未关联 | ❌ 全部未实现（→ T-016） |
| T-005 识别契约 | T-012 类型 | ⚠️ T-012 类型完备但 T-005 识别了 4 个缺口 |
| T-006 舞台坐标 | T-014 stageCoords | ⚠️ 坐标映射已实现，校准缺失（→ T-018） |
| T-007 手动修正 | T-014 引擎 | ✅ 五种模式实现，但 T-007 识别了 13 项差距 |
| T-008 保存导出 | 未关联 | ❌ 全部未实现（→ T-019） |

---

## 5. 下一批任务建议（T-016~T-020）

### 5.1 任务依赖关系图

```
T-016 (视频导入) ──→ T-017 (识别接入) ──→ T-019 (保存导出) ──→ T-020 (端到端验收)
                        ↓                       ↑
                    T-018 (舞台校准) ────────────┘
```

**执行顺序建议**：T-016 → T-017 → T-018 → T-019 → T-020

### 5.2 T-016 视频导入与播放器实现

| 维度 | 内容 |
|------|------|
| 依赖 | T-004（规格）、T-010（工程）、T-013（状态）、T-015（导航） |
| 任务卡位置 | `agent_workspace/tasks/T-016.md` |
| 主要工作 | 安装 expo-av + expo-image-picker → 定义 VideoInfo 类型 → 实现 useVideoPicker → 实现 VideoPlayer 组件 → Mock 播放器 → 时间同步 → 新建流程串联 |
| 角色分配 | Worker（实现 9 个子任务）→ Tester（验证 12 项验收标准）→ QG（检查基线兼容性） |
| 预估工作量 | 中型（3-5 个 Worker 回合） |
| 风险 | expo-av 在 SDK 53 的兼容性、expo-image-picker 权限流程 |

### 5.3 T-017 自动识别结果接入与轨迹数据适配

| 维度 | 内容 |
|------|------|
| 依赖 | T-005（契约规格）、T-012（类型系统）、T-016（视频导入） |
| 主要工作 | 定义 RecognitionDataSource 接口 → 创建 MockRecognitionSource 适配器 → 修改 ChoreographyContext 不再直接 import mock → 移除组件中直接 import mock 的引用 |
| 角色分配 | Worker（实现数据源接口 + 适配层）→ Tester（验证 UI 行为不变）→ QG（契约完整性检查） |
| 预估工作量 | 小型 |
| 关键 | 修改后 UI 层零改动，校正流程完全不受影响 |

### 5.4 T-018 舞台校准与二维坐标映射实现

| 维度 | 内容 |
|------|------|
| 依赖 | T-006（坐标规格）、T-012（类型系统）、T-017（识别接入，获取视频帧坐标后需要校准映射） |
| 主要工作 | 实现 `calibration.ts`（defaultScreenToStage + calibratedScreenToStage + computePerspectiveTransform + validateCorners）→ 实现 CalibrationOverlay 组件 → 校准状态管理 |
| 角色分配 | Worker → Tester → QG |
| 预估工作量 | 中型 |
| 注意 | MVP 做完整四点校准，不做自动检测和透镜畸变校正 |

### 5.5 T-019 项目保存、导入和导出实现

| 维度 | 内容 |
|------|------|
| 依赖 | T-008（规格）、T-012（类型）、T-013（状态）、T-016（视频元数据）、T-017（识别数据）、T-018（校准数据） |
| 主要工作 | project.ts 类型定义 → projectSave.ts / projectLoad.ts / projectExport.ts → versionCheck.ts → useProjectSave / useProjectLoad hooks → 保存触发时机（返回、后台、关闭） |
| 角色分配 | Worker → Tester（验证 19 项恢复映射 + 错误场景）→ QG |
| 预估工作量 | 中型偏大（6-8 个子模块） |
| 依赖注意 | 必须在 T-016/T-017/T-018 之后，因为保存文件需包含视频/识别/校准数据 |

### 5.6 T-020 端到端 MVP 验收与修正清单

| 维度 | 内容 |
|------|------|
| 依赖 | T-009（本验收计划）、T-016~T-019 全部完成 |
| 主要工作 | 按照 T-009 的 46 项验收清单逐条运行测试 → 记录 PASS/FAIL → 输出去验收报告 + 修正清单 |
| 角色分配 | Tester（端到端测试）→ QG（最终质量判断） |
| 预估工作量 | 中型（需覆盖全部 6 个 Phase + 边界情况） |
| 产出 | 最终 MVP 验收报告 + 下一批修正任务清单 |

### 5.7 优先修复建议（在 T-016 之前可先处理的 T-007 差距）

以下差距不依赖视频/校准，可在主流程开始前独立修复，建议安排为 T-014 的补丁任务：

| 差距编号 | 内容 | 工作量 | 优先级 |
|---------|------|--------|-------|
| G2 | pathStrength 参与路径插值 | 小型 | P2 |
| G4 | 单层撤销机制 | 中型 | P1 |
| G1 | Select 模式点击空白取消选中 | 微小 | P3 |

---

## 6. 当前产品状态总览

### 6.1 架构现状

```
app/
  _layout.tsx   ✅ Stack 导航（2 screen）
  index.tsx     ✅ 作品列表页骨架（mock 数据）
  editor.tsx    ✅ 导入 StudioEditor

src/
  screens/
    StudioEditor.tsx  ✅ 编辑器主 screen（5 种编辑模式）

  components/
    Header.tsx            ✅ 顶部标题栏
    SegmentedControl.tsx  ✅ Tab 切换（Video/Stage/Sync）
    VideoPanel.tsx        ✅ 视频播放区域（占位）
    StageBoard.tsx        ✅ 舞台 SVG + PanResponder 编辑
    Timeline.tsx          ✅ 时间轴 + 节拍标记
    CorrectionPanel.tsx   ✅ 舞者信息 + 确认 + 工具
    ToggleChip.tsx        ✅ 开关芯片
    BottomToolbar.tsx     ✅ 编辑模式按钮（5 种）

  types/
    index.ts        ✅ barrel export
    choreography.ts ✅ Dancer, StagePoint, Choreography
    editor.ts       ✅ EditMode, CorrectionTool, Segment, EditorState

  state/
    EditorContext.tsx      ✅ UI 状态管理（9 fields）
    ChoreographyContext.tsx ✅ 领域状态管理（correctionPointsMap 等）

  utils/
    stageCoords.ts        ✅ 屏幕→viewBox 坐标映射
    pathInterpolation.ts  ✅ Catmull-Rom 插值 + 路径分裂

  data/
    mockChoreography.ts   ✅ 8 位舞者的 mock 数据

  constants/
    theme.ts              ✅ 颜色常量

⚠️ 缺少：
  - types/video.ts              （→ T-016）
  - types/recognition.ts        （→ T-017）
  - types/project.ts            （→ T-019）
  - state/calibration.ts        （→ T-018）
  - components/video/           （→ T-016）
  - components/CalibrationOverlay.tsx （→ T-018）
  - services/projectSave.ts 等   （→ T-019）
  - hooks/useVideoPicker.ts     （→ T-016）
  - hooks/useProjectSave.ts     （→ T-019）
  - data/MockRecognitionSource.ts （→ T-017）
```

### 6.2 功能完成度

```
Phase 1 作品管理        ██░░░░░░░░  20% （mock 列表，无持久化）
Phase 2 视频选择与加载   ░░░░░░░░░░   0%
Phase 3 舞台图浏览       ████████░░  80% （交互完整，占位图未实现）
Phase 4 路径手动修正     ████████░░  80% （5 种模式完整，差距待修）
Phase 5 编辑确认         ████████░░  80% （确认逻辑完整，不锁定编辑）
Phase 6 保存与退出       ░░░░░░░░░░   0%
```

### 6.3 已完成的规格文档

| 规格 | 位置 | 可用于 |
|------|------|-------|
| 产品边界 | `runs/T-001-product-boundary.md` | T-020 验收对照 |
| 用户流程 | `runs/T-002-user-flows.md` | T-016/T-017/T-020 流程指导 |
| 信息架构 | `runs/T-003-information-architecture.md` | 后续路由修改的参考 |
| 视频导入 | `runs/T-004-video-import-spec.md` | T-016 开发输入 |
| 识别契约 | `runs/T-005-recognition-contract-spec.md` | T-017 开发输入 |
| 舞台坐标 | `runs/T-006-stage-coordinate-spec.md` | T-018 开发输入 |
| 手动修正 | `runs/T-007-correction-interaction-spec.md` | T-014 补丁 / T-020 验收对照 |
| 保存导出 | `runs/T-008-project-save-export-spec.md` | T-019 开发输入 |
| 本验收计划 | `runs/T-009-mvp-acceptance-and-dispatch.md` | T-016~T-020 分发 + T-020 验收 |
