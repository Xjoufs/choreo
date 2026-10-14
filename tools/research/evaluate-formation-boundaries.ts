import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {authorizeCase} from './funnel-policy.ts';
import {leaveOneCaseOut, scoreBoundaries} from '../../src/analysis/v2/formationBoundaryEvaluation.ts';
import type {BoundaryConfiguration, BoundaryEvaluationCase, BoundaryScore, FormationInterval} from '../../src/analysis/v2/formationBoundaryEvaluation.ts';

const DEVELOPMENT_IDS = ['1341_raw', 'case1', 'case3', 'case6'];
const SHA256 = /^[a-f0-9]{64}$/i;
type Policy = Parameters<typeof authorizeCase>[0];
type Scan = {windowSeconds: number; minimumDurationSeconds: number; threshold: number;
  segments: {startCenterTime: number; endCenterTime: number}[]};
type ResearchCase = {id: string; sourceSHA256: string; durationSeconds: number;
  expectedPeople: number; unit: string; analysis: {segmentScans: Scan[]}};
type CaseConfiguration = {configuration: BoundaryConfiguration; intervals: FormationInterval[]};
type GroundTruth = {schema: string; caseId: string; sourceSHA256: string; source: string;
  annotationLayer: string; boundaryTimeBasis: string; reviewComplete: boolean; formations: (FormationInterval & {source: string})[]};
const hash = (bytes: Buffer) => crypto.createHash('sha256').update(bytes).digest('hex');
function read(file: string) {
  const bytes = fs.readFileSync(file);
  return {sha256:hash(bytes), value:JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))};
}

function checkPath(file: string, policy?: Policy, caseId?: string) {
  const parts = file.replaceAll('\\', '/').toLowerCase().split('/');
  const groupingDirectory = policy?.authorizedCaseDirectory?.replaceAll('\\', '/').split('/').at(-1)?.toLowerCase();
  for (const part of parts) {
    if (part === groupingDirectory) continue;
    const caseName = part.match(/^(case\d+)(?:$|[._-])/i)?.[1];
    if (caseName && !DEVELOPMENT_IDS.includes(caseName)) throw Error(`Path references sealed/non-development case: ${caseName}`);
    for (const entry of policy?.cases ?? []) {
      if (part !== entry.id.toLowerCase() && !part.startsWith(entry.id.toLowerCase() + '.') &&
          !part.startsWith(entry.id.toLowerCase() + '-') && !part.startsWith(entry.id.toLowerCase() + '_')) continue;
      authorizeCase(policy!, entry.id);
      if (caseId && entry.id !== caseId) throw Error(`Path references different case: ${entry.id}`);
    }
  }
}

function checkResolvedPath(file: string, policy?: Policy) {
  checkPath(file, policy);
  let existing = file;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) throw Error(`No accessible path ancestor: ${file}`);
    existing = parent;
  }
  checkPath(path.resolve(fs.realpathSync(existing), path.relative(existing, file)), policy);
}

function configurations(row: ResearchCase): CaseConfiguration[] {
  if (!Array.isArray(row.analysis?.segmentScans) || !row.analysis.segmentScans.length) throw Error('Non-empty segment scans required');
  const result = row.analysis.segmentScans.map(scan => {
    const {windowSeconds:W, minimumDurationSeconds:T_min, threshold:spreadThreshold} = scan;
    if (![W, T_min, spreadThreshold].every(Number.isFinite) || W <= 0 || T_min <= 0 || spreadThreshold < 0 ||
        !Array.isArray(scan.segments)) throw Error('Invalid W/T_min/threshold configuration');
    const intervals = scan.segments.map(segment => ({start:segment.startCenterTime, end:segment.endCenterTime}));
    for (const interval of intervals) validateInterval(interval, row.durationSeconds);
    return {configuration:{id:JSON.stringify([W, T_min, spreadThreshold]), W, T_min, spreadThreshold}, intervals};
  });
  if (new Set(result.map(item => item.configuration.id)).size !== result.length) throw Error('Duplicate configuration in case');
  return result;
}

function validateInterval(interval: FormationInterval, duration: number) {
  if (!Number.isFinite(interval.start) || !Number.isFinite(interval.end) || interval.start < 0 ||
      interval.end <= interval.start || interval.end > duration) throw Error('Interval outside finite source duration or start >= end');
}

function validateGroundTruth(gt: GroundTruth, row: ResearchCase) {
  if (gt.schema !== 'choreo-ground-truth-v1' || gt.caseId !== row.id || gt.sourceSHA256 !== row.sourceSHA256 ||
      gt.source !== 'review-confirmed' || gt.annotationLayer !== 'formation-intervals' || gt.reviewComplete !== true ||
      gt.boundaryTimeBasis !== 'source-frame-timestamps' ||
      !Array.isArray(gt.formations)) throw Error(`Invalid formation GT provenance or review completion: ${row.id}`);
  const intervals = gt.formations.map(interval => {
    if (interval.source !== 'review-confirmed') throw Error('Each GT formation must be review-confirmed');
    validateInterval(interval, row.durationSeconds);
    return {start:interval.start, end:interval.end};
  }).sort((a, b) => a.start - b.start);
  if (intervals.some((interval, i) => i > 0 && interval.start < intervals[i - 1].end)) throw Error('Overlapping GT formation intervals');
  return intervals;
}

function sensitivity(scores: BoundaryScore[]) {
  const f1 = scores.map(score => score.combined.f1).filter((value): value is number => value !== null);
  const range = (values: number[]) => ({min:values.length ? Math.min(...values) : null, max:values.length ? Math.max(...values) : null});
  return {boundaryF1:{...range(f1), undefinedConfigurations:scores.length - f1.length},
    formationCountSignedError:range(scores.map(score => score.formationCountSignedError)),
    formationCountAbsoluteError:range(scores.map(score => score.formationCountAbsoluteError))};
}

function write(file: string, value: unknown, policy: Policy) {
  checkResolvedPath(file, policy);
  const bytes = JSON.stringify(value, null, 2) + '\n';
  if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') !== bytes) throw Error(`Refusing to overwrite different evidence: ${file}`);
  fs.mkdirSync(path.dirname(file), {recursive:true});
  fs.writeFileSync(file, bytes);
  read(file);
}

export function runBoundaryEvaluation(args: string[]) {
  if (args.some(arg => arg === '--sealed' || arg.startsWith('--sealed='))) throw Error('Sealed evaluation is forbidden');
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    if (!['--results', '--gt-dir', '--out'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('--') || options.has(args[i])) {
      throw Error('Usage: --results SLOT_RESULTS.json --gt-dir DIR --out DIR');
    }
    options.set(args[i], args[i + 1]);
  }
  if (options.size !== 3) throw Error('Usage: --results SLOT_RESULTS.json --gt-dir DIR --out DIR');
  const inputPath = path.resolve(options.get('--results')!), gtDir = path.resolve(options.get('--gt-dir')!);
  const out = path.resolve(options.get('--out')!);
  for (const file of [inputPath, gtDir, out]) checkResolvedPath(file);
  const input = read(inputPath), results = input.value;
  if (results.schema !== 'choreo-slot-spread-research-v1' || !Array.isArray(results.cases) || results.cases.length !== 4 ||
      new Set(results.cases.map((row: ResearchCase) => row.id)).size !== 4 ||
      results.cases.some((row: ResearchCase) => !DEVELOPMENT_IDS.includes(row.id))) throw Error('Exactly four allowed development cases required');
  if (!SHA256.test(results.configSHA256) || !SHA256.test(results.policySHA256) ||
      typeof results.configPath !== 'string' || typeof results.policyPath !== 'string') throw Error('Config/policy path and hash required');
  const configPath = path.resolve(path.dirname(inputPath), results.configPath), policyPath = path.resolve(path.dirname(inputPath), results.policyPath);
  for (const file of [configPath, policyPath]) checkResolvedPath(file);
  const policyDocument = read(policyPath), policy: Policy = policyDocument.value;
  if (policyDocument.sha256 !== results.policySHA256 || hash(fs.readFileSync(configPath)) !== results.configSHA256) throw Error('Config/policy hash mismatch');
  for (const file of [inputPath, gtDir, out, configPath, policyPath]) checkResolvedPath(file, policy);
  const rows: ResearchCase[] = results.cases;
  const scans = rows.map(row => {
    authorizeCase(policy, row.id);
    if (!SHA256.test(row.sourceSHA256) || !Number.isFinite(row.durationSeconds) || row.durationSeconds <= 0 ||
        !Number.isInteger(row.expectedPeople) || row.expectedPeople < 1 || typeof row.unit !== 'string' || !row.unit) {
      throw Error('Case requires source SHA-256, actual source duration, positive expectedPeople and unit');
    }
    return configurations(row);
  });
  // Authorize every expected GT path before opening any GT; never enumerate annotation directories.
  const gtPaths = rows.map(row => {
    const file = path.join(gtDir, `${row.id}.ground-truth.json`);
    checkPath(file, policy, row.id);
    if (fs.existsSync(gtDir)) checkPath(fs.realpathSync(gtDir), policy, row.id);
    if (fs.existsSync(file)) {
      const real = fs.realpathSync(file);
      checkPath(real, policy, row.id);
      if (path.dirname(real) !== fs.realpathSync(gtDir) || path.basename(real) !== `${row.id}.ground-truth.json`) {
        throw Error('GT file must resolve to its authorized case filename within the GT directory');
      }
    }
    return file;
  });
  const gt = rows.map((row, i) => {
    if (!fs.existsSync(gtPaths[i])) return {caseId:row.id, path:gtPaths[i], sha256:null, intervals:null};
    const document = read(gtPaths[i]);
    return {caseId:row.id, path:gtPaths[i], sha256:document.sha256, intervals:validateGroundTruth(document.value, row)};
  });
  const byCase = rows.map((row, i) => {
    if (gt[i].intervals === null) return {caseId:row.id, unit:row.unit, status:'NOT_EXECUTED', reason:'GT annotation missing', metrics:null};
    const scores = scans[i].map(scan => ({configuration:scan.configuration,
      metrics:scoreBoundaries(scan.intervals, gt[i].intervals!, .5)}));
    return {caseId:row.id, unit:row.unit, status:'EVALUATED', configurations:scores, sensitivity:sensitivity(scores.map(score => score.metrics))};
  });
  let reason: string | null = null;
  if (gt.some(item => item.intervals === null)) reason = 'All four completed formation GT files are required; no empty GT was fabricated';
  else if (new Set(rows.map(row => row.unit)).size !== 1) reason = 'LOOCV requires a common unit or an explicitly approved cross-unit parameter strategy';
  else {
    const first = new Set(scans[0].map(scan => scan.configuration.id));
    if (scans.some(group => group.length !== first.size || group.some(scan => !first.has(scan.configuration.id)))) {
      reason = 'LOOCV requires the same W/T_min/threshold configuration grid in every case';
    }
  }
  const cases: BoundaryEvaluationCase[] = reason ? [] : rows.map((row, i) => ({caseId:row.id,
    groundTruthIntervals:gt[i].intervals!, predictedIntervalsByConfiguration:Object.fromEntries(scans[i].map(scan => [scan.configuration.id, scan.intervals]))}));
  const folds = reason ? [] : leaveOneCaseOut(cases, scans[0].map(scan => scan.configuration), .5);
  const byCasePath = path.join(out, 'BY_CASE.json'), reportPath = path.join(out, 'REPORT.json');
  const report = {schema:'choreo-formation-boundary-evaluation-v1',
    command:[process.execPath, fileURLToPath(import.meta.url), ...args], exitCode:0, inputPath, inputSHA256:input.sha256,
    configPath, configSHA256:results.configSHA256 as string, policyPath, policySHA256:policyDocument.sha256,
    gt:gt.map(({intervals, ...item}) => ({...item, status:intervals === null ? 'NOT_EXECUTED' : 'REVIEW_CONFIRMED'})),
    status:gt.every(item => item.intervals === null) ? 'NOT_EXECUTED' : reason ? 'PARTIAL' : 'EVALUATED',
    toleranceSeconds:.5, byCasePath, reportPath,
    loocv:{status:reason ? 'NOT_EXECUTED' : 'EVALUATED', reason, folds},
    selectionStatus:'no-chosen-configuration', caseMetricsAveraged:false, M1:'NOT_EXECUTED: position GT not consumed'};
  write(byCasePath, byCase, policy);
  write(reportPath, report, policy);
  return report;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const report = runBoundaryEvaluation(process.argv.slice(2));
    console.log(JSON.stringify({status:report.status, exitCode:0, inputSHA256:report.inputSHA256,
      configSHA256:report.configSHA256, reportPath:report.reportPath, byCasePath:report.byCasePath}));
  } catch (error) {
    console.error(JSON.stringify({exitCode:1, error:error instanceof Error ? error.message : String(error)}));
    process.exitCode = 1;
  }
}
