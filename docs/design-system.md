# 界面和动效规则

这一页回答两件事：一个新界面该用哪些现成的东西；一个动效该不该做、做多久。
数值都在 `src/constants/theme.ts`，页面里不写十六进制颜色，也不自己定时长。

## 一屏只回答三个问题

用户常常站在排练厅里、一只手拿手机、边放视频边对着看。每一屏要一眼看出：我在哪、现在该做什么、主按钮是哪个。

- 每屏最多一个实心蓝按钮（`Button variant="primary"`）。别的操作用灰底、描边或只有字。
- 蓝色只表示「能点 / 选中 / 主操作」。黄色只表示「待确认」。红色只表示出错和删除。绿色只表示做成了，不表示「应该没问题」：没人看过的写灰的（检查页的「不用确认」）。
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
| 从底部升起的卡片 | `BottomSheet.tsx` + `SheetActions`：蒙层淡入，卡片升起，原路退回；`dismissOnBackdrop={false}` 用在误点会丢东西的地方；`onClosed` 在收完之后调用 |
| 按下反馈（做自定义的可点区域时） | `motion/PressableScale.tsx`：下沉 0.97、变暗、不回弹。卡片用 `pressedScale={0.985}`，图标 0.92，不想缩放传 1 |
| 挂载时淡入一次 | `motion/FadeInView.tsx`：`offset={0}` 只淡入；`ready={false}` 先占位不显示 |
| 触感 | `motion/haptics.ts`：`hapticSelect` 选中落位、`hapticSuccess` 做成了。普通按钮不震 |
| 减弱动态效果 | `motion/useReducedMotion.ts`：自己写 `Animated` 时必须读它 |

还没有页面用到的几样先不放在代码里，免得留着没人用的东西：分段选择、小选块、页面顶条、「…」菜单、页面提示条、回执浮条、进度条、出现和收起的包装（`Presence`）、落下时缩一下（`PopIn`）、轻触感和警告触感。哪一页第一次要用，就从提交 `9873cdd` 的 `src/components/ui/` 和 `src/components/motion/` 里取回来，和用它的那一页一起提交。出现和收起现在用 `motion/usePresence.ts`。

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
| 同一样东西挪位置（分段底块、视频上换边的编号牌） | 220 | 两头都缓（`easeMove`） |
| 整页级 | 不超过 300（`slow`） | |

规矩：

- 手指按着的东西 1:1 跟手，不补间。松手后才可以有落位动画。拖时间条时画面、舞台、读数只听手指。
- 从哪来回哪去：底部升起的往底部收，从按钮弹出的收回那个按钮。
- 位移用 `transform`。不做会把下面内容推走的高度动画；会出现又消失的提示行要预留固定高度，不能让手指正要点的东西跳走。点头像选人时上面那句提示只换字，不撤走（改错条的 `identity-hint`）。
- 用户正在读的字不动。
- 浮着的面板换内容时，底和边框不动，只有里面的内容淡入；第一次打开才整块出现。盖在一行字上的提示，出现时下面那行字不画，不靠半透明叠着。
- 动效不挡下一次点击：收起途中的东西不接触摸。
- 等待超过 1 秒要看得到进度或说明。转圈晚 300ms 再出现，快的操作不闪一下。
- 主按钮的字和标题里的名字不能被截断：按钮放不下折成两行，不缩成「…」；图例、说明不和名字排在同一行抢宽度。
- 点了不能反悔的事先问；能反悔的直接做，然后给一条带「撤销」的回执。问的时候主按钮是不会丢东西的那个（`Alert` 的 `isPreferred`），会丢用户自己做的东西的那个用 `destructive`。
- 一行字里的小按钮（「撤销」）字可以小，触区仍要 44 见方：把按钮本身做到 44 高、往没有按钮的那一边伸，别只写 `hitSlop`（网页不认，手机上也会被后画的东西盖住）。
- 看说明不在页面中间展开（会把刚点的按钮和主按钮推走），用 `BottomSheet`。
- 「减弱动态效果」打开时：位移和缩放改成淡入淡出或直接切换；进度条和转圈保留。

## 舞台

舞台上人的移动是数据，不是装饰。

- 播放时人的位置必须对得上视频这一刻；不加弹性、不加惯性。
- 两个不同队形之间直接换，不补间（补间会画出一段没发生过的走位）。同一个队形的两种看法（标准 / 原始）、同一个队形被改动（撤销、对齐、翻转、换摆法）才滑过去，200–240ms。
- 橙色虚线圈是什么，写在舞台框里的角上（检查页的 `FormationViewerStage`、编辑页在右上，「跟视频看」在左上），不在舞台外面另占一行。
- 圆点和编号按屏幕上的实际大小定，不跟着舞台缩小：`src/components/stageMarks.ts` 里的 `viewerMarkerScale`（只读舞台）和 `src/components/formationStageSizing.ts` 里的 `workspaceMarkerScale`（编辑页）。编号不小于 12 号字。
- 地面由 `src/components/FormationStageBackdrop.tsx` 画，只画线；「舞台后方 / 舞台前方」用普通文字写。每一处舞台都画两边的侧幕，和改队形页一样宽。
- 站在最边上（x / y 是 0 或 100）的人，圆点、外面的圈、下面的名字都要整个露出来：舞台四边留空（`stageMarks.ts` 的 `viewerInset`、`MOTION_STAGE_INSET`），点人的地方用同一个留空换算（`viewOptions.ts` 的 `stagePointAt`）。
- 小图放大几倍分两步（`stageMarks.ts`）：整个作品一个档，看「每个队形最近两人的距离」的中位数，取 1、1.4、2、2.8 里最接近、又让一般的队形（最远的人的中位数）四周还留着地方的（`thumbnailZoom`），改一个队形时别的小图不跟着变，拉宽的那个看得出比别的宽；每张小图再按自己那个队形收到不出画，可以比 1 小（`cardZoom`）。「从哪来」的上一个队形用这张卡的倍数。
- 解释图上的东西用底部卡片（`StageHelpSheet.tsx`）：一条一句，左边是照着画的小样，只列这一页这个作品里真的有的；讲的是哪一页就只在哪一页，换页就收起。
- 选中的人：白色描边加一圈同色光晕，全 App 一样。黄色不用来表示选中。

## 写测试时

公共组件在测试里的替身在 `tests/support/uiStubs.mjs`：动效立即到终点，`BottomSheet` 开着就在、关了就不在。没有 hook 的组件（`Button`、`IconButton`……）执行真实代码，测试点到的就是用户点到的那个按钮。
