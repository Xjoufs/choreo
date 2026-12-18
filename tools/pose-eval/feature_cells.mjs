/**
 * 派活单 E · A 线：调的一组真值 11 段的格级统计，定余量门（featurePath.assignMargin）等门槛时用。
 * 读 basic_fixes_eval 的输出目录（truth/<id>.json 里的 identityCheckpoints：每个检查点 认对 / 认错 / 没号 的格数），
 * 每个目录出一行合计；给了两个以上目录时，另列出相对第一个目录结果不同的检查点（哪一段、哪一秒、对 / 错 / 没号 各变了多少）。
 * 只读调的一组（脚本里写死），只看不调的一组不读。
 *
 * 用法：node tools/pose-eval/feature_cells.mjs <基准目录> [<对比目录> ...]
 */
import * as fs from "node:fs";
import * as path from "node:path";

const DEV_TRUTH = ["case1", "case3", "studio-01", "studio-02", "studio-03", "studio-04", "studio-05", "studio-06", "studio-08", "studio-10", "studio-11"];
const dirs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const load = (dir) => {
  const out = new Map();
  for (const id of DEV_TRUTH) {
    const file = path.join(dir, "truth", `${id}.json`);
    if (!fs.existsSync(file)) continue;
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    out.set(id, { rows: data.identityCheckpoints ?? [], idSwitches: data.identity?.idSwitches ?? 0, dropped: data.summary?.featurePath?.assignMarginDropped ?? null });
  }
  return out;
};
const all = dirs.map(load);
console.log("目录                          格    认对  认错  没号  对调  余量门去掉的框");
all.forEach((videos, i) => {
  let cells = 0; let correct = 0; let errors = 0; let missing = 0; let sw = 0; let dropped = 0; let anyDropped = false;
  for (const v of videos.values()) {
    for (const r of v.rows) { cells += r.cells; correct += r.correct; errors += r.errors; missing += r.missing; }
    sw += v.idSwitches;
    if (v.dropped !== null) { dropped += v.dropped; anyDropped = true; }
  }
  console.log(`${path.basename(dirs[i]).padEnd(30)}${String(cells).padEnd(6)}${String(correct).padEnd(6)}${String(errors).padEnd(6)}${String(missing).padEnd(6)}${String(sw).padEnd(6)}${anyDropped ? dropped : "-"}`);
});
for (let i = 1; i < all.length; i += 1) {
  console.log(`\n${path.basename(dirs[i])} 相对 ${path.basename(dirs[0])} 结果不同的检查点：`);
  let n = 0;
  for (const id of DEV_TRUTH) {
    const a = all[0].get(id); const b = all[i].get(id);
    if (!a || !b) continue;
    const byPts = new Map(a.rows.map((r) => [r.pts, r]));
    for (const r of b.rows) {
      const o = byPts.get(r.pts);
      if (!o || (o.correct === r.correct && o.errors === r.errors && o.missing === r.missing)) continue;
      const d = (x, y) => (y - x > 0 ? `+${y - x}` : `${y - x}`);
      console.log(`  ${id} ${r.pts.toFixed(1)} 秒：认对 ${o.correct}→${r.correct}（${d(o.correct, r.correct)}） 认错 ${o.errors}→${r.errors}（${d(o.errors, r.errors)}） 没号 ${o.missing}→${r.missing}（${d(o.missing, r.missing)}）`);
      n += 1;
    }
  }
  if (!n) console.log("  （没有）");
}
