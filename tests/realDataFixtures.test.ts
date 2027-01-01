/**
 * 真实数据关键片段回归（审查第 1 轮建议 4）：不依赖「下载」目录里的手机导出文件。
 * 片段由 tests/fixtures/make-real-fixtures.mjs 从 ITZY 未命名编舞(5).dance 裁出（帧、人、候选框，关键点只留两髋两踝）。
 * 整曲回归仍在 formationQualityOrderA/B/C 里，文件在的时候跑。
 * 审查第 2 轮 C4（S16、S21）：主人点名改好的卡 9+10、15+16、19、20 也裁了片段（84–102、140–160、168–196 秒），
 * T15 片段上补了 140.1–140.3 秒的假串号。哪些只有整曲文件才守，见 formationQualityOrderA/B/C 的跳过提示。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { GUESSED_IDENTITY_CONFIDENCE } from "../src/cv/identityFrames";
import { buildTrajectories, transitionActiveSpans, transitionKey } from "../src/cv/realTrajectories";
import type { NativePoseFrameDetection } from "../src/types/nativePose";
import { refillEliminationForReplay, replayDanceFile } from "../tools/replay/replayDance";
import { fixtureAsDanceFile, loadRealFixture, removeFixtureDanceFile } from "./fixtures/realFixtures";

function replayFixture(name: string) {
  const fixture = loadRealFixture(name);
  const file = fixtureAsDanceFile(fixture, name.replace(/\.json\.gz$/, ""));
  try {
    return { fixture, report: replayDanceFile(file) };
  } finally {
    removeFixtureDanceFile(file);
  }
}

test("片段 ITZY 0–17 秒：卡 2（6.8–9.0 的过渡）不是队形；卡 3（10.3–13.0）一列、3 号在最前、标待确认、有原因", () => {
  const { report } = replayFixture("itzy5-0-17.json.gz");
  const segs = report.segments;
  assert.ok(!segs.some((s) => s.startTime < 9.0 && s.endTime > 6.8), `6.8–9.0 秒不应有队形：${JSON.stringify(segs.map((s) => [s.startTime, s.endTime]))}`);
  const column = segs.find((s) => Math.abs(s.startTime - 10.3) <= 0.3 && Math.abs(s.endTime - 13.0) <= 0.3);
  assert.ok(column, `10.3–13.0 一段：${JSON.stringify(segs.map((s) => [s.startTime, s.endTime]))}`);
  assert.equal(column!.templateId, "column-5");
  const front = [...(column!.dancers ?? [])].sort((a, b) => b.y - a.y)[0];
  assert.equal(front.id, 3);
  assert.equal(column!.needsReview, true);
  // 审查第 2 轮 B1：待确认是因为 2、4、5 号纵队里没露面、位置是推出来的，原因写出来（不再是「一列恒为待确认、没有原因」）。
  assert.deepEqual(column!.reviewReasons, [{ kind: "occluded", dancerIds: [2, 4, 5] }]);
  // 收尾 F5（审查第 2 轮 C 块核实建议 3）：认可卡 1（2.6–6.4，代表 3.9，前 2 后 3）也在这个片段里，起止、代表时刻、名字一起守。
  assertApproved(segs, [2.6, 6.4, 3.9, "rows-2-3", "前 2 后 3"]);
  assertEveryReviewHasReason(segs);
});

/** 主人认可的卡（formationQualityOrderA「A1–A4 真实数据回归」同一组值）：起止 ±0.3 秒、代表时刻 ±0.05 秒、模板、名字。 */
function assertApproved(
  segs: Array<{ startTime: number; endTime: number; representativeTime: number; templateId?: string; name?: string }>,
  [start, end, rep, templateId, name]: [number, number, number, string, string],
) {
  const hit = segs.find((s) => Math.abs(s.startTime - start) <= 0.3 && Math.abs(s.endTime - end) <= 0.3);
  assert.ok(hit, `认可的 ${start}–${end} 段不见了：${JSON.stringify(segs.map((s) => [s.startTime, s.endTime, s.templateId]))}`);
  assert.ok(Math.abs(hit!.representativeTime - rep) < 0.05, `${start}–${end} 代表时刻 ${hit!.representativeTime} ≠ ${rep}`);
  assert.equal(hit!.templateId, templateId, `${start}–${end} 模板`);
  assert.equal((hit!.name ?? "").replace(/^队形\s*\d+\s*·\s*/, ""), name, `${start}–${end} 名字`);
}

/** 审查第 2 轮 B3：需确认的队形都要写得出原因（复核页才有原因行）。 */
function assertEveryReviewHasReason(segs: Array<{ startTime: number; endTime: number; needsReview: boolean; reviewReasons?: unknown[] }>) {
  const bad = segs.filter((s) => s.needsReview && !(s.reviewReasons && s.reviewReasons.length > 0));
  assert.deepEqual(bad.map((s) => [s.startTime, s.endTime]), [], "需确认却没有原因");
}

test("片段 ITZY 26–44 秒：4 号被挡的两段整段排除法补上号（27.5–33.2、35.3–41.8），卡 5 是前三后二、4 号有号", () => {
  const fixture = loadRealFixture("itzy5-26-44.json.gz");
  const has4 = (list: NativePoseFrameDetection[], from: number, to: number) => list
    .filter((frame) => frame.timestamp >= from - 1e-6 && frame.timestamp <= to + 1e-6);
  const share = (list: NativePoseFrameDetection[], from: number, to: number) => {
    const sel = has4(list, from, to);
    return sel.filter((frame) => frame.persons.some((person) => person.targetDancerId === 4)).length / sel.length;
  };
  assert.equal(share(fixture.frames, 27.5, 33.2), 0, "存着的帧里 27.5 秒以后 4 号没编号");
  const refilled = refillEliminationForReplay(fixture.frames, fixture.expectedPeople);
  assert.ok(share(refilled, 27.5, 33.2) > 0.95, `27.5–33.2：${share(refilled, 27.5, 33.2)}`);
  assert.equal(share(refilled, 35.3, 41.8), 1);
  const at38 = refilled.find((frame) => Math.abs(frame.timestamp - 38) < 0.02)!;
  assert.equal(at38.persons.find((p) => p.targetDancerId === 4)?.identityConfidence, GUESSED_IDENTITY_CONFIDENCE);
  // 41.9–42.0 秒只有 4 个框（5 号的号借的是旧框）：框数不等于人数，不补（审查第 1 轮必须改 2）。
  assert.equal(share(refilled, 41.9, 42.0), 0);

  const { report } = replayFixture("itzy5-26-44.json.gz");
  const card5 = report.segments.find((s) => s.startTime <= 37.6 && s.endTime >= 41.4);
  assert.equal(card5?.templateId, "rows-3-2", `卡 5：${JSON.stringify(report.segments.map((s) => [s.startTime, s.endTime, s.templateId]))}`);
  // D10m 改（清单 #6，A 类）：旧期望按 d.y 完全相等分组得 [[1, 3, 4], [2, 5]]（模板拉平同排 y）。
  // 与主人原则冲突：排内整理保留同排适度起伏，不再把同排人的 y 拉成完全相等。
  // 新期望：templateId 仍 rows-3-2，成员仍 1–5，前排 1、3、4 每人 y 都严格大于后排 2、5 每人 y。
  const dancers = card5!.dancers!;
  assert.deepEqual(dancers.map(d => d.id).sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  const frontY = [1, 3, 4].map(id => dancers.find(d => d.id === id)!.y);
  const backY = [2, 5].map(id => dancers.find(d => d.id === id)!.y);
  assert.ok(Math.min(...frontY) > Math.max(...backY), `前排 [1,3,4] y=${JSON.stringify(frontY)} 应全部大于后排 [2,5] y=${JSON.stringify(backY)}`);
  assert.notEqual(card5!.dancers!.find((d) => d.id === 4)?.trackingState, "lost", "4 号有编号，不是旧位置");
  // 审查第 2 轮 B3：卡 5 待确认是因为 4 号的号是排除法补的（identity），原来没有原因行。
  assert.equal(card5!.needsReview, true);
  assert.deepEqual(card5!.reviewReasons, [{ kind: "identity", dancerIds: [4] }]);
  assertEveryReviewHasReason(report.segments);
});

test("片段 ITZY T08 / T15：T15 的 5 号有走动段和默认路线；T08（中间原地跳）分成几段走动、合起来不到过渡的 40%；79.2、140.1–140.3 秒的假串号不退直线", () => {
  const fixture = loadRealFixture("itzy5-t08-t15.json.gz");
  const formations = [...fixture.formations!].sort((a, b) => a.videoTime - b.videoTime);
  const map = buildTrajectories({ frames: fixture.frames, segments: fixture.segments!, sampleFps: fixture.sampleFps }, formations,
    fixture.calibration, { ground: fixture.ground ?? null });
  const span = new Map(fixture.segments!.map((s) => [s.linkedFormationId, s]));
  const transitionAt = (time: number) => {
    for (let i = 1; i < formations.length; i += 1) {
      const t0 = span.get(formations[i - 1].formationId)!.endTime;
      const t1 = span.get(formations[i].formationId)!.startTime;
      if (t0 <= time && time <= t1) return { t0, t1, paths: map.get(transitionKey(formations[i - 1].formationId, formations[i].formationId))! };
    }
    return null;
  };
  const t15 = transitionAt(145)!;
  const five = t15.paths.get(5)!;
  assert.ok(five.moves && five.moves.length > 0 && five.activePoints && five.activePoints.length > 2, "T15 #5 has a move");
  const t8 = transitionAt(75)!;
  const spans = transitionActiveSpans(t8.paths, t8.t0, t8.t1);
  const busy = spans.reduce((sum, sp) => sum + sp.end - sp.start, 0);
  assert.ok(spans.length >= 2 && busy < 0.4 * (t8.t1 - t8.t0), `T8 spans ${JSON.stringify(spans)}`);
  // 79.2 秒 3 号（支撑脚换边的假串号）不退直线、没有可疑段。
  const p3 = t8.paths.get(3)!;
  assert.equal(p3.fallback, undefined);
  assert.equal(p3.points.filter((q) => q.kind === "suspect").length, 0);
  // 审查第 2 轮 C4（S21）：T15 里 140.1–140.3 秒 1/2/3 号的假串号（支撑脚换边）也不退直线、没有可疑点。
  // 79.2 秒那条守不住的回归它能抓：两踝同高的门槛从 0.05 框高收到 0.02 时 79.2 秒照样 0 个可疑点，140.2 秒 2 号有 8 个。
  for (const [time, id] of [[140.3, 1], [140.2, 2], [140.1, 3]] as const) {
    const tr = transitionAt(time);
    assert.ok(tr && tr.t0 < 140 && tr.t1 > 146, `${time}s 在 T15 里`);
    const p = tr!.paths.get(id)!;
    assert.equal(p.fallback, undefined, `${time}s #${id} not linear`);
    assert.equal(p.points.filter((q) => q.kind === "suspect").length, 0, `${time}s #${id} no suspect`);
  }
});

// ── 审查第 2 轮 C4（S16）：主人点名改好的卡 ─────────────────────────────

const shapeName = (name: string | undefined) => (name ?? "").replace(/^队形\s*\d+\s*·\s*/, "");
const spanList = (segs: Array<{ startTime: number; endTime: number; templateId?: string }>) =>
  JSON.stringify(segs.map((s) => [s.startTime, s.endTime, s.templateId]));
const findSpan = <T extends { startTime: number; endTime: number }>(segs: T[], start: number, end: number) =>
  segs.find((s) => Math.abs(s.startTime - start) <= 0.3 && Math.abs(s.endTime - end) <= 0.3);

test("片段 ITZY 84–102 秒：卡 9（92.3–93.8）和卡 10（93.9–99.1）合成 92.3–99.0 一段前三后二", () => {
  const { report } = replayFixture("itzy5-84-102.json.gz");
  const segs = report.segments;
  const merged = findSpan(segs, 92.3, 99.0);
  assert.ok(merged, `92.3–99.0 应是一段：${spanList(segs)}`);
  assert.equal(merged!.templateId, "rows-3-2");
  assert.equal(shapeName(merged!.name), "前 3 后 2");
  assert.equal(segs.filter((s) => s.startTime < 99.0 && s.endTime > 92.3).length, 1, "中间不再拆开");
  // 认可卡 8（85.1–89.5，代表 89.5，前 2 后 3）也在片段里，起止、代表时刻、模板、名字一起守（收尾 F5：原来只断言模板）。
  assertApproved(segs, [85.1, 89.5, 89.5, "rows-2-3", "前 2 后 3"]);
  assertEveryReviewHasReason(segs);
});

test("片段 ITZY 140–160 秒：卡 15 并进 16，146.6–156.6 一段前三后二，代表时刻不在 151.6–153.8 的原地大动作里", () => {
  const { report } = replayFixture("itzy5-140-160.json.gz");
  const segs = report.segments;
  const merged = findSpan(segs, 146.6, 156.6);
  assert.ok(merged, `146.6–156.6 应是一段：${spanList(segs)}`);
  assert.equal(merged!.templateId, "rows-3-2");
  assert.equal(shapeName(merged!.name), "前 3 后 2");
  assert.ok(merged!.representativeTime < 151.6 || merged!.representativeTime > 153.8, `代表时刻 ${merged!.representativeTime}`);
  assertEveryReviewHasReason(segs);
});

test("片段 ITZY 168–196 秒：卡 19（179.1–186.1）是前宽后窄的 2-1-2、名字「2-1-2（前后错开）」；卡 20（187.5–189.5）是前二后三", () => {
  const { report } = replayFixture("itzy5-168-196.json.gz");
  const segs = report.segments;
  const card19 = findSpan(segs, 179.1, 186.1);
  assert.ok(card19, `179.1–186.1 应是一段：${spanList(segs)}`);
  assert.equal(card19!.templateId, "rows-2-1-2-outer");
  // 审查第 2 轮 C1：主人原话「19 号叫"2-1-2（前后错开）"」。
  assert.equal(shapeName(card19!.name), "2-1-2（前后错开）");
  // 卡 20 靠地面：这份文件没校准，站位按片段里的帧估的地面换算。从 168 秒起裁（带上卡 18 大半段）和整曲一致；
  // 从 174 秒以后起裁，地面估得不同，卡 20 会变成前窄后宽的 2-1-2（地面换成整曲估的，哪个窗口都是前二后三）。
  // 这条失败时先看是不是只差在地面上（make-real-fixtures.mjs 文件头），整曲的回归在 formationQualityOrderB「B 单真实数据回归」。
  const card20 = findSpan(segs, 187.5, 189.5);
  assert.ok(card20, `187.5–189.5 应是一段：${spanList(segs)}`);
  assert.equal(card20!.templateId, "rows-2-3");
  assert.equal(shapeName(card20!.name), "前 2 后 3");
  assertEveryReviewHasReason(segs);
});
