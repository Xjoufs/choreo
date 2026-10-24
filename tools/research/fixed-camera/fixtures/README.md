# 研究侧 fixtures

- `iphone-export-sample.json`：由 App 的 `exportProjectJSON` **实际产出**（不手写），合成数据为 2 帧 × 2 人 + 1 个 `identityBreak` + 1 帧 `needsReview`。
  - 生成（仓库根目录）：`npm run build:tests && node tools/research/fixed-camera/fixtures/make-iphone-export-sample.mjs tools/research/fixed-camera/fixtures/iphone-export-sample.json`
  - 来源提交：`67c2f322`（PR #12 合并后的 main，含每帧 `frameIndex` 与顶层 `fps`）
  - 用途：`test_sparse_metrics.IphoneExportFixtureTests` 用它验证 `convert_iphone_export()` 与 App 真实导出 schema 对齐（`timestamp`、`bbox {x1,y1,x2,y2}`、`identityBreaks {trackId,timestamp,reason}`、`autoAnalysis` 包装）。
