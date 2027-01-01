// D10p 草稿：遮挡纵队 / 一列卡保留看得见的人的左右微差（放进 tests/recognisedSize.test.ts 或单独成 tests/recognisedSizeColumn.test.ts）。
// 在当前 src（D10m）上，前两个测试会失败：纵队里所有人被压成同一 x。第三、四个测试守住原行为（当前就通过）。
import assert from "node:assert/strict";
import test from "node:test";

import { regularizeFormation } from "../src/cv/formationShape";
import { generateTemplate } from "../src/cv/formationTemplates";
import { tidiedAtOwnSize, withRecognisedSize } from "../src/cv/recognisedSize";
import type { Formation, FormationDancer } from "../src/types/formation";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";

type Spot = [number, number];
/** 一列卡：dancers 是 column-N 槽位（按 order 从后到前占槽），rawDancers 是原始站位；lost 里的人失跟。 */
function columnCard(raw: Spot[], lost: number[] = [], shape: Formation["shape"] = "column"): Formation {
  const templateId = `column-${raw.length}`;
  const slots = generateTemplate(templateId, raw.length)!;
  // 按原始 y 从小（后）到大（前）占槽位，和纵队顺序一致。
  const byDepth = raw.map((p, i) => i).sort((a, b) => raw[a][1] - raw[b][1]);
  const slotYs = [...slots].sort((a, b) => a.y - b.y);
  const dancer = (i: number, x: number, y: number): FormationDancer => ({
    id: i + 1, name: String(i + 1), x, y, trackingState: lost.includes(i + 1) ? "lost" : "tracked",
  });
  return {
    formationId: templateId, name: `队形 1 · 一列`, videoTime: 1, isAIGenerated: true, isManuallyEdited: false, templateId, shape,
    dancers: raw.map((_, i) => { const s = slotYs[byDepth.indexOf(i)]; return dancer(i, s.x, s.y); }),
    rawDancers: raw.map(([x, y], i) => dancer(i, x, y)),
  };
}
const sized = (formation: Formation, stacked: boolean): Formation => withRecognisedSize({
  formations: [formation], segments: stacked ? [{ linkedFormationId: formation.formationId, stacked: true }] : [],
} as unknown as AutoFormationAnalysisRun).formations[0];
const at = (formation: Formation, id: number) => formation.dancers.find((dancer) => dancer.id === id)!;
const near = (a: number, b: number, what = "") => assert.ok(Math.abs(a - b) < 1e-6, `${what} ${a} ≈ ${b}`);
/** 两人原始都可靠（非 lost）时，左右、前后先后与原始一致；原始相等的不管。 */
function trustedBreaks(made: Formation): string[] {
  const raw = new Map(made.rawDancers!.map((d) => [d.id, d]));
  const out: string[] = [];
  made.dancers.forEach((a, i) => made.dancers.slice(i + 1).forEach((b) => {
    const [p, q] = [raw.get(a.id)!, raw.get(b.id)!];
    if (p.trackingState === "lost" || q.trackingState === "lost") return;
    for (const axis of ["x", "y"] as const) {
      const before = p[axis] - q[axis], after = a[axis] - b[axis];
      if (Math.abs(before) > 1e-9 && !(before * after > 0)) out.push(`${a.id}-${b.id} ${axis}`);
    }
  }));
  return out;
}

test("遮挡纵队：看得见的人保留原始左右微差（收拢一半），失跟的人站中线；前后仍是纵队顺序和标准间距", () => {
  // nv03 第 14 卡同型：2、3、4 号看得见，原始左右 2 < 3 < 4（差 2.6、0.6），1 号被挡住（失跟，原始 x 是旧位置）。
  const card = columnCard([[47.51, 32.61], [46.24, 47.66], [48.85, 62.63], [49.45, 39.68]], [1]);
  const made = sized(card, true);
  assert.deepEqual(trustedBreaks(made), []);
  assert.ok(at(made, 2).x < at(made, 3).x && at(made, 3).x < at(made, 4).x, "看得见的三人左右次序照原始");
  near(at(made, 4).x - at(made, 2).x, 0.5 * (49.45 - 46.24), "左右宽度收拢一半");
  const centre = (46.24 + 48.85 + 49.45) / 3;
  near([2, 3, 4].reduce((s, id) => s + at(made, id).x, 0) / 3, centre, "可靠者中心不动");
  near(at(made, 1).x, centre, "失跟的人站中线");
  // 前后：纵队顺序（3 前、2、4、1 后），相邻标准间距相同。
  const ys = [3, 2, 4, 1].map((id) => at(made, id).y);
  for (let k = 1; k < ys.length; k++) near(ys[k - 1] - ys[k], ys[0] - ys[1], "标准间距");
  assert.ok(ys[0] > ys[1], "3 号在最前");
  // 名字、模板、原始站位不变；单看站位仍认得回一列。
  assert.equal(made.name, card.name);
  assert.equal(made.templateId, "column-4");
  assert.deepEqual(made.rawDancers, card.rawDancers);
  assert.equal(regularizeFormation(made.dancers).templateId, "column-4");
});

test("一列（非遮挡，全员看得见）：左右微差同样保留，不压成同一 x", () => {
  // detect:studio-10 第 1 卡同型：五人斜着排成一列，原始 x 26.98–28.85。
  const card = columnCard([[26.98, 45.55], [28.37, 43.4], [28.16, 38.59], [28.54, 35.35], [28.85, 31.17]]);
  const made = sized(card, false);
  assert.deepEqual(trustedBreaks(made), []);
  near(Math.max(...made.dancers.map((d) => d.x)) - Math.min(...made.dancers.map((d) => d.x)), 0.5 * (28.85 - 26.98), "宽度收拢一半");
  assert.equal(regularizeFormation(made.dancers).templateId, "column-5");
});

test("遮挡纵队：可靠的人不足两人时照旧全在中线（不拿旧位置、占位撑开）", () => {
  // studio-08 开场同型：只有 4 号看得见，1–3 号是占位（x = 20/40/60，y = 84）。
  const card = columnCard([[20, 84], [40, 84], [60, 84], [49.32, 35.92]], [1, 2, 3]);
  const made = sized(card, true);
  const xs = made.dancers.map((d) => d.x);
  assert.ok(xs.every((x) => Math.abs(x - xs[0]) < 1e-9), `全在中线 ${xs}`);
  near(xs[0], 49.32, "跟随看得见的人");
});

test("手动「整理成标准」不受影响：一列仍排成同一 x", () => {
  const raw = [[46, 30], [48, 40], [47, 50], [49, 60]].map(([x, y], i) => ({ id: i + 1, name: String(i + 1), x, y }));
  const tidy = tidiedAtOwnSize(raw)!;
  assert.ok(tidy);
  const xs = tidy.dancers.map((d) => d.x);
  assert.ok(xs.every((x) => Math.abs(x - xs[0]) < 1e-6), `同一 x ${xs}`);
});

test("遮挡纵队：保留的左右差会让单看站位认成斜排时，收小或退回标准站位，名字和之后的重认都还是一列", () => {
  // 五人沿一条斜线排成一路纵队（formationQualityOrderB「弱斜线守护」同型）：原始 x 每往后一排挪 4 格。
  const card = columnCard([[34, 62], [38, 54], [42, 46], [46, 38], [50, 30]]);
  const made = sized(card, true);
  assert.equal(made.name, card.name);
  assert.equal(made.templateId, "column-5");
  assert.equal(regularizeFormation(made.dancers).templateId, "column-5", "存此刻、拖动后重认仍是一列");
  assert.equal(regularizeFormation([...made.dancers].reverse()).templateId, "column-5");
  // 只收小或退回，不会出现左右反序。
  assert.deepEqual(trustedBreaks(made).filter((pair) => pair.endsWith("y")), []);
  const xs = [1, 2, 3, 4, 5].map((id) => at(made, id).x);
  assert.ok(xs.every((x, i) => i === 0 || x >= xs[i - 1] - 1e-9), `左右不反序 ${xs}`);
});
