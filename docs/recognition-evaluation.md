# Recognition Evaluation Set

Status: `docs/recognition-evaluation-config.json` is a 3-video x 5-frame
template. Replace the placeholder video paths and normalized annotation points
with real labeled frames before treating metrics as an acceptance result.

目标：用小型、可重复的验收集衡量"AI 候选点是否更容易修"，而不是承诺全自动识别准确。

## 数据规模

- 3 个典型舞蹈视频：正面全景、斜角舞台、多人遮挡/远景。
- 每个视频 5 个时间点：开场、中段 3 点、结尾。
- 每个时间点人工标注所有舞者脚底/站位的图像像素坐标。

## 验收配置

配置文件 `docs/recognition-evaluation-config.json` 定义了验收集的结构：

```json
{
  "videos": [
    {
      "name": "dance_sample_1",
      "path": "assets/test-videos/dance1.mp4",
      "frames": [
        {
          "time": 0.5,
          "expectedPeople": 4,
          "annotations": [
            { "id": 1, "x": 0.3, "y": 0.7 }
          ]
        }
      ]
    }
  ]
}
```

- `name` — 视频标识
- `path` — 视频文件路径
- `frames[].time` — 时间戳（秒）
- `frames[].expectedPeople` — 该帧期望人数，用于人工验收时对照人数误差
- `frames[].annotations` — 人工标注点，`x`/`y` 为 0–1 归一化坐标

## 评估脚本

`src/cv/recognitionEvaluation.ts` 提供以下 API：

### `evaluateSingleFrame(input)`

核心评估函数。对比 AI 候选点与人工标注点。

**参数 `SingleFrameInput`**：

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `frameId` | `string` (optional) | — | 帧标识 |
| `expectedImagePoints` | `Point2D[]` | — | 人工标注真实坐标 |
| `aiImagePoints` | `Point2D[]` | — | AI 检测候选坐标 |
| `confirmedImagePoints` | `Point2D[]` (optional) | — | 人工修正后的确认坐标 |
| `maxMatchDistancePx` | `number` (optional) | `80` | 匹配距离阈值 |

**返回值 `SingleFrameResult`**：

| 字段 | 类型 | 说明 |
|------|------|------|
| `expectedCount` | `number` | 人工标注总点数 |
| `predictedCount` | `number` | AI 输出候选点数 |
| `matchedCount` | `number` | 成功匹配的 AI 点数 |
| `falsePositiveCount` | `number` | 未匹配到人工标注的 AI 点数 |
| `countError` | `number` | predictedCount - expectedCount，正数表示过检 |
| `precision` | `number` | 精确率 = matchedCount / predictedCount |
| `recall` | `number` | 召回率 = matchedCount / expectedCount |
| `averagePixelError` | `number \| null` | AI 到人工标注的平均像素误差 |
| `averageConfirmedPixelError` | `number \| null` | 人工修正到标注的平均像素误差 |
| `matchDetails` | `MatchDetail[]` (optional) | 每对匹配的详细误差 |

### `evaluateFromConfig(config, videoWidth, videoHeight)`

从验收配置 JSON 运行完整评估。将归一化坐标转为像素坐标后逐帧调用 `evaluateSingleFrame`。

**返回值**：`VideoEvalResult[]`，每视频包含 `totalExpected`、`totalPredicted`、`totalMatched`、`totalFalsePositiveCount`、`totalCountError`、`recall`、`precision`、`averagePixelError`、`averageConfirmedPixelError` 和逐帧结果 `frameResults`。

### 兼容 API（`evaluateRecognitionSample` / `evaluateRecognitionSet`）

与旧版测试兼容的遗留接口，已在 `src/cv/recognitionEvaluation.ts` 中重新导出。

## 匹配算法

采用**贪心匹配**（Greedy Assignment）：

1. 计算所有 AI 点到所有人工标注点的欧几里得距离
2. 按距离升序排列所有候选对
3. 依次匹配：取距离最小的对，标记双方"已匹配"
4. 跳过任何一方已被匹配的对
5. 距离超过 `maxMatchDistancePx` 的对视为无效匹配

该算法简单高效，适用于小规模标注集（每帧 ≤ 20 点）。

## 指标说明

- **recall**：成功匹配的 AI 候选点数 / 人工标注总点数。衡量 AI 对人数的覆盖程度。
- **precision**：成功匹配的 AI 候选点数 / AI 输出候选点数。衡量 AI 是否过检。
- **falsePositiveCount**：没有匹配到人工标注的 AI 候选点数量。用于捕捉"5 人识别成 7 人"这类问题。
- **countError**：AI 输出人数减去人工标注人数。正数表示多识别，负数表示少识别。
- **averagePixelError**：所有成功匹配的 AI 点到其对应标注点的平均欧几里得距离。衡量 AI 的定位精度。
- **averageConfirmedPixelError**：人工修正点到最近标注点的平均欧几里得距离。衡量"修完之后有多准"——如果这项显著低于 averagePixelError，说明"虽然 AI 不准但容易修"。

## 运行方式

```bash
# TypeScript 类型检查
npx tsc --noEmit

# 运行 legacy 回归测试
npm run test:recognition-evaluation
```

## 标注格式（旧版）

```json
{
  "sampleId": "front-stage@12.5",
  "videoId": "front-stage",
  "timestampSec": 12.5,
  "maxMatchDistancePx": 80,
  "expectedImagePoints": [
    { "x": 100, "y": 200 }
  ],
  "aiImagePoints": [
    { "x": 103, "y": 204 }
  ],
  "confirmedImagePoints": [
    { "x": 101, "y": 201 }
  ]
}
```

旧版格式使用绝对像素坐标，新版验收配置使用归一化坐标（0–1），两者均被支持。
