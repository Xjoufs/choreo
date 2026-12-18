/**
 * 派活单 E · A 线：定否决门槛（featurePath.vetoBeta）用。读 basic_fixes_eval 的输出目录（要用特征路径跑的），
 * 列出**调的一组**里每个「号是点名传过来的、够长、自己没被点中、没被两侧证实」的原子段对纯净库的余量 m
 * （= 最像的别的号的 z − 传来的号的 z）。只读调的一组（脚本里写死），只看不调的一组不读。
 *
 * 用法：node tools/pose-eval/feature_veto_margins.mjs <评测目录> [<评测目录> ...] [--min 0.05]
 * 输出：每个目录的余量分档、m ≥ --min 的逐段清单（有真值的视频单独标出）、被否决的最小 m / 没被否决的最大 m。
 */
import * as fs from "node:fs";
import * as path from "node:path";

const DEV_TRUTH = ["case1", "case3", "studio-01", "studio-02", "studio-03", "studio-04", "studio-05", "studio-06", "studio-08", "studio-10", "studio-11"];
const DEV_UNSEEN = ["aespa-nextlevel", "xg-tippytoes", "xg-shootingstar"];
const args = process.argv.slice(2);
const minIdx = args.indexOf("--min");
const minM = minIdx >= 0 ? Number(args[minIdx + 1]) : 0.05;
const dirs = args.filter((a, i) => !a.startsWith("--") && (minIdx < 0 || i !== minIdx + 1));
const EDGES = [-Infinity, -0.3, -0.1, 0, 0.1, 0.2, 0.3, 0.4, Infinity];
const label = EDGES.slice(0, -1).map((e, i) => `[${e === -Infinity ? "-∞" : e},${EDGES[i + 1] === Infinity ? "+∞" : EDGES[i + 1]})`);

for (const dir of dirs) {
  const hist = new Array(label.length).fill(0);
  const rows = [];
  let confirmed = 0;
  let untested = 0;
  let maxKept = { m: -Infinity, where: "" };
  let minVeto = { m: Infinity, where: "" };
  for (const [ids, sub, hasTruth] of [[DEV_TRUTH, "truth", true], [DEV_UNSEEN, "unseen", false]]) {
    for (const id of ids) {
      const file = path.join(dir, sub, `${id}.json`);
      if (!fs.existsSync(file)) continue;
      const fp = JSON.parse(fs.readFileSync(file, "utf8")).summary?.featurePath;
      if (!fp || !fp.used) continue;
      confirmed += fp.vetoSkipped?.confirmed ?? 0;
      untested += fp.vetoSkipped?.untested ?? 0;
      for (const c of fp.veto ?? []) {
        let b = 0;
        while (!(c.m >= EDGES[b] && c.m < EDGES[b + 1])) b += 1;
        hist[b] += 1;
        const where = `${id} [${c.start.toFixed(1)}–${c.end.toFixed(1)}] ${c.label}→${c.other}`;
        if (c.verdict === "veto") { if (c.m < minVeto.m) minVeto = { m: c.m, where }; }
        else if (c.m > maxKept.m) maxKept = { m: c.m, where };
        if (c.m >= minM) rows.push(`  ${where} m=${c.m.toFixed(2)} 样本 ${c.samples} ${c.verdict === "veto" ? "否决" : c.verdict === "doubt" ? "存疑" : "不动"}${hasTruth ? " [有真值的视频]" : ""}`);
      }
    }
  }
  console.log(`== ${path.basename(dir)}（调的一组 14 段）`);
  console.log(`  余量分档 ${label.join("  ")}`);
  console.log(`  段数     ${hist.map((n, i) => String(n).padEnd(label[i].length)).join("  ")}`);
  console.log(`  两侧证实不验 ${confirmed}；太短 / 样本不够没法验 ${untested}`);
  console.log(`  没被否决的最大 m = ${Number.isFinite(maxKept.m) ? `${maxKept.m.toFixed(2)}（${maxKept.where}）` : "无"}；被否决的最小 m = ${Number.isFinite(minVeto.m) ? `${minVeto.m.toFixed(2)}（${minVeto.where}）` : "无"}`);
  console.log(`  m ≥ ${minM} 的：`);
  for (const r of rows) console.log(r);
}
