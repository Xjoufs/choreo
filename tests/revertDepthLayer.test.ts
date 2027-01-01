// D10k 第 2 轮建议 1 草稿：手设前后层可以单独撤回到识别值（含旧档的「缺省」）。
// 放进 tests/ 后由 build:tests 编译。补丁前 revertDancerDepthLayer / canRevertDepthLayer 不存在，运行即失败。
import assert from "node:assert/strict";
import test from "node:test";

import * as depth from "../src/utils/depthUncertainty";
import type { FormationDancer } from "../src/types/formation";

const revert = (depth as any).revertDancerDepthLayer as
  (dancers: FormationDancer[], id: number, recognised: ReadonlyArray<FormationDancer> | undefined) => FormationDancer[];
const canRevert = (depth as any).canRevertDepthLayer as
  (dancer: FormationDancer, recognised: ReadonlyArray<FormationDancer> | undefined) => boolean;

const recognised: FormationDancer[] = [
  { id: 7, name: "7", x: 40, y: 60 },                              // 旧档：识别结果里缺 depthLayer
  { id: 8, name: "8", x: 60, y: 30, depthLayer: "back" },
];

test("撤回入口存在", () => {
  assert.equal(typeof revert, "function", "缺少 revertDancerDepthLayer");
  assert.equal(typeof canRevert, "function", "缺少 canRevertDepthLayer");
});

test("识别值缺省时撤回会删掉 depthLayer 键，其他人与其他字段不变", () => {
  const current = depth.applyDancerDepthLayer(
    [{ ...recognised[0], x: 41, depthUncertain: true }, recognised[1]], 7, "front");
  assert.equal(canRevert(current[0], recognised), true);
  const out = revert(current, 7, recognised);
  assert.equal("depthLayer" in out[0], false, "缺省就是没有这个键，存档后与原档一致");
  assert.equal(out[0].x, 41, "只撤回前后层，不动坐标");
  assert.equal(out[0].depthUncertain, false, "撤回不重新挂「深度待定」");
  assert.equal(out[1], current[1]);
  assert.equal(canRevert(out[0], recognised), false);
});

test("识别值存在时撤回回到识别值", () => {
  const current = depth.applyDancerDepthLayer(recognised, 8, "front");
  assert.equal(canRevert(current[1], recognised), true);
  assert.equal(revert(current, 8, recognised)[1].depthLayer, "back");
});

test("没有识别底稿、底稿里没有这个人、或已经等于识别值时不提供撤回，原样返回", () => {
  const current = depth.applyDancerDepthLayer(recognised, 7, "front");
  assert.equal(canRevert(current[0], undefined), false);
  assert.equal(revert(current, 7, undefined), current);
  assert.equal(canRevert({ id: 99, name: "99", x: 1, y: 1, depthLayer: "front" }, recognised), false);
  assert.equal(revert(current, 99, recognised), current);
  assert.equal(canRevert(recognised[1], recognised), false);
  assert.equal(revert(recognised, 8, recognised), recognised);
});
