# 界面和动效规则

这一页回答两件事：一个新界面该用哪些现成的东西；一个动效该不该做、做多久。
数值都在 `src/constants/theme.ts`，页面里不写十六进制颜色，也不自己定时长。

## 一屏只回答三个问题

用户常常站在排练厅里、一只手拿手机、边放视频边对着看。每一屏要一眼看出：我在哪、现在该做什么、主按钮是哪个。

- 每屏最多一个实心蓝按钮（`Button variant="primary"`）。别的操作用灰底、描边或只有字。
- 蓝色只表示「能点 / 选中 / 主操作」。黄色只表示「待确认」。红色只表示出错和删除。绿色只表示做成了。
- 同一件事只说一次。出错的地方就地说，不在视频里和视频下面各说一遍。
- 文案说人话、短、说清下一步。不出现技术词和原始报错。

## 颜色、字、间距

| 用途 | 取值 |
|---|---|
| 页面底 / 卡片 / 卡片上的控件 / 控件上的控件 | `STUDIO_COLORS.background` / `surface` / `raised` / `control` |
| 正文 / 次要文字 | `text` / `muted` |
| 分隔线 / 看得见的边框 | `hairline` / `outline` |
| 实心蓝底（配白字） | `accentFill` + `onAccent` |
| 深色底上的蓝字、蓝图标 | `accentText`（`accent` 压在深色上当小字不够 4.5:1） |
| 选中的浅底 / 蓝描边 | `accentSoft` / `accentLine` |
| 待确认 | `warning`、`warningSoft`、`warningLine`、`warningBlock`（大面积） |
| 出错、删除 | `error`（字和图标）、`errorSoft`、`errorLine`、`errorFill`（配白字的按钮） |
| 视频四周和压在视频上的控件 | `videoBackground`、`videoControl`、`videoTrack` |
| 舞台 | `STAGE_COLORS`（地面、网格、前沿、圆点描边、虚线圈） |

- 字号：`STUDIO_TYPE`，12 是下限。字重只用 `STUDIO_WEIGHT` 的三档（400 / 500 / 600）：苹方最粗只到 600，写 700 以上时同一行的数字会比汉字粗。
- 会跳的数字（时间、百分比、人数）加 `fontVariant: ["tabular-nums"]`，并给固定宽度，旁边的东西才不抖。
- 间距：`STUDIO_SPACE`（4 / 8 / 12 / 16 / 24 / 32）。圆角：`STUDIO_RADIUS`（小块 8、控件 12、面板 16、卡片 24、药丸 999）。
- 能点的东西至少 44×44pt（`STUDIO_TOUCH.min`）。外观想小就用 `hitSlop` 补足，相邻的不重叠。
- 文字对比至少 4.5:1；大字和图标至少 3:1。

## 现成的组件

都在 `src/components/ui/` 和 `src/components/motion/`。页面里不再直接写 `Pressable` 加一套自己的按下样式。

| 要做的事 | 用 |
|---|---|
| 文字按钮 | `ui/Button.tsx`：`variant` primary / secondary / outline / plain / destructive；`size` sm（36 高，触区补到 44）/ md（44）/ lg（52，页面底部主操作）；`busy` 时图标换成转圈、宽度不变 |
| 一排按钮 | `ButtonRow`（同文件）：左边是退路，右边往前走 |
| 只有图标的按钮 | `ui/IconButton.tsx`：44 圆形触区；`variant` plain / raised / primary；必须给 `accessibilityLabel` |
| 二选一、三选一 | `ui/SegmentedControl.tsx`：等宽，选中的底块滑过去 |
| 一排里选一个的小块（编号、队形、摆法） | `ui/Chip.tsx` |
| 页面顶上那一条 | `ui/ScreenHeader.tsx`：左返回（`chevron-left`，白色）、中间标题或分段、右边操作；左右等宽，标题不左右跳 |
| 「…」菜单 | `ui/PopoverMenu.tsx`：从按钮那一角长出来，原路收回 |
| 页面里的一条提示（出了什么事 + 能做什么） | `ui/Notice.tsx`：info / success / warning / error |
| 做完一件事的回执（「已对调 2 号和 4 号 · 撤销」） | `ui/Toast.tsx`：浮着，不推内容；带撤销的停 8 秒，纯告知 3 秒，出错不自动走 |
| 进度 | `ui/ProgressBar.tsx`：匀速走到新值 |
| 从底部升起的卡片 | `BottomSheet.tsx` + `SheetActions`：蒙层淡入，卡片升起，原路退回；`dismissOnBackdrop={false}` 用在误点会丢东西的地方；`onClosed` 在收完之后调用 |
| 按下反馈（做自定义的可点区域时） | `motion/PressableScale.tsx`：下沉 0.97、变暗、不回弹。卡片用 `pressedScale={0.985}`，图标 0.92，不想缩放传 1 |
| 一块东西出现 / 收起 | `motion/Presence.tsx`：`from` fade / up / down / left / right / scale；收起走完才卸载，途中不挡点击 |
| 挂载时淡入一次 | `motion/FadeInView.tsx`：`offset={0}` 只淡入；`ready={false}` 先占位不显示 |
| 「刚放下的就是它」 | `motion/PopIn.tsx`：从 1.3 缩到 1，120ms |
| 触感 | `motion/haptics.ts`：`hapticLight` 抓起放下、`hapticSelect` 选中落位、`hapticSuccess` 做成了、`hapticWarning` 做不了。普通按钮不震 |
| 减弱动态效果 | `motion/useReducedMotion.ts`：自己写 `Animated` 时必须读它 |

## 动效：先回答「它帮用户知道了什么」

一个动效必须能回答下面之一，答不出来就不做：

1. 我点到了（反馈）
2. 东西从哪来、到哪去（连续性）
3. 这是我刚才那一下造成的（因果）
4. 正在进行、还要多久（状态）
5. 该看这里（注意力）

时长取 `STUDIO_MOTION`，曲线取 `motion/easings.ts`：

| 场合 | 时长 | 曲线 |
|---|---|---|
| 按下 / 松开 | 90 / 160 | `easeEnter` |
| 高频操作（播放、换队形、选人、步进、微调） | 不做，或不超过 160 | |
| 出现 | 220（`base`） | `easeEnter`，先快后慢 |
| 收起 | 160（`fast`），比出现快 | `easeExit` |
| 同一个控件里挪位置（分段底块） | 220 | `easeMove` |
| 整页级 | 不超过 300（`slow`） | |

规矩：

- 手指按着的东西 1:1 跟手，不补间。松手后才可以有落位动画。拖时间条时画面、舞台、读数只听手指。
- 从哪来回哪去：底部升起的往底部收，从按钮弹出的收回那个按钮。
- 位移用 `transform`。不做会把下面内容推走的高度动画；会出现又消失的提示行要预留固定高度，不能让手指正要点的东西跳走。
- 用户正在读的字不动。
- 动效不挡下一次点击：收起途中的东西不接触摸。
- 等待超过 1 秒要看得到进度或说明。转圈晚 300ms 再出现，快的操作不闪一下。
- 点了不能反悔的事先问；能反悔的直接做，然后给一条带「撤销」的回执。
- 「减弱动态效果」打开时：位移和缩放改成淡入淡出或直接切换；进度条和转圈保留。

## 舞台

舞台上人的移动是数据，不是装饰。

- 播放时人的位置必须对得上视频这一刻；不加弹性、不加惯性。
- 两个不同队形之间直接换，不补间（补间会画出一段没发生过的走位）。同一个队形的两种看法（标准 / 原始）、同一个队形被改动（撤销、对齐、翻转、换摆法）才滑过去，200–240ms。
- 圆点和编号按屏幕上的实际大小定，不跟着舞台缩小：`src/components/stageMarks.ts` 里的 `viewerMarkerScale`（只读舞台）和 `src/components/formationStageSizing.ts` 里的 `workspaceMarkerScale`（编辑页）。编号不小于 12 号字。
- 地面由 `src/components/FormationStageBackdrop.tsx` 画，只画线；「舞台后方 / 舞台前方」用普通文字写。
- 选中的人：白色描边加一圈同色光晕，全 App 一样。黄色不用来表示选中。

## 写测试时

公共组件在测试里的替身在 `tests/support/uiStubs.mjs`：动效立即到终点，`Presence` 和 `BottomSheet` 开着就在、关了就不在，`PopoverMenu` 把菜单项直接摆出来。没有 hook 的组件（`Button`、`IconButton`、`Chip`、`Notice`……）执行真实代码，测试点到的就是用户点到的那个按钮。
