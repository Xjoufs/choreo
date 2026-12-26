// 主人 2026-12-25 定（盲审第七轮 1.16、2.20、3.11、4.27）：两种 V 照图上看到的叫。舞台图下边是观众，
// 尖朝观众的画出来就是一个 V，叫「V 字形」；尖朝后台的叫「倒 V 字形」。以前正好写反。
import assert from "node:assert/strict";
import test from "node:test";

import { withShapeOfDancers } from "../src/cv/formationShape";
import { generateTemplate, templateInfo } from "../src/cv/formationTemplates";
import { importProjectJSON } from "../src/services/projectStorage";
import type { Formation } from "../src/types/formation";

const wedge = (templateId: string, name: string, extra: Partial<Formation> = {}): Formation => ({
  formationId: name, name, videoTime: 1, isAIGenerated: true, isManuallyEdited: false,
  shape: templateId.startsWith("inverted") ? "inverted-v" : "v", templateId,
  dancers: generateTemplate(templateId, 6)!.map((slot, i) => ({ id: i + 1, name: String(i + 1), x: slot.x, y: slot.y })), ...extra,
});
const reopened = (formations: Formation[], more: object = {}) => importProjectJSON(JSON.stringify({
  version: "2.0", project: { title: "t", bpm: 120, timeSignature: "4/4", dancerCount: 6 }, formations, formationMarkers: [], ...more,
}))!;

test("名字和图上看到的一致：图上最靠下（最靠观众）的是中间的人，叫 V 字形；中间的人在最上面，叫倒 V 字形", () => {
  for (const [templateId, label] of [["inverted-v-6", "V 字形"], ["v-6", "倒 V 字形"], ["inverted-v-5", "V 字形"], ["v-5", "倒 V 字形"]]) {
    const n = Number(templateId.slice(-1));
    const slots = generateTemplate(templateId, n)!;
    const middle = slots.reduce((a, b) => Math.abs(a.x - 50) <= Math.abs(b.x - 50) ? a : b);
    const side = slots.reduce((a, b) => Math.abs(a.x - 50) >= Math.abs(b.x - 50) ? a : b);
    assert.equal(middle.y > side.y ? "V 字形" : "倒 V 字形", label, templateId);
    assert.equal(templateInfo(templateId, n)!.label, label);
  }
});

test("旧作品打开时，自动名里反着的叫法按形状换过来，存回去再打开不再变；自己起的名字不动", () => {
  const old = [
    wedge("inverted-v-6", "队形 2 · 倒 V 字形"), wedge("v-6", "队形 3 · V 字形"),
    wedge("inverted-v-6", "队形 4 · 倒 V 字形 (副本)"), wedge("inverted-v-6", "新队形 0:27 · 倒 V 字形"),
    wedge("inverted-v-6", "副歌的倒 V 字形"), wedge("inverted-v-6", "队形 5 · 大家冲前面"),
    // 更早的作品只有 shape，没有 templateId。
    { ...wedge("v-6", "队形 6 · V 字形"), templateId: undefined },
    { ...wedge("v-6", "队形 7 · V 字形"), templateId: undefined, shape: undefined },
  ];
  const names = ["队形 2 · V 字形", "队形 3 · 倒 V 字形", "队形 4 · V 字形 (副本)", "新队形 0:27 · V 字形",
    "副歌的倒 V 字形", "队形 5 · 大家冲前面", "队形 6 · 倒 V 字形", "队形 7 · V 字形"];
  const once = reopened(old).formations;
  assert.deepEqual(once.map((formation) => formation.name), names);
  assert.deepEqual(reopened(once).formations.map((formation) => formation.name), names);
  assert.deepEqual(once.map((formation) => formation.dancers), old.map((formation) => formation.dancers), "站位不动");
});

test("换过叫法的旧作品，改站位以后名字照样跟着形状走", () => {
  const [formation] = reopened([wedge("inverted-v-6", "队形 2 · 倒 V 字形")]).formations;
  const row = generateTemplate("row-6", 6)!.map((slot, i) => ({ id: i + 1, name: String(i + 1), x: slot.x, y: slot.y }));
  assert.equal(withShapeOfDancers(formation, row).name, "队形 2 · 一排");
});
