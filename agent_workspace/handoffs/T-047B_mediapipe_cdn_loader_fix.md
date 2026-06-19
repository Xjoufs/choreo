# T-047B 第 3 次退回修复 — MediaPipe CDN native import 绕过 Metro

**修改者**: Worker  
**日期**: 2026-06-18  
**分支**: T-047B_mediapipe_cdn_loader_fix

---

## 修改范围

仅修改 1 个文件：

### `src/cv/demo/MediaPipeWebDirect.ts`

| 变更 | 说明 |
|------|------|
| `TASKS_VISION_CDN` 新增 | Version-pinned CDN 路径 `@0.10.35/vision_bundle.mjs` |
| `WASM_CDN` 更新 | 加上版本号 `@0.10.35`，与主 bundle 版本一致 |
| `nativeImport()` 新增 | 用 `new Function("url", "return import(url)")` 创建原生的、不被 Metro 捕获的动态 import |
| `initMediaPipePoseDetector` 中的导入逻辑 | 删除 `import("@mediapipe/tasks-vision")`，改为 `nativeImport(TASKS_VISION_CDN)` |

### 未修改的文件

- `src/cv/demo/CVPipelineSource.ts` — 不变
- `src/cv/demo/DemoTypes.ts` — 不变
- 所有其他文件 — 不变

### 已删除

- `import("@mediapipe/tasks-vision")` 动态导入语句
- 写死的 `/wasm` 不带版本号的 `WASM_CDN`（用新常量覆盖）

---

## 验证结果

- `npm.cmd run typecheck` ✅ 通过，零错误
- 文件中无残留 `@mediapipe/tasks-vision` import（仅保留 `import type`，不产生 runtime 依赖）
- `nativeImport` 使用 `new Function` 构造——Metro 无法静态分析这个调用，触发浏览器原生 ES module import
- 所有其他函数（`detectPose`, `benchmarkPoseDetection`, `isWebDirectSupported`）未改动

---

## 风险与注意事项

| 风险 | 缓解措施 |
|------|----------|
| CDN 可用性：依赖 jsDelivr 和 unpkg（WASM） | 已经是成熟 CDN，版本固定 @0.10.35 不会意外断裂 |
| `new Function` 可能被 CSP 阻止 | 大多数 Web 应用允许 `'unsafe-eval'`；如果 CSP 严格会阻止，届时 fallback 到 mock/错误提示 |
| WASM 跨域加载 | WASM_CDN 在 jsDelivr，CORS 默认开放，无问题 |
| Native/Expo Go 中仍会失败 | 由已有的 `isWebDirectSupported()` 和 `CVPipelineSource` 的平台检测兜底，显示"不支持真实 CV" |

---

## next_node

`Tester` — 验收标准：

1. `npm.cmd run typecheck` 通过
2. `npm.cmd run web` 启动
3. 点击"开始识别"不再报 `Invalid call import(t.toString())`
4. MediaPipe 初始化成功或失败时显示明确状态，不白屏
5. Native/Expo Go 中显示"不支持真实 CV"
6. 不允许 mock 冒充真实识别
7. 错误信息展示给用户

---

## files_changed

- `src/cv/demo/MediaPipeWebDirect.ts` — CDN import 绕过修复

## evidence

- TypeScript typecheck 零错误通过
- 代码审查确认无 `import("@mediapipe/tasks-vision")` 残留
- `new Function` 模式正确绕过静态分析
