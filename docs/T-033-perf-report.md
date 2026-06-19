# T-033 性能评估报告：CV Pipeline 真机性能分析

> **任务**: T-033 真机性能验证与调优  
> **日期**: 2026-06-17  
> **分析范围**: CVPipelineSource 四阶段串联（T-028 → T-029 → T-030 → T-031）  
> **基准参照**: T-027 单帧推理估算值 30–80ms/frame（WebView WASM 方案）

---

## 1. 架构概览与数据流

```
Video File
    │
    ▼
┌─────────────────────────────────────────────────────┐
│ Step 1: VideoFrameExtractor.extract()               │
│   采样 (4fps) → expo-video-thumbnails → base64 JPEG │
│   并发: 3/批, 批大小: 120 帧                        │
├─────────────────────────────────────────────────────┤
│ Step 2: PoseDetector.detectFrames()                 │
│   逐帧 WebView postMessage → MediaPipe WASM → result│
│   串行: 1帧/请求, 超时: 10s/帧                      │
├─────────────────────────────────────────────────────┤
│ Step 3: MultiPersonTracker.track()                  │
│   纯 CPU 贪心 IoU + 距离匹配                        │
│   O(n·m) 每帧 (n=trackers, m=detections)            │
├─────────────────────────────────────────────────────┤
│ Step 4: ResultAssembler.assemble()                  │
│   坐标映射 (透视/线性) + SVG 生成 + 质量标记         │
│   O(p·f) (p=人数, f=帧数)                           │
└─────────────────────────────────────────────────────┘
    │
    ▼
RecognitionResult
```

---

## 2. 理论性能评估

### 2.1 端到端时间估算

基于 T-027 的基准数据（30–80ms/帧，WebView WASM + GPU delegate）和实际 pipeline 附加开销。

| 阶段 | 耗时因素 | 每帧开销 | 附加开销 |
|------|---------|---------|---------|
| **帧提取** | getThumbnailAsync (expo-video-thumbnails) | ~15–40ms/帧 | 首帧加载视频元数据 ~200ms |
| **姿态检测** | WebView postMessage + Image decode + MediaPipe 推理 + JSON 序列化 | ~30–80ms/帧 | WebView init + 模型加载 ~1–3s |
| **追踪** | 纯 JS 贪心匹配（每帧 O(n·m)） | <1ms/帧 | - |
| **组装** | 坐标映射 + SVG 路径生成 + 质量标记 | <1ms/帧 | - |

**预计总耗时（4fps 采样）：**

| 视频时长 | 帧数 | 最佳 (ms/帧) | 典型 (ms/帧) | 端到端最佳 | 端到端典型 |
|---------|------|-------------|-------------|-----------|-----------|
| 1 分钟 @ 4fps | 240 帧 | ~50ms | ~110ms | **~12s** | **~27s** |
| 3 分钟 @ 4fps | 720 帧 | ~50ms | ~110ms | **~36s** | **~80s** |
| 5 分钟 @ 4fps | 1200 帧 | ~50ms | ~110ms | **~60s** | **~132s** |

> **注意**：典型场景包括 ~20% 的通信/序列化开销。Android 低端设备可能加倍。

### 2.2 阶段分解（典型场景，720 帧）

| 阶段 | 占总时间比 | 时间估算 |
|------|-----------|---------|
| VideoFrameExtractor （帧提取） | ~35% | ~25–30s |
| PoseDetector（姿态检测） | ~60% | ~43–55s |
| MultiPersonTracker（追踪） | ~2% | ~1–2s |
| ResultAssembler（组装） | ~3% | ~1–2s |
| **总计** | 100% | **~72s–89s** |

---

## 3. 内存评估

### 3.1 主要内存消耗点

#### 帧数据（VideoFrame.imageBase64）

| 参数 | 值 |
|------|-----|
| 单帧 base64 JPEG | ~50KB（640px 缩略图, quality=0.8） |
| 每批帧数 | 120 帧（默认 batchSize） |
| **每批内存占用量** | ~6MB（120 × 50KB） |
| 240 帧总数据 | ~12MB（分批处理，峰值 ~6MB） |
| 720 帧总数据 | ~36MB（分批处理，峰值 ~6MB） |
| 1200 帧总数据 | ~60MB（分批处理，峰值 ~6MB） |

#### WebView 内存

| 组件 | 估算 |
|------|------|
| MediaPipe WASM 运行时 | ~3–5MB |
| Pose Landmarker 模型 (Lite) | ~5MB |
| 单帧解码 RGBA (640×480) | ~1.2MB（逐帧创建释放） |
| WebView 进程自身开销 | ~20–40MB |

#### TinyLFU 缓存 & 追踪状态

| 组件 | 估算 |
|------|------|
| tracker.track() 过程中的 trackers 数组 | <100KB |
| FramePose[] 数组 (240–1200 帧 × 5 人) | ~1–5MB |
| TrackedPerson[] 输出 | ~0.5–2MB |

### 3.2 峰值总内存评估

| 场景 | 峰值估算 |
|------|---------|
| 1 分钟 @ 4fps | ~50–70MB |
| 3 分钟 @ 4fps | ~60–80MB |
| 5 分钟 @ 4fps | ~70–90MB |

> **安全边界**：iOS WKWebView 进程限制通常为 ~500MB–1GB；Android WebView 视 OEM 而定，通常 ~256MB+。项目峰值在安全范围内。

---

## 4. 瓶颈分析

### 4.1 主要瓶颈（按优先级降序）

| 优先级 | 瓶颈 | 描述 | 影响 |
|--------|------|------|------|
| **P0** | **PoseDetector 逐帧串行** | 每帧等待 WebView 返回后才发送下一帧，WASM GPU 推理的并行能力未被利用 | 占用 ~60% 总时间 |
| **P1** | **WebView ↔ RN 桥接延迟** | 每帧 postMessage 序列化 + JSON.parse，单次 ~5–15ms 通信开销 | 总时间增加 ~10–20% |
| **P2** | **FrameExtractor 并发受限** | 仅 3 并发 getThumbnailAsync，且每帧需文件 I/O + base64 编码 | 占用 ~35% 总时间 |
| **P3** | **base64 编解码** | JavaScript 层 base64 JPEG 编码和解码（Image.src 时自动解码） | 单帧 ~5–10ms |
| **P4** | **MediaPipe 模型加载** | 首次初始化需从 CDN 下载 ~5MB 模型 + ~3MB WASM | 首次 ~1–3s |

### 4.2 非瓶颈

- `MultiPersonTracker.track()` — 纯 JS 数值计算，O(n·m) 极低，720 帧 5 人 < 1s
- `ResultAssembler.assemble()` — 单一循环，< 1s
- `framesToSvgPath()` — 降采样到 ≤20 点后生成贝塞尔，< 10ms

---

## 5. 优化建议

### 5.1 跳帧采样率调优

| 采样率 | 1 分钟帧数 | 端到端时间（典型） | 轨迹精度 |
|--------|-----------|------------------|---------|
| **4 fps（当前）** | 240 | ~27s | ⭐⭐⭐ |
| **2 fps** | 120 | ~13s | ⭐⭐ |
| **6 fps** | 360 | ~40s | ⭐⭐⭐⭐ |
| **1 fps** | 60 | ~6s | ⭐ |

**建议**：短舞（<1 分钟）保持 4fps，长舞（>3 分钟）可动态降低至 2fps 以平衡精度和等待时间。

### 5.2 批处理优化（P0 优先）

**问题**：PoseDetector 当前逐帧发送 detect 请求，等待 WebView 返回后再发下一帧。

**优化方案**：

```
// 修改后：批量发送 N 帧到 WebView
this.postMessageFn(JSON.stringify({
  type: "detectBatch",
  frames: batch.map(f => ({
    frameIndex: f.frameIndex,
    imageBase64: f.imageBase64,
    timestamp: f.timestamp,
  })),
}));
```

预期收益：通信开销从 O(frames) 降至 O(batches)，减少 ~10–15% 总时间。

**风险**：WebView OOM — 建议批大小 ≤ 5 帧，且每帧处理完后立即释放 Image 对象。

### 5.3 WebView 内存管理

- **当前**：每帧创建 `new Image()`，旧 Image 不显式释放
- **优化**：在 WebView JS 中复用单个 `Image` 对象，逐帧覆盖 `.src`
  ```javascript
  var sharedImg = new Image();
  function runDetection(frameIndex, imageBase64, timestamp) {
    sharedImg.onload = function() { /* detect */ };
    sharedImg.src = "data:image/jpeg;base64," + imageBase64;
  }
  ```
  预期收益：减少 GC 压力，低端设备内存抖动降低。

### 5.4 预热策略

**当前状态**：CVPipelineSource.load() 首次调用时才会初始化 WebView + 加载模型。

**优化**：

| 策略 | 实现方式 | 收益 |
|------|---------|------|
| **预加载 WebView** | 用户选视频后立即渲染隐藏 WebView 并 init | 消除 ~1–3s 初始化等待 |
| **预连接 CDN** | 使用 `<link rel="dns-prefetch">` 或 preconnect | 减少模型下载 DNS+TCP 延迟 |
| **模型缓存** | 将模型文件缓存到本地（Cache-Control / service worker） | 离线可用 + 二次加载 0 延迟 |

### 5.5 异步追踪优化

```typescript
// 当前：等待所有帧检测完后才追踪
// 优化：检测结果流入 tracking 队列（流式处理）
```

**实现思路**：PoseDetector 每完成一帧就触发一次追踪更新，使追踪和检测重叠执行。

**收益**：无实际端到端加速，但可更早显示部分追踪结果（感知性能提升）。

---

## 6. 风险清单

| # | 风险 | 概率 | 影响 | 缓解措施 |
|---|------|------|------|---------|
| 1 | **WebView 加载超时** | 中 | 姿态检测阶段完全无法启动 | 已实现 fallbackTimer（detectionTimeoutMs=10000ms），超时后标记 `initialized=true` 并继续；但仍可能导致全部帧无检测结果 |
| 2 | **CDN 不可达（模型/WASM 下载失败）** | 低 | MediaPipe 初始化失败 → 检测阶段抛 Error | 建议：实现本地模型 assets 回退，或在下发前预下载 |
| 3 | **低端设备 OOM** | 低-中 | 进程被系统 kill | 当前分批策略（batchSize=120）已将峰值内存控制在 ~6MB/批；进一步保障：在低端设备自动降低 maxThumbnailWidth 至 320 |
| 4 | **MediaPipe GPU delegate 不可用** | 中 | 自动降级 CPU → 推理时间可能 3–5 倍（达 200–400ms/帧） | 当前已用 `delegate: "GPU"`，无降级检测和告警；建议添加 benchmark 步骤在初始化后自动探测性能并告警 |
| 5 | **多人密集重叠时追踪 ID 切换** | 中 | dancers 数据错位 | MultiPersonTracker 的 idSwitches 计数器已预留但暂未实现；建议添加外观特征（如颜色直方图）辅助匹配 |
| 6 | **expo-video-thumbnails 在特定视频编码下失败** | 中 | 帧提取部分失败，但不阻塞 | VideoFrameExtractor 的 failedCount 已记录；allFrames.length === 0 时抛 Error；建议添加编解码支持检查 |
| 7 | **WebView 与 RN 通信消息乱序** | 低 | frameIndex 映射错位 | PoseDetector 使用 frameIndex 作为 Map key 做请求-响应匹配，已天然容错；但若响应严重延迟，会导致超时后重复响应被忽略（当前实现会 clearTimeout 但未删除旧 pending） |
| 8 | **长时间运行的 GC 抖动** | 中 | 5 分钟视频处理到后期帧提取/检测变慢 | 每批之间可以插入 `await new Promise(r => setTimeout(r, 0))` 让出事件循环给 GC |

---

## 7. 建议监控指标

在真机测试阶段，建议采集以下指标以获取实际数据并校准估算：

| 指标 | 采集方式 | 目标值 |
|------|---------|--------|
| 单帧推理时间（WebView 内） | WebView 内 console.time / performance.now() | iOS: < 50ms, Android: < 80ms |
| 帧提取耗时（RN 侧） | VideoFrameExtractor.progress → 时间差 | < 30ms/帧 |
| postMessage 延迟 | RN 侧记录发送和接收时间戳 | < 10ms |
| 每批峰值内存 | performance.memory (Chrome) / Xcode Instruments | < 100MB |
| 首次模型加载时间 | WebView init → ready 事件耗时 | < 3s |
| 总端到端耗时 | load() 开始到 resolve 的时间差 | 1min: < 30s, 3min: < 90s |

---

## 8. 结论

| 场景 | 预期表现 | 评级 |
|------|---------|------|
| 1 分钟短视频（240 帧） | ~12–27s 端到端，峰值内存 ~70MB | ✅ 可用 |
| 3 分钟中视频（720 帧） | ~36–80s 端到端，峰值内存 ~80MB | ⚠️ 可接受（需要等待提示） |
| 5 分钟长视频（1200 帧） | ~60–132s 端到端，峰值内存 ~90MB | ❌ 建议优化或降低采样率 |

**关键瓶颈**：PoseDetector 逐帧串行等待（P0）和 WebView 通信开销（P1）。

**最先采取的优化**：批处理检测请求（一次发送多帧到 WebView）+ 单 Image 对象复用。
