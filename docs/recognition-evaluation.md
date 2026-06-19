# Recognition Evaluation Set

目标：用小型、可重复的验收集衡量“AI 候选点是否更容易修”，而不是承诺全自动识别准确。

## 数据规模

- 3 个典型舞蹈视频：正面全景、斜角舞台、多人遮挡/远景。
- 每个视频 5 个时间点：开场、中段 3 点、结尾。
- 每个时间点人工标注所有舞者脚底/站位的图像像素坐标。

## 标注格式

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

## 指标

- `matchedCount / expectedCount`：召回人数。
- `averagePixelError`：AI 候选点到人工标注点的平均像素误差。
- `averageConfirmedPixelError`：老师修正后的平均像素误差。

`src/utils/recognitionEvaluation.ts` 提供 `evaluateRecognitionSample()` 和 `evaluateRecognitionSet()`，当前用 `npm run test:recognition-evaluation` 做零依赖回归。
