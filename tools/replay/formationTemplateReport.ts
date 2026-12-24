/**
 * 标准队形 + 真实轨迹的离线报告：重跑 .dance 的第 4、5 步，导出每个队形（原始站位 / 标准队形 / 模板）
 * 和每段过渡每个人的轨迹（画面像素：清洗后看到的点、尖刺、串号时段；舞台：分摊后的轨迹点），
 * 给 tools/replay/formation_template_visual.py 画对照图。
 *
 * 用法：
 *   tsc -p tsconfig.replay.json && node .tmp-tests/replay/tools/replay/formationTemplateReport.js <.dance> <out.json> [baseline.json]
 *   baseline.json：旧算法的队形列表（[{ name, raw, snap }]，可选），用来列「原形状 → 新模板」。
 */
import * as fs from "node:fs";
import * as path from "node:path";

import { estimateGroundPlane } from "../../src/cv/groundPlane";
import {
  buildTrajectories, cleanImageTrack, observationsOf, transitionKey,
} from "../../src/cv/realTrajectories";
import { replayRunOf } from "./replayDance";

function main(): void {
  const [inputPath, outPath, baselinePath] = process.argv.slice(2);
  if (!inputPath || !outPath) throw new Error("Usage: formationTemplateReport <.dance> <out.json> [baseline.json]");
  const { frames, calibration, regularizedRun: run } = replayRunOf(inputPath);
  const baseline = baselinePath ? JSON.parse(fs.readFileSync(baselinePath, "utf8")) as Array<{ name: string }> : [];
  const segmentOf = new Map(run.segments.map((segment) => [segment.linkedFormationId, segment]));
  const formations = [...run.formations].sort((a, b) => a.videoTime - b.videoTime);

  const ground = calibration?.calibrated ? null : estimateGroundPlane(frames);
  const started = Date.now();
  const trajectories = buildTrajectories(run, formations, calibration, { ground });
  const elapsedMs = Date.now() - started;
  const rawTrajectories = buildTrajectories(run, formations, calibration, { ground, useRaw: true });
  const step = 1 / (run.sampleFps || 10);

  const transitions = formations.slice(1).flatMap((to, index) => {
    const from = formations[index];
    const paths = trajectories.get(transitionKey(from.formationId, to.formationId));
    if (!paths) return [];
    const a = segmentOf.get(from.formationId)!;
    const b = segmentOf.get(to.formationId)!;
    return [{
      from: index + 1, to: index + 2, t0: a.endTime, t1: b.startTime,
      dancers: [...paths.entries()].map(([id, stagePath]) => {
        const cleaned = cleanImageTrack(observationsOf(frames, id, a.endTime, b.startTime), step);
        const raw = rawTrajectories.get(transitionKey(from.formationId, to.formationId))?.get(id);
        return {
          id,
          fallback: stagePath.fallback ?? null,
          image: cleaned.kept.map((o) => [o.t, Math.round(o.x * 10) / 10, Math.round(o.y * 10) / 10]),
          spikeTimes: cleaned.spikeTimes,
          suspectSpans: cleaned.suspectSpans,
          stage: stagePath.points.map((p) => [p.t, p.x, p.y, p.kind]),
          stageRaw: raw?.points.map((p) => [p.t, p.x, p.y, p.kind]) ?? [],
          kinds: {
            seen: stagePath.points.filter((p) => p.kind === "seen").length,
            filled: stagePath.points.filter((p) => p.kind === "filled").length,
            suspect: stagePath.points.filter((p) => p.kind === "suspect").length,
          },
        };
      }),
    }];
  });

  const report = {
    input: path.basename(inputPath),
    imageSize: frames[0]?.imageSize,
    trajectoryMs: elapsedMs,
    formations: formations.map((formation, index) => {
      const segment = segmentOf.get(formation.formationId);
      return {
        index: index + 1,
        oldName: baseline[index]?.name ?? null,
        name: formation.name,
        templateId: formation.templateId ?? null,
        shape: formation.shape ?? null,
        snapped: formation.templateId !== undefined && formation.templateId !== "free",
        needsReview: formation.needsReview === true,
        reasons: (formation.reviewReasons ?? []).map((reason) => `${reason.kind}:${reason.dancerIds.join(",")}`),
        time: formation.videoTime,
        start: segment?.startTime ?? null,
        end: segment?.endTime ?? null,
        raw: (formation.rawDancers ?? formation.dancers).map((d) => ({ id: d.id, x: d.x, y: d.y, lost: d.trackingState === "lost" })),
        standard: formation.dancers.map((d) => ({ id: d.id, x: d.x, y: d.y })),
      };
    }),
    transitions,
  };
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(report)}\n`, "utf8");

  console.log(`队形 ${report.formations.length} 个；过渡 ${transitions.length} 段；全曲轨迹计算 ${elapsedMs} ms`);
  for (const f of report.formations) {
    console.log(`  ${String(f.index).padStart(2)}  ${(f.oldName ?? "-").padEnd(16)} → ${f.name.padEnd(16)} ${String(f.templateId).padEnd(16)} ${f.snapped ? "吸附" : "未吸附"}${f.reasons.length ? `  (${f.reasons.join(" ")})` : ""}`);
  }
  for (const t of transitions) {
    const fallback = t.dancers.filter((d) => d.fallback).map((d) => d.id);
    const sum = (key: "seen" | "filled" | "suspect") => t.dancers.reduce((s, d) => s + d.kinds[key], 0);
    console.log(`  过渡 ${t.from}→${t.to} [${t.t0.toFixed(1)}–${t.t1.toFixed(1)}s] 看到 ${sum("seen")} 补 ${sum("filled")} 可疑 ${sum("suspect")}` +
      `${fallback.length ? `  退回直线：${fallback.join(",")}` : ""}`);
  }
}

main();
