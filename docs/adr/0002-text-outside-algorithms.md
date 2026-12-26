# ADR 0002：算法只给判断，给用户看的话集中在 src/text

- 状态：已采用（2026-12-23）
- 实现：`src/text/`，分层规则在 `tests/architecture.test.mjs` 的 `LAYERS`

## 背景

`src/cv` 里的预检、挑点名时刻、时间线、过渡说明都直接拼中文句子，还调翻译函数。结果是：算法层依赖语言层，语言层又要认识队形和形状名，成了环；Node 里重放算法要带上翻译表；同一句话在几个文件里各写一遍，改文案要改算法文件。

## 决定

1. **`src/cv` 返回结构化的结果**：原因用代码（例如预检的 `reason: "few-comparable-pairs"`），数量和编号用字段。算法层不引用 `src/i18n`，也不拼给用户看的句子。
2. **`src/text` 把结果写成话。** 它可以读 `src/cv` 的类型和 `src/i18n`，界面和 hook 从这里取文字。一类结果一个文件（`identityText.ts`、`transitionText.ts`、`displayNames.ts`、`analysisErrorText.ts`）。
3. **存进文件的名字保持中文原样**（`队形 3 · 一排`、`新队形 0:14.5`），显示时由 `displayFormationName` 换语言。存盘格式因此不随界面语言变。

## 没有选的做法

- **让 cv 返回翻译键**：键还是语言层的东西，算法仍然要知道有哪些句子。
- **把文字放回各个组件**：同一个原因在检查页、编排谱、弹窗里各写一遍，正是原来的问题。

## 后果

- 预检结果的 `reason` 从句子变成了代码，这是这次整理里唯一有意改变的算法输出（见 [ADR 0003](0003-pipeline-snapshot.md) 的比对结果）。
- 新增一种原因时要改两处：cv 里加代码，`src/text` 里加句子和英文；漏了后者，`tests/i18nCoverage.test.mjs` 会失败。
