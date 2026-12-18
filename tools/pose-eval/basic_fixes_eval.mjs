/**
 * 派活单 A 批量评测脚本：
 * 一条命令对全部有认人真值的视频 + 5 段练习室视频 + ITZY 对照跑 app_replay，
 * 输出汇总 JSON（summary.json）与 Markdown 表（summary.md），支持 --compare 与基线逐段对比。
 *
 * 用法：
 *   node tools/pose-eval/basic_fixes_eval.mjs --out-dir .workflow/basic-fixes/work-a/baseline
 *   node tools/pose-eval/basic_fixes_eval.mjs --out-dir .workflow/basic-fixes/work-a/after --build --compare .workflow/basic-fixes/work-a/baseline/summary.json
 * 派活单 C 起：每段多一项 snap（自由队形张数 / 占比、各模板张数、吸附后单人最大位移），summary.md 第 4 节、compare.md 第 5 节。
 * 派活单 D：--osnet-dir <dir> --appearance osnet|fused [--osnet-stride N] 透传给 app_replay（读 OSNet 旁路文件，颜色那一路换成
 * 特征余弦 / 融合；stride 只用每 N 帧的特征，模拟手机 10/N Hz 抽算）。
 * 派活单 E：--sample-plan all|A|B|C、--plan-offset <0..1>、--fp-unified 0|1、--fp-stitch-appearance 0|1、--fp-veto 0|1、
 * --fp-veto-beta <x>、--fp-assign-margin off|<x> 原样透传（取样计划 / 特征路径的开关，见 app_replay.ts 头）。
 * 每段多记 featureShots（实际挂上的特征张数）和 featurePath（特征路径的统计、否决清单）；summary.md 第 5 节按
 * 调的一组 / 只看的一组分开小计（练习室：调 = aespa / tippytoes / shootingstar，只看 = illit / mascara / ITZY）。
 */
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { compareCards, countUnmatchedLabels, countReviewedBackupLabels } from "./featurePathDiagnostics.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const reviewedBackupBoxes = readJson(path.join(__dirname, "reviewed-backup-boxes.json"));
const REPO_ROOT = path.resolve(__dirname, "../..");
const APP_REPLAY_JS = path.join(__dirname, ".build", "tools", "pose-eval", "app_replay.js");
const BUILD_MJS = path.join(__dirname, "build.mjs");
const execAsync = promisify(execFile);

const TRUTH_VIDEOS = [
  "case1",
  "case3",
  "studio-01",
  "studio-02",
  "studio-03",
  "studio-04",
  "studio-05",
  "studio-06",
  "studio-07",
  "studio-08",
  "studio-09",
  "studio-10",
  "studio-11",
  "studio-13",
];

const HOLDOUT_IDS = new Set(["studio-07", "studio-09", "studio-13"]);
/** 派活单 E 的分组：练习室里调的一组；其余（illit / mascara）和 ITZY 只看不调。 */
const DEV_UNSEEN_IDS = new Set(["aespa-nextlevel", "xg-tippytoes", "xg-shootingstar"]);
const PASS_THROUGH_ARGS = ["--unidentified-holds", "--osnet-dir", "--appearance", "--osnet-stride", "--sample-plan", "--plan-offset",
  "--fp-unified", "--fp-stitch-appearance", "--fp-veto", "--fp-veto-beta", "--fp-assign-margin",
  "--plan-perturb", "--plan-per-veto-atom"];

const UNSEEN_VIDEOS = [
  "illit-magnetic",
  "aespa-nextlevel",
  "xg-mascara",
  "xg-shootingstar",
  "xg-tippytoes",
];

function arg(name, fallback = undefined) {
  const idx = process.argv.indexOf(name);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

function hasFlag(name) {
  return process.argv.includes(name);
}

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function coverageSecondsOf(segments) {
  if (!Array.isArray(segments) || segments.length === 0) return 0;
  let total = 0;
  for (const s of segments) {
    if (Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start) {
      total += s.end - s.start;
    }
  }
  return round2(total);
}

function runReplay(replayJs, args) {
  // 派活单 C：--save-dance 时每段多存一份 <out>.json.dance（shape_dump.ts 读它看吸附细节）。
  // 派活单 D：--osnet-dir / --appearance 原样透传。
  // 派活单 E：取样计划 / 特征路径的开关也原样透传。
  const appearanceArgs = [];
  for (const name of PASS_THROUGH_ARGS) if (arg(name) !== undefined) appearanceArgs.push(name, arg(name));
  execFileSync(process.execPath, [replayJs, ...args, ...appearanceArgs, ...(hasFlag("--save-dance") ? ["--save-dance"] : [])], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function transitionStatsOf(segments, durationS) {
  if (!Array.isArray(segments) || segments.length === 0) {
    return {
      longTransitions10s: 0,
      maxTransitionS: 0,
      leadGapS: round2(durationS),
      tailGapS: round2(durationS),
    };
  }
  const sorted = [...segments].sort((a, b) => a.start - b.start);
  let longTransitions10s = 0;
  let maxTransitionS = 0;
  for (let i = 1; i < sorted.length; i += 1) {
    const gap = Math.max(0, sorted[i].start - sorted[i - 1].end);
    if (gap >= 10 - 1e-6) longTransitions10s += 1;
    if (gap > maxTransitionS) maxTransitionS = gap;
  }
  return {
    longTransitions10s,
    maxTransitionS: round2(maxTransitionS),
    leadGapS: round2(sorted[0].start),
    tailGapS: round2(Math.max(0, durationS - sorted[sorted.length - 1].end)),
  };
}

/**
 * 派活单 C：吸附统计。自由队形张数 / 占比、各模板张数、吸附后单人最大位移（舞台格，吸附后站位 vs 原始站位，
 * 只算吸上模板的卡；自由队形不挪）。每张卡也留一条（代表时刻、模板、最大位移）供对照逐张比。
 */
function snapStatsOf(data) {
  const formations = Array.isArray(data.formations) ? data.formations : [];
  const repOf = new Map((data.segments ?? []).map((seg) => [seg.id, seg]));
  const templates = {};
  const cards = [];
  const disps = [];
  for (const f of formations) {
    const id = f.templateId ?? "free";
    templates[id] = (templates[id] ?? 0) + 1;
    const raw = new Map((f.rawDancers ?? []).map((d) => [d.id, d]));
    let maxDisp = 0;
    if (id !== "free") {
      for (const d of f.dancers ?? []) {
        const r = raw.get(d.id);
        if (r) maxDisp = Math.max(maxDisp, Math.hypot(d.x - r.x, d.y - r.y));
      }
      disps.push(maxDisp);
    }
    const seg = repOf.get(f.id);
    cards.push({ id: f.id, start: seg?.start ?? null, end: seg?.end ?? null, rep: seg?.rep ?? null, templateId: id, maxDisp: round2(maxDisp) });
  }
  const free = templates.free ?? 0;
  const sorted = [...disps].sort((a, b) => a - b);
  return {
    formations: formations.length,
    free,
    freeRatio: formations.length > 0 ? round4(free / formations.length) : 0,
    templates,
    maxDisp: sorted.length ? round2(sorted[sorted.length - 1]) : 0,
    medianMaxDisp: sorted.length ? round2(sorted[Math.floor((sorted.length - 1) / 2)]) : 0,
    cards,
  };
}

function summarizeTruthRow(id, data) {
  const s = data.summary ?? {};
  const idn = data.identity ?? {};
  const covS = coverageSecondsOf(data.segments);
  const durS = Number(s.durationSeconds ?? 0);
  const tr = transitionStatsOf(data.segments, durS);
  return {
    id,
    group: HOLDOUT_IDS.has(id) ? "holdout" : "dev",
    status: "ok",
    K: s.expectedPeople ?? null,
    clicksSource: s.clicksSource ?? data.clicksSource ?? null,
    anchorsUsed: s.anchorsUsed ?? null,
    precheckS: s.precheck?.S ?? null,
    labelCoverage: s.labelCoverage ?? null,
    errors: idn.errors ?? 0,
    cells: idn.cells ?? 0,
    correct: idn.correct ?? 0,
    missing: idn.missing ?? 0,
    accuracy: idn.accuracy ?? 0,
    idSwitches: idn.idSwitches ?? 0,
    longestErrorS: idn.longestErrorS ?? 0,
    occludedCells: idn.occludedCells ?? 0,
    errorsLowConfidence: idn.errorsLowConfidence ?? 0,
    formations: s.formations ?? 0,
    needsReview: s.formationsNeedingReview ?? 0,
    stackFormations: s.stackFormations ?? 0,
    coverageS: covS,
    durationS: round2(durS),
    coverageRatio: durS > 0 ? round4(covS / durS) : 0,
    longTransitions10s: s.longTransitions10s ?? tr.longTransitions10s,
    maxTransitionS: s.maxTransitionS ?? tr.maxTransitionS,
    leadGapS: s.leadGapS ?? tr.leadGapS,
    tailGapS: s.tailGapS ?? tr.tailGapS,
    duplicateNeighbours: s.duplicateNeighbours ?? 0,
    repInTransitionCount: s.repInTransitionCount ?? 0,
    repInTransitionTimes: s.repInTransitionTimes ?? [],
    identityJumps: s.identityJumps ?? 0,
    identityJumpsPerMin: s.identityJumpsPerMin ?? 0,
    mergeEvents: s.mergeEvents ?? 0,
    conflictEvents: s.conflictEvents ?? 0,
    guessedFrameRatio: s.guessedFrameRatio ?? 0,
    coverageLoss: s.coverageLoss ?? null,
    snap: snapStatsOf(data),
    ...(data.identityScoring ? { unmatchedLabels: countUnmatchedLabels(data.identityScoring),
      reviewedBackups: countReviewedBackupLabels(data.identityScoring.scoredFrames, reviewedBackupBoxes[id] ?? []) } : {}),
    ...featureFieldsOf(s),
    ...(data.holds ? { holds: data.holds } : {}),
  };
}

/** 派活单 E：这段实际挂上的特征张数、特征路径的统计（没用特征时两项都没有，行与以前相同）。 */
function featureFieldsOf(s) {
  return {
    ...(s.osnet ? { featureShots: s.osnet.attached, ...(s.osnet.plan ? { samplePlan: s.osnet.plan } : {}) } : {}),
    ...(s.featurePath ? { featurePath: s.featurePath } : {}),
  };
}

function summarizeUnseenRow(id, data) {
  const s = data.summary ?? {};
  const covS = coverageSecondsOf(data.segments);
  const durS = Number(s.durationSeconds ?? 0);
  const tr = transitionStatsOf(data.segments, durS);
  const holds = data.holds ?? null;
  return {
    id,
    status: "ok",
    K: s.expectedPeople ?? null,
    anchorsUsed: s.anchorsUsed ?? null,
    precheckS: s.precheck?.S ?? null,
    labelCoverage: s.labelCoverage ?? null,
    identityJumps: s.identityJumps ?? 0,
    identityJumpsPerMin: s.identityJumpsPerMin ?? 0,
    formations: s.formations ?? 0,
    needsReview: s.formationsNeedingReview ?? 0,
    stackFormations: s.stackFormations ?? 0,
    coverageS: covS,
    durationS: round2(durS),
    coverageRatio: durS > 0 ? round4(covS / durS) : 0,
    longTransitions10s: s.longTransitions10s ?? tr.longTransitions10s,
    maxTransitionS: s.maxTransitionS ?? tr.maxTransitionS,
    leadGapS: s.leadGapS ?? tr.leadGapS,
    tailGapS: s.tailGapS ?? tr.tailGapS,
    duplicateNeighbours: s.duplicateNeighbours ?? 0,
    repInTransitionCount: s.repInTransitionCount ?? 0,
    repInTransitionTimes: s.repInTransitionTimes ?? [],
    mergeEvents: s.mergeEvents ?? 0,
    conflictEvents: s.conflictEvents ?? 0,
    guessedFrameRatio: s.guessedFrameRatio ?? 0,
    coverageLoss: s.coverageLoss ?? null,
    snap: snapStatsOf(data),
    ...featureFieldsOf(s),
    ...(holds ? { holds } : {}),
  };
}

/** 派活单 E：练习室 / ITZY 的小计（没有逐格真值，只有出卡、覆盖、跳变）。 */
function aggregateUnseen(rows) {
  const ok = rows.filter((r) => r && r.status === "ok");
  const sum = (k) => ok.reduce((acc, r) => acc + (Number(r[k]) || 0), 0);
  return {
    count: ok.length,
    formations: sum("formations"),
    needsReview: sum("needsReview"),
    coverageS: round2(sum("coverageS")),
    durationS: round2(sum("durationS")),
    identityJumps: sum("identityJumps"),
  };
}

/** 派活单 E：特征张数小计（合计 / 单段最多）。 */
function aggregateShots(rows) {
  const ok = rows.filter((r) => r && r.status === "ok" && Number.isFinite(r.featureShots));
  let max = 0;
  let maxId = null;
  for (const r of ok) if (r.featureShots > max) { max = r.featureShots; maxId = r.id; }
  return { count: ok.length, total: ok.reduce((acc, r) => acc + r.featureShots, 0), max, maxId };
}

/** 派活单 E：summary.md 第 5 节——调的一组 / 只看的一组分开，特征张数、否决清单。 */
function renderFeatureSummary(summary) {
  const all = [...summary.truth, ...summary.unseen, ...(summary.itzy ? [summary.itzy] : [])].filter((r) => r.status === "ok");
  if (!all.some((r) => Number.isFinite(r.featureShots))) return "";
  const isDev = (r) => (r.group ? r.group === "dev" : DEV_UNSEEN_IDS.has(r.id));
  const lines = ["## 5. 分组小计与特征张数（派活单 E）", ""];
  const g = summary.groups;
  lines.push("| 组 | 真值 errors / idSwitches / 认对 / 格 | 真值 出卡（待确认）/ 覆盖秒 | 练习室(+ITZY) 出卡（待确认）/ 覆盖秒 / 跳变 | 特征张数 合计 / 单段最多 |");
  lines.push("|---|---:|---:|---:|---:|");
  for (const [name, key] of [["调的一组", "dev"], ["只看的一组", "holdout"]]) {
    const t = summary.truthTotals[key];
    const u = g[key].unseen;
    const sh = g[key].shots;
    lines.push(`| ${name} | ${t.errors} / ${t.idSwitches} / ${t.correct} / ${t.cells}（${pct(t.accuracy)}） | ${t.formations}（${t.needsReview}）/ ${num(t.coverageS, 1)} | ${u.formations}（${u.needsReview}）/ ${num(u.coverageS, 1)} / ${u.identityJumps} | ${sh.total} / ${sh.max}（${sh.maxId ?? "-"}） |`);
  }
  lines.push("", "| 视频 | 组 | 特征张数 | 取样计划 | 特征路径 | 否决 / 存疑 / 回退 / 悬空 | 余量门去掉的框 | 否决清单 |", "|---|---|---:|---|---|---|---:|---|");
  for (const r of all) {
    const f = r.featurePath;
    const veto = f ? (f.veto ?? []).filter((v) => v.verdict === "veto").map((v) => `[${v.start.toFixed(1)}–${v.end.toFixed(1)}] ${v.label}→${v.other} m=${v.m.toFixed(2)}${v.after === null ? "（悬空）" : v.after !== undefined && v.after !== v.other ? `（改成 ${v.after}）` : ""}`).join("；") : "";
    lines.push(`| ${r.id} | ${isDev(r) ? "调" : "只看"} | ${Number.isFinite(r.featureShots) ? r.featureShots : "-"} | ${r.samplePlan ?? "全部"} | ${f ? (f.used ? "是" : `退回(${f.fallback})`) : "否"} | ${f && f.used ? `${f.vetoCuts ?? "-"} / ${f.vetoDoubts ?? "-"} / ${f.vetoReverted ?? "-"} / ${f.vetoUnresolved ?? "-"}` : "-"} | ${f && f.assignMarginDropped !== null && f.assignMarginDropped !== undefined ? f.assignMarginDropped : "-"} | ${veto} |`);
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

function aggregateTruth(rows) {
  const ok = rows.filter((r) => r.status === "ok");
  const sum = (k) => ok.reduce((acc, r) => acc + (Number(r[k]) || 0), 0);
  const cells = sum("cells");
  const correct = sum("correct");
  const errors = sum("errors");
  const coverageS = round2(sum("coverageS"));
  const durationS = round2(sum("durationS"));
  return {
    count: ok.length,
    pending: rows.length - ok.length,
    cells,
    correct,
    errors,
    missing: sum("missing"),
    accuracy: cells > 0 ? round4(correct / cells) : 0,
    idSwitches: sum("idSwitches"),
    maxLongestErrorS: ok.reduce((m, r) => Math.max(m, r.longestErrorS || 0), 0),
    formations: sum("formations"),
    needsReview: sum("needsReview"),
    stackFormations: sum("stackFormations"),
    coverageS,
    durationS,
    coverageRatio: durationS > 0 ? round4(coverageS / durationS) : 0,
    longTransitions10s: sum("longTransitions10s"),
    maxTransitionS: ok.reduce((m, r) => Math.max(m, r.maxTransitionS || 0), 0),
    duplicateNeighbours: sum("duplicateNeighbours"),
    repInTransitionCount: sum("repInTransitionCount"),
    identityJumps: sum("identityJumps"),
  };
}

function pct(v) {
  return Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : "-";
}

function num(v, digits = 2) {
  return Number.isFinite(v) ? Number(v).toFixed(digits) : "-";
}

function deltaStr(after, before, lowerIsBetter = true) {
  if (!Number.isFinite(after) || !Number.isFinite(before)) return "-";
  const d = round2(after - before);
  if (d === 0) return "0";
  const sign = d > 0 ? "+" : "";
  const tag = lowerIsBetter ? (d < 0 ? " (↓)" : " (↑)") : (d > 0 ? " (↑)" : " (↓)");
  return `${sign}${d}${tag}`;
}

function renderSummaryMarkdown(summary) {
  const lines = [];
  lines.push(`# 认人评测汇总`);
  lines.push("");
  lines.push(`- 生成时间：${summary.generatedAt}`);
  lines.push(`- 检测目录：\`${summary.truthDetDir}\``);
  lines.push(`- 练习室目录：\`${summary.unseenDir}\``);
  lines.push("");

  lines.push("## 1. 有认人真值视频");
  lines.push("");
  lines.push("| 视频 | 分组 | K | S | errors / cells | acc | idSwitches | formations | 出卡覆盖(s / %) | ≥10s过渡(最长) | 重复邻卡 | 走位代表帧 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of summary.truth) {
    if (r.status !== "ok") {
      lines.push(`| ${r.id} | ${r.group} | - | - | *(pending: ${r.reason})* | - | - | - | - | - | - | - |`);
      continue;
    }
    lines.push(
      `| ${r.id} | ${r.group} | ${r.K} | ${num(r.precheckS, 2)} | ${r.errors} / ${r.cells} | ${pct(r.accuracy)} | ${r.idSwitches} | ${r.formations} (${r.needsReview}) | ${num(r.coverageS, 1)} (${pct(r.coverageRatio)}) | ${r.longTransitions10s} (${num(r.maxTransitionS, 1)}s) | ${r.duplicateNeighbours} | ${r.repInTransitionCount} |`,
    );
  }
  const tAll = summary.truthTotals.all;
  const tDev = summary.truthTotals.dev;
  const tHold = summary.truthTotals.holdout;
  lines.push(
    `| **合计(Dev ${tDev.count}段)** | dev | - | - | **${tDev.errors} / ${tDev.cells}** | **${pct(tDev.accuracy)}** | **${tDev.idSwitches}** | ${tDev.formations} (${tDev.needsReview}) | ${num(tDev.coverageS, 1)} (${pct(tDev.coverageRatio)}) | ${tDev.longTransitions10s} (max ${num(tDev.maxTransitionS, 1)}s) | ${tDev.duplicateNeighbours} | ${tDev.repInTransitionCount} |`,
  );
  lines.push(
    `| **合计(Holdout ${tHold.count}段)** | holdout | - | - | **${tHold.errors} / ${tHold.cells}** | **${pct(tHold.accuracy)}** | **${tHold.idSwitches}** | ${tHold.formations} (${tHold.needsReview}) | ${num(tHold.coverageS, 1)} (${pct(tHold.coverageRatio)}) | ${tHold.longTransitions10s} (max ${num(tHold.maxTransitionS, 1)}s) | ${tHold.duplicateNeighbours} | ${tHold.repInTransitionCount} |`,
  );
  lines.push(
    `| **总计(${tAll.count}段)** | all | - | - | **${tAll.errors} / ${tAll.cells}** | **${pct(tAll.accuracy)}** | **${tAll.idSwitches}** | ${tAll.formations} (${tAll.needsReview}) | ${num(tAll.coverageS, 1)} (${pct(tAll.coverageRatio)}) | ${tAll.longTransitions10s} (max ${num(tAll.maxTransitionS, 1)}s) | ${tAll.duplicateNeighbours} | ${tAll.repInTransitionCount} |`,
  );
  lines.push("");

  lines.push("## 2. 5 段练习室视频");
  lines.push("");
  lines.push("| 视频 | K | S | 认人覆盖 | jumps | formations (rev) | stack | 出卡覆盖(s / %) | ≥10s过渡(最长) | 重复邻卡 | 走位代表帧 |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of summary.unseen) {
    if (r.status !== "ok") {
      lines.push(`| ${r.id} | - | - | - | *(missing)* | - | - | - | - | - | - |`);
      continue;
    }
    lines.push(
      `| ${r.id} | ${r.K} | ${num(r.precheckS, 2)} | ${pct(r.labelCoverage)} | ${r.identityJumps} | ${r.formations} (${r.needsReview}) | ${r.stackFormations} | ${num(r.coverageS, 1)} / ${num(r.durationS, 1)} (${pct(r.coverageRatio)}) | ${r.longTransitions10s} (${num(r.maxTransitionS, 1)}s) | ${r.duplicateNeighbours} | ${r.repInTransitionCount} |`,
    );
  }
  lines.push("");

  if (summary.itzy) {
    lines.push("## 3. ITZY 防退化对照");
    lines.push("");
    const r = summary.itzy;
    if (r.status === "ok") {
      lines.push(
        `- clicks 来源：\`${r.clicksFrom}\`，K=${r.K}，anchors=${r.anchorsUsed}，labelCoverage=${pct(r.labelCoverage)}，formations=${r.formations}（needsReview=${r.needsReview}，stack=${r.stackFormations}），出卡覆盖=${num(r.coverageS, 1)}s / ${num(r.durationS, 1)}s（${pct(r.coverageRatio)}），≥10s过渡=${r.longTransitions10s}（最长 ${num(r.maxTransitionS, 1)}s），重复邻卡=${r.duplicateNeighbours}，走位代表帧=${r.repInTransitionCount}，identityJumps=${r.identityJumps}`,
      );
      if (r.holds) {
        const h = r.holds;
        lines.push(
          `- 站定真值：holdRecall=${h.holdRecall.hit}/${h.holdRecall.total} (${pct(h.holdRecall.ratio)})` +
            `${h.holdRecall.missed.length ? ` [漏: ${h.holdRecall.missed.join(",")}]` : ""}，missedHoldRecall(C)=${h.missedHoldRecall.hit}/${h.missedHoldRecall.total} (${pct(h.missedHoldRecall.ratio)})，` +
            `spuriousHolds=${h.spuriousHolds.count}${h.spuriousHolds.times.length ? ` [${h.spuriousHolds.times.join(",")}]` : ""}，` +
            `orderMatch=${h.orderMatch.matched}/${h.orderMatch.total} (${pct(h.orderMatch.ratio)})，duplicatePairsMerged=${h.duplicatePairsMerged.merged}/${h.duplicatePairsMerged.total}`,
        );
      }
    } else {
      lines.push(`- 未运行：${r.reason}`);
    }
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

/** 只看代表时刻的站定真值指标（与 tools/replay/metrics.ts computeTruthMetrics 的 holdRecall / spuriousHolds 同口径），供对照旧结果补算。 */
function holdsFromReps(segments, truth) {
  const tol = truth.toleranceSeconds ?? 1.5;
  const inHold = (t, hold) => t >= hold.start - tol - 1e-6 && t <= hold.end + tol + 1e-6;
  const reps = (segments ?? []).map((seg) => seg.rep);
  const high = truth.holds.filter((hold) => hold.confidence === "high");
  const hit = high.filter((hold) => reps.some((t) => inHold(t, hold))).length;
  const spurious = reps.filter((t) => !truth.holds.some((hold) => inHold(t, hold)));
  return { hit, total: high.length, spurious: spurious.length };
}

/** 有站定真值的视频（studio-07 / 09 / 13 和 ITZY）：基线与改后 holdRecall / spuriousHolds（都按各自输出的代表时刻补算）。 */
function renderHoldTruthCompare(baseDir, candDir) {
  const lines = ["## 4. 站定真值（holdRecall 只数 high；spurious = 代表时刻不在任何真值时段 ±1.5 秒内）", "",
    "| 视频 | holdRecall (基→改) | spuriousHolds (基→改) |", "|---|---:|---:|"];
  const items = ["studio-07", "studio-09", "studio-13"].map((id) => ({
    id, file: path.join("truth", `${id}.json`),
    truth: path.resolve(REPO_ROOT, ".workflow", "rtmo-finetune", "step5", "truth", `${id}-holds-truth.json`),
  }));
  items.push({ id: "itzy", file: "itzy.json", truth: path.resolve(REPO_ROOT, ".workflow", "itzy-review", "itzy-holds-truth.json") });
  for (const item of items) {
    const b = path.join(baseDir, item.file);
    const c = path.join(candDir, item.file);
    if (!fs.existsSync(b) || !fs.existsSync(c) || !fs.existsSync(item.truth)) continue;
    const truth = readJson(item.truth);
    const hb = holdsFromReps(readJson(b).segments, truth);
    const hc = holdsFromReps(readJson(c).segments, truth);
    lines.push(`| ${item.id} | ${hb.hit}/${hb.total} → ${hc.hit}/${hc.total} | ${hb.spurious} → ${hc.spurious} |`);
  }
  lines.push("");
  return `${lines.join("\n")}\n`;
}

/** 派活单 C：summary.md 第 4 节，每段吸附统计。 */
function renderSnapSummary(summary) {
  const rows = [...summary.truth, ...summary.unseen, ...(summary.itzy ? [summary.itzy] : [])].filter((r) => r.status === "ok" && r.snap);
  const lines = ["## 4. 吸附（自由队形张数 / 占比、吸附后单人最大位移，舞台格）", "",
    "| 视频 | 卡 | 自由队形 | 最大位移（中位 / 最大） | 模板张数 |", "|---|---:|---:|---:|---|"];
  let forms = 0;
  let free = 0;
  for (const r of rows) {
    const t = Object.entries(r.snap.templates).filter(([id]) => id !== "free").sort((a, b) => b[1] - a[1]).map(([id, n]) => `${id}×${n}`).join(" ");
    lines.push(`| ${r.id} | ${r.snap.formations} | ${r.snap.free}（${pct(r.snap.freeRatio)}） | ${num(r.snap.medianMaxDisp, 1)} / ${num(r.snap.maxDisp, 1)} | ${t} |`);
    forms += r.snap.formations;
    free += r.snap.free;
  }
  lines.push(`| **合计** | ${forms} | **${free}（${pct(forms ? free / forms : 0)}）** | - | - |`);
  lines.push("");
  return `${lines.join("\n")}\n`;
}

/** 派活单 C：compare.md 第 5 节，按各自输出 JSON 补算吸附统计，逐段比自由队形张数，并逐张列模板变了的卡（按起止重叠配对）。 */
function renderSnapCompare(baseDir, candDir) {
  const files = [...TRUTH_VIDEOS.map((id) => ({ id, file: path.join("truth", `${id}.json`) })),
    ...UNSEEN_VIDEOS.map((id) => ({ id, file: path.join("unseen", `${id}.json`) })), { id: "itzy", file: "itzy.json" }];
  const lines = ["## 5. 吸附（自由队形张数基→改；模板变了的卡逐张列）", "",
    "| 视频 | 卡 (基→改) | 自由队形 (基→改) | 最大位移 中位 / 最大 (基→改) |", "|---|---:|---:|---:|"];
  const changes = [];
  let fb = 0; let fc = 0; let nb = 0; let nc = 0;
  for (const item of files) {
    const b = path.join(baseDir, item.file);
    const c = path.join(candDir, item.file);
    if (!fs.existsSync(b) || !fs.existsSync(c)) continue;
    const sb = snapStatsOf(readJson(b));
    const sc = snapStatsOf(readJson(c));
    fb += sb.free; fc += sc.free; nb += sb.formations; nc += sc.formations;
    lines.push(`| ${item.id} | ${sb.formations} → ${sc.formations} | ${sb.free}（${pct(sb.freeRatio)}） → ${sc.free}（${pct(sc.freeRatio)}） | ${num(sb.medianMaxDisp, 1)} / ${num(sb.maxDisp, 1)} → ${num(sc.medianMaxDisp, 1)} / ${num(sc.maxDisp, 1)} |`);
    for (const card of sc.cards) {
      const twin = sb.cards.find((x) => x.start !== null && card.start !== null && Math.min(x.end, card.end) - Math.max(x.start, card.start) > 0);
      if (!twin) { changes.push(`| ${item.id} | ${card.start}–${card.end}（${card.rep}） | （新卡） | ${card.templateId} |`); continue; }
      if (twin.templateId !== card.templateId) {
        changes.push(`| ${item.id} | ${card.start}–${card.end}（${card.rep}） | ${twin.templateId} | ${card.templateId} |`);
      }
    }
  }
  lines.push(`| **合计** | ${nb} → ${nc} | **${fb}（${pct(nb ? fb / nb : 0)}） → ${fc}（${pct(nc ? fc / nc : 0)}）** | - |`);
  lines.push("", "| 视频 | 卡（改后起止 / 代表） | 基线模板 | 改后模板 |", "|---|---|---|---|", ...changes, "");
  return `${lines.join("\n")}\n`;
}

function renderCompareMarkdown(base, cand) {
  const lines = [];
  lines.push(`# 基线 vs 改后对照`);
  lines.push("");
  lines.push(`- 基线时间：${base.generatedAt}`);
  lines.push(`- 改后时间：${cand.generatedAt}`);
  lines.push("");

  const baseTruthMap = new Map(base.truth.map((r) => [r.id, r]));
  lines.push("## 1. 有认人真值视频（仅统计两边均就绪的视频）");
  lines.push("");
  lines.push("| 视频 | 分组 | errors (基→改) | idSwitches (基→改) | formations (基→改) | 覆盖(s / %) (基→改) | ≥10s过渡(最长) | 重复邻卡 | 走位代表帧 |");
  lines.push("|---|---|---:|---:|---:|---:|---:|---:|---:|");

  const commonBase = [];
  const commonCand = [];
  for (const r of cand.truth) {
    const b = baseTruthMap.get(r.id);
    if (!b || b.status !== "ok" || r.status !== "ok") {
      lines.push(`| ${r.id} | ${r.group} | *(跳过：基线=${b?.status ?? "无"} / 改后=${r.status})* | - | - | - | - | - | - |`);
      continue;
    }
    commonBase.push(b);
    commonCand.push(r);
    const ltStr = Number.isFinite(b.longTransitions10s)
      ? `${b.longTransitions10s}(${num(b.maxTransitionS, 1)}s) → ${r.longTransitions10s}(${num(r.maxTransitionS, 1)}s)`
      : `- → ${r.longTransitions10s}(${num(r.maxTransitionS, 1)}s)`;
    const dupStr = Number.isFinite(b.duplicateNeighbours) ? `${b.duplicateNeighbours} → ${r.duplicateNeighbours}` : `- → ${r.duplicateNeighbours}`;
    const repStr = Number.isFinite(b.repInTransitionCount) ? `${b.repInTransitionCount} → ${r.repInTransitionCount}` : `- → ${r.repInTransitionCount}`;
    lines.push(
      `| ${r.id} | ${r.group} | ${b.errors} → ${r.errors} ${deltaStr(r.errors, b.errors, true)} | ${b.idSwitches} → ${r.idSwitches} ${deltaStr(r.idSwitches, b.idSwitches, true)} | ${b.formations} → ${r.formations} | ${num(b.coverageS, 1)}(${pct(b.coverageRatio)}) → ${num(r.coverageS, 1)}(${pct(r.coverageRatio)}) | ${ltStr} | ${dupStr} | ${repStr} |`,
    );
  }
  const aggB = aggregateTruth(commonBase);
  const aggC = aggregateTruth(commonCand);
  lines.push(
    `| **共同总计(${aggC.count}段)** | all | **${aggB.errors} → ${aggC.errors}** ${deltaStr(aggC.errors, aggB.errors, true)} | **${aggB.idSwitches} → ${aggC.idSwitches}** ${deltaStr(aggC.idSwitches, aggB.idSwitches, true)} | **${aggB.formations} → ${aggC.formations}** | **${num(aggB.coverageS, 1)}(${pct(aggB.coverageRatio)}) → ${num(aggC.coverageS, 1)}(${pct(aggC.coverageRatio)})** | ${aggB.longTransitions10s}(${num(aggB.maxTransitionS, 1)}s) → ${aggC.longTransitions10s}(${num(aggC.maxTransitionS, 1)}s) | ${aggB.duplicateNeighbours} → ${aggC.duplicateNeighbours} | ${aggB.repInTransitionCount} → ${aggC.repInTransitionCount} |`,
  );
  lines.push("");

  const baseUnseenMap = new Map(base.unseen.map((r) => [r.id, r]));
  lines.push("## 2. 5 段练习室视频");
  lines.push("");
  lines.push("| 视频 | formations (基→改) | stack (基→改) | 出卡覆盖(s / %) (基→改) | ≥10s过渡(最长) (基→改) | 重复邻卡 | 走位代表帧 | jumps |");
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|");
  for (const r of cand.unseen) {
    const b = baseUnseenMap.get(r.id);
    if (!b || b.status !== "ok" || r.status !== "ok") continue;
    const stackStr = Number.isFinite(b.stackFormations) ? `${b.stackFormations} → ${r.stackFormations}` : `- → ${r.stackFormations}`;
    const ltStr = Number.isFinite(b.longTransitions10s)
      ? `${b.longTransitions10s}(${num(b.maxTransitionS, 1)}s) → ${r.longTransitions10s}(${num(r.maxTransitionS, 1)}s)`
      : `- → ${r.longTransitions10s}(${num(r.maxTransitionS, 1)}s)`;
    const dupStr = Number.isFinite(b.duplicateNeighbours) ? `${b.duplicateNeighbours} → ${r.duplicateNeighbours}` : `- → ${r.duplicateNeighbours}`;
    const repStr = Number.isFinite(b.repInTransitionCount) ? `${b.repInTransitionCount} → ${r.repInTransitionCount}` : `- → ${r.repInTransitionCount}`;
    lines.push(
      `| ${r.id} | ${b.formations} → ${r.formations} | ${stackStr} | ${num(b.coverageS, 1)}(${pct(b.coverageRatio)}) → ${num(r.coverageS, 1)}(${pct(r.coverageRatio)}) | ${ltStr} | ${dupStr} | ${repStr} | ${b.identityJumps} → ${r.identityJumps} |`,
    );
  }
  lines.push("");

  if (base.itzy?.status === "ok" && cand.itzy?.status === "ok") {
    const b = base.itzy;
    const c = cand.itzy;
    lines.push("## 3. ITZY 防退化");
    lines.push("");
    lines.push(
      `- formations: ${b.formations} → ${c.formations}, needsReview: ${b.needsReview} → ${c.needsReview}, coverageS: ${num(b.coverageS, 1)}(${pct(b.coverageRatio)}) → ${num(c.coverageS, 1)}(${pct(c.coverageRatio)}), ≥10s过渡: ${b.longTransitions10s ?? "-"}(${num(b.maxTransitionS, 1)}s) → ${c.longTransitions10s}(${num(c.maxTransitionS, 1)}s), dupNeighbours: ${b.duplicateNeighbours ?? "-"} → ${c.duplicateNeighbours}, repInTransition: ${b.repInTransitionCount ?? "-"} → ${c.repInTransitionCount}, identityJumps: ${b.identityJumps} → ${c.identityJumps}`,
    );
    if (c.holds) {
      const bh = b.holds;
      const ch = c.holds;
      lines.push(
        `- holdRecall: ${bh ? `${bh.holdRecall.hit}/${bh.holdRecall.total}(${pct(bh.holdRecall.ratio)})` : "-"} → ${ch.holdRecall.hit}/${ch.holdRecall.total}(${pct(ch.holdRecall.ratio)}), ` +
          `spuriousHolds: ${bh ? bh.spuriousHolds.count : "-"} → ${ch.spuriousHolds.count}, ` +
          `orderMatch: ${bh ? `${bh.orderMatch.matched}/${bh.orderMatch.total}(${pct(bh.orderMatch.ratio)})` : "-"} → ${ch.orderMatch.matched}/${ch.orderMatch.total}(${pct(ch.orderMatch.ratio)}), ` +
          `dupMerged: ${bh ? `${bh.duplicatePairsMerged.merged}/${bh.duplicatePairsMerged.total}` : "-"} → ${ch.duplicatePairsMerged.merged}/${ch.duplicatePairsMerged.total}`,
      );
    }
    lines.push("");
  }

  return `${lines.join("\n")}\n`;
}

export const PLAN_PERTURBATIONS = [
  "rank2", "middle", "random:101", "random:102", "random:103", "random:104",
  ...[0.005, 0.02, 0.05].flatMap((sigma) => [201, 202, 203, 204].map((seed) => `noise:${seed}:${sigma}`)),
  "parameter:minSeconds:0.5", "parameter:minSeconds:1.5",
  "parameter:ratePerSecond:0.75", "parameter:ratePerSecond:1.25",
  "parameter:edgePerTrack:2", "parameter:edgePerTrack:4",
];

async function runDistribution({ outDir, truthDetDir, replayJs, onlySet }) {
  const count = Number(arg("--distribution"));
  const workers = Number(arg("--jobs", "4"));
  if (!Number.isInteger(count) || count < 20 || count > PLAN_PERTURBATIONS.length ||
      !Number.isInteger(workers) || workers < 1 || workers > 16) {
    throw new Error(`--distribution expects 20–${PLAN_PERTURBATIONS.length} trials and --jobs 1–16`);
  }
  const plan = arg("--sample-plan", "C");
  const legacy = hasFlag("--frozen-e");
  if (plan === "all" || !arg("--osnet-dir")) throw new Error("Distribution requires a sparse sample plan and an embedding directory");
  const ids = TRUTH_VIDEOS.filter((id) => !onlySet || onlySet.has(id));
  if (!ids.length) throw new Error("No truth videos selected");
  const pass = PASS_THROUGH_ARGS.filter((name) => !["--plan-perturb", "--sample-plan"].includes(name))
    .flatMap((name) => arg(name) === undefined ? [] : [name, arg(name)]);
  const trials = PLAN_PERTURBATIONS.slice(0, count).map((perturbation, seed) => ({ seed, perturbation, rows: [] }));
  let next = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < trials.length) {
      const trial = trials[next++];
      const dir = path.join(outDir, String(trial.seed).padStart(2, "0"));
      fs.mkdirSync(dir, { recursive: true });
      const [mode, key, value] = trial.perturbation.split(":");
      const legacyPick = { middle: "mid", random: `rand:${key}` }[mode] ?? trial.perturbation;
      const env = legacy ? { ...process.env, VO_PICK: mode === "parameter" ? "best" : legacyPick,
        VO_PLAN: mode === "parameter" ? JSON.stringify({ [key]: Number(value) }) : "" } : process.env;
      for (const id of ids) {
        const out = path.join(dir, `${id}.json`);
        const args = [replayJs, "--detection", path.join(truthDetDir, `${id}.json`), "--sparse-truth", id,
          "--video-id", id, "--out", out, "--sample-plan", plan, ...pass,
          ...(legacy ? [] : ["--plan-perturb", trial.perturbation, "--identity-only"])];
        try {
          await execAsync(process.execPath, args, { cwd: REPO_ROOT, env });
        } catch (error) {
          throw new Error(`Trial ${trial.seed}, ${id}: ${error.stderr ?? error.message}`, { cause: error });
        }
        const json = readJson(out);
        const score = json.identity ?? json;
        for (const key of ["cells", "errors", "idSwitches", "correct", "missing"]) {
          if (!Number.isFinite(score[key])) throw new Error(`No ${key} in ${out}`);
        }
        const outside = countUnmatchedLabels(json.identityScoring);
        const backups = countReviewedBackupLabels(json.identityScoring.scoredFrames, reviewedBackupBoxes[id] ?? []);
        trial.rows.push({ id, cells: score.cells, errors: score.errors, idSwitches: score.idSwitches,
          outside: outside.count, numbered: outside.labelled, backupLabels: backups.labelled, backupReviewed: backups.reviewed,
          correct: score.correct, missing: score.missing, featureShots: json.featureShots ?? json.summary?.osnet?.attached ?? null });
        delete json.identityScoring;
        fs.writeFileSync(out, JSON.stringify(legacy ? trial.rows.at(-1) : json), "utf8");
      }
      fs.writeFileSync(path.join(dir, "trial.json"), JSON.stringify(trial, null, 2), "utf8");
      console.log(`[distribution] ${trial.seed}: ${trial.perturbation}, ${trial.rows.length}/${ids.length} videos`);
    }
  }));
  const stats = (select) => Object.fromEntries(["errors", "idSwitches", "correct", "missing", "outside", "numbered", "backupLabels", "backupReviewed"].map((key) => {
    const values = trials.map(({ rows }) => rows.filter(select).reduce((n, row) => n + row[key], 0)).sort((a, b) => a - b);
    const median = (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
    return [key, { mean: round2(values.reduce((a, b) => a + b, 0) / values.length), median, min: values[0], max: values.at(-1) }];
  }));
  fs.writeFileSync(path.join(outDir, "distribution.json"), JSON.stringify({
    count, replayJs, pass, plan, ids, trials,
    all: stats(() => true), dev: stats((r) => !HOLDOUT_IDS.has(r.id)), holdout: stats((r) => HOLDOUT_IDS.has(r.id)),
    perVideo: Object.fromEntries(ids.map((id) => [id, stats((r) => r.id === id)])),
  }, null, 2), "utf8");
}

async function main() {
  const outDir = path.resolve(REPO_ROOT, arg("--out-dir", ".workflow/basic-fixes/work-a/latest"));
  const truthDetDir = arg("--truth-dir", "D:\\karpose-data\\eval\\rtmo-l-ft-e12\\new\\videos");
  const unseenDir = arg("--unseen-dir", "D:\\karpose-data\\eval\\fq-unseen");
  const itzyDancePrimary = arg("--itzy-dance", "C:\\Users\\zhou_\\Downloads\\未命名编舞(5).dance");
  const itzyDanceFallback = path.join(unseenDir, "selfcheck", "data", "itzy-phone-dance.json");
  const comparePath = arg("--compare");
  const cardBaseline = arg("--itzy-card-baseline");
  const onlyArg = arg("--only");
  const onlySet = onlyArg ? new Set(onlyArg.split(",").map((s) => s.trim()).filter(Boolean)) : null;
  const replayJs = path.resolve(REPO_ROOT, arg("--replay-js", APP_REPLAY_JS));

  if (!arg("--replay-js") && (hasFlag("--build") || !fs.existsSync(replayJs))) {
    console.log("[eval] 编译 app_replay...");
    execFileSync(process.execPath, [BUILD_MJS], { cwd: REPO_ROOT, stdio: "inherit" });
  }
  if (arg("--distribution") !== undefined) return runDistribution({ outDir, truthDetDir, replayJs, onlySet });

  fs.mkdirSync(path.join(outDir, "truth"), { recursive: true });
  fs.mkdirSync(path.join(outDir, "unseen"), { recursive: true });

  const truthRows = [];
  for (const id of TRUTH_VIDEOS) {
    if (onlySet && !onlySet.has(id)) continue;
    const detPath = path.join(truthDetDir, `${id}.json`);
    if (!fs.existsSync(detPath)) {
      console.log(`[truth] ${id}: 跳过（尚未生成 ${detPath}）`);
      truthRows.push({
        id,
        group: HOLDOUT_IDS.has(id) ? "holdout" : "dev",
        status: "pending",
        reason: "detection json missing",
      });
      continue;
    }
    const outPath = path.join(outDir, "truth", `${id}.json`);
    const t0 = Date.now();
    // 派活单 B：studio-07 / 09 / 13 有 Fable 盲标的站定真值（rtmo-finetune step5），一起算 holdRecall / spuriousHolds。
    const holdsTruth = path.resolve(REPO_ROOT, ".workflow", "rtmo-finetune", "step5", "truth", `${id}-holds-truth.json`);
    runReplay(replayJs, ["--detection", detPath, "--sparse-truth", id, "--video-id", id, "--out", outPath,
      ...(fs.existsSync(holdsTruth) ? ["--holds-truth", holdsTruth] : [])]);
    const row = summarizeTruthRow(id, readJson(outPath));
    truthRows.push(row);
    console.log(
      `[truth] ${id}: err=${row.errors}/${row.cells} (${pct(row.accuracy)}), sw=${row.idSwitches}, longErr=${row.longestErrorS}s, form=${row.formations} (rev=${row.needsReview}) [${Date.now() - t0}ms]`,
    );
  }

  const unseenRows = [];
  for (const id of UNSEEN_VIDEOS) {
    if (onlySet && !onlySet.has(id)) continue;
    const detPath = path.join(unseenDir, "videos", `${id}.json`);
    const fixPath = path.join(unseenDir, "naming", id, "fixture.json");
    if (!fs.existsSync(detPath) || !fs.existsSync(fixPath)) {
      console.log(`[unseen] ${id}: 跳过（缺少检测或点名）`);
      unseenRows.push({ id, status: "missing", reason: "detection or fixture missing" });
      continue;
    }
    const outPath = path.join(outDir, "unseen", `${id}.json`);
    const t0 = Date.now();
    runReplay(replayJs, ["--detection", detPath, "--clicks-from", fixPath, "--video-id", id, "--out", outPath]);
    const row = summarizeUnseenRow(id, readJson(outPath));
    unseenRows.push(row);
    console.log(
      `[unseen] ${id}: jumps=${row.identityJumps} (${row.identityJumpsPerMin}/m), form=${row.formations} (rev=${row.needsReview}), cov=${row.coverageS}s/${row.durationS}s, labelCov=${pct(row.labelCoverage)} [${Date.now() - t0}ms]`,
    );
  }

  let itzyRow = null;
  if (!onlySet || onlySet.has("itzy")) {
    const itzyDet = path.join(truthDetDir, "itzy.json");
    const itzyClicks = fs.existsSync(itzyDancePrimary)
      ? itzyDancePrimary
      : fs.existsSync(itzyDanceFallback)
        ? itzyDanceFallback
        : null;
    const itzyHoldsTruth = path.resolve(REPO_ROOT, arg("--itzy-holds-truth", ".workflow/itzy-review/itzy-holds-truth.json"));
    if (fs.existsSync(itzyDet) && itzyClicks) {
      const outPath = path.join(outDir, "itzy.json");
      const t0 = Date.now();
      const itzyArgs = ["--detection", itzyDet, "--clicks-from", itzyClicks, "--video-id", "itzy", "--out", outPath];
      if (fs.existsSync(itzyHoldsTruth)) {
        itzyArgs.push("--holds-truth", itzyHoldsTruth);
      }
      runReplay(replayJs, itzyArgs);
      itzyRow = { ...summarizeUnseenRow("itzy", readJson(outPath)), clicksFrom: itzyClicks };
      const hStr = itzyRow.holds
        ? ` recall=${itzyRow.holds.holdRecall.hit}/${itzyRow.holds.holdRecall.total} spur=${itzyRow.holds.spuriousHolds.count}`
        : "";
      console.log(
        `[itzy] jumps=${itzyRow.identityJumps}, form=${itzyRow.formations} (rev=${itzyRow.needsReview}), cov=${itzyRow.coverageS}s/${itzyRow.durationS}s${hStr} [${Date.now() - t0}ms]`,
      );
    } else {
      itzyRow = { id: "itzy", status: "missing", reason: "itzy detection or dance missing" };
    }
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    truthDetDir,
    unseenDir,
    truth: truthRows,
    truthTotals: {
      dev: aggregateTruth(truthRows.filter((r) => r.group === "dev")),
      holdout: aggregateTruth(truthRows.filter((r) => r.group === "holdout")),
      all: aggregateTruth(truthRows),
    },
    unseen: unseenRows,
    itzy: itzyRow,
    // 派活单 E：按调的一组 / 只看的一组分开的练习室小计和特征张数
    groups: {
      dev: {
        unseen: aggregateUnseen(unseenRows.filter((r) => DEV_UNSEEN_IDS.has(r.id))),
        shots: aggregateShots([...truthRows.filter((r) => r.group === "dev"), ...unseenRows.filter((r) => DEV_UNSEEN_IDS.has(r.id))]),
      },
      holdout: {
        unseen: aggregateUnseen([...unseenRows.filter((r) => !DEV_UNSEEN_IDS.has(r.id)), itzyRow]),
        shots: aggregateShots([...truthRows.filter((r) => r.group === "holdout"), ...unseenRows.filter((r) => !DEV_UNSEEN_IDS.has(r.id)), itzyRow]),
      },
      all: { shots: aggregateShots([...truthRows, ...unseenRows, itzyRow]) },
    },
  };
  if (itzyRow?.status === "ok" && cardBaseline) {
    summary.itzyCardDiff = compareCards(readJson(cardBaseline), readJson(path.join(outDir, "itzy.json")));
  }

  const summaryJsonPath = path.join(outDir, "summary.json");
  const summaryMdPath = path.join(outDir, "summary.md");
  fs.writeFileSync(summaryJsonPath, `${JSON.stringify(summary, null, 2)}\n`, "utf8");
  fs.writeFileSync(summaryMdPath, renderSummaryMarkdown(summary) + renderSnapSummary(summary) + renderFeatureSummary(summary), "utf8");
  console.log(`[eval] 已写出：\n  - ${summaryJsonPath}\n  - ${summaryMdPath}`);

  if (comparePath && fs.existsSync(comparePath)) {
    const base = readJson(comparePath);
    const compareMd = renderCompareMarkdown(base, summary) + renderHoldTruthCompare(path.dirname(path.resolve(comparePath)), outDir)
      + renderSnapCompare(path.dirname(path.resolve(comparePath)), outDir);
    const compareMdPath = path.join(outDir, "compare.md");
    fs.writeFileSync(compareMdPath, compareMd, "utf8");
    console.log(`  - ${compareMdPath}`);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
