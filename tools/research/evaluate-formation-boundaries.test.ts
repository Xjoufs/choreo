import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import test from 'node:test';
import {runBoundaryEvaluation} from './evaluate-formation-boundaries.ts';

const ids = ['1341_raw', 'case1', 'case3', 'case6'];
const sha = (bytes: string) => crypto.createHash('sha256').update(bytes).digest('hex');
const save = (file: string, value: unknown) => {const bytes = JSON.stringify(value); fs.writeFileSync(file, bytes); return sha(bytes);};
function fixture(t: {after: (callback: () => void) => void}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'formation-boundary-synthetic-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  const gtDir = path.join(root, 'gt'), outDir = path.join(root, 'output'); fs.mkdirSync(gtDir);
  const policyPath = path.join(root, 'policy.json'), configPath = path.join(root, 'config.json');
  const policySHA256 = save(policyPath, {mandatoryOriginalVideo:'1341_raw.MP4', cases:[
    ...ids.slice(1).map(id => ({id, partition:'development'})), {id:'case2', partition:'sealed'}]});
  const configSHA256 = save(configPath, {synthetic:true});
  const results = {schema:'choreo-slot-spread-research-v1', policyPath, policySHA256, configPath, configSHA256,
    cases:ids.map((id, index) => ({id, sourceSHA256:String(index + 1).repeat(64), durationSeconds:20,
      expectedPeople:2, unit:'width', analysis:{segmentScans:[
        {windowSeconds:.5, minimumDurationSeconds:1, threshold:.01, segments:[{startCenterTime:1, endCenterTime:5}]},
        {windowSeconds:.5, minimumDurationSeconds:1, threshold:.02, segments:[]},
      ]}}))};
  const resultsPath = path.join(root, 'results.json'); save(resultsPath, results);
  const groundTruth = (index: number) => ({schema:'choreo-ground-truth-v1', caseId:ids[index],
    sourceSHA256:results.cases[index].sourceSHA256, source:'review-confirmed', annotationLayer:'formation-intervals',
    boundaryTimeBasis:'source-frame-timestamps', reviewComplete:true, formations:[{start:1, end:5, source:'review-confirmed'}]});
  const fillGT = () => ids.forEach((id, i) => save(path.join(gtDir, `${id}.ground-truth.json`), groundTruth(i)));
  return {root, gtDir, results, resultsPath, groundTruth, fillGT,
    args:['--results', resultsPath, '--gt-dir', gtDir, '--out', outDir], outDir};
}

test('missing GT is NOT_EXECUTED rather than empty ground truth, including actual CLI output', t => {
  const f = fixture(t);
  const proc = spawnSync(process.execPath, [path.resolve('tools/research/evaluate-formation-boundaries.ts'), ...f.args],
    {encoding:'utf8', windowsHide:true});
  assert.equal(proc.status, 0, proc.stderr);
  const report = JSON.parse(fs.readFileSync(path.join(f.outDir, 'REPORT.json'), 'utf8'));
  const byCase = JSON.parse(fs.readFileSync(path.join(f.outDir, 'BY_CASE.json'), 'utf8'));
  assert.equal(report.status, 'NOT_EXECUTED');
  assert.equal(report.loocv.status, 'NOT_EXECUTED');
  assert.ok(byCase.every((row: any) => row.metrics === null && row.status === 'NOT_EXECUTED'));
  assert.equal(report.inputSHA256, sha(fs.readFileSync(f.resultsPath, 'utf8')));
  assert.equal(report.exitCode, 0);
  assert.ok(report.gt.every((entry: any) => entry.sha256 === null));
});

test('four annotated synthetic cases produce per-case metrics, sensitivity and unchosen training Pareto folds', t => {
  const f = fixture(t); f.fillGT(); const report = runBoundaryEvaluation(f.args);
  const byCase = JSON.parse(fs.readFileSync(report.byCasePath, 'utf8'));
  assert.equal(report.status, 'EVALUATED');
  assert.equal(report.loocv.status, 'EVALUATED');
  assert.equal(report.loocv.folds.length, 4);
  for (const fold of report.loocv.folds) {
    assert.equal(fold.chosenConfigurationId, null);
    assert.equal(fold.paretoConfigurationIds.length, 1);
    assert.equal(fold.candidates[0].training.length, 3);
    assert.equal(fold.candidates[0].heldOut.metrics.combined.f1, 1);
  }
  assert.deepEqual(byCase[0].sensitivity.boundaryF1, {min:0, max:1, undefinedConfigurations:0});
  assert.deepEqual(byCase[0].sensitivity.formationCountAbsoluteError, {min:0, max:1});
  assert.equal(byCase[0].configurations[1].metrics.formationCountSignedError, -1);
  assert.ok(report.gt.every(entry => /^[a-f0-9]{64}$/.test(entry.sha256!)));
});

test('partial GT scores only annotated cases and cannot launch LOOCV', t => {
  const f = fixture(t); save(path.join(f.gtDir, 'case1.ground-truth.json'), f.groundTruth(1));
  const report = runBoundaryEvaluation(f.args);
  assert.equal(report.status, 'PARTIAL');
  assert.equal(report.loocv.status, 'NOT_EXECUTED');
  assert.equal(report.loocv.folds.length, 0);
});

test('explicitly reviewed empty GT remains distinct from missing annotation', t => {
  const f = fixture(t); f.fillGT();
  save(path.join(f.gtDir, '1341_raw.ground-truth.json'), {...f.groundTruth(0), formations:[]});
  for (const scan of f.results.cases[0].analysis.segmentScans) scan.segments = [];
  save(f.resultsPath, f.results);
  const report = runBoundaryEvaluation(f.args);
  const byCase = JSON.parse(fs.readFileSync(report.byCasePath, 'utf8'));
  assert.equal(byCase[0].status, 'EVALUATED');
  assert.equal(byCase[0].configurations[0].metrics.combined.f1, null);
  assert.equal(byCase[0].configurations[0].metrics.formationCountSignedError, 0);
  assert.deepEqual(byCase[0].sensitivity.boundaryF1, {min:null, max:null, undefinedConfigurations:2});
  assert.equal(report.loocv.status, 'EVALUATED');
});

test('different normalization units retain per-case metrics but reject shared-threshold LOOCV', t => {
  const f = fixture(t); f.fillGT(); f.results.cases[0].unit = 'bboxHeight'; save(f.resultsPath, f.results);
  const report = runBoundaryEvaluation(f.args);
  assert.equal(report.loocv.status, 'NOT_EXECUTED');
  assert.match(report.loocv.reason!, /common unit|cross-unit/);
  assert.equal(report.loocv.folds.length, 0);
});

test('sealed option, unauthorized cases and sealed directory paths are rejected before GT parsing', t => {
  const f = fixture(t);
  assert.throws(() => runBoundaryEvaluation([...f.args, '--sealed']), /sealed/i);
  f.results.cases[0].id = 'case2'; save(f.resultsPath, f.results);
  assert.throws(() => runBoundaryEvaluation(f.args), /development|sealed/i);
  f.results.cases[0].id = ids[0]; save(f.resultsPath, f.results);
  const sealedDir = path.join(f.root, 'case2'); fs.mkdirSync(sealedDir);
  fs.writeFileSync(path.join(sealedDir, 'case1.ground-truth.json'), 'invalid JSON must not be read');
  assert.throws(() => runBoundaryEvaluation(['--results', f.resultsPath, '--gt-dir', sealedDir, '--out', f.outDir]), /sealed/i);
});

test('canonical-path boundary rejects aliases of sealed input and new output beneath a sealed ancestor', t => {
  const f = fixture(t), sealed = path.join(f.root, 'case2'), alias = path.join(f.root, 'neutral-alias');
  fs.mkdirSync(sealed); fs.mkdirSync(alias);
  fs.copyFileSync(f.resultsPath, path.join(alias, 'results.json'));
  // The Windows sandbox forbids creating junctions; substitute only canonical path resolution.
  const realpath = fs.realpathSync;
  t.mock.method(fs, 'realpathSync', (file: fs.PathLike) => {
    const resolved = path.resolve(String(file));
    return resolved === alias || resolved.startsWith(alias + path.sep)
      ? path.join(sealed, path.relative(alias, resolved)) : realpath(file);
  });
  assert.throws(() => runBoundaryEvaluation(['--results', path.join(alias, 'results.json'), '--gt-dir', f.gtDir, '--out', f.outDir]), /sealed/i);
  assert.throws(() => runBoundaryEvaluation(['--results', f.resultsPath, '--gt-dir', f.gtDir, '--out', path.join(alias, 'new-output')]), /sealed/i);
});

test('GT provenance, completion, annotation layer and finite nonoverlapping interval ranges are mandatory', t => {
  const f = fixture(t); const gtPath = path.join(f.gtDir, '1341_raw.ground-truth.json');
  const invalid = [
    {...f.groundTruth(0), schema:'wrong-schema'}, {...f.groundTruth(0), caseId:'case2'},
    {...f.groundTruth(0), sourceSHA256:'0'.repeat(64)}, {...f.groundTruth(0), reviewComplete:false},
    {...f.groundTruth(0), source:'predicted'}, {...f.groundTruth(0), annotationLayer:'identity-footpoints'},
    {...f.groundTruth(0), boundaryTimeBasis:undefined}, {...f.groundTruth(0), boundaryTimeBasis:'rebased-clip'},
    {...f.groundTruth(0), formations:[{start:-1, end:5, source:'review-confirmed'}]},
    {...f.groundTruth(0), formations:[{start:1, end:1, source:'review-confirmed'}]},
    {...f.groundTruth(0), formations:[{start:1, end:Infinity, source:'review-confirmed'}]},
    {...f.groundTruth(0), formations:[{start:1, end:25, source:'review-confirmed'}]},
    {...f.groundTruth(0), formations:[{start:1, end:5, source:'predicted'}]},
    {...f.groundTruth(0), formations:[{start:1, end:5, source:'review-confirmed'}, {start:4, end:6, source:'review-confirmed'}]},
  ];
  for (const gt of invalid) {save(gtPath, gt); assert.throws(() => runBoundaryEvaluation(f.args));}
});

test('config hash drift and inconsistent configuration grids fail closed without selecting parameters', t => {
  const f = fixture(t); f.fillGT(); f.results.cases[0].analysis.segmentScans.pop(); save(f.resultsPath, f.results);
  const report = runBoundaryEvaluation(f.args);
  assert.equal(report.loocv.status, 'NOT_EXECUTED');
  assert.match(report.loocv.reason!, /configuration grid/);
  f.results.configSHA256 = '0'.repeat(64); save(f.resultsPath, f.results);
  assert.throws(() => runBoundaryEvaluation(f.args), /hash/i);
});
