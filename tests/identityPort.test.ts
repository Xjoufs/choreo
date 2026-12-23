// Parity of src/cv/identity (pure-TS port) with the Python frozen pipeline.
//
// Fixtures are produced by tools/research/identity-port/dump_reference.py into
// .tmp-tests/identity-port/fixtures/ and are local-only; a missing fixture
// skips its test. The synthetic tests at the top need no fixture.

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  anchorBoxesAt,
  anchorCandidateTimes,
  identityPrecheck,
  prepareIdentityVideo,
  runIdentity,
  runIdentityAsync,
  selectAnchorTimes,
  toIdentityResult,
} from "../src/cv/identity";
import type { AnchorClicks, IdentityRawFrame, IdentityVideo } from "../src/cv/identity";
import { labelAnchor, gridPts, makeWindows, nearestFramePos } from "../src/cv/identity/anchors";
import { CUT_DEFAULTS, applyCuts, cutSegments, cutTimes, triggerRuns } from "../src/cv/identity/combo";
import type { ComboResult, CutParams } from "../src/cv/identity/combo";
import { assignmentFeasible, assignmentObjective, solveAssignment } from "../src/cv/identity/ilp";
import type { AssignmentProblem } from "../src/cv/identity/ilp";
import { linspaceIndices, pairwiseSumF32, percentile, round6, roundHalfEven } from "../src/cv/identity/numeric";
import { runFrozen } from "../src/cv/identity/pipeline";
import type { FrozenResult } from "../src/cv/identity/pipeline";
import { secondClaim } from "../src/cv/identity/secondClaim";
import type { ClaimChain, ReclaimParams } from "../src/cv/identity/secondClaim";
import { HIST_BINS, HIST_REGIONS } from "../src/types/videoDetection";

const ASSETS = ["case1", "case3", "studio-05", "studio-10", "studio-08", "studio-06"];
const HIST_WIDTH = HIST_REGIONS + HIST_REGIONS * HIST_BINS;

function fixtureDir(): string {
  const candidates = [
    path.resolve(process.cwd(), ".tmp-tests", "identity-port", "fixtures"),
    path.resolve(__dirname, "..", "..", "identity-port", "fixtures"),
    path.resolve(__dirname, "..", ".tmp-tests", "identity-port", "fixtures"),
  ];
  return candidates.find((dir) => fs.existsSync(dir)) || candidates[0];
}

// ---------------------------------------------------------------------------
// synthetic unit tests
// ---------------------------------------------------------------------------

test("numeric helpers follow python / numpy semantics", () => {
  assert.equal(roundHalfEven(0.5), 0);
  assert.equal(roundHalfEven(1.5), 2);
  assert.equal(roundHalfEven(2.5), 2);
  assert.equal(roundHalfEven(37.5), 38);
  assert.equal(roundHalfEven(4.49), 4);
  assert.equal(round6(0.1234565), 0.123456); // the double is just below the decimal tie
  assert.equal(round6(0.1234575), 0.123457);
  assert.equal(round6(0.0078125), 0.007812); // exact tie -> even
  assert.equal(round6(0.0234375), 0.023438); // exact tie -> even (7 odd -> 8)
  assert.equal(round6(-0.0078125), -0.007812);
  assert.equal(round6(1), 1);
  assert.deepEqual(Array.from(linspaceIndices(30, 10)), [0, 3, 6, 10, 13, 16, 19, 23, 26, 29]);
  assert.deepEqual(Array.from(linspaceIndices(30, 10, true)), [0, 3, 6, 9, 12, 16, 19, 22, 25, 29]);
  assert.equal(percentile([1, 2, 3, 4], 10), 1.3);
  assert.deepEqual(gridPts(0, 11.333333), [0, 5, 10, 11.333333]);
  assert.deepEqual(gridPts(0.5, 10.5), [0.5, 5.5, 10.5]);
  // float32 pairwise sum: 8 accumulators, differs from a plain left-to-right float32 loop
  const values = new Float32Array(136);
  for (let i = 0; i < values.length; i += 1) values[i] = Math.fround(1 / (i + 3));
  const lanes = new Float32Array(16);
  for (let i = 0; i < 136; i += 1) lanes[(i & 7) | (i >= 64 ? 8 : 0)] += values[i];
  const f = Math.fround;
  const tree = (o: number): number =>
    f(f(f(lanes[o] + lanes[o + 1]) + f(lanes[o + 2] + lanes[o + 3])) + f(f(lanes[o + 4] + lanes[o + 5]) + f(lanes[o + 6] + lanes[o + 7])));
  assert.equal(pairwiseSumF32(values, 0, 136), f(tree(0) + tree(8)));
});

function randomProblem(seed: number): AssignmentProblem {
  let state = seed >>> 0;
  const rand = (): number => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
  const chainCount = 2 + Math.floor(rand() * 5);
  const numberCount = 1 + Math.floor(rand() * 3);
  const coactive: number[][] = Array.from({ length: chainCount }, () => []);
  for (let a = 0; a < chainCount; a += 1) {
    for (let b = a + 1; b < chainCount; b += 1) {
      if (rand() < 0.5) {
        coactive[a].push(b);
        coactive[b].push(a);
      }
    }
  }
  const varChain: number[] = [];
  const varNumber: number[] = [];
  const weight: number[] = [];
  for (let c = 0; c < chainCount; c += 1) {
    for (let k = 0; k < numberCount; k += 1) {
      if (rand() < 0.75) {
        varChain.push(c);
        varNumber.push(k);
        weight.push(Math.round(rand() * 1000) / 10 + 0.1);
      }
    }
  }
  return { chainCount, varChain, varNumber, weight, coactive };
}

function bruteForce(problem: AssignmentProblem): number {
  const n = problem.weight.length;
  let best = -1;
  const selected = new Uint8Array(n);
  for (let bits = 0; bits < 1 << n; bits += 1) {
    for (let v = 0; v < n; v += 1) selected[v] = (bits >> v) & 1;
    if (!assignmentFeasible(problem, selected)) continue;
    const value = assignmentObjective(problem, selected);
    if (value > best) best = value;
  }
  return best;
}

test("assignment solver is exact on small programs and honours forced variables", () => {
  // two co-active chains want number 0; chain 1 has a weaker alternative
  const simple: AssignmentProblem = {
    chainCount: 3,
    varChain: [0, 1, 1, 2],
    varNumber: [0, 0, 1, 0],
    weight: [5, 6, 4, 3],
    coactive: [[1], [0], []],
  };
  const solved = solveAssignment(simple);
  // greedy takes (1,0)=6 then (2,0)=3 -> 9; optimum is (0,0)=5 + (1,1)=4 + (2,0)=3 = 12
  assert.deepEqual(Array.from(solved.selected), [1, 0, 1, 1]);
  assert.equal(solved.objective, 12);
  assert.equal(solved.fallback, false);
  assert.equal(solved.feasible, true);

  for (let seed = 1; seed <= 300; seed += 1) {
    const problem = randomProblem(seed);
    if (problem.weight.length > 14) continue;
    const got = solveAssignment(problem);
    assert.equal(assignmentFeasible(problem, got.selected), true, `seed ${seed} infeasible`);
    assert.ok(Math.abs(got.objective - bruteForce(problem)) < 1e-9, `seed ${seed}: ${got.objective} vs ${bruteForce(problem)}`);
    assert.equal(got.fallback, false);
  }

  // forced variable (lower bound 1) wins over a heavier conflicting one
  const forced = solveAssignment({ ...simple, forced: [true, false, false, false] });
  assert.deepEqual(Array.from(forced.selected), [1, 0, 1, 1]);
  const forcedLight: AssignmentProblem = {
    chainCount: 2,
    varChain: [0, 1],
    varNumber: [0, 0],
    weight: [1, 50],
    coactive: [[1], [0]],
    forced: [true, false],
  };
  assert.deepEqual(Array.from(solveAssignment(forcedLight).selected), [1, 0]);
  const clash = solveAssignment({ ...forcedLight, forced: [true, true] });
  assert.equal(clash.feasible, false);
  assert.deepEqual(Array.from(clash.selected), [0, 0]);

  // node budget -> greedy fallback is reported and still feasible
  const big = randomProblem(77);
  const limited = solveAssignment(simple, { nodeBudget: 1 });
  assert.equal(limited.fallback, true);
  assert.equal(assignmentFeasible(simple, limited.selected), true);
  assert.equal(assignmentFeasible(big, solveAssignment(big, { nodeBudget: 0 }).selected), true);
});

function syntheticVideo(): { frames: IdentityRawFrame[]; video: IdentityVideo } {
  // two people standing still for 6 s at 10 Hz with different colours; box 2 overlaps box 3 partly
  const hist = (bin: number): Float32Array => {
    const h = new Float32Array(HIST_REGIONS * HIST_BINS);
    for (let r = 0; r < HIST_REGIONS; r += 1) h[r * HIST_BINS + bin] = 1;
    return h;
  };
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 60; i += 1) {
    frames.push({
      frameIndex: i * 3,
      pts: Math.round(i * 100) / 1000,
      detections: [
        { bbox: [100, 100, 200, 400], score: 0.9, hist: hist(10), valid: [true, true, true] },
        { bbox: [500, 100, 600, 400], score: 0.9, hist: hist(70), valid: [true, true, true] },
        { bbox: [800, 100, 900, 400], score: 0.2, hist: hist(90), valid: [true, true, true] },
      ],
    });
  }
  return { frames, video: prepareIdentityVideo(frames, { width: 1000, height: 500 }) };
}

test("label_anchor click rules: exactly one box per click, one click per box", () => {
  const frames: IdentityRawFrame[] = [
    {
      frameIndex: 0,
      pts: 0,
      detections: [
        { bbox: [100, 100, 300, 400], score: 0.9, hist: null, valid: null },
        { bbox: [250, 100, 450, 400], score: 0.9, hist: null, valid: null },
        { bbox: [600, 100, 700, 400], score: 0.9, hist: null, valid: null },
        { bbox: [800, 100, 900, 400], score: 0.1, hist: null, valid: null },
      ],
    },
  ];
  const video = prepareIdentityVideo(frames, { width: 1000, height: 500 });
  assert.equal(video.detectionCount, 3); // score 0.1 dropped
  const at = (x: number, y: number, dancer: number) => ({ dancer, x, y });
  // dancer 1 alone in box 0; dancer 2 in the overlap of boxes 0 and 1 (multi); dancer 3 nowhere; dancer 4 in box 2
  let got = labelAnchor(video, 0, [at(0.15, 0.5, 1), at(0.28, 0.5, 2), at(0.5, 0.5, 3), at(0.65, 0.5, 4)]);
  assert.deepEqual(got.labels, [[0, 1], [2, 4]]);
  assert.deepEqual(got.counts, { usable: 2, noBox: 1, multiBox: 1, sharedBox: 0 });
  // two clicks in the same single box -> neither counts
  got = labelAnchor(video, 0, [at(0.15, 0.5, 1), at(0.2, 0.3, 2), at(0.65, 0.5, 3)]);
  assert.deepEqual(got.labels, [[2, 3]]);
  assert.deepEqual(got.counts, { usable: 1, noBox: 0, multiBox: 0, sharedBox: 2 });
  // edges are inclusive (box 2 spans x 0.6..0.7, y 0.2..0.8)
  got = labelAnchor(video, 0, [at(0.6, 0.2, 1), at(0.7, 0.8, 2)]);
  assert.deepEqual(got.counts, { usable: 0, noBox: 0, multiBox: 0, sharedBox: 2 });
  got = labelAnchor(video, 0, [at(0.700001, 0.5, 1)]);
  assert.deepEqual(got.counts, { usable: 0, noBox: 1, multiBox: 0, sharedBox: 0 });
  // nearest frame: within 1 / (2 hz) only
  assert.equal(nearestFramePos(video, 0.05), 0);
  assert.equal(nearestFramePos(video, 0.0501), -1);
  assert.equal(anchorBoxesAt(video, 0.2), null);
  assert.deepEqual(anchorBoxesAt(video, 0.01)?.boxes.map((b) => b.det), [0, 1, 2]);
  assert.deepEqual(makeWindows([5, 25]), [
    { lo: -Infinity, hi: 5, kf: -1, kb: 0 },
    { lo: 5, hi: 25, kf: 0, kb: 1 },
    { lo: 25, hi: Infinity, kf: 1, kb: -1 },
  ]);
});

test("trigger_runs, cut_times and apply_cuts", () => {
  const w = (start: number, zAnchor: number | null, zOther: number | null) => ({ start, end: start + 2, zAnchor, zOther });
  const windows = [w(0, 1, 0), w(2, -0.1, 0.6), w(4, -0.2, 0.5), w(6, -0.3, 0.9), w(8, 0.4, 0.9), w(10, -1, 0.7), w(12, -1, null), w(14, -1, 0.7)];
  assert.deepEqual(triggerRuns(windows), [[1, 3]]); // single windows 5 and 7 are too short, 6 has no z
  assert.deepEqual(triggerRuns(windows, [4.5]), []); // the anchor window breaks the run into 1 + 1
  assert.deepEqual(triggerRuns(windows, [], 0, 0.5, 1), [[1, 3], [5, 5], [7, 7]]);
  assert.deepEqual(triggerRuns([w(0, -1, 0.49), w(2, -1, 0.5), w(4, 0, 0.9)]), []); // z_other >= 0.5, z_anchor < 0 strictly

  // rows every 0.5 s, still; anchor before the run -> cut at the run start
  const rows = Array.from({ length: 33 }, (_v, i) => ({ pts: i * 0.5, bbox: [100, 100, 200, 400] as number[] }));
  assert.deepEqual(cutTimes([[1, 3]], windows, 0.5, rows, 300), [2]);
  // anchor after the run -> cut at the run end (start of the next window)
  assert.deepEqual(cutTimes([[1, 3]], windows, 12, rows, 300), [8]);
  // no anchor -> both ends
  assert.deepEqual(cutTimes([[1, 3]], windows, null, rows, 300), [2, 8]);
  // a position jump > 0.5 median heights within 1 s of the boundary moves the cut to the jump
  const jumped = rows.map((r) => (r.pts >= 2.5 ? { pts: r.pts, bbox: [400, 100, 500, 400] } : r));
  assert.deepEqual(cutTimes([[1, 3]], windows, 0.5, jumped, 300), [2.5]);
  // jump of 0.4 heights is not enough
  const small = rows.map((r) => (r.pts >= 2.5 ? { pts: r.pts, bbox: [220, 100, 320, 400] } : r));
  assert.deepEqual(cutTimes([[1, 3]], windows, 0.5, small, 300), [2]);
  // cuts at or before the first row / after the last row are dropped
  assert.deepEqual(cutTimes([[0, 1]], [w(0, -1, 1), w(2, -1, 1)], null, rows.slice(0, 5), 300), []);

  // the row at the cut belongs to the later segment; the anchor's segment keeps the id
  const seg = cutSegments([0, 1, 2, 3, 4, 5], [2, 4], 3);
  assert.deepEqual(Array.from(seg.segmentOf), [0, 0, 1, 1, 2, 2]);
  assert.equal(seg.keep, 1);
  assert.equal(cutSegments([0, 1], [1], null).keep, 0);

  const { video } = syntheticVideo();
  const trackSet = { tracks: video.tracklets, trackOf: video.trackletOf };
  assert.equal(video.tracklets.length, 2);
  const cut = applyCuts(video, trackSet, 1, [2.0, 4.0], 3.0);
  assert.deepEqual(cut.newIds, [2, 3]);
  assert.equal(cut.trackSet.tracks.length, 4);
  const ptsOf = (track: number): number[] => Array.from(cut.trackSet.tracks[track], (g) => video.pts[video.detPos[g]]);
  assert.deepEqual([ptsOf(1)[0], ptsOf(1)[ptsOf(1).length - 1]], [2.0, 3.9]);
  assert.deepEqual([ptsOf(2)[0], ptsOf(2)[ptsOf(2).length - 1]], [0, 1.9]);
  assert.deepEqual([ptsOf(3)[0], ptsOf(3)[ptsOf(3).length - 1]], [4.0, 5.9]);
  assert.equal(cut.trackSet.tracks[0].length, 60);
  assert.equal(trackSet.tracks.length, 2); // input untouched
  assert.equal(CUT_DEFAULTS.zoMin, 0.5);
});

test("second_claim: exclusion, continuation with ambiguity, residual appearance", () => {
  const box = (x: number): number[] => [x, 100, x + 100, 400];
  const params: ReclaimParams = { gapT: 1, gapD: 0.75, exclusion: true, minLen: 3, overlapMax: 0.5, ambiguityS: 0.5, residual: 0.3 };
  const chain = (id: number, start: number, end: number, dancer: number | null, x: number, z: (number | null)[] | null = null): ClaimChain => ({
    id, start, end, dancer, firstBox: box(x), lastBox: box(x), z,
  });
  // rule 2: numbers 1 and 2 are taken during chain 2's span, only 3 is left
  let out = secondClaim([chain(0, 0, 10, 1, 0), chain(1, 0, 10, 2, 300), chain(2, 2, 8, null, 600)], [1, 2, 3], params, 300);
  assert.deepEqual(out.records.map((r) => [r.chain, r.number, r.ruleNo, r.iteration]), [[2, 3, 2, 1]]);
  // rule 1 forward: chain 1 starts 0.4 s after chain 0 ends, 30 px away; too short for rule 2
  out = secondClaim([chain(0, 0, 5, 1, 0), chain(1, 5.4, 7, null, 30)], [1, 2, 3], params, 300);
  assert.deepEqual(out.records.map((r) => [r.chain, r.number, r.ruleNo]), [[1, 1, 1]]);
  // rule 1 ambiguity: a second candidate starts within 0.5 s of the first -> break dropped
  out = secondClaim([chain(0, 0, 5, 1, 0), chain(1, 5.4, 7, null, 30), chain(2, 5.8, 7, null, -30)], [1, 2, 3], params, 300);
  assert.equal(out.records.length, 0);
  // too far (> 0.75 median heights) -> nothing
  out = secondClaim([chain(0, 0, 5, 1, 0), chain(1, 5.4, 7, null, 300)], [1, 2, 3], params, 300);
  assert.equal(out.records.length, 0);
  // rule 3: pool {2, 3}, z margin 0.4 >= 0.3 and top > 0
  out = secondClaim([chain(0, 0, 10, 1, 0), chain(1, 2, 8, null, 600, [0.9, 0.2, 0.6])], [1, 2, 3], params, 300);
  assert.deepEqual(out.records.map((r) => [r.chain, r.number, r.ruleNo]), [[1, 3, 3]]);
  out = secondClaim([chain(0, 0, 10, 1, 0), chain(1, 2, 8, null, 600, [0.9, 0.4, 0.6])], [1, 2, 3], params, 300);
  assert.equal(out.records.length, 0);
});

test("synthetic end-to-end: two static dancers are labelled from one anchor", () => {
  const { video } = syntheticVideo();
  assert.deepEqual(anchorCandidateTimes(video), [0, 5, 5.9]);
  const times = selectAnchorTimes(video, 2);
  assert.deepEqual(times, [0]);
  const boxes = anchorBoxesAt(video, times[0]);
  assert.deepEqual(boxes?.boxes.map((b) => b.det), [0, 1]);
  const clicks: AnchorClicks[] = [{ pts: times[0], points: [{ dancer: 2, x: 0.15, y: 0.5 }, { dancer: 1, x: 0.55, y: 0.5 }] }];
  const result = runIdentity(video, 2, clicks);
  assert.deepEqual(result.usableClicks, [2]);
  assert.equal(result.labels.length, 120);
  assert.ok(result.labels.every((l) => l.source === "hard" && l.dancer === (l.det === 0 ? 2 : 1)));
  assert.equal(result.cuts, 0);
  const precheck = identityPrecheck(video, 2, clicks);
  assert.deepEqual([precheck.C, precheck.U, precheck.X, precheck.S, precheck.comparablePairs], [0, 0, 0, null, 0]);
  assert.equal(identityPrecheck(video, 4).U, 0.5);
  assert.equal(identityPrecheck(video, 1).X, 1);
});

// ---------------------------------------------------------------------------
// fixture parity
// ---------------------------------------------------------------------------

type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface Loaded {
  fixture: Json;
  frames: IdentityRawFrame[];
}

function loadFixture(asset: string, quantise = false): Loaded | null {
  const dir = fixtureDir();
  const jsonPath = path.join(dir, `${asset}.json`);
  const histPath = path.join(dir, `${asset}.hist.bin`);
  if (!fs.existsSync(jsonPath) || !fs.existsSync(histPath)) return null;
  const fixture = JSON.parse(fs.readFileSync(jsonPath, "utf8"));
  const bytes = fs.readFileSync(histPath);
  const all = new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
  const frames: IdentityRawFrame[] = fixture.frames.map((f: Json) => ({
    frameIndex: f.frame_index,
    pts: f.pts,
    detections: f.dets.map((d: Json) => {
      if (d.h < 0) return { bbox: d.bbox, score: d.score, hist: null, valid: null };
      const row = all.subarray(d.h * HIST_WIDTH, (d.h + 1) * HIST_WIDTH);
      let hist = row.slice(HIST_REGIONS);
      // how the device transfers descriptors: uint16 per bin
      if (quantise) hist = hist.map((v) => Math.round(v * 65535) / 65535);
      return { bbox: d.bbox, score: d.score, hist, valid: [row[0] > 0, row[1] > 0, row[2] > 0] };
    }),
  }));
  return { fixture, frames };
}

interface StageReport {
  stage: string;
  mismatches: number;
  examples: string[];
  note?: string;
}

class Report {
  stages: StageReport[] = [];

  exact(stage: string, got: unknown, expected: unknown): void {
    const examples: string[] = [];
    const count = diff(got, expected, "", examples);
    this.stages.push({ stage, mismatches: count, examples });
  }

  close(stage: string, got: (number | null)[], expected: (number | null)[], tolerance: number): number {
    const examples: string[] = [];
    let count = got.length === expected.length ? 0 : 1;
    let worst = 0;
    for (let i = 0; i < Math.min(got.length, expected.length); i += 1) {
      const g = got[i];
      const e = expected[i];
      if (g === null || e === null) {
        if (g !== e) {
          count += 1;
          if (examples.length < 5) examples.push(`[${i}] ${g} vs ${e}`);
        }
        continue;
      }
      const d = Math.abs(g - e);
      if (d > worst) worst = d;
      if (!(d <= tolerance)) {
        count += 1;
        if (examples.length < 5) examples.push(`[${i}] ${g} vs ${e}`);
      }
    }
    this.stages.push({ stage, mismatches: count, examples, note: `max |diff| ${worst.toExponential(2)} over ${got.length} values (tol ${tolerance})` });
    return worst;
  }

  failed(): StageReport[] {
    return this.stages.filter((s) => s.mismatches > 0);
  }

  summary(): string {
    return this.stages
      .map((s) => `${s.stage}: ${s.mismatches ? `${s.mismatches} MISMATCH ${s.examples.join(" ; ")}` : "exact"}${s.note ? ` (${s.note})` : ""}`)
      .join("\n");
  }
}

function diff(got: unknown, expected: unknown, where: string, examples: string[]): number {
  if (Array.isArray(got) && Array.isArray(expected)) {
    let count = 0;
    if (got.length !== expected.length) {
      count += 1;
      if (examples.length < 5) examples.push(`${where}.length ${got.length} vs ${expected.length}`);
    }
    for (let i = 0; i < Math.min(got.length, expected.length); i += 1) count += diff(got[i], expected[i], `${where}[${i}]`, examples);
    return count;
  }
  if (got && expected && typeof got === "object" && typeof expected === "object") {
    let count = 0;
    const keys = new Set([...Object.keys(got as object), ...Object.keys(expected as object)]);
    for (const key of keys) {
      count += diff((got as Record<string, unknown>)[key], (expected as Record<string, unknown>)[key], `${where}.${key}`, examples);
    }
    return count;
  }
  if (got === expected) return 0;
  if (examples.length < 5) examples.push(`${where} ${JSON.stringify(got)} vs ${JSON.stringify(expected)}`);
  return 1;
}

function refOf(video: IdentityVideo, g: number): [number, number] {
  const pos = video.detPos[g];
  return [pos, g - video.frameStart[pos]];
}

function chainsOf(video: IdentityVideo, tracks: Int32Array[]): number[][][] {
  return tracks.filter((t) => t.length).map((t) => Array.from(t, (g) => refOf(video, g)));
}

function pieceTable(video: IdentityVideo, res: ComboResult, K: number) {
  const pieces: Record<string, number[]> = {};
  for (const [pid, e] of res.extents) pieces[String(pid)] = [res.pieces.pidWindow[pid], res.pieces.pidTrack[pid], e.start, e.end];
  const toObject = (m: Map<number, number>): Record<string, number> => {
    const out: Record<string, number> = {};
    Array.from(m.keys()).sort((a, b) => a - b).forEach((k) => {
      out[String(k)] = m.get(k) as number;
    });
    return out;
  };
  const mask = Array.from(res.mask, (key) => [res.candIds[Math.floor(key / K)], key % K]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const z: (number | null)[] = [];
  res.candIds.forEach((_pid, c) => {
    for (let k = 0; k < K; k += 1) z.push(Number.isNaN(res.Z[c * K + k]) ? null : res.Z[c * K + k]);
  });
  return {
    pieces,
    hard: toObject(res.labeled),
    conflicts: Array.from(res.conflicts).sort((a, b) => a - b),
    candidates: res.candIds,
    mask,
    z,
    appearance: toObject(res.candAssignment),
    second_claim: res.records.map((r) => ({ chain: r.chain, number: r.number, rule: r.ruleNo, iteration: r.iteration })),
    labels: toObject(res.labels),
  };
}

function expectedZ(table: Json, K: number): (number | null)[] {
  const out: (number | null)[] = [];
  for (const pid of table.candidates) {
    const row = table.z[String(pid)];
    for (let k = 0; k < K; k += 1) out.push(row ? row[k] : null);
  }
  return out;
}

function rowLabels(video: IdentityVideo, res: ComboResult): (number | string | null)[][] {
  const out: (number | string | null)[][] = [];
  for (let g = 0; g < video.detectionCount; g += 1) {
    const pid = res.pieces.pidOfDet[g];
    const d = pid >= 0 ? res.labels.get(pid) : undefined;
    const [pos, n] = refOf(video, g);
    out.push([pos, n, d === undefined ? null : d, d === undefined ? null : (res.source.get(pid) as string)]);
  }
  return out;
}

/** Where the appearance assignment differs: objective of both under the TS weights of the last iteration. */
function ilpComparison(res: ComboResult, expectedAppearance: Record<string, number>, numbers: number[]): string {
  const last = res.problems?.[res.problems.length - 1];
  if (!last) return "no problem kept";
  const candIndex = new Map<number, number>();
  res.candIds.forEach((pid, c) => candIndex.set(pid, c));
  const selected = new Uint8Array(last.problem.weight.length);
  let missing = 0;
  for (const [pid, d] of Object.entries(expectedAppearance)) {
    const c = candIndex.get(Number(pid));
    const k = numbers.indexOf(d);
    let found = false;
    for (let v = 0; v < selected.length; v += 1) {
      if (last.varCand[v] === c && last.varNumber[v] === k) {
        selected[v] = 1;
        found = true;
      }
    }
    if (!found) missing += 1;
  }
  return `objective TS ${assignmentObjective(last.problem, last.selected)} vs expected ${assignmentObjective(last.problem, selected)}; expected feasible under TS constraints: ${assignmentFeasible(last.problem, selected)}; expected picks without a TS variable: ${missing}`;
}

function compareCombo(report: Report, name: string, video: IdentityVideo, res: ComboResult, expected: Json, K: number, numbers: number[]): void {
  const got = pieceTable(video, res, K);
  report.exact(`${name}.pieces`, got.pieces, expected.pieces);
  report.exact(`${name}.hard`, got.hard, expected.hard);
  report.exact(`${name}.conflicts`, got.conflicts, expected.conflicts);
  report.exact(`${name}.candidates`, got.candidates, expected.candidates);
  report.exact(`${name}.mask`, got.mask, expected.mask);
  report.close(`${name}.z`, got.z, expectedZ(expected, K), 1e-4);
  report.exact(`${name}.appearance`, got.appearance, expected.appearance);
  if (report.stages[report.stages.length - 1].mismatches) {
    report.stages[report.stages.length - 1].note = ilpComparison(res, expected.appearance, numbers);
  }
  report.exact(`${name}.second_claim`, got.second_claim, expected.second_claim);
  report.exact(`${name}.labels`, got.labels, expected.labels);
}

function cutsOut(result: FrozenResult) {
  return result.cuts.map((c) => ({ chain: c.chain, label: c.label, anchor_s: c.anchorS, cut_s: c.cutS, side: c.side, new_tracks: c.newTracks }));
}

/** variant1's per-chain windows / runs / cuts; discrete parts exact, window z within 1e-4. */
function compareCutCheck(report: Report, name: string, result: FrozenResult, expected: Json): void {
  const discrete: Record<string, unknown> = {};
  const expectedDiscrete: Record<string, unknown> = {};
  const z: (number | null)[] = [];
  const zExpected: (number | null)[] = [];
  for (const check of result.cutChecked) {
    discrete[String(check.chain)] = {
      anchor: [check.anchorS, check.label],
      windows: check.windows.map((w) => [w.start, w.end]),
      runs: check.runs.map(([i, j]) => [check.windows[i].start, check.windows[j].end]),
      cuts: check.cuts,
    };
    for (const w of check.windows) z.push(w.zAnchor, w.zOther);
  }
  for (const [chain, x] of Object.entries(expected as Record<string, Json>)) {
    expectedDiscrete[chain] = { anchor: x.anchor, windows: x.windows.map((w: Json) => [w[0], w[1]]), runs: x.runs, cuts: x.cuts };
  }
  // same chain order (ascending chain id) on both sides
  for (const check of result.cutChecked) {
    const x = (expected as Record<string, Json>)[String(check.chain)];
    if (x) for (const w of x.windows) zExpected.push(w[2], w[3]);
  }
  report.exact(`${name}.windows_runs_cuts`, discrete, expectedDiscrete);
  report.close(`${name}.window_z`, z, zExpected, 1e-4);
}

function runAsset(loaded: Loaded, cut?: CutParams): { video: IdentityVideo; result: FrozenResult; prepareMs: number; runMs: number; times: number[] } {
  const { fixture, frames } = loaded;
  const t0 = performance.now();
  const video = prepareIdentityVideo(frames, { width: fixture.image_size[0], height: fixture.image_size[1] }, { hz: fixture.hz });
  const times = selectAnchorTimes(video, fixture.K, fixture.candidates);
  const t1 = performance.now();
  const result = runFrozen(video, fixture.K, fixture.clicks, { keepProblems: true, cut });
  const t2 = performance.now();
  return { video, result, prepareMs: t1 - t0, runMs: t2 - t1, times };
}

function ilpSummary(result: FrozenResult): string {
  const runs = result.final === result.base ? [result.base] : [result.base, result.final];
  return runs
    .map((run) => run.ilp.map((s) => `vars ${s.variables} chains ${s.constraintChains} comps ${s.components} largest ${s.largestComponent} nodes ${s.nodes} fallback ${s.fallback}`).join(" | "))
    .join(" || ");
}

for (const asset of ASSETS) {
  test(`identity port parity: ${asset}`, (t) => {
    const loaded = loadFixture(asset);
    if (!loaded) {
      t.skip(`fixture ${asset} not found in ${fixtureDir()} (local-only; run tools/research/identity-port/dump_reference.py)`);
      return;
    }
    const { fixture } = loaded;
    const expected = fixture.expected;
    const K: number = fixture.K;
    const { video, result, prepareMs, runMs, times } = runAsset(loaded);
    const report = new Report();

    // the locked parameters in the fixture are the ones compiled into the port
    const P = video.params;
    assert.deepEqual(
      [P.minScore, P.nmsIou, P.overlapIou, P.cleanMinScore, P.linkIou, P.linkIouOverlapped, P.linkMarginIou, P.stitchGap, P.stitchWindow,
        P.stitchSamples, P.motionOnlyGap, P.linkMin, P.minSamples, P.galleryMax, P.sampleMax, P.topq, P.selfTrainMargin, P.selfTrainMinSamples,
        P.iterations, P.tau, P.linkMargin],
      [fixture.P.min_score, fixture.P.nms_iou, fixture.P.overlap_iou, fixture.P.clean_min_score, fixture.P.link_iou, fixture.P.link_iou_overlapped,
        fixture.P.link_margin_iou, fixture.P.stitch_gap, fixture.P.stitch_window, fixture.P.stitch_samples, fixture.P.motion_only_gap,
        fixture.P.link_min, fixture.P.min_samples, fixture.P.gallery_max, fixture.P.sample_max, fixture.P.topq, fixture.P.self_train_margin,
        fixture.P.self_train_min_samples, fixture.P.iterations, fixture.grid.tau, fixture.grid.link_margin],
    );
    assert.equal(fixture.grid.mode, "colour");
    assert.equal(fixture.grid.assign_margin, null);
    assert.deepEqual(fixture.reclaim, { gap_t: 1.0, gap_d: 0.75, exclusion: true, min_len: 3.0, overlap_max: 0.5, ambiguity_s: 0.5, residual: 0.3 });

    const prepared: (number | boolean)[][][] = [];
    for (let pos = 0; pos < video.frameCount; pos += 1) {
      const row: (number | boolean)[][] = [];
      for (let g = video.frameStart[pos]; g < video.frameStart[pos + 1]; g += 1) {
        row.push([video.detRawIndex[g], video.overlapped[g] === 1, video.clean[g] === 1]);
      }
      prepared.push(row);
    }
    report.exact("prepared", prepared, expected.prepared);
    report.exact("tracklets", chainsOf(video, video.tracklets), expected.tracklets);
    report.close("calibration", [video.calibration.pos, video.calibration.neg], expected.calibration.colour, 1e-6);
    report.exact(
      "calibration_counts",
      { positive: video.calibration.positive, negative: video.calibration.negative, source: video.calibration.source },
      expected.calibration_counts.colour,
    );
    report.close("median_height", [video.medianHeight], [expected.median_height], 1e-9);
    report.exact("anchor_times", times, expected.anchor_times);
    report.exact("anchor_frame_times", result.anchors.map((a) => a.time), expected.anchor_frame_times);
    report.exact(
      "anchor_labels",
      result.anchors.map((a) => Object.fromEntries(a.labels.map(([det, d]) => [String(video.trackletOf[det]), d]))),
      expected.anchor_labels,
    );
    report.exact(
      "selections",
      result.selections.map((s) => ({
        dancer_id: s.dancer,
        frame_index: video.frameIndex[video.detPos[s.det]],
        pts: video.pts[video.detPos[s.det]],
        bbox: Array.from(video.bbox.subarray(s.det * 4, s.det * 4 + 4)),
      })),
      expected.selections,
    );
    report.exact(
      "seeded",
      { chains: result.chainSet.tracks.length, seeded_tracklets: result.seeds.size, missing_dancers: result.missingDancers, selections: result.selections.length },
      expected.seeded,
    );
    report.exact("chains", chainsOf(video, result.chainSet.tracks), expected.chains);
    const numbers = result.numbers;
    compareCombo(report, "base", video, result.base, expected.base, K, numbers);
    report.exact("cuts", cutsOut(result), expected.cuts);
    report.exact("cut_check_skipped", result.cutSkipped, expected.cut_check_skipped);
    if (expected.cut_check) compareCutCheck(report, "cut_check", result, expected.cut_check);
    else report.stages.push({ stage: "cut_check", mismatches: 0, examples: [], note: "not in fixture (re-run dump_reference.py)" });
    report.exact("final_chains", chainsOf(video, result.finalSet.tracks), expected.final_chains);
    compareCombo(report, "final", video, result.final, expected.final, K, numbers);
    report.exact("row_labels", rowLabels(video, result.final), expected.row_labels);

    // public API view of the same run
    const api = toIdentityResult(video, result);
    const apiRows = api.labels.map((l) => [l.pos, l.det, l.dancer, l.source]);
    const expectedApi = (expected.row_labels as Json[]).filter((r) => r[2] !== null).map((r) => [r[0], expected.prepared[r[0]][r[1]][0], r[2], r[3]]);
    report.exact("api.labels", apiRows, expectedApi);

    // precheck (calib.py S, calib2.py C / U / X, colour mode)
    if (expected.precheck) {
      const pre = identityPrecheck(video, K, fixture.clicks);
      const e = expected.precheck;
      report.exact("precheck.pairs", pre.comparablePairs, e.pairs);
      report.exact("precheck.S_null", pre.S === null, e.S === null);
      report.close("precheck.S_C_U_X", [pre.S, pre.C, pre.U, pre.X], [e.S, e.C ?? 0, e.U ?? 0, e.X ?? 0], 1e-4);
      t.diagnostic(`${asset}: precheck TS S ${pre.S} pairs ${pre.comparablePairs} C ${pre.C} U ${pre.U} X ${pre.X}`);
      t.diagnostic(`${asset}: precheck PY S ${e.S} pairs ${e.pairs} C ${e.C} U ${e.U} X ${e.X}`);
    } else {
      report.stages.push({ stage: "precheck", mismatches: 0, examples: [], note: "not in fixture (re-run dump_reference.py)" });
    }

    t.diagnostic(`${asset}: K ${K}, frames ${video.frameCount}, detections ${video.detectionCount}, tracklets ${video.tracklets.length}, chains ${result.chainSet.tracks.length}, candidates ${result.final.candIds.length}`);
    t.diagnostic(`${asset}: node wall time prepare+anchors ${prepareMs.toFixed(0)} ms, identity ${runMs.toFixed(0)} ms`);
    t.diagnostic(`${asset}: ILP ${ilpSummary(result)}`);
    for (const line of report.summary().split("\n")) t.diagnostic(`${asset}: ${line}`);
    assert.deepEqual(report.failed().map((s) => `${s.stage}: ${s.mismatches} ${s.examples.join(" ; ")} ${s.note || ""}`), []);
  });
}

for (const asset of ASSETS) {
  // The frozen thresholds trigger no cut on these videos; the fixture also carries a run with
  // loosened trigger thresholds so that cut -> rerun is compared against Python as well.
  test(`identity port parity, forced consistency cuts: ${asset}`, (t) => {
    const loaded = loadFixture(asset);
    if (!loaded) {
      t.skip(`fixture ${asset} not found in ${fixtureDir()}`);
      return;
    }
    const forced = loaded.fixture.expected.forced_cut;
    if (!forced) {
      t.skip(`fixture ${asset} has no forced_cut block (re-run tools/research/identity-port/dump_reference.py)`);
      return;
    }
    const K: number = loaded.fixture.K;
    const cut: CutParams = { ...CUT_DEFAULTS, zaMax: forced.params.za_max, zoMin: forced.params.zo_min, minWindows: forced.params.min_windows };
    const { video, result } = runAsset(loaded, cut);
    const report = new Report();
    report.exact("cuts", cutsOut(result), forced.cuts);
    report.exact("cut_check_skipped", result.cutSkipped, forced.cut_check_skipped);
    compareCutCheck(report, "cut_check", result, forced.cut_check);
    report.exact("final_chains", chainsOf(video, result.finalSet.tracks), forced.final_chains);
    compareCombo(report, "final", video, result.final, forced.final, K, result.numbers);
    report.exact("row_labels", rowLabels(video, result.final), forced.row_labels);
    t.diagnostic(`${asset}: forced cuts ${result.cuts.length} (${result.cuts.map((c) => `${c.chain}@${c.cutS}${c.side[0]}`).join(", ")}), chains checked ${result.cutChecked.length}, skipped ${result.cutSkipped.length}`);
    t.diagnostic(`${asset}: ILP ${ilpSummary(result)}`);
    for (const line of report.summary().split("\n")) t.diagnostic(`${asset}: ${line}`);
    assert.deepEqual(report.failed().map((s) => `${s.stage}: ${s.mismatches} ${s.examples.join(" ; ")} ${s.note || ""}`), []);
  });
}

test("identity port: uint16-quantised histograms (report only)", (t) => {
  let ran = 0;
  for (const asset of ASSETS) {
    const float = loadFixture(asset);
    const quantised = loadFixture(asset, true);
    if (!float || !quantised) continue;
    ran += 1;
    const a = runAsset(float);
    const b = runAsset(quantised);
    const rowsA = rowLabels(a.video, a.result.final);
    const rowsB = rowLabels(b.video, b.result.final);
    let different = rowsA.length === rowsB.length ? 0 : Math.abs(rowsA.length - rowsB.length);
    for (let i = 0; i < Math.min(rowsA.length, rowsB.length); i += 1) {
      if (rowsA[i][2] !== rowsB[i][2] || rowsA[i][3] !== rowsB[i][3]) different += 1;
    }
    t.diagnostic(
      `${asset}: uint16 histograms change ${different} of ${rowsA.length} row labels; calibration ${b.video.calibration.pos.toFixed(6)}/${b.video.calibration.neg.toFixed(6)} vs ${a.video.calibration.pos.toFixed(6)}/${a.video.calibration.neg.toFixed(6)}; chains ${b.result.chainSet.tracks.length} vs ${a.result.chainSet.tracks.length}`,
    );
  }
  if (!ran) t.skip(`no fixtures in ${fixtureDir()}`);
});

// ---- 2026-11-14：分步的异步版本（让出线程给界面）与同步版本结果相同，且可中途取消 ----
test("the stepped async run gives the same labels as the synchronous run and stops when no longer current", async () => {
  const { video } = syntheticVideo();
  const clicks: AnchorClicks[] = [{ pts: 0, points: [{ dancer: 2, x: 0.15, y: 0.5 }, { dancer: 1, x: 0.55, y: 0.5 }] }];
  const sync = runIdentity(video, 2, clicks);
  let pauses = 0;
  const stepped = await runIdentityAsync(video, 2, clicks, { pause: async () => { pauses += 1; } });
  assert.deepEqual(stepped?.labels, sync.labels);
  assert.ok(pauses >= 5, `only ${pauses} pauses`);
  let seen = 0;
  const cancelled = await runIdentityAsync(video, 2, clicks, { pause: async () => { seen += 1; }, isCurrent: () => seen < 2 });
  assert.equal(cancelled, null);
  assert.equal(seen, 2, "it stops at the first pause after being cancelled");
});

test("stepped run on a real-sized fixture: same result, and how long the thread is held between pauses (report only)", async (t) => {
  const loaded = loadFixture("studio-10");
  if (!loaded) { t.skip("fixture studio-10 not found (local-only)"); return; }
  const { fixture, frames } = loaded;
  const video = prepareIdentityVideo(frames, { width: fixture.image_size[0], height: fixture.image_size[1] }, { hz: fixture.hz });
  const sync = runIdentity(video, fixture.K, fixture.clicks);
  const gaps: number[] = [];
  let last = performance.now();
  const stepped = await runIdentityAsync(video, fixture.K, fixture.clicks, { pause: async () => {
    gaps.push(performance.now() - last);
    await new Promise((resolve) => setTimeout(resolve, 0));
    last = performance.now();
  } });
  gaps.push(performance.now() - last);
  assert.deepEqual(stepped?.labels, sync.labels);
  t.diagnostic(`pauses ${gaps.length - 1}; longest stretch without a pause ${Math.max(...gaps).toFixed(0)} ms of ${gaps.reduce((a, b) => a + b, 0).toFixed(0)} ms total: ${gaps.map((g) => g.toFixed(0)).join(" ")}`);
});

// ---- 2026-11-30：第 1 步改动阶段（主模型 + 颜色纠错合并）不再要求逐位一致，改为开发集指标门禁 ----
test("identity step-1 app merge (main + colour error correction) keeps dev-set quality above baseline", (t) => {
  const loaded08 = loadFixture("studio-08");
  const loaded10 = loadFixture("studio-10");
  if (!loaded08 || !loaded10) {
    t.skip(`fixtures not found in ${fixtureDir()} (local-only)`);
    return;
  }
  // 2026-11-30 修串号第 1 步（跟踪器封锁有歧义的框）以后，studio-10 上主模型原来被颜色纠正的 4 处
  // 在跟踪阶段就断开了，颜色没有可纠的（覆盖率不变 0.893，开发集重放 studio-10 错 0）。所以只要求 studio-08 仍有纠错。
  for (const [name, loaded, minCoverage, needCorrections] of [
    ["studio-08", loaded08, 0.80, true],
    ["studio-10", loaded10, 0.88, false],
  ] as const) {
    const { fixture, frames } = loaded;
    const size = { width: fixture.image_size[0], height: fixture.image_size[1] };
    const mainVideo = prepareIdentityVideo(frames, size, { hz: fixture.hz, colourCues: false, tracking: "auto" });
    const colourVideo = prepareIdentityVideo(frames, size, { hz: fixture.hz });
    const mainOnly = runIdentity(mainVideo, fixture.K, fixture.clicks);
    const res = runIdentity(mainVideo, fixture.K, fixture.clicks, { colourFallback: colourVideo });
    // 验证颜色纠错合并绝不新增任何“同帧一号多框”违规（主模型因 SLACK=0.5s 原本存在的边界重叠另计）
    const dupCount = (labs: Array<{ pos: number; dancer: number }>) => {
      const seen = new Map<number, Set<number>>();
      let dups = 0;
      for (const label of labs) {
        let set = seen.get(label.pos);
        if (!set) seen.set(label.pos, (set = new Set()));
        if (set.has(label.dancer)) dups += 1;
        set.add(label.dancer);
      }
      return dups;
    };
    assert.ok(dupCount(res.labels) <= dupCount(mainOnly.labels), `${name} colour merge introduced duplicate dancer in a frame`);
    const coverage = res.labels.length / (fixture.K * mainVideo.frameCount);
    assert.ok(coverage >= minCoverage, `${name} coverage ${coverage.toFixed(3)} < ${minCoverage}`);
    if (needCorrections) assert.ok((res.stats.colourCorrections ?? 0) > 0, `${name} expected colour corrections > 0`);
    t.diagnostic(`${name}: coverage=${(coverage * 100).toFixed(1)}%, corrections=${res.stats.colourCorrections}, cuts=${res.stats.colourCutSegments}`);
  }
});
