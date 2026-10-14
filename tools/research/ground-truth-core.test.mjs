import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Script } from 'node:vm';
import { buildGroundTruthTool } from './build-ground-truth-tool.mjs';
import {
  addInterval,
  authorizeVideo,
  exportGroundTruth,
  nearestFrameIndex,
  validateCatalog,
} from './ground-truth-core.mjs';

// Synthetic bytes and timestamps exercise tooling only, not real-video accuracy.
const bytes = new TextEncoder().encode('synthetic development video');
const hash = createHash('sha256').update(bytes).digest('hex');
const entry = {
  id: 'case1', fileName: 'case1.mp4', sourceSHA256: hash,
  byteSize: bytes.length, frameTimes: [0, 0.04, 0.09, 0.13, 0.2], durationSeconds: 0.24,
};
const catalog = {
  schema: 'choreo-development-video-catalog-v1', policySHA256: 'a'.repeat(64),
  cases: ['1341_raw', 'case1', 'case3', 'case6'].map((id) => ({
    ...entry, id, fileName: `${id}.mp4`,
  })),
};
function file(name = entry.fileName, size = bytes.length, data = bytes) {
  let reads = 0;
  return {
    name, size,
    async arrayBuffer() { reads += 1; return data.slice().buffer; },
    get reads() { return reads; },
  };
}

test('accepts only the complete four-case development catalog', () => {
  assert.equal(validateCatalog(catalog), catalog);
  assert.throws(() => validateCatalog({ ...catalog, cases: catalog.cases.slice(1) }), /four|4/i);
  const sealed = { ...catalog, cases: [...catalog.cases.slice(0, 3), { ...entry, id: 'case2' }] };
  assert.throws(() => validateCatalog(sealed), /development|allowed/i);
});

test('rejects invalid hashes, duplicate files and non-increasing frame timestamps', () => {
  for (const change of [
    { sourceSHA256: 'not-a-hash' },
    { frameTimes: [0, 0.04, 0.04] },
    { frameTimes: [0, NaN] },
    { frameTimes: [] },
    { frameTimes: [0, 0.25] },
    { byteSize: 0 },
  ]) {
    const invalid = { ...catalog, cases: catalog.cases.map((item, i) => i === 0 ? { ...item, ...change } : item) };
    assert.throws(() => validateCatalog(invalid));
  }
  assert.throws(() => validateCatalog({
    ...catalog, cases: catalog.cases.map((item, i) => i === 0 ? { ...item, fileName: 'case1.mp4' } : item),
  }), /duplicate/i);
});

test('filename and size reject unknown or sealed inputs before any byte read', async () => {
  for (const rejected of [file('case2.mp4'), file('case4.mp4'), file('other.mp4'), file('case1.mp4', 1)]) {
    await assert.rejects(authorizeVideo(rejected, catalog), /not in|not match/i);
    assert.equal(rejected.reads, 0);
  }
});

test('matching filename and size still require the exact SHA-256', async () => {
  const bad = file('case1.mp4', bytes.length, new Uint8Array(bytes.length));
  await assert.rejects(authorizeVideo(bad, catalog), /SHA-256/i);
  assert.equal(bad.reads, 1);
  const good = file();
  assert.equal((await authorizeVideo(good, catalog)).id, 'case1');
  assert.equal(good.reads, 1);
});

test('unavailable cryptography rejects without authorizing a video', async () => {
  await assert.rejects(authorizeVideo(file(), catalog, null), /SHA-256|crypto/i);
});

test('frame stepping uses variable source timestamps rather than a fixed FPS', () => {
  assert.equal(nearestFrameIndex(entry.frameTimes, 0.088), 2);
  assert.equal(nearestFrameIndex(entry.frameTimes, -1), 0);
  assert.equal(nearestFrameIndex(entry.frameTimes, 1), 4);
  assert.equal(nearestFrameIndex(entry.frameTimes, 0.09), 2);
  assert.throws(() => nearestFrameIndex([], 0));
  assert.throws(() => nearestFrameIndex(entry.frameTimes, NaN));
});

test('normal start/end sequences export only confirmed formation intervals', () => {
  const intervals = addInterval([], 0.04, 0.13, entry);
  const result = exportGroundTruth(entry, intervals, true);
  assert.deepEqual(result, {
    schema: 'choreo-ground-truth-v1', caseId: 'case1', sourceSHA256: hash,
    source: 'review-confirmed', annotationLayer: 'formation-intervals',
    boundaryTimeBasis: 'source-frame-timestamps', reviewComplete: true,
    formations: [{ start: 0.04, end: 0.13, source: 'review-confirmed' }],
  });
});

test('missing detections or identity fields cannot affect manual annotations', () => {
  const incomplete = { ...entry, detections: [], identities: null };
  assert.deepEqual(
    exportGroundTruth(incomplete, addInterval([], 0.04, 0.13, incomplete), true),
    exportGroundTruth(entry, addInterval([], 0.04, 0.13, entry), true),
  );
});

test('rejects reversed, zero-length, off-frame and outside-duration intervals', () => {
  for (const [start, end] of [[0.13, 0.04], [0.09, 0.09], [0.01, 0.13], [-1, 0.13], [0.04, 1]]) {
    assert.throws(() => addInterval([], start, end, entry));
  }
});

test('duplicate and overlapping intervals fail without mutating prior intervals', () => {
  const intervals = addInterval([], 0.04, 0.13, entry);
  for (const [start, end] of [[0.04, 0.13], [0, 0.09], [0.09, 0.2], [0, 0.2]]) {
    assert.throws(() => addInterval(intervals, start, end, entry), /overlap/i);
    assert.deepEqual(intervals, [{ start: 0.04, end: 0.13, source: 'review-confirmed' }]);
  }
});

test('adjacent intervals are half-open and sorted independently of creation order', () => {
  const intervals = addInterval([{ start: 0.09, end: 0.2 }], 0, 0.09, entry);
  assert.deepEqual(intervals.map(({ start, end }) => [start, end]), [[0, 0.09], [0.09, 0.2]]);
});

test('export requires explicit complete review, including a zero-formation result', () => {
  for (const complete of [false, undefined, 'true']) {
    assert.throws(() => exportGroundTruth(entry, [], complete), /complete/i);
  }
  assert.deepEqual(exportGroundTruth(entry, [], true).formations, []);
});

test('export revalidates all supplied intervals and strips unrelated fields', () => {
  assert.throws(() => exportGroundTruth(entry, [{ start: 0, end: 1 }], true));
  assert.throws(() => exportGroundTruth(entry, [{ start: 0, end: 0.13 }, { start: 0.09, end: 0.2 }], true));
  const result = exportGroundTruth(entry, [{ start: 0.04, end: 0.13, dancerId: 'do-not-export' }], true);
  assert.equal('dancerId' in result.formations[0], false);
  assert.equal('frameTimes' in result, false);
});

test('builder creates a parseable standalone HTML from the synthetic catalog', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'choreo-gt-test-'));
  const input = join(temp, 'catalog.json'), output = join(temp, 'tool.html');
  try {
    await writeFile(input, JSON.stringify(catalog));
    const result = await buildGroundTruthTool(input, output);
    assert.equal(result.cases, 4);
    assert.equal(result.frameTimestamps, 20);
    const html = await readFile(output, 'utf8');
    assert.equal(html.includes('__GROUND_TRUTH_'), false);
    assert.equal(html.includes(catalog.policySHA256), true);
    assert.equal(html.includes('src="http'), false);
    const inline = html.match(/<script>([\s\S]*?)<\/script>/)[1];
    assert.doesNotThrow(() => new Script(inline));
  } finally {
    await rm(input, { force: true });
    await rm(output, { force: true });
    await rmdir(temp);
  }
});
