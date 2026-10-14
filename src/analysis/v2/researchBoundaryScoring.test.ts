import assert from 'node:assert/strict';
import test from 'node:test';
import {pickCandidate, scoreResearchBoundaries} from './researchBoundaryScoring.ts';

const interval = (start: number, end: number) => ({start, end});
const options = {firstPTS:0, lastPTS:20, firstFrameDuration:.04, lastFrameDuration:.04,
  toleranceSeconds:.5, truncatedMinimumSeconds:.5, minimumDurationSeconds:1};
const score = (predicted: ReturnType<typeof interval>[], truth: ReturnType<typeof interval>[]) =>
  scoreResearchBoundaries(predicted, truth, options);

test('source PTS and one source frame exclude both true and predicted edge events', () => {
  const result = scoreResearchBoundaries([interval(100.04, 109.96)], [interval(100, 110)],
    {...options, firstPTS:100, lastPTS:110});
  assert.equal(result.combined.groundTruthCount, 0);
  assert.equal(result.combined.predictedCount, 0);
  assert.equal(result.combined.f1, null);
  assert.equal(result.details.excludedEdgePredictions.length, 2);
  assert.equal(result.details.excludedEdgeGroundTruth.length, 2);
});

test('edge tolerance is inclusive and an event beyond one frame remains a false boundary', () => {
  const result = score([interval(.040001, 5)], [interval(.04, 5)]);
  assert.equal(result.start.groundTruthCount, 0);
  assert.equal(result.start.predictedCount, 1);
  assert.equal(result.start.f1, null);
  assert.equal(result.combined.falsePositive, 1);
  assert.equal(result.combined.f1, 2 / 3);
});

test('first and last edge tolerances use their respective source frame durations', () => {
  const result = scoreResearchBoundaries([interval(.08, 19.92)], [interval(.08, 19.92)],
    {...options, firstFrameDuration:.04, lastFrameDuration:.12});
  assert.equal(result.start.truePositive, 1);
  assert.equal(result.end.groundTruthCount, 0);
  assert.equal(result.end.predictedCount, 0);
});

test('normal boundaries match by type with inclusive half-second offsets', () => {
  const result = score([interval(1.5, 4.5)], [interval(1, 5)]);
  assert.deepEqual(result.combined, {predictedCount:2, groundTruthCount:2, truePositive:2,
    falsePositive:0, falseNegative:0, precision:1, recall:1, f1:1});
  assert.deepEqual(result.details.matchedPairs.map(row => [row.kind, row.offsetSeconds]),
    [['start', .5], ['end', -.5]]);
  assert.equal(result.formationCountSignedError, 0);
});

test('inclusive half-second matching survives decimal subtraction roundoff', () => {
  const result = score([interval(1.1, 2.1)], [interval(.6, 2.6)]);
  assert.equal(result.combined.truePositive, 2);
  assert.equal(result.combined.f1, 1);
  assert.equal(result.details.possibleOffsets.length, 0);
  const beyond = score([interval(1.100000001, 2.1)], [interval(.6, 2.6)]);
  assert.equal(beyond.combined.truePositive, 1);
  assert.equal(beyond.combined.falsePositive, 1);
  assert.equal(beyond.combined.falseNegative, 1);
  assert.equal(beyond.details.possibleOffsets[0].countsAsTruePositive, false);
});

test('a missing end remains FP and FN with a diagnostic offset, never an extra TP', () => {
  const result = score([interval(1, 4)], [interval(1, 5)]);
  assert.equal(result.combined.truePositive, 1);
  assert.equal(result.combined.falsePositive, 1);
  assert.equal(result.combined.falseNegative, 1);
  assert.equal(result.combined.f1, .5);
  assert.deepEqual(result.details.falsePositives, [{kind:'end', intervalIndex:0, time:4}]);
  assert.deepEqual(result.details.falseNegatives, [{kind:'end', intervalIndex:0, time:5}]);
  assert.deepEqual(result.details.possibleOffsets.map(row => [row.kind, row.offsetSeconds]), [['end', -1]]);
});

test('start and end events never cross-match even at the same timestamp', () => {
  const result = scoreResearchBoundaries([interval(2, 3)], [interval(1, 2)], {...options, toleranceSeconds:0});
  assert.equal(result.combined.truePositive, 0);
  assert.equal(result.details.matchedPairs.length, 0);
});

test('overlapping and duplicate predictions cannot reuse true events', () => {
  const result = score([interval(1, 5), interval(1, 5), interval(1.2, 4.8)], [interval(1, 5)]);
  assert.equal(result.combined.truePositive, 2);
  assert.equal(result.combined.falsePositive, 4);
  assert.equal(result.combined.f1, .5);
  assert.equal(result.details.falsePositives.length, 4);
  assert.equal(result.formationCountSignedError, 2);
});

test('matching maximizes cardinality rather than choosing the nearest event first', () => {
  const predicted = [interval(1.7, 5.7), interval(1.4, 5.4)];
  const truth = [interval(1.8, 5.8), interval(1, 5)];
  const before = JSON.stringify({predicted, truth});
  const result = score(predicted, truth);
  assert.equal(result.combined.truePositive, 4);
  assert.deepEqual(result.details.matchedPairs.map(row =>
    [row.kind, row.prediction.intervalIndex, row.groundTruth.intervalIndex]),
  [['start', 1, 1], ['start', 0, 0], ['end', 1, 1], ['end', 0, 0]]);
  assert.equal(JSON.stringify({predicted, truth}), before);
});

test('maximum-cardinality matches agree with an exhaustive oracle on 4800 synthetic inputs', () => {
  const arrays: number[][] = [[]];
  for (let length = 1; length <= 3; length++) {
    for (const values of arrays.filter(row => row.length === length - 1)) {
      for (const value of [1, 1.5, 2]) arrays.push([...values, value]);
    }
  }
  function oracle(predicted: number[], truth: number[], tolerance: number, index = 0, used = 0): number {
    if (index === predicted.length) return 0;
    let best = oracle(predicted, truth, tolerance, index + 1, used);
    for (let i = 0; i < truth.length; i++) {
      if (!(used & (1 << i)) && Math.abs(predicted[index] - truth[i]) <= tolerance) {
        best = Math.max(best, 1 + oracle(predicted, truth, tolerance, index + 1, used | (1 << i)));
      }
    }
    return best;
  }
  let checked = 0;
  for (const predicted of arrays) for (const truth of arrays) for (const toleranceSeconds of [0, .5, 1]) {
    const result = scoreResearchBoundaries(predicted.map(time => interval(time, time + 10)),
      truth.map(time => interval(time, time + 10)), {...options, toleranceSeconds});
    assert.equal(result.combined.truePositive, 2 * oracle(predicted, truth, toleranceSeconds));
    assert.equal(result.details.matchedPairs.length, result.combined.truePositive);
    checked++;
  }
  assert.equal(checked, 4800);
});

test('bystander-like extra formations lower precision and retain positive count error', () => {
  const result = score([interval(1, 3), interval(8, 10)], [interval(1, 3)]);
  assert.equal(result.combined.precision, .5);
  assert.equal(result.combined.recall, 1);
  assert.equal(result.formationCountSignedError, 1);
  assert.equal(result.details.falsePositives.length, 2);
});

test('synthetic case6 short last-edge GT excludes its interior start and formation count', () => {
  const result = scoreResearchBoundaries([], [interval(11.7, 12)], {...options, lastPTS:12});
  assert.equal(result.combined.groundTruthCount, 0);
  assert.equal(result.combined.f1, null);
  assert.equal(result.groundTruthFormationCount, 0);
  assert.equal(result.formationCountSignedError, 0);
  assert.equal(result.excludedTruncated.length, 1);
  assert.equal(result.excludedTruncated[0].intervalIndex, 0);
  assert.equal(result.excludedTruncated[0].reason, 'excluded-truncated');
  assert.equal(result.structuralShortGT.length, 0);
});

test('short first-edge GT is excluded entirely but exactly half a second is retained', () => {
  const result = score([], [interval(0, .3), interval(0, .5)]);
  assert.equal(result.excludedTruncated.length, 1);
  assert.equal(result.groundTruthFormationCount, 1);
  assert.equal(result.combined.groundTruthCount, 1);
  assert.equal(result.combined.falseNegative, 1);
  assert.equal(result.formationCountSignedError, -1);
});

test('exact half-second edge GT is retained at nonzero source PTS despite decimal roundoff', () => {
  const result = scoreResearchBoundaries([], [interval(.2, .7), interval(19.7, 20.2)],
    {...options, firstPTS:.2, lastPTS:20.2});
  assert.equal(result.excludedTruncated.length, 0);
  assert.equal(result.groundTruthFormationCount, 2);
  assert.equal(result.combined.groundTruthCount, 2);
  assert.equal(result.formationCountSignedError, -2);
  const shorter = scoreResearchBoundaries([], [interval(.2, .699999999)],
    {...options, firstPTS:.2, lastPTS:20.2});
  assert.equal(shorter.excludedTruncated.length, 1);
  assert.equal(shorter.groundTruthFormationCount, 0);
});

test('one-frame truncation boundary excludes whole GT only at the inclusive source edge', () => {
  const result = score([], [interval(.04, .34), interval(.040001, .340001),
    interval(19.66, 19.96), interval(19.659999, 19.959999)]);
  assert.deepEqual(result.excludedTruncated.map(row => row.intervalIndex), [0, 2]);
  assert.deepEqual(result.structuralShortGT.map(row => row.intervalIndex), [1, 3]);
  assert.equal(result.groundTruthFormationCount, 2);
  assert.equal(result.combined.groundTruthCount, 4);
  assert.equal(result.combined.falseNegative, 4);
  assert.equal(result.combined.f1, 0);
});

test('synthetic case1 full-clip GT has no effective events even with false predictions', () => {
  const result = score([interval(0, 20), interval(2, 4)], [interval(0, 20)]);
  assert.equal(result.combined.groundTruthCount, 0);
  assert.equal(result.combined.predictedCount, 2);
  assert.equal(result.combined.falsePositive, 2);
  assert.equal(result.combined.f1, null);
  assert.equal(result.formationCountSignedError, 1);
  assert.equal(result.details.falsePositives.length, 2);
});

test('short interior GT stays in headline totals but structural misses are separate', () => {
  const result = score([], [interval(2, 2.4), interval(5, 8)]);
  assert.equal(result.combined.groundTruthCount, 4);
  assert.equal(result.combined.falseNegative, 4);
  assert.equal(result.combined.f1, 0);
  assert.equal(result.formationCountSignedError, -2);
  assert.deepEqual(result.structuralShortGT.map(row => row.intervalIndex), [0]);
  assert.deepEqual(result.details.structuralFalseNegatives.map(row => row.intervalIndex), [0, 0]);
  assert.deepEqual(result.details.algorithmFalseNegatives.map(row => row.intervalIndex), [1, 1]);
});

test('exact T_min GT is not labeled structural-short after decimal subtraction', () => {
  const result = scoreResearchBoundaries([], [interval(.2, 1.4)],
    {...options, minimumDurationSeconds:1.2});
  assert.equal(result.structuralShortGT.length, 0);
  assert.equal(result.details.structuralFalseNegatives.length, 0);
  assert.equal(result.details.algorithmFalseNegatives.length, 2);
  assert.equal(result.combined.falseNegative, 2);
});

test('all-empty data has null F1 and no fabricated perfect score', () => {
  const result = score([], []);
  assert.deepEqual(result.combined, {predictedCount:0, groundTruthCount:0, truePositive:0,
    falsePositive:0, falseNegative:0, precision:null, recall:null, f1:null});
  assert.equal(result.formationCountSignedError, 0);
  assert.deepEqual(result.details.matchedPairs, []);
  const extra = score([interval(1, 3)], []);
  assert.equal(extra.combined.f1, null);
  assert.equal(extra.combined.falsePositive, 2);
});

test('scorer consumes expanded segments without extending their boundaries again', () => {
  const result = score([interval(1.6, 4.4)], [interval(1, 5)]);
  assert.equal(result.combined.truePositive, 0);
  assert.deepEqual(result.details.falsePositives.map(row => row.time), [1.6, 4.4]);
});

test('malformed timing options and intervals fail explicitly', () => {
  for (const changed of [{lastPTS:-1}, {firstPTS:NaN}, {firstFrameDuration:0},
    {lastFrameDuration:Infinity}, {toleranceSeconds:-1}, {truncatedMinimumSeconds:0},
    {minimumDurationSeconds:-1}]) {
    assert.throws(() => scoreResearchBoundaries([], [], {...options, ...changed}));
  }
  for (const bad of [interval(2, 1), interval(1, 1), interval(NaN, 3), interval(1, Infinity)]) {
    assert.throws(() => score([bad], []));
    assert.throws(() => score([], [bad]));
  }
});

const perfect = () => score([interval(1, 3)], [interval(1, 3)]);
const half = () => score([interval(1, 4)], [interval(1, 3)]);
const zero = () => score([interval(7, 9)], [interval(1, 3)]);

test('candidate ranking maximizes minimum valid F1, not its mean', () => {
  const result = pickCandidate([
    {id:'uneven', order:0, scores:[{caseId:'a', metrics:perfect()}, {caseId:'b', metrics:zero()}]},
    {id:'balanced', order:1, scores:[{caseId:'a', metrics:half()}, {caseId:'b', metrics:half()}]},
  ], ['a', 'b']);
  assert.equal(result.chosenCandidateId, 'balanced');
  assert.equal(result.ranking[0].minimumValidF1, .5);
  assert.equal(result.ranking[0].validF1CaseCount, 2);
});

test('equal worst-case F1 ranks by summed absolute formation count errors', () => {
  const lowCount = score([interval(1, 3)], [interval(1, 3), interval(5, 7)]);
  const highCount = score([interval(1, 3), interval(5, 7), interval(9, 11), interval(13, 15)],
    [interval(1, 3), interval(5, 7)]);
  const result = pickCandidate([
    {id:'high', order:0, scores:[{caseId:'a', metrics:highCount}, {caseId:'b', metrics:highCount}]},
    {id:'low', order:1, scores:[{caseId:'a', metrics:lowCount}, {caseId:'b', metrics:lowCount}]},
  ], ['a', 'b']);
  assert.equal(result.chosenCandidateId, 'low');
  assert.deepEqual(result.ranking.map(row => row.absoluteFormationCountErrorSum), [2, 4]);
});

test('no-GT false boundary sum breaks ties after count error, then fixed order', () => {
  const result = pickCandidate([
    {id:'extra', order:0, scores:[{caseId:'empty', metrics:score([interval(2, 4)], [])}]},
    {id:'edge', order:2, scores:[{caseId:'empty', metrics:score([interval(0, 20)], [])}]},
    {id:'earlier-edge', order:1, scores:[{caseId:'empty', metrics:score([interval(0, 20)], [])}]},
  ], ['empty']);
  assert.equal(result.chosenCandidateId, 'earlier-edge');
  assert.deepEqual(result.ranking.map(row => row.minimumValidF1), [null, null, null]);
  assert.deepEqual(result.ranking.map(row => row.noGroundTruthFalseBoundarySum), [0, 0, 2]);
});

test('null no-GT F1 is excluded from the minimum rather than replaced with zero', () => {
  const result = pickCandidate([
    {id:'a', order:0, scores:[{caseId:'valid', metrics:perfect()},
      {caseId:'empty', metrics:score([interval(2, 4)], [])}]},
    {id:'b', order:1, scores:[{caseId:'valid', metrics:half()},
      {caseId:'empty', metrics:score([], [])}]},
  ], ['valid', 'empty']);
  assert.equal(result.chosenCandidateId, 'a');
  assert.equal(result.ranking[0].minimumValidF1, 1);
  assert.equal(result.ranking[0].validF1CaseCount, 1);
  assert.equal(result.ranking[0].noGroundTruthFalseBoundarySum, 2);
});

test('held-out rows cannot change selection or its ranking components', () => {
  const rows = [
    {id:'a', order:0, scores:[{caseId:'train', metrics:perfect()}, {caseId:'held', metrics:zero()}]},
    {id:'b', order:1, scores:[{caseId:'train', metrics:half()}, {caseId:'held', metrics:perfect()}]},
  ];
  const before = pickCandidate(rows, ['train']);
  rows[0].scores[1].metrics = half();
  rows[1].scores[1].metrics = zero();
  assert.deepEqual(pickCandidate(rows, ['train']), before);
  assert.equal(before.chosenCandidateId, 'a');
});

test('all-empty training scores and empty training lists use deterministic fixed order', () => {
  const rows = [
    {id:'later', order:1, scores:[{caseId:'empty', metrics:score([], [])}]},
    {id:'first', order:0, scores:[{caseId:'empty', metrics:score([], [])}]},
  ];
  assert.equal(pickCandidate(rows, ['empty']).chosenCandidateId, 'first');
  const noTraining = pickCandidate(rows, []);
  assert.equal(noTraining.chosenCandidateId, 'first');
  assert.equal(noTraining.ranking[0].minimumValidF1, null);
  assert.equal(noTraining.ranking[0].validF1CaseCount, 0);
});

test('candidate ranking rejects absent training cases and duplicate identifiers or order', () => {
  const row = {id:'a', order:0, scores:[{caseId:'a', metrics:perfect()}]};
  assert.throws(() => pickCandidate([], []));
  assert.throws(() => pickCandidate([row], ['missing']));
  assert.throws(() => pickCandidate([row, row], ['a']));
  assert.throws(() => pickCandidate([row, {...row, id:'b'}], ['a']));
  assert.throws(() => pickCandidate([row], ['a', 'a']));
  assert.throws(() => pickCandidate([{...row, scores:[...row.scores, ...row.scores]}], ['a']));
});
