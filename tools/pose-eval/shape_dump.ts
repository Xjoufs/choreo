/**
 * 派活单 C：吸附诊断。读 app_replay --save-dance 存下的 { calibration, autoAnalysis }，用当前代码重跑一遍最后的
 * withRegularShapes（和 buildAnchoredAnalysisRun 最后一步同一个调用），逐张记下：
 * - 送进 regularizeFormation 的站位、按人高归一的深度、实际远近、权重；
 * - 每次 matchTemplate 的输入（换算后的配准坐标）、分排先验 / 备选、同排前后差门槛、前 5 名候选和判定；
 * - 存下来的模板 vs 现在重跑出来的模板。
 * 只读不写 App 数据；只看吸附，不重跑认人和分段（分段变了要用 basic_fixes_eval.mjs 看总账）。
 *
 * 用法：
 *   node tools/pose-eval/build.mjs
 *   node tools/pose-eval/.build/tools/pose-eval/shape_dump.js --dance <out.json.dance> --out <dump.json> [--only <代表时刻,…>]
 */
import * as fs from "node:fs";
import * as path from "node:path";

/* eslint-disable @typescript-eslint/no-var-requires */
const templatesModule = require("../../src/cv/formationTemplates");
const shapeModule = require("../../src/cv/formationShape");
const { withRegularShapes } = require("../../src/cv/identityAnalysis");

type AnyJson = any;

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : undefined;
}

const round2 = (value: number) => Math.round(value * 100) / 100;
const round4 = (value: number) => Math.round(value * 10000) / 10000;

function main(): void {
  const dancePath = arg("--dance");
  const outPath = arg("--out");
  if (!dancePath || !outPath) {
    console.error("用法：shape_dump.js --dance <path.dance> --out <dump.json>");
    process.exit(1);
  }
  const saved = JSON.parse(fs.readFileSync(dancePath, "utf8"));
  const run = saved.autoAnalysis;
  const calibration = saved.calibration ?? null;

  let current: AnyJson = null;
  const calls: AnyJson[] = [];
  const originalMatch = templatesModule.matchTemplate;
  templatesModule.matchTemplate = (points: AnyJson[], options: AnyJson = {}) => {
    const result = originalMatch(points, options);
    if (current) {
      current.matches.push({
        points: points.map((p: AnyJson) => [round2(p.x), round2(p.y)]),
        weights: options.weights,
        rowPriors: options.rowPriors,
        rowVariants: options.rowVariants,
        sameRowDepthLimit: options.sameRowDepthLimit,
        lenient: options.lenientDepthJudgment === true,
        excluded: options.excluded,
        templateId: result.templateId,
        confident: result.confident,
        rms: round4(result.rms), judgedRms: round4(result.judgedRms), max: round4(result.max),
        ranking: result.ranking.map((c: AnyJson) => ({
          id: c.templateId, cost: round4(c.cost), rms: round4(c.rms), judged: round4(c.judgedRms), max: round4(c.max),
          aspect: round2(c.aspect), taper: c.taper, ...(c.rejected ? { rejected: c.rejected } : {}),
        })),
      });
    }
    return result;
  };
  const originalRegularize = shapeModule.regularizeFormation;
  shapeModule.regularizeFormation = (points: AnyJson[], uncertain: AnyJson, relativeDepth: AnyJson, groundDepth: AnyJson, options: AnyJson) => {
    current = {
      points: points.map((p: AnyJson) => ({ id: p.id, x: p.x, y: p.y })),
      rel: points.map((p: AnyJson) => { const v = relativeDepth?.(p); return typeof v === "number" ? round4(v) : null; }),
      ground: points.map((p: AnyJson) => { const v = groundDepth?.(p); return typeof v === "number" ? round4(v) : null; }),
      weights: points.map((p: AnyJson) => options?.weight?.(p) ?? null),
      matchPoints: options?.matchPoints ?? null,
      matches: [],
    };
    const result = originalRegularize(points, uncertain, relativeDepth, groundDepth, options);
    current.result = { templateId: result.templateId, confident: result.confident };
    calls.push(current);
    current = null;
    return result;
  };

  const before = new Map<string, string>(run.formations.map((f: AnyJson) => [f.formationId, f.templateId ?? "free"]));
  const after = withRegularShapes(run, undefined, calibration);
  const segOf = new Map<string, AnyJson>(run.segments.map((s: AnyJson) => [s.linkedFormationId, s]));
  const only = arg("--only")?.split(",").map(Number);
  let callIndex = 0;
  const cards = after.formations.map((f: AnyJson, index: number) => {
    const seg = segOf.get(f.formationId);
    const stacked = seg?.stacked === true;
    const call = stacked ? null : calls[callIndex++];
    return {
      card: index + 1,
      id: f.formationId,
      start: seg?.startTime, end: seg?.endTime, rep: seg?.representativeTime,
      saved: before.get(f.formationId), now: f.templateId ?? "free",
      ...(call ? { detail: call } : {}),
    };
  }).filter((card: AnyJson) => !only || only.some((t) => Math.abs((card.rep ?? -99) - t) < 0.6));
  fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
  fs.writeFileSync(outPath, `${JSON.stringify(cards, null, 1)}\n`, "utf8");
  for (const card of cards) {
    console.log(`${card.card}\t${card.start}-${card.end}\t${card.saved}\t${card.saved === card.now ? "" : "→ " + card.now}`);
  }
}

main();
