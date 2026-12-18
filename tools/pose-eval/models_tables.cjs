// 派活单 E · M 线：各外观模型在冻结旧管线下的评测结果并排（读每组的 summary.json 和逐段输出），输出 markdown。
// 用法：node tools/pose-eval/models_tables.cjs <eval-root> [组名,组名,...] > tables.md
//   <eval-root> 下每组一个目录（colour、osnet-x025、osnet-x1、osnet-ain、clipreid ...），各有 summary.json、truth/、unseen/。
const fs = require("fs");
const path = require("path");

const root = process.argv[2];
const wanted = process.argv[3] ? process.argv[3].split(",") : ["colour", "osnet-x025", "osnet-x1", "osnet-ain", "clipreid", "clipreid-bn"];
const LABEL = {
  colour: "颜色", "osnet-x025": "OSNet x0.25", "osnet-x1": "OSNet x1.0", "osnet-ain": "OSNet-AIN x1.0", clipreid: "CLIP-ReID", "clipreid-bn": "CLIP-ReID（BN 后）",
  "osnet-x025-2.5hz": "x0.25 @2.5Hz", "osnet-x1-2.5hz": "x1.0 @2.5Hz", "osnet-ain-2.5hz": "AIN @2.5Hz", "clipreid-2.5hz": "CLIP-ReID @2.5Hz", "clipreid-bn-2.5hz": "CLIP-ReID（BN 后）@2.5Hz",
};
const G = wanted.filter((g) => fs.existsSync(path.join(root, g, "summary.json")));
const S = Object.fromEntries(G.map((g) => [g, JSON.parse(fs.readFileSync(path.join(root, g, "summary.json"), "utf8"))]));
const lab = (g) => LABEL[g] ?? g;
const pct = (v) => (v * 100).toFixed(1) + "%";
const HOLDOUT = new Set(["studio-07", "studio-09", "studio-13"]);
const SAME = new Set(["studio-06", "studio-11", "studio-13"]);
const out = [];
const head = (first) => { out.push(`| ${first} | ` + G.map(lab).join(" | ") + " |"); };
const sumOf = (g, f, keep = () => true) => S[g].truth.filter((r) => keep(r.id)).reduce((s, r) => s + (r[f] ?? 0), 0);
const triple = (g, keep) => `${sumOf(g, "errors", keep)} / ${sumOf(g, "idSwitches", keep)} / ${sumOf(g, "correct", keep)}/${sumOf(g, "cells", keep)}（${pct(sumOf(g, "correct", keep) / Math.max(1, sumOf(g, "cells", keep)))}） / ${sumOf(g, "formations", keep)} / ${sumOf(g, "coverageS", keep).toFixed(1)}`;

out.push("### 合计\n");
head("指标");
out.push("|---|" + G.map(() => "---:|").join(""));
const hold = (g, id) => { const r = S[g].truth.find((x) => x.id === id); return r?.holds ? `${r.holds.holdRecall.hit}/${r.holds.holdRecall.total}` : "-"; };
const rows = [
  ["14 段 errors（错认）", (g) => sumOf(g, "errors")],
  ["14 段 idSwitches（对调）", (g) => sumOf(g, "idSwitches")],
  ["14 段 认对格数 / 总格（认人覆盖）", (g) => `${sumOf(g, "correct")} / ${sumOf(g, "cells")}（${pct(sumOf(g, "correct") / sumOf(g, "cells"))}）`],
  ["14 段 缺号格", (g) => sumOf(g, "missing")],
  ["14 段 labelCoverage 平均", (g) => pct(S[g].truth.reduce((s, r) => s + r.labelCoverage, 0) / S[g].truth.length)],
  ["14 段 出卡", (g) => sumOf(g, "formations")],
  ["14 段 覆盖秒数", (g) => sumOf(g, "coverageS").toFixed(1)],
  ["14 段 ≥10 秒长过渡", (g) => sumOf(g, "longTransitions10s")],
  ["调的一组 dev 11 段：错认 / 对调 / 认对 / 出卡 / 覆盖秒", (g) => triple(g, (id) => !HOLDOUT.has(id))],
  ["只看不调 holdout 3 段：错认 / 对调 / 认对 / 出卡 / 覆盖秒", (g) => triple(g, (id) => HOLDOUT.has(id))],
  ["同款衣服三段（06 / 11 / 13）：错认 / 对调 / 认对 / 出卡 / 覆盖秒", (g) => triple(g, (id) => SAME.has(id))],
  ["其余 11 段：错认 / 对调 / 认对 / 出卡 / 覆盖秒", (g) => triple(g, (id) => !SAME.has(id))],
  ["站定真值 holdRecall（studio-07 / 09 / 13）", (g) => ["studio-07", "studio-09", "studio-13"].map((id) => hold(g, id)).join("、")],
  ["练习室 5 段 出卡 / 覆盖秒", (g) => `${S[g].unseen.reduce((s, r) => s + r.formations, 0)} / ${S[g].unseen.reduce((s, r) => s + r.coverageS, 0).toFixed(1)}`],
  ["练习室 5 段 跳变", (g) => S[g].unseen.reduce((s, r) => s + r.identityJumps, 0)],
  ["练习室 5 段 labelCoverage 平均", (g) => pct(S[g].unseen.reduce((s, r) => s + r.labelCoverage, 0) / S[g].unseen.length)],
  ["ITZY 出卡 / 覆盖秒 / holdRecall / 误出卡", (g) => { const r = S[g].itzy; return `${r.formations} / ${r.coverageS.toFixed(1)} / ${r.holds.holdRecall.hit}/${r.holds.holdRecall.total} / ${r.holds.spuriousHolds.count}`; }],
  ["全部 20 段 出卡 / 覆盖秒", (g) => { const all = [...S[g].truth, ...S[g].unseen, S[g].itzy]; return `${all.reduce((s, r) => s + r.formations, 0)} / ${all.reduce((s, r) => s + r.coverageS, 0).toFixed(1)}`; }],
];
for (const [name, fn] of rows) out.push(`| ${name} | ` + G.map((g) => fn(g)).join(" | ") + " |");

out.push("\n### 14 段真值逐段（错认 / 对调 / 认对格数/总格 / 出卡 / 覆盖秒）\n");
head("视频");
out.push("|---|" + G.map(() => "---|").join(""));
for (const r0 of S[G[0]].truth) {
  out.push(`| ${r0.id}${HOLDOUT.has(r0.id) ? "（holdout）" : ""} | ` + G.map((g) => { const r = S[g].truth.find((x) => x.id === r0.id); return `${r.errors} / ${r.idSwitches} / ${r.correct}/${r.cells} / ${r.formations} / ${r.coverageS.toFixed(1)}`; }).join(" | ") + " |");
}

out.push("\n### 练习室与 ITZY 逐段（出卡 / 覆盖秒 / labelCoverage / ≥10s 过渡 / 跳变）\n");
head("视频");
out.push("|---|" + G.map(() => "---|").join(""));
for (const r0 of [...S[G[0]].unseen, S[G[0]].itzy]) {
  out.push(`| ${r0.id} | ` + G.map((g) => { const r = r0.id === "itzy" ? S[g].itzy : S[g].unseen.find((x) => x.id === r0.id); return `${r.formations} / ${r.coverageS.toFixed(1)} / ${pct(r.labelCoverage)} / ${r.longTransitions10s} / ${r.identityJumps}`; }).join(" | ") + " |");
}

out.push("\n### 服装可分度 S（管线预检）与外观标定（同人分 pos / 异人分 neg，按视频自标；fallback = 退回备用值）\n");
head("视频");
out.push("|---|" + G.map(() => "---|").join(""));
const allRows = [...S[G[0]].truth.map((r) => ["truth", r.id]), ...S[G[0]].unseen.map((r) => ["unseen", r.id]), ["", "itzy"]];
for (const [dir, id] of allRows) {
  const cells = G.map((g) => {
    const file = path.join(root, g, dir, `${id}.json`);
    if (!fs.existsSync(file)) return "-";
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    const s = j.summary?.precheck?.S;
    const c = j.summary?.appearanceCalibration;
    return `${Number.isFinite(s) ? s.toFixed(2) : "-"}` + (c ? `（${c.pos.toFixed(2)} / ${c.neg.toFixed(2)}${c.source === "video" ? "" : " fallback"}）` : "");
  });
  out.push(`| ${id} | ` + cells.join(" | ") + " |");
}
console.log(out.join("\n"));
