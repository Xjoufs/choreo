import assert from "node:assert/strict";
import test from "node:test";

import { generateTemplate, templateInfo, templateLibrary } from "../src/cv/formationTemplates";
import { DEPTH_TO_STAGE, regularizeFormation } from "../src/cv/formationShape";

// 2026-12-25 主人定：V 字队形就显示成 V 字；围成一圈的队形也照真实形状显示。
// 没校准时，配模板用的前后距离 = 按人高归一的前后差 × 固定倍数；机位越高这个差越大，同一个队形在配模板时就被前后拉长。
// 这里把标准队形的前后距离放大 stretch 倍（左右不动）再交给分排和配模板，看认出来的还是不是它自己。

const STRETCHES = [2, 4, 6, 8];

interface Person { id: number; x: number; y: number }

/** taper：后排比前排宽（负）或窄（正）多少，模拟没完全扣掉的近大远小。 */
function recognise(templateId: string, people: number, stretch: number, taper = 0) {
  const slots: Person[] = generateTemplate(templateId, people)!.map((slot, index) => ({
    id: index + 1,
    x: 50 + (slot.x - 50) * (1 + taper * (slot.y - 50) / 50),
    y: slot.y,
  }));
  const depth = new Map(slots.map((person) => [person.id, (person.y - 50) * stretch / DEPTH_TO_STAGE]));
  return { slots, out: regularizeFormation(slots, undefined, (person) => depth.get(person.id), undefined, {}) };
}

const idsOfShape = (people: number, shapes: string[]) =>
  templateLibrary(people).filter((id) => shapes.includes(templateInfo(id, people)!.shape));

test("机位高、前后被拉长 2–8 倍时，5–15 人的 V 字和倒 V 还是认成 V 字，站位照 V 字模板摆", () => {
  for (let people = 5; people <= 15; people += 1) {
    for (const id of idsOfShape(people, ["v", "inverted-v"])) {
      for (const stretch of STRETCHES) {
        const { slots, out } = recognise(id, people, stretch);
        assert.equal(out.templateId, id, `${id} ×${stretch}`);
        assert.equal(out.confident, true, `${id} ×${stretch}`);
        // 每个人还在自己原来的槽位上：V 字没有被左右压成两列。
        out.points.forEach((point, index) => {
          assert.ok(Math.abs(point.x - slots[index].x) < 1e-6 && Math.abs(point.y - slots[index].y) < 1e-6, `${id} ×${stretch} 第 ${index + 1} 人`);
        });
      }
    }
  }
});

test("4 人的 V 字和「前 2 后 2 一宽一窄」是同一个形状，拉长以后认成哪个都行，但不能变成方阵", () => {
  for (const [id, twin] of [["v-4", "rows-2-2-outer"], ["inverted-v-4", "rows-2-2-inner"]] as const) {
    for (const stretch of STRETCHES) {
      const { out } = recognise(id, 4, stretch);
      assert.ok(out.templateId === id || out.templateId === twin, `${id} ×${stretch} 认成了 ${out.templateId}`);
    }
  }
});

test("弧形（5–9 人）拉长以后也还是弧形", () => {
  for (let people = 5; people <= 9; people += 1) {
    for (const id of idsOfShape(people, ["arc"])) {
      for (const stretch of [2, 4]) assert.equal(recognise(id, people, stretch).out.templateId, id, `${id} ×${stretch}`);
    }
  }
});

test("方阵、多排、三角、菱形拉长以后不会被 V 字抢走（前后排略宽略窄也一样）", () => {
  const controls: Array<[string, number]> = [
    ["grid-2x2", 4], ["grid-2x3", 6], ["grid-3x2", 6], ["grid-2x4", 8], ["triangle-1-2-3", 6], ["triangle-3-2-1", 6],
    ["rows-2-3", 5], ["rows-3-2", 5], ["rows-1-2-2", 5], ["rows-2-2-1", 5], ["diamond-4", 4],
  ];
  for (const [id, people] of controls) {
    for (const taper of [0, 0.6, -0.6]) {
      for (const stretch of [1, ...STRETCHES]) {
        assert.equal(recognise(id, people, stretch, taper).out.templateId, id, `${id} ×${stretch} 宽窄 ${taper}`);
      }
    }
  }
});

test("压扁到几乎一横排的 V 字还是一排（压扁这一侧没有放宽）", () => {
  for (const [id, people] of [["v-5", 5], ["inverted-v-6", 6]] as const) {
    const { out } = recognise(id, people, 0.2);
    assert.equal(out.templateId, `row-${people}`, id);
  }
});

test("盲审报的那种情况：6 人尖朝观众的 V、机位约 4 米高，认成 V 字形，不再是两列的方阵", () => {
  // 原始站位（舞台坐标）和配模板用的前后坐标，取自盲审预览用的那段合成视频第 2 个队形。
  const raw: Person[] = [
    { id: 1, x: 21.0, y: 38.5 }, { id: 2, x: 35.0, y: 52.4 }, { id: 3, x: 45.4, y: 62.4 },
    { id: 4, x: 54.7, y: 62.4 }, { id: 5, x: 64.9, y: 52.4 }, { id: 6, x: 79.1, y: 38.3 },
  ];
  const matchY = new Map([[1, -33], [2, 39], [3, 111], [4, 111], [5, 39], [6, -33]]);
  const out = regularizeFormation(raw, undefined, (person) => matchY.get(person.id)! / DEPTH_TO_STAGE, undefined, {});
  assert.equal(out.templateId, "inverted-v-6");
  assert.equal(out.label, "V 字形");
  // 从左到右还是 1 2 3 4 5 6，最外面两个人在最后、中间两个人在最前。
  assert.deepEqual([...out.points].sort((a, b) => a.x - b.x).map((point) => point.id), [1, 2, 3, 4, 5, 6]);
  const yOf = (id: number) => out.points.find((point) => point.id === id)!.y;
  assert.ok(yOf(3) > yOf(2) && yOf(2) > yOf(1));
  assert.ok(yOf(4) > yOf(5) && yOf(5) > yOf(6));
  // 两臂是张开的：最后一排比最前一排宽得多（方阵是一样宽）。
  const xOf = (id: number) => out.points.find((point) => point.id === id)!.x;
  assert.ok(xOf(6) - xOf(1) > 3 * (xOf(4) - xOf(3)));
});

// 围成一圈（主人 2026-12-25 在盲审的决定卡上选「也照真实形状显示」）。圆形的纵横比 11-30 为一个真实误判收紧过
// （test2-b 队形 10：松散的一排配上了压扁的圆，守在 tests/viewOptions.test.ts）；那是压扁的一侧，这里只放宽拉长的一侧。

test("机位高、前后被拉长 2–6 倍时，5–15 人围成的一圈还是认成圆形", () => {
  for (let people = 5; people <= 15; people += 1) {
    const id = `circle-${people}`;
    for (const stretch of [2, 4, 6]) {
      const { out } = recognise(id, people, stretch);
      assert.equal(out.templateId, id, `${id} ×${stretch}`);
      assert.equal(out.confident, true, `${id} ×${stretch}`);
    }
  }
});

test("压扁的一圈不算圆形（压扁这一侧没有放宽）", () => {
  for (const people of [5, 6, 7, 8, 9, 10, 11, 14]) {
    const { out } = recognise(`circle-${people}`, people, 0.4);
    assert.notEqual(templateInfo(out.templateId, people)?.shape, "circle", `circle-${people}`);
  }
});

test("盲审报的那种情况：6 人竖着围成一圈、机位约 4 米高，认成圆形，不再是两排的方阵", () => {
  // 取自盲审预览用的那段合成视频第 7 个队形。
  const raw: Person[] = [
    { id: 1, x: 50.0, y: 63.6 }, { id: 2, x: 38.9, y: 58.5 }, { id: 3, x: 61.1, y: 58.5 },
    { id: 4, x: 37.6, y: 42.8 }, { id: 5, x: 62.4, y: 42.9 }, { id: 6, x: 50.0, y: 33.4 },
  ];
  const matchY = new Map([[1, 130], [2, 93], [3, 93], [4, 7], [5, 7], [6, -30]]);
  const out = regularizeFormation(raw, undefined, (person) => matchY.get(person.id)! / DEPTH_TO_STAGE, undefined, {});
  assert.equal(out.templateId, "circle-6");
  assert.equal(out.label, "圆形");
  // 1 号还在最前、6 号还在最后，2、4 在左，3、5 在右。
  const at = (id: number) => out.points.find((point) => point.id === id)!;
  assert.ok(at(1).y > at(2).y && at(2).y > at(4).y && at(4).y > at(6).y);
  assert.ok(at(2).x < at(1).x && at(4).x < at(1).x && at(3).x > at(1).x && at(5).x > at(1).x);
});
