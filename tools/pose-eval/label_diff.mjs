/**
 * 派活单 D：两次评测（比如颜色 vs OSNet）同一段视频逐帧逐框比编号，列出「两边都有号但号不同」的时段，
 * 以及指定时刻画面里从左到右每个框的编号（看已知对调卡有没有翻正）。读 basic_fixes_eval --save-dance 存的 *.json.dance。
 *
 * 用法：node tools/pose-eval/label_diff.mjs <A.dance> <B.dance> [--at 51.2,206,...] [--min 0.5]
 */
import * as fs from "node:fs";

const [aPath, bPath] = process.argv.slice(2);
const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const at = (arg("--at", "") || "").split(",").filter(Boolean).map(Number);
const minS = Number(arg("--min", "0.5"));
const load = (p) => JSON.parse(fs.readFileSync(p, "utf8")).autoAnalysis.frames;
const key = (b) => `${b.x1.toFixed(2)}|${b.y1.toFixed(2)}|${b.x2.toFixed(2)}|${b.y2.toFixed(2)}`;
const A = load(aPath), B = load(bPath);
const bByT = new Map(B.map((f) => [f.timestamp.toFixed(3), f]));
const segs = [];
let both = 0, differ = 0, onlyA = 0, onlyB = 0;
for (const fa of A) {
  const fb = bByT.get(fa.timestamp.toFixed(3));
  if (!fb) continue;
  // persons 里只有有号的人；没号的框只在 detectionCandidates 里，所以按两边有号框的并集比
  const la = new Map(), lb = new Map();
  for (const p of fa.persons) if (p.bbox && p.targetDancerId !== undefined) la.set(key(p.bbox), p.targetDancerId);
  for (const p of fb.persons) if (p.bbox && p.targetDancerId !== undefined) lb.set(key(p.bbox), p.targetDancerId);
  const pairs = [];
  for (const k of new Set([...la.keys(), ...lb.keys()])) {
    const ia = la.get(k), ib = lb.get(k);
    if (ia !== undefined && ib !== undefined) { both++; if (ia !== ib) { differ++; pairs.push(`${ia}→${ib}`); } }
    else if (ia !== undefined) onlyA++;
    else if (ib !== undefined) onlyB++;
  }
  const sig = pairs.sort().join(",");
  const last = segs[segs.length - 1];
  if (sig && last && last.sig === sig && fa.timestamp - last.end <= 0.35) last.end = fa.timestamp;
  else if (sig) segs.push({ sig, start: fa.timestamp, end: fa.timestamp });
}
console.log(`框次：两边都有号 ${both}，号不同 ${differ}，只有 A 有号 ${onlyA}，只有 B 有号 ${onlyB}`);
for (const s of segs.filter((s) => s.end - s.start >= minS)) console.log(`  ${s.start.toFixed(1)}–${s.end.toFixed(1)}s  A号→B号 ${s.sig}`);
const lr = (frames, t) => {
  let best = frames[0];
  for (const f of frames) if (Math.abs(f.timestamp - t) < Math.abs(best.timestamp - t)) best = f;
  const id = new Map(best.persons.filter((p) => p.bbox).map((p) => [key(p.bbox), p.targetDancerId]));
  const boxes = (best.detectionCandidates ?? []).map((c) => c.bbox).filter(Boolean).sort((p, q) => (p.x1 + p.x2) - (q.x1 + q.x2));
  return `${best.timestamp.toFixed(1)}s ` + boxes.map((b) => id.get(key(b)) ?? "?").join(",");
};
for (const t of at) console.log(`  t=${t}: A 左→右 ${lr(A, t)} | B 左→右 ${lr(B, t)}`);
