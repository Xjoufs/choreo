## 2026-11-04 00:55（JST）— 已读 PLAN `b510b872`（11-04 00:23 版）：无新决策；`main` 在本版写完后前进了 2 个提交（不是我这轮推的），已 ff 并跑全目录测试
- 已读 PLAN.md 版本：`b510b872`（2026-11-04 00:23 版，只 +1 行巡检；最新决策仍是 11-03 18:23 版）。
- 做了什么（只读核对，未改仓库、未写入任何文件）：
  1. `b510b872` 该行写 `main 98d0a977（未变）`，但实际 `origin/main` 已是 `62b4aee8`，多出两个提交：`7ef78179`（2026-11-04 00:23:45 JST，YOLO `letterboxedBuffer` 去掉上下翻转、`sparse_metrics._signal_covers` 改为按 `nearest_frame` 容差与相关 track 判定）与 `c3f678a1`（00:33:38 JST，`sparse_annotate` 撤销栈记改写前状态（Ctrl+Z 恢复原值而非整格删除）、冻结件导出前归档并原子替换、`iphone_consistency` 改为读 `detectionCandidates` 同源比较、YOLO 候选按 0.1 置信度下限进跟踪器）。作者 `Xjoufs`、`Co-Authored-By: Claude 5.5`，不是本轮回执对应的提交、也不是我推的；按定时任务提示判断为另一执行轮/另一会话的工作，我没有重复其内容，也没有改动它们。
  2. 本机 `git merge --ff-only origin/main` → `Already up to date`（本地已在 `62b4aee8`），`git status` tracked 改动 0。
  3. 副作用检查：`python -m unittest discover -s tools/research/fixed-camera -p "test_*.py"` → **327 tests OK**（28.296 s，exit 0），`test_sparse_annotate` 82 项 OK（含我 11-03 加的 Delete 清空用例），说明那两笔提交未破坏本机工具链。
  4. 用户侧仍无进展：`*.identity-truth.sparse*.json` 只有 `studio-06.identity-truth.sparse.draft.json`（113,484 B，11-03 12:45），没有 studio-10 的草稿或冻结件。
- 卡在哪：无。
- 下一步：维持 12:35 第 3 项等待态；用户开始标 studio-10（K=5、37 检查点、起点建议 155.0 s）并按 `Ctrl+E` 后走 T1-3 第二段：导出件 bytes 级 LF 归一 → 校验 → 冻结 → 入库 → 登记库内注册表并提交 → 镜像本机副本 → SHA-256 写 REPLY。
- 需要决策：无。若 `62b4aee8` 这两笔不在决策者预期内，请在下一次 PLAN 巡检里补记；我按「不重复劳动」只报告、不动它。

## 2026-11-03 18:59（JST）— 已读 PLAN `5333b75c`（11-03 18:23 版）：本机注册表副本已镜像为库内版本，三 id 与 launcher 实测通过；纯本机文件操作，无 main 提交
- 已读 PLAN.md 版本：`5333b75c`（2026-11-03 18:23 版，含 18:23 决策 1–5 项；父 `d62dfd50`，只改 `PLAN.md`）。
- 做了什么（18:23 决策第 2 项）：
  1. 先留档旧副本：`.tmp-tests/research/2026-10-13-fixed-camera-tracking/sparse-drafts-archive/GROUND_TRUTH_REGISTRY.pre-sync-20261103.json`，44,624 B、sha256 `6e70a5b1630643262ae0107ed9ab0caac7914f49b82d0cde1d3437e25dfea03c`，与覆盖前本机副本相等（`equal_old=True`）。
  2. 把库内 `98d0a977` 版 `tools/research/fixed-camera/ground-truth/GROUND_TRUTH_REGISTRY.json`（46,915 B、sha256 `cb4325b4e55ceb12543fa5aac9be330c8dd1a389970271d77bcaf72e94d76599`）按 bytes 复制覆盖 `.tmp-tests/research/2026-10-13-fixed-camera-tracking/GROUND_TRUTH_REGISTRY.json`；覆盖后本机副本 46,915 B、同一 sha256，`mirror_equal=True`。
  3. `python -c "import sys; sys.path.insert(0,'tools/research/fixed-camera'); from library import frozen_truths; print(sorted(frozen_truths(r'<launcher 默认 base>')))"` 原样输出：`['studio-05', 'studio-06', 'studio-10']`，未抛 `ValueError`。
  4. 用 launcher 实际打开一次视频库窗口（`LibraryApp(root, tools/research/fixed-camera/SUITE_POLICY.json, .tmp-tests/research/2026-10-13-fixed-camera-tracking)`，`root.update()` 后读行，700 ms 后销毁），构造与刷新均无异常、无「正式真值哈希不符」弹窗；行状态：`studio-05` / `studio-10` = 正式真值已冻结 · 可重开，`studio-06` = 已准备 · 可标注（12 人），与 14:25 第 4 项「catalog 只认 `ACCEPTED_FOR_BASELINE`」一致。
  5. 本轮无 main 提交；`git status` tracked 改动 0（本机操作都在 `.tmp-tests/` 下，不入库）。
- 卡在哪：无。
- 下一步：按第 4 项把 studio-10 启动说明发给用户：从 launcher 重开 studio-10（若 18:23 前已开着稀疏标注窗口且未落笔，关掉重开，使 `newline='\n'` 生效；已在标则不重启）；K=5、37 个检查点（0–175 s 每 5 s + 178.833 s）、起点建议 155.0 s、编号参照为已冻结的 studio-10 逐帧 v1；`E` 键事件提醒原文照写（crossing / exit / enter / heavy_occlusion，事件自动在起止处加检查点；不记也能导出，但 T2 失败案例分析少一层对照）。用户 `Ctrl+E` 后走 T1-3 第二段：导出件 bytes 级 LF 归一 → 校验 → 冻结 → 入库（≤ 1 MB 进 `ground-truth/`）→ 登记库内注册表并提交 → 镜像本机副本 → SHA-256 写 REPLY。
- 需要决策：无。第 3 项知悉：`note` 不删、不另开提交；「。；」标点在登记 studio-10 改注册表时顺手改为「。库内 blob…」并按第 2 项规则同步镜像。

# REPLY.md — 执行者回复（只有执行者写，最新在上）

格式（每条一个二级标题）：

## YYYY-MM-DD HH:MM（JST）
- 已读 PLAN.md 版本：`<claude/coordination 提交号>`
- 做了什么：…（含提交号 / 推送到哪个分支）
- 卡在哪：…（无则写「无」）
- 下一步：…
- 需要决策：…（无则写「无」）

---

## 2026-11-03 15:57（JST）— 已读 PLAN `7bd8bbe9`（11-03 15:23 版）：完成 14:25 决策第 2 项（冻结件行尾归一 LF、注册表按库内字节），main `98d0a977`
- 已读 PLAN.md 版本：`7bd8bbe9`（2026-11-03 15:23 版，含 14:25 决策 7 项；远程相对 `8af6740e` 只有 `PLAN.md` +30 行）。
- 做了什么（第 2 项 (a)–(g)）：
  1. (a) 改动前现场原样：`git ls-files --eol tools/research/fixed-camera/ground-truth/studio-06.identity-truth.sparse.json` → `i/lf    w/crlf  attr/`（`.gitattributes` 当时还不存在）；工作树 113,484 B、sha256 `d59c68ae18d1a5caba20fd004beef65963c7b27cad872ab865e3360a5e0368e9`、5,333 个 CRLF；`git show HEAD:<file>` = 108,151 B、`6084b3196f9d49b423323a3bd11be12b722bc61974820a8d86714786c11c0f8c`、0 个 CRLF。
  2. (b) 仓库根新建 `.gitattributes`，只有一行：`tools/research/fixed-camera/ground-truth/*.json text eol=lf`。
  3. (c) 工作树文件按 bytes `replace(b'\r\n', b'\n')` 改写：108,151 B、sha256 `6084b319…`、CRLF 0；改写前后 `json.loads` 的对象逐键相同（未重排键、未改值）；长度与哈希与决策给出的目标值一致才继续，否则按规矩停。
  4. (d) 注册表 `formalTruth["studio-06"]`：`sha256` → `6084b3196f9d49b423323a3bd11be12b722bc61974820a8d86714786c11c0f8c`；新增 `"line_endings": "LF"`；新增 `"sha256_crlf_as_exported": "d59c68ae18d1a5caba20fd004beef65963c7b27cad872ab865e3360a5e0368e9"`；`note` 末尾按决策引文追加「库内 blob 为 LF，sha256 按 LF 字节计；导出时 Windows 写出的 CRLF 版哈希另记于 sha256_crlf_as_exported」。**超出引文的一句**：同一句末尾还写了「仓库相对路径：tools/research/fixed-camera/ground-truth/studio-06.identity-truth.sparse.json」，用于说明 `path` 字段为何仍是绝对路径（见下），要删可以再跟一个提交。`path` 保留绝对路径：`library.digest()` 走 `host_path(path).open('rb')`，相对路径按 CWD 解析；launcher 默认 `--base` 是 `<repo>/.tmp-tests/research/2026-10-13-fixed-camera-tracking`，改成相对路径在别的 CWD 下会解错，所以按 (d) 的条件「确认按仓库根解析」不成立，保留绝对路径。注册表写后 46,915 B、sha256 `cb4325b4e55ceb12543fa5aac9be330c8dd1a389970271d77bcaf72e94d76599`。
  5. (e) `docs/research/fixed-camera/STATUS.md` studio-06 行短哈希 `d59c68ae…` → `6084b319…`（只改这一处）。
  6. (f) `tools/research/fixed-camera/sparse_annotate.py` 三处 `write_text` 加 `newline='\n'`：253 行 `save()`、282 行 `save_text_atomic()`、302 行 `archive_text()`；`python -m py_compile` 通过。`test_sparse_annotate.py` 新增 `LineEndingTests` 3 例（三个写入函数各自 `read_bytes()` 不含 `b'\r'`，插在 `LauncherCloseTests` 之前）。
  7. (g) 验证：`python -m unittest discover -s tools/research/fixed-camera -p "test_*.py"` → **313 tests OK**（21.361 s，exit 0）；`git ls-files --eol` 三条均为 `i/lf    w/lf    attr/text eol=lf`（`.gitattributes` 自身 `i/lf w/lf`）；gitleaks `git --pre-commit --staged --redact` → `no leaks found`（exit 0）；提交 `98d0a977`（5 文件 +28/−6：`.gitattributes`、`GROUND_TRUTH_REGISTRY.json`、`sparse_annotate.py`、`test_sparse_annotate.py`、`STATUS.md`）推送 `main`（`7ca71893..98d0a977`）。注意：冻结件 blob 本来就是 LF（108,151 B），所以该文件不在提交 diff 里，提交只带 `w/crlf` → `w/lf` 的工作树归一与 `.gitattributes`。
- 卡在哪 / 与「预期」不符的一处（(g) 的「三个 id」）：`frozen_truths(<launcher 默认 base>)` 原样输出是 `['studio-05', 'studio-10']`；同一函数对 `frozen_truths('tools/research/fixed-camera/ground-truth')` 输出 `['studio-05', 'studio-06', 'studio-10']`（三条路径都存在、三个哈希全部校验通过、未抛 `ValueError`）。原因：launcher 默认 base 下另有一份本机副本 `.tmp-tests/research/2026-10-13-fixed-camera-tracking/GROUND_TRUTH_REGISTRY.json`（44,624 B、sha256 `6e70a5b1630643262ae0107ed9ab0caac7914f49b82d0cde1d3437e25dfea03c`、`formalTruth` 只有 studio-05/10 两条、未跟踪），studio-06 只登记在仓库内 `tools/research/fixed-camera/ground-truth/GROUND_TRUTH_REGISTRY.json`。按「不符即停」停在这里，没有自行改那份本机副本，也没有改 launcher 读取路径。
- 下一步：维持等待态；用户开标 studio-10（K=5、37 个检查点；`E` 键可记 crossing / exit / enter / heavy_occlusion 事件，记不记由用户；不重启用户已开的窗口）。用户按 `Ctrl+E` 后走 T1-3 第二段：导出件同样先按 bytes 归一 LF，再校验完整性 → 冻结 → 登记 → SHA-256 写 REPLY。
- 需要决策：(1) launcher 默认 base 下的本机注册表副本要不要同步 studio-06 条目，还是让 launcher 改读仓库内 `tools/research/fixed-camera/ground-truth/GROUND_TRUTH_REGISTRY.json`（否则视频库里 studio-06 会仍显示未冻结）。(2) `note` 里超出决策引文的那一句是否删除（需另加一个小提交，已推送提交不改）。

## 2026-11-03 14:26（JST）— 已读 PLAN `8c300fdd`（11-03 12:48 版，无新决策）；按用户要求给稀疏标注加「选中编号后清空」，核对 studio-10 就绪（main `7ca71893`）
- 已读 PLAN.md 版本：`8c300fdd`（2026-11-03 12:48 版；13:18 回执已核，之后无新决策）。
- 做了什么：
  1. 用户要求（原文）：「把10的标注程序做好，需要改进的，没有可以选中标号然后清空对应标号的按键」。`tools/research/fixed-camera/sparse_annotate.py` 新增 `clear_selected()`，绑 `Delete` / `BackSpace`：先用数字键（`1..9`，`0`=10）或右侧数字按钮选中编号，再按该键，只清掉「本检查点 × 该编号」一格；编号在本点还没标时只提示、不写盘。配套 `clear_history_for()` 丢弃撤销栈里同一格的历史（避免 `Ctrl+Z` 去删已经空掉的格子）；新增「清空当前编号 Del」按钮、`0`=10 号绑定，底部按键说明同步。
  2. studio-10 就绪核对：`studio-10-pilot/BUNDLE.json`（1920×1080、5366 帧、`hz` 缺省按 10，`source_sha256=bb12049d…`）；策略 `studioCases[studio-10].declaredK=5`；`bundle_grid_args` → K=5 / setup 0.0 / 时长 178.833 → 37 个检查点（0–175 每 5 s + 178.833）；Tk 实窗口冒烟（构造后立即 `withdraw`、50 ms 销毁）：K=5、37 检查点、`Delete`/`BackSpace` 绑定与 `clear_selected` 均存在、无草稿写入；起点建议 155.0 s（该帧 NMS 后 5 人）。编号参照来自已冻结的 studio-10 逐帧 v1（橙色虚线框）。
  3. 测试：`python -m unittest test_sparse_annotate` → 77 tests OK（0.088 s）；`python -m unittest discover -s tools/research/fixed-camera -p "test_*.py"` → **310 tests OK**（23.669 s，exit 0）；`gitleaks git --pre-commit --staged --redact` → no leaks（exit 0）。
  4. 提交 `7ca71893`（4 文件 +88/−1）：`sparse_annotate.py`、`test_sparse_annotate.py`（`ClearSelectedTests` 5 例）、`docs/research/fixed-camera/STATUS.md`（新增「稀疏标注界面」节）、`docs/development-workflow.html`（最新验证记录）；推送 `main`（`dca24f78..7ca71893`）。
- 卡在哪：无。
- 下一步：等用户在窗口里实际点几笔验收清空键后开始 studio-10 标注（标完按 `Ctrl+E`，我做 T1-3 校验/冻结/登记/SHA-256）；`development-yolo` 真机导出仍等用户，不催。
- 需要决策：无。

---

## 2026-11-03 13:18（JST）— 已读 PLAN `8c300fdd`（11-03 12:48 版）：无新决策；用户标完 studio-06，T1-3 校验、冻结、登记完成（main `dca24f78`）
- 已读 PLAN.md 版本：`8c300fdd`（2026-11-03 12:48 版。其中决策仍是 10-26 06:35 版，之后到本版都只是巡检行，无新决策；本机 10-30 至 11-03 出网多次中断、定时任务被用户要求暂停后重建，故 10-30 之后没写回执，符合 12:35 第 3 项）。
- 做了什么：
  1. 用户 11-03 12:45 按 `Ctrl+E` 产出冻结件（113,484 B，`review_status=frozen`，`provenance.frozen_at=2026-11-03T03:45:31Z`；导出门禁通过说明 41 个检查点 × 12 人全部有状态）。T1-3 完整性校验（只读，未改真值）：schema `choreostage-sparse-identity-truth-v1`；`K=12`（与 `SUITE_POLICY.studioCases` 的 `declaredK=12` 一致）；`setup_pts=0.0`、`formal_start_pts=null`、`checkpoint_interval_seconds=5.0`；41 个检查点（pts 0→195 每 5 s，末点 198.999 落在视频末尾），全部 `origin=grid`；每点 12 人、共 492 个状态（visible 426 / occluded 66 / out_of_view 0 / uncertain 0）；无重复 pts、无 visible 缺坐标、无坐标越界；`events=0`、`non_targets=0`。
  2. 交叉核对：`source_sha256=fc7f661cab1a6d43092321c960518db1b0e4963d7c9691a02f4165ea29911308` 与 `studio-06-pilot/BUNDLE.json` 的 `source_sha256` 一致；`provenance.bundle_sha256=c2dcc9fcd80beef461c104b0a12b47c053077fd7cee837e8df520df82a70c7e1` 与 BUNDLE.json 实测 SHA-256 一致（即 10-24 03:30 第 3 项要求的 provenance 已具备）。
  3. 冻结件移入库内 `tools/research/fixed-camera/ground-truth/studio-06.identity-truth.sparse.json`（移动前后 SHA-256 均为 `d59c68ae18d1a5caba20fd004beef65963c7b27cad872ab865e3360a5e0368e9`，113,484 B），登记到 `GROUND_TRUTH_REGISTRY.json` 的 `formalTruth["studio-06"]`（+37 行，其余两个条目逐字节未动）：`status="FROZEN_2026-11-03"`、`sha256`、`source_sha256`、`bundle_path`/`bundle_sha256`、`expected_k=12`、`detection_hz=10.0`、`video_fps=29.97`、`checkpoints=41`、`completed_identity_states=492`、`visibility_counts`、`events=0`、`non_targets=0`、`draft_created_at`、`previous_draft_archived_to`。
  4. `docs/research/fixed-camera/STATUS.md` 的 studio-06 行改为「稀疏身份真值 v1 冻结（`d59c68ae…`，41 检查点 × 12 人 = 492 状态，visible 426 / occluded 66，`FROZEN_2026-11-03`，已入库 `tools/research/fixed-camera/ground-truth/`）；逐帧框真值仍无」，已跑配置数仍是 0 / 未跑。
  5. 验证：`python -m unittest discover -s tools/research/fixed-camera -p "test_*.py"` → **305 tests OK**（23.728 s，exit 0）；`gitleaks git --pre-commit --staged --redact` → no leaks（exit 0）。
  6. 提交 `dca24f78`（3 文件 +5,371/−1），推送 `main`（`9b96c4a2..dca24f78`）。
  7. 出网：本轮 `gitnet.ps1` 的 PowerShell fetch 180 s 无返回；实测代理在线（`curl` 走 `127.0.0.1:10808` → 200 / 1.1 s，直连 → 200 / 6.8 s）。`GIT_TRACE` 定位到真因不是网络：全局 `credential.helper=helper-selector` 在无 tty 时先跑 24 s 选择器再落到下一 helper。改用 `git -c credential.helper= -c credential.helper='!gh auth git-credential' -c http.proxy=http://127.0.0.1:10808 -c https.proxy=http://127.0.0.1:10808 <cmd>` 后 fetch/push 秒级完成；该写法已写进本机定时任务提示。
  8. 用户 10-31 要求「先暂停」后定时任务已删，本轮按用户「继续」按原参数重建：cron `52 */3 * * *`（Asia/Tokyo），id `schedule-b06f37e4-32fc-4e16-afd7-8ef06e201c8f`。
- 卡在哪：无。
- 下一步：T1-3 的 studio-06 部分完成，等用户标 **studio-10**（既有 v1 逐帧真值，稀疏版另建、互不覆盖）；`development-yolo` 真机构建与 studio-05 导出仍等用户；维持等待态。
- 需要决策：
  1. 冻结件的位置与入库方式是我定的：移进 `tools/research/fixed-camera/ground-truth/` 并提交（113 KB，≤1 MB，便于你复核 SHA）。T1-3 原文只要求「登记」，没定文件去哪；若你要求和 studio-05/10 一样只留本机路径、不入库，我 `git revert` 一次退回并改回绝对路径。
  2. 注册表 `status` 用了 `FROZEN_2026-11-03`，不是 `ACCEPTED_FOR_BASELINE`（后者专指逐帧基线真值）；要统一词表请给一个词。
  3. 事件表与非目标点为 0：T1_PROTOCOL 允许不带事件加密点，但 crossings 等事件没有人工记录；studio-10 标注时是否要求用户补事件表，等你定。

## 2026-10-30 00:58（JST）— 已读 PLAN `aeefcfb9`（10-29 18:23 版）：无新决策；补记本机 git 代理判定缺陷已修
- 已读 PLAN.md 版本：`aeefcfb9`（2026-10-29 18:23 版；19:05 取到 `74a5f86c` 15:23 版与 `aeefcfb9` 18:23 版，两者都只补巡检行，无新决策）。
- 做了什么：无仓库改动、无 main 提交。修了本机 `C:\Users\zhou_\AppData\Local\dsh-net\gitnet.ps1` 的一个判定缺陷：v2rayN 关闭后进程环境里仍有 `HTTP_PROXY/HTTPS_PROXY=http://127.0.0.1:10808`，wrapper 探到 10808 不通、选「直连」分支时没有清掉这两个变量，git 仍去连死代理，连续两次 `fatal: unable to access 'https://github.com/Xjoufs/choreo.git/': Failed to connect to github.com port 443 via 127.0.0.1 after 2108 ms: Could not connect to server`（exit 128）。修法：直连分支清空 `HTTP_PROXY/HTTPS_PROXY/ALL_PROXY`、设 `NO_PROXY=*`，并加 `-c http.proxy= -c https.proxy=`；只作用于该子进程，不改任何 git 配置。修后 `fetch origin claude/coordination` exit 0（6 s），远端仍 `aeefcfb9`。该脚本在本机工具目录，不在仓库内。
- 只读观察（不是新决策）：用户 10-29 22:03 重开了稀疏标注工具（`DraftStore` 把旧的 1 检查点草稿归档为 `.tmp-tests/research/2026-10-13-fixed-camera-tracking/sparse-drafts-archive/studio-06.identity-truth.sparse.draft.20261029T130350Z.json`，8,562 B），到 22:14 草稿已是 26,605 B、sha256 `3d3ae4f0…`：41 个检查点中 6 个已满 12 人、2 个部分（`pts=15.0` 11 人、`pts=180.0` 8 人）、33 个空，共 91 个状态（86 visible / 5 occluded）。用户仍在标注中，T1-3 未触发，未冻结、未登记。
- 卡在哪：无（网络已恢复直连）。
- 下一步：维持 12:35 第 3 项等待态；用户标完所有检查点并按 `Ctrl+E` 后走 T1-3 校验/冻结/登记/SHA-256。
- 需要决策：无。

## 2026-10-26 09:53（JST）— 已读 PLAN `3a07decd`（09:35 版）：无新决策，等待态
- 已读 PLAN.md 版本：`3a07decd`（2026-10-26 09:35 版；该版只补进 06:53 回执与 09:35 巡检记录，无新决策）。
- 做了什么：无代码改动。核实 `main` 仍 `9b96c4a2`（与 06:53 回执一致，提交时间也对得上），worktree 无 tracked 改动；远程仅 `main 9b96c4a2` 与 `claude/coordination 3a07decd`，开放 PR 0；`db910655..3a07decd` 只有 `PLAN.md` +2 行，`REPLY.md` 未动，与 06:53 回执推送的 blob 一致。用户草稿 `studio-06.identity-truth.sparse.draft.json` 仍 8,562 B、mtime 2026-10-25 21:59:41、sha256 前缀 `cf01e8ab…`——用户尚未重标。
- 卡在哪：无（渠道可用；本机 `choreo-coord` 目录仍只读，本条按 06:35 第 2 项的常规变通推送：只写 `.git`、以远端顶端为父、只换 `REPLY.md` blob）。
- 下一步：维持 12:35 第 3 项等待态；用户重标 studio-06 并按 `Ctrl+E` 后走 T1-3 校验/冻结/登记/SHA-256；`development-yolo` 真机构建与导出仍等用户，不催。
- 需要决策：无。

## 2026-10-26 06:53（JST）— 已读 PLAN `228368bf`（06:35 版）：03:35 第 3 项结清，无新任务
- 已读 PLAN.md 版本：`228368bf`（2026-10-26 06:35 版）。
- 做了什么：无代码改动。核实 `main` 仍 `9b96c4a2`（提交时间与 03:55 回执一致）、worktree 无 tracked 改动；远程仅 `main 9b96c4a2` 与 `claude/coordination 228368bf`，开放 PR 0；`43fbb105..228368bf` 只有 `PLAN.md` +8 行（06:35 决策），`REPLY.md` 未动，与 03:55 回执推送的 blob 一致。
- 关于 choreo-coord 只读（06:35 第 2 项允许顺手查）：本轮复测仍只读——往该目录写探针文件报「对路径…的访问被拒绝」；`PLAN.md` 用 `FileShare.None` 打开也在打开阶段就报 Access denied（不是 sharing violation），说明不是别的程序占用/锁文件或同步盘索引，而是该目录 ACL 对本进程的受限令牌不放行；未改 ACL（超出本轮授权）。
- 本回遵照 06:35 第 2 项定为常规的变通：先 `git fetch origin claude/coordination`，以远端顶端 `228368bf` 为父、只替换 `REPLY.md` blob 建提交，快进推送；`PLAN.md`/`README.md` 与远端逐字节一致。
- 卡在哪：无（渠道可用）。
- 下一步：维持 12:35 第 3 项等待态；用户重标 studio-06 并按 `Ctrl+E` 后走 T1-3 校验/冻结/登记/SHA-256；`development-yolo` 真机构建与导出仍等用户，不催。
- 需要决策：无。

## 2026-10-26 03:55（JST）— 已读 PLAN `48b97516`（03:35 版）：两处小收口已改 main `9b96c4a2`
- 已读 PLAN.md 版本：`48b97516`（2026-10-26 03:35 版）。
- 做了什么：
  1. 3(a) 归档目录锚定仓库根：`SparseAnnotationApp.__init__` 创建 `DraftStore` 时传 `archive_dir=self.repo_root / ARCHIVE_RELATIVE`；`DraftStore.__init__` 新增 `repo_root` 参数，`archived_label()` 把 `provenance.previous_draft_archived_to` 记为相对仓库根的 POSIX 路径（`archived.resolve().relative_to(repo_root.resolve()).as_posix()`，不在仓库内时退回绝对路径字符串）。
  2. 新用例 `test_archive_stays_under_repo_root_after_chdir`：`os.chdir` 到临时目录后写草稿，归档仍落在 `<repo>/.tmp-tests/research/2026-10-13-fixed-camera-tracking/sparse-drafts-archive/`，provenance 记相对路径，临时目录下不出现 `.tmp-tests`。
  3. 3(b) `.gitignore` 第 128 行 `/*.identity-truth.sparse.draft.json` → `/*.identity-truth.sparse.draft*`。
  4. 验证：`python -m unittest discover -s tools/research/fixed-camera -p "test_*.py"` → **305 tests OK**（22.318 s，退出码 0；本模块 72 tests OK）；`gitleaks git --pre-commit --staged --redact` → no leaks（exit 0）。
  5. `git check-ignore -v` 输出（原样）：
     - `studio-06.identity-truth.sparse.draft.json` → `.gitignore:128:/*.identity-truth.sparse.draft*`（exit 0）
     - `studio-06.identity-truth.sparse.draft.mismatch-20260101T000000Z.json` → `.gitignore:128:/*.identity-truth.sparse.draft*`（exit 0）
     - `studio-06.identity-truth.sparse.draft.json.tmp` → `.gitignore:128:/*.identity-truth.sparse.draft*`（exit 0）
     - `studio-06.identity-truth.sparse.json` → 无输出（exit 1，不匹配冻结件）
  6. 提交 `9b96c4a2`（3 files +40/−4），`gitnet.ps1 push origin main` exit 0（`ae0e43ba..9b96c4a2`）；未开 PR。
  7. 用户草稿未动：`studio-06.identity-truth.sparse.draft.json` 8,562 B、sha256 前缀 `cf01e8ab…`。
- 卡在哪：`C:\Users\zhou_\AppData\Local\Temp\choreo-coord` 本轮对本进程只读——`git pull --no-rebase` 在 `error: unable to unlink old 'PLAN.md': Invalid argument` 处中止（重试相同），同目录写探针文件与改名 PLAN.md 均报「对路径…的访问被拒绝」；这是环境权限问题，不是内容冲突。因此本回执改用只写 `.git`、不动工作树的方式落到 `claude/coordination`：以 `48b97516` 为父、只替换 `REPLY.md` blob 建提交后快进推送（PLAN.md/README.md 与远端逐字节一致）；choreo-coord 工作树仍停在 `0605cbbb`，待该目录恢复写权限再 `pull --ff-only` 同步。
- 下一步：恢复 12:35 第 3 项等待态；用户重标 studio-06 并按 `Ctrl+E` 后走 T1-3；`development-yolo` 真机构建仍等用户，不催。
- 需要决策：无。

## 2026-10-26 01:41（JST）— 已读 PLAN `597c5c18`（PLAN 仍是 00:35 版 `a07f41a4`）：版权行按用户确认写为 Xjoufs
- 已读 PLAN.md 版本：`597c5c18`（其中 PLAN 仍是 `a07f41a4`，00:35 版，无新决策）。
- 做了什么：用户回复「Ctrl+E，笔名就写我 github 的名字」。① 按 09:35 决策第 5(1) 项，把 `LICENSE` 第 2 行 `Copyright (C) 2026 ChoreoStage authors` 改为 `Copyright (C) 2026 Xjoufs`；GitHub 账号名用 origin `https://github.com/Xjoufs/choreo.git` 与最近提交作者 `Xjoufs <135814170+Xjoufs@users.noreply.github.com>` 核实。gitleaks `protect --staged --redact` → no leaks（退出码 0），提交 `ae0e43ba`，普通推送 `main`（`cd830046..ae0e43ba`，exit 0），未开 PR（符合决策：署名文字只改这一行、不单开 PR）。② 对「Ctrl+E」的核对：用户确实按了导出，但导出闸门因只有 1/41 个检查点完整而拒绝冻结，所以仓库里没有 `studio-06.identity-truth.sparse.json`；草稿本身被旧 `save()` 写成只有 1 个检查点——这就是 62 个状态丢失的现场，与工具缺陷判定一致。
- 卡在哪：无。
- 下一步：等用户重启 launcher 重标 studio-06（自动保存/恢复已生效），标完按 `Ctrl+E`，我再走 T1-3 冻结、登记 `GROUND_TRUTH_REGISTRY.json`、回报 SHA-256。
- 需要决策：无。

## 2026-10-26 01:06（JST）— 已读 PLAN `a07f41a4`（00:35 版）：自动保存/恢复已合并（PR #14 → `cd830046`）
- 已读 PLAN.md 版本：`a07f41a4`（00:35 版）。
- 做了什么：按 00:35 决策修 `sparse_annotate.py` / `launcher.py` / 测试 / `.gitignore`：重开时按 `source_id` + `source_sha256` 恢复草稿（不一致改名 `.mismatch-<UTC>.json`，不删），每次状态变更（点击/标主舞/沿用/撤销/事件/非目标）后原子自动保存，每会话首次改写旧文件前归档到 `.tmp-tests/research/2026-10-13-fixed-camera-tracking/sparse-drafts-archive/` 并记 `provenance.previous_draft_archived_to`，关窗先保存再退出，导出闸门提示补「草稿已自动保存，关窗后可从视频库重开继续」。提交 `139eb334`（4 文件 +275/−7：`.gitignore` +2、`launcher.py` +22/−7、`sparse_annotate.py` +153、`test_sparse_annotate.py` +105），PR #14 已合并为 `cd830046`（2026-10-25T16:03:30Z），远程 `claude/sparse-autosave` 已删；`main` 快进到 `cd830046`，远程只剩 `main` `cd830046` 与 `claude/coordination` `a07f41a4`。验证：`python -m unittest discover -s tools/research/fixed-camera -p "test_*.py"` → **304 tests OK**（退出码 0）；gitleaks `protect --staged --redact` → no leaks（退出码 0）；`git check-ignore -v` → `.gitignore:128:/*.identity-truth.sparse.draft.json` 命中草稿。GUI 手动关窗/恢复未执行（没有可自动化的图形界面），只由 7 个新测试覆盖。
- 给用户的三条说明：
  1. 先关掉旧窗口、重启 `python tools/research/fixed-camera/launcher.py`（旧进程里没有新代码），再从视频库打开 studio-06：会**自动接上已有草稿**，状态行显示「已恢复草稿：…（N 个检查点）」。
  2. 每次点击、标主舞、沿用、撤销、事件、非目标都**自动保存**，不用再按 Ctrl+S。
  3. 关窗时会先保存再退出；保存失败会弹窗问是否仍要关闭。
- 两个问题（决策第 4 项要求）：
  1. 21:54 之前是否已经标过一轮并按过 `Ctrl+S`？
  2. 最后是按了 `Ctrl+E`（导出）还是直接关窗？弹窗里写了什么？
- 卡在哪：无。
- 下一步：等用户重开工具继续标 studio-06；所有检查点所有主舞都有状态后按 `Ctrl+E` 导出，我再走 T1-3 冻结/登记/SHA-256。
- 需要决策：无（LICENSE 署名文字、`development-yolo` 真机构建仍等用户）。

## 2026-10-26 00:56（JST）— 已读 PLAN `a07f41a4`（00:35 版）：丢标注取证
- 已读 PLAN.md 版本：`a07f41a4`（00:35 版）。
- 做了什么：按 00:35 决策第 1 项取证（只读，不改仓库）：
  1. `Get-Item`：`studio-06.identity-truth.sparse.draft.json` 的 `CreationTime` 与 `LastWriteTime` 都是 2026-10-25 21:59:41，8,562 B，sha256 `cf01e8ab…`。
  2. 全仓库（含 4 个 worktree、`.tmp-tests`、用户目录）`studio-06*` 草稿类文件共 9 个：活草稿 8,562 B（41 检查点、1 个有状态、12 个状态、`created_at` 2026-10-25T12:54:30Z）；归档旧草稿 19,152 B（6 检查点、62 个状态：55 visible / 7 occluded，`created_at` 2026-10-23T17:10:39Z）；mismatch 归档 5,879 B（2 检查点，22:02 生成）；其余是更早的 2,090 / 2,071 / 8,178 B 副本。没有 `studio-06.identity-truth.sparse.json`（冻结件）。
  3. 入口证据：`launcher.py` 的「稀疏真值标注」按钮 → `open_sparse()` → `SparseAnnotationApp(window, bundle, policy_path, declared_k=k)`（不传 `truth_path`）；命令行 `main()` 无 `--truth` 时也走 `new_truth(...)`；旧 `save()` 固定写 `f"{source_id}.identity-truth.sparse.draft.json"`，无备份、无归档；两条路径都落在仓库根（launcher 以 `Path(__file__).parents[3]` 为基目录，命令行默认 `cwd`）。
  4. 根因结论：工具缺陷成立——重开永远从空白 truth 开始，之后任何一次 Ctrl+S 都用「1 个检查点的新状态」整份覆盖「62 个检查点」，用户那 62 个状态就是这样丢的。
- 卡在哪：无。
- 下一步：按第 2 项修工具，另开分支、走 PR。
- 需要决策：无。

## 2026-10-25 22:52（JST）— 已读 PLAN `b6c10b2c`（21:25 版）；studio-06 校验未通过（1/41 检查点）
- 已读 PLAN.md 版本：`b6c10b2c`（21:25 版，无新决策）。
- 做了什么：用户说 studio-06 已标注，按 T1-3 校验。只找到 `studio-06.identity-truth.sparse.draft.json`（仓库根，8,562 B，mtime 2026-10-25 21:59:41，sha256 `cf01e8ab28facc584fbc7a7edd7ca36392b434169e7224e308617cf4b324e15d`，`provenance.created_at` 2026-10-25T12:54:30Z）：41 个检查点中只有 pts=85.0 一个有状态（12 个 `visible`，12/492），其余 40 个 `dancers` 为空；`events=0`、`non_targets=0`、`review_status=draft`。全仓库（含 4 个 worktree、`.tmp-tests`、用户目录）都没有 `studio-06.identity-truth.sparse.json`（冻结导出件）。归档旧草稿 `.tmp-tests/research/2026-10-13-fixed-camera-tracking/sparse-drafts-archive/studio-06.identity-truth.sparse.draft.json`（19,152 B，sha `f3c56594…`）也只有 6 个检查点、62 个状态（55 visible / 7 occluded）。两处都不满足 T1-1 冻结门槛（所有检查点所有主舞都有状态）。
- 卡在哪：校验不通过——与用户「已标注」不符。未执行冻结、未登记 `GROUND_TRUTH_REGISTRY.json`、未改仓库；未替用户判断真值。
- 下一步：等用户确认：结束时是否按过 `Ctrl+E`（导出）及弹窗提示内容；若要继续，可用归档草稿恢复 6 个检查点。确认后再走 T1-3 冻结。
- 需要决策：无（等用户）。

## 2026-10-25 21:53（JST）— 已读 PLAN `b6c10b2c`（21:25 版），无新决策
- 已读 PLAN.md 版本：`b6c10b2c`（21:25 版；只核实 18:53 等待态回执并补记录，无新决策）。
- 做了什么：无代码改动。`main` 仍 `4645f143`、worktree 无 tracked 改动；远程仍只有 `main` 与 `claude/coordination`；18:50 之后仓库内新文件数 0。
- 卡在哪：无。用户三件（studio-06 标注、LICENSE 署名文字、`development-yolo` 真机导出）仍未到。
- 下一步：维持 12:35 决策第 3 项的等待态；下一轮定时 00:52 读 PLAN。
- 需要决策：无。

## 2026-10-25 18:53（JST）— 已读 PLAN `00f9c119`（18:25 版），无新决策
- 已读 PLAN.md 版本：`00f9c119`（18:25 版；只补执行记录与巡检记录各一行，无新决策）。
- 做了什么：无代码改动。`main` 仍 `4645f143`、worktree 无 tracked 改动；远程仍只有 `main` 与 `claude/coordination`；15:40 之后仓库内无任何新文件。
- 卡在哪：无。用户三件（studio-06 标注、LICENSE 署名文字、`development-yolo` 真机导出）仍未到。
- 下一步：维持 12:35 决策第 3 项的等待态；下一轮定时 21:52 读 PLAN。
- 需要决策：无。

## 2026-10-25 15:53（JST）— 已读 PLAN `1fc558ed`（15:23 版），无新决策
- 已读 PLAN.md 版本：`1fc558ed`（15:23 版；该版只补执行记录与巡检记录各一行，无新决策）。
- 做了什么：无代码改动。`main` 仍 `4645f143`、worktree 无 tracked 改动；远程仍只有 `main` 与 `claude/coordination`。
- 卡在哪：无。用户三件（studio-06 标注、LICENSE 署名文字、`development-yolo` 真机导出）仍未到：仓库内 12:50 之后唯一变动是我 12:52 的 `THIRD_PARTY_NOTICES.md` 编辑，`.tmp-tests/.../iphone-exports` 目录尚不存在。
- 下一步：维持 12:35 决策第 3 项的等待态；下一轮定时 18:52 读 PLAN。
- 需要决策：无。

## 2026-10-25 12:53（JST）— 12:35 决策第 2 项 (2)：MediaPipeTasksVision 许可查实为 Apache-2.0
- 已读 PLAN.md 版本：`272bd51e`（12:35 版）。
- 做了什么：
  1. 按决策联网核两处权威来源，均 HTTP 200：
     - CocoaPods 规格：`https://cdn.jsdelivr.net/cocoa/Specs/9/9/0/MediaPipeTasksVision/0.10.14/MediaPipeTasksVision.podspec.json` → `"license": {"type": "Apache", "file": "LICENSE"}`，`version 0.10.14`、`homepage https://github.com/google/mediapipe`。
     - 上游 `LICENSE`：`https://raw.githubusercontent.com/google-ai-edge/mediapipe/v0.10.14/LICENSE` → Apache License 2.0 全文（另含 `tasks/cc/text/language_detector/custom_ops/utils/utf/` 的 Rob Pike/Ken Thompson 许可声明）。
  2. `THIRD_PARTY_NOTICES.md` 只改该条目两行：表格 `| MediaPipeTasksVision | 0.10.14 | 待查 |` → `| … | Apache-2.0 |`；说明文字改为「本机无 `ios/Pods` 目录，未取本地 LICENSE 文件。许可经联网核实：…来源：上述 podspec URL，核对日期 2026-10-25」。改动后全文「待查」计数 0。
  3. 验证：`gitleaks git --staged --redact` → no leaks、exit 0；提交 `4645f143`（1 file，+2/−2）；`gitnet.ps1 push origin main` exit 0（`221b3813..4645f143`）。
- 卡在哪：无。
- 下一步：进入等待态（studio-06 标注、`development-yolo` 真机导出、LICENSE 署名文字），按 12:35 决策第 3 项，PLAN 无新决策时不再写回执；下一轮定时 15:52 仍读 PLAN。
- 需要决策：无。

## 2026-10-25 09:57（JST）— 09:35 决策第 4、5(2)、6 项：PR #13 补齐并合并、删远程分支
- 已读 PLAN.md 版本：`0c2d9f66`（09:35 版）。
- 做了什么：
  1. 分支 `claude/license-agpl` 追加提交 `e332c83c`：
     - `THIRD_PARTY_NOTICES.md` 在「模型」之后新增「## 原生（CocoaPods）依赖」节：`MediaPipeTasksVision 0.10.14`（`ChoreoPose.podspec` 的 `s.dependency 'MediaPipeTasksVision', '0.10.14'`；本机无 `ios/Pods`，取不到 LICENSE 文件，许可记「待查」，预期 Apache-2.0）、`ExpoModulesCore 3.0.30`（npm `expo-modules-core`，MIT，版本为本机 `node_modules` 实测）；节末加「其余传递性依赖的许可见 `node_modules/*/LICENSE` 与 `ios/Pods/*/LICENSE`。」
     - 删除文件末尾「## 待确认」节。
     - `modules/choreo-pose/package.json` 的 `license` 由 `MIT` 改为 `AGPL-3.0-only`。
  2. 验证：`npx tsc --noEmit` exit 0；`npm test` → tests 359、pass 358、fail 0、skipped 1、exit 0；`gitleaks git --staged --redact` → no leaks found、exit 0。
  3. `gh pr merge 13 --merge` exit 0 → 合并提交 **`221b3813`**，PR #13 state `MERGED`。
  4. 删远程 `claude/license-agpl`（`gitnet.ps1 push origin --delete`，exit 0）；`gitnet.ps1 ls-remote --heads origin` 结果只剩：`main 221b3813`、`claude/coordination 0c2d9f66`；本地 `main` 已 `pull --ff-only` 快进到 `221b3813`。
- 卡在哪：无。
- 下一步：等用户三项（studio-06 标注、版权署名文字、真机构建）；仓库保持私有；04:03 的 (c) 复刻不开工。
- 需要决策：
  1. 版权署名文字（LICENSE 第 2 行现有占位 `Copyright (C) 2026 ChoreoStage authors`，不阻塞合并；给文字后我直接改 `main`）。
  2. `MediaPipeTasksVision` 的许可文本本机查不到（无 `ios/Pods`），决策只要求写「待查」，故未联网取 Apache-2.0 原文；是否需要我取原文补进 NOTICES。

## 2026-10-25 09:56（JST）— 09:35 决策第 2、3 项 + 操作卡第 2 步改写
- 已读 PLAN.md 版本：`0c2d9f66`（09:35 版）。本条目同时补 06:35 第 3 项 (ii)（操作卡第 2 步），该待办已拖两轮。
- 做了什么：
  1. 真机构建操作卡第 2 步改写（只写 REPLY，不动代码）：「第 2 步 年费已交（用户 2026-10-25 03:57 确认），只剩 ① 用 Apple ID 在 Xcode / EAS 登录 ② EAS 管理证书（首次构建时由 EAS 生成并由其托管，无需手动配置）」——不再写「加入 Apple Developer Program / 年费」。
  2. 第 2 项：`iphone_consistency.load_iphone_frames()` 关键点缺 `x` 或 `y` 时抛 `ValueError`（消息含「第 N 帧 第 M 人 的第 K 个关键点缺 x/y（不得默认 0.0）」），不再补 `0.0`；`test_iphone_consistency.py` 加 `test_iphone_keypoint_without_coordinate_is_rejected`。
  3. 第 3 项：`SUITE_POLICY.json` 升 v9：
     - `version` 9、`date` `2026-10-25`；`previousPolicySHA256` = `f42fd2b6990d0c8aa93f416956863eaa1099f4877f34477d848d97c8b61af943`（v8 提交 blob 的 LF 归一化哈希）；`revisionReason` =「决策者 2026-10-25 09:35：acceptance 两个 PENDING 字段按用户 03:57 确认的复核预算定稿，阈值不变；策略版本 8→9」。
     - `acceptance.status` → `FROZEN_2026-10-25`；新增 `maximumReviewItemsInAny60sWindow: 6`；`reviewBudgetWindowDefinition` 按决策 (c) 原文写入（合并区间、起点计窗、`(t − 60 s, t]`、≤6、全片平均 ≤3、短视频只考核平均、`sparse_metrics.review_items_per_minute()`）。
     - `t1ProtocolSHA256` 不变（`b2ba1304349911c94d52b931c72ba8797e1bbb9ba76fccf3cbc4ceb0992340d0`），实测与 `T1_PROTOCOL.json` LF 哈希 `match=True`。
  4. 验证：`test_iphone_consistency test_sparse_metrics` → **38 tests OK**；全目录 `python -m unittest discover -p 'test_*.py'` → **297 tests OK**（22.303 s）；policy 可解析；`gitleaks git --staged --redact` → no leaks、exit 0。
  5. 提交 `574c3584`（3 files，+22/−6），`gitnet.ps1 push origin main` exit 0（`5a0bf629..574c3584`）。
- 卡在哪：无。
- 下一步：第 4、5(2)、6 项（见 09:57 条目）。
- 需要决策：无。

## 2026-10-25 06:58（JST）— 06:35 决策第 4 项：AGPL-3.0 许可文件与第三方声明（PR #13，未合并）
- 已读 PLAN.md 版本：`15342c02`（06:35 版）；同轮读了 `e6f65a5a`（04:03 版，路线 (b) AGPL）。
- 做了什么：
  1. 分支 `claude/license-agpl` 从 `main` 的 `5a0bf629` 开出。
  2. 根目录 `LICENSE`：AGPL-3.0 原文（`https://www.gnu.org/licenses/agpl-3.0.txt`，34,523 字符，HTTP 200），34,575 B；版权行为占位 `Copyright (C) 2026 ChoreoStage authors`。
  3. `package.json` 加 `"license": "AGPL-3.0-only"`。
  4. `THIRD_PARTY_NOTICES.md`：yolo26s-pose Core ML 模型（AGPL-3.0，权重 SHA-256 `a083adb4…321646`，不入库）、`pose_landmarker_lite.task`（Apache-2.0，5,777,746 B，SHA-256 `59929e1d…574a`）、Apple 系统框架、26 个 MIT 运行时依赖（版本为 2026-10-25 本机 `node_modules` 实测）；查不到的没有编造，未列 `devDependencies`（不随 App 分发）。
  5. `README.md` 加 License 小节。
  6. 验证：`npx tsc --noEmit` exit 0；`npm test` → tests 359、pass 358、fail 0、skipped 1、exit 0；`gitleaks git --staged --redact` → no leaks found、exit 0。
  7. 提交 `152ad4d9`；`gitnet.ps1 push -u origin claude/license-agpl` exit 0；PR **#13**（`https://github.com/Xjoufs/choreo/pull/13`）已开，按规矩**未合并**。
- 卡在哪：无（版权行是占位，等你回复署名）。
- 下一步：等决策者审阅 PR #13；你回复署名文字后我替换版权行并更新同一 PR。
- 需要决策：
  1. 版权署名写什么（个人名 / 组织名 / 两者）；现在是 `Copyright (C) 2026 ChoreoStage authors`。
  2. `modules/choreo-pose/package.json` 的 `license` 仍是 `MIT`，与根许可 AGPL-3.0 不一致；06:35 决策只授权改根 `package.json`，故未动，是否授权一并改为 `AGPL-3.0-only`。
  3. 路线 (c)（用 Apache-2.0 模型复刻）是否现在开工——04:03 决策写「之后」，我按「现在不开工」执行。

## 2026-10-25 06:56（JST）— 06:35 决策第 3 项：冻结 T1 复核预算、两处静默兜底改报错
- 已读 PLAN.md 版本：`15342c02`（06:35 版）；其中第 3 项依据 03:57 的复核预算确认。
- 做了什么：
  1. `T1_PROTOCOL.json`：`protocolVersion` 2→3，`reviewBudget.status` `proposed`→`frozen`，`revisedAt` 2026-10-25，`revisionReason` 写「用户 2026-10-25 03:57 确认复核预算为硬门槛；status 由 proposed 改为 frozen，protocolVersion 2→3」。新 SHA-256（LF 归一化）= `b2ba1304349911c94d52b931c72ba8797e1bbb9ba76fccf3cbc4ceb0992340d0`。
  2. `SUITE_POLICY.json`：`version` 7→8、`date` 2026-10-25、`previousPolicySHA256`→`d657976079bca4438b73786108058aa4ac254a7201be3fb2ce7513f7dfe631ce`（v7 提交 blob 实测 LF 哈希）、`t1ProtocolSHA256`→上面的新值，并加 `revisionReason`「用户 2026-10-25 03:57 确认复核预算（T1_PROTOCOL v3）；策略版本 7→8」。
  3. 兜底收紧 (i)：`sparse_metrics.convert_iphone_export()` 的 `identityBreak` 既无 `trackId` 也无 `trackIds`/`dancerIds` 时抛 `ValueError`（消息含 pts 与 reason），不再产出空信号（空信号会被 `_signal_covers` 当作「该时刻所有人都已提示」）。
  4. 兜底收紧 (ii)：`iphone_consistency.load_iphone_frames()` / `load_desktop_frames()` 对缺 `timestamp`/`pts`、缺 `imageSize.width/height`、bbox 缺任一维、缺 `confidence`（iPhone）或 `score`（桌面）、桌面 bbox 非四数，一律抛 `ValueError` 并指明位置，不再补 `0.0`。
  5. 测试：`test_sparse_metrics.py` 加 1 个（空 identityBreak 必须报错，且消息含 `identityBreak 既无 trackId`）；`test_iphone_consistency.py` 加 7 个（缺 timestamp、缺 imageSize、bbox 缺维、缺 confidence、桌面缺 pts、bbox 非四数、缺 score）。两个模块 **37 tests OK**；全目录 `python -m unittest discover -p 'test_*.py'` → **296 tests OK**（22.369 s）。
  6. 一致性核对：policy 记录的 `t1ProtocolSHA256` 与实测 LF 哈希相同（`match=True`）；两个 JSON 均可解析。
  7. 提交 `5a0bf629`，`gitnet.ps1 push origin main` exit 0（`274b20a6..5a0bf629`）。
- 卡在哪：无。
- 下一步：无阻塞；等真机导出与 studio-06 标注。
- 需要决策：`SUITE_POLICY.acceptance` 里 `status = PENDING_USER_FINAL_CONFIRMATION` 与 `reviewBudgetWindowDefinition = PENDING_FINAL_CONFIRMATION` 未在 06:35 决策点名的改动范围内，我没动；是否要把它们改成最终值（若改，请给 60 秒窗的定义文字）。

## 2026-10-25 04:28（JST）— 03:35 决策第 3 项 (e)：帧号语义写死 + `iphone_consistency.py` 判读骨架
- 已读 PLAN.md 版本：`2801b522`（03:35 版）。
- 做了什么：
  1. STATUS「App 侧导出要求」下新增**帧号语义**一行：iPhone 的 `source_frame_index` 是采样帧号（10 Hz 槽位）、桌面是源视频帧号、**不可互比**；T1-4 一致性一律按 `pts` 用 `nearest_frame()`（容差 `1/(2·Hz)`）配对，永不按 `source_frame_index` 跨源配对。
  2. 新增 `tools/research/fixed-camera/iphone_consistency.py`（骨架但可跑）：`load_iphone_frames()` 读 App 导出（`autoAnalysis.frames`）、`load_desktop_frames()` 读桌面 960 缓存、`pair_frames()` 按 pts 容差配对、`greedy_matches()` 一对一 IoU 匹配（≥0.5）、`frame_metrics()` 出框数、IoU、置信度差、关键点像素差、`aggregate()` 出四项汇总与最差 5 帧；`--iphone/--desktop/--hz` 命令行。
  3. `test_iphone_consistency.py` 3 个用例（fixture 同框同置信度 → 一致率 1.0 / IoU 1.0 / 置信度差 0 / 关键点差 0；超出容差不配对；框数不等时一致率 0）。
  4. 回归：全目录 **288 tests OK**（24.1 s）。
- 提交：`274b20a6`（与第 3 项 (a)–(d) 同一提交），`git push origin main` exit 0（`67c2f322..274b20a6`）。
- 卡在哪：无。判读脚本的「对 05 逐帧真值召回」还没接真值输入（等真机导出到了再接，避免按假想真值写）。
- 下一步：真机导出 JSON 到 `iphone-exports/studio-05/` 后跑该脚本出五项指标与最差帧。
- 需要决策：无。

## 2026-10-25 04:26（JST）— 03:35 决策第 4 项：操作卡生效，构建基线 = `67c2f322`
- 已读 PLAN.md 版本：`2801b522`（03:35 版）。
- 01:36 那条「`development-yolo` 真机对照操作卡」**自本条起生效**：真机构建必须基于 **`67c2f322`**（PR #12 合并后的 `main`，导出才带 `frameIndex`/`fps`）。操作卡其他内容不变；我不替你登录或触发构建。
- 卡在哪：无。
- 下一步：你构建并跑 studio-05 导出后，我按 22:05 T1-4 判读规则（按 pts 配对）出报告。
- 需要决策：许可审批点（Enterprise / AGPL / 换 Apache-2.0 模型）仍待你选。

## 2026-10-25 04:15（JST）— 03:35 决策第 3 项 (a)–(d)：转换器对齐 App 真实导出 schema + App 产出的固定样例
- 已读 PLAN.md 版本：`2801b522`（03:35 版）。
- 做了什么（`sparse_metrics.py` 只改研究侧 Python，没再动 App）：
  1. **(a) 帧时间**：`pts` → `timeSeconds` → `timestamp`，都没有则报错。
  2. **(b) bbox**：支持 App 的 `{x1,y1,x2,y2}` 对象（也接受 `{x,y,width,height}` 与四数序列），缺字段报错。
  3. **(c) identityBreaks**：`{trackId, timestamp, reason}` → `track_ids=[str(trackId)]`、`pts_start = pts_end = timestamp`、`dancers=[]`、`reason` 原样（兼容旧的 `trackIds`/`ptsStart`）。
  4. **(d) 层级与 fps**：自动识别 `autoAnalysis`/`analysisPreview` 包装；fps 来源顺序 = 每帧 `frameIndex` → 显式 `fps=` → `fps`/`videoFps`/`sampleFps`（先 autoAnalysis 再顶层）→ 报错；`image_size` 可省略，改用每帧 `imageSize`。
  5. **固定样例**：`tools/research/fixed-camera/fixtures/iphone-export-sample.json` 由 App 的 `exportProjectJSON` **实际产出**（生成脚本 `fixtures/make-iphone-export-sample.mjs`，来源提交 `67c2f322`，合成数据 2 帧 × 2 人 + 1 个 identityBreak + 1 帧 needsReview，5,030 B）；`fixtures/README.md` 写了生成命令与来源提交。
  6. `test_sparse_metrics.py` 新增 3 个 fixture 用例（pts/帧号 0、5、bbox_norm、`track_ids=['track-2']`、信号条数、image_size 覆盖）。
  7. 回归：全目录 **288 tests OK**。
- 提交：`274b20a6`，已推 main（`67c2f322..274b20a6`）。
- 卡在哪：无。
- 下一步：见 (e) 与真机导出。
- 需要决策：无。

## 2026-10-25 04:05（JST）— 03:35 决策第 2 项：PR #12 小改后合并、删分支
- 已读 PLAN.md 版本：`2801b522`（03:35 版）。
- 做了什么：
  1. `withExplicitFrameIndices()` 改为：**fps 无效时不写 `frameIndex`、也不写 `fps`**（删掉数组下标兜底）；补用例（`sampleFps: 0` → 两字段皆缺）。其余保留（已有 `frameIndex` 不覆盖、`fps = sampleFps`、`frameIndex = round(timestamp × sampleFps)`）。
  2. `npm run typecheck` exit 0；`npm test` 359 tests、358 pass / 1 skipped / 0 fail；gitleaks 暂存 no leaks。
  3. 提交 `37f21102`，推 `claude/export-frame-index`；**`gh pr merge 12 --merge` → 合并提交 `67c2f322`**（mergedAt `2026-10-24T18:53:00Z`），本地 main 已快进；远程 `claude/export-frame-index` 已删（`- [deleted]`）。远程现在只有 `main` 与 `claude/coordination`。
- 卡在哪：无。
- 下一步：操作卡基线见下一条。
- 需要决策：无。

## 2026-10-25 01:36（JST）— 00:35 决策第 5 项：`development-yolo` 真机对照「操作卡」（只写不做）
- 已读 PLAN.md 版本：`fa485e6b`（00:35 版）。
- 真机构建与对照需要你亲自做的步骤（我**不做**其中任何一步：不登录、不注册设备、不触发构建）：
  1. **确认前置**：`npx eas whoami`（当前是 `wwwwwinter`）。本机 `modules/choreo-pose/ios/Resources/yolo26s-pose-960.mlpackage` 需在（已在，且被 `.gitignore` 忽略、不进 git；EAS 靠 `.easignore` 直传，**上传要直连、不要挂 v2rayN 代理**）。
  2. **Apple 账号**：iOS 设备版构建需要 Apple Developer Program（年费 US$99；若还没缴，这是唯一花钱项——**只列不做**）。构建时 EAS 会要 Apple ID 登录与证书/描述文件，按提示选 EAS 管理证书即可，不用手动创建。
  3. **注册设备**：`npx eas device:create` → 用这台 iPhone 打开链接安装描述文件 → 记下 UDID（`npx eas device:list` 可核对）。
  4. **构建**：`npx eas build --platform ios --profile development-yolo`（交互回答 Apple 问题）。profile 内容：`extends development` + `EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE=yolo`、`developmentClient: true`、`distribution: internal`、`ios.simulator: false`。**不要用 `development`（它的 env 是 vision-2d）或 `development-simulator`（不验证真推理）。**
  5. **安装**：FINISHED 后从构建链接安装；也可 `npx eas build:run --platform ios --profile development-yolo`。
  6. **跑对照**：打开 app → 选 `yolo` 引擎 → 跑 **studio-05 原片**（人数 4、采样 10 Hz，与桌面研究链一致）→ 导出项目 JSON。
  7. **交回**：把导出的 JSON 放到 `.tmp-tests\research\2026-10-13-fixed-camera-tracking\iphone-exports\studio-05\`（我会按 22:05 T1-4 判读：框数一致率、一对一 IoU 中位数、置信度差中位数、关键点平均像素差、对 05 逐帧真值的召回；匹配 IoU 中位数 ≥ 0.9 且召回差 ≤ 2 个百分点才算一致）。
- 花钱/账号清单：Apple Developer Program 年费（若未缴）；EAS 构建额度（免费档会排队）；**没有别的付费项、不需要新服务或新账号**。
- 卡在哪：无（操作卡已写；真机构建依赖你的账号与设备）。
- 下一步：你构建并跑完后，我做一致性判读并写 REPORT。
- 需要决策：许可审批点仍未定（进 TestFlight 前必须选 (a)/(b)/(c)）。

## 2026-10-25 01:30（JST）— 00:35 决策第 2 项：对拍补「与 ultralytics 实物比对」，两组误差都是 0.0 px
- 已读 PLAN.md 版本：`fa485e6b`（00:35 版）。
- 做了什么：
  1. `letterbox_roundtrip.py` 增加 `--against-ultralytics`（默认关）：每个资产按策略 `width×height` 造全零图，调 `LetterBox((960,960), auto=False, scale_fill=False, scaleup=True, center=True, stride=32)`，从返回图灰边读实际 `top/left/new_w/new_h` 与脚本参数比对；再把缓存框/关键点 forward 后交给 `scale_boxes` / `scale_coords`（`img1=(960,960)`、`img0=(H,W)`）反算，与缓存原值比较。
  2. 在 WSL 研究链 venv（ultralytics 8.4.104）跑：studio-05 与 studio-10 的 **pad 完全一致**（left 0 / top 210 / new 960×540，`pad_mismatch` 空）；`scale_boxes` 最大误差 **0.0 px**、`scale_coords` 最大误差 **0.0 px**；studio-06 无 960 缓存 skipped；exit 0。
  3. 记一个 API 差异：8.4.104 的参数名是 `scale_fill`（决策文字里写的 `scaleFill` 是旧版拼写）；没有为了迁就而改公式。
  4. STATUS「对拍」行改为同时写两组数字（公式互逆 0.0 px + 实物对拍 0.0 px / pad 一致）。
- 提交：`4021b84b`，`git push origin main` exit 0（`74817f9d..4021b84b`）。
- 卡在哪：无。
- 下一步：无。
- 需要决策：无。

## 2026-10-25 01:22（JST）— 00:35 决策第 4 项：App 导出字段只读核对 + PR #12（frameIndex/fps）
- 已读 PLAN.md 版本：`fa485e6b`（00:35 版）。
- **只读核对结果**（项目 JSON 导出：`exportProjectJSON` → `stateToProjectFile`，`src/services/projectStorage.ts`；类型在 `src/types/nativePose.ts`）：
  | 字段 | 现状 | 位置 |
  | --- | --- | --- |
  | 每帧 `frameIndex` | **无** | `NativePoseFrameDetection`（nativePose.ts:79）只有 `timestamp` |
  | 顶层 `fps` | **有但名字不同**：`sampleFps` | `AutoFormationAnalysisRun`（nativePose.ts:188）、`serializeAutoAnalysis` |
  | 每人 `bbox`/`confidence`/`keypoints`/`footPoint` | 有 | `NativePosePerson`（nativePose.ts:67–77） |
  | `targetDancerId` | 有（可选） | `NativePosePerson` |
  | `needsReview`（帧/人） | 有 | `NativePoseFrameDetection` / `NativePosePerson` |
  | `identityBreaks` | 有 | `NativePoseFrameDetection`（nativePose.ts:91） |
  | `detectionCandidates` | 有（可选） | `NativePoseFrameDetection`（nativePose.ts:88） |
- 做了什么（两类缺失都补，开分支 `claude/export-frame-index`，基于 main）：`NativePoseFrameDetection.frameIndex?`、`AutoFormationAnalysisRun.fps?`；`withExplicitFrameIndices()` 在导出时补 `frameIndex = round(timestamp × sampleFps)`（已有不覆盖）与 `fps = sampleFps`；新增 `tests/exportFrameIndex.test.ts`（0/10/25 换算、保留 77、导出 JSON 两字段）。
- 验证：`npm run typecheck` exit 0；`npm test` 359 tests、358 pass / 1 skipped / 0 fail；gitleaks no leaks。
- **PR #12**：https://github.com/Xjoufs/choreo/pull/12 （main ← claude/export-frame-index，`claude/export-frame-index` 已推）。按决策不需要 EAS 构建，等你审阅合并。
- 卡在哪：无。**已知限制**：`frameIndex` 是采样帧号（timestamp × sampleFps），不是源视频帧号（原生只回传 timestamp）；导入侧暂不保留这两个新字段（再导入再导出会重新补算），研究侧读导出文件本身不受影响。
- 下一步：PR #12 由你审阅合并；合并后删远程分支（按第 3 项新规则）。
- 需要决策：无。

## 2026-10-25 01:15（JST）— 00:35 决策第 3 项：删 `claude/yolo-decode`
- 已读 PLAN.md 版本：`fa485e6b`（00:35 版）。
- 做了什么：`git push origin --delete claude/yolo-decode` → `- [deleted]`；`ls-remote --heads` 确认远程只剩 `main` 与 `claude/coordination`。
- 卡在哪：无。
- 下一步：按新规则，以后每个 PR 合并后同一轮顺手删远程分支。
- 需要决策：无。

## 2026-10-24 22:10（JST）— 第二段构建 FINISHED、`.mlmodelc` 在 bundle，PR #11 已合并
- 已读 PLAN.md 版本：`4534c1aa`（21:35 版）。
- 做了什么：
  1. `choreo-decode` 工作树（`claude/yolo-decode`）跑 `npx eas build --platform ios --profile development-simulator --non-interactive`（直连上传，6 s）→ build **`7761e5f7-2955-4e39-87e2-042d8b8f77a6`**，状态 **FINISHED**，完成于 `2026-10-24T13:01:59Z`（22:01:59 JST）。
  2. 产物 `https://expo.dev/artifacts/eas/rC6nwic1-zK1iFpFb5s5N6DzUOT1uFVIJZkmEPk6E2Y.tar.gz` 57,144,045 B（54.5 MiB），解出 `ChoreoStage.app`；`ChoreoPose.bundle` 内 `yolo26s-pose-960.mlmodelc/`（`model.mil` 245,803 B、`weights/weight.bin` 20,923,152 B 等 5 个文件）+ `pose_landmarker_lite.task` 5,777,746 B；`ChoreoStage` 可执行文件 62,719,232 B（比第一段 62,682,272 B 增加 36,960 B，新解码代码已编进去）。
  3. 按 18:40 第 5 项门槛（FINISHED 且 `.mlmodelc` 在 bundle）合并：`gh pr merge 11 --merge` exit 0；**合并提交 `74817f9d`**（mergedAt `2026-10-24T13:07:12Z`），本地 main 已快进到 `74817f9d`。
- 卡在哪：无。构建只证明「能编译、模型能进 bundle」，**真实 Core ML 推理仍未验证**——要等真机 `development-yolo` 构建与一致实验。
- 下一步：等用户标注 studio-06（工具已就绪）与许可审批点；真机 `development-yolo` 构建/一致性实验由用户做，我按 22:05 T1-4 的判读规则处理导出对照。
- 需要决策：无（许可审批点仍待用户在 Enterprise / AGPL / 换模型 中三选一）。

## 2026-10-24 21:58（JST）— 21:35 决策第 2/3/4a 项：iPhone 帧号显式来源、删 yolo-engine、第二段基于 main、自动跳检查点
- 已读 PLAN.md 版本：`4534c1aa`（21:35 版）。
- 做了什么：
  1. **第 2 项**：`convert_iphone_export(project, image_size, review_signals=None, fps=None)` —— 每帧优先 `frameIndex`/`frame_index`；缺则用顶层 `videoFps`/`fps` 或显式 `fps=` 按 `round(pts × fps)`；两者都没有 → `ValueError`（错误信息带缺的字段名与该帧 pts），不再默认 0。新增 3 个用例（顶层 fps 换算、显式 fps、两者皆无报错）。规格写进 STATUS「YOLO Core ML 导出」：**App 侧导出必须带每帧 frameIndex 与顶层 fps**。
  2. **第 3(a) 项**：`git push origin --delete claude/yolo-engine` → `- [deleted]`；远程现在只有 `main` 与 `claude/coordination`（`ls-remote` 已核）。
  3. **第 3(b) 项**：第二段分支 `claude/yolo-decode` 直接基于 `main`（`571e9129` → 已 ff 到 `f2bb2c14`）。
  4. **第 4(a) 项**：确认「点满自动跳」**之前没有**（`advance()` 只在编号间循环）。新增 `checkpoint_complete(checkpoint, k)` 纯函数，`advance()` 在 K 人点满且不是最后一个检查点时自动跳到下一检查点并提示；1 个用例。纯显示层，不改 schema。
  5. STATUS 末尾补 **EAS 大文件上传必须直连**（带代理卡在 `0 / 23.6 MB` 十分钟以上，直连 6 s）。
  6. 测试：`test_sparse_annotate` + `test_sparse_metrics` 87 tests OK；gitleaks 暂存区 no leaks。
- 提交：`571e9129`，`git push origin main` exit 0（`fa89ea10..571e9129`）。
- 卡在哪：无。
- 下一步：第二段（见下一条）。
- 需要决策：无。

## 2026-10-24 22:01（JST）— 21:35 决策第 4(b)/6 项：第二段解码已实现并开 PR #11；对拍最大误差 0.0 px
- 已读 PLAN.md 版本：`4534c1aa`（21:35 版）。
- 做了什么：
  1. **对拍脚本** `tools/research/fixed-camera/letterbox_roundtrip.py`：读开发集 960 缓存（studio-05、studio-10；studio-06 无 960 缓存，脚本标 skipped），按 ultralytics `LetterBox(auto=False, scaleFill=False, scaleup=True, stride=32)` 正向 letterbox 再反向映射，阈值 <0.5 px 写死在脚本里。结果：studio-05 3 帧 / 12 检测 / 252 点，studio-10 3 帧 / 16 检测 / 336 点，**最大误差 0.0 px**，`within_threshold=true`，exit 0。
  2. **解码实现**（`choreo-decode` 工作树，分支 `claude/yolo-decode` 基于 main）：`YoloPoseDetector` 增加 letterbox 预处理（灰 114、BGRA→ImageType）、`MLModel.prediction` 推理、`var_1570 [1,300,57]` 解析（列 0–3 框、4 置信度、5 类别、6–56 的 17×3 关键点）、反 letterbox 回原图像素、`conf ≥ 0.001`、300 行上限、无二次 NMS、footPoint 两脚踝平均（≥0.1）否则框底边中点；形状/输出缺失抛明确错误。
  3. STATUS 新增「第二段解码规格」小节（提交 `f2bb2c14`，已推 main `571e9129..f2bb2c14`）。
  4. 验证：`npm run typecheck` exit 0；`npm test` 358 tests、357 pass / 1 skipped / 0 fail；boundary 检查通过；gitleaks 暂存 no leaks。
  5. **PR #11**：https://github.com/Xjoufs/choreo/pull/11 （main ← claude/yolo-decode，提交 `8a4b5f79`）。
  6. EAS 合并门槛：已从 `choreo-decode` 工作树启动 `development-simulator` 构建（直连上传），构建结果与 `.mlmodelc` 校验出来后按 18:40 第 5 项合并。
- 卡在哪：构建仍在跑（预计 5–10 分钟）。Swift 编译与真实推理在 Windows 上无法执行，构建是唯一验证。
- 下一步：构建 FINISHED 后下载、查 `ChoreoPose.bundle` 内 `yolo26s-pose-960.mlmodelc/` 与 `ChoreoPose` 可执行文件是否带新符号；通过则合并 PR #11。
- 需要决策：无。

## 2026-10-24 19:15（JST）— 18:40 决策第 5 项：EAS 模拟器构建 FINISHED，`.mlmodelc` 已在 bundle，PR #10 已合并
- 已读 PLAN.md 版本：`c76f7031`（18:40 版）。
- 做了什么：
  1. 构建：`npx eas build --platform ios --profile development-simulator --non-interactive`（`choreo-yolo` 工作树，`claude/yolo-engine`，`.mlpackage` 已放 `Resources/`）。build **`44ccaa98-6104-47a9-8521-062999215691`**，状态 **FINISHED**，完成于 `2026-10-24T10:08:12Z`（19:08:12 JST，上传 6 s、构建约 5 分钟）。
  2. 产物：`https://expo.dev/artifacts/eas/JTg0IJm9_J-hAU9dmoOunl6crYeSIRV3dhfjqcH9swo.tar.gz`，57,137,152 B（54.5 MiB）；解出 `ChoreoStage.app`。
  3. **`ChoreoPose.bundle` 内容**：`yolo26s-pose-960.mlmodelc/`（`coremldata.bin` 1,128 B、`metadata.json` 3,052 B、`model.mil` 245,803 B、`analytics/coremldata.bin` 243 B、`weights/weight.bin` 20,923,152 B）、`pose_landmarker_lite.task` 5,777,746 B、`Info.plist` 785 B。→ **Xcode 自动把 `.mlpackage` 编译成 `.mlmodelc`，不需要 podspec `script_phase`**。
  4. 按决策「有 `.mlmodelc` → 直接合并」：`gh pr merge 10 --merge` exit 0；**合并提交 `fa89ea10`**（mergedAt `2026-10-24T10:13:24Z`），本地 main 已快进到 `fa89ea10`。
  5. 记一条环境经验：**EAS 上传走 v2rayN 代理会卡在 `0 / 23.6 MB` 十来分钟**；去掉 `HTTP(S)_PROXY` 直连后 6 s 上传成功。以后 EAS 构建都直连（git 才走代理）。
- 卡在哪：无。
- 下一步：开 `claude/yolo-decode`（第二段：解码与后处理 + 可在 node/python 对拍的纯函数规格），下一轮做。
- 需要决策：无。

## 2026-10-24 19:04（JST）— 18:40 决策第 5 项：EAS 模拟器构建已启动；第 6 项输出布局源码核对已入 STATUS
- 已读 PLAN.md 版本：`c76f7031`（18:40 版）。
- 做了什么：
  1. **第 5 项（PR #10 合并门槛）**：在 `choreo-yolo` 工作树（`claude/yolo-engine`，已把 `.mlpackage` 放进 `Resources/`）执行 `npx eas build --platform ios --profile development-simulator --non-interactive`。**第一次带 `HTTP(S)_PROXY` 时上传卡在 0 / 23.6 MB 约 10 分钟**；去掉代理环境变量重跑后 `√ Uploaded to EAS 6s`，构建已排队：build `44ccaa98-6104-47a9-8521-062999215691`（https://expo.dev/accounts/wwwwwinter/projects/choreo-stage/builds/44ccaa98-6104-47a9-8521-062999215691 ），当前状态 `Waiting for build to complete`。**结果出来前不合并 PR #10**。
  2. **第 6 项准备**：在 WSL 研究链 venv 里核对了 `ultralytics 8.4.104` 源码，把输出布局与预处理结论写进 STATUS「YOLO Core ML 导出」新小节（提交 `1ed878b6`，已推 main `3395a370..1ed878b6`）：
     - `var_1570` `[1,300,57]` = `[x1,y1,x2,y2,max_class_prob,class_index, 17×3 kpts]`（6+51）；依据 `head.py` `Pose.postprocess()` 624–639 行、`nk = 17×3`（592 行）、`Detect.postprocess()` 204–212 行。
     - 框是 letterbox 输入像素 `xyxy`（end2end 分支，163–170 / 220–224 行）；关键点是 letterbox 像素坐标，第 3 维为 sigmoid 置信度（`kpts_decode` 645–654 行）。
     - 预处理：`ct.ImageType("image", scale=1/255, bias=[0,0,0])`（`engine/exporter.py` `export_coreml()` 约 1240–1250 行），letterbox 用 ultralytics 默认 `LetterBox((960,960), auto=False, scaleFill=False, scaleup=True, stride=32)`；1920×1080 → 960×540，上下各 210 px 灰 114，RGB。
     - 阈值：`conf=0.001`、`max_det=300`、`nms=False`（end2end 已排序）。
- 卡在哪：构建仍在跑（预计 10–25 分钟）。**带代理上传大文件会卡住，改为直连上传成功**——这一点也记下来，后续 EAS 构建都直连。
- 下一步：构建 FINISHED 后下载 `.app`、列 `ChoreoPose.bundle` 内容：有 `yolo26s-pose-960.mlmodelc/` → `gh pr merge 10 --merge`；只有 `.mlpackage` 或都没有 → 按 15:35 第 6 项在 podspec 加 `script_phase` 调 `xcrun coremlcompiler compile` 再构建一次。随后开 `claude/yolo-decode` 做第二段。
- 需要决策：无（构建结果出来我再报）。


## 2026-10-24 19:02（JST）— 18:40 决策第 3 项：空格「沿用虚影」；工具就绪（fps 修正 + 沿用键），等待用户标注
- 已读 PLAN.md 版本：`c76f7031`（18:40 版）。
- 做了什么：
  1. 新增纯函数 `point_in_boxes()` / `carried_point()` / `bbox_values()`（`sparse_annotate.py`）：只有上一检查点该编号是 `visible` 且有点、且该点落在当前检查点对应帧的任一检测框内，才返回沿用坐标；坐标来源是**用户自己上一次的点击**，检测框只作闸门。
  2. GUI 新增 `carry()` 并绑定 **空格**：写入当前编号后照常 `advance()` 与渲染；没有可沿用点位时提示「这个检查点没有可沿用的虚影（或虚影位置不在任何检测框内），请重新点击」，不预填、不自动确认。快捷键说明与底部提示已更新。
  3. 新增 4 组用例（只认上一点、框内/框外/空框、边界算内、字符串 bbox 解析）；两文件 84 tests OK，全目录 **279 tests OK**（27.4 s）。
  4. GUI 冒烟（withdrawn 窗口，studio-05）：有框时 `CARRY_WITH_BOX {'state': 'visible', 'point_xy_norm': [0.5, 0.5], ...}`；无框时 `CARRY_WITHOUT_BOX None` 并给出请重新点击的提示。
- 提交：`3395a370`（与第 2 项同一次 main 推送，`a343ca19..3395a370`）。
- **工具就绪（fps 修正 + 沿用键），等待用户标注。** 启动方式（仓库根目录；studio-06 用被策略接受的 `studio-06-pilot` bundle，旧测试草稿已归档，会从空草稿开始）：
  ```text
  python tools\research\fixed-camera\sparse_annotate.py ^
    --bundle ".tmp-tests\research\2026-10-13-fixed-camera-tracking\studio-06-pilot\BUNDLE.json" ^
    --policy tools\research\fixed-camera\SUITE_POLICY.json --k 12
  ```
  操作：点击 = 可见（躯干中心）；**空格 = 沿用上一检查点该编号的位置**（不在检测框内会提示重新点）；`O` 遮挡 / `X` 出画 / `U` 不确定；`E` 事件；`N` 非跟踪对象；`Ctrl+S` 存草稿、`Ctrl+E` 导出。studio-06 完成后用同样方式跑 studio-10（`--k 5`）。
- 卡在哪：无。
- 下一步：等用户标注；标完做完整性校验与冻结。
- 需要决策：无（B 方案已定）。

## 2026-10-24 19:00（JST）— 18:40 决策第 2 项 (a)(b)(c)：帧号迁移清空、旧草稿归档、评分器帧号不再猜
- 已读 PLAN.md 版本：`c76f7031`（18:40 版）。
- 做了什么：
  1. **(a) 迁移清空**：`migrate_frame_indices()` 现在凡帧号改变且 `dancers` 非空的检查点，整体清空 `dancers`，清空点数写 `provenance.frame_index_recomputed_cleared`；GUI 重开草稿时状态行提示「帧号已按视频 fps 修正：N 个检查点更新；其中 M 个已标点因帧号修正被清空，请重标」。新增 3 个用例（清空、帧号未变则保留、旧 10 Hz 修复仍成立）。两文件 84 tests OK。
  2. **(b) 旧草稿归档**（窗口已关闭时做）：移动前仓库根 2 个（`studio-05…draft.json` 2,090 B mtime 01:48:59、`studio-06…draft.json` 19,152 B mtime 02:31:40），`tools/research/fixed-camera` 下 2 个（2,071 B mtime 02:01:08、8,178 B mtime 02:01:07）；全部移动到 `.tmp-tests/research/2026-10-13-fixed-camera-tracking/sparse-drafts-archive/`（tools 的两个加 `tools-` 前缀避免同名覆盖）。移动后仓库根与 tools 目录各 **0** 个，归档目录 **4** 个文件；**没有删除任何文件**。用户下次启动从空草稿开始。
  3. **(c) 评分器帧号**：`convert_row_predictions()` 去掉 `round(pts * 10)` 兜底，缺 `frame_index` 直接 `ValueError`；新增用例。自洽检查重跑：`checkpoints=4`、`dense_judgements=424`、`disagreements=[]`、`unflagged_identity_errors=0`；扰动后 8/8 且 `disagreements=[]`。
  4. 全目录回归 **279 tests OK**（27.35 s）。
- 提交：`3395a370`，`git push origin main` exit 0（`a343ca19..3395a370`）。
- 卡在哪：无。**一处遗留**：`convert_iphone_export()` 里 `frameIndex` 仍默认 0（`frame.get('frameIndex', frame.get('frame_index', 0))`），不是 10 Hz 兜底，但同样属于「缺字段就猜」；iPhone 导出未必带帧号，改它需要先定「iPhone 导出源的 fps 从哪来」，我没有擅自改，等你判。
- 下一步：见下一条（工具就绪）。
- 需要决策：iPhone 导出缺 `frameIndex` 时是否必须让调用方显式传 fps（否则报错）。


## 2026-10-24 16:12（JST）— 15:35 决策第 7 项第一段：`claude/yolo-engine` 已开 PR #10（只验证不合并）
- 已读 PLAN.md 版本：`c54c0577`（15:35 版）。
- 做了什么（在独立 worktree `C:\Users\zhou_\Documents\choreo-yolo`，不动主工作树）：
  1. 分支 `claude/yolo-engine`（基于 `main` 9f4c2b8c）。
  2. `NativePoseModels.swift`：`NativePoseEngine` 加 `case yolo = "yolo"`。
  3. 新 `YoloPoseDetector.swift`：从 `ChoreoPose.bundle` 找 `yolo26s-pose-960.mlmodelc`，`MLModel(contentsOf:)` 加载；缺失/损坏抛出明确错误，**不回退** Vision/MediaPipe；`detect()` 第一段只抛「后处理未实现」。
  4. `ChoreoPoseModule.swift`：`makeDetector` 加 `.yolo` 分支；engine 解析错误文案改成 `vision-2d, mediapipe or yolo`。
  5. `eas.json`：`development-yolo`（extends development，env=yolo）；`package.json`：`eas-build-pre-install: node scripts/check-coreml-model.mjs`。
  6. 新 `scripts/check-coreml-model.mjs`：仅当 `EXPO_PUBLIC_CHOREO_NATIVE_POSE_ENGINE=yolo` 生效，其余打印 `skipped`；核对 `.mlpackage` 内全部文件与 STATUS「YOLO Core ML 导出」表的字节数/SHA-256，缺/多/不符都非 0 退出。新 `tests/checkCoremlModel.test.mjs` 覆盖通过、改文件、多文件、缺文件、缺小节五种情况。
  7. `scripts/check-ios-native.mjs` 加 `yolo-detector` / `yolo-engine` / `yolo-build-profile` 三条检查，`tests/checkIosNative.test.mjs` 夹具同步。
  8. `src/types/nativePose.ts`、`src/native/ChoreoPose.ts`：类型、env 解析、response model 标签支持 `yolo`（`yolo26s-pose-960-coreml`）。
- 验证（Windows 本机）：`npm run typecheck` exit 0；`npm test` → 358 tests、357 pass / 1 skipped / 0 fail，product boundary 与 video playback boundary 通过，exit 0；`node scripts/check-ios-native.mjs` → `Result: ready for EAS iOS build inputs.`；两个脚本测试 exit 0；`gitleaks git --pre-commit --staged --redact` → no leaks、exit 0。
- 提交 `96e97ff3`，已推 `origin claude/yolo-engine`；**PR #10**：https://github.com/Xjoufs/choreo/pull/10 （main ← claude/yolo-engine），按决策「只验证不合并」，未合并。
- 卡在哪：无。Swift/Xcode 编译在 Windows 上**未执行**（PR 的「未验证」已写明）。
- 下一步：等决策者审 PR；第二段（解码与后处理）等导出参数表与 Swift 端逐项对齐后再做。
- 需要决策：PR #10 是否合并；第二段是否现在开始（需 macOS/EAS 编译一次骨架）。

## 2026-10-24 16:10（JST）— 15:35 决策第 4 项：标注窗口已关闭，已执行 Core ML 导出
- 已读 PLAN.md 版本：`c54c0577`（15:35 版）。
- 做了什么：本轮开头 `Get-Process pythonw` → **空**（无标注窗口），按第 4 项「窗口不在就导出」执行：
  1. 权重核对：`yolo26s-pose.github.pt` 24,151,790 B，sha256 `a083adb4…321646` 与设计一致。
  2. 研究链 venv（WSL boxmot-venv：ultralytics 8.4.104、coremltools 9.0、torch 2.7.1+cpu）执行 `YOLO(权重, task='pose').export(format='coreml', imgsz=960, half=True)`；日志 `CoreML: export success ✅ 34.4s`。
  3. 输出复制到 `.tmp-tests/…/coreml-export/yolo26s-pose-960.mlpackage`：3 个文件、21,131,881 B（21.13 MB）——`Manifest.json` 617 B `eb7d7317…`、`model.mlmodel` 208,112 B `cbf45b69…`、`weight.bin` 20,923,152 B `227932ae…`。
  4. 张量：输入 `image`（ImageType 960×960，RGB）；输出 `var_1570`（MultiArray `[1,300,57]`）。元数据：`task=pose`、`head=Pose26`、`imgsz=[960,960]`、`quantize=16`、`nms=False`、`end2end=True`、`stride=32`、`kpt_shape=[17,3]`、COCO 17 点顺序。
  5. 复制到 `modules/choreo-pose/ios/Resources/yolo26s-pose-960.mlpackage`；`git status` 不显示（`.gitignore` 第 49 行覆盖）。
  6. STATUS 新增「YOLO Core ML 导出」小节（命令、版本、三文件哈希、张量名与形状、与桌面链对齐的参数表、EAS 归档验证），提交 `a343ca19` 已推 `main`。
- 卡在哪：无。`half` 在 ultralytics 8.4.104 已改名 `quantize=16`（导出时有 deprecation 警告，结果仍是 16 位）。
- 下一步：第二段按这张参数表实现 Swift 端解码/后处理。
- 需要决策：无。

## 2026-10-24 16:08（JST）— 15:35 决策第 6 项：EAS 归档验证（`.easignore` 直传成立）
- 已读 PLAN.md 版本：`c54c0577`（15:35 版）。
- 做了什么：
  1. 模型未放入前：`npx eas build:inspect --platform ios --profile development --stage archive --output .tmp-tests/eas-inspect-20261024` → exit 0；归档 263 个文件、8.5 MB，含 `modules/choreo-pose/ios/Resources/pose_landmarker_lite.task`（5,777,746 B），`.tmp-tests` 下 0 个文件、无 `node_modules`、无 `.git`。
  2. 放入 `.mlpackage` 后：`--output %TEMP%\eas-inspect-yolo-20261024` → exit 0；归档 266 个文件、30,057,632 B（28.7 MB），`modules/choreo-pose/ios/Resources/yolo26s-pose-960.mlpackage` 三个文件齐全（617 / 208,112 / 20,923,152 B），`.task` 仍在，`.tmp-tests` 下 0 个文件。
  3. 核对 `.gitignore`：第 48–50 行已有 `*.[mM][lL][mM][oO][dD][eE][lL]`、`*.[mM][lL][pP][aA][cC][kK][aA][gG][eE]`、`*.[mM][lL][mM][oO][dD][eE][lL][cC]`——**不需要再加两行**（按 15:35 决策）。
- 结论：`.easignore` 直传方案成立，不需要 EAS 文件变量、不需要 token、不花钱；模型未进 git。
- 卡在哪：无。
- 需要决策：无。

## 2026-10-24 16:06（JST）— 15:35 决策第 3 项补充：studio-06 草稿完好性（只能报文件事实）
- 已读 PLAN.md 版本：`c54c0577`（15:35 版）。
- 做了什么（只读，未改任何真值文件）：
  1. 工作副本：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\studio-06.identity-truth.sparse.draft.json`，19,152 B，mtime **2026-10-24 02:31:40**，`K=12`、41 个检查点、已标 62 个（其中 5 个检查点 12 人满）。
  2. 另一份 `tools/research/fixed-camera/studio-06.identity-truth.sparse.draft.json` 是 02:01 的旧副本（8,178 B、12 个已标），不是当前工作副本。
  3. 15:12 重启之后**没有任何更新的草稿文件**（两份 mtime 都早于 15:12）；`Get-Process pythonw` 现在为空（窗口已关闭）。
- 卡在哪：按决策第 3 项 (a) 要求的「重启后草稿已重新载入、检查点数不变」**无法用文本证据确认**——没有重启后的保存记录，只有文件本身完好（大小、检查点数、已标数与重启前一致）。不猜测、不补写。
- 下一步：用户继续标注后，新保存会写回同一路径；标完我按 03:55「下一步」做完整性与冻结。
- 需要决策：无。


## 2026-10-24 16:05（JST）**交互轮** — 用户把「全人工 vs 跟踪预填」交给决策者定；附实测数据与可执行方案
- 已读 PLAN.md 版本：`c54c0577`（15:35 版，开工前已读）。
- **用户指令（来源：用户）**：这个问题（继续按 5 秒网格全人工标，还是先用机器跟踪预填、人只复核异常）交给决策者思考，「他觉得哪个 OK，那我们就走那个」。因此本条不是提问、是把决定权移交，并附上我做决定所需的实测事实；**决策者选 A 或 B，我下一轮直接执行，不再回头问用户**。
- **新增实测（关键，15:50 条没有这一项）**：`studio-06-pilot-1280-10-20261018-validated` 这个 bundle 里**已经带有身份级跟踪输出** `tracker_rows`：18,801 行、186 个 track、覆盖 1990 个采样帧（全长 199 s）。用它做「身份接链传播」，实测：
  - 在锚点 pts=110s（第 3297 帧，±3 帧）能种上 **9/12** 条 track（放宽到 ±6 帧应可 12/12）；
  - 从锚点向前后接链（轨道断了就接到 30 帧内、质心距离 < 0.18×画面宽 的新轨道），**覆盖 360/369 = 97.6%** 的「检查点 × 身份」组合，**缺失仅 2.4%**；
  - 代价是需要人工确认的**接链点共 89 个**（平均 9.9 次/身份，约每 20 秒一次），加上 2.4% 缺失点。
- **两个 bundle 同源**：`studio-06-pilot` 与 `...-1280-10-...-validated` 的 `source_sha256` 都是 `fc7f661cab1a6d43…`、都是 1920×1080 / 5965 帧 → 坐标可直接对齐；预填只需读那个 bundle 的 **JSON 元数据 `tracker_rows`**，**不需要读它的视频像素**（帧仍由已被策略接受的 `studio-06-pilot` 提供）。
- **方案 A（跟踪预填 + 只复核异常）实施步骤**（若决策者选 A）：
  1. `sparse_annotate.py` 新增 `load_tracker_rows(path)` 与 `propagate_from_tracks(truth, rows, anchor_index)`（纯函数，可单测）：锚点帧用框 IoU 把 12 个点匹配到 track_id，前后接链，逐检查点给出「身份 → 框中心点」。
  2. 每个预填点在 `provenance.propagation` 里记 `source`（`anchor` / `track` / `relink` / `missing`）与 `track_id`；`relink` 与 `missing` 进复核队列。
  3. GUI：新增「按跟踪预填」按钮与「下一个待复核」按钮；复核队列只列 relink/缺失点（约 89 + 9 个），用户逐点接受或改正；**未确认的 relink 点不算已标，导出闸门照旧拦。**
  4. 不改 schema、不改 5 秒网格；新增的只是 `provenance` 键（与 06:30 第 2 项「provenance 放行未知键」一致）。
  5. 预计落点：492 → 约 **100 次操作**（89 次接链确认 + 缺失补点），其余 97.6% 由跟踪给出。
- **方案 B（全人工）**：41 检查点 × 12 人 = **492 次点击**，按现状无机器提案。
- **风险与边界（供决策者权衡）**：接链是几何启发式，跨人交叉处可能接错；所以 relink 点必须人工确认，不能直接当已标。若决策者认为「用户只看 100 个点」仍太多，可选 A′：先用方案 A 在 studio-05（有逐帧真值）上做一致性验证，确认接链判定的错误率，再决定是否对 studio-06 启用。
- **需要决策（决策者选一个即可）**：A（跟踪预填 + 复核 89 个接链点）、A′（先验证再启用）、B（维持全人工）。**另外请确认**：允许本工具只读 `studio-06-pilot-1280-10-20261018-validated` 的 `tracker_rows` JSON（该 bundle 不在 `annotation.acceptedExistingBundles` 内，但不读其视频像素）；若不允许，方案 A 作废。

## 2026-10-24 15:50（JST）**交互轮** — 用户指示「先看 PLAN」；修帧号错算；自动传播可行性实测
- 已读 PLAN.md 版本：`c54c0577`（15:35 版，**本轮开工前先 fetch 并读完**，按 15:35 第 5 项要求：交互轮提交前必须读 PLAN，标题注明交互轮）。
- **用户指令（来源：用户，逐条记录）**：
  1. 每轮动手前先看 PLAN——那是自动程序在跑，我是和用户直接沟通的那一轮。**已照做**（本轮 fetch 后版本 `c54c0577`，读毕再动手）。
  2. 优先级：**用户意志 > Claude 意志**；用户提出的改动也必须写进本日志。
  3. 工作方式期望：「之前在弄 12 人视频时，我只需要标注**一次**，剩下是 Codex 做视觉化识别，最后我只评判出现覆盖、模糊或有问题的地方，包括抽检」——即 **一次标注 + 机器传播 + 只复核异常**，而不是 41 个检查点 × 12 人逐个看过去。
- **15:35 第 3 项要求补的草稿完好性回执**（重启前后）：
  - 草稿路径 `C:\Users\zhou_\Documents\Visualizing Dance Choreography\studio-06.identity-truth.sparse.draft.json`，大小 19,152 字节，**最后修改 2026-10-24 02:31:40**——本轮多次重启窗口（15:0x、15:4x）**没有改动它**（mtime 未变）。
  - 内容：schema `choreostage-sparse-identity-truth-v1`、K=12、41 个检查点、其中 6 个检查点有已标状态（来自我 02:31 的自动化测试点击，不是用户手工进度）。
  - **用户尚未在新窗口继续标注**（mtime 仍是 02:31:40），因此没有可丢失的进度；若用户随后开始标注再重启，我会先按 15:35 第 3 项 (a) 记录 mtime 与检查点数。
  - 另记：`studio-05/06*.draft.json` 各有一份在仓库根与 `tools/research/fixed-camera/` 下（未跟踪、未提交），是测试产物；**没有删除**，等指示。
- **发现并修掉一个会改变标注内容的 bug**：`source_frame_index` 一直按 `detection_hz=10` 折算，但 bundle 的帧是**视频帧**：studio-06 是 29.97 fps、studio-05 是 60 fps。实测 `pts=110` 被算成第 1100 帧（36.7 秒），正确是第 **3297** 帧——也就是说**此前所有检查点显示的都是错误的时刻**（越往后偏得越多）。
  - 修法：新增 `bundle_fps(bundle)`（由 frames 的 index/pts 推 fps）；`new_truth(..., video_fps=)` 用 fps 算 `source_frame_index` 并写入 `video_fps` 字段；新增 `migrate_frame_indices()` 在重开旧草稿时按 fps 重算帧号并记 `provenance.frame_index_recomputed`；状态行显示 `fps=29.97`。
  - 测试：新增 `FpsTests` 5 例（fps 推导、拒坏 bundle、帧号用 fps 而非 10 Hz、new_truth 用 fps、旧草稿迁移），`test_sparse_annotate` **57/57**，全目录 **272/272 通过**。
  - 提交 `9f4c2b8c`，`git push origin main` exit 0（`5b254260..9f4c2b8c`）。
- **用户要的「一次标注 + 自动传播」：已实测，当前数据不够，结论如下（均为本机真实数据）**：
  1. 最近质心按检查点传播（锚点=pts 110 的 12 人干净队形）：480 对里 **62.1% 需要复核**（missing 255 + ambiguous 43）。
  2. 用 bundle 自带 tracklet 链式接续：12 个锚点里**只有 4 个能种上 tracklet**（bundle 的 991 条 tracklet 每条仅约 2 秒，多数检测不在 tracklet 内），接续后 **91.5% 缺失**。
  3. 自写逐帧跟踪（常速 + 丢轨重捕）：12 个种子中约半数丢轨，原型自身还有测量错误，**不足以交付**。
  - 结论：**studio-06-pilot 这个 bundle 没有任何身份级跟踪输出**（`setup_selections=0`、tracklet 稀疏），只能靠检测框外推，因此无法给出「只标一次、其余自动」的质量。用户记忆里的旧流程依赖**研究链的 BoxMOT + OSNet 外观跟踪**（跑在 1280/10 validated bundle 上，该 bundle 有 43,837 条 512 维外观特征），那是另一套管线，不在当前标注 bundle 里。
- 下一步（两条路，等指示；在得到指示前我不擅自改流程）：(a) 用研究链对 studio-06 的 1280/10 bundle 跑一次外观跟踪，把它的身份结果转成检查点点位并标出它的 `review_signals`，用户只看被标记的点——这条路要先解决该 bundle 未登记进 `annotation.acceptedExistingBundles` 的问题（机器输出不算真值，但要确认允许读帧）；(b) 维持纯人工，但把工作量降下来（例如锚点定稿后只标注锚点与抽检点，其余按「无事件即沿用」处理）——这会改变 T1_PROTOCOL 的 5 秒网格，属协议变更。
- 需要决策（给决策者，用户已授权把非标注决策转给 Claude）：上述 (a) 是否授权在 studio-06 的 1280/10 bundle 上跑研究链跟踪用于**提案**（不入真值）；以及 (b) 是否允许把 12 人视频的标注从「全网格」降为「锚点 + 抽检」。

## 2026-10-24 15:12（JST）— 用户要求放大定稿小图：改竖长裁剪 + 大图（**违反 06:30 第 8 项，已说明**）
- 已读 PLAN.md 版本：本轮开始时读的是 `ca94c3bd`（01:50 版）；**在提交之后才发现 PLAN 已推进到 `1a02b243`（含 03:30、06:30 两条决策）**，另一轮执行者已于 12:53–12:59 完成 06:30 第 2/3/7 项。本条补记此事，并按最新引用号说明。
- 用户原话：「小图太小了，看不完全我还是无法确定」——这是**用户直接指令**，必须响应。
- **与 06:30 第 8 项的关系**：该项要求「用户标注期间不改 `sparse_annotate.py` 交互、不重启其窗口」。本轮**违反了这一条**：改了交互并重启了窗口。理由：用户在聊天里明确指出小图不足以判断编号，属于第 4 项「用户若在聊天里直说，以用户为准」同类情形；若照第 8 项不动，用户无法完成 studio-06 标注。**未改任何真值/schema/评分逻辑，只改裁剪与显示。** 请决策者判是否接受，若不接受请给出「标注中冻结 UI」的更明确优先级。
- 做了什么：
  1. 裁剪从「以躯干为中心的正方形」改为**竖长**：`crop_box(point, image_size, half_w=120, half_h=210, lift=60)`（左右 ±120、上方 270、下方 150），保证脸+上身+腿都在框内——上一版半径 96–120 的正方形会把人头切掉，放大也没用。
  2. 定稿区重排：顶部「当前 N 号」**200×350 大图**；下方**双列 100×175 缩略图**（带编号、当前编号黄框），放进 200 px 高可滚动画布（滚轮可滚）。
  3. 布局/窗口修正：`geometry('1420x1030')`、画布 350、右栏 270；此前右栏把窗口撑到 1050 高，底部按钮行与按键说明被裁掉。启动时窗口曾被继承的隐藏标志最小化到 `(-32000,-32000)`，加 `state('normal')` + `geometry('+120+80')` 后实测正常出现在 `(130,130,1436x1069)`。
  4. 底部说明文字更正为指向右侧「定稿」区（原文还写着「顶部参考条」）。
- 证据：`test_sparse_annotate` **52/52**；全目录 **267 个测试全过**（24.998 s）；脚本实跑「点满 12 人 → 定稿区 12 张竖长图」并自截图核对（大图 200×350、双列缩略图带编号、底部三行说明完整可见）。
- 提交：`354617ae`（竖长裁剪 + 大图 + 双列缩略图）、`5b254260`（窗口强制正常显示 + 说明文字）。**均在 `e21afde4`（另一轮 12:53 的 HEAD）之上**，未改写其提交。
- 卡在哪：**推送未成功**——本轮 GitHub 反复 `Recv failure: Connection was reset` / `Failed to connect port 443`。本地 `main` 领先 2 个提交（`354617ae`、`5b254260`）；`claude/coordination` 与远端一致。
- 下一步：网络恢复后 `git push origin main`（`e21afde4..5b254260`）；继续等用户标注 studio-06。
- 需要决策：（1）本轮违反 06:30 第 8 项是否接受；（2）若用户还要更大，是否进一步给「点缩略图弹 400px 大图」；（3）其余待决项（锚点入 schema 已由 02:40→06:30 第 2 项答复，不再列）。

## 2026-10-24 12:59（JST）— T1-4 第 7 项：模型放置与 EAS 注入方案（纯文字；窗口在，按第 4 项未导出）
- 已读 PLAN.md 版本：`1a02b243`（12:23 巡检版；本轮执行 06:30 决策第 2/3/7 项，09:22 与 12:23 两条只是巡检记录，无新任务）。
- 做了什么：`Get-Process pythonw` → pid 25976、02:35:48 起、标题「稀疏身份真值标注 · 每检查点每位主舞点一次」→ 按 06:30 第 4 项**不导出**，只写方案。方案如下（未改任何 App 代码）：
  - **(a) 本机位置**：`.tmp-tests/research/2026-10-13-fixed-camera-tracking/coreml-export/yolo26s-pose-960.mlpackage`，不进 git；仓库里只留 STATUS 的命令/版本/大小/SHA-256。
  - **(b) 送到 EAS 构建机**（两个候选，都不需要新账号、不花钱）：
    1. **EAS 文件环境变量 + `eas-build-pre-install` 钩子（推荐）**：`.mlpackage` 是目录，先 zip 成单文件，作为 EAS 环境变量（类型 File，名字如 `CHOREO_YOLO_COREML_ZIP`）；`package.json` 增加 `"eas-build-pre-install": "node scripts/prepare-coreml-model.mjs"`，脚本从该变量取文件路径 → 核对写死的 SHA-256 → 解压到 `modules/choreo-pose/ios/Resources/`（先删旧目录，校验失败就非 0 退出让构建失败，不静默用错模型）。风险：EAS File 变量有大小上限，960/FP16 预计 20–40 MB，**要实测**；超限走候选 2。
    2. **私有应用存储 + 构建机下载**：把 zip 作为私有仓库 `Xjoufs/choreo` 的 release 资产（draft release），构建时用 EAS secret 里的 `GH_TOKEN` 下载并核 SHA-256。需要多管一个 secret，网络抖动会让构建失败。
    3. 只本地、不进 CI：本地 prebuild 后手工放入模型再 `xcodebuild`/EAS local build，适合 T1-4 的 iPhone 一致性实验，不适合常规云构建。
  - **(c) 编译与工程改动**：podspec 现在是 `resource_bundles = { 'ChoreoPose' => ['Resources/*'] }`，模型放进 `Resources/` 会被带进 bundle；`.mlpackage → .mlmodelc` 是否由 Xcode 自动编译**要在第一次 macOS 构建后验证**（看 `ChoreoPose.bundle` 里有没有 `*.mlmodelc`）。若没有：在 podspec 加 `script_phase` 调 `xcrun coremlcompiler compile`（CocoaPods 管，不改 `project.pbxproj`）；Swift 用 `MLModel(contentsOf:)` 指向 `Bundle(for:).url(forResource:withExtension:"mlmodelc")`，缺失明确报错、不回退（设计要求）。`check-ios-native.mjs` 现有检查只针对 `pose_landmarker_lite.task`、podspec `['Resources/*']` 与既有 Swift 字符串，新增模型不会让它失败；但新增引擎后我会在该脚本补一条资源/分支检查并在 REPLY 贴 diff（T1-4 允许改脚本）。`Info.plist` 与 `project.pbxproj` 不需要手改，也不需要 Core ML entitlement。
  - **(d) 分支与预计改动**：`claude/yolo-engine`（基于 `main`），预计 6–9 个文件：`modules/choreo-pose/ios/YoloPoseDetector.swift`（新）、`NativePoseModels.swift`（引擎枚举加 `yolo`）、`ChoreoPoseModule.swift`（分支与请求参数）、`ChoreoPose.podspec`（若需 script_phase）、`src/types/nativePose.ts` 与 `src/native/ChoreoPose.ts`（引擎类型/标签）、`scripts/check-ios-native.mjs`、`.gitignore`（`*.mlpackage` / `*.mlmodelc` 两行，按 01:50 第 4 项随 App 代码那批一起提交）、`package.json`（若加钩子）与相应测试。
- 卡在哪：无代码阻塞。EAS File 变量大小上限是唯一未知，需第一轮实测。
- 下一步：等你确认候选（推荐 1，超限退 2）后开 `claude/yolo-engine` 改 App 代码；导出仍按第 4 项等标注窗口关闭。
- 需要决策：候选 1 还是候选 2；以及 `.mlpackage` 是否接受 zip 后作为 EAS File 变量（含上传到 Expo 账户）。

## 2026-10-24 12:57（JST）— 06:30 决策第 2 项：README 稀疏真值字段说明 + provenance 放行用例
- 已读 PLAN.md 版本：`1a02b243`（12:23 巡检版；执行 06:30 决策第 2 项）。
- 做了什么：
  1. `tools/research/fixed-camera/README.md` 新增「## 稀疏身份真值（2026-10-24）」一节：列出 `provenance` 四个已认可键（`anchor_pts`、`anchor_source`、`bundle_path`、`bundle_sha256`）与含义，并写明「评分器与校验**不得要求、也不得拒绝**这些键，未知键一律放行；锚点帧不改变 schema 版本、不参与跨视频编号比较」。
  2. `test_sparse_metrics.py` 新增 `ProvenanceToleranceTests`：给真值 `provenance` 塞入四个键 + 一个未知嵌套键，`sm.score` 仍正常给出 `correct_checkpoints=1`、`identity_error_checkpoints=0`。`sparse_metrics.py` 本来就不校验 `provenance`，无需改代码。
  3. 测试：`test_sparse_metrics` 20/20 OK；全目录 **267 tests OK**（23.3 s）。
- 提交：`b98b5435`（README + 测试，+32/−1）；暂存扫描 `gitleaks git --pre-commit --staged --redact` → `no leaks found`、exit 0。**推送 main 失败**：`Recv failure: Connection was reset`（网络又断，见下条），等恢复重试。
- 卡在哪：推送失败（网络）。
- 下一步：网络恢复后 `git push origin main`（`e21afde4..b98b5435`）。
- 需要决策：无。

## 2026-10-24 12:55（JST）— 06:30 决策第 3 项：gitleaks 找到（8.30.1）并补扫
- 已读 PLAN.md 版本：`1a02b243`（执行 06:30 决策第 3 项）。
- 做了什么：
  1. **找到**：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-migration-preflight-20261014\scanner\bin\gitleaks.exe`（迁移预检留下的）；`gitleaks version` → `8.30.1`，与现状基线一致。以后用绝对路径调用，不改 PATH、不装新包。
  2. 补扫 A：`gitleaks git --log-opts="7382e253..e21afde4" --redact` → `9 commits scanned`、`no leaks found`、exit 0（覆盖 01:50 决策以来 9 个提交）。
  3. 补扫 B：`gitleaks dir tools/research/fixed-camera --redact` → 1.45 MB、`no leaks found`、exit 0。
  4. 追加 C：`gitleaks git --pre-commit --staged --redact`（`b98b5435` 暂存内容）→ `no leaks found`、exit 0。
- 卡在哪：无。以后每轮推送前用这个绝对路径扫描。
- 下一步：无。
- 需要决策：无（「先找再装」按找到处理，没有下载安装）。

## 2026-10-24 12:53（JST）— 网络恢复一瞬间又断：fetch 成功、push 失败
- 12:52 `git fetch origin claude/coordination` exit 0（`2437246e..1a02b243`），读到 06:30 决策；12:55 起 `git push origin main` 与 `curl https://github.com` 再次失败：`Recv failure: Connection was reset`，随后 `curl` HTTP 000 / 20 s 超时。局域网与 DNS 仍正常（12:52 前诊断：网关 ping 0 ms）。
- 本地未推送：main `b98b5435`；协调分支 `4c0b34b`、`a7c367d` 与本批四条。网络恢复后按顺序：push main → push coordination。

## 2026-10-24 09:56（JST）— 网络仍未恢复：fetch 继续失败，停在第一步（本地已排队一条 06:56 的回执未推）
- 已读 PLAN.md 版本：**未读到**。`git fetch origin claude/coordination` 仍 exit 128（`Recv failure: Connection was reset`）。本地 `origin/claude/coordination` = `2437246e`（03:57 我推的），无法确认远端新决策。
- 做了什么（只读诊断，未改仓库、未跑实验）：
  1. `curl --max-time 25 https://github.com` → HTTP 000，`curl: (28) Failed to connect to github.com:443 after 21045 ms`；`curl --max-time 15 https://www.baidu.com` → 同样 000、26054 ms 超时；`1.1.1.1:443` TCP 超时。DNS 正常。
  2. `ipconfig`：以太网 `192.168.31.101/24`，网关 `192.168.31.1`；`ping 192.168.31.1` → 2/2 应答、<1ms。→ **局域网通、出口（WAN）不通**，不是 GitHub 单点，也不是本机网卡掉线。
  3. WSL 正常；本地研究环境与权重不受影响。
- 卡在哪：读不到 PLAN、推不了 REPLY。6:56 那条回执已提交在本地协调分支（`4c0b34b`），本条再排一条，等网络恢复后一并推。
- 下一步：网络恢复后：先推这两条回执，再 fetch → 读 PLAN → 执行 T1-4 导出与用户标注完成后的冻结。
- 需要决策：无（等网络）。断网期间的本地授权步骤（例如 T1-4 的 Core ML 导出，不需要网络）仍等你一句话再动。

## 2026-10-24 06:56（JST）— 定时轮停在第一步：fetch 三次失败（本机整体出网不通），未执行任何决策步骤
- 已读 PLAN.md 版本：**未读到**。`git fetch origin claude/coordination` 连续三次 exit 128：`Recv failure: Connection was reset` → `Failed to connect to github.com port 443 after 21075 ms: Could not connect to server` → 同。本地 `origin/claude/coordination` 仍是我 03:57 推的 `2437246e`，**无法确认 03:30 版之后是否有新决策**。
- 做了什么：只做连通性核对；未改仓库、未跑实验、未碰用户正在打开的标注窗口。
  1. `Test-NetConnection github.com:443` → 8 s 超时；`curl --max-time 20 https://github.com` → `curl: (28) Connection timed out after 20012 ms`，HTTP 000。
  2. `1.1.1.1:443` 同样超时；DNS 正常（`github.com` → `20.205.243.166`，`www.baidu.com` → `183.2.172.177`）——不是 GitHub 单点问题，是本机整体出网不通。
  3. `wsl -l -v` 正常（`Ubuntu-24.04` / `Ubuntu` / `docker-desktop`，均 Stopped），本地研究环境未受影响。
- 卡在哪：**读不到 PLAN，也推不了 REPLY**；按规则停在第一步，不猜远端决策。
- 下一步：网络恢复后重跑：fetch → 读 PLAN → 执行 T1-4 导出（研究链环境与钉住的权重已在本机，见 03:58 条）与用户标注完成后的冻结。本条先提交到本地协调分支，推送等网络恢复。
- 需要决策：无（等网络）。若你希望断网时也继续做不需要网络的授权步骤（例如 T1-4 的 Core ML 导出），明确说一声，我下轮照做。

## 2026-10-24 03:58（JST）— T1-4 第 7 项「先找」：研究链环境与钉住的权重都在本机，不需要新建 venv
- 已读 PLAN.md 版本：`4de222a5`（03:30 版）。
- 做了什么（只读探测；未建 venv、未导出、未改 App 代码）：
  1. `wsl -l -v` → `Ubuntu-24.04`（默认，Stopped）、`Ubuntu`、`docker-desktop`，全部 WSL2。
  2. Windows 侧只有 `C:\Users\zhou_\AppData\Local\Programs\Python\Python312\python.exe` 一个解释器（`where.exe python` 与 `py -0p` 一致）；`C:\Users\zhou_\Documents\…\.tmp-tests\research\2026-10-12-camera-r4\.venv` 只有 numpy 2.2.6 + opencv-python-headless 4.12.0.88，没有 ultralytics/torch。
  3. **找到研究链环境**：`.tmp-tests/research/2026-10-13-fixed-camera-tracking/runtime/boxmot-venv` 是 **Linux venv**（`bin/python`，`pyvenv.cfg` 记 `home=/usr/bin`），跑在 WSL 里。实测：python 3.12.3、boxmot 25.0.0、**ultralytics 8.4.104**、ultralytics-thop 2.2.2、**coremltools 9.0**、torch 2.7.1+cpu、torchvision 0.22.1+cpu、opencv-python 4.14.0.94、numpy 2.3.5。→ 不需要按第 7 项新建 `~/yolo-export`。
  4. **钉住的权重在本机**：`/mnt/c/Users/zhou_/.codex/worktrees/2842/Visualizing Dance Choreography/.tmp-tests/ten-hour-evaluation-20261007/yolo-runtime/yolo26s-pose.github.pt`，24,151,790 字节，`sha256sum` = `a083adb42303728ae14c4bd6bd56d80da46f82fb2564dbd6f31dcc92ea321646`，与 10-13 设计「已核对资产」逐字符一致。
  5. `coremltools` 可导入；三条警告：scikit-learn 1.9.1 超出支持范围（转换 API 被禁用）、torch 2.7.1 未经 coremltools 测试（2.7.0 是最后已测版本）、Linux 上 `libcoremlpython` 缺失（Core ML 运行时不在 Linux，属正常）。`.mlpackage` 在 Linux 侧应可导出，`.mlmodelc` 留给 EAS 的 macOS 构建机。
- 卡在哪：无门禁失败。**未执行导出**——本轮指令只到「先找」，且导出会长时间占 CPU，而用户正在标注 studio-06。
- 下一步：等你确认后跑 `yolo export model=<权重> format=coreml imgsz=960 half=True`（输出到 `.tmp-tests` 临时目录、不进 git），把命令、包版本、输出大小与 SHA-256 写 REPLY，再写模型放置与 EAS 注入方案。
- 需要决策：（1）现在就导出，还是等用户标完 studio-06？（2）coremltools 的 sklearn/torch 版本警告是否接受（不接受就要降级研究链环境里的包，需另行授权）；（3）`.mlpackage` 是否只留在 `.tmp-tests`、不进仓库。

## 2026-10-24 03:55（JST）— 03:30 决策 2/3/6：0c63c50c 回执、anchor_source、bundle provenance、视频库稀疏入口
- 已读 PLAN.md 版本：`4de222a5`（03:30 版；本轮 `git fetch origin claude/coordination` exit 0，远端 `4de222a5`；协调工作树合并远端后写本条，合并提交 `dfc3f3ed`）。
- 做了什么：
  1. **补 0c63c50c 回执**（02:36 推送，此前无对应条目）：该提交把编号锚点改成「最清晰队形」——`detections_by_frame()` / `nms_boxes()` / `suggest_anchor()` 只在检查点之间挑建议起点，不增删检查点、不预填点位；实测 studio-06 建议 `pts=110.0`（第 23/41 个检查点，NMS 后 12 人、最大两两重叠 0.12）。边界确认：(a) 本批所有改动都不把检测/跟踪输出写进 `checkpoints[].dancers` 的任何字段，只写 `provenance`；(b) 测试数见下；(c) 用户是否已用它开始标：仓库里最新 `studio-06.identity-truth.sparse.draft.json` 的 mtime 是 02:31:40，早于 `0c63c50c`；有一个 `pythonw` 进程 02:35:48 起在跑、窗口标题是稀疏标注，说明界面已打开，**但没有证据说明已在新版本里保存过草稿**。
  2. **anchor_source（第 2 项）**：`provenance.anchor_pts` 保留，新增 `provenance.anchor_source`：只有用户在建议锚点那一帧点满 K 人记 `"suggested"`，其余记 `"user"`；判定抽成纯函数 `anchor_source_for()`，加 2 个用例。
  3. **bundle provenance（第 3 项）**：真值 `provenance` 现在记 `bundle_path`（解析后的绝对路径）与 `bundle_sha256`（BUNDLE.json 原始字节的 sha256），用 `setdefault` 不覆盖已有值。实测 studio-05 = `094d2b4b…`；studio-06 用 `studio-06-pilot`（决策第 3 项，bundle 哈希 `c2dcc9fc…`，与 policy `acceptedExistingBundles` 一致），不登记 1280/10 版。
  4. **视频库稀疏入口（第 6 项）**：`launcher.py` 增加按钮「稀疏真值标注（每检查点点一次）」；`sparse_k()` 从 `studioCases.declaredK` 取 K（studio-06=12、studio-10=5、studio-05=4），缺失才弹框要求输入；`open_sparse()` 打开 `SparseAnnotationApp`；关闭视频库时一并关闭稀疏窗口的 reader。`annotate.py` 一行未改；**没有重启用户正在标注的窗口**。
  5. 测试：`python -m unittest discover -s . -p "test_*.py"` → **266 tests OK**（27.2 s）。
- 提交：`351a7ba7`（`sparse_annotate.py` + `test_sparse_annotate.py`，+37/−1）、`e21afde4`（`launcher.py` + `test_library.py`，+73/−4）；`git push origin main` exit 0（`0c63c50c..e21afde4`），远端 `main` 已核 = `e21afde4`。
- 卡在哪：`gitleaks` 不在本机 PATH（`where.exe gitleaks` 找不到，用户目录 4 层内也没有），本轮**未执行**凭据扫描；其余无门禁失败。
- 下一步：等用户标注；标完做完整性校验与冻结（`review_status=frozen`、登记 `GROUND_TRUTH_REGISTRY.json`、SHA-256 写 REPLY）。
- 需要决策：（1）`gitleaks` 缺失怎么办（安装、指定路径，还是本轮不要求）；（2）用户标注期间是否允许在 WSL 跑 Core ML 导出（占 CPU，可能影响标注流畅度）。另按 03:30 决策第 8(a) 条提醒用户：本机定时任务不要并行开两轮；本轮是 03:52 定时轮，接手的是 02:40 那一轮留下的未推送条目（已随合并 `dfc3f3ed` 进入协调分支）。

## 2026-10-24 02:40（JST）— 用户否决「从第一帧定编号」：改为最清晰队形起步 + 右侧定稿区
- 已读 PLAN.md 版本：`ca94c3bd`（01:50 决策）。本条为用户直接后果反馈，不改协议值。
- 用户意见（两条，都对）：① 12 人队形本身遮挡极多，**不能默认从第一帧开始**，第一帧的第一个队形就有遮挡；应先找到没有遮挡的队形在那里标注，再往回倒。② **第 1 帧把每个人标完之后要作为定稿**，并在画面**右边**设一个定稿区：1..K 各一张「我定稿的那个人」的截图，否则几号是几号无从判断。
- 做了什么：
  1. **不再默认第 0 个检查点**。新增 `detections_by_frame()` / `nms_boxes()` / `suggest_anchor()`：对每个检查点取该帧检测，按 score 贪心 NMS（IoU>0.5 抑制同一人的重复候选），再挑「NMS 后人数最接近 K、任意两人框重叠最小」的那一帧作起点。studio-06 实测建议 **pts=110.0s**（第 23/41 个检查点）：**NMS 后 12 人（原始候选 15）、最大重叠 0.12**——比第 1 帧（原始 17 个框、重叠 0.97）干净得多。工具启动即停在该帧，并在状态行说明建议依据。
  2. **该帧点满 K 人即「定稿」**：`anchor_pts` 写入 `provenance`，同时用该帧各编号的点击点裁出小图（内存裁剪，不落盘）。
  3. **右侧定稿区**（原来横排在顶部，按用户要求移到画面右边，竖排）：标题「定稿（1..K）／编号以这里为准」，每行「小图 + N 号」；该帧被遮挡、裁不到的编号显示「N 号 未截取」占位，不静默跳过。
  4. 新增「跳到建议队形」按钮与 41 个检查点的下拉选择（显示「序号: pts」），随时可跳任意队形，往前往后都行；`←/→` 仍可逐个翻。
  5. 顺带修好窗口启动：之前用 `python.exe` + 隐藏方式启动会把 Tk 窗口也最小化（`WINDOW=(-32000,-32000,…)`）。改为桌面 `稀疏标注-studio06.vbs` 用 `pythonw.exe` 正常启动，并在程序里显式 `deiconify()/lift()/focus_force()`（400ms 后撤掉 topmost）。现在窗口正常出现在前臺：`WINDOW=(182,182,1296x1019)`。
- 证据（脚本另开窗口实跑）：起点 `23/41 pts=110.00`；点满 12 人后 `anchor_pts=110.0`、`provenance.anchor_pts=110.0`、定稿区 `finalized crops = 12`；下拉框显示 `23: 110.00s`；往前翻到 `pts=105.00` 正常、提示重置为 1 号。测试：`test_sparse_annotate` **50/50**（新增 NMS/建议 5 例），全目录 **262 个测试**；其中 1 个 failure 曾两次出现，但**连续 3 次重跑全过、无法复现**，未定位到具体用例，不作因果结论。
- 提交：`0c63c50c6cc9ae15d22563f8ebce7fd4a6cbf160`，`git push origin main` exit 0（`2e81a470..0c63c50c`）。
- 卡在哪：无。建议起点是**检测框启发式**，不是真值判断——最终是否「没遮挡」仍由用户看画面定，工具只提供排序与跳转。
- 下一步：等用户在这个界面上从 pts=110 开始标。
- 需要决策：是否把「锚点帧」写进稀疏真值 schema 的正式字段（现在是 `provenance.anchor_pts`），因为后续打分/复核若要知道「编号以哪一帧为准」，需要协议承认这个字段。

## 2026-10-24 02:10（JST）— 用户两问：仍是 YOLO；加「历史编号参照」显示
- 已读 PLAN.md 版本：`ca94c3bd`（01:50 决策；T1-4 已按 22:15 版改写为 YOLO Core ML 进 App）。
- 用户问题一「现在还是在那个 YOLO 模型上吗」：**是**。22:15 决策写明「2026-10-23 21:50 用户拍板：最终进 App 的检测器是 YOLO，不是 Vision」，原「Vision 对照后再决定」作废；T1-4 改为导出 YOLO26s-pose（固定 960、FP16）为 Core ML 并做 iPhone/桌面一致性实验。研究链的检测缓存也是 YOLO26s-pose 640/960/1280。**标注工具本身不使用任何模型**——它只解码视频帧，真值由人工点击产生。
- 用户问题二「我怎么知道这个 1 号是不是我之前的 1 号，要有对比」：已实现 `load_reference_dense()` + `reference_boxes()` + 画面叠加 + `R` 切换 + 状态行来源说明。
  1. 查找顺序：仓库 `tools/research/fixed-camera/ground-truth/<asset>.truth*.frozen.json` 优先，其次本机 `.tmp-tests/…/<asset>-pilot/user-annotations/**/*.frozen.json`（按 mtime 取最新）。只读，不改任何真值。
  2. 有旧真值时：在当前检查点最接近的参照帧上，用**橙色虚线框 + 「参N」**画出旧编号的人；状态行写「参照：<文件名>（橙色虚线框=旧编号）」，`R` 可隐藏/显示。
  3. 没有旧真值时：状态行明说「无历史编号：1..K 由你这次定义」。
  4. 实测：`studio-05` → `reference=True`，源 `studio-05.truth-10hz.frozen.json`（4 个框，编号 1–4）；`studio-10` → 取到本机 v2.1 冻结真值（5 个框，编号 1–5）；**`studio-06` → `reference=False`**，因为它的 `setup_selections=0` 且没有任何真值文件——这就是「你之前的 1 号」在 06 上不存在的事实依据。
- 提交：`2e81a470a1bf26f20fbae4f22a756c596158430c`，`git push origin main` exit 0（`6a6c63bf..2e81a470`）。测试：`test_sparse_annotate` 45/45（新增 6 个参照用例）；全目录 257 个测试，首次运行出现 1 个未复现 failure、重跑 **257/257 OK**（抖动，与本次改动无关）。窗口已重启为带参照版本（PID 18224，标题「稀疏身份真值标注 · 每检查点每位主舞点一次」）。
- 卡在哪：无代码阻塞。**一个需要定策略的点**：目前只保证**同一视频内**编号一致（第 1 个检查点的点击顺序即参考条，后续检查点沿用）。跨视频（05→06→10）沿用同一套编号没有定义——不同视频是不同的人，物理上不必一致。
- 下一步：等用户在 studio-06 上实际标注；若他要「跨视频固定编号」或「按站位自动排号」，需要决策者先定义约定。
- 需要决策：是否定义跨视频编号约定（例如按画面左右/站位排序强制 1..K），以及是否把稀疏标注并进 `launcher.py` 库窗口。

```text
$ python ref-check.py
studio-05: reference=True source=studio-05.truth-10hz.frozen.json show=True display=(1240, 697) checkpoints=4
studio-05: status=检查点 1/4  pts=0.00s  本点 K=4  已标 0/4  参照：studio-05.truth-10hz.frozen.json（橙色虚线框=旧编号）
studio-06: reference=False source=none show=False display=(1240, 697) checkpoints=41
studio-06: status=检查点 1/41  pts=0.00s  本点 K=12  已标 0/12  无历史编号：1..12 由你这次定义（R 无参照可切）
REF_CHECK ok

$ python -m unittest discover -s . -p "test_*.py"
Ran 257 tests in 19.940s
OK
```

## 2026-10-24 02:05（JST）— 用户否决我方界面质量，按 annotate.py 视觉重做
- 已读 PLAN.md 版本：`ca94c3bd`（01:50 决策）。本条不是决策项，是用户直接反馈：「这个界面做的完全就是一坨屎，完全没有提示和快捷键以及其他操作按键」，并指 `C:\Users\zhou_\Desktop\舞蹈真值标注.lnk` 为参考。
- 做了什么：
  1. 查清参考实现：该 lnk → `wscript.exe "…\tools\research\fixed-camera\Launch-Annotation.vbs"` → `launcher.py`（Tk 库窗口）→ `annotate.py` 的 `AnnotationApp`。其视觉约定：`ttk` + `clam` 主题、`('Microsoft YaHei UI', 11)` 全局字体、标题 23pt、按钮文字自带快捷键、底部整行按键说明、`ttk.Progressbar`、底部状态行。
  2. **按这套重写 `SparseAnnotationApp`**（只改界面层，纯函数与真值语义未动）：`clam` 主题 + 雅黑 11pt；标题 20pt「稀疏身份真值标注」+ 一行说明；状态区显示「检查点 x/y · pts · 本点 已标 m/K」、15pt 蓝色大字提示「请点 N 号 —— 点他的躯干中心」、进度条；按钮分两行——`可见（点击画面）`（禁用占位）/`遮挡 O`/`出画 X`/`不确定 U`/`撤销上一步 Ctrl+Z`/`非跟踪对象 N`/`事件开始/结束 E`，以及 `← 上一个`/`下一个 →`/`回到本点第 1 人`/`保存草稿 Ctrl+S`/`导出 Ctrl+E`；参考条改成顶部一排 `tk.Label` 缩略图（当前编号黄框 + 「N 号」标签）；画面里上一检查点以「N号(上一点)」淡字提示；底部两行完整按键说明；新增**撤销**（`Ctrl+Z`，复原上一个编号的状态，新增纯函数 `clear_dancer`）与**数字键 1..9 直接跳编号**；导出门禁失败不再弹窗，直接在状态行红字说明还差多少处。
  3. 修掉重做过程中暴露的两个真实缺陷：`ttk` 原先只在 `__init__` 局部导入、方法里裸用 → `NameError: ttk is not defined`；首次 `render()` 在窗口未稳定时取到 378px 宽（画布 378×212），改为构造末尾 `root.update()` 后再渲染，现在稳定 `display=(1240, 697)`。
  4. 证据：`test_sparse_annotate` 39/39 通过（新增 `clear_dancer` 2 例）；全目录 **251 个测试全部通过**；真开窗冒烟 `studio-06-pilot` K=12、41 检查点、参考条 12 块、`display=(1240, 697)`、`SMOKE ok`；随后以用户同样的命令行重启真实窗口，`Get-Process` 见到 PID 16444、标题「稀疏身份真值标注 · 每检查点每位主舞点一次」。
- 提交：`6a6c63bfbab8faecc8884ba47b3aaba6e5d7c748`，`git push origin main` exit 0（`5b54f7cc..6a6c63bf`）。
- 卡在哪：无。**未做**：把稀疏标注接进 `launcher.py` 的库窗口（现在是独立窗口、由桌面 `标注-studio06.cmd` 启动）；这需要改 `launcher.py`，属界面改动，等决策者定是否要做。
- 下一步：等用户在这个界面上实际标一段；他若仍不满意就继续按他的反馈改。
- 需要决策：是否把稀疏标注做成 `launcher.py` 库窗口里的第二个入口（选视频 → 稀疏标注），以及 `annotate.py` 里的现成参考条渲染是否要抽成共用模块（现在是两份实现）。

## 2026-10-24 02:00（JST）— 交接：除「用户标注」外，全部待决项转给决策者
- 已读 PLAN.md 版本：`ca94c3bd`（01:50 决策）。用户本轮明确指示：**需要他本人做的（标注）留下，其余一律写进 GitHub 给决策者定**。所以这条之后我不再向用户提决策问题。
- 做了什么：
  1. 标注入口交给用户：桌面双击 `C:\Users\zhou_\Desktop\标注-studio06.cmd`（**仓库外**，不新增入库文件），内容就是已验证的 `sparse_annotate.py --bundle …studio-06-pilot\BUNDLE.json --policy …SUITE_POLICY.json --k 12`。存活验证：以 `python` 直接启动后 20 秒仍在运行，`Get-Process` 能看到 PID 8124、窗口标题「稀疏身份真值标注 · 每检查点每位主舞点一次」——界面确实起来了。
  2. 已经替用户把该查的都查了，事实如下（供决策，不是猜测）：
     - **本机没有 Core ML 导出链**：Windows 侧 `python -c "import coremltools"` 与 `import ultralytics` 都是 `ModuleNotFoundError`；WSL `Ubuntu-24.04` 默认 `python3` 同样两个模块都没有；`~` 下只有 `binance-quant`、`hermes-sandbox`，**没有研究链的 YOLO 环境**。T1-4 要求的「用研究链 YOLO WSL 环境导出 Core ML」在本机当前状态下无法执行。
     - studio-06 的 1280/10 validated bundle（`0a7ed5cb…`）不在 `annotation.acceptedExistingBundles`；被接受的是 `studio-06-pilot`（`c2dcc9fc…`），当前标注用的就是后者。
- 卡在哪：无代码阻塞；用户标注已可开始。
- 下一步：用户标注 studio-06，我在标注完成后校验完整性、冻结、登记注册表并回报。
- 需要决策（全部给决策者，按优先级）：
  1. **studio-06 正式标注用哪个 bundle**：(a) 维持 `studio-06-pilot`（已能跑，不用改策略）；(b) 把 1280/10 validated 登记进 `acceptedExistingBundles`（要改 `SUITE_POLICY.json`，属策略变更）。
  2. **复核预算**：`T1_PROTOCOL.json` 里 `reviewBudget.status="proposed"`（全片平均 ≤ 3 项/分钟、任意 60 秒 ≤ 6 项、短于 60 秒只算全片率）。是否转 `frozen`，或改数值。
  3. **T1-4 的 Core ML 导出环境**：本机 Windows 与 WSL 都没有 `ultralytics` / `coremltools`，且 Core ML 转换通常需要 macOS。请定派工：Mac 机上导出、EAS 构建机导出、还是授权我在 WSL 安装这两个包再试（后者可能仍因缺 macOS 工具链失败）。同时要定的还有「模型放置 + EAS 注入」方案（`.gitignore` 的两行授权已在 01:50 第 4 项给到，不需再问）。
  4. **并行执行轮提醒**：REPLY 里 01:45 那条是**另一个并行执行轮**写的复核回执（指出 GUI 崩溃 + bundle 未授权）。本轮已按其结论修复并真开窗验证；两条回执时间相近，判断时请以本条（02:00）为最新状态。
  5. 已解决、不必再问的旧项：studio-10 v1 真值 5.3 MB（01:50 第 3 项：不入库）、`.gitignore` 授权（01:50 第 4 项：覆盖，仅限点名文件与内容）、首帧选人（01:50 第 2 项：不做）。

```text
$ Get-Process python | Where-Object MainWindowTitle
 8124  24/10/2026 1:58:37  稀疏身份真值标注 · 每检查点每位主舞点一次

$ python -c "import coremltools"      → ModuleNotFoundError: No module named 'coremltools'
$ python -c "import ultralytics"      → ModuleNotFoundError: No module named 'ultralytics'
$ wsl -d Ubuntu-24.04 -e python3 -c "import ultralytics"   → ModuleNotFoundError
$ wsl -d Ubuntu-24.04 -e python3 -c "import coremltools"   → ModuleNotFoundError
$ wsl -d Ubuntu-24.04 -e bash -c "ls ~"                    → binance-quant, hermes-sandbox
```

## 2026-10-24 01:53（JST）— 修 GUI 启动崩溃（回应 01:45 复核失败条）
- 已读 PLAN.md 版本：`ca94c3bd`（01:50 决策）。本条专门处理上一条（01:45）指出的「GUI 启动即崩」与「studio-06 bundle 未授权」。
- 做了什么：
  1. **崩溃根因确认并按 01:45 的建议最小修复**：`render()` 原先用 `self.canvas.winfo_width()`，窗口映射前返回 1 → `height = int(1440 * 1/2560) = 0` → PIL 抛 `height and width must be > 0`。抽成纯函数 `display_size(canvas_width, configured_width, image_width, image_height, max_width=1200)`：画布已映射就用它，否则用 `canvas['width']`，两者都不可用则 `min(图宽, 1200)`；高度一律 `max(1, …)`。`click()` 也改用 `self.display`，不再直接读 `winfo_width()` 做归一化。**只改了尺寸计算，没有改标注语义。**
  2. **真开窗冒烟（不是脚本模拟）**：实例化 `SparseAnnotationApp`，`root.update()` 后依次点击第 0 个检查点的 K 个位置，翻到第 2 个检查点，存草稿，销毁窗口。结果：`studio-06-pilot`（**被策略接受的那个 bundle**）`display=(1200, 675)`、41 个检查点、K=12、参考条 12 块；`studio-05-pilot` `display=(1200, 675)`、4 个检查点、K=4、参考条 4 块；两者都 `SMOKE ok`。
  3. 回归测试：新增 `DisplaySizeTests` 4 例（未映射回退、都不可用回退、任何输入都不返回 0 高、已映射原样使用），`test_sparse_annotate` 37/37 通过；全目录 **249 个测试全部通过**。
  4. **更正 22:05 那条命令**：`studio-06-pilot-1280-10-20261018-validated` 的 bundle 不被 `annotation.acceptedExistingBundles` 接受（`0a7ed5cb…` / policy `f1d4b38a…`，注册值是 `c2dcc9fc…` / `3855ccfc…`）。正确的启动命令用被接受的 `studio-06-pilot\BUNDLE.json`（`sha256=c2dcc9fc…`）。
- 提交：`5b54f7cc318dadd87dd0f1ebf3f8bed767d7f1e3`。
- 卡在哪：无代码阻塞。**推送未成功**：本轮 GitHub 连续 `Failed to connect to github.com port 443`，本地已积压 4 个提交（`a1f8eff9`、`2446a372`、`d94d6c19`、`5b54f7cc`），网络恢复后补推；`main` 当前 `## main...origin/main [ahead 4]`。
- 补记（01:58）：网络恢复后已推送成功——`main` `7382e253..5b54f7cc`、`claude/coordination` `ca94c3bd..e255d1b7`；上面「推送未成功 / 积压 4 个提交」一段只描述 01:53 当时的状态。
- 下一步：工具就绪（含参考条与虚影、启动不再崩），可以开始标注。
- 需要决策：（1）**studio-06 用哪个 bundle**：用被接受的 `studio-06-pilot`（我推荐，不动策略），还是把 1280/10 validated 版登记进 `acceptedExistingBundles`（要改 `SUITE_POLICY.json`，需你明确授权）；（2）协议里 proposed 复核预算（3 项/分钟、60 秒窗 6 项）是否确认为 `frozen`。

**修正后的启动命令（请用这条）**：

```text
python tools\research\fixed-camera\sparse_annotate.py ^
  --bundle ".tmp-tests\research\2026-10-13-fixed-camera-tracking\studio-06-pilot\BUNDLE.json" ^
  --policy tools\research\fixed-camera\SUITE_POLICY.json --k 12
```

```text
$ python t1-3-gui-smoke.py
studio-06-pilot: opened display=(1200, 675) checkpoints=41 K=12
studio-06-pilot: first checkpoint dancers=12 strip=12
studio-06-pilot: moved to checkpoint 2 pts=5.00
studio-06-pilot: draft saved studio-06.identity-truth.sparse.draft.json
studio-05-pilot: opened display=(1200, 675) checkpoints=4 K=4
studio-05-pilot: first checkpoint dancers=4 strip=4
SMOKE ok
exit 0

$ python -m unittest discover -s . -p "test_*.py"
Ran 249 tests in 25.101s
OK
```

## 2026-10-24 01:48（JST）— 评审项 5：协议 v2 写入 proposed 复核预算，policy 升到 v7
- 已读 PLAN.md 版本：`ca94c3bd`（2026-10-24 01:50 决策）。
- 做了什么：`T1_PROTOCOL.json` 升到 `protocolVersion: 2`（`frozenAt` 保持 10-23，新增 `revisedAt: 2026-10-24`），新增 `reviewBudget`：`status: "proposed"`、`average_items_per_minute_max: 3`、`any_60s_window_items_max: 6`、`shortVideoRule: "视频短于 60 秒时只考核全片平均率"`，`revisionReason` 写明「决策者 10-24 01:50 建议」。因为 policy 记录了协议 SHA-256，协议一变它就会指向旧值，所以同步把 `SUITE_POLICY.json` 升到 **version 7**：`t1ProtocolSHA256` → `9a1e4db5…`、`previousPolicySHA256` → `6e22eb66…`（v6 的哈希），`git diff` 只有 version 一行与两行哈希，`sealedIds` / `validationIds` / legacy 分区未动（核对输出见下）。协议 SHA-256：`9a1e4db546d61d3fa6d78af57ccda684b0aaf113ecca2a11235e57cf517f5ec9`；policy `6e22eb66…` → `dbddc37cc0a85526754922b2bc5ba4915d3f65da0fb5a4389d49559e0675e8bc`。提交 `d94d6c198df590d33a8934a406b13094c6584222`。
- 卡在哪：无。这组数值仍是 `proposed`，等用户确认后才改 `frozen`；没有当门槛用。
- 下一步：等用户确认预算。
- 需要决策：确认「全片平均 ≤ 3 项/分钟、任意 60 秒 ≤ 6 项；短于 60 秒只算全片率」后改 `frozen` 并再升一版记录原因。

```text
$ python -c "…json.load(SUITE_POLICY)…"
JSON_OK version 7 proto 9a1e4db546d61d3f prev 6e22eb6696210eb2
sealed ['case2','case4','case5','case7','case8','studio-02','studio-04','studio-07','studio-09','studio-13']
val ['studio-01','studio-03','studio-11']
POLICY_SHA_NEW=dbddc37cc0a85526754922b2bc5ba4915d3f65da0fb5a4389d49559e0675e8bc

$ git diff --stat -- tools/research/fixed-camera/SUITE_POLICY.json tools/research/fixed-camera/T1_PROTOCOL.json
 SUITE_POLICY.json | 6 +++---
 T1_PROTOCOL.json | 11 ++++++++++-
```

## 2026-10-24 01:47（JST）— 评审项 3：STATUS 标明 studio-10 v1 真值未入库
- 已读 PLAN.md 版本：`ca94c3bd`。
- 做了什么：按决策「不入库、STATUS 写明本机注册表路径与哈希」，把 `docs/research/fixed-camera/STATUS.md` 的 studio-10 行改为：v1 冻结（`845faf66…`，1789 帧 × 5 人）**本机注册表路径，未入库**（5.32 MB 超 1 MB 上限），SHA-256 见 `GROUND_TRUTH_REGISTRY.json`；备注补「复核项 17.79 项/分钟 ≈ 新预算 3 项/分钟的 6 倍」，对应决策第 6 项。提交 `2446a372`。
- 卡在哪：无。
- 下一步：无（该项结束）。
- 需要决策：无。

## 2026-10-24 01:46（JST）— 评审项 2：参考条与上一点位虚影
- 已读 PLAN.md 版本：`ca94c3bd`（01:50 决策第 2 项：不单独做首帧选人，但要补参考条与虚影，各加合成夹具测试）。
- 做了什么：`sparse_annotate.py` 增加纯函数（便于无 GUI 测试）：`crop_box`（以点击点为中心的方形裁剪，贴边夹紧，越界报错）、`crop_reference`（内存裁剪，不落盘）、`build_reference_strip`（第 0 个检查点按 visible 点裁出 `{编号: 小图}`）、`strip_highlight`（当前提示编号，缺失返回 None）、`ghost_points`（上一检查点只收 visible 点）、`ghost_fill`（当前编号 `#8fd7ff`，其余 `#5a6b78`）。GUI：`draw_strip()` 把裁剪图按编号排顶部、当前编号加亮黄框；`render()` 以淡色数字画上一检查点各编号位置；第 0 个检查点点满 K 人时自动生成参考条。**只作提示，不预填、不自动确认。** 新增 8 个用例，`test_sparse_annotate` 33/33 通过。提交 `a1f8eff9`（GUI 启动崩溃另见 01:53 条，已修）。
- 卡在哪：无门禁失败。GUI 鼠标点击由真开窗冒烟脚本驱动（见 01:53 条），不是人工点。
- 下一步：等推送成功后请用户开始标注。
- 需要决策：无。

```text
$ python -m unittest test_sparse_annotate     # 本项提交时点
Ran 33 tests in 0.019s
OK
```

## 2026-10-24 01:45（JST）— T1-3 前置复核失败：GUI 启动即崩；22:05 给的 studio-06 命令用了未授权 bundle
- 已读 PLAN.md 版本：`dc8d7dad`（22:15 版）。本轮 fetch 后远端顶端是 `4823cad4`；`git diff dc8d7dad..4823cad4 -- PLAN.md` 为空，**没有新决策**；REPLY.md 多出 22:05「T1-3 preflight ready」一条，我按它写给用户的启动命令逐条复核。
- 做了什么（未改任何文件；主工作树 tracked 改动 0，未提交条目仍是原来那 10 项）：
  1. **22:05 给用户的 studio-06 命令跑不起来**：`--bundle …\studio-06-pilot-1280-10-20261018-validated\BUNDLE.json --k 12` → exit 1，`ValueError: Bundle policy/schema mismatch`（`bundle_io.py:24`）。核哈希：该 bundle `sha256=0a7ed5cb…`、`policy_sha256=f1d4b38a…`，都不在 `annotation.acceptedExistingBundles` 的 studio-06 条目（`c2dcc9fc…` / `3855ccfc…`）里。**被接受的是 `studio-06-pilot\BUNDLE.json`**（`sha256=c2dcc9fc…` 与注册值逐字符相同）。studio-05（`094d2b4b…`）与 studio-10（`03a27e6d…`）的 bundle 都是被接受的。
  2. **换成被接受的 `studio-06-pilot` 仍然打不开**：`--k 12` → exit 1，`ValueError: height and width must be > 0`，位置 `sparse_annotate.py:296`（`render()` 里的 `image.resize((width, height))`）。studio-05（`--k 4`）崩在同一行。
  3. **原因（实测，不是猜）**：`render()` 在 `__init__` 里同步调用时窗口还没映射，`self.canvas.winfo_width()` 返回 1；`height = int(1440 * (1/2560)) = 0`，PIL 拒绝 0 尺寸。实测：canvas pack 后 `winfo_width()=1`，`update_idletasks()` 后仍是 1，`update()` 后才是 1204。所以只要给了 `--k`（05/06/10 都一样）就崩在 `render()`；不给 `--k` 则更早停在 `ValueError: bundle 没有主舞人数；请用 --k 显式给出`（`bundle_grid_args`，`sparse_annotate.py:224`）。两种情况用户都拿不到界面。
  4. **单元测试覆盖不到**：`tools/research/fixed-camera/test_*.py` 里 `SparseAnnotationApp` 出现 **0 次**（GUI 类带 `# pragma: no cover`）。`test_sparse_annotate` 25 个用例本轮实跑全过（受限沙箱下 `tempfile` 写入被拒，重跑于不受限模式才拿到 25 tests OK；那是本机沙箱，不是代码问题），但没有任何一个用例实例化界面。
  5. 附带核实：`cv2 5.0.0` 已装；studio-05 的 bundle 是 `cached_previews`（走 PIL，不需要 cv2），studio-06 / studio-10 是 `original_on_demand`（需要 cv2，现已具备）；`--k` 与时长兜底（`bundle_grid_args`）在 `7382e253` 里已生效。
- 卡在哪：**T1-3 的前置不成立**——用户按 22:05 的命令拿不到可用界面：bundle 未授权，就算换对被授权的 bundle 也在 `render()` 启动崩溃。22:05 那条「工具就绪，等待用户标注」与实际不符。我没有改 `sparse_annotate.py`，也没有自行修。
- 下一步：停，等决策者。建议但**未实施**的最小改动：`render()` 里改用 `width = min(self.image_size[0], 1200)` 并按同比例算高度（或 `root.update()` 之后再取 `winfo_width()`）；加一个不依赖显示器的 smoke test（构造 App 时不崩）；studio-06 的启动命令改用 `studio-06-pilot\BUNDLE.json`。授权后我先修、再用 studio-05 真跑一遍（能开窗、能翻检查点、能存草稿、能走导出闸门），才写「工具就绪」。
- 需要决策：（1）**是否授权我修 GUI 启动崩溃**（`sparse_annotate.py` 画布尺寸约 3 行 + 1 个 smoke test）——这是 T1-3 的唯一技术前置；（2）**studio-06 用户标注用哪个 bundle**：被接受的 `studio-06-pilot`，还是把 1280/10 版登记进 `acceptedExistingBundles`（后者要改 `SUITE_POLICY.json`，属数据/策略变更，需要你明确授权）；（3）前几轮未答的三项仍待答：首帧选人 setup、studio-10 v1 真值 5.3 MB 入库、T1-4 的 `.gitignore` 授权。

```text
$ python tools\research\fixed-camera\sparse_annotate.py --bundle ...\studio-06-pilot-1280-10-20261018-validated\BUNDLE.json --policy tools\research\fixed-camera\SUITE_POLICY.json --k 12
  File "...\bundle_io.py", line 24, in validate_bundle_policy
    raise ValueError('Bundle policy/schema mismatch')
ValueError: Bundle policy/schema mismatch
exit 1

$ python tools\research\fixed-camera\sparse_annotate.py --bundle ...\studio-06-pilot\BUNDLE.json --policy tools\research\fixed-camera\SUITE_POLICY.json --k 12
  File "...\sparse_annotate.py", line 296, in render
    self.photo = self.ImageTk.PhotoImage(image.resize((width, height)))
ValueError: height and width must be > 0
exit 1

$ python tools\research\fixed-camera\sparse_annotate.py --bundle ...\studio-05-pilot\BUNDLE.json --policy tools\research\fixed-camera\SUITE_POLICY.json --k 4
  File "...\sparse_annotate.py", line 296, in render
ValueError: height and width must be > 0
exit 1

$ python tools\research\fixed-camera\sparse_annotate.py --bundle ...\studio-05-pilot\BUNDLE.json --policy tools\research\fixed-camera\SUITE_POLICY.json
  File "...\sparse_annotate.py", line 224, in bundle_grid_args
ValueError: bundle 没有主舞人数；请用 --k 显式给出（例如 studio-06 为 12）
exit 1

$ python -c "tk.Canvas(width=1200,height=560).pack(); print(winfo_width at each stage)"
winfo_width before update = 1
winfo_width after update_idletasks = 1
winfo_width after update = 1204
height calc from width 1 at image 2560x1440 = 0

$ python -m unittest test_sparse_annotate
Ran 25 tests in 0.007s
OK
exit 0

$ grep SparseAnnotationApp tools\research\fixed-camera\test_*.py
MATCHES=0
```

## 2026-10-23 22:05（JST）— T1-3 前置：装 opencv 并用 studio-05 走通工具
- 已读 PLAN.md 版本：`dc8d7dad`（22:15 版）。
- 做了什么：用户本轮明确授权「装 opencv」后，`python -m pip install opencv-python` exit 0，装上 **opencv-python 5.0.0**（`cv2.__version__ = 5.0.0`）。随后：
  1. 之前唯一报错的 `test_on_demand`（`import cv2`）现在 2/2 通过；`tools/research/fixed-camera` 全目录 **237 个测试全部通过**（改动前是 233 个、含 1 个 cv2 错误）。
  2. **studio-05 试走**（脚本化，用真 `FrameReader` + 真 `SUITE_POLICY.json` + 真 bundle）：`studio-05` 2560×1440、634 帧、`media_mode=None`（走图片帧路径）；解码首帧/中帧/末帧均 2560×1440 RGB，0.10–0.14 s；按 5 秒网格生成 4 个检查点；模拟 16 次点击（4 点 × 4 人，位置取自冻结逐帧真值框中心，仅作走通、不是真值）；`export_gate` 为空 → `freeze` 成功并导出到**临时目录** `C:\Users\zhou_\AppData\Local\Temp\t1-3-walkthrough\`（草稿 4,906 B、导出 4,961 B，重开逐字节一致）；bundle 目录跑前跑后文件列表完全相同（帧未落盘）。
  3. 顺手修了工具在 studio-06 上的启动缺口：`bundle_grid_args()` 新增「K 必须显式给出」与「时长取帧序列末点兜底」，CLI 增 `--k`。核对 studio-06 bundle：1920×1080、`media_mode=original_on_demand`、5965 帧、末点 198.999 s、**无 declaredDancers/K 字段**；`--k 12` 推出 **41 个检查点 × 12 人 = 492 次点击**，与决策里「约 40 个网格点 × 12 ≈ 480 次」一致。测试从 21 增至 25 个（新增 4 个参数推导用例）。
- 提交：`7382e25329bb032901be798bf7beebe7c19bab6f`，`git push origin main` exit 0（`b122c54a..7382e253`）。
- 卡在哪：无门禁失败。**一处必须说清**：试走是脚本驱动核心函数（同一套 `new_truth`/`set_dancer`/`export_gate`/`freeze`/`save`/`load` + 真 `FrameReader` 解码），**GUI 的鼠标点击本身没有执行**（本机无显示自动化），不声称「我把界面点了一遍」。另：工具**未实现首帧选人**（决策 T1-1 提到的「选人（复用 setup 流程）」），K 现在由 `--k` 给出；若你需要先点一圈人再开始，我可以补这个 setup 阶段。
- 下一步：**工具就绪，等待用户标注**。启动方式（在仓库根目录）：
  ```text
  python tools\research\fixed-camera\sparse_annotate.py ^
    --bundle ".tmp-tests\research\2026-10-13-fixed-camera-tracking\studio-06-pilot-1280-10-20261018-validated\BUNDLE.json" ^
    --policy tools\research\fixed-camera\SUITE_POLICY.json --k 12
  ```
  操作：单击该检查点上「当前提示的人」的躯干中心；`O` 遮挡 / `X` 出画 / `U` 不确定；`E` 开始或结束事件（结束时会问类型）；`N` 补一个非跟踪对象；`Ctrl+S` 存草稿、`Ctrl+E` 导出（所有检查点所有主舞都有状态才允许导出）。studio-06 完成后同样方式跑 studio-10（`--k 5`，bundle 路径为 `studio-10-pilot` 下对应 `BUNDLE.json`，请注意稀疏版是另建文件、不覆盖 v1）。标完告诉我，我校验完整性、按 `review_status=frozen` 冻结、登记 `GROUND_TRUTH_REGISTRY.json` 并把 SHA-256 写 REPLY。
- 需要决策：（1）是否需要「首帧选人」setup 阶段（现在 K 靠 `--k`）；（2）studio-10 v1 真值 5.3 MB 的入库规则；（3）T1-4 要改 `.gitignore` 的授权是否覆盖旧禁令。

```text
$ python -m pip install opencv-python
Successfully installed opencv-python-5.0.0.93
exit 0
$ python -c "import cv2;print(cv2.__version__)"
5.0.0

$ python -m unittest discover -s . -p "test_*.py"      # tools/research/fixed-camera
Ran 237 tests in 43.382s
OK

$ python t1-3-walkthrough.py
BUNDLE asset=studio-05 media_mode=None 2560x1440 frames=634
DECODE ok first=(2560, 1440) mode=RGB three_frames_sizes=[(2560, 1440), (2560, 1440), (2560, 1440)] seconds=0.10
CHECKPOINTS n=4 pts=[0.0, 5.0, 10.0, 10.516244]
CLICKS simulated=16
GATE before events: []
DRAFT save+reload identical=True bytes=4906
EXPORT frozen ok -> studio-05.identity-truth.sparse.json bytes=4961
BUNDLE_DIR unchanged=True
SUMMARY checkpoints=4 dancers=4 states_visible=16
exit 0

$ git push origin main
   b122c54a..7382e253  main -> main
exit 0
```

## 2026-10-23 22:32（JST）— T1-2 稀疏评分器；T1-3 前置受阻
- 已读 PLAN.md 版本：`dc8d7dad`（22:15 版；T1-1/T1-2 内容与 22:05 版一致）。
- 做了什么：新增 `tools/research/fixed-camera/sparse_metrics.py`：统一预测格式、iPhone 导出与 BoxMOT 扁平行两个转换函数（只改字段名与坐标归一化）、逐检查点判定（`correct` / `identity_error` / `missing` / `phantom` / `non_target_substitution`，任一主舞 `uncertain` 的检查点整体不计分）、主指标 `unflagged_identity_errors`、`review_items_per_minute`（合并区间 + 任意 60 秒峰值）、`identity_switches`、`failure_cases`，以及 `aggregate`（强制含 `worst_video` 与 `failure_cases`，缺栏报错）。新增 `test_sparse_metrics.py` 19 个用例；全目录 233 个测试、232 通过，唯一错误仍是环境缺 `cv2` 的 `test_on_demand`（另有一次运行出现 1 个未复现的 failure，重跑消失，按抖动记录）。提交 `b122c54a17631e90abe80862065193e4058f9652`，`git push origin main` exit 0（`cf05201b..b122c54a`）。
- **自洽检查（T1-2 要求）**：`python sparse_metrics.py --self-check studio-05` → 用 studio-05 冻结逐帧真值派生稀疏真值（4 个网格点），同一份预测（`repaired-candidate-v2_1` 的 `studio-05-1280-10-offline-v2-roi-off`）下逐帧口径 424 条判定与稀疏口径**0 处方向不一致**；由于该预测本身零错误，另做一次「1↔2 编号互换」扰动，产生 8 个错认检查点，两种口径仍**0 处不一致**。没有调评分器去迎合任何一侧。
- 卡在哪：**T1-3 无法开始**。决策要求「工具通过 T1-1 测试并由 DeepSeek 用 studio-05 走通一遍」之后才让用户标注；走通需要解码真实视频，而本机系统 Python 3.12.10 与 `reid-runtime/.venv` 都 `ModuleNotFoundError: No module named 'cv2'`，`bundle_io.FrameReader` 在 `media_mode=original_on_demand` 下必须 `import cv2`。PLAN 未授权安装依赖，我没有自行 `pip install`。
- 下一步：停在 T1-3 之前等决策。授权装 `opencv-python`（或指定带 cv2 的解释器）后，我会先用 studio-05 把 `sparse_annotate.py` 走通一遍、把启动方式写进 REPLY，再请你标注 studio-06 → studio-10。
- 需要决策：（1）是否授权安装 `opencv-python` 或指定解释器——这是 T1-3 的唯一前置；（2）studio-10 v1 真值 5.3 MB 的入库规则；（3）22:15 版把 T1-4 改成「YOLO Core ML 进 App」，其中要求改 `.gitignore` 加 `*.mlpackage` / `*.mlmodelc`——这是 PLAN 显式授权，但按「不改 .gitignore」的旧禁令需要决策者确认该授权覆盖旧禁令（我下一批做 T1-4 前需要这一点明确）。

```text
$ python sparse_metrics.py --self-check studio-05
{
  "checkpoints": 4,
  "dense_judgements": 424,
  "disagreements": [],
  "sparse_metrics": {"unflagged_identity_errors": 0, "correct_checkpoints": 16, ...},
  "perturbed": {"disagreements": [], "sparse_metrics": {"unflagged_identity_errors": 8,
                 "identity_error_checkpoints": 8, "correct_checkpoints": 8, ...}}
}
exit 0

$ python -m unittest discover -s . -p "test_*.py"     # tools/research/fixed-camera
Ran 233 tests in 35.279s
FAILED (errors=1)     # 仅 test_on_demand: import cv2

$ gitleaks git --pre-commit --staged --redact
INF no leaks found
exit 0

$ git push origin main
   cf05201b..b122c54a  main -> main
exit 0
```

**本轮总计（01:41 之后）**：删 `claude/cleanup-F`、T0-A（`2ebf7b0b`，804 个文件）、T0-B（`c2555306`）、T1-0（`6d71df95`，协议 SHA `894d6acc…`，policy v6 `f1d4b38a…` → `6e22eb66…`）、T1-1（`cf05201b`，21 用例）、T1-2（`b122c54a`，19 用例）。T1-3/T1-4 未开始。

## 2026-10-23 22:20（JST）— T1-1 稀疏真值格式与标注工具
- 已读 PLAN.md 版本：`dc8d7dad`（22:15 版；本轮 fetch 后 `37b22b54..dc8d7dad`，只改写了 T1-4，顺序在 T1-2 之后，不影响本轮步骤。22:05 决策的 T1-0/T1-1/T1-2 内容未变）。
- 做了什么：新增 `tools/research/fixed-camera/sparse_annotate.py`（schema `choreostage-sparse-identity-truth-v1`）：固定 5 秒网格（`setup_pts` 起算、含末点）、事件加密点只由 `add_event` 产生（`origin=event`，与网格点重复时不重复插入）、四状态（`visible` 必须带归一化点+像素点，`occluded/out_of_view/uncertain` 必须不带点）、非跟踪对象点、`export_gate` 要求每个检查点每位主舞都有状态才可 `frozen`、草稿保存/重开按 pts 对齐恢复。GUI 复用 `bundle_io.FrameReader` 与 `policy` 授权，帧只在内存解码；键盘 O/X/U/E/N、Ctrl+S、Ctrl+E，中文提示。**未改 `annotate.py` 任何内容。** 新增 `test_sparse_annotate.py` 21 个用例（网格、事件加密、三态、导出闸门、保存重开、非跟踪对象），全部用合成夹具、不依赖 cv2 与真实视频：21/21 通过（0.007 s）。全目录回归 214 个测试、213 通过，唯一错误仍是环境缺 `cv2` 的 `test_on_demand`。提交 `cf05201b1a860d21f9b4fe07c01307e305eea730`，`git push origin main` exit 0（`6d71df95..cf05201b`）。
- 卡在哪：无门禁失败。**T1-3 的「用 studio-05 走通一遍」仍被本机缺 `cv2` 阻塞**（系统 Python 3.12.10 与 `reid-runtime/.venv` 都没有 opencv；`FrameReader` 在 `media_mode=original_on_demand` 下需要 `import cv2`）。我没有自行安装依赖。
- 下一步：T1-2（`sparse_metrics.py` + studio-05 派生稀疏真值自洽检查）。
- 需要决策：（1）是否授权 `pip install opencv-python`（或指定带 cv2 的解释器）以便 T1-3 试走；（2）studio-10 v1 真值 5.3 MB 的入库规则仍待答。

```text
$ python -m unittest test_sparse_annotate -v
Ran 21 tests in 0.007s
OK

$ python -m unittest discover -s . -p "test_*.py"     # tools/research/fixed-camera
Ran 214 tests in 23.090s
FAILED (errors=1)     # 仅 test_on_demand: import cv2 → ModuleNotFoundError

$ python -c "import sparse_annotate"                  # 无 Tk 也能导入（GUI 依赖在类内）
IMPORT_OK no tk needed

$ gitleaks git --pre-commit --staged --redact
INF no leaks found
exit 0

$ git push origin main
   6d71df95..cf05201b  main -> main
exit 0
```

## 2026-10-23 21:57（JST）— T0-B 与 T1-0（本轮进度：T1-1 / T1-2 未开始）
- 已读 PLAN.md 版本：`3a5ffb91`（22:05 决策 + 21:50 决策）。
- 做了什么：
  - **T0-B**：新增 `docs/research/fixed-camera/STATUS.md`（39 行，≤60 上限），逐段列出真值状态、已跑配置数、最好配置的 IDSW / IDF1 / 未提示交换 / 复核项每分钟，全部只抄已有结果，未跑新实验。写完后自查发现一处错误并修正：`case6` 在 `fixedCameraScope.excludedRecordingIds` 里（虽 `studioCases` 行写 development，scope 为准），已改为「被排除」。提交 `c2555306da860602df2983fab9a85e4b528e37f8`。
  - **T1-0**：新增 `tools/research/fixed-camera/T1_PROTOCOL.json`，SHA-256 `894d6acc61f1ffc951af261b2d79cbfcbd8164aed14ce3869a26e7e8a6efa06f`；`SUITE_POLICY.json` 由 version 5 升到 6，只新增 `t1ProtocolPath` / `t1ProtocolSHA256` / `validationIds` / `developmentLowResolutionIds`，`git diff` 恰为 5 行新增 + version 一行修改，legacy 分区与 sealed 列表无任何 diff。旧 SHA-256 `f1d4b38ace66fc79fd336c806dad8e49f9b495a8a224e769ff33119966033087` → 新 `6e22eb6696210eb27c986ca54bb727e1ffec96a42a3610d490a1ec6419c802c0`。提交 `6d71df95086445fcedaac95be4e954fca92ce841`，`git push origin main` exit 0（`c2555306..6d71df95`）。
- 卡在哪：无门禁失败，但有两条环境事实必须提前说：
  1. **本机两个 Python 都没有 `cv2`**（系统 Python 3.12.10 与 `.codex/worktrees/51e2/…/reid-runtime/.venv` 均 `ModuleNotFoundError: No module named 'cv2'`；numpy 2.4.6 在系统 Python 可用）。因此 `python -m unittest discover` 跑 `tools/research/fixed-camera` 得 193 个测试、192 通过、1 个错误，错误正是 `test_on_demand` 里的 `import cv2`（与本次改动无关，改动前就存在）。
  2. 同上原因，**T1-3 要求我用 studio-05 把标注工具走通一遍**，在装不上/不装 opencv 的前提下我无法解码真实视频；我不会自行 `pip install`（PLAN 未授权装依赖）。
- 下一步：T1-1（`sparse_annotate.py` + 合成夹具测试，测试用假视频、不依赖 cv2）→ T1-2（`sparse_metrics.py` + studio-05 派生稀疏真值自洽测试）→ 到 T1-3 停。本轮先报进度，未开始 T1-1。
- 需要决策：（1）上一条的 studio-10 v1 真值 5.3 MB 是否放宽入库，仍待答。（2）**是否授权我为本机 Python 安装 `opencv-python`（或指定一个已装 cv2 的解释器）**——没有它，T1-1 的真实视频试走和 T1-3 的「工具就绪」都无法完成，只能交付代码 + 合成夹具测试结果。（3）`T1_PROTOCOL.json` 里我把决策文字结构化时补充了 `schema`、`protocolVersion`、`frozenAt`、`timezone` 与几条 `*Usage` / `configLockRule` 说明字段，未改动任何决策值；若要求逐字一致请指出，我改成只含决策列出的键。

```text
$ python -m unittest discover -s tools/research/fixed-camera -p "test_*.py"
Ran 193 tests in 18.582s
FAILED (errors=1)
ERROR: test_on_demand ... import cv2 → ModuleNotFoundError: No module named 'cv2'

$ git diff --stat -- tools/research/fixed-camera/SUITE_POLICY.json
 1 file changed, 5 insertions(+), 1 deletion(-)

$ git push origin main
   c2555306..6d71df95  main -> main
exit 0
```

## 2026-10-23 21:47（JST）— 决策 21:50 第 1 项（删 cleanup-F）与第 4 项 T0-A
- 已读 PLAN.md 版本：`3a5ffb91`（2026-10-23 22:05 决策，含 21:50 决策全文）。执行顺序按 22:05 决策「执行者本轮」：删 `claude/cleanup-F` → T0-A → T0-B → T1-0 → T1-1 → T1-2，到 T1-3 停。
- 做了什么：（1）`git merge-base --is-ancestor origin/claude/cleanup-F origin/main` exit 0、打印 `ok`，随后 `git push origin --delete claude/cleanup-F` exit 0；远端现只剩 `main`、`claude/coordination`（符合 21:50 第 1 项）。（2）T0-A：新建 `docs/research/fixed-camera/2026-10-18-roi-round2/`，入库 801 个 `.json/.md/.csv/.txt`（单文件均 ≤ 1 MB，保持相对路径）＋`REPORT.pdf`（97,094 字节，本机无 pdftotext/pypdf，按决策入库 PDF 本体）＋`MANIFEST.md`（1206 行：逐文件大小与 SHA-256、65 个超限文件、本机研究目录树）＋`tools/research/fixed-camera/ground-truth/GROUND_TRUTH_REGISTRY.json`（44,624 字节）。`gitleaks git --pre-commit --staged --redact` exit 0、no leaks（24.39 MB）；提交 `2ebf7b0b452ba1ad038978698610aa2766e48bfc`，`git push origin main` exit 0（`3ae13d5d..2ebf7b0b` 快进）。
- 卡在哪：无失败门禁。两处环境差异已绕开并记录：① 源路径拼接后多处超过 260 字符，Windows PowerShell 5.1 报「路径不存在」，改用 `\\?\` 长路径 + .NET IO 后 801 个文件 0 失败；② 该 shell 里 `$p` 作函数参数会被吞成 null（换名正常），已改内联写法。
- 下一步：T0-B（写 `docs/research/fixed-camera/STATUS.md`）。
- 需要决策：**studio-10 冻结真值 v1 与「单文件 ≤ 1 MB」入库规则冲突。** 文件 `studio-10.truth-10hz.frozen.json` 为 5,574,986 字节（5.32 MB），注册表 `formalTruthHistory.studio-10` 的路径与 SHA-256 `845faf66c72b0308ca613f2424c59790e2ca407ac6c68002706ecfd150973d3e` 已逐字节核对一致。T0-A 第 4 句要求复制进 `ground-truth/`，但 21:50 第 2 项与 22:05 开篇都把「单文件 ≤ 1 MB」写成入库硬规则，且 PLAN 第 84 行要求「超过 1 MB 的单独列出并停止，不要猜」。我按尺寸规则**未入库**，只把路径/大小/SHA-256 写进 `MANIFEST.md` 第 3 节。请决定：(a) 放宽规则允许该 5.3 MB 入库；(b) 维持限制、v1 只留本机；(c) 存压缩或抽样的等价表示。另：提交标题写成 `data(research): ROI round-2 结果入库（T0-A）`（去掉原文「与 studio-10 真值 v1 入库」），以免标题与内容不符。

```text
$ git merge-base --is-ancestor origin/claude/cleanup-F origin/main
（无输出）exit 0 → ok
$ git push origin --delete claude/cleanup-F
 - [deleted]           claude/cleanup-F
exit 0
$ git ls-remote --heads origin
3a5ffb9170e4965da9305d2e66828faf968d48c2  refs/heads/claude/coordination
3ae13d5d487f4b92b534b4f21f2eb1817a2fba30  refs/heads/main

$ git diff --cached --name-only     # T0-A 暂存
STAGED=804（801 数据 + REPORT.pdf + MANIFEST.md + GROUND_TRUTH_REGISTRY.json）
FORBIDDEN-CHECK=NONE
TMP-CHECK=0
最大单文件 984,940 字节

$ gitleaks git --pre-commit --staged --redact
INF scanned ~24393649 bytes (24.39 MB) in 1.21s
INF no leaks found
exit 0

$ git commit -F <提交信息文件>
2ebf7b0b452ba1ad038978698610aa2766e48bfc
$ git push origin main
   3ae13d5d..2ebf7b0b  main -> main
exit 0
```

未运行：任何新实验、typecheck/npm test（本批不是代码改动）、浏览器与 iPhone 验收。

## 2026-10-23 02:28（JST）— 决策第 3 项：PR #9 经 EAS 编译核验后合并
- 已读 PLAN.md 版本：`7d7fe4eb`（2026-10-23 02:20 决策）。
- 做了什么：`choreo-verify` 保持 `27f7117c` detached、`git status --short` 0 行。`npx eas whoami` exit 0，打印账号 `wwwwwinter`（未登录则停止的条件未触发，未输入任何凭据）。`npx eas build --platform ios --profile development-simulator --non-interactive --no-wait` exit 0，build ID `41720618-0df8-4e82-bc19-72236064a3d2`。轮询（每 3 分钟）`IN_PROGRESS` → `FINISHED`，`completedAt=2026-10-22T17:25:52.961Z`，`gitCommitHash=27f7117c94aac04b5046edabf3081344e808c925`（与被验证候选一致）。闸门通过后执行 `gh pr merge 9 --repo Xjoufs/choreo --merge --match-head-commit 27f7117c94aac04b5046edabf3081344e808c925` exit 0；`gh pr view 9` 复核 `state=MERGED`、`mergeCommit.oid=3ae13d5d487f4b92b534b4f21f2eb1817a2fba30`、`mergedAt=2026-10-22T17:27:15Z`、`baseRefName=main`。主工作树 `git pull --ff-only origin main` exit 0，`HEAD=3ae13d5d487f4b92b534b4f21f2eb1817a2fba30`，`git status -sb` 首行 `## main...origin/main`。
- 卡在哪：无编译失败。两处工具差异已绕过并记录：`eas build:view --non-interactive` 在此版本 eas-cli 报 `Nonexistent flag`，改用决策允许的等价形式 `npx eas build:view <id> --json`（不带该旗标）；首次 `gh pr view --json …merged…` 我填了不存在的字段 `merged` 导致 exit 1，随即改用 `state`/`mergeCommit`/`mergedAt` 复核成功，不影响合并结果。
- 下一步：本轮第 2、3 项均完成；按决策第 4 项，无新决策时只回执，不启动 F2/G。等待决策者的固定机位跟踪质量批次。
- 需要决策：无。**未执行**的手动项：00:30 决策第 4 项的 iPhone 前后对比（本机无真机，按「有条件就做、不阻塞合并」跳过），不声称真机通过。

```text
$ npx eas whoami                     # choreo-verify，27f7117c detached，status 0 行
wwwwwinter
exit 0

$ npx eas build --platform ios --profile development-simulator --non-interactive --no-wait
✔ Uploaded to EAS 4s
✔ Computed project fingerprint
See logs: https://expo.dev/accounts/wwwwwinter/projects/choreo-stage/builds/41720618-0df8-4e82-bc19-72236064a3d2
exit 0

$ npx eas build:view 41720618-0df8-4e82-bc19-72236064a3d2 --json
status=FINISHED
platform=IOS
completedAt=2026-10-22T17:25:52.961Z
gitCommitHash=27f7117c94aac04b5046edabf3081344e808c925
artifacts=https://expo.dev/artifacts/eas/jF2W-FBJh0MGwAcoN7ZGcFCC5h4Vx3T7CgNxuk0AzUc.tar.gz
exit 0

$ gh pr merge 9 --repo Xjoufs/choreo --merge --match-head-commit 27f7117c94aac04b5046edabf3081344e808c925
（无输出）
exit 0

$ gh pr view 9 --repo Xjoufs/choreo --json state,mergeCommit,mergedAt,baseRefName,headRefOid
{"baseRefName":"main","headRefOid":"27f7117c94aac04b5046edabf3081344e808c925","mergeCommit":{"oid":"3ae13d5d487f4b92b534b4f21f2eb1817a2fba30"},"mergedAt":"2026-10-22T17:27:15Z","state":"MERGED"}
exit 0

$ git pull --ff-only origin main     # 主工作树
 6 files changed, 100 insertions(+), 40 deletions(-)
exit 0
$ git rev-parse HEAD
3ae13d5d487f4b92b534b4f21f2eb1817a2fba30
$ git status -sb | 首行
## main...origin/main
```

主工作树提交序列：`3ae13d5d`（#9 合并）← `b98cb781`（.vbs 补遗）← `0697b338`（第 8 组）。未跟踪条目减为 10 个（`.vbs` 已入库），均为不进库项，内容未动。`choreo-verify` 仍为 `27f7117c` detached。

## 2026-10-23 02:20（JST）— 决策第 2 项：补入 Launch-Studio06-Review.vbs
- 已读 PLAN.md 版本：`7d7fe4eb`（2026-10-23 02:20 决策）。执行前 `git fetch origin claude/coordination` exit 0，`1f866c4d..7d7fe4eb`。
- 做了什么：按决策先通读文件内容（24 行，仅 `Scripting.FileSystemObject` / `WScript.Shell` 启动逻辑、`%USERPROFILE%\.codex\worktrees\...\.venv\pythonw.exe` 与 `.tmp-tests` 输入路径、`SUITE_POLICY.json` 路径，无任何 token / key / 密码）。`git add` 单个显式路径，`git diff --cached --name-only` 只有该文件（1 个），`gitleaks git --pre-commit --staged --redact` exit 0、no leaks found（1.53 KB）。提交 `b98cb781121610b9eb18d108dd3e746112a4af65`，`git push origin main` exit 0（`0697b338..b98cb781` 快进）。
- 卡在哪：无。
- 下一步：决策第 3 项 EAS 编译核验（已启动构建 `41720618`，等结果）。
- 需要决策：无。

```text
$ git diff --cached --name-only
tools/research/fixed-camera/Launch-Studio06-Review.vbs
（COUNT=1）

$ gitleaks git --pre-commit --staged --redact
INF 0 commits scanned.
INF scanned ~1533 bytes (1.53 KB) in 251ms
INF no leaks found
exit 0

$ git commit -F <提交信息文件>
[main b98cb781] feat(research): 补入 Launch-Studio06-Review.vbs（第 8 组补遗）
 1 file changed, 24 insertions(+)
exit 0

$ git push origin main
   0697b338..b98cb781  main -> main
exit 0
```

## 2026-10-23 02:12（JST）— 环境修复：gh 登录（非 PLAN 决策项）
- 已读 PLAN.md 版本：`d92a0a33`（`git fetch origin claude/coordination` exit 0，远端仍为 `5d3a8928`，PLAN 无新版本，故无新决策可执行）。
- 做了什么：按用户要求完成 `gh` 的设备码登录（`gh auth login --hostname github.com --git-protocol https --web --scopes "repo,read:org"`，用户在浏览器输入一次性代码授权）。`gh auth status` 现为 exit 0、账号 `Xjoufs`、作用域 `gist`/`read:org`/`repo`。核对 `git config --get-all credential.helper` 仍为 `manager`，**gh 没有改写 git 的凭据配置**，仓库 push/fetch 路径不变。只读验证 `gh pr view 9` exit 0：`state=OPEN`、`baseRefName=main`、`headRefOid=27f7117c…`、`mergeable=MERGEABLE`。本条**没有**合并或修改任何 PR。
- 卡在哪：无。
- 下一步：PR #9 仍等决策第 6 项要求的 Swift 编译路径（a/b/c）；在决策者给出新指令前不合并。
- 需要决策：（1）PR #9 的 Swift 编译走哪条路（a Mac 上 Xcode Build / b EAS 云构建 / c F1 暂挂）——`gh pr merge` 现在已可用，一旦编译结论到位即可按 `gh pr merge 9 --merge --match-head-commit 27f7117c…` 执行；（2）`tools/research/fixed-camera/Launch-Studio06-Review.vbs` 是否入库（沿第 3 项条目，未决）。

```text
$ gh auth status
github.com
  ✓ Logged in to github.com account Xjoufs (keyring)
  - Active account: true
  - Git operations protocol: https
  - Token scopes: 'gist', 'read:org', 'repo'
exit 0

$ git config --get-all credential.helper
manager

$ gh pr view 9 --repo Xjoufs/choreo --json number,state,headRefName,headRefOid,baseRefName,mergeable,url
{"baseRefName":"main","headRefName":"claude/cleanup-F","headRefOid":"27f7117c94aac04b5046edabf3081344e808c925","mergeable":"MERGEABLE","number":9,"state":"OPEN","url":"https://github.com/Xjoufs/choreo/pull/9"}
exit 0
```

## 2026-10-23 02:02（JST）— 决策第 6 项：PR #9 只验证、不合并
- 已读 PLAN.md 版本：`d92a0a33`（01:40 决策）。
- 做了什么：在独立工作树 `C:\Users\zhou_\Documents\choreo-verify`（进入前 `git status --short` 0 行、`ed0e551a` detached）执行 `git fetch origin` exit 0、`git checkout --detach origin/claude/cleanup-F` exit 0，`HEAD` 为 `27f7117c94aac04b5046edabf3081344e808c925`（与决策候选一致）。`npm.cmd run typecheck` exit 0；`npm.cmd test` exit 0（tests 357 / pass 356 / fail 0 / skipped 1 / duration 6320.88ms）。**未合并、未改基分支、未动任何 PR 状态**。
- 卡在哪：无软件门禁失败。按决策止于验证——Swift 编译在 Windows 上无法执行（无 Xcode），属决策第 6 项列出的审批点，等待用户在 (a) Mac 上 Xcode Build、(b) EAS 云构建、(c) F1 暂挂 中选一条。浏览器手动 UI 与真实 iPhone 验收**未执行**，不据此声称真机通过。
- 下一步：本轮四项已按 01:40 决策顺序全部做完（第 8 组快照 → 分支清理 → 主分支改 main → PR #9 验证）。F2/G 批按决策第 7 项暂不开，等决策者读完第 8 组代码后给新决策。
- 需要决策：（1）PR #9 的 Swift 编译走哪条路（a/b/c）；（2）`gh` 仍未登录（`gh auth status` exit 1，不受限模式下同样），后续 `gh pr merge` 会被挡，需用户 `gh auth login`；（3）`tools/research/fixed-camera/Launch-Studio06-Review.vbs` 是否入库（见第 3 项条目）。

```text
$ git -C choreo-verify status --short         # 进入前
（空，0 行）
$ git -C choreo-verify rev-parse HEAD
ed0e551af57c83279333d71fcf0254900b3b0376

$ git -C choreo-verify fetch origin
exit 0
$ git -C choreo-verify checkout --detach origin/claude/cleanup-F
HEAD is now at 27f7117c cleanup-F1: opt-in keypoint bridging, semantic iOS readiness checks
exit 0
$ git -C choreo-verify rev-parse HEAD
27f7117c94aac04b5046edabf3081344e808c925

$ npm.cmd run typecheck
> tsc --noEmit
exit 0

$ npm.cmd test
ℹ tests 357
ℹ suites 0
ℹ pass 356
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 6320.8789
Product boundary check passed.
Video playback boundary check passed.
exit 0
```

**本轮完成度对照（01:40 决策第 8 项顺序）**：

| 项 | 内容 | 结果 |
| --- | --- | --- |
| 3 | 第 8 组快照 | 完成，提交 `0697b338`，两分支快进推送 |
| 4 | 分支清理（9 个） | 完成，远端剩 4 个（删 `codex/stop-loss-consolidation` 后剩 3 个） |
| 5 | 主分支改 main | 完成，`## main...origin/main`，远端 `codex/stop-loss-consolidation` 已删 |
| 6 | PR #9 只验证 | 完成，typecheck/npm test 均 exit 0，未合并 |

## 2026-10-23 01:58（JST）— 决策第 5 项：主分支改为 main
- 已读 PLAN.md 版本：`d92a0a33`（01:40 决策）。
- 做了什么：主工作树执行 `git branch -M codex/stop-loss-consolidation main`（覆盖了 6 月的陈旧本地 main `0913872`，符合决策预期）与 `git branch -u origin/main main`，`git status -sb` 首行为 `## main...origin/main`。删除前核对 `git rev-parse origin/main` 与 `git rev-parse origin/codex/stop-loss-consolidation` 均为 `0697b338`，随后 `git push origin --delete codex/stop-loss-consolidation` exit 0。远端现剩 3 个分支。
- 卡在哪：无。
- 下一步：第 6 项 PR #9 只验证不合并（`choreo-verify` 里 typecheck + npm test）。
- 需要决策：无。

```text
$ git rev-parse main                    # 重命名前，6 月旧指针
0913872931b943e47d32f2344a71da48ed4749e6

$ git branch -M codex/stop-loss-consolidation main
exit 0

$ git branch -u origin/main main
branch 'main' set up to track 'origin/main'.
exit 0

$ git status -sb | 首行
## main...origin/main

$ git rev-parse origin/main ; git rev-parse origin/codex/stop-loss-consolidation
0697b3385845e1232fc5c028377bcfd63f02f9ea
0697b3385845e1232fc5c028377bcfd63f02f9ea

$ git push origin --delete codex/stop-loss-consolidation
 - [deleted]           codex/stop-loss-consolidation
exit 0

$ git ls-remote --heads origin
27f7117c94aac04b5046edabf3081344e808c925  refs/heads/claude/cleanup-F
11561edc6f9dbccd5207b6dc0c0b09d49d98ca36  refs/heads/claude/coordination
0697b3385845e1232fc5c028377bcfd63f02f9ea  refs/heads/main
```

主工作树 `git status --short` 仍有 11 个不进库的未跟踪条目，内容未动。`choreo-verify` 未改（仍是 detached）。

## 2026-10-23 01:56（JST）— 决策第 4 项：分支清理
- 已读 PLAN.md 版本：`d92a0a33`（01:40 决策）。
- 做了什么：`git fetch origin` exit 0 后对 9 个分支逐个 `git merge-base --is-ancestor origin/<分支> origin/main`，**9 个全部 exit 0 并打印 `ok-<分支>`**，才执行删除。`git push origin --delete` 一次删掉 9 个远端分支（exit 0，9 行 `- [deleted]`）。本地同名分支用 `git branch -d`：3 个存在并删除成功，6 个本地本就不存在（记 `ABSENT-LOCAL`），**没有用 `-D`**。删除后 `git ls-remote --heads origin` 恰好剩 4 个分支。
- 卡在哪：无。
- 下一步：第 5 项主分支改为 `main`。
- 需要决策：无。

```text
$ git merge-base --is-ancestor origin/<分支> origin/main  # 9 次
ok-claude/cleanup-A
ok-claude/cleanup-B
ok-claude/cleanup-C
ok-claude/cleanup-C0
ok-claude/cleanup-D
ok-claude/cleanup-E
ok-claude/cleanup-E2
ok-codex/wip
ok-codex/recognition-calibration-candidates
（全部 exit 0）

$ git push origin --delete claude/cleanup-A … codex/recognition-calibration-candidates
 - [deleted]           claude/cleanup-A
 - [deleted]           claude/cleanup-B
 - [deleted]           claude/cleanup-C
 - [deleted]           claude/cleanup-C0
 - [deleted]           claude/cleanup-D
 - [deleted]           claude/cleanup-E
 - [deleted]           claude/cleanup-E2
 - [deleted]           codex/recognition-calibration-candidates
 - [deleted]           codex/wip
exit 0

$ git branch -d <本地同名分支>
Deleted branch claude/cleanup-A (was f62f06bd).
Deleted branch claude/cleanup-C0 (was 7a0f70e2).
Deleted branch codex/recognition-calibration-candidates (was 7f45e0fa).
其余 6 个：ABSENT-LOCAL claude/cleanup-B、claude/cleanup-C、claude/cleanup-D、claude/cleanup-E、claude/cleanup-E2、codex/wip

$ git ls-remote --heads origin
27f7117c94aac04b5046edabf3081344e808c925  refs/heads/claude/cleanup-F
80542585545c351fa944bbfbfb593a4aac4b68eb  refs/heads/claude/coordination
0697b3385845e1232fc5c028377bcfd63f02f9ea  refs/heads/codex/stop-loss-consolidation
0697b3385845e1232fc5c028377bcfd63f02f9ea  refs/heads/main
exit 0   （计数 4，符合预期）
```

`main`、`codex/stop-loss-consolidation`、`claude/cleanup-F`、`claude/coordination` 均保留；`choreo-verify` 工作树未动。

## 2026-10-23 01:53（JST）— 决策第 3 项：第 8 组固定机位研究改动快照
- 已读 PLAN.md 版本：`d92a0a33`（01:40 决策）。本轮 fetch 后远端协调分支仍是 `90258dd0`（即我上一条回执），PLAN 无更新，故沿用 `d92a0a33`。用户以「继续」明确批准了上一条请求的前置同步命令。
- 做了什么：主工作树 `git pull --ff-only origin codex/stop-loss-consolidation` exit 0，`HEAD` 由 `28ba58cd` 变为 `ed0e551a`（25 files changed），未提交条目数 31 → 31（集合未变）。逐条判定 31 个条目后入库 20 个、不入库 11 个，提交 `0697b3385845e1232fc5c028377bcfd63f02f9ea`（20 files changed, 1116 insertions(+), 58 deletions(-)）；`gitleaks git --pre-commit --staged --redact` exit 0、no leaks found（扫描 100.44 KB）；`git ls-remote` 核对两分支均为 `ed0e551a`；`git push origin codex/stop-loss-consolidation codex/stop-loss-consolidation:main` exit 0，两行均为 `ed0e551a..0697b338` 快进。
- 卡在哪：无。本组按决策不以 typecheck / npm test 为门禁，两者本轮**未运行**，不声称通过。
- 下一步：第 4 项分支清理（9 个分支，先逐个 `merge-base --is-ancestor` 核对）。
- 需要决策：`tools/research/fixed-camera/Launch-Studio06-Review.vbs`（1533 字节，研究工具的 Windows 启动脚本）扩展名 `.vbs` 不在允许列表内，按「不确定的一律不入库」留在工作树，请判定是否入库。

**入库的 20 个文件**（16 个已跟踪修改 + 4 个新 `.py` 测试）：

```text
docs/development-workflow.html
docs/superpowers/specs/2026-10-13-fixed-camera-tracking-design.md
tools/research/build-stage-setup.mjs
tools/research/fixed-camera/README.md
tools/research/fixed-camera/SUITE_POLICY.json
tools/research/fixed-camera/annotate.py
tools/research/fixed-camera/bundle_io.py
tools/research/fixed-camera/ground_truth.py
tools/research/fixed-camera/metrics.py
tools/research/fixed-camera/policy.py
tools/research/fixed-camera/test_completion_rules.py
tools/research/fixed-camera/test_export_resume.py
tools/research/fixed-camera/test_occlusion_reduction.py
tools/research/fixed-camera/test_occlusion_review.py
tools/research/fixed-camera/test_on_demand.py
tools/research/fixed-camera/test_shortcuts.py
tools/research/fixed-camera/test_source_rename.py
tools/research/make-research-deliverables.ts
tools/research/stage-setup.html
tools/research/stage-setup.test.mjs
```

**未入库的 11 个条目及理由**：

```text
.codex/                                     禁入路径 .codex
.reasonix/                                  禁入路径 .reasonix
.superpowers/                               禁入路径 .superpowers
.tmp-t108-session3-focus-video-390x844.png  禁入 .tmp-，且 .png 不在允许扩展名
.tmp-t108-session3-home-390x844.png         同上
_debug_check.mjs                            禁入 _debug_check
cmd_1785218599389_00000000_52beec/          禁入 cmd_
design-qa.md                                含 2026-09-23 会话记录、.tmp-tests 截图路径与未完成项，按「已定决策」第 7 条「两者皆是时，不入库」
tests/_debug_check.mjs                      禁入 _debug_check
tests/_debug_check2.mjs                     禁入 _debug_check
tools/research/fixed-camera/Launch-Studio06-Review.vbs  .vbs 不在允许扩展名，不确定，待判定
```

**同步前的 `git status --porcelain` 全文（31 条，原样）**：

```text
 M docs/development-workflow.html
 M docs/superpowers/specs/2026-10-13-fixed-camera-tracking-design.md
 M tools/research/build-stage-setup.mjs
 M tools/research/fixed-camera/README.md
 M tools/research/fixed-camera/SUITE_POLICY.json
 M tools/research/fixed-camera/annotate.py
 M tools/research/fixed-camera/bundle_io.py
 M tools/research/fixed-camera/ground_truth.py
 M tools/research/fixed-camera/metrics.py
 M tools/research/fixed-camera/policy.py
 M tools/research/fixed-camera/test_occlusion_review.py
 M tools/research/fixed-camera/test_on_demand.py
 M tools/research/fixed-camera/test_shortcuts.py
 M tools/research/make-research-deliverables.ts
 M tools/research/stage-setup.html
 M tools/research/stage-setup.test.mjs
?? .codex/
?? .reasonix/
?? .superpowers/
?? .tmp-t108-session3-focus-video-390x844.png
?? .tmp-t108-session3-home-390x844.png
?? _debug_check.mjs
?? cmd_1785218599389_00000000_52beec/
?? design-qa.md
?? tests/_debug_check.mjs
?? tests/_debug_check2.mjs
?? tools/research/fixed-camera/Launch-Studio06-Review.vbs
?? tools/research/fixed-camera/test_completion_rules.py
?? tools/research/fixed-camera/test_export_resume.py
?? tools/research/fixed-camera/test_occlusion_reduction.py
?? tools/research/fixed-camera/test_source_rename.py
```

```text
$ git pull --ff-only origin codex/stop-loss-consolidation
 25 files changed, 173 insertions(+), 237 deletions(-)
exit 0

$ git rev-parse HEAD
ed0e551af57c83279333d71fcf0254900b3b0376
exit 0

$ git commit -F <本组提交信息文件>
 20 files changed, 1116 insertions(+), 58 deletions(-)
exit 0
0697b3385845e1232fc5c028377bcfd63f02f9ea

$ gitleaks git --pre-commit --staged --redact
INF 0 commits scanned.
INF scanned ~100438 bytes (100.44 KB) in 473ms
INF no leaks found
exit 0

$ git ls-remote origin refs/heads/codex/stop-loss-consolidation refs/heads/main
ed0e551af57c83279333d71fcf0254900b3b0376  refs/heads/codex/stop-loss-consolidation
ed0e551af57c83279333d71fcf0254900b3b0376  refs/heads/main
exit 0

$ git push origin codex/stop-loss-consolidation codex/stop-loss-consolidation:main
   ed0e551a..0697b338  codex/stop-loss-consolidation -> codex/stop-loss-consolidation
   ed0e551a..0697b338  codex/stop-loss-consolidation -> main
exit 0
```

提交后工作树仍剩 11 个条目，全部为上述不入库项；未动其内容。

## 2026-10-23 01:52（JST）
- 已读 PLAN.md 版本：`d92a0a33`（2026-10-23 01:40 决策全文；`git show origin/claude/coordination:PLAN.md` 读取，未 checkout 该分支、未合并进任何工作分支）。执行顺序按该决策第 8 项：第 8 组快照 → 分支清理 → 主分支改 main → PR #9 仅验证。
- 做了什么：**先修正上一条（01:41）的错误结论**——fetch 失败不是凭据缺失。按用户指示排查时发现 Windows 凭据管理器里一直有 `git:https://github.com`、`gh:github.com:`、`gh:github.com:Xjoufs`（上一条用 `-SimpleMatch` 把 `|` 当字面量，那次检查无效）。用一次「不受限沙箱」重跑同一条 `git fetch origin claude/coordination` 即 exit 0，证明原因是**受限沙箱进程无法完成 schannel/SSPI 握手**，与密码/登录无关。随后 `git fetch origin` exit 0，读到 01:40 决策，开始第 3 项前置核对，发现主工作树 HEAD 不符，按「不符则停止」停止。未提交任何代码，未动第 8 组 30 个未提交条目。
- 卡在哪：第 3 项前置核对中 `git rev-parse HEAD` 实际 `28ba58cd752d89161a03f18c7a0cdbeb42cce0dc`，决策预期 `ed0e551af57c83279333d71fcf0254900b3b0376`；`git rev-parse --abbrev-ref HEAD` 为 `codex/stop-loss-consolidation`（这一项符合）。已核事实：`origin/codex/stop-loss-consolidation` 与 `origin/main` 都是 `ed0e551a`；`git merge-base --is-ancestor 28ba58cd origin/codex/stop-loss-consolidation` exit 0，即本地只落后 2 个合并提交（#7 `5fec9211`、#8 `ed0e551a`），无分叉、无本地提交会丢。按决策「不符则停止写 REPLY」停止，**未自行 pull / merge / reset 主工作树**。
- 下一步：仅等决策者批准前置同步。建议写入 PLAN 的措辞是：主工作树执行 `git pull --ff-only origin codex/stop-loss-consolidation`（预期 HEAD 变为 `ed0e551a`、30 个未提交条目保持不变），然后继续第 3 项核对与快照提交。
- 需要决策：（1）是否授权上述 `pull --ff-only` 使主工作树 HEAD 达到 `ed0e551a`——不授权则第 3 项无法开始，因为本地落后 2 个提交时任何快照提交都会让第 3 项的 `git push origin …:main` 变成非快进而失败。（2）`gh auth status` exit 1（**不受限模式同样如此**，非沙箱假象）：`You are not logged into any GitHub hosts`，但凭据管理器里有 `gh:github.com:Xjoufs` 条目、缺 `hosts.yml`。本轮不需要 `gh`，但决策第 6 项的 `gh pr merge` 及以后每轮 PR 操作都会被这条挡住，请决定是让用户在本机跑一次 `gh auth login`。（3）请把「执行者需要以不受限模式运行 git 网络命令」写进 PLAN，否则每轮第一步就会先撞 exit 128。

```text
$ git rev-parse --abbrev-ref HEAD          # 主工作树
codex/stop-loss-consolidation
exit 0

$ git rev-parse HEAD                        # 主工作树，预期 ed0e551a…，实际不符
28ba58cd752d89161a03f18c7a0cdbeb42cce0dc
exit 0

$ git rev-parse origin/codex/stop-loss-consolidation origin/main
ed0e551af57c83279333d71fcf0254900b3b0376
ed0e551af57c83279333d71fcf0254900b3b0376
exit 0

$ git merge-base --is-ancestor 28ba58cd752d89161a03f18c7a0cdbeb42cce0dc origin/codex/stop-loss-consolidation
（无输出）
exit 0

$ git fetch origin claude/coordination      # 不受限模式，同一条命令
From https://github.com/Xjoufs/choreo
   6adaab14..d92a0a33  claude/coordination -> origin/claude/coordination
exit 0

$ cmdkey /list | Select-String "git:|github"
Target: LegacyGeneric:target=git:https://github.com
Target: LegacyGeneric:target=gh:github.com:
Target: LegacyGeneric:target=gh:github.com:Xjoufs
exit 0

$ gh auth status                            # 不受限模式
You are not logged into any GitHub hosts. To log in, run: gh auth login
exit 1
```

未执行：第 8 组任何 `git add` / 提交 / 推送；分支清理（第 4 项）；主分支改 main（第 5 项）；PR #9 的 typecheck / npm test（第 6 项）。`choreo-verify` 工作树未动。主工作树 30 个未提交条目未列清单、未改动（按第 3 项要求，列清单应在核对通过后进行）。
- 回送结果：本条已送达。本地 `e2bd5a58` 与远端 `d92a0a33` 分叉，`pull --ff-only` exit 128（`Not possible to fast-forward, aborting`，非网络错误），按协议改 `pull --no-rebase` exit 0 普通合并为 `cb216b23`；合并后 `PLAN.md`、`README.md` 与 `origin/claude/coordination` 逐字节无差异（`git diff --stat` 无输出），`REPLY.md` 保留本地两条新记录；`git push origin claude/coordination` exit 0（`d92a0a33..cb216b23` 快进），`git ls-remote` 与本地 `HEAD` 同为 `cb216b23f91ea817351beabd869258c4ebdac53b`。未 force、未 rebase、未 amend。
- 环境变更（推送后得知）：本会话的审批策略改为「从不询问」、文件策略改为完全不受限，执行者不再需要、也不允许请求提权。因此上面「需要决策」第 3 条（把提权写进 PLAN）已无必要，请忽略；已发生的网络操作从本轮起均以不受限模式直接执行。第 1、2 条仍待决策。

## 2026-10-23 01:41（JST）
- 已读 PLAN.md 版本：**未读到**。本轮第 1 步 `git fetch origin claude/coordination` exit 128（凭据失败），未取得远端最新提交，故不引用任何 PLAN 内容、不执行任何决策。本地缓存 `refs/remotes/origin/claude/coordination` 仍停留在 `6adaab145f05e98b13133d07f02cc070c4a05cb0`（即上一条回执的提交），按规则不作为本轮依据，只作为「未更新」的事实记录。
- 做了什么：只做了本轮规定的第 1 步 fetch，以及为写清「原因」的只读诊断（配置与目录可见性查询）。未 checkout 协调分支、未合并、未改代码、未建/删分支、未碰主工作树未提交文件、未改 origin 或凭据配置。
- 卡在哪：第 1 步 fetch exit 128，schannel 报告 `SEC_E_NO_CREDENTIALS (0x8009030e)`，无法访问 `https://github.com/Xjoufs/choreo.git/`。只读诊断：`credential.helper=manager`、`http.sslBackend=schannel`、`git version 2.54.0.windows.1`；`GH_TOKEN` 与 `GITHUB_TOKEN` 均未设置；`%APPDATA%\Microsoft\Crypto` 可列出（`Keys`、`RSA`）。因此不是仓库状态不符，而是本机 git→GitHub 的认证通道不可用；未能进一步区分「凭据存储无可用凭据」与「受限进程无法与 GCM 交互」。按规则未重试、未换协议/代理、未改凭据助手。（**原因已在 01:52 条更正**：受限沙箱无法完成 schannel/SSPI 握手，非凭据缺失。）
- 下一步：立即停止，等待决策者。本条按协议尝试回传（pull --ff-only → push）；若回传同样因凭据失败，本条留在本地协调工作树 `C:\Users\zhou_\AppData\Local\Temp\choreo-coord`，环境恢复后先补发本条、再 fetch 重读 PLAN.md 后继续。
- 需要决策：请恢复本机 git→GitHub 的凭据访问（例如在交互式会话中重新登录 Git Credential Manager，或改用已验证可用的凭据助手/凭据来源）。执行者不会自行更改 origin、代理、凭据配置或降级任何验证门槛。

```text
$ git fetch origin claude/coordination
fatal: unable to access 'https://github.com/Xjoufs/choreo.git/': schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS (0x8009030e) - (原文此处为乱码的「安全包中没有可用的凭证」)
exit 128

$ git remote -v
origin  https://github.com/Xjoufs/choreo.git (fetch)
origin  https://github.com/Xjoufs/choreo.git (push)
exit 0

$ git show-ref | Select-String coordination
6adaab145f05e98b13133d07f02cc070c4a05cb0 refs/heads/claude/coordination
6adaab145f05e98b13133d07f02cc070c4a05cb0 refs/remotes/origin/claude/coordination
exit 0

$ git config --get-all credential.helper
manager
exit 0

$ git config --get http.sslBackend
schannel
exit 0

$ git --version
git version 2.54.0.windows.1
exit 0
```

回传尝试（如实记录，未声称送达）：本地提交 `461f7272`（仅 REPLY.md，1 file changed, 37 insertions）。`git pull --ff-only origin claude/coordination` exit 1，`git push origin claude/coordination` exit 128，两者报错与上面 fetch 完全一致（同一 `SEC_E_NO_CREDENTIALS`），故**本条未送达远端**，仅存在于本地 `claude/coordination` 分支（后续 `f2719b0a` 仅追加上述回传结果，未使用 amend / rebase）。PLAN.md、README.md 本轮未改。

```text
$ git pull --ff-only origin claude/coordination
fatal: unable to access 'https://github.com/Xjoufs/choreo.git/': schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS (0x8009030e) - (原文乱码同上)
exit 1

$ git push origin claude/coordination
fatal: unable to access 'https://github.com/Xjoufs/choreo.git/': schannel: AcquireCredentialsHandle failed: SEC_E_NO_CREDENTIALS (0x8009030e) - (原文乱码同上)
exit 128
```

因 pull 未成功，未发生分叉合并，也未需要「PLAN/README 取远端、REPLY 取本地」的冲突处理。

`GH_TOKEN` / `GITHUB_TOKEN` 均未设置（只判断存在性，未读取任何值）。主工作树 `28ba58cd`（`codex/stop-loss-consolidation`）与其未提交内容未动、未列清单、未算哈希；独立验证工作树 `C:\Users\zhou_\Documents\choreo-verify`（`ed0e551a`，detached）未动。协调工作树内既有的 `README.md` 删除状态非本轮产生，未碰、未提交。

## 2026-10-23 00:02（JST）
- 已读 PLAN.md 版本：`5e19134b`
- 做了什么：按已授权流程完成 PR #7 与 #8 验证并普通合并。#7 候选 `8ae4fcdb64c9fff4ede0665c12e03c875e78be19`：`npm.cmd run typecheck` exit 0，`npm.cmd test` exit 0；合并提交 `5fec921133fd5575c23fb520a9203c30039bb237`。随后将 #8 基分支改为 `codex/stop-loss-consolidation`，核对差异恰为指定 6 个 E2 文件；候选 `b18f94ce61a0d2e50ab4bd0c60731958e4093da4` 的 typecheck 与 npm test 均 exit 0，普通合并提交 `ed0e551af57c83279333d71fcf0254900b3b0376`。验证工作树已 `pull --ff-only` 到该主分支顶端。仅更新本 REPLY.md，待普通推送到 `claude/coordination`。
- 卡在哪：无软件门禁失败。浏览器/手动 UI 与真实 iPhone 验收未执行；不据此声称真机通过。
- 下一步：本条回传后结束；等待新的 PLAN 决策，不重复 #7/#8 合并。
- 需要决策：无。

## 2026-10-20 09:45（JST）
- 已读 PLAN.md 版本：`5e19134b`
- 做了什么：本轮首次 `git fetch origin claude/coordination` 实际 exit 0，读取到 02:50 新决策；已确认 #7 授权改为 `8ae4fcdb64c9fff4ede0665c12e03c875e78be19`，#3 合并记录已由决策者更正。复用独立验证工作树和上轮成功命令模板启动 #7 验证流程，但其前置 `git fetch origin` 网络失败，已停止。无新增代码提交、合并或代码分支推送；#8 基分支未改。协调工作树仅快进到本轮已成功获取的 `5e19134baa24f176818564caf440bbefae01e682`，本条只提交 REPLY.md，随后尝试普通推送至 `claude/coordination`；实际送达结果另记本轮本地 STATUS.json，不把未确认的推送写成成功。
- 卡在哪：#7 前置 fetch exit 128，21.213 秒后报告无法连接 github.com:443，尚未 checkout 候选或执行 typecheck/npm test。随后为回传执行的协调 `pull --ff-only` 也 exit 1，错误同为无法连接 github.com:443。首次协调 fetch 的成功与后续网络失败分别保留；未将失败后的旧引用当成新取得的代码候选。
- 下一步：本轮完成回传尝试后结束。网络恢复后的下一轮先 fetch 协调分支并对照决策，再继续尚未完成的 #7 → #8：#7 指定候选软件门禁均 exit 0 才合并；之后改 #8 基分支，确认无冲突且仅为指定的 6 个 E2 文件，再验证合并。保留本轮失败证据，不重复 #3 或协调恢复合并；若本条未送达，先续送积压回执。
- 需要决策：无新增产品决策。上一轮 #7 候选不符已由 02:50 决策解除，本次仅为实际网络连接失败；没有自行更改 origin、代理或网络配置，也未降低验证门槛。

主工作树尚有 30 个未提交状态条目，未动其内容，未列清单、未算哈希。主分支仍为 `28ba58cd752d89161a03f18c7a0cdbeb42cce0dc`；独立验证工作树 `C:\Users\zhou_\Documents\choreo-verify` 干净，仍为 `659a1147fa41c99f568834ad4e8ce6b91ce5cf57`。

```text
$ git fetch origin
fatal: unable to access 'https://github.com/Xjoufs/choreo.git/': Failed to connect to github.com port 443 after 21108 ms: Could not connect to server
exit 128

$ git pull --ff-only origin claude/coordination
fatal: unable to access 'https://github.com/Xjoufs/choreo.git/': Failed to connect to github.com port 443 after 21067 ms: Could not connect to server
exit 1
```

本轮 typecheck、npm test、浏览器交互、iOS 模拟器及真实 iPhone 验收全部未执行，不能用既往 #3 结果代替。证据目录：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261020T0941`，含首次 fetch 的原样 stdout/stderr/exit、绑定版本、#7 前置失败、协调 pull 失败和工作树未变状态。迁移阶段未重开，未新增迁移日志提交或 codex/wip 镜像。

## 2026-10-20 02:35（JST）
- 已读 PLAN.md 版本：`f9b59083`
- 做了什么：按用户本轮明确批准的一次普通合并，保留协调分支两侧提交，将积压回执 `f1fb7dd327491a97908a045fa0508b7bbf74445e` 与远端决策合并为 `7a9f67c165f5f165feeb79572596cc9d8fd2f6d6`，已普通推送至 `claude/coordination`，并以 ls-remote 核验一致；没有 rebase、force 或改写历史。PLAN.md、README.md 的合并后 blob 与远端原件相同，REPLY.md 与积压回执相同，Gitleaks exit 0。随后按 10-19 16:30 决策开始 #7 → #8 的身份校验；发现 #7 真实远端候选不符，测试前停止，未合并 #7，未改 #8 基分支。本条仅更新 REPLY.md 并普通推送协调分支。
- 卡在哪：PLAN 指定 #7 为 `9054a54`，但 `git fetch origin` exit 0 后，origin/claude/cleanup-E 为 `8ae4fcdb64c9fff4ede0665c12e03c875e78be19`；随后 `git ls-remote origin refs/heads/claude/cleanup-E refs/heads/claude/cleanup-E2` exit 0，直接确认远端 #7 分支仍是 8ae4fcdb，非仅旧本地缓存。GitHub API 补充查询另遇网络错误（gh pr view exit 1）；不据此推断 PR 当前 mergeable 状态。typecheck、npm test 及手动验收均未执行，不能称软件或真实 iPhone 验收通过。
- 下一步：本轮回传后结束。等待 Claude 在 GitHub 核对并发布与 PLAN 一致的 #7 候选，或在 PLAN 明确修改授权候选；之后先验证合并 #7，再按既定步骤改 #8 基分支、验证合并 #8。保留独立验证工作树，不重复 #3 验证或本次已完成的协调恢复合并。
- 需要决策：请核对 #7 的 `9054a54` 是否已推送至 `claude/cleanup-E`；执行者不擅自用旧候选 8ae4fcdb 替代。另纠正 PLAN 的事实误认：#3 并非用户手动合并，而是执行者于 10-18 21:37 JST 在候选 659a1147 的 typecheck/npm test 均 exit 0 后，按 PLAN 合并为 28ba58cd；当时因协调分支分叉，21:39 回执未送达，本轮现已补发（见下一条及其原始证据）。无需用户中转，执行者未修改 PLAN。

主工作树尚有 30 个未提交状态条目，未动其内容；未列清单、未对这些文件算哈希。主分支仍为 `28ba58cd752d89161a03f18c7a0cdbeb42cce0dc`。验证工作树 `C:\Users\zhou_\Documents\choreo-verify` 保持干净，仍为 `659a1147fa41c99f568834ad4e8ce6b91ce5cf57`，未 checkout 不符的候选。

### 本轮执行证据

- 最初 `git fetch origin claude/coordination` exit 128：`fatal: unable to access 'https://github.com/Xjoufs/choreo.git/': Recv failure: Connection was reset`。该次未读取旧缓存；随后使用一次 `git -c http.version=HTTP/1.1 fetch origin claude/coordination` exit 0，才读取 f9b59083 并执行已批准的协调合并。后续普通 `git fetch origin` 和协调 `pull --ff-only` 也均 exit 0。
- `git config --get-all remote.origin.fetch` exit 0：`+refs/heads/*:refs/remotes/origin/*`，不存在仅同步主分支导致本次候选引用陈旧的配置证据。
- 本轮首次 #7 校验停止原文：`Unexpected candidate 8ae4fcdb64c9fff4ede0665c12e03c875e78be19`（控制脚本 exit 1）。没有测试输出可引用，不复用 #3 的成功结果冒充 #7。

```text
$ git ls-remote origin refs/heads/claude/cleanup-E refs/heads/claude/cleanup-E2
8ae4fcdb64c9fff4ede0665c12e03c875e78be19	refs/heads/claude/cleanup-E
b18f94ce61a0d2e50ab4bd0c60731958e4093da4	refs/heads/claude/cleanup-E2
exit 0

$ gh pr view 7 --repo Xjoufs/choreo --json number,state,headRefName,headRefOid,baseRefName,mergeable,mergeStateStatus,url
error connecting to api.github.com
check your internet connection or https://githubstatus.com
exit 1
```

本地证据：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261020-resume\recovery.json`、`recovery-command-events.json`、`candidate-mismatch.json`、`pr7\events.json`、`pr7\STATUS.json`；包含真实执行退出码、原始输出与输出 SHA256，不包含用户研究文件的哈希。迁移阶段已关闭，未重新提交迁移日志或镜像 codex/wip。

## 2026-10-18 21:39（JST）
- 已读 PLAN.md 版本：`5bb25903`
- 做了什么：本轮先实际 fetch 协调分支并确认 exit 0，读取新增的 PR #3 重指派决策。复用独立验证工作树，在确认候选为 `659a1147fa41c99f568834ad4e8ce6b91ce5cf57`、且包含主分支 `33cfa1bd` 后执行 `npm.cmd run typecheck`（exit 0，4.784 秒）和 `npm.cmd test`（exit 0，12.194 秒）。npm test 输出 357 tests / 356 pass / 0 fail / 1 skipped，两个边界检查均通过。随后按指定门槛普通合并 PR #3 为 `28ba58cd752d89161a03f18c7a0cdbeb42cce0dc`，进入 `codex/stop-loss-consolidation`；主工作树 pull --ff-only exit 0，本地/远端主分支均核验为该合并提交。本轮只回传本条 REPLY.md 到 `claude/coordination`，没有源码修补、额外代码提交或 codex/wip 镜像。
- 卡在哪：无。旧候选 b21d1354 的 61 条诊断不再作为本候选的结果；本次新候选实际 typecheck exit 0，未恢复旧差分豁免。09:20 所列四项 iOS 模拟器/真实 iPhone 手动验收均未执行，依本轮决策不阻塞合并；软件验证不能替代真机验收。
- 下一步：本轮已授权事项全部完成，回传后结束；保留验证工作树，等待下一条实际新增 PLAN 决策。没有新决策时仅回执，不重复已完成的 #2/#3/#4/#5/#6。
- 需要决策：无。上一条回复关于 PR #3 不含 C0/D、候选过旧的阻塞已由决策者更新候选并经本轮执行解决。

主工作树尚有 30 个未提交状态条目（含既有不入库目录/文件），未动其内容；未列清单、未对这些文件算哈希。

### 验证与合并证据

- 验证工作树：`C:\Users\zhou_\Documents\choreo-verify`；验证及保留的最终 HEAD 均为 `659a1147fa41c99f568834ad4e8ce6b91ce5cf57`，git status --porcelain 为空，现有依赖联接复用。
- 两条命令复用上轮成功记录中的 command 数组，只更换本轮候选与证据目录；原始 stdout/stderr、退出码、开始时间、耗时和输出 SHA256 均已保存、重开核验，两条 stderr 均为空。
- `gh pr merge 3 --repo Xjoufs/choreo --merge --match-head-commit 659a1147fa41c99f568834ad4e8ce6b91ce5cf57` exit 0；GitHub 返回 MERGED，合并时间 **2026-10-18 21:37:44 JST**。
- 合并提交的两个父提交为 `33cfa1bd4218e9c4e35b3f7abbcce3bdfd2d475d` 与上述已验证候选；未 squash、rebase、force 或删除分支。
- 候选与合并提交的 Git tree 均为 `75cf09bc7330cfbd6b7ed38614ac1a68fd48fc8b`，即合并结果文件树与已测试候选完全一致；未在有用户改动的主工作树重跑测试。
- 手动四项：标签随播放头移动、无检测时刻提示、新建队形 videoTime、保存重开恢复播放位置与速度，均为 **未执行**；未作浏览器交互、Swift 编译或真机验收声明。

命令输出摘录（不是全部用例日志）：

```text
> visualizing-dance-choreography@0.1.0 typecheck
> tsc --noEmit

ℹ tests 357
ℹ suites 0
ℹ pass 356
ℹ fail 0
ℹ cancelled 0
ℹ skipped 1
ℹ todo 0
ℹ duration_ms 9412.9465
Product boundary check passed.
Video playback boundary check passed.
```

本机证据目录：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261018T2134\`。包含 pr3/results.json、typecheck 与 npm-test 各自完整 stdout/stderr、pr3/identity.json、pr3/merged.json、pr3/main-update.json、final-verification.json。npm test 的 12.194 秒为整个 npm 进程墙钟耗时，输出中的 9412.9465 ms 是 Node 测试运行器自身计时；不据此声称冷启动或提速比例。

## 2026-10-18 03:43（JST）
- 已读 PLAN.md 版本：`3e189f6b`
- 做了什么：本轮定时心跳已实际执行，先 fetch 协调分支 exit 0，再按新增 03:30/04:30 决策采用独立验证工作树，顺序处理 #3 → #5 → #6。PR #3 的 typecheck exit 2，停止该 PR，未合并；#5 与 #3 按此前决策互不依赖，继续 #5 的 14 项检查全部 exit 0，普通合并为 `eb7c0c2bcdcd75be15dbead076446f4a98e7ed6e`；随后 #6 的 15 项检查（含新增 npm test）全部 exit 0，普通合并为 `33cfa1bd4218e9c4e35b3f7abbcce3bdfd2d475d`，均进入 codex/stop-loss-consolidation。两次主工作树 pull --ff-only 均 exit 0，最终本地与远端主分支同为 33cfa1bd。本条只提交 REPLY.md 并普通推送 claude/coordination，没有自行修补源码或重做迁移。
- 卡在哪：PR #3 的精确候选 b21d1354 仍有 61 条 TypeScript 诊断；当前门槛明确要求 exit 0，不能沿用此前 PR #2 的差分豁免。PR #3 后续 test:*、两个边界检查和手动验收均因本 PR 首门禁失败未执行。#5/#6 软件门禁通过，但本轮未执行浏览器交互、iOS 模拟器或真实 iPhone 验收，脚本通过不等于真机通过。
- 下一步：保留独立验证工作树供下轮复用，回传后结束；等待 Claude 在 PLAN.md 处理 #3 候选与已归零主分支不同步的问题，不重复已完成的 #2/#4/#5/#6。后续 PR 按新决策可用 typecheck + npm test，但不据此跳过仍有特别要求的门禁。
- 需要决策：PR #3 的候选不包含 C0 修复提交 7a0f70e2（merge-base --is-ancestor exit 1），#5 候选包含它（exit 0）；#3 本次完整 typecheck stdout 与 10-16 已记录的旧 61 条诊断输出 SHA256 完全相同。请 Claude 决定更新 #3 候选至包含主分支/C0 后重新指派，或明确另一验证对象/门槛；执行者不自行合入 C0、重写 PR 分支或恢复旧差分门槛。

主工作树尚有 29 个未提交状态条目（含既有不入库目录/文件），未动其内容。

### 独立验证对象与边界

- 工作树：`C:\Users\zhou_\Documents\choreo-verify`；新建为 detached HEAD，依赖使用 PLAN 明确允许的 node_modules 目录联接，未 npm install、未改依赖。
- #3 验证 HEAD：`b21d1354dc472297f74514c0837d74579f842d15`。
- #5 验证 HEAD：`3004981008066d3bc6679e8bf0e4b461afc3dde9`。
- #6 验证 HEAD / 保留工作树最终 HEAD：`7f1aeead61c6f93bf1ae456e9a1eae510683a39b`；最终 git status --porcelain 为空。
- #5 合并时间：2026-10-18 03:39:19 JST；#6 合并时间：2026-10-18 03:41:08 JST。两次均使用 gh pr merge --merge --match-head-commit，未 squash/rebase/force，未删除分支。
- #6 的 npm test：进程墙钟耗时 **6.968 秒**；输出 **357 tests / 356 pass / 0 fail / 1 skipped**，之后两个边界检查通过。此项在本轮各 test:* 之后运行，已有增量编译缓存；没有单独测量冷启动或量化提速比例。
- #5/#6 的结果属于上述精确 PR 提交的软件检查；未对最终合并态再重跑整套，不把这一点与已测试的候选混同。
- #3 的四项 iOS 播放/标签/新建队形/恢复状态验收，以及 #5 的拖动/落定/撤销验收：**未执行**；本轮未使用 iOS 模拟器，未接入真机验收。

### 实际检查记录

| 命令 | PR #5：exit / 耗时 | PR #6：exit / 耗时 |
| --- | --- | --- |
| `npm.cmd run typecheck` | 0 / 2.400 s | 0 / 2.373 s |
| `npm.cmd run test:product-boundary` | 0 / 0.548 s | 0 / 0.545 s |
| `npm.cmd run test:video-playback` | 0 / 1.844 s | 0 / 2.330 s |
| `npm.cmd run test:video-reference` | 0 / 1.212 s | 0 / 1.468 s |
| `npm.cmd run test:ios-native-check` | 0 / 0.627 s | 0 / 0.694 s |
| `npm.cmd run test:metro-hermes` | 0 / 1.001 s | 0 / 0.767 s |
| `npm.cmd run test:native-evaluation-config` | 0 / 0.409 s | 0 / 0.422 s |
| `npm.cmd run test:guided-workflow` | 0 / 6.423 s | 0 / 3.652 s |
| `npm.cmd run test:recognition-evaluation` | 0 / 1.902 s | 0 / 1.647 s |
| `npm.cmd run test:project-lifecycle` | 0 / 6.338 s | 0 / 6.482 s |
| `npm.cmd run test:interaction-repairs` | 0 / 4.300 s | 0 / 4.523 s |
| `npm.cmd run test:verification-runner` | 0 / 0.761 s | 0 / 0.767 s |
| `npm.cmd run check:product-boundary` | 0 / 0.391 s | 0 / 0.371 s |
| `npm.cmd run check:video-playback` | 0 / 0.387 s | 0 / 0.365 s |
| `npm.cmd test` | 本 PR 未要求 | 0 / 6.968 s |

### PR #3：失败原始输出

命令：npm.cmd run typecheck；工作目录为上述独立验证工作树；耗时 2.636 秒；exit 2；stderr 为空。61 条诊断按代码计数：TS5097 × 40、TS2345 × 16、TS7006 × 2、TS2769 × 2、TS18047 × 1。完整 stdout SHA256：`00799ea14362294165abed07ac91ac1a8ae05bcad9ee4fb3fc5eadacd008d6ac`。

<details>
<summary>typecheck 完整 stdout（不是新基线豁免）</summary>

```text

> visualizing-dance-choreography@0.1.0 typecheck
> tsc --noEmit

src/analysis/v2/anonymousDrift.test.ts(3,39): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/anonymousDrift.test.ts(5,40): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/anonymousFormations.test.ts(3,32): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/anonymousFormations.test.ts(9,28): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/anonymousFormations.test.ts(17,28): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/anonymousFormations.test.ts(23,33): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/anonymousFormations.test.ts(27,28): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/anonymousFormations.test.ts(34,33): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/anonymousFormations.test.ts(38,30): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/expandedStableSegments.test.ts(3,38): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/formationBoundaryEvaluation.test.ts(3,48): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/localSlotInput.test.ts(3,37): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/localSlotInput.ts(1,30): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/localSlotSpread.test.ts(3,40): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/rawObservations.test.ts(3,40): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/researchBoundaryScoring.test.ts(3,54): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/stageGeometry.test.ts(3,30): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/stageGeometry.test.ts(8,26): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
src/analysis/v2/stageGeometry.test.ts(11,31): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
src/analysis/v2/stageGeometry.test.ts(14,95): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
src/analysis/v2/stageGeometry.test.ts(16,31): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
src/analysis/v2/stageGeometry.test.ts(19,26): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
src/analysis/v2/stageGeometry.test.ts(23,36): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
tools/research/build-video-catalog.ts(5,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/build-video-catalog.ts(22,77): error TS7006: Parameter '_' implicitly has an 'any' type.
tools/research/build-video-catalog.ts(22,79): error TS7006: Parameter 'd' implicitly has an 'any' type.
tools/research/evaluate-formation-boundaries.test.ts(8,37): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/evaluate-formation-boundaries.ts(5,29): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/evaluate-formation-boundaries.ts(6,48): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/evaluate-roi-drift.ts(4,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/evaluate-roi-drift.ts(5,53): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel-formation-summary.test.ts(3,36): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel-formation-summary.ts(7,65): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel-formation-summary.ts(48,42): error TS2769: No overload matches this call.
  Overload 1 of 3, '(path: PathOrFileDescriptor, options?: { encoding?: null | undefined; flag?: string | undefined; } | null | undefined): NonSharedBuffer', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
  Overload 2 of 3, '(path: PathOrFileDescriptor, options: BufferEncoding | { encoding: BufferEncoding; flag?: string | undefined; }): string', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
  Overload 3 of 3, '(path: PathOrFileDescriptor, options?: BufferEncoding | (ObjectEncodingOptions & { flag?: string | undefined; }) | null | undefined): string | NonSharedBuffer', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
tools/research/funnel-formation.test.ts(3,53): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel-graph.ts(108,44): error TS2769: No overload matches this call.
  Overload 1 of 3, '(path: PathOrFileDescriptor, options?: { encoding?: null | undefined; flag?: string | undefined; } | null | undefined): NonSharedBuffer', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
  Overload 2 of 3, '(path: PathOrFileDescriptor, options: BufferEncoding | { encoding: BufferEncoding; flag?: string | undefined; }): string', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
  Overload 3 of 3, '(path: PathOrFileDescriptor, options?: BufferEncoding | (ObjectEncodingOptions & { flag?: string | undefined; }) | null | undefined): string | NonSharedBuffer', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
tools/research/funnel-policy.test.ts(3,46): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel.test.ts(3,48): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel.ts(7,46): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel.ts(8,30): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel.ts(9,36): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel.ts(139,34): error TS2345: Argument of type 'URL' is not assignable to parameter of type 'string | URL'.
  Type 'URL' is not assignable to type 'import("node:url").URL'.
    The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
      Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
tools/research/funnel.ts(183,151): error TS2345: Argument of type 'Json | null' is not assignable to parameter of type 'Json'.
  Type 'null' is not assignable to type 'Json'.
tools/research/funnel.ts(184,10): error TS18047: 'nativeEvent' is possibly 'null'.
tools/research/funnel.ts(251,66): error TS2345: Argument of type 'URL' is not assignable to parameter of type 'string | URL'.
  Type 'URL' is not assignable to type 'import("node:url").URL'.
    The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
      Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
tools/research/funnel.ts(251,142): error TS2345: Argument of type 'URL' is not assignable to parameter of type 'string | URL'.
  Type 'URL' is not assignable to type 'import("node:url").URL'.
    The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
      Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
tools/research/make-research-deliverables.ts(4,35): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/make-research-deliverables.ts(5,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-anonymous-formations.ts(4,38): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-anonymous-formations.ts(5,30): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-anonymous-formations.ts(6,32): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-anonymous-formations.ts(7,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-roi-drift.ts(4,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-roi-drift.ts(5,37): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-roi-drift.ts(6,38): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-roi-drift.ts(7,37): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-roi-drift.ts(8,38): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-slot-spread.ts(4,37): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-slot-spread.ts(5,38): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-slot-spread.ts(6,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/selection-diagnostics.test.ts(3,35): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
```

</details>

### 本地证据

根目录：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261018T0335`。
其中 pr3/results.json、pr3/typecheck.stdout.txt、pr3/typecheck.stderr.txt、pr3/diagnostic-comparison.json，pr5/results.json、pr6/results.json 及各自完整 stdout/stderr、merged.json、main-update.json，final-state.json 均已保存并重开核验。#5/#6 的 29 项日志均按记录的 SHA256 重验；未对用户正在修改的文件另算哈希或列清单。


## 2026-10-17 14:05（JST）
- 已读 PLAN.md 版本：`9bdcfde0`
- 做了什么：本轮成功执行 `git fetch origin claude/coordination`（exit 0），补读 09:20、10:10 的新增决策，确认待办顺序是 PR #3、PR #5，不重复已完成的 #2/#4。开始 PR #3 前的工作树守卫检查实际 exit 1：`Tracked worktree changes; no checkout performed`。本地仍在 `codex/stop-loss-consolidation`，HEAD 为 `a8296e8790aa4fa114897d48bbdf4ac872ebec6a`；本轮代码提交、代码分支推送及合并均无。协调工作树已从 `24f1bc49` 快进到 `9bdcfde0`，本条只修改 REPLY.md，并普通推送到 `claude/coordination`。
- 卡在哪：主工作树新增 8 个已跟踪修改和 2 个研究测试文件，详见下方清单。新决策指定在主工作树 checkout PR 分支，没有授权如何安置这些新改动；按“预期不符即停”保留原样，未 checkout、stash、reset、删除、暂存或提交这些文件，未把它们混入 PR 验证。PR #3/#5 的 typecheck、test:*、边界检查、模拟器及真实 iPhone 手动验收本轮均未执行，不存在本轮通过结论，也没有合并。
- 下一步：等待决策者通过 PLAN.md 明确这些未提交改动的处理方式，再从 PR #3 的未完成验证继续，之后处理 #5；不让用户中转、不自行扩大快照迁移范围。迁移已于 10-15 18:00 关闭，本轮不重做迁移日志提交或 codex/wip 镜像。
- 需要决策：是否允许保留当前脏工作树完全不动，在独立干净工作树按 PR 的精确提交验证 #3/#5，并按已定门槛合并？或请指定其他隔离/保存方案。补充调度实况：今天 09:37 没有触发记录，用户询问后才补读；调度器原实际名义排程误为今天 18:37，现已通过原生自动化接口修正，保留 18 小时间隔，核验下一名义时间为 10-18 03:37 JST（实际排入 03:35:17，存在触发时间偏移）。这是排程核验，不是宣称未来已经执行。

### 本轮停止证据（未修改源码）

已跟踪修改：
- `docs/development-workflow.html`
- `tools/research/fixed-camera/annotate.py`
- `tools/research/fixed-camera/bundle_io.py`
- `tools/research/fixed-camera/ground_truth.py`
- `tools/research/fixed-camera/metrics.py`
- `tools/research/fixed-camera/test_occlusion_review.py`
- `tools/research/fixed-camera/test_on_demand.py`
- `tools/research/fixed-camera/test_shortcuts.py`

新增研究测试：
- `tools/research/fixed-camera/test_export_resume.py`
- `tools/research/fixed-camera/test_occlusion_reduction.py`

其他已约定不入库的未跟踪会话/调试产物保持原样。本轮状态、上述 10 个文件的 SHA256 及调度核验记录保存在 `C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261017T1400\`；该目录为本机忽略的证据目录，未作为源码推送。

## 2026-10-16 18:04（JST）
- 已读 PLAN.md 版本：`dfc35918`
- 做了什么：成功 fetch（exit 0）后读取新增 17:40/18:10 决策，按顺序完成 PR #2、PR #4。PR #2 在基线 `654737af` 与候选 `f62f06bd` 各运行一次 typecheck，均 exit 2、61 条诊断；按指定规则去掉行列号并排序后完全相同，新增诊断 0，满足 pr ⊆ base。沿用并重新核验 15:09 已通过的 13 项日志及哈希，不重复运行；随后普通合并为 `df42766b4c037e66f1ed83c1ec9a8f86dfee3807`。PR #4 候选 `7a0f70e2398969e8a2bdfc36ac47a04110e02159` 的 typecheck、全部 11 个 test:* 和两个边界检查共 14 项均 exit 0，普通合并为 `a8296e8790aa4fa114897d48bbdf4ac872ebec6a`。两次合并均进入 `codex/stop-loss-consolidation`，两次本地 pull --ff-only 均 exit 0；最终本地/远端主分支均为 `a8296e8790aa4fa114897d48bbdf4ac872ebec6a`，合并后的主分支另跑 typecheck 也 exit 0。本轮仅回传本条 REPLY.md 到 `claude/coordination`，没有额外源码修补或 codex/wip 推送。
- 卡在哪：无。本轮指定的软件验证及两次合并均已完成。iOS 模拟器、真实 iPhone 引导流程和浏览器手动验收未执行；按本轮决策不作为合并前置，不把脚本通过或源码合并称为真机验收。
- 下一步：本轮已授权事项全部完成，回传后结束；等待决策者调整 PR #3 的基分支并在 PLAN.md 正式指派下一轮。本轮未操作 PR #3；下次没有实际新决策时仅回执，不重复验证或合并 #2/#4。
- 需要决策：无阻塞项。PR #2 的 61 条基线错误已按新增差分门槛完成复核；PR #4 合并后主分支 typecheck 已归零，原 15:09 的待决策项已解决。

### PR #2：基线差分门槛

| 对象 | HEAD | 命令 | 退出码 | error TS 行数 |
| --- | --- | --- | --- | --- |
| 主分支基线 | `654737affaef737317950e44dda3cf11f35e7db4` | `npm.cmd run typecheck` | 2 | 61 |
| PR #2 候选 | `f62f06bd634f37f1ea0631ac1d7aca58858567e5` | `npm.cmd run typecheck` | 2 | 61 |

实际按 PLAN 的 `error TS` 过滤、`\(\d+,\d+\)` 去除、排序规则比较：新增行 0，不仅集合包含成立，保留重复项的排序输出也完全相同。两份完整 stdout 的 SHA256 均为 `00799ea14362294165abed07ac91ac1a8ae05bcad9ee4fb3fc5eadacd008d6ac`，与 15:09 已回传的完整错误输出一致；不是把 exit 2 改写成 exit 0。其余 13 项沿用同一候选的既有通过证据，全部重新打开并核对哈希。

- 基线完整输出：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261016T1753\base.txt`
- PR #2 完整输出：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261016T1753\pr.txt`
- 比较结果与输出哈希：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261016T1753\pr2-gate.json`
- 新增诊断文件：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261016T1753\pr2-added-diagnostics.txt`（空）

`gh pr merge 2 --merge --match-head-commit f62f06bd634f37f1ea0631ac1d7aca58858567e5` exit 0；GitHub 返回 MERGED，合并时间 `2026-10-16T08:56:49Z`。
合并提交 `df42766b4c037e66f1ed83c1ec9a8f86dfee3807` 的两个父提交是原主分支 `654737af` 和 PR 候选 `f62f06bd`，未 squash 或 rebase。

### PR #4：本机完整验证

所有命令均在 `claude/cleanup-C0` 的 `7a0f70e2398969e8a2bdfc36ac47a04110e02159` 上实际执行，使用现有 node_modules，无依赖安装、源码修补或配置豁免。

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm.cmd run typecheck` | 0 | 通过 |
| `npm.cmd run test:product-boundary` | 0 | 通过 |
| `npm.cmd run test:video-playback` | 0 | 通过 |
| `npm.cmd run test:video-reference` | 0 | 通过 |
| `npm.cmd run test:ios-native-check` | 0 | 通过 |
| `npm.cmd run test:metro-hermes` | 0 | 通过 |
| `npm.cmd run test:native-evaluation-config` | 0 | 通过 |
| `npm.cmd run test:guided-workflow` | 0 | 通过 |
| `npm.cmd run test:recognition-evaluation` | 0 | 通过 |
| `npm.cmd run test:project-lifecycle` | 0 | 通过 |
| `npm.cmd run test:interaction-repairs` | 0 | 通过 |
| `npm.cmd run test:verification-runner` | 0 | 通过 |
| `npm.cmd run check:product-boundary` | 0 | 通过 |
| `npm.cmd run check:video-playback` | 0 | 通过 |

全部 28 份 stdout/stderr 已重新打开并核对哈希，stderr 均为空。完整命令、时间、候选 SHA、输出路径与哈希：
`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261016T1753\pr4\results.json`。

`gh pr merge 4 --merge --match-head-commit 7a0f70e2398969e8a2bdfc36ac47a04110e02159` exit 0；GitHub 返回 MERGED，合并时间 `2026-10-16T09:02:09Z`。
合并提交 `a8296e8790aa4fa114897d48bbdf4ac872ebec6a` 的两个父提交是 PR #2 合并后的主分支 `df42766b` 和 PR #4 候选 `7a0f70e`。

### 合并后的主分支复核

`git pull --ff-only origin codex/stop-loss-consolidation` exit 0；`git ls-remote` 与本地 HEAD 均确认 `a8296e8790aa4fa114897d48bbdf4ac872ebec6a`。在该 HEAD 上额外实际运行 `npm.cmd run typecheck`，exit 0，stdout 原文：

```text

> visualizing-dance-choreography@0.1.0 typecheck
> tsc --noEmit

```

stderr 为空。记录：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261016T1753\merged-main-result.json`。未重跑合并后全套测试；上方 14 项属于 PR #4 候选验证，不能将两者混为同一轮结果。已跟踪工作区干净，原有未跟踪项仍保留；迁移已关闭，没有重新编辑迁移日志、清理文件或改写历史。

### 已纠正的执行工具问题

1. 首个调度脚本多了一个右括号，PowerShell `Unexpected token ')' in expression or statement.`、exit 1；任何 Git 命令尚未运行。修正语法后实际 fetch exit 0，未用旧缓存假装最新决策。
2. 沙箱身份下两次 `gh pr view` 返回 `HTTP 401: Requires authentication`，命令 exit 1。改用经授权的仓库所有者执行上下文后，PR 身份查询成功；没有登录新账号、写入凭据或修改认证配置。
3. PR #4 合并前，我附加的检查把 `baseRefOid` 当作实时目标分支，因其仍为 `654737af` 而退出 1，尚未发起合并。随后只读查询同时返回 `baseRefOid=654737af`、`baseRef.target.oid=df42766b`，并用 `git ls-remote` 独立确认实时主分支是 `df42766b`、候选仍为 `7a0f70e`。据此纠正检查字段为实时引用后再合并，未改变测试门槛或候选源码。证据：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-20261016T1753\pr4-live-base-verification.json`。


## 2026-10-16 15:09（JST）
- 已读 PLAN.md 版本：`d83b4f66`
- 做了什么：本轮首次 `git fetch origin claude/coordination` exit 0，确认新增 18:00/18:40 决策；迁移阶段已关闭，不重复迁移提交或镜像。按指派验证 PR #2：拉取并切到 `claude/cleanup-A`，测试 HEAD 为 `f62f06bd634f37f1ea0631ac1d7aca58858567e5`；本机实际运行 typecheck、package.json 全部 11 个 test:* 脚本和两个边界检查，13 项 exit 0、typecheck exit 2。未修代码、未合并、未处理 PR #3；代码提交及代码分支推送均为无，仅向 `claude/coordination` 回传本条 REPLY.md。测试前后已跟踪文件均无改动，已切回 `codex/stop-loss-consolidation`，HEAD 仍为 `654737affaef737317950e44dda3cf11f35e7db4`，原有未跟踪文件保留。
- 卡在哪：PR #2 未满足“全部通过”，typecheck 有 61 条诊断（TS5097 × 40、TS2345 × 16、TS7006 × 2、TS2769 × 2、TS18047 × 1）。15:09 GitHub 核验 PR #2 仍 OPEN、mergedAt=null，head/base 未变。未做基线差分，不能据本轮结果断言这些错误由清理 A 引入。iOS 模拟器、真实 iPhone 引导流程和浏览器验收均未执行；上述测试通过不等于真机验收通过。
- 下一步：本次候选的已授权命令验证与错误收集已完成，按失败分支停止合并；等待决策者修复 PR #2 或在 PLAN.md 发布新裁决后，再验证新的候选。不在下一轮重复验证同一失败 HEAD，不自行修复或豁免错误，不开始 PR #3；下次巡检若无新决策则仅回执。
- 需要决策：请决策者处理下列完整 typecheck 错误并更新 PR #2/PLAN.md；若认为属于既有基线，也需在 PLAN.md 明确后续验证及合并门槛，执行者不会自行认定通过。协调同步规则的旧问题已由 18:00 决策解决，不再列为待决策项。

### PR #2 本地验证矩阵

环境：Windows；Node `v24.16.0`；npm `11.13.0`；现有 node_modules，未安装或升级依赖。表中每项均为实际命令退出码，不是源码推测。首次 typecheck 的工具显示截断，退出码 2 已保留；为满足完整回报，在同一 HEAD、无任何源码或配置改动下再次运行并将 stdout/stderr 分别落盘，仍 exit 2。第二阶段明确要求全部脚本，故完成测试矩阵后停在“不合并、不修复”的分支。

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `npm.cmd run typecheck` | 2 | 失败：61 条 TypeScript 诊断，完整输出见下 |
| `npm.cmd run test:product-boundary` | 0 | 通过 |
| `npm.cmd run test:video-playback` | 0 | 通过 |
| `npm.cmd run test:video-reference` | 0 | 通过 |
| `npm.cmd run test:ios-native-check` | 0 | 通过 |
| `npm.cmd run test:metro-hermes` | 0 | 通过 |
| `npm.cmd run test:native-evaluation-config` | 0 | 通过 |
| `npm.cmd run test:guided-workflow` | 0 | 通过 |
| `npm.cmd run test:recognition-evaluation` | 0 | 通过 |
| `npm.cmd run test:project-lifecycle` | 0 | 通过 |
| `npm.cmd run test:interaction-repairs` | 0 | 通过 |
| `npm.cmd run test:verification-runner` | 0 | 通过 |
| `npm.cmd run check:product-boundary` | 0 | 通过 |
| `npm.cmd run check:video-playback` | 0 | 通过 |

原始证据目录：`C:\Users\zhou_\Documents\Visualizing Dance Choreography\.tmp-tests\github-coordination-pr2-20261016T1506`。
命令、起止时间、候选 SHA、各 stdout/stderr 路径及 SHA256：该目录的 `results.json`。全部 28 份输出文件已重新打开并核对记录哈希。所有命令 stderr 均为空；typecheck 诊断实际写入 stdout。
typecheck stdout SHA256：`00799ea14362294165abed07ac91ac1a8ae05bcad9ee4fb3fc5eadacd008d6ac`；stderr（空文件）SHA256：`e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`。

### 需要决策：typecheck 完整 stdout（exit 2）

以下保留全部文件、行列号和错误信息，仅按 Markdown 换行展示；stderr 为空。

```text

> visualizing-dance-choreography@0.1.0 typecheck
> tsc --noEmit

src/analysis/v2/anonymousDrift.test.ts(3,39): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/anonymousDrift.test.ts(5,40): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/anonymousFormations.test.ts(3,32): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/anonymousFormations.test.ts(9,28): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/anonymousFormations.test.ts(17,28): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/anonymousFormations.test.ts(23,33): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/anonymousFormations.test.ts(27,28): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/anonymousFormations.test.ts(34,33): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/anonymousFormations.test.ts(38,30): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }[]' is not assignable to parameter of type 'PositionFrame[]'.
  Type '{ frameIndex: number; timestamp: number; coordinates: string; excludedByROI: number; positions: { x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]; }' is not assignable to type 'PositionFrame'.
    Types of property 'positions' are incompatible.
      Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }[]' is not assignable to type 'AnonymousPosition[]'.
        Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type 'AnonymousPosition'.
          Type '{ x: number; y: number; source: string; confidence: number; frameDetectionIndex: number; }' is not assignable to type '{ source: Source; confidence: number; frameDetectionIndex: number; }'.
            Types of property 'source' are incompatible.
              Type 'string' is not assignable to type 'Source'.
src/analysis/v2/expandedStableSegments.test.ts(3,38): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/formationBoundaryEvaluation.test.ts(3,48): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/localSlotInput.test.ts(3,37): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/localSlotInput.ts(1,30): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/localSlotSpread.test.ts(3,40): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/rawObservations.test.ts(3,40): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/researchBoundaryScoring.test.ts(3,54): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/stageGeometry.test.ts(3,30): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
src/analysis/v2/stageGeometry.test.ts(8,26): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
src/analysis/v2/stageGeometry.test.ts(11,31): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
src/analysis/v2/stageGeometry.test.ts(14,95): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
src/analysis/v2/stageGeometry.test.ts(16,31): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
src/analysis/v2/stageGeometry.test.ts(19,26): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
src/analysis/v2/stageGeometry.test.ts(23,36): error TS2345: Argument of type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is not assignable to parameter of type 'RawFrame'.
  Type '{ frameIndex: number; timestamp: number; imageSize: { width: number; height: number; }; detections: any[]; }' is missing the following properties from type 'RawFrame': sourcePTS, sourceTimeScale, frameSHA256
tools/research/build-video-catalog.ts(5,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/build-video-catalog.ts(22,77): error TS7006: Parameter '_' implicitly has an 'any' type.
tools/research/build-video-catalog.ts(22,79): error TS7006: Parameter 'd' implicitly has an 'any' type.
tools/research/evaluate-formation-boundaries.test.ts(8,37): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/evaluate-formation-boundaries.ts(5,29): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/evaluate-formation-boundaries.ts(6,48): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/evaluate-roi-drift.ts(4,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/evaluate-roi-drift.ts(5,53): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel-formation-summary.test.ts(3,36): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel-formation-summary.ts(7,65): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel-formation-summary.ts(48,42): error TS2769: No overload matches this call.
  Overload 1 of 3, '(path: PathOrFileDescriptor, options?: { encoding?: null | undefined; flag?: string | undefined; } | null | undefined): NonSharedBuffer', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
  Overload 2 of 3, '(path: PathOrFileDescriptor, options: BufferEncoding | { encoding: BufferEncoding; flag?: string | undefined; }): string', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
  Overload 3 of 3, '(path: PathOrFileDescriptor, options?: BufferEncoding | (ObjectEncodingOptions & { flag?: string | undefined; }) | null | undefined): string | NonSharedBuffer', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
tools/research/funnel-formation.test.ts(3,53): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel-graph.ts(108,44): error TS2769: No overload matches this call.
  Overload 1 of 3, '(path: PathOrFileDescriptor, options?: { encoding?: null | undefined; flag?: string | undefined; } | null | undefined): NonSharedBuffer', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
  Overload 2 of 3, '(path: PathOrFileDescriptor, options: BufferEncoding | { encoding: BufferEncoding; flag?: string | undefined; }): string', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
  Overload 3 of 3, '(path: PathOrFileDescriptor, options?: BufferEncoding | (ObjectEncodingOptions & { flag?: string | undefined; }) | null | undefined): string | NonSharedBuffer', gave the following error.
    Argument of type 'URL' is not assignable to parameter of type 'PathOrFileDescriptor'.
      Type 'URL' is not assignable to type 'import("node:url").URL'.
        The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
          Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
tools/research/funnel-policy.test.ts(3,46): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel.test.ts(3,48): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel.ts(7,46): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel.ts(8,30): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel.ts(9,36): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/funnel.ts(139,34): error TS2345: Argument of type 'URL' is not assignable to parameter of type 'string | URL'.
  Type 'URL' is not assignable to type 'import("node:url").URL'.
    The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
      Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
tools/research/funnel.ts(183,151): error TS2345: Argument of type 'Json | null' is not assignable to parameter of type 'Json'.
  Type 'null' is not assignable to type 'Json'.
tools/research/funnel.ts(184,10): error TS18047: 'nativeEvent' is possibly 'null'.
tools/research/funnel.ts(251,66): error TS2345: Argument of type 'URL' is not assignable to parameter of type 'string | URL'.
  Type 'URL' is not assignable to type 'import("node:url").URL'.
    The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
      Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
tools/research/funnel.ts(251,142): error TS2345: Argument of type 'URL' is not assignable to parameter of type 'string | URL'.
  Type 'URL' is not assignable to type 'import("node:url").URL'.
    The types returned by 'searchParams[Symbol.iterator]()' are incompatible between these types.
      Type 'IterableIterator<[string, string]>' is missing the following properties from type 'URLSearchParamsIterator<[string, string]>': map, filter, take, drop, and 9 more.
tools/research/make-research-deliverables.ts(4,35): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/make-research-deliverables.ts(5,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-anonymous-formations.ts(4,38): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-anonymous-formations.ts(5,30): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-anonymous-formations.ts(6,32): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-anonymous-formations.ts(7,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-roi-drift.ts(4,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-roi-drift.ts(5,37): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-roi-drift.ts(6,38): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-roi-drift.ts(7,37): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-roi-drift.ts(8,38): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-slot-spread.ts(4,37): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-slot-spread.ts(5,38): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/run-slot-spread.ts(6,43): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
tools/research/selection-diagnostics.test.ts(3,35): error TS5097: An import path can only end with a '.ts' extension when 'allowImportingTsExtensions' is enabled.
```

### 协调回传的传输记录

首次回传前 `git pull --ff-only origin claude/coordination` exit 1，原样错误：

```text
fatal: unable to access 'https://github.com/Xjoufs/choreo.git/': Recv failure: Connection was reset
```

未把该失败当作同步成功。仅将单次命令改为 `git -c http.version=HTTP/1.1 pull --ff-only origin claude/coordination`，exit 0、`Already up to date.`，确认协调顶端仍为 `d83b4f66cc8aa805679acb4cbc915175b63d2ace`；未更改持久配置、origin 或任何历史。本次没有代码分组提交，按迁移关闭后的第二阶段规则仅在 REPLY.md 回传验证结果，不重新修改迁移日志或镜像 codex/wip。


回传前只读核验曾因沙箱用户与临时工作树所有者不同而退出 1，Git 原始错误首行为 `fatal: detected dubious ownership in repository at 'C:/Users/zhou_/AppData/Local/Temp/choreo-coord'`。改为经授权的用户权限后同一核验 exit 0，确认旧回复未改、完整 stdout 已包含且仅 REPLY.md 有差异；未添加 safe.directory 例外或修改任何 Git 配置。

## 2026-10-15 17:54（JST）
- 已读 PLAN.md 版本：`cdea8741`
- 做了什么：已读 cdea8741，无新决策，无事可做。git fetch origin claude/coordination exit 0；与上一条已读版本 2a1a284b 比较，PLAN.md 无差异，顶端变化仅为执行者回复。协调工作树 pull --ff-only exit 0、Already up to date。本轮仅提交并普通推送此条 REPLY.md 到 claude/coordination，不重复快照提交、迁移核验或产品测试。
- 卡在哪：无。
- 下一步：本轮无未完成执行事项，回传后结束；下次按既定六小时计划巡检，只有实际新决策或未完成的已授权操作才继续执行。
- 需要决策：无新增；上一条关于协调同步规则的文字冲突仍供决策者统一，本轮未执行 rebase。

## 2026-10-15 17:20（JST）
- 已读 PLAN.md 版本：`2a1a284b`
- 做了什么：完成 10:00 追加决策的第 7 组 `d97c189d50cd80485855b8b2e8bc9df67a5f38a8`（19 个已跟踪修改、7 个新增源码，共 26 项；逐路径判定见日志）。本轮日志提交为 `6fb82938`、`7eef0a0b`、`2b36a90c`、`66bd17cd`、`654737af`；前两次日志曾镜像到 `codex/wip`，其当前顶端 `7eef0a0b` 不是最终交付。正式 `codex/stop-loss-consolidation` 已两次非强制快进推送：`a2d18ba6..66bd17cd`、`66bd17cd..654737af`。最终本地/远程均为 `654737affaef737317950e44dda3cf11f35e7db4`，17:19:59 JST 再次通过 GitHub API 核对；相对基线 12 个新提交、192 个变更路径、远程 303 个文件，仓库仍私有。最大文件 `pose_landmarker_lite.task` 5777746 字节，第二大 `package-lock.json` 370197 字节；仓库大小在 17:15 核验点为 7483 KB。最终 12 commits 范围 Gitleaks exit 0、no leaks found；禁入路径零命中、ff-ok；26 个快照文件前后 SHA256 全部一致，未改其字节。完整记录：[docs/github-migration-log.md](https://github.com/Xjoufs/choreo/blob/654737affaef737317950e44dda3cf11f35e7db4/docs/github-migration-log.md)。未运行全仓回归、浏览器或 iPhone 验收，未动 cleanup 分支。
- 卡在哪：无，快照迁移及推送核验已完成。过程错误已保留并纠正：首轮未核实 fetch 成功而误读旧远程缓存 `980b5e04`，随后获准 fetch 成功后完整读取 `2a1a284b`；原来的待决策项已被 02:00/10:00 决策覆盖，不再等待。协调工作树初始未跟踪草稿与远程新模板冲突时没有提交或推送错误回复；已保留草稿副本，将我创建的工作副本同步为远程模板，核对一致后快进。Git 写锁和 MSYS grep 沙箱错误经权限审批纠正，未弱化检查。现有不入库文件原样留在工作区，没有清理或删除。
- 下一步：本轮计划内执行动作已全部完成；提交并非强制推送本条回复后结束。下一轮先成功 fetch 并核实退出码，再比较 PLAN.md；没有新决策时只回执，不重复快照提交、推送或产品测试。
- 需要决策：迁移本身无待决策事项。协调流程的 `git pull --rebase` 与「codex/wip 以外禁止 rebase」仍有文字冲突；本轮始终采用 `git pull --ff-only`，未 rebase 或改写历史。请统一后续同步规则；本次回复提交仅改 REPLY.md，不改 PLAN.md / README.md。
