/**
 * 改前 / 改后两份 replayDance 报告逐段对照（2026-12-01，ITZY 第 0–2 步回归用）。
 * 每个改前的段按代表时刻找改后的段：
 * - 保留：改后有段的代表时刻在 ±0.5 秒内，且模板相同（模板不同记「改名」）；
 * - 合并：改前的代表时刻落进改后某段的起止范围，但该段代表时刻不在 ±0.5 秒内，且这个改后段也盖住了另一个改前段；
 * - 移动：落进改后某段但不属于合并；
 * - 消失：没有任何改后段盖住它。
 * 改后的段里，代表时刻不在任何改前段 ±0.5 秒内、也不盖住任何改前代表时刻的，记「新增」。
 *
 * 用法：node .tmp-tests/replay/tools/replay/compareReports.js <before.json> <after.json> [--json]
 */
import * as fs from "node:fs";

import type { ReplayReport, ReplaySegmentSummary } from "./metrics";

export type SegmentFate = "kept" | "renamed" | "merged" | "moved" | "gone";

export interface SegmentComparison {
  before: Array<{
    index: number;
    rep: number;
    start: number;
    end: number;
    template: string;
    fate: SegmentFate;
    afterIndex?: number;
    afterRep?: number;
    afterTemplate?: string;
  }>;
  added: Array<{ index: number; rep: number; start: number; end: number; template: string; holdSource: string; name?: string }>;
  countBefore: number;
  countAfter: number;
}

const REP_TOLERANCE = 0.5;

export function compareReports(before: ReplayReport, after: ReplayReport): SegmentComparison {
  const sortedBefore = [...before.segments].sort((a, b) => a.representativeTime - b.representativeTime);
  const sortedAfter = [...after.segments].sort((a, b) => a.startTime - b.startTime);
  const tpl = (seg: ReplaySegmentSummary) => seg.templateId ?? seg.shape ?? "-";
  const covers = (seg: ReplaySegmentSummary, t: number) => t >= seg.startTime - 1e-6 && t <= seg.endTime + 1e-6;

  const rows: SegmentComparison["before"] = sortedBefore.map((seg, index) => {
    const base = { index: index + 1, rep: seg.representativeTime, start: seg.startTime, end: seg.endTime, template: tpl(seg) };
    const near = sortedAfter
      .map((other, afterIndex) => ({ other, afterIndex, diff: Math.abs(other.representativeTime - seg.representativeTime) }))
      .filter((item) => item.diff <= REP_TOLERANCE + 1e-6)
      .sort((a, b) => a.diff - b.diff)[0];
    if (near) {
      return {
        ...base,
        fate: tpl(near.other) === base.template ? "kept" : "renamed",
        afterIndex: near.afterIndex + 1,
        afterRep: near.other.representativeTime,
        afterTemplate: tpl(near.other),
      };
    }
    const coverIndex = sortedAfter.findIndex((other) => covers(other, seg.representativeTime));
    if (coverIndex < 0) return { ...base, fate: "gone" };
    const cover = sortedAfter[coverIndex];
    const coversOther = sortedBefore.some((other) => other !== seg && covers(cover, other.representativeTime));
    return {
      ...base,
      fate: coversOther ? "merged" : "moved",
      afterIndex: coverIndex + 1,
      afterRep: cover.representativeTime,
      afterTemplate: tpl(cover),
    };
  });

  const added = sortedAfter.flatMap((seg, index) => {
    const matched = rows.some((row) => row.afterIndex === index + 1);
    if (matched) return [];
    return [{
      index: index + 1,
      rep: seg.representativeTime,
      start: seg.startTime,
      end: seg.endTime,
      template: tpl(seg),
      holdSource: seg.holdSource,
      ...(seg.name ? { name: seg.name } : {}),
    }];
  });

  return { before: rows, added, countBefore: sortedBefore.length, countAfter: sortedAfter.length };
}

const FATE_TEXT: Record<SegmentFate, string> = {
  kept: "保留",
  renamed: "改名",
  merged: "合并",
  moved: "移动",
  gone: "消失",
};

export function formatComparison(name: string, cmp: SegmentComparison): string {
  const lines: string[] = [];
  const count = (fate: SegmentFate) => cmp.before.filter((row) => row.fate === fate).length;
  lines.push(`### ${name}：改前 ${cmp.countBefore} 个 → 改后 ${cmp.countAfter} 个（保留 ${count("kept")}、改名 ${count("renamed")}、合并 ${count("merged")}、移动 ${count("moved")}、消失 ${count("gone")}、新增 ${cmp.added.length}）`);
  const changed = cmp.before.filter((row) => row.fate !== "kept");
  if (changed.length > 0) {
    lines.push("", "| 改前 # | 代表时刻 | 起止 | 模板 | 结果 | 改后 # | 改后代表时刻 | 改后模板 |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const row of changed) {
      lines.push(`| ${row.index} | ${row.rep} | ${row.start}–${row.end} | ${row.template} | ${FATE_TEXT[row.fate]} | ${row.afterIndex ?? "-"} | ${row.afterRep ?? "-"} | ${row.afterTemplate ?? "-"} |`);
    }
  }
  if (cmp.added.length > 0) {
    lines.push("", "新增段：", "", "| 改后 # | 起止 | 代表时刻 | 来源 | 模板 | 名字 |", "| --- | --- | --- | --- | --- | --- |");
    for (const seg of cmp.added) {
      lines.push(`| ${seg.index} | ${seg.start}–${seg.end} | ${seg.rep} | ${seg.holdSource} | ${seg.template} | ${seg.name ?? ""} |`);
    }
  }
  return lines.join("\n");
}

function main(): void {
  const args = process.argv.slice(2);
  const [beforePath, afterPath] = args.filter((arg) => !arg.startsWith("--"));
  if (!beforePath || !afterPath) throw new Error("Usage: compareReports <before.json> <after.json> [--json]");
  const before = JSON.parse(fs.readFileSync(beforePath, "utf8")) as ReplayReport;
  const after = JSON.parse(fs.readFileSync(afterPath, "utf8")) as ReplayReport;
  const cmp = compareReports(before, after);
  if (args.includes("--json")) console.log(JSON.stringify(cmp, null, 2));
  else console.log(formatComparison(after.inputPath, cmp));
}

if (require.main === module) {
  main();
}
