/**
 * 归因诊断脚本：逐卡追踪主模型(tracklet/stitch/secondClaim)、颜色兜底(mergeColourFallback)、
 * 排除法补号(fillUnlabelledByElimination) 各自给每个舞者赋了什么号，定位对调根因。
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.join(__dirname, ".build", "src");

const { normalizeVideoDetectionResponse } = require(path.join(BUILD, "native", "videoDetection.js"));
const { prepareIdentityVideo, runIdentity, identityPrecheck, mergeColourFallback, toIdentityResult } = require(path.join(BUILD, "cv", "identity", "index.js"));
const { runFrozen } = require(path.join(BUILD, "cv", "identity", "pipeline.js"));
const { makeSamples, zScore } = require(path.join(BUILD, "cv", "identity", "appearance.js"));
const { mergeSamples } = require(path.join(BUILD, "cv", "identity", "combo.js"));
const { buildIdentityPoseFrames, fillUnlabelledByElimination, GUESSED_IDENTITY_CONFIDENCE, toIdentityFrames } = require(path.join(BUILD, "cv", "identityFrames.js"));
const { buildAnchoredAnalysisRun } = require(path.join(BUILD, "cv", "identityAnalysis.js"));
const { deriveIdentityPrecheckTier } = require(path.join(BUILD, "cv", "precheckVerdict.js"));
const { withMergeEvents } = require(path.join(BUILD, "cv", "runCorrections.js"));

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));
}

function diagnoseVideo(videoId, detPath, fixPath, focusCards) {
  console.log(`\n==================== ${videoId} ====================`);
  const det = normalizeVideoDetectionResponse(readJson(detPath), "coreml");
  const fix = readJson(fixPath);
  const K = fix.K;
  const clicks = fix.clicks;
  const idFrames = toIdentityFrames(det);

  const mainVideo = prepareIdentityVideo(idFrames, det.imageSize, { hz: det.detectionFps, colourCues: false, tracking: "auto" });
  const colVideo = prepareIdentityVideo(idFrames, det.imageSize, { hz: det.detectionFps });

  const precheck = identityPrecheck(colVideo, K, clicks);
  const verdict = deriveIdentityPrecheckTier(K, precheck, { colourCues: true });

  const mainFrozen = runFrozen(mainVideo, K, clicks);
  const mainRes = toIdentityResult(mainVideo, mainFrozen, true);

  const colFrozen = runFrozen(colVideo, K, clicks);
  const colRes = toIdentityResult(colVideo, colFrozen, true);

  const merged = mergeColourFallback(mainRes, colVideo, colFrozen);
  const fullRes = { ...mainRes, labels: merged.labels };

  const anchorTimes = fullRes.anchorFrameTimes.length === clicks.length ? fullRes.anchorFrameTimes : clicks.map((c) => c.pts);
  const analysis = withMergeEvents(
    buildAnchoredAnalysisRun({
      detection: det,
      inputUri: detPath,
      expectedPeople: K,
      labels: fullRes.labels,
      anchorTimes,
      usableClicks: fullRes.usableClicks,
      consistencyCuts: fullRes.cuts,
      precheck,
      tier: verdict.tier,
      colourCues: true,
      tracking: "auto",
      targetPoints: [],
      calibration: null,
      clicks,
    }),
    fullRes.mergeEvents,
  );

  // Also get pre-elimination frames
  const preElimFrames = buildIdentityPoseFrames(det, fullRes.labels, K, 10);
  const postElimFrames = fillUnlabelledByElimination(preElimFrames, K, 10);

  console.log(`K=${K}, duration=${det.durationSeconds.toFixed(1)}s, S=${precheck.S?.toFixed(3)}, calSource=${colVideo.calibration.source}`);
  console.log(`anchors (${anchorTimes.length}): ${anchorTimes.map((t) => t.toFixed(1)).join(", ")}`);
  console.log(`main stats: hard=${mainRes.stats.labelledHard} rule1=${mainRes.stats.labelledRule1} rule2=${mainRes.stats.labelledRule2} rule3=${mainRes.stats.labelledRule3} cuts=${mainRes.cuts} passes=${mainRes.stats.passes} mergeEvents=${(mainRes.mergeEvents || []).length} conflicts=${(mainRes.conflictEvents || []).length}`);
  console.log(`mergeColourFallback: added=${merged.added} corrected=${merged.corrected} cutMainSegments=${merged.cutMainSegments} accepted=${merged.acceptedPieces} rejected=${merged.rejectedPieces}`);

  // Build label lookup maps by (pos, det)
  const key = (pos, d) => `${pos}:${d}`;
  const mainLabelMap = new Map(mainRes.labels.map((l) => [key(l.pos, l.det), l]));
  const colLabelMap = new Map(colRes.labels.map((l) => [key(l.pos, l.det), l]));
  const mergedLabelMap = new Map(merged.labels.map((l) => [key(l.pos, l.det), l]));

  // Build colour piece metadata & gallery z-scores
  const colGalleries = new Map();
  for (const [dancer, lists] of colFrozen.final.seeds) {
    if (lists.length > 0) colGalleries.set(dancer, mergeSamples(colVideo, lists));
  }
  const colDetG = new Map();
  for (let g = 0; g < colVideo.detectionCount; g += 1) {
    colDetG.set(key(colVideo.detPos[g], colVideo.detRawIndex[g]), g);
  }
  const mainDetG = new Map();
  for (let g = 0; g < mainVideo.detectionCount; g += 1) {
    mainDetG.set(key(mainVideo.detPos[g], mainVideo.detRawIndex[g]), g);
  }

  // Helper to trace main tracklet/chain at (pos, det)
  const mainInfoAt = (pos, detIdx) => {
    const g = mainDetG.get(key(pos, detIdx));
    if (g === undefined) return "not-in-mainVideo";
    const tl = mainFrozen.trackletOf[g];
    const chain = mainFrozen.finalSet.trackOf[g];
    const pid = mainFrozen.final.pieces.pidOfDet[g];
    const src = pid >= 0 ? mainFrozen.final.source.get(pid) : "none";
    const lbl = mainLabelMap.get(key(pos, detIdx));
    // Find anchors on this tracklet and on this chain
    const tlRefs = tl >= 0 ? mainFrozen.tracklets[tl] : [];
    const tlT0 = tlRefs.length ? mainVideo.pts[mainVideo.detPos[tlRefs[0]]] : NaN;
    const tlT1 = tlRefs.length ? mainVideo.pts[mainVideo.detPos[tlRefs[tlRefs.length - 1]]] : NaN;
    const tlAnchors = [];
    for (const a of mainFrozen.anchors) {
      for (const [ag, ad] of a.labels) {
        if (mainFrozen.trackletOf[ag] === tl) tlAnchors.push(`d${ad}@${a.time.toFixed(1)}s`);
      }
    }
    const chAnchors = [];
    for (const a of mainFrozen.anchors) {
      for (const [ag, ad] of a.labels) {
        if (mainFrozen.finalSet.trackOf[ag] === chain) chAnchors.push(`d${ad}@${a.time.toFixed(1)}s`);
      }
    }
    const ext = pid >= 0 ? mainFrozen.final.extents.get(pid) : null;
    const extStr = ext ? `[${Number(ext.start ?? ext[0]).toFixed(1)}-${Number(ext.end ?? ext[1]).toFixed(1)}]` : "";
    return `main=d${lbl?.dancer ?? "-"} (src=${src}${lbl?.mergeTime !== undefined ? `,merge@${lbl.mergeTime.toFixed(1)}` : ""}) tl=${tl}[${tlT0.toFixed(1)}-${tlT1.toFixed(1)}] tlAnc=[${tlAnchors.join(",")}] ch=${chain} chAnc=[${chAnchors.join(",")}] pid=${pid}${extStr}`;
  };

  const colInfoAt = (pos, detIdx) => {
    const g = colDetG.get(key(pos, detIdx));
    if (g === undefined) return "not-in-colVideo";
    const pid = colFrozen.final.pieces.pidOfDet[g];
    const src = pid >= 0 ? colFrozen.final.source.get(pid) : "none";
    const lbl = colLabelMap.get(key(pos, detIdx));
    const ext = pid >= 0 ? colFrozen.final.extents.get(pid) : null;
    const extStr = ext ? `[${Number(ext.start ?? ext[0]).toFixed(1)}-${Number(ext.end ?? ext[1]).toFixed(1)}]` : "";
    // Compute z scores of this piece's detections against all galleries
    let zStr = "";
    if (pid >= 0) {
      const gs = [];
      for (let i = 0; i < colVideo.detectionCount; i += 1) if (colFrozen.final.pieces.pidOfDet[i] === pid) gs.push(i);
      const samples = makeSamples(colVideo, gs, colVideo.params.sampleMax);
      const zs = [];
      for (let d = 1; d <= K; d += 1) {
        const gal = colGalleries.get(d);
        const z = gal && samples.length > 0 ? zScore(colVideo, samples, gal) : null;
        zs.push(`d${d}:${z === null ? "null" : z.toFixed(2)}`);
      }
      zStr = ` nSamp=${samples.length} z=[${zs.join(" ")}]`;
    }
    return `col=d${lbl?.dancer ?? "-"} (src=${src} pid=${pid}${extStr}${zStr})`;
  };

  console.log(`\nFormations (${analysis.formations.length}):`);
  analysis.segments.forEach((seg, idx) => {
    const cardNo = idx + 1;
    const f = analysis.formations[idx];
    const leftToRight = [...f.rawDancers].sort((a, b) => a.x - b.x).map((d) => d.id).join(",");
    const marker = focusCards.includes(cardNo) ? " <<<" : "";
    console.log(`  #${cardNo} [${seg.startTime.toFixed(1)}-${seg.endTime.toFixed(1)}] rep=${seg.representativeTime.toFixed(1)} ${f.name} rawLR=[${leftToRight}] rev=${f.needsReview}${marker}`);
  });

  for (const cardNo of focusCards) {
    const seg = analysis.segments[cardNo - 1];
    const f = analysis.formations[cardNo - 1];
    if (!seg || !f) continue;
    const rep = seg.representativeTime;
    // Find nearest frame pos in det
    let bestPos = 0;
    let bestDt = Infinity;
    for (let i = 0; i < det.frames.length; i += 1) {
      const d = Math.abs(det.frames[i].timestamp - rep);
      if (d < bestDt) { bestDt = d; bestPos = i; }
    }
    const frame = det.frames[bestPos];
    const preFrame = preElimFrames.find((fr) => Math.abs(fr.timestamp - frame.timestamp) < 0.06);
    const postFrame = postElimFrames.find((fr) => Math.abs(fr.timestamp - frame.timestamp) < 0.06);

    console.log(`\n--- Card #${cardNo} [${seg.startTime.toFixed(1)}-${seg.endTime.toFixed(1)}] rep=${rep.toFixed(1)} (pos=${bestPos}, t=${frame.timestamp.toFixed(2)}) ${f.name} ---`);
    console.log(`  reviewReasons=${JSON.stringify(f.reviewReasons ?? [])}`);
    console.log(`  rawDancers (L->R): ${[...f.rawDancers].sort((a, b) => a.x - b.x).map((d) => `d${d.id}(x=${d.x.toFixed(1)},y=${d.y.toFixed(1)},st=${d.trackingState})`).join(" | ")}`);

    // Sort detections left-to-right by center x
    const detsWithIdx = frame.detections.map((d, detIdx) => ({ detIdx, d, cx: (d.bbox.x1 + d.bbox.x2) / 2 }))
      .sort((a, b) => a.cx - b.cx);

    for (const { detIdx, d, cx } of detsWithIdx) {
      const mergedLbl = mergedLabelMap.get(key(bestPos, detIdx));
      // Check post-elim assignment matching this bbox
      const matchPost = postFrame?.persons.find((p) => Math.abs(p.bbox.x1 - d.bbox.x1) < 1 && Math.abs(p.bbox.y1 - d.bbox.y1) < 1);
      const matchPre = preFrame?.persons.find((p) => Math.abs(p.bbox.x1 - d.bbox.x1) < 1 && Math.abs(p.bbox.y1 - d.bbox.y1) < 1);
      const elimFilled = matchPost && !matchPre && matchPost.identityConfidence <= GUESSED_IDENTITY_CONFIDENCE + 1e-6;
      console.log(`  box det=${detIdx} cx=${cx.toFixed(0)} sc=${d.score.toFixed(2)}:`);
      console.log(`    ${mainInfoAt(bestPos, detIdx)}`);
      console.log(`    ${colInfoAt(bestPos, detIdx)}`);
      console.log(`    merged=d${mergedLbl?.dancer ?? "-"}(${mergedLbl?.source ?? "-"}) | preElim=d${matchPre?.targetDancerId ?? "-"}(conf=${matchPre?.identityConfidence ?? "-"}) | postElim=d${matchPost?.targetDancerId ?? "-"}(conf=${matchPost?.identityConfidence ?? "-"}${elimFilled ? ", ELIM_FILLED!" : ""})`);
    }
  }
}

diagnoseVideo(
  "aespa-nextlevel",
  "D:\\karpose-data\\eval\\fq-unseen\\videos\\aespa-nextlevel.json",
  "D:\\karpose-data\\eval\\fq-unseen\\naming\\aespa-nextlevel\\fixture.json",
  [1, 3, 6, 11, 12, 13, 14, 26, 27],
);

diagnoseVideo(
  "xg-tippytoes",
  "D:\\karpose-data\\eval\\fq-unseen\\videos\\xg-tippytoes.json",
  "D:\\karpose-data\\eval\\fq-unseen\\naming\\xg-tippytoes\\fixture.json",
  [2, 3],
);
