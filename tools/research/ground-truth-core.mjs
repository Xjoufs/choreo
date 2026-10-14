const DEVELOPMENT_IDS = ['1341_raw', 'case1', 'case3', 'case6'];
const SHA256 = /^[a-f0-9]{64}$/;

export function validateCatalog(catalog) {
  if (catalog?.schema !== 'choreo-development-video-catalog-v1' || !SHA256.test(catalog.policySHA256)) {
    throw new Error('Invalid development catalog schema or policy SHA-256.');
  }
  if (!Array.isArray(catalog.cases) || catalog.cases.length !== 4) {
    throw new Error('The catalog must contain exactly four development cases.');
  }
  const ids = new Set();
  const files = new Set();
  for (const item of catalog.cases) {
    if (!DEVELOPMENT_IDS.includes(item.id) || ids.has(item.id)) {
      throw new Error('Only unique allowed development case IDs are accepted.');
    }
    ids.add(item.id);
    if (typeof item.fileName !== 'string' || !item.fileName || /[\\/]/.test(item.fileName)) {
      throw new Error('Invalid source filename.');
    }
    if (files.has(item.fileName)) throw new Error('Duplicate source filename.');
    files.add(item.fileName);
    if (!SHA256.test(item.sourceSHA256)) throw new Error('Invalid source SHA-256.');
    if (!Number.isSafeInteger(item.byteSize) || item.byteSize <= 0) throw new Error('Invalid source byte size.');
    if (!Number.isFinite(item.durationSeconds) || item.durationSeconds <= 0) throw new Error('Invalid duration.');
    if (!Array.isArray(item.frameTimes) || !item.frameTimes.length || item.frameTimes.some((time, index) =>
      !Number.isFinite(time) || time < 0 || time >= item.durationSeconds ||
      (index > 0 && time <= item.frameTimes[index - 1]))) {
      throw new Error('Source frame timestamps must be finite, increasing, and inside the duration.');
    }
  }
  return catalog;
}

export async function authorizeVideo(file, catalog, cryptoApi = globalThis.crypto) {
  validateCatalog(catalog);
  const item = catalog.cases.find((candidate) => candidate.fileName === file.name);
  if (!item) throw new Error('File is not in the development whitelist; no bytes were read.');
  if (file.size !== item.byteSize) throw new Error('File size does not match the whitelist; no bytes were read.');
  if (!cryptoApi?.subtle) throw new Error('SHA-256 crypto is unavailable; this browser cannot authorize a video.');
  const digest = await cryptoApi.subtle.digest('SHA-256', await file.arrayBuffer());
  const hash = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  if (hash !== item.sourceSHA256) throw new Error('Source SHA-256 mismatch; video decoding is not authorized.');
  return item;
}

export function nearestFrameIndex(frameTimes, time) {
  if (!frameTimes.length || !Number.isFinite(time)) throw new Error('A frame table and finite time are required.');
  let low = 0;
  let high = frameTimes.length - 1;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (frameTimes[middle] < time) low = middle + 1;
    else high = middle;
  }
  if (low > 0 && Math.abs(time - frameTimes[low - 1]) <= Math.abs(frameTimes[low] - time)) return low - 1;
  return low;
}

export function addInterval(intervals, start, end, entry) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
    throw new Error('Interval start must be before end.');
  }
  if (!entry.frameTimes.includes(start) || !entry.frameTimes.includes(end)) {
    throw new Error('Both boundaries must be source frame timestamps.');
  }
  if (intervals.some((interval) => start < interval.end && end > interval.start)) {
    throw new Error('Duplicate or overlapping interval.');
  }
  return [...intervals, { start, end, source: 'review-confirmed' }].sort((a, b) => a.start - b.start);
}

export function exportGroundTruth(entry, intervals, reviewComplete) {
  if (reviewComplete !== true) throw new Error('Explicit complete-review confirmation is required.');
  let formations = [];
  for (const interval of intervals) formations = addInterval(formations, interval.start, interval.end, entry);
  return {
    schema: 'choreo-ground-truth-v1', caseId: entry.id, sourceSHA256: entry.sourceSHA256,
    source: 'review-confirmed', annotationLayer: 'formation-intervals',
    boundaryTimeBasis: 'source-frame-timestamps', reviewComplete: true, formations,
  };
}
