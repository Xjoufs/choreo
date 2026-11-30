/**
 * 标准队形模板判定门槛的标定（合成数据）：打印每个人数的模板识别率、散点误吸率和耗时。
 *
 * 用法：tsc -p tsconfig.replay.json && node .tmp-tests/replay/tools/replay/templateCalibration.js [每个模板的样本数]
 */
import { matchTemplate } from "../../src/cv/formationTemplates";
import { noisyTemplate, representativeTemplates, sameGeometry, scatter, seededRandom } from "./templateSynthetic";

function main(): void {
  const trials = Number(process.argv[2] ?? 8);
  const random = seededRandom(20261130);
  let hit = 0;
  let total = 0;
  let falseSnap = 0;
  let scatterTotal = 0;
  const confusions = new Map<string, number>();
  const rmsHits: number[] = [];
  const maxHits: number[] = [];
  const rmsScatter: number[] = [];
  const maxScatter: number[] = [];
  for (let n = 2; n <= 15; n += 1) {
    const started = Date.now();
    let nHit = 0;
    let nTotal = 0;
    for (const id of representativeTemplates(n)) {
      for (let k = 0; k < trials; k += 1) {
        const sample = noisyTemplate(id, n, random);
        const weights = sample.points.map((_, i) => (i === sample.lost ? 0.25 : 1));
        const match = matchTemplate(sample.points, { weights });
        const ok = match.confident && sameGeometry(match.templateId, id, n);
        if (sameGeometry(match.templateId, id, n)) { rmsHits.push(match.rms); maxHits.push(match.max); }
        nTotal += 1;
        if (ok) nHit += 1;
        else confusions.set(`${id} → ${match.templateId}${match.confident ? "" : " (不确定)"}`, (confusions.get(`${id} → ${match.templateId}${match.confident ? "" : " (不确定)"}`) ?? 0) + 1);
      }
    }
    let nFalse = 0;
    const scatterTrials = trials * 6;
    for (let k = 0; k < scatterTrials; k += 1) {
      const match = matchTemplate(scatter(n, random));
      rmsScatter.push(match.rms); maxScatter.push(match.max);
      if (match.confident) nFalse += 1;
    }
    hit += nHit; total += nTotal;
    if (n >= 4) { falseSnap += nFalse; scatterTotal += scatterTrials; }
    console.log(`n=${String(n).padStart(2)}  识别 ${nHit}/${nTotal} (${((100 * nHit) / nTotal).toFixed(1)}%)  散点误吸 ${nFalse}/${scatterTrials} (${((100 * nFalse) / scatterTrials).toFixed(1)}%)  ${Date.now() - started} ms`);
  }
  console.log(`\n合计：识别 ${hit}/${total} (${((100 * hit) / total).toFixed(1)}%)；散点误吸（4–15 人）${falseSnap}/${scatterTotal} (${((100 * falseSnap) / scatterTotal).toFixed(1)}%)`);
  const q = (values: number[], p: number) => [...values].sort((a, b) => a - b)[Math.floor(p * (values.length - 1))];
  console.log(`命中模板 rms p50/p95/p99 = ${q(rmsHits, 0.5).toFixed(3)} / ${q(rmsHits, 0.95).toFixed(3)} / ${q(rmsHits, 0.99).toFixed(3)}；max p95/p99 = ${q(maxHits, 0.95).toFixed(3)} / ${q(maxHits, 0.99).toFixed(3)}`);
  console.log(`散点 rms p1/p5/p10 = ${q(rmsScatter, 0.01).toFixed(3)} / ${q(rmsScatter, 0.05).toFixed(3)} / ${q(rmsScatter, 0.1).toFixed(3)}；max p1/p5/p10 = ${q(maxScatter, 0.01).toFixed(3)} / ${q(maxScatter, 0.05).toFixed(3)} / ${q(maxScatter, 0.1).toFixed(3)}`);
  console.log("\n主要混淆：");
  [...confusions.entries()].sort((a, b) => b[1] - a[1]).slice(0, 25).forEach(([key, count]) => console.log(`  ${count}× ${key}`));
}

main();
