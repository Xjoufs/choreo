# T-039 — 任务账本清洗与编号修复

**状态**：✅ 完成  
**日期**：2026-06-18  
**角色**：Orchestrator / Committer  
**范围**：仅 TASKS.yaml，未改业务代码

---

## 执行摘要

对 `agent_workspace/tasks/TASKS.yaml` 进行了全面清洗，解决了 Phase 3 / Phase 4 任务编号冲突和重复定义的问题。

---

## 1. 重复任务关系 (superseded_by)

Phase 4 交互修复任务在 T-027～T-031 和 T-034～T-038 两处同时存在（内容相同，编号不同）。已建立 superseded_by 关系，T-034～T-038 为 canonical 记录：

| 旧 ID | 标题 | superseded_by |
|-------|------|---------------|
| T-027 | 拍号信息显示修正 | T-035 |
| T-028 | CorrectionPanel 无功能按钮删除 | T-036 |
| T-029 | Timeline 时间轴交互修复 | T-037 |
| T-030 | 视频导入修复 | T-034 |
| T-031 | 视频进度条拖拽交互 | T-038 |

T-027～T-031 保留在账本中（status: done），标注 superseded_by 和 note 说明 ID 复用来源。

---

## 2. 缺失编号补回 (T-032, T-033)

| ID | 标题 | 状态 | 证据 |
|----|------|------|------|
| T-032 | CVPipelineSource 实现 + 替换 mock 数据源 | done | STATE.md、src/cv/CVPipelineSource.ts 注释 |
| T-033 | 真机性能验证与调优 | done | STATE.md、docs/T-033-perf-report.md、RecognitionProgress.tsx 注释 |

从已删除的项目根目录 `tasks/TASKS.yaml`（Phase 3 旧任务表）和 STATE.md 交叉验证，未硬编历史。

---

## 3. 源码注释 ID 冲突记录

以下源文件中 T-027～T-033 仍指向 Phase 3 CV Pipeline 的原始含义，与当前任务表的 Phase 4 含义冲突。**未修改源码**，仅在 handoff 中记录以供后续处理：

| 源文件 | 注释 ID | 原含义 |
|--------|---------|--------|
| `src/cv/demo/*.tsx/ts` (7 文件) | T-027 | MediaPipe 技术验证 demo |
| `src/cv/VideoFrameExtractor.ts` | T-028 | 视频帧提取 |
| `src/cv/PoseDetector.ts` | T-029 | 姿态检测 |
| `src/cv/MultiPersonTracker.ts` | T-030 | 多目标追踪 |
| `src/cv/ResultAssembler.ts` | T-031 | 坐标映射 |
| `src/cv/CVPipelineSource.ts` | T-032 | Pipeline 整合 |
| `src/components/RecognitionSourceSwitch.tsx` | T-032 | 数据源切换 UI |
| `src/components/RecognitionProgress.tsx` | T-033 | 识别进度 UI |

> **建议**：后续可考虑在 T-040 中将源码注释改为 `T-xxx (CV)` 或使用独立编号前缀以避免混淆。当前不影响功能。

---

## 4. 编号规则

- ✅ 编号连续：T-001 ~ T-038
- ✅ 无重复 next todo
- ✅ 所有后续新任务从 T-039 开始
- ✅ 每个任务只有一个 owner
- ✅ 每个任务有明确 depends_on（T-032/T-033 除外，属外部完成的任务）

---

## 5. 验证

- `npx tsc --noEmit` → EXIT:0
- YAML 语法有效
- 无业务代码修改

---

## 6. 下一节点

```
next_node: quality_gate
status: success
evidence:
  - TASKS.yaml 无重复任务
  - superseded_by 关系完整
  - T-032/T-033 已补回（done, 交叉验证）
  - 编号从 T-039 继续
  - 源码冲突已在 handoff 中记录，未修改源码
```
