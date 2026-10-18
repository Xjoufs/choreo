import fs from 'node:fs';
import { URL } from 'node:url';

type Row = Record<string, any>;
const torsoIndices = [5, 6, 11, 12];
const allAnchorIndices = [...torsoIndices, 15, 16];
const key = (member: Row) => `${member.frameIndex}:${member.detectionIndex}`;
const roleKey = (role: any) => JSON.stringify(role);
const increment = (histogram: Row, value: string) => { histogram[value] = (histogram[value] ?? 0) + 1; };

function normalized(vector: any, dimensions: number): number[] | null {
  if (!Array.isArray(vector) || vector.length !== dimensions || !vector.every(Number.isFinite)) return null;
  const length = Math.sqrt(vector.reduce((sum: number, value: number) => sum + value * value, 0));
  return length > 0 ? vector.map((value: number) => value / length) : null;
}
function cosine(left: number[], right: number[]) {
  return Math.max(-1, Math.min(1, left.reduce((sum, value, index) => sum + value * right[index], 0)));
}
function point(detection: Row, index: number, minimum: number) {
  return detection.keypoints.find((p: Row) => p.index === index && p.score >= minimum && Number.isFinite(p.x) && Number.isFinite(p.y));
}
function clean(detection: Row) {
  return detection.quality?.usable === true && detection.quality?.mixed === false && detection.quality.reasons.length === 0;
}
function observe(detection: Row, frame: Row, config: Row): Row {
  const box = detection.bbox;
  if (!(detection.detectionIndex >= 0 && [box.x1, box.y1, box.x2, box.y2].every(Number.isFinite) && box.x2 > box.x1 && box.y2 > box.y1)) {
    throw new Error('Valid explicit detector observations required');
  }
  const torso = torsoIndices.map(index => point(detection, index, config.keypointConfidence)).filter(Boolean);
  const ankles = [15, 16].map(index => point(detection, index, config.keypointConfidence)).filter(Boolean);
  const vector = normalized(detection.embedding, config.embeddingDimensions);
  const reasons = [...(detection.quality?.reasons ?? [])];
  if (!vector) reasons.push('missing-or-invalid-embedding');
  if (!(detection.confidence >= config.detectionConfidence)) reasons.push('low-detection-confidence');
  if (detection.quality?.usable !== true || detection.quality?.mixed === true) reasons.push('unclean-crop');
  if (torso.length < config.torsoPoints) reasons.push('missing-trusted-torso');
  if (!ankles.length) reasons.push('missing-trusted-ankle');
  const orderedPoint = (p: Row) => ({ index: p.index, x: p.x, y: p.y, score: p.score, ...(p.name == null ? {} : { name: p.name }) });
  return { id: `${frame.frameIndex}:${detection.detectionIndex}`, frameIndex: frame.frameIndex,
    timestamp: frame.timestamp, detectionIndex: detection.detectionIndex, sourceIndices: [detection.detectionIndex],
    detection, vector, box, height: box.y2 - box.y1, usable: reasons.length === 0,
    reasons: [...new Set(reasons)].sort(),
    orderKey: JSON.stringify([box.x1, box.y1, box.x2, box.y2, torso.map(orderedPoint), ankles.map(orderedPoint), vector]) };
}
function deduplicate(nodes: Row[], config: Row) {
  const samePose = (left: Row, right: Row) => {
    const a = left.box, b = right.box;
    const intersection = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) * Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    if (!(intersection / ((a.x2 - a.x1) * left.height + (b.x2 - b.x1) * right.height - intersection) > config.dedupeIoU)) return false;
    return allAnchorIndices.every(index => {
      const p = point(left.detection, index, config.keypointConfidence), q = point(right.detection, index, config.keypointConfidence);
      return p && q && Math.hypot(p.x - q.x, p.y - q.y) < Math.min(left.height, right.height) * config.dedupeAnchorMotion;
    });
  };
  const ordered = nodes.slice().sort((a, b) => Number(b.usable) - Number(a.usable) || b.detection.confidence - a.detection.confidence ||
    (a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0));
  const kept: Row[] = [];
  for (const node of ordered) {
    const duplicate = kept.find(other => samePose(other, node));
    if (duplicate) duplicate.sourceIndices.push(node.detectionIndex);
    else kept.push({ ...node, sourceIndices: [...node.sourceIndices] });
  }
  return kept.sort((a, b) => a.orderKey < b.orderKey ? -1 : a.orderKey > b.orderKey ? 1 : 0);
}
function simulatedPoseEdges(frames: Row[], nodes: Row[][], config: Row, removeAnkleReason: boolean) {
  const raw = (frame: Row) => frame.detections.flatMap((d: Row) => {
    const anchors = torsoIndices.map(index => d.keypoints.filter((p: Row) => p.index === index));
    if (!(d.confidence >= config.detectionConfidence) || anchors.some(points => points.length !== 1 ||
      !(points[0].score >= config.poseConfidence) || !Number.isFinite(points[0].x) || !Number.isFinite(points[0].y))) return [];
    return [{ detection: d, anchors: anchors.map(points => points[0]), height: d.bbox.y2 - d.bbox.y1 }];
  });
  const edges: Row[] = [];
  for (let index = 1; index < frames.length; index++) {
    const a = frames[index - 1], b = frames[index], gap = b.timestamp - a.timestamp;
    if (!(gap > 0 && gap <= config.maxGapSeconds + config.epsilon && b.sourcePTS > a.sourcePTS)) continue;
    const pairs: Row[] = [];
    for (const from of raw(a)) for (const to of raw(b)) {
      const displacement = Math.max(...from.anchors.map((p: Row, i: number) => Math.hypot(p.x - to.anchors[i].x, p.y - to.anchors[i].y) / Math.max(from.height, to.height)));
      const scale = Math.abs(Math.log(to.height / from.height));
      if (displacement <= config.maxAnchorMotion + config.epsilon && scale <= config.maxLogHeight + config.epsilon) pairs.push({ from, to });
    }
    for (const pair of pairs) {
      if (pairs.filter(p => p.from.detection.detectionIndex === pair.from.detection.detectionIndex).length !== 1 ||
        pairs.filter(p => p.to.detection.detectionIndex === pair.to.detection.detectionIndex).length !== 1) continue;
      const from = nodes[index - 1].find(n => n.sourceIndices.includes(pair.from.detection.detectionIndex))!;
      const to = nodes[index].find(n => n.sourceIndices.includes(pair.to.detection.detectionIndex))!;
      const eligible = (n: Row) => n.usable || (removeAnkleReason && n.reasons.length === 1 && n.reasons[0] === 'missing-trusted-ankle');
      if (eligible(from) && eligible(to) && clean(pair.from.detection) && clean(pair.to.detection)) {
        edges.push({ from: from.id, to: to.id, fromFrameIndex: a.frameIndex, toFrameIndex: b.frameIndex, gapSeconds: gap,
          proofKind: 'unique-trusted-pose-transport' });
      }
    }
  }
  return edges;
}
function distribution(values: number[]) {
  const sorted = values.slice().sort((a, b) => a - b);
  const quantile = (p: number) => {
    if (!sorted.length) return null;
    const index = p * (sorted.length - 1), lower = Math.floor(index);
    return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
  };
  return { count: values.length, minimum: sorted[0] ?? null, p10: quantile(.1), median: quantile(.5), p90: quantile(.9),
    maximum: sorted.at(-1) ?? null, mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null };
}

export function analyzeGraph(input: Row, output: Row | null = null, roots: Row | null = null,
  config: Row = JSON.parse(fs.readFileSync(new URL('./funnel.config.json', import.meta.url), 'utf8'))): Row {
  const settings = config.graph;
  const rawNodes = input.frames.map((frame: Row) => frame.detections.map((d: Row) => observe(d, frame, settings)));
  const frameNodes = rawNodes.map((nodes: Row[]) => deduplicate(nodes, settings));
  const nodes: Row[] = frameNodes.flat();
  const reasonHistogram: Row = {};
  for (const node of nodes) for (const reason of node.reasons) increment(reasonHistogram, reason);
  const edges: Row[] = output?.trustedEdges ?? [];
  const components: Row[] = output?.tracklets ?? [];
  const incoming = new Map<string, Row[]>(), outgoing = new Map<string, Row[]>();
  for (const edge of edges) {
    incoming.set(edge.to, [...(incoming.get(edge.to) ?? []), edge]);
    outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge]);
  }
  const conflictHistogram: Row = {}, roleHistogram: Row = {}, unknownReasonHistogram: Row = {};
  for (const component of components) {
    for (const conflict of component.conflicts) increment(conflictHistogram, conflict);
    increment(roleHistogram, roleKey(component.roleId));
  }
  const assignments = (output?.frames ?? []).flatMap((frame: Row) => frame.assignments.map((assignment: Row) => {
    if (assignment.state === 'unknown') increment(unknownReasonHistogram, assignment.reason);
    return { frameIndex: frame.frameIndex, timestamp: frame.timestamp, ...assignment,
      observationAttribution: assignment.detectionIndex == null ? 'unknown-unattributable' : `${frame.frameIndex}:${assignment.detectionIndex}` };
  }));
  const baseline = simulatedPoseEdges(input.frames, frameNodes, settings, false);
  const variant = simulatedPoseEdges(input.frames, frameNodes, settings, true);
  const edgeKey = (edge: Row) => `${edge.from}>${edge.to}`;
  const sortedKeys = (values: Row[]) => values.map(edgeKey).sort();
  const actualPose = edges.filter(edge => edge.proofKind === 'unique-trusted-pose-transport');
  const baselinePoseEdgeParity = output ? JSON.stringify(sortedKeys(baseline)) === JSON.stringify(sortedKeys(actualPose)) : null;
  const baselineKeys = new Set(baseline.map(edgeKey));
  const added = baselinePoseEdgeParity ? variant.filter(edge => !baselineKeys.has(edgeKey(edge))) : null;
  const newlyIncoming = added ? [...new Set(added.filter(edge => !incoming.has(edge.to)).map(edge => edge.to))] : null;
  const seedComponentCosines = (input.seeds ?? []).map((seed: Row) => {
    const anchor = frameNodes[0]?.find((n: Row) => n.sourceIndices.includes(seed.detectionIndex));
    const component = components.find(c => c.members.some((m: Row) => key(m) === anchor?.id));
    const samples = anchor?.vector && component ? component.members.flatMap((member: Row) => {
      if (member.timestamp - anchor.timestamp < config.calibration.minimumSeparationSeconds) return [];
      const node = nodes.find(n => n.id === key(member));
      return node?.vector ? [{ observation: node.id, timestamp: member.timestamp, cosine: cosine(anchor.vector, node.vector) }] : [];
    }) : [];
    const tau = output?.gate?.tau ?? input.gate?.tau ?? null;
    return { roleId: seed.roleId, componentId: component?.id ?? null, componentRoleId: component?.roleId ?? null,
      componentConflicts: component?.conflicts ?? null, roleTau: tau, samples, distribution: distribution(samples.map((sample: Row) => sample.cosine)),
      belowRoleTauCount: tau == null ? null : samples.filter((sample: Row) => sample.cosine < tau).length };
  });
  return {
    evidenceLevel: output ? 'provided-native-output-plus-read-only-diagnostics' : 'input-only-native-output-not-available',
    usability: { rawDetectionCount: rawNodes.flat().length, deduplicatedNodeCount: nodes.length,
      usableCount: nodes.filter(n => n.usable).length, rejectedCount: nodes.filter(n => !n.usable).length, reasonHistogram,
      onlyMissingTrustedAnkleCount: nodes.filter(n => n.reasons.length === 1 && n.reasons[0] === 'missing-trusted-ankle').length,
      observations: nodes.map(n => ({ observation: n.id, sourceDetectionIndices: n.sourceIndices, usable: n.usable, reasons: n.reasons })) },
    graph: { nativeOutputAvailable: output !== null,
      nodes: nodes.map(n => ({ observation: n.id, usable: n.usable, incomingCount: output ? (incoming.get(n.id)?.length ?? 0) : null,
        incomingEdges: output ? (incoming.get(n.id) ?? []) : null, outgoingCount: output ? (outgoing.get(n.id)?.length ?? 0) : null })),
      noObservedAssignmentSlots: output ? assignments.filter((a: Row) => a.detectionIndex == null).length : null,
      assignments, unknownReasonHistogram: output ? unknownReasonHistogram : null,
      components: { count: output ? components.length : null, conflictHistogram: output ? conflictHistogram : null,
        roleHistogram: output ? roleHistogram : null, rows: output ? components : null },
      contextRoots: { available: roots !== null, contextCount: roots?.contexts?.length ?? null,
        acceptedAncestorCount: roots?.acceptedAncestors?.length ?? null,
        galleryCountIsNotRootGrowth: true, graphGalleriesAreSeedOnlyBySource: true } },
    calibration: { roleGate: output?.gate ?? input.gate ?? null, edgeGate: output?.edgeGate ?? null,
      nativeEarlyCalibration: output?.calibration ?? null, seedComponentCosines,
      cosineDefinition: `seed-to-observed-member within the original seed component; separation >= ${config.calibration.minimumSeparationSeconds} seconds; not ground-truth identity` },
    ankleCounterfactual: { evidenceLevel: 'diagnostic-pose-edge-simulation-not-product-rerun', baselinePoseEdgeParity,
      baselineSimulatedPoseEdgeCount: baseline.length, actualPoseEdgeCount: output ? actualPose.length : null,
      missingBaselineEdges: output ? sortedKeys(actualPose).filter(value => !baselineKeys.has(value)) : null,
      extraBaselineEdges: output ? sortedKeys(baseline).filter(value => !new Set(actualPose.map(edgeKey)).has(value)) : null,
      addedPoseEdges: added, newlyIncomingObservationIds: newlyIncoming, noIncomingNodeCountReduction: newlyIncoming?.length ?? null,
      appearanceEdgesChanged: false, footPointsSynthesized: false, assignmentOrIdentityRecoveryClaimed: false }
  };
}
