// Read-only diagnostics for app_replay JSONs, including frozen replays.
export function countReviewedBackupLabels(scoredFrames, annotations) {
  const frames = new Map(scoredFrames.map((f) => [f.pts, f.boxes]));
  let labelled = 0;
  for (const [pts, bbox] of annotations) {
    const boxes = frames.get(pts);
    if (!boxes) throw new Error(`Missing reviewed frame at ${pts}`);
    if (boxes.some((b) => b.dancer != null && bbox.every((v, i) => v === b.bbox[i]))) labelled++;
  }
  return { reviewed: annotations.length, labelled };
}
export function countUnmatchedLabels({ truth, anchorFrameTimes, scoredFrames }) {
  const tol = 0.5 / (truth.detection_hz || 10) + 1e-9;
  const checkpoints = [];
  for (const cp of truth.checkpoints) {
    if (anchorFrameTimes.some((t) => Math.abs(t - cp.pts) <= tol + 1e-6)) continue;
    const dancers = Object.values(cp.dancers);
    if (dancers.some((d) => d.state === "uncertain")) continue;
    const points = dancers.filter((d) => d.state === "visible").map((d) => d.point_xy_norm);
    if (!points.length) continue;
    let nearest, delta = tol;
    for (const frame of scoredFrames) {
      const diff = Math.abs(frame.pts - cp.pts);
      if (diff <= tol && (!nearest || diff < delta)) { nearest = frame; delta = diff; }
    }
    if (!nearest || points.length > (nearest.detectionCount ?? nearest.boxes.length)) continue;
    const numbered = nearest.boxes.filter((b) => b.dancer != null);
    const unmatched = numbered.filter(({ bboxNorm: [x1, y1, x2, y2] }) =>
      !points.some(([x, y]) => x1 <= x && x <= x2 && y1 <= y && y <= y2));
    checkpoints.push({ pts: cp.pts, labelled: numbered.length, unmatched: unmatched.map((b) => b.dancer) });
  }
  return {
    count: checkpoints.reduce((n, row) => n + row.unmatched.length, 0),
    labelled: checkpoints.reduce((n, row) => n + row.labelled, 0),
    checkpoints,
  };
}

export const ITZY_APPROVED_WINDOWS = [
  [2.6, 6.4], [19.4, 24.8], [54.3, 58.4], [60.2, 63.8], [85.1, 89.5], [115.0, 117.1],
  [119.3, 123.7], [127.2, 128.7], [130.4, 135.1], [159.9, 161.8], [165.7, 177.9],
];

export function compareCards(base, candidate, approvedWindows = ITZY_APPROVED_WINDOWS) {
  const cardsOf = (data) => data.segments.map(({ id, start, end, rep, holdSource, needsReview }) => {
    const f = data.formations.find((form) => form.id === id);
    return { start, end, rep, holdSource, needsReview: f?.needsReview ?? needsReview ?? false,
      template: f?.templateId ?? "free" };
  });
  const baseline = cardsOf(base);
  const current = cardsOf(candidate);
  const intersects = (a, b) => Math.min(a.end, b.end) > Math.max(a.start, b.start) + 1e-9;
  const compare = (window) => {
    const a = baseline.filter((card) => intersects(card, window));
    const b = current.filter((card) => intersects(card, window));
    return { window, baseline: a, current: b, changed: JSON.stringify(a) !== JSON.stringify(b) };
  };
  return {
    approved: approvedWindows.map(([start, end]) => compare({ start, end })),
    cards: baseline.map((card) => compare({ start: card.start, end: card.end })),
    added: current.filter((card) => !baseline.some((other) => intersects(card, other))),
  };
}
