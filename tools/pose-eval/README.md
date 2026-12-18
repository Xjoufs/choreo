# `tools/pose-eval/`：新旧关键点模型对比评估工具

用于把现役模型（`pose-960`）与新训练的 karpose 模型（检查点或 ONNX），在电脑上按 App 的真实规则跑完“逐帧检测 → App TypeScript 识别管线 → 指标汇总 → 盲选分歧图 → 替换门槛判定”全流程，按 `.workflow/own-pose-train/20-design.md` 第七节的门槛给出“过 / 不过”结论。

## 目录结构

| 文件 | 用途 |
|---|---|
| `common.py` | 共享常量、三组切分加载、有缩放视频排除、匈牙利框配对、银标准筛选、App `staticEdgeGhosts` 贴边假人过滤 |
| `run_model.py` | 在视频（10 Hz + letterbox 960 + 颜色描述子 + 6 点导出，每视频独立文件可断点续跑）或裁判组抽帧图片上跑模型；支持 karpose PyTorch（`tools/karpose-dance`，GPU FP16，无 GPU 自动退回 CPU）、ONNX（CPU FP32），以及 RTMO 的 mmdeploy ONNX：`--rtmo`（RTMO 自己的预处理：640 左上贴图，外加一次 0.45 去重，仅作历史口径）和 `--rtmo-app`（照 App 真实喂法：960 居中 letterbox → 不带抗锯齿双线性缩到 640，只用图内去重，再按 `--rtmo-post` 的 JSON 做关键点围框和围框去重；后处理参数写进参数指纹）。后处理参数只许在挑检查点组上定（`.workflow/rtmo-finetune/step0/sweep_post.py`），不许在裁判组上调 |
| `app_replay.ts`、`tsconfig.json`、`build.mjs` | 编译并直接调用仓库内 App 的 TypeScript 识别代码（不复制、不改写 App 源码），输出身份、站定段、队形、覆盖率、跳变、矛盾事件与真值指标；支持开/关颜色，默认开颜色 |
| `check_compat.ts` | 用 App 真实的 `normalizeVideoDetectionResponse` 与 `toIdentityFrames` 校验检测 JSON 兼容性（供测试调用） |
| `metrics.py` | 计算抽帧层（仅裁判组）与整段层（自动排除有缩放视频）指标，在同一批帧与同一批格子上做固定种子帧聚类 bootstrap（95% 区间），输出 JSON 与简体中文 Markdown 摘要 |
| `gallery.py` | 生成纯本地离线简体中文盲选 HTML 页面（最多 40+40 分歧框裁剪+整帧缩略图、30 踝点分歧裁剪、并排舞台队形图 + 各自代表时刻的原视频画面），A/B 随机排布，对照表单独存文件 |
| `gates.py` | 读指标、盲选答案和站定门槛结果，逐条判定 `20-design.md` §7.5 硬门槛与 S1–S5，输出“过 / 不过”与每条数字/理由；真机对拍与速度固定标“待真机” |
| `hold_gate.py` | H4 练习室整曲站定门槛（主人 2026-12-12 定，替换原 ITZY 门槛）：studio-07/09/13 的盲标站定真值，新旧各加 1 像素抖动重跑 10 次，合起来比平均命中率和多余站定；规则原文 `.workflow/rtmo-finetune/step5/00-h4-studio-rule.md` |
| `tests/` | 合成数据单元测试（不依赖真实视频与显卡） |

## 依赖与输入文件

### 运行环境
- **Python**：`D:\karpose-env\venv\Scripts\python.exe`（已含 `numpy`、`opencv-python`、`torch`、`onnxruntime`、`scipy`、`pytest`）。
- **Node.js / TypeScript**：仓库自带本地 `node` 与 `node_modules/typescript`。

### 完整对比需要的输入文件
1. **视频切分**：`tools/dance-dataset/train_split.json`（格式 `{"train":[…],"select":[…],"judge":[…]}`；若尚未生成则自动使用 `20-design.md` 第一节内置的默认切分）。
2. **机位策略**：`tools/research/fixed-camera/SUITE_POLICY.json`（自动识别 `studio-12` 等有缩放视频，使其只算抽帧层、不算整段层）。
3. **裁判组抽帧与参照**：`D:\karpose-data\dance-v1\`（或打包后的 `D:\karpose-data\dance-train-v1\judge\`），需含 `frames.jsonl`、`routing.jsonl`（可选 `points.jsonl`）及对应原图目录。
4. **整段视频清单**：`D:\karpose-data\dance-v1\videos.json`（或逐个视频 `.mp4` 路径）。
5. **身份真值与点名**：
   - 真值：`tools/research/fixed-camera/ground-truth/<video_id>.identity-truth.sparse.json` 或 `<video_id>.truth-10hz.frozen.json`；
   - 研究点名 fixture：`.tmp-tests/identity-port/fixtures/<video_id>.json`（有真值的裁判视频自动优先复用其中的固定点名；没有 fixture 时自动从真值检查点取中立点名）。
6. **ITZY 外部素材（不在训练/预标数据集里）**：
   - 视频：`.workflow/itzy-review/data/itzy.mp4`
   - 6 次真实点名与舞台标定：`.workflow/itzy-review/data/itzy.dance`
   - 站定真值：`.workflow/itzy-review/itzy-holds-truth.json`
7. **模型文件**：
   - 旧模型（现役 pose-960）：`D:\karpose-data\pretrained\ref-s-staged.pt`（GPU FP16）或 `D:\karpose-data\export\ship-960\pose.onnx`（CPU FP32）；
   - 新模型：训练产出的 `best.pt`（或 `last.pt` / 导出的 ONNX）。

---

## 一次完整新旧对比怎么跑

下面以输出根目录 `eval-out` 为例，在仓库根目录执行（PowerShell）。

> 提示：使用显卡跑模型前，先执行 `nvidia-smi` 确认显存占用 `< 4 GB` 且利用率 `< 30%`；否则改用 `--device cpu` 或 `--onnx`。所有视频推理均按视频单独存文件，每个输出旁边有一份 `<输出>.params.json`（模型文件 SHA-256、use、max_seconds、interp 等）。中断后重跑同一命令，只有参数指纹完全一致的输出才会跳过；指纹不一致或缺失会直接报错，要么加 `--overwrite`，要么换输出目录（防止换了检查点却沿用旧结果）。

> 身份真值的新旧比较：`metrics.py` 会对每段有真值的裁判视频调用 `.build/tools/pose-eval/paired_identity.js`，只在两个模型都“非被挡”的同一批检查点上计错认和对调（`app_replay` 输出里的 `identityScoring` 就是为此保存的）。
> 门槛对覆盖有要求：裁判组抽帧必须新旧都齐、有真值的裁判视频必须全部在，否则相关门槛判“不过”。
> `--ref-dir` 要指向 `D:\karpose-data\dance-v1`（含 routing.jsonl）。不要指向打包产物的 `judge/`：那里的 judge.json 是按训练规则打的 COCO，不是银标准。

### 第 0 步：编译 App TypeScript 管线（约 5–10 秒，仅首次或更新后执行）

```powershell
node tools/pose-eval/build.mjs
```

### 第 1 步：缓存旧模型（pose-960）结果（只跑一次，后续评估新模型直接复用）

- **预计耗时**：裁判组抽帧 + 整段视频（含 ITZY）在 GPU FP16 下约 **6–10 分钟**；若用 ONNX CPU FP32 约 **15–25 分钟**（取决于高分辨率 HDR 视频解码速度）。App TS 管线每段 **0.6–3.9 秒**。

```powershell
$PY = "D:\karpose-env\venv\Scripts\python.exe"
$OLD_PT = "D:\karpose-data\pretrained\ref-s-staged.pt"
$DANCE = "D:\karpose-data\dance-v1"

# 1a. 裁判组抽帧检测
& $PY tools/pose-eval/run_model.py `
  --torch $OLD_PT --use model --group judge `
  --frames-jsonl "$DANCE\frames.jsonl" `
  --out eval-out/old/judge-frames.json

# 1b. 裁判组整段视频 10 Hz 检测（每段一个文件，支持断点续跑）
& $PY tools/pose-eval/run_model.py `
  --torch $OLD_PT --use model --group judge `
  --videos-json "$DANCE\videos.json" `
  --out-dir eval-out/old/videos

# 1c. ITZY 整段视频 10 Hz 检测
& $PY tools/pose-eval/run_model.py `
  --torch $OLD_PT --use model `
  --video .workflow/itzy-review/data/itzy.mp4 `
  --out eval-out/old/videos/itzy.json

# 1d. 用 App TS 管线重放（默认开颜色；加 --colour off 可另跑关颜色辅助口径）
# ITZY（用 itzy.dance 里的 6 次真实点名 + 站定真值）
node tools/pose-eval/.build/tools/pose-eval/app_replay.js `
  --detection eval-out/old/videos/itzy.json --video-id itzy `
  --clicks-from .workflow/itzy-review/data/itzy.dance `
  --holds-truth .workflow/itzy-review/itzy-holds-truth.json `
  --out eval-out/old/app/itzy.json

# 有人工身份真值的裁判视频（示例：studio-01、studio-03、studio-05、case3 等；按需逐段跑）
foreach ($vid in @("case3","studio-01","studio-02","studio-03","studio-04","studio-05","studio-07","studio-09","studio-13")) {
  if (Test-Path "eval-out/old/videos/$vid.json") {
    node tools/pose-eval/.build/tools/pose-eval/app_replay.js `
      --detection "eval-out/old/videos/$vid.json" --video-id $vid `
      --sparse-truth $vid `
      --out "eval-out/old/app/$vid.json"
  }
}

# 没有点名/真值的其余裁判视频（仅出检测层指标）
foreach ($vid in @("case2","case4","case5","case7","case8")) {
  if (Test-Path "eval-out/old/videos/$vid.json") {
    node tools/pose-eval/.build/tools/pose-eval/app_replay.js `
      --detection "eval-out/old/videos/$vid.json" --video-id $vid `
      --out "eval-out/old/app/$vid.json"
  }
}
```

### 第 2 步：跑新模型（约 6–10 分钟 GPU FP16 / 约 15–25 分钟 CPU ONNX）

将 `$OLD_PT` 换为新训练检查点（如 `D:\karpose-data\runs\dance-v1\best.pt`，默认 `--use ema`），输出目录改为 `eval-out/new/`，重复第 1 步的 `1a–1d` 命令即可。

### 第 3 步：计算配对指标与 95% 区间（约 5–15 秒）

```powershell
& $PY tools/pose-eval/metrics.py `
  --old-frames eval-out/old/judge-frames.json `
  --new-frames eval-out/new/judge-frames.json `
  --ref-dir "$DANCE" `
  --old-app-dir eval-out/old/app `
  --new-app-dir eval-out/new/app `
  --boot 1000 --seed 20261208 `
  --out-json eval-out/metrics.json `
  --out-md eval-out/metrics.md
```

### 第 4 步：生成本地离线盲选页面（生成约 5–15 秒；人工盲选约 30–45 分钟）

```powershell
& $PY tools/pose-eval/gallery.py `
  --old-frames eval-out/old/judge-frames.json `
  --new-frames eval-out/new/judge-frames.json `
  --images-root "$DANCE" `
  --old-app-dir eval-out/old/app `
  --new-app-dir eval-out/new/app `
  --video-dir eval-out/old/videos `
  --seed 20261208 `
  --out-dir eval-out/blind-gallery `
  --key-out eval-out/blind-key.json
```

`--video-dir` 必填（有队形题时）：队形题每侧都配上代表时刻的原视频画面，配不上就生成失败（主人 12-12：没有画面没法判队形）。画面只进页面、不进对照表，补画面不会作废已导出的答案。

用浏览器直接打开 `eval-out/blind-gallery/index.html`（无需联网），逐题点选“A 对 / B 对 / 都不对 / 看不清”，完成后点击右上角**“导出答案”**，将下载的 `blind-answers.json` 保存到 `eval-out/blind-answers.json`。

### 第 5 步：H4 练习室整曲站定门槛（约 2–3 分钟，CPU）

站定真值是 Fable 只看原始画面标的（`<视频>-holds-truth.json`，和 ITZY 真值同格式），定稿后不改。新旧各跑 1 次不抖动 + 10 次抖动：

```powershell
& $PY tools/pose-eval/hold_gate.py `
  --old-dir eval-out/old/videos --new-dir eval-out/new/videos `
  --truth-dir <站定真值目录> --videos studio-07 studio-09 studio-13 `
  --work eval-out/hold-gate-work --out eval-out/hold-gate.json
```

### 第 6 步：判门槛（约 1 秒）

```powershell
& $PY tools/pose-eval/gates.py `
  --metrics eval-out/metrics.json `
  --hold-gate eval-out/hold-gate.json `
  --blind-answers eval-out/blind-answers.json `
  --blind-key eval-out/blind-key.json `
  --out-json eval-out/gates.json `
  --out-md eval-out/gates.md
```

若尚未做盲选，也可省略 `--blind-answers` 和 `--blind-key` 先看其余门槛（S3 会记为未提供答案）。不传 `--hold-gate` 时 H4 判不过（缺数据）。ITZY 的站定只出现在报告的“参考”一节，不参与判定。电脑端过门槛后，再按 `20-design.md` 第八节导出 Core ML 并在真机上完成 H5（真机对拍）与 H6（真机速度，约 20 分钟）。

---

## 运行单元测试

所有测试只使用合成小数据，不依赖真实视频、不依赖 `D:\` 外部数据、不使用显卡：

```powershell
# 1. 先编译 TS（供 normalizeVideoDetectionResponse 兼容性测试调用）
node tools/pose-eval/build.mjs

# 2. 运行全部 pytest 单元测试
& "D:\karpose-env\venv\Scripts\python.exe" -B -m pytest -c tools/pose-eval/pytest.ini tools/pose-eval/tests -v
```
