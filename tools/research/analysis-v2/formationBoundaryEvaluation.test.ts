import assert from 'node:assert/strict';
import test from 'node:test';
import {leaveOneCaseOut, scoreBoundaries} from './formationBoundaryEvaluation.ts';

const interval = (start: number, end: number) => ({start, end});

test('same-type boundaries match inclusively within the default half-second tolerance', () => {
  const result = scoreBoundaries([interval(1.5, 4.5)], [interval(1, 5)]);
  assert.deepEqual(result.combined, {predictedCount:2, groundTruthCount:2,
    truePositive:2, falsePositive:0, falseNegative:0, precision:1, recall:1, f1:1});
  assert.equal(result.start.f1, 1);
  assert.equal(result.end.f1, 1);
  assert.equal(result.formationCountSignedError, 0);
  assert.equal(result.formationCountAbsoluteError, 0);
  assert.equal(scoreBoundaries([interval(1.500001, 4.499999)], [interval(1, 5)]).combined.f1, 0);
});

test('one missed end is retained separately from matched starts', () => {
  const result = scoreBoundaries([interval(1, 4)], [interval(1, 5)]);
  assert.equal(result.start.f1, 1);
  assert.equal(result.end.f1, 0);
  assert.equal(result.combined.truePositive, 1);
  assert.equal(result.combined.falsePositive, 1);
  assert.equal(result.combined.falseNegative, 1);
  assert.equal(result.combined.f1, .5);
});

test('start and end boundaries cannot cross-match', () => {
  const result = scoreBoundaries([interval(2, 3)], [interval(1, 2)], 0);
  assert.equal(result.combined.truePositive, 0);
  assert.equal(result.combined.f1, 0);
});

test('duplicate and overlapping predictions cannot reuse a ground-truth boundary', () => {
  const result = scoreBoundaries([interval(1, 5), interval(1, 5), interval(1.2, 4.8)], [interval(1, 5)]);
  assert.equal(result.combined.truePositive, 2);
  assert.equal(result.combined.falsePositive, 4);
  assert.equal(result.combined.falseNegative, 0);
  assert.equal(result.combined.precision, 1 / 3);
  assert.equal(result.combined.recall, 1);
  assert.equal(result.combined.f1, .5);
  assert.equal(result.formationCountSignedError, 2);
  assert.equal(result.formationCountAbsoluteError, 2);
});

test('a single predicted boundary cannot hit two nearby ground-truth boundaries', () => {
  const result = scoreBoundaries([interval(1.2, 5.2)], [interval(1, 5), interval(1.4, 5.4)]);
  assert.equal(result.combined.truePositive, 2);
  assert.equal(result.combined.falseNegative, 2);
  assert.equal(result.combined.f1, 2 / 3);
  assert.equal(result.formationCountSignedError, -1);
  assert.equal(result.formationCountAbsoluteError, 1);
});

test('ordered matching maximizes cardinality rather than choosing a nearer boundary first', () => {
  const predicted = [interval(1.7, 5.7), interval(1.4, 5.4)];
  const truth = [interval(1.8, 5.8), interval(1, 5)];
  const snapshot = JSON.stringify({predicted, truth});
  assert.equal(scoreBoundaries(predicted, truth).combined.truePositive, 4);
  assert.equal(JSON.stringify({predicted, truth}), snapshot);
});

test('maximum matching agrees with an exhaustive oracle on 4800 synthetic combinations', () => {
  const arrays: number[][] = [[]];
  for (let length = 1; length <= 3; length++) {
    for (const values of arrays.filter(row => row.length === length - 1)) {
      for (const value of [0, .5, 1]) arrays.push([...values, value]);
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
  for (const predicted of arrays) for (const truth of arrays) for (const tolerance of [0, .5, 1]) {
    const score = scoreBoundaries(predicted.map(x => interval(x, x + 10)), truth.map(x => interval(x, x + 10)), tolerance);
    assert.equal(score.combined.truePositive, 2 * oracle(predicted, truth, tolerance));
    checked++;
  }
  assert.equal(checked, 4800);
});

test('additional detections lower precision and increment formation count error', () => {
  const result = scoreBoundaries([interval(1, 2), interval(7, 8)], [interval(1, 2)]);
  assert.equal(result.combined.precision, .5);
  assert.equal(result.combined.recall, 1);
  assert.equal(result.formationCountSignedError, 1);
});

test('empty inputs expose undefined denominators without a fabricated perfect F1', () => {
  const empty = scoreBoundaries([], []);
  assert.deepEqual(empty.combined, {predictedCount:0, groundTruthCount:0,
    truePositive:0, falsePositive:0, falseNegative:0, precision:null, recall:null, f1:null});
  assert.equal(empty.start.f1, null);
  assert.equal(empty.end.f1, null);
  assert.equal(empty.formationCountSignedError, 0);
  assert.equal(empty.formationCountAbsoluteError, 0);
  const missed = scoreBoundaries([], [interval(1, 2)]);
  assert.equal(missed.combined.precision, null);
  assert.equal(missed.combined.recall, 0);
  assert.equal(missed.combined.f1, 0);
  assert.equal(missed.formationCountSignedError, -1);
  const extra = scoreBoundaries([interval(1, 2)], []);
  assert.equal(extra.combined.precision, 0);
  assert.equal(extra.combined.recall, null);
  assert.equal(extra.combined.f1, 0);
  assert.equal(extra.formationCountSignedError, 1);
});

test('tolerance is configurable and malformed intervals are rejected', () => {
  assert.equal(scoreBoundaries([interval(1.25, 2.25)], [interval(1, 2)], .25).combined.f1, 1);
  assert.equal(scoreBoundaries([interval(1.25, 2.25)], [interval(1, 2)], 0).combined.f1, 0);
  for (const tolerance of [-1, NaN, Infinity]) assert.throws(() => scoreBoundaries([], [], tolerance));
  for (const invalid of [interval(-1, 2), interval(2, 1), interval(1, 1), interval(NaN, 2), interval(1, Infinity)]) {
    assert.throws(() => scoreBoundaries([invalid], []));
    assert.throws(() => scoreBoundaries([], [invalid]));
  }
});

const configurations = [
  {id:'tight', W:.5, T_min:1, spreadThreshold:.1},
  {id:'wide', W:1, T_min:2, spreadThreshold:.2},
];
const cases = [
  {caseId:'synthetic-a', groundTruthIntervals:[interval(1, 2)],
    predictedIntervalsByConfiguration:{tight:[interval(1, 2)], wide:[]}},
  {caseId:'synthetic-b', groundTruthIntervals:[interval(1, 2)],
    predictedIntervalsByConfiguration:{tight:[], wide:[interval(1, 2)]}},
];

test('leave-one-case-out reports raw candidate scores without selecting or averaging', () => {
  const folds = leaveOneCaseOut(cases, configurations);
  assert.equal(folds.length, 2);
  assert.deepEqual(folds[0].trainingCaseIds, ['synthetic-b']);
  assert.deepEqual(folds[0].paretoConfigurationIds, ['wide']);
  assert.deepEqual(folds[1].paretoConfigurationIds, ['tight']);
  assert.equal(folds[0].candidates[0].training[0].metrics.combined.f1, 0);
  assert.equal(folds[0].candidates[0].heldOut.metrics.combined.f1, 1);
  for (const fold of folds) {
    assert.equal(fold.chosenConfigurationId, null);
    assert.equal(fold.selectionStatus, 'no-chosen-configuration');
    assert.equal(fold.candidates.length, 2);
    assert.deepEqual(fold.candidates.map(candidate => candidate.configuration), configurations);
  }
});

test('held-out scores cannot influence that fold\'s Pareto training comparison', () => {
  const altered = [{...cases[0], groundTruthIntervals:[interval(20, 30)]}, cases[1]];
  const before = leaveOneCaseOut(cases, configurations)[0];
  const after = leaveOneCaseOut(altered, configurations)[0];
  assert.deepEqual(after.paretoConfigurationIds, before.paretoConfigurationIds);
  assert.deepEqual(after.candidates.map(candidate => candidate.training), before.candidates.map(candidate => candidate.training));
  assert.notDeepEqual(after.candidates[0].heldOut.metrics, before.candidates[0].heldOut.metrics);
});

test('training case trade-offs preserve both nondominated configurations', () => {
  const folds = leaveOneCaseOut([...cases, {...cases[0], caseId:'synthetic-heldout'}], configurations);
  assert.deepEqual(folds[2].paretoConfigurationIds, ['tight', 'wide']);
});

test('equal F1 still compares count error, while exact metric ties retain both configurations', () => {
  const training = {caseId:'synthetic-counts', groundTruthIntervals:[interval(1, 2), interval(3, 4)],
    predictedIntervalsByConfiguration:{tight:[interval(1, 2)],
      wide:[interval(1, 2), interval(3, 4), interval(7, 8), interval(9, 10)]}};
  const fold = leaveOneCaseOut([cases[0], training], configurations)[0];
  assert.equal(fold.candidates[0].training[0].metrics.combined.f1, 2 / 3);
  assert.equal(fold.candidates[1].training[0].metrics.combined.f1, 2 / 3);
  assert.deepEqual(fold.paretoConfigurationIds, ['tight']);
  const tied = {...training, predictedIntervalsByConfiguration:{tight:[interval(1, 2)], wide:[interval(1, 2)]}};
  assert.deepEqual(leaveOneCaseOut([cases[0], tied], configurations)[0].paretoConfigurationIds, ['tight', 'wide']);
});

test('undefined F1 is not silently ranked as zero or one', () => {
  const emptyCase = {caseId:'synthetic-empty', groundTruthIntervals:[],
    predictedIntervalsByConfiguration:{tight:[], wide:[interval(1, 2)]}};
  const fold = leaveOneCaseOut([cases[0], emptyCase], configurations)[0];
  assert.deepEqual(fold.paretoConfigurationIds, ['tight', 'wide']);
  assert.equal(fold.candidates[0].training[0].metrics.combined.f1, null);
});

test('comparison rejects missing predictions and duplicate case or configuration identities', () => {
  assert.throws(() => leaveOneCaseOut([cases[0]], configurations));
  assert.throws(() => leaveOneCaseOut([cases[0], cases[0]], configurations));
  assert.throws(() => leaveOneCaseOut(cases, []));
  assert.throws(() => leaveOneCaseOut(cases, [configurations[0], configurations[0]]));
  assert.throws(() => leaveOneCaseOut([{...cases[0], predictedIntervalsByConfiguration:{}}, cases[1]], configurations));
});
